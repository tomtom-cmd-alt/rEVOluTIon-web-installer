(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.RvoProtocol = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SOH = 0x01;
  const CR = 0x0d;
  const QCTL = 0x23;
  const REPT = 0x7e;
  const S_INIT = Uint8Array.from([0x7e, 0x30, 0x20, 0x40, 0x2d, 0x23, 0x59, 0x31, 0x7e, 0x2e, 0x22, 0x35, 0x4d]);
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  function toChar(value) {
    return value + 0x20;
  }

  function fromChar(value) {
    return value - 0x20;
  }

  function checksum(data) {
    let sum = 0;
    for (const byte of data) sum += byte;
    return toChar((sum + ((sum >> 6) & 3)) & 0x3f);
  }

  function makePacket(sequence, type, data = new Uint8Array()) {
    const n = data.length + 3;
    const prefix = [toChar(sequence % 64), type.charCodeAt(0)];
    let body;
    if (n <= 94) {
      body = Uint8Array.from([toChar(n), ...prefix, ...data]);
    } else {
      const dataLength = data.length + 1;
      const header = Uint8Array.from([
        toChar(0),
        ...prefix,
        toChar(Math.floor(dataLength / 95)),
        toChar(dataLength % 95),
      ]);
      body = new Uint8Array(header.length + 1 + data.length);
      body.set(header);
      body[header.length] = checksum(header);
      body.set(data, header.length + 1);
    }
    const packet = new Uint8Array(body.length + 3);
    packet[0] = SOH;
    packet.set(body, 1);
    packet[packet.length - 2] = checksum(body);
    packet[packet.length - 1] = CR;
    return packet;
  }

  function parsePacket(packet) {
    if (packet.length < 5 || packet[0] !== SOH || packet[packet.length - 1] !== CR) {
      throw new Error("Invalid calculator packet");
    }
    const body = packet.subarray(1, packet.length - 1);
    const content = body.subarray(0, body.length - 1);
    if (checksum(content) !== body[body.length - 1]) {
      throw new Error("Calculator packet checksum did not match");
    }
    const extended = body[0] === toChar(0);
    return {
      sequence: fromChar(body[1]),
      type: String.fromCharCode(body[2]),
      data: body.slice(extended ? 6 : 3, -1),
    };
  }

  function encodeElement(byte) {
    const low = byte & 0x7f;
    if (low < 0x20 || low === 0x7f) return Uint8Array.of(QCTL, byte ^ 0x40);
    if (byte === QCTL || byte === REPT) return Uint8Array.of(QCTL, byte);
    return Uint8Array.of(byte);
  }

  function encodeChunks(data, limit = 2000) {
    const chunks = [];
    let chunk = [];
    const append = (element) => {
      if (chunk.length && chunk.length + element.length > limit) {
        chunks.push(Uint8Array.from(chunk));
        chunk = [];
      }
      chunk.push(...element);
    };
    for (let i = 0; i < data.length;) {
      let run = 1;
      while (i + run < data.length && data[i + run] === data[i] && run < 94) run++;
      const element = encodeElement(data[i]);
      if (run >= 3) append(Uint8Array.from([REPT, toChar(run), ...element]));
      else for (let j = 0; j < run; j++) append(element);
      i += run;
    }
    if (chunk.length) chunks.push(Uint8Array.from(chunk));
    return chunks;
  }

  function uncontrol(byte) {
    return (byte & 0x7f) === 0x3f || (byte & 0x60) === 0x40 ? byte ^ 0x40 : byte;
  }

  function decode(data) {
    const out = [];
    for (let i = 0; i < data.length;) {
      if (data[i] === REPT && i + 2 < data.length) {
        const count = fromChar(data[i + 1]);
        i += 2;
        let byte = data[i++];
        if (byte === QCTL && i < data.length) byte = uncontrol(data[i++]);
        out.push(...new Array(count).fill(byte));
      } else {
        let byte = data[i++];
        if (byte === QCTL && i < data.length) byte = uncontrol(data[i++]);
        out.push(byte);
      }
    }
    return Uint8Array.from(out);
  }

  function readLength(data, offset, additional) {
    if (additional < 24) return [additional, offset];
    if (additional === 24) return [data[offset], offset + 1];
    if (additional === 25) return [(data[offset] << 8) | data[offset + 1], offset + 2];
    if (additional === 26) {
      return [new DataView(data.buffer, data.byteOffset + offset, 4).getUint32(0), offset + 4];
    }
    if (additional === 31) return [null, offset];
    throw new Error("Unsupported calculator response encoding");
  }

  function decodeCbor(data, offset = 0) {
    if (offset >= data.length) throw new Error("Incomplete calculator response");
    const initial = data[offset++];
    const major = initial >> 5;
    const additional = initial & 0x1f;
    if (major === 0) {
      const [value, next] = readLength(data, offset, additional);
      return [value, next];
    }
    if (major === 1) {
      const [value, next] = readLength(data, offset, additional);
      return [-1 - value, next];
    }
    if (major === 2 || major === 3) {
      const [length, next] = readLength(data, offset, additional);
      if (length === null) {
        const chunks = [];
        offset = next;
        while (offset < data.length && data[offset] !== 0xff) {
          const [chunk, end] = decodeCbor(data, offset);
          chunks.push(chunk);
          offset = end;
        }
        if (offset >= data.length) throw new Error("Incomplete calculator response");
        offset++;
        if (major === 3) return [chunks.join(""), offset];
        const size = chunks.reduce((total, chunk) => total + chunk.length, 0);
        const result = new Uint8Array(size);
        let at = 0;
        for (const chunk of chunks) {
          result.set(chunk, at);
          at += chunk.length;
        }
        return [result, offset];
      }
      const value = data.slice(next, next + length);
      return [major === 3 ? decoder.decode(value) : value, next + length];
    }
    if (major === 4 || major === 5) {
      const [length, next] = readLength(data, offset, additional);
      offset = next;
      const list = [];
      const map = Object.create(null);
      const indefinite = length === null;
      let count = 0;
      while ((indefinite && data[offset] !== 0xff) || (!indefinite && count < length)) {
        const [first, afterFirst] = decodeCbor(data, offset);
        offset = afterFirst;
        if (major === 4) list.push(first);
        else {
          const [second, afterSecond] = decodeCbor(data, offset);
          offset = afterSecond;
          map[typeof first === "string" ? first : String(first)] = second;
        }
        count++;
      }
      if (indefinite) offset++;
      return [major === 4 ? list : map, offset];
    }
    if (major === 7) {
      if (additional === 20) return [false, offset];
      if (additional === 21) return [true, offset];
      if (additional === 22 || additional === 23) return [null, offset];
    }
    throw new Error("Unsupported calculator response value");
  }

  function decodeCborMap(data) {
    const [value] = decodeCbor(data);
    if (!value || Array.isArray(value) || value instanceof Uint8Array) {
      throw new Error("Unexpected calculator response format");
    }
    return value;
  }

  function packetBytes(buffer) {
    const start = buffer.indexOf(SOH);
    if (start < 0) return null;
    if (start > 0) buffer.splice(0, start);
    const end = buffer.indexOf(CR, 1);
    if (end < 0) return null;
    return Uint8Array.from(buffer.splice(0, end + 1));
  }

  class SerialLink {
    constructor(port, log) {
      this.port = port;
      this.log = log;
      this.buffer = [];
      this.pending = [];
      this.closed = false;
    }

    async open() {
      await this.port.open({ baudRate: 115200 });
      this.reader = this.port.readable.getReader();
      this.writer = this.port.writable.getWriter();
      this.readLoopPromise = this.readLoop();
    }

    async readLoop() {
      try {
        while (!this.closed) {
          const { value, done } = await this.reader.read();
          if (done) {
            if (!this.closed) this.rejectPending(new Error("USB connection ended"));
            break;
          }
          this.buffer.push(...value);
          this.resolvePending();
        }
      } catch (error) {
        if (!this.closed) this.rejectPending(error);
      }
    }

    resolvePending() {
      while (this.pending.length) {
        const packet = packetBytes(this.buffer);
        if (!packet) return;
        const pending = this.pending.shift();
        clearTimeout(pending.timer);
        try {
          pending.resolve(parsePacket(packet));
        } catch (error) {
          pending.reject(error);
        }
      }
    }

    rejectPending(error) {
      for (const pending of this.pending.splice(0)) {
        clearTimeout(pending.timer);
        pending.reject(error);
      }
    }

    readPacket(timeoutMs = 5000) {
      const packet = packetBytes(this.buffer);
      if (packet) return Promise.resolve(parsePacket(packet));
      return new Promise((resolve, reject) => {
        const pending = { resolve, reject };
        pending.timer = setTimeout(() => {
          const index = this.pending.indexOf(pending);
          if (index >= 0) this.pending.splice(index, 1);
          reject(new Error("Timed out waiting for the calculator"));
        }, timeoutMs);
        this.pending.push(pending);
        this.resolvePending();
      });
    }

    async write(data) {
      await this.writer.write(data);
    }

    async sendPacket(sequence, type, data = new Uint8Array(), timeoutMs = 5000) {
      for (let attempt = 0; attempt < 3; attempt++) {
        await this.write(makePacket(sequence, type, data));
        const reply = await this.readPacket(timeoutMs);
        if (reply.type === "Y") return reply.data;
        if (reply.type === "E") {
          throw new Error(`Calculator rejected ${type}: ${decoder.decode(reply.data).trim() || "transfer error"}`);
        }
        if (reply.type === "N") {
          while (true) {
            try {
              await this.readPacket(100);
            } catch (error) {
              if (error.message === "Timed out waiting for the calculator") break;
              throw error;
            }
          }
        }
      }
      throw new Error(`Calculator did not acknowledge ${type}`);
    }

    async sendRequest(url, payload) {
      const attributes = new Uint8Array([
        ...fileAttribute('"', "B8"),
        ...fileAttribute("1", String(payload.length)),
        ...fileAttribute("@", ""),
      ]);
      const packets = [
        ["S", S_INIT],
        ["F", encoder.encode(url)],
        ["A", attributes],
        ...encodeChunks(payload).map((chunk) => ["D", chunk]),
        ["Z", new Uint8Array()],
        ["B", new Uint8Array()],
      ];
      for (let sequence = 0; sequence < packets.length; sequence++) {
        await this.sendPacket(sequence, packets[sequence][0], packets[sequence][1], 30000);
      }
    }

    async getRequest(url) {
      await this.sendRequest(url, Uint8Array.of(0x68));
      const start = await this.readPacket(30000);
      if (start.type !== "S") throw new Error("Unexpected response from calculator");
      await this.write(makePacket(start.sequence, "Y", start.data));
      for (const expected of ["F", "A"]) {
        const packet = await this.readPacket(30000);
        if (packet.type !== expected) throw new Error("Unexpected response from calculator");
        await this.write(makePacket(packet.sequence, "Y"));
      }
      const chunks = [];
      while (true) {
        const packet = await this.readPacket(30000);
        await this.write(makePacket(packet.sequence, "Y"));
        if (packet.type === "Z") break;
        if (packet.type !== "D") throw new Error("Unexpected response from calculator");
        chunks.push(packet.data);
      }
      const batch = [];
      for (const chunk of chunks) batch.push(...chunk);
      const response = decode(Uint8Array.from(batch));
      const final = await this.readPacket(30000);
      if (final.type === "B") await this.write(makePacket(final.sequence, "Y"));
      return response;
    }

    async getDeviceInfo() {
      const response = decodeCborMap(await this.getRequest("hh01/get/hh01/sys/attributes"));
      if (response.metaData) delete response.metaData;
      return response;
    }

    async getDynamicInfo() {
      const response = decodeCborMap(await this.getRequest("hh01/get/hh01/inf/res?name=dynamicinfo"));
      delete response.metaData;
      return response;
    }

    async listFiles() {
      const response = decodeCborMap(await this.getRequest("hh01/get/hh01/inf/res?name=directory&gotohome=1"));
      return Array.isArray(response.data) ? response.data : [];
    }

    async store(item, payload) {
      this.log(`Sending ${item.name.toUpperCase()} (${formatSize(payload.length)})`);
      await this.sendRequest(item.url, payload);
      this.log(`Stored ${item.name.toUpperCase()}`);
    }

    async close() {
      this.closed = true;
      this.rejectPending(new Error("Connection closed"));
      const errors = [];
      if (this.reader) {
        try {
          await this.reader.cancel();
        } catch (error) {
          errors.push(error);
        }
        try {
          this.reader.releaseLock();
        } catch (error) {
          errors.push(error);
        }
      }
      if (this.writer) {
        try {
          this.writer.releaseLock();
        } catch (error) {
          errors.push(error);
        }
      }
      if (this.port.opened) {
        try {
          await this.port.close();
        } catch (error) {
          errors.push(error);
        }
      }
      if (errors.length) throw new AggregateError(errors, "Failed to release the calculator USB connection");
    }
  }

  function fileAttribute(tag, value) {
    const bytes = encoder.encode(value);
    return [tag.charCodeAt(0), toChar(bytes.length), ...bytes];
  }

  function formatSize(size) {
    return size < 1000 ? `${size} bytes` : `${(size / 1024).toFixed(1)} KB`;
  }

  return {
    S_INIT,
    SerialLink,
    decode,
    decodeCbor,
    decodeCborMap,
    encodeChunks,
    formatSize,
    makePacket,
    parsePacket,
  };
});
