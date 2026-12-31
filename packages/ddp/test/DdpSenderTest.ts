import * as assert from "node:assert/strict";
import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { DdpSender, MAX_DDP_DATA_LENGTH, serializeDdpPacket } from "../src/index.js";

describe("serializeDdpPacket", () => {
  it("should write the header of an RGB packet", () => {
    const packet = serializeDdpPacket(Uint8Array.from([1, 2, 3]), {
      pixelFormat: "rgb",
      offset: 0x01020304,
      sequence: 9,
      push: true,
    });
    assert.equal(packet.toString("hex"), "41090b01010203040003010203");
  });

  it("should write the RGBW type and no push flag", () => {
    const packet = serializeDdpPacket(new Uint8Array(4), {
      pixelFormat: "rgbw",
      offset: 0,
      sequence: 0,
      push: false,
    });
    assert.equal(packet.toString("hex"), "40001b0100000000000400000000");
  });

  it("should reject data that does not fit into one packet", () => {
    const options = { pixelFormat: "rgb", offset: 0, sequence: 1, push: true } as const;
    assert.throws(
      () => serializeDdpPacket(new Uint8Array(MAX_DDP_DATA_LENGTH + 1), options),
      RangeError,
    );
  });
});

describe("DdpSender", () => {
  let display: Socket;
  let packets: Buffer[];
  let sender: DdpSender;

  beforeEach(async () => {
    packets = new Array<Buffer>();
    display = createSocket("udp4");
    display.on("message", (msg) => packets.push(msg));
    display.bind(0, "127.0.0.1");
    await once(display, "listening");
    const { port } = display.address();
    sender = new DdpSender({ targetAddress: "127.0.0.1", port, pixelFormat: "rgb" });
    await sender.waitReady();
  });

  afterEach(async () => {
    await sender.close();
    display.close();
  });

  async function sendFrame(length: number): Promise<Buffer[]> {
    const count = Math.ceil(length / MAX_DDP_DATA_LENGTH);
    packets.length = 0;
    const data = Uint8Array.from({ length }, (_, i) => i % 251);
    await new Promise<void>((resolve, reject) => {
      sender.sendFrame(data, (err) => (err ? reject(err) : resolve()));
    });
    while (packets.length < count) await once(display, "message");
    assert.deepEqual(Buffer.concat(packets.map((p) => p.subarray(10))), Buffer.from(data));
    return packets;
  }

  it("should split a frame and push only with the last packet", async () => {
    const sent = await sendFrame(3000);
    assert.deepEqual(
      sent.map((p) => [p[0], p.readUInt32BE(4), p.readUInt16BE(8)]),
      [
        [0x40, 0, 1440],
        [0x40, 1440, 1440],
        [0x41, 2880, 120],
      ],
    );
  });

  it("should not send an empty packet after a frame that fills its packets", async () => {
    const sent = await sendFrame(2 * MAX_DDP_DATA_LENGTH);
    assert.deepEqual(
      sent.map((p) => p[0]),
      [0x40, 0x41],
    );
  });

  it("should count sequences from 1 to 15 for each packet", async () => {
    const sequences = new Array<number>();
    for (let i = 0; i < 17; i++) sequences.push(...(await sendFrame(3)).map((p) => p[1]));
    assert.deepEqual(sequences, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1, 2]);
  });

  it("should close a sender that is not ready yet", async () => {
    const early = new DdpSender({ targetAddress: "127.0.0.1", pixelFormat: "rgb" });
    await early.close();
    await early.close();
  });

  it("should send a frame completely before it closes", async () => {
    const results = new Array<Error | null>();
    sender.sendFrame(new Uint8Array(3000), (error) => results.push(error));
    await sender.close();
    assert.deepEqual(results, [null]);
    while (packets.length < 3) await once(display, "message");
  });

  it("should drop data after close", async () => {
    await sender.close();
    sender.sendFrame(new Uint8Array(3), () => assert.fail("must not be sent"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(packets.length, 0);
  });
});
