(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  const installButton = $("installButton");
  const appChoices = $("appChoices");
  const consent = $("consent");
  const status = $("connectionStatus");
  const log = $("log");
  const decoder = new TextDecoder();
  let release;
  let busy = false;
  let finished = false;

  function writeLog(message, kind = "") {
    if (log.children.length === 1 && log.firstElementChild.classList.contains("log-muted")) {
      log.replaceChildren();
    }
    const row = document.createElement("li");
    if (kind) row.classList.add(`log-${kind}`);
    const time = document.createElement("time");
    time.dateTime = new Date().toISOString();
    time.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const text = document.createElement("span");
    text.textContent = message;
    row.append(time, text);
    log.append(row);
    log.scrollTop = log.scrollHeight;
  }

  function setStatus(message, kind = "") {
    status.textContent = message;
    status.className = `status${kind ? ` ${kind}` : ""}`;
  }

  function selectedAppIds() {
    return [...appChoices.querySelectorAll('input[type="checkbox"]:checked')].map((input) => input.value);
  }

  function updateButton() {
    installButton.disabled = busy || finished || !release || !consent.checked ||
      selectedAppIds().length === 0 || !navigator.serial || !window.isSecureContext;
  }

  function renderApps(apps) {
    appChoices.replaceChildren();
    for (const app of apps) {
      const label = document.createElement("label");
      label.className = "app-option";
      const input = document.createElement("input");
      input.type = "checkbox";
      input.value = app.id;
      input.checked = true;
      input.addEventListener("change", updateButton);
      const copy = document.createElement("span");
      const title = document.createElement("strong");
      title.textContent = app.title;
      const description = document.createElement("small");
      description.textContent = `${app.description} · ${RvoProtocol.formatSize(app.size)}`;
      copy.append(title, description);
      label.append(input, copy);
      appChoices.append(label);
    }
    appChoices.disabled = false;
  }

  function displayName(entry) {
    let name = entry.dispName;
    if (name instanceof Uint8Array) name = decoder.decode(name);
    if (typeof name !== "string" || !name.trim()) {
      const tokens = entry.tokName;
      if (tokens instanceof Uint8Array) {
        const chars = [];
        for (let index = 0; index + 1 < tokens.length; index += 2) {
          const value = tokens[index];
          const type = tokens[index + 1];
          if (value === 0 && type === 0) break;
          if (type === 0xe8 && value < 26) chars.push(String.fromCharCode(97 + value));
          else if (type === 0xe4 && value >= 1 && value <= 10) chars.push(String(value - 1));
          else {
            chars.length = 0;
            break;
          }
        }
        name = chars.join("");
      } else {
        name = "";
      }
    }
    return name.replace(/^\[|\]$/g, "").trim().toLowerCase();
  }

  function bytesFromBase64(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  async function loadRelease() {
    try {
      const response = await fetch("install-payloads.json", { cache: "no-cache" });
      if (!response.ok) throw new Error(`Package metadata request failed (${response.status})`);
      release = await response.json();
      $("releaseVersion").textContent = `rEVOluTIon ${release.upstream.tag}`;
      $("appLoading").remove();
      renderApps(release.apps);
      setStatus(
        navigator.serial && window.isSecureContext
          ? "Ready — connect the calculator when prompted."
          : "This browser cannot access a USB serial device. Use desktop Chrome or Edge."
      );
    } catch (error) {
      $("releaseVersion").textContent = "Package unavailable";
      $("appLoading").textContent = "Could not load the verified installer package.";
      setStatus(error.message, "error");
      writeLog(`Could not load installer package: ${error.message}`, "error");
    }
    updateButton();
  }

  async function runInstall(port) {
    let link;
    busy = true;
    installButton.textContent = "Installing…";
    updateButton();
    try {
      const payloads = release.targets;
      link = new RvoProtocol.SerialLink(port, writeLog);
      writeLog("Opening calculator USB serial connection.");
      await link.open();
      setStatus("Reading calculator firmware…");
      const info = await link.getDeviceInfo();
      const osVersion = String(info["pkg-version"] || "");
      if (!osVersion) throw new Error("Could not read the calculator OS version. Check that it is awake on the home grid.");
      writeLog(`Detected TI-84 Evo · OS ${osVersion}`);
      if (!release.supportedOS.includes(osVersion)) {
        throw new Error(`OS ${osVersion} is not supported by this package. No files were written.`);
      }

      setStatus("Checking archive space and existing files…");
      const files = await link.listFiles();
      const memory = await link.getDynamicInfo();
      const plan = payloads[osVersion].transfers.filter(
        (item) => item.category !== "app" || selectedAppIds().includes(item.appId)
      );
      const existing = new Set(files.filter((entry) => entry.type === 15).map(displayName));
      const collisions = plan.map((item) => item.name.toLowerCase()).filter((name) => existing.has(name));
      if (collisions.length) {
        throw new Error(
          `Existing archive file(s) would be replaced: ${collisions.map((name) => name.toUpperCase()).join(", ")}. ` +
          "This web installer will not overwrite files. Use the official desktop installer to update or remove them first."
        );
      }

      const free = Number(memory.archive);
      if (!Number.isFinite(free) || free < 0) {
        throw new Error("Could not determine free archive space. No files were written.");
      }
      const decoded = plan.map((item) => ({ item, payload: bytesFromBase64(item.payload) }));
      const required = decoded.reduce((total, transfer) => total + transfer.payload.length + 64, 65536);
      writeLog(`Archive space: ${RvoProtocol.formatSize(free)} free; ${RvoProtocol.formatSize(required)} required including safety reserve.`);
      if (free < required) {
        throw new Error("Not enough free archive space. Delete files on the calculator and try again. No files were written.");
      }

      writeLog(`Preparing ${selectedAppIds().length} app(s) for OS ${osVersion}.`);
      setStatus("Transferring installer files…");
      for (const transfer of decoded) await link.store(transfer.item, transfer.payload);
      writeLog("All files were staged successfully.", "success");
      writeLog("On the calculator, open the Python App, select EVOSETUP, and press Enter.");
      setStatus("Transfer complete — run EVOSETUP on the calculator.", "success");
      installButton.textContent = "Transfer complete";
      finished = true;
    } catch (error) {
      const message = error?.message || "Unexpected installer error";
      writeLog(`Install stopped: ${message}`, "error");
      setStatus(message, "error");
    } finally {
      try {
        if (link) await link.close();
        else if (port?.opened) await port.close();
      } catch (error) {
        writeLog(`Could not close the USB connection cleanly: ${error.message}`, "error");
      } finally {
        busy = false;
        if (!finished) installButton.textContent = "Connect calculator & install";
        updateButton();
      }
    }
  }

  consent.addEventListener("change", updateButton);
  installButton.addEventListener("click", () => {
    if (!navigator.serial || !window.isSecureContext) return;
    let portRequest;
    try {
      portRequest = navigator.serial.requestPort({
        filters: [{ usbVendorId: 0x0451, usbProductId: 0xe018 }],
      });
    } catch (error) {
      setStatus(error.message, "error");
      return;
    }
    portRequest.then(runInstall).catch((error) => {
      const message = error?.name === "NotFoundError" ? "No calculator was selected." : error.message;
      writeLog(message, "error");
      setStatus(message, "error");
    });
  });

  if (!navigator.serial || !window.isSecureContext) {
    setStatus("Web Serial is unavailable here. Use desktop Chrome or Edge over HTTPS.");
  }
  loadRelease();
})();
