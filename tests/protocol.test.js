const assert = require("node:assert/strict");
const test = require("node:test");
const protocol = require("../protocol.js");

test("encodes and decodes Kermit data containing controls and repeated bytes", () => {
  const input = Uint8Array.from([
    0x00, 0x01, 0x0d, 0x23, 0x7e, 0x7f,
    ...new Array(95).fill(0x41),
    ...Array.from({ length: 250 }, (_, i) => i & 0xff),
  ]);
  const chunks = protocol.encodeChunks(input, 47);
  assert.ok(chunks.every((chunk) => chunk.length <= 47));
  const encoded = Uint8Array.from(chunks.flatMap((chunk) => [...chunk]));
  assert.deepEqual(protocol.decode(encoded), input);
});

test("round-trips short and extended Kermit packets", () => {
  for (const data of [Uint8Array.of(1, 2, 3), new Uint8Array(2048).fill(0x5a)]) {
    const packet = protocol.makePacket(17, "D", data);
    const decoded = protocol.parsePacket(packet);
    assert.equal(decoded.sequence, 17);
    assert.equal(decoded.type, "D");
    assert.deepEqual(decoded.data, data);
  }
});

test("decodes definite and indefinite CBOR responses", () => {
  const definite = Uint8Array.from([0xa1, 0x61, 0x78, 0x18, 0x2a]);
  assert.equal(protocol.decodeCborMap(definite).x, 42);

  const indefinite = Uint8Array.from([
    0xbf, 0x64, 0x64, 0x61, 0x74, 0x61, 0x9f, 0x01, 0x02, 0xff, 0xff,
  ]);
  assert.deepEqual(protocol.decodeCborMap(indefinite).data, [1, 2]);
});
