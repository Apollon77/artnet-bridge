import * as assert from "node:assert/strict";
import { Socket } from "node:dgram";
import { once } from "node:events";
import {
  ArtNetReceiver,
  type ArtPollReplyPacket,
  ArtNetSender,
  parsePacket,
} from "../src/index.js";

describe("ArtPollReply announcement", () => {
  const originalSend = Socket.prototype.send;
  let receiver: ArtNetReceiver;
  let sender: ArtNetSender;

  beforeEach(async () => {
    const port = 10000 + Math.floor(Math.random() * 50000);
    receiver = new ArtNetReceiver({ port, bindAddress: "127.0.0.1" });
    await receiver.start();
    sender = new ArtNetSender({ targetAddress: "127.0.0.1", port });
    await sender.waitReady();
  });

  afterEach(async () => {
    Socket.prototype.send = originalSend;
    sender.close();
    await receiver.stop();
  });

  async function poll(
    universes: number[],
  ): Promise<{ replies: ArtPollReplyPacket[]; event: unknown }> {
    receiver.setOutputUniverses(universes);
    const replies = new Array<ArtPollReplyPacket>();
    // Replies always go to port 6454, which real Art-Net software may use on this host
    receiver.once("poll", () => {
      Socket.prototype.send = (...args: unknown[]) => {
        const packet = Buffer.isBuffer(args[0]) ? parsePacket(args[0]) : undefined;
        if (packet?.opcode === 0x2100 && args[4] === "127.0.0.1") replies.push(packet);
      };
    });
    const answered = once(receiver, "pollReply");
    sender.sendPoll();
    const [, event] = await answered;
    return { replies, event };
  }

  function announced(reply: ArtPollReplyPacket): number[] {
    return reply.swOut
      .slice(0, reply.numPorts)
      .map((port) => (reply.netSwitch << 8) | (reply.subSwitch << 4) | port);
  }

  it("should announce every universe, one page per 4 ports and block of 16", async () => {
    const universes = [0, 1, 2, 3, 4, 20, 0x7fff];
    const { replies, event } = await poll(universes);
    assert.deepEqual(replies.map(announced), [[0, 1, 2, 3], [4], [20], [0x7fff]]);
    assert.deepEqual(
      replies.map((r) => r.bindIndex),
      [1, 2, 3, 4],
    );
    assert.deepEqual(replies[1].portTypes, [0x80, 0, 0, 0]);
    assert.deepEqual(event, universes);
  });

  it("should answer with one empty page without universes", async () => {
    const { replies } = await poll([]);
    assert.equal(replies.length, 1);
    assert.equal(replies[0].numPorts, 0);
  });
});
