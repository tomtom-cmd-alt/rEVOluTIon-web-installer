#!/usr/bin/env python3
"""Build browser-transfer payloads from a pinned upstream rEVOluTIon release."""

from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import pathlib
import shutil
import sys
import tempfile
import urllib.request
import zipfile

UPSTREAM_TAG = "v2.2.1"
UPSTREAM_COMMIT = "10aa16fc34d76b4c5afc1e6a746c76e745d9899b"
UPSTREAM_ARCHIVE = f"https://github.com/Adamkadaban/rEVOluTIon/archive/{UPSTREAM_COMMIT}.zip"
SUPPORTED_OS = ("7.0.0.3996", "7.1.0.4421", "7.1.0.4404")
PY2RAM_TOKENS = bytes.fromhex("0fe818e803e411e800e80ce8")


def uint(value: int) -> bytes:
    if value < 24:
        return bytes([value])
    if value < 256:
        return b"\x18" + bytes([value])
    if value < 65536:
        return b"\x19" + value.to_bytes(2, "big")
    return b"\x1a" + value.to_bytes(4, "big")


def cbor_text(value: str) -> bytes:
    data = value.encode("utf-8")
    if len(data) >= 24:
        raise ValueError("unexpectedly long CBOR text")
    return bytes([0x60 | len(data)]) + data


def cbor_bytes(data: bytes) -> bytes:
    size = len(data)
    if size < 24:
        header = bytes([0x40 | size])
    elif size < 256:
        header = b"\x58" + bytes([size])
    elif size < 65536:
        header = b"\x59" + size.to_bytes(2, "big")
    else:
        header = b"\x5a" + size.to_bytes(4, "big")
    return header + data


def evo_checksum(body: bytes) -> int:
    adjusted = len(body) - 3
    word_count = adjusted >> 1
    if adjusted & 1 and word_count > 0:
        word_count -= 1
    checksum = 0
    for index in range(word_count):
        checksum ^= body[index * 2] | (body[index * 2 + 1] << 8)
    return checksum & 0xFFFF


def name_tokens(name: str) -> bytes:
    result = bytearray()
    for char in name.lower():
        if "a" <= char <= "z":
            result.extend((ord(char) - ord("a"), 0xE8))
        elif result and "0" <= char <= "9":
            result.extend((ord(char) - ord("0") + 1, 0xE4))
        else:
            raise ValueError(f"unsupported archive name: {name}")
    return bytes(result)


def url_encode_name(tokens: bytes) -> str:
    encoded = []
    for offset in range(0, len(tokens), 2):
        word = tokens[offset] | (tokens[offset + 1] << 8)
        if not word:
            break
        encoded.extend(f"%{byte:02X}" for byte in chr(word).encode("utf-8"))
    return "".join(encoded)


def binary_container(data: bytes, tokens: bytes) -> bytes:
    body = bytearray(b"\xbf")
    body += cbor_text("metaData") + b"\xbf"
    body += cbor_text("type") + uint(15)
    body += cbor_text("version") + uint(1)
    body += cbor_text("flags") + uint(0)
    body += cbor_text("name") + cbor_bytes(tokens + b"\0\0")
    body += b"\xff"
    body += cbor_text("version") + uint(1)
    body += cbor_text("size") + uint(len(data))
    body += cbor_text("data") + cbor_bytes(data)
    body += b"\xff"
    checksum = evo_checksum(body)
    return bytes(body) + checksum.to_bytes(2, "big")


def source_container(name: str, source: str, tokens: bytes | None = None) -> bytes:
    name_bytes = name.upper().encode("ascii")
    source_bytes = source.encode("utf-8")
    total = 18 + len(name_bytes) + len(source_bytes)
    appvar = (
        b"\x13\x01\x00\x00"
        + total.to_bytes(4, "little")
        + bytes([len(name_bytes)])
        + b"\0\0\0"
        + name_bytes
        + b"\0"
        + len(source_bytes).to_bytes(2, "little")
        + b"\0\x02"
        + source_bytes
        + b"\0"
    )
    return binary_container(appvar, tokens if tokens is not None else name_tokens(name))


def safe_extract(archive: zipfile.ZipFile, root: pathlib.Path) -> None:
    for entry in archive.infolist():
        path = pathlib.PurePosixPath(entry.filename)
        if path.is_absolute() or ".." in path.parts:
            raise ValueError(f"unsafe source archive path: {entry.filename}")
        target = root.joinpath(*path.parts)
        if entry.is_dir():
            target.mkdir(parents=True, exist_ok=True)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        with archive.open(entry) as source, target.open("wb") as dest:
            shutil.copyfileobj(source, dest)


def verified_bytes(root: pathlib.Path, entry: dict) -> bytes:
    relative = pathlib.PurePosixPath(entry["file"])
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError(f"unsafe package path: {relative}")
    data = (root / pathlib.Path(*relative.parts)).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if digest != entry["sha256"]:
        raise ValueError(f"upstream package integrity check failed: {relative}")
    if "size" in entry and entry["size"] != len(data):
        raise ValueError(f"upstream package size mismatch: {relative}")
    return data


def transfer(name: str, type_id: int, payload: bytes, category: str, app_id=None):
    if type_id == 18:
        url = "hh01/xfr/var?memtarget=1&policy=1"
    else:
        tokens = PY2RAM_TOKENS if name == "py2ram" else name_tokens(name)
        url = (
            f"hh01/xfr/var?name={url_encode_name(tokens)}&type={type_id}"
            "&memtarget=1&policy=1"
        )
    value = {
        "name": name,
        "type": type_id,
        "url": url,
        "category": category,
        "payload": base64.b64encode(payload).decode("ascii"),
        "size": len(payload),
    }
    if app_id:
        value["appId"] = app_id
    return value


def build_release(root: pathlib.Path) -> dict:
    tools = root / "evoker" / "tools"
    sys.path.insert(0, str(tools))
    sys.path.insert(0, str(root / "installer"))
    import evopack
    import mpypack
    import profiles

    jailbreak = root / "jailbreak"
    package = evopack.load_package(jailbreak)
    manifest = json.loads((jailbreak / "package.json").read_text(encoding="utf-8"))
    apps = []
    app_data = {}
    for app in manifest["apps"]:
        app_data[app["id"]] = verified_bytes(jailbreak, app)
        apps.append({
            "id": app["id"],
            "title": app["title"],
            "description": app["desc"],
            "size": app["size"],
        })

    targets = {}
    for os_version in SUPPORTED_OS:
        resident, modules, source = evopack.build_install_payload(
            jailbreak, package, os_version=os_version
        )
        module_type = profiles.module_type_for_os(os_version)
        transfers = [
            transfer(
                app["id"],
                15,
                binary_container(app_data[app["id"]], name_tokens(app["id"])),
                "app",
                app["id"],
            )
            for app in manifest["apps"]
        ]
        for name, raw in modules:
            if module_type == 15:
                transfers.append(transfer(name, module_type, raw, "module"))
            else:
                transfers.append(transfer(name, module_type, raw, "module"))
        transfers.append(
            transfer("evosetup", 15, source_container("evosetup", source), "setup")
        )
        py2ram_source = "".join(
            f"#{name.upper()}\r\n"
            for name in ["evosetup"] + [module for module, _ in modules]
        )
        transfers.append(
            transfer(
                "py2ram",
                15,
                source_container("PY2RAM", py2ram_source, PY2RAM_TOKENS),
                "bootstrap",
            )
        )
        targets[os_version] = {
            "moduleType": module_type,
            "residentSize": len(resident),
            "transfers": transfers,
        }
    return {
        "upstream": {
            "repository": "https://github.com/Adamkadaban/rEVOluTIon",
            "tag": UPSTREAM_TAG,
            "license": "GPL-3.0",
        },
        "supportedOS": list(SUPPORTED_OS),
        "apps": apps,
        "targets": targets,
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=pathlib.Path, default=pathlib.Path("install-payloads.json"))
    output = parser.parse_args().output
    request = urllib.request.Request(
        UPSTREAM_ARCHIVE,
        headers={"User-Agent": "rEVOluTIon-web-installer payload builder"},
    )
    with urllib.request.urlopen(request, timeout=60) as response:
        archive_bytes = response.read()
    with tempfile.TemporaryDirectory(prefix="rvo-payloads-") as temp:
        directory = pathlib.Path(temp)
        with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
            safe_extract(archive, directory)
        roots = list(directory.glob("rEVOluTIon-*"))
        if len(roots) != 1 or not (roots[0] / "jailbreak" / "package.json").is_file():
            raise RuntimeError("pinned upstream source archive has an unexpected layout")
        result = build_release(roots[0])
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {output} for upstream {UPSTREAM_TAG} ({UPSTREAM_COMMIT})")


if __name__ == "__main__":
    main()
