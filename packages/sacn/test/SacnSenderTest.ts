import * as assert from "node:assert/strict";
import { createSocket, type Socket } from "node:dgram";
import { once } from "node:events";
import { SacnSender } from "../src/index.js";

const cid = new Uint8Array(16).fill(1);

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("SacnSender", () => {
  let receiver: Socket;
  let port: number;
  let packets: Buffer[];
  let sender: SacnSender | undefined;

  beforeEach(async () => {
    packets = new Array<Buffer>();
    receiver = createSocket("udp4");
    receiver.on("message", (msg) => packets.push(msg));
    receiver.bind(0, "127.0.0.1");
    await once(receiver, "listening");
    port = receiver.address().port;
  });

  afterEach(async () => {
    await sender?.close();
    sender = undefined;
    receiver.close();
  });

  function createSender(onError?: (error: Error) => void): SacnSender {
    return new SacnSender({ targetAddress: "127.0.0.1", port, cid, sourceName: "Test", onError });
  }

  it("should count sequence numbers per universe", async () => {
    sender = createSender();
    await sender.waitReady();
    sender.sendDmx(1, Uint8Array.from([1]));
    sender.sendDmx(1, Uint8Array.from([2]));
    sender.sendDmx(2, Uint8Array.from([3]));
    await delay(50);
    const seen = packets.map((p) => [p.readUInt16BE(113), p[111], p[126]]);
    assert.deepEqual(seen, [
      [1, 0, 1],
      [1, 1, 2],
      [2, 0, 3],
    ]);
  });

  it("should send three terminated packets with increasing sequence on close", async () => {
    sender = createSender();
    await sender.waitReady();
    sender.sendDmx(5, Uint8Array.from([9]));
    await sender.close();
    await delay(50);
    const seen = packets.map((p) => [p[111], p[112]]);
    assert.deepEqual(seen, [
      [0, 0],
      [1, 0x40],
      [2, 0x40],
      [3, 0x40],
    ]);
  });

  it("should start a new stream after the terminated packets if data follows at once", async () => {
    sender = createSender();
    await sender.waitReady();
    sender.sendDmx(5, Uint8Array.from([1]));
    const terminated = sender.terminate(5);
    sender.sendDmx(5, Uint8Array.from([2]));
    await terminated;
    await delay(50);
    const seen = packets.map((p) => [p[111], p[112], p[126]]);
    assert.deepEqual(seen, [
      [0, 0, 1],
      [1, 0x40, 1],
      [2, 0x40, 1],
      [3, 0x40, 1],
      [4, 0, 2],
    ]);
  });

  it("should terminate a stream only once", async () => {
    sender = createSender();
    await sender.waitReady();
    sender.sendDmx(5, Uint8Array.from([1]));
    await sender.terminate(5);
    await sender.terminate(5);
    await delay(50);
    assert.equal(packets.length, 4);
  });

  it("should not send terminated packets for an unused universe", async () => {
    sender = createSender();
    await sender.waitReady();
    await sender.terminate(5);
    await delay(50);
    assert.equal(packets.length, 0);
  });

  it("should report an invalid universe through onError", async () => {
    const errors = new Array<Error>();
    sender = createSender((err) => errors.push(err));
    await sender.waitReady();
    sender.sendDmx(0, Uint8Array.from([1]));
    await delay(20);
    assert.ok(errors[0] instanceof RangeError);
  });

  it("should reject waitReady for an unknown multicast interface", async () => {
    // 192.0.2.0/24 is reserved for documentation
    const options = { multicastInterface: "192.0.2.1", cid, sourceName: "Test" };
    sender = new SacnSender(options);
    await assert.rejects(sender.waitReady());
  });
});
