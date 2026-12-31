import * as assert from "node:assert/strict";
import { sacnMulticastAddress, serializeSacnDataPacket } from "../src/index.js";

const cid = Uint8Array.from({ length: 16 }, (_, i) => i + 1);

describe("sACN data packet", () => {
  it("should match the E1.31 layout byte by byte", () => {
    const packet = serializeSacnDataPacket(Uint8Array.from([10, 20, 30]), {
      cid,
      sourceName: "Test",
      universe: 0x1234,
      sequence: 7,
      priority: 150,
    });
    const expected =
      "00100000" + // preamble, postamble
      "4153432d45312e3137000000" + // "ASC-E1.17"
      "7071" + // root length 113
      "00000004" +
      "0102030405060708090a0b0c0d0e0f10" +
      "705b" + // framing length 91
      "00000002" +
      "54657374".padEnd(128, "0") +
      "96" + // priority
      "0000" + // synchronization address
      "07" + // sequence
      "00" + // options
      "1234" +
      "700e" + // DMP length 14
      "02a1" +
      "0000" +
      "0001" +
      "0004" + // start code and 3 slots
      "00" +
      "0a141e";
    assert.equal(packet.toString("hex"), expected);
  });

  it("should produce 638 bytes for a full universe", () => {
    const options = { cid, sourceName: "Test", universe: 1, sequence: 0 };
    const packet = serializeSacnDataPacket(new Uint8Array(512), options);
    assert.equal(packet.length, 638);
    assert.equal(packet[108], 100, "default priority");
  });

  it("should set the stream terminated option", () => {
    const options = { cid, sourceName: "T", universe: 1, sequence: 0, streamTerminated: true };
    assert.equal(serializeSacnDataPacket(new Uint8Array(1), options)[112], 0x40);
  });

  it("should truncate a long source name and keep the null terminator", () => {
    const options = { cid, sourceName: "é".repeat(40), universe: 1, sequence: 0 };
    const packet = serializeSacnDataPacket(new Uint8Array(1), options);
    assert.equal(packet.toString("utf8", 44, 106), "é".repeat(31));
    assert.equal(packet[106], 0);
    assert.equal(packet[107], 0);
  });

  it("should reject values outside the allowed range", () => {
    const valid = { cid, sourceName: "T", universe: 1, sequence: 0 };
    const data = new Uint8Array(1);
    assert.throws(() => serializeSacnDataPacket(data, { ...valid, universe: 0 }), RangeError);
    assert.throws(() => serializeSacnDataPacket(data, { ...valid, universe: 64000 }), RangeError);
    assert.throws(() => serializeSacnDataPacket(data, { ...valid, priority: 201 }), RangeError);
    assert.throws(
      () => serializeSacnDataPacket(data, { ...valid, cid: new Uint8Array(15) }),
      RangeError,
    );
    assert.throws(() => serializeSacnDataPacket(new Uint8Array(0), valid), RangeError);
    assert.throws(() => serializeSacnDataPacket(new Uint8Array(513), valid), RangeError);
  });

  it("should map universes to multicast groups", () => {
    assert.equal(sacnMulticastAddress(1), "239.255.0.1");
    assert.equal(sacnMulticastAddress(63999), "239.255.249.255");
    assert.throws(() => sacnMulticastAddress(0), RangeError);
  });
});
