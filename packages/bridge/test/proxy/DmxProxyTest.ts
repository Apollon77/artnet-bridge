import * as assert from "node:assert/strict";
import { createSocket, Socket } from "node:dgram";
import { once } from "node:events";
import { ArtNetReceiver, ArtNetSender, parsePacket } from "@artnet-bridge/artnet";
import { BridgeOrchestrator } from "../../src/BridgeOrchestrator.js";
import { CURRENT_CONFIG_VERSION } from "../../src/config/ConfigSchema.js";
import type { ProxyTargetConfig } from "../../src/config/ProxyConfig.js";
import { createDmxOutput } from "../../src/proxy/DmxOutput.js";
import { DmxProxy } from "../../src/proxy/DmxProxy.js";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort(): Promise<number> {
  const socket = createSocket("udp4");
  socket.bind(0, "127.0.0.1");
  await once(socket, "listening");
  const { port } = socket.address();
  socket.close();
  await once(socket, "close");
  return port;
}

const route = {
  targetUniverse: 3,
  targetStart: 1,
  targetEnd: 4,
  sourceUniverse: 0,
  sourceStart: 11,
};

describe("DMX proxy", () => {
  let target: Socket;
  let targetPort: number;
  let received: Buffer[];
  let artnetPort: number;
  let orchestrator: BridgeOrchestrator | undefined;
  let sender: ArtNetSender;
  let receiver: ArtNetReceiver | undefined;

  beforeEach(async () => {
    received = new Array<Buffer>();
    target = createSocket("udp4");
    target.on("message", (msg) => received.push(msg));
    target.bind(0, "127.0.0.1");
    await once(target, "listening");
    targetPort = target.address().port;

    artnetPort = await freePort();
    sender = new ArtNetSender({ targetAddress: "127.0.0.1", port: artnetPort });
    await sender.waitReady();
  });

  afterEach(async () => {
    await orchestrator?.stop();
    orchestrator = undefined;
    sender.close();
    target.close();
  });

  async function start(proxyTargets: ProxyTargetConfig[]): Promise<BridgeOrchestrator> {
    const artnet = new ArtNetReceiver({ bindAddress: "127.0.0.1", port: artnetPort });
    receiver = artnet;
    const config = {
      version: CURRENT_CONFIG_VERSION,
      artnet: { bindAddress: "127.0.0.1", port: artnetPort },
      web: { port: 0, enabled: false },
      bridges: [],
      proxyTargets,
    };
    orchestrator = new BridgeOrchestrator(config, artnet, new Map(), { statsIntervalSec: 0 });
    await orchestrator.start();
    return orchestrator;
  }

  function artnetTarget(): ProxyTargetConfig {
    return {
      id: "a",
      protocol: "artnet",
      delivery: "unicast",
      address: "127.0.0.1",
      port: targetPort,
      routes: [route],
    };
  }

  function sendChannels(): void {
    const data = new Uint8Array(512);
    data.set([1, 2, 3, 4], 10);
    sender.sendDmx(0, data);
  }

  it("should forward a channel range as Art-Net", async () => {
    const running = await start([
      {
        id: "a",
        name: "Node",
        protocol: "artnet",
        delivery: "unicast",
        address: "127.0.0.1",
        port: targetPort,
        routes: [route],
      },
    ]);
    assert.equal(running.getStatus().proxyTargets[0].active, false);
    sendChannels();
    await delay(100);

    const packet = parsePacket(received[0]);
    assert.ok(packet?.opcode === 0x5000);
    assert.equal(packet.universe, 3);
    assert.equal(packet.sequence, 1);
    assert.deepEqual([...packet.data], [1, 2, 3, 4]);

    const [status] = running.getStatus().proxyTargets;
    assert.equal(status.name, "Node");
    assert.equal(status.destination, `127.0.0.1:${targetPort}`);
    assert.equal(status.active, true);
    assert.equal(status.framesSent, 1);
  });

  it("should forward a channel range as sACN and terminate the stream on stop", async () => {
    const running = await start([
      {
        id: "s",
        protocol: "sacn",
        delivery: "unicast",
        address: "127.0.0.1",
        port: targetPort,
        priority: 120,
        routes: [route],
      },
    ]);
    sendChannels();
    await delay(100);
    assert.equal(received.length, 1);
    assert.equal(received[0].readUInt16BE(113), 3);
    assert.equal(received[0][108], 120);
    assert.deepEqual([...received[0].subarray(126)], [1, 2, 3, 4]);

    await running.stop();
    await delay(50);
    assert.equal(received.length, 4);
    assert.equal(received[3][112], 0x40);
  });

  it("should send the pixels of several universes to a DDP device as one frame", async () => {
    const pixels = { sourceStart: 11, sourceFormat: "dimmer-rgb" } as const;
    const running = await start([
      {
        id: "d",
        protocol: "ddp",
        delivery: "unicast",
        address: "127.0.0.1",
        port: targetPort,
        pixelFormat: "rgbw",
        routes: [
          { ...pixels, targetStart: 1, targetEnd: 2, sourceUniverse: 0, pixelsPerInput: 2 },
          { ...pixels, targetStart: 3, targetEnd: 3, sourceUniverse: 1 },
        ],
      },
    ]);
    const data = new Uint8Array(512);
    data.set([255, 30, 20, 10], 10);
    sender.sendDmx(0, data);
    data.set([255, 1, 2, 3], 10);
    sender.sendDmx(1, data);
    await delay(100);

    assert.equal(received.length, 1);
    assert.deepEqual([...received[0].subarray(0, 10)], [0x41, 1, 0x1b, 1, 0, 0, 0, 0, 0, 12]);
    assert.deepEqual([...received[0].subarray(10)], [20, 10, 0, 10, 20, 10, 0, 10, 0, 1, 2, 1]);
    const [status] = running.getStatus().proxyTargets;
    assert.equal(status.destination, `127.0.0.1:${targetPort}`);
    assert.equal(status.framesSent, 1);
  });

  it("should report the source channels of pixels", () => {
    const pixels = { targetStart: 1, targetEnd: 21, sourceUniverse: 5, sourceStart: 11 };
    const routes = [
      { ...pixels, sourceFormat: "dimmer-rgb", pixelsPerInput: 10 },
      { ...pixels, targetStart: 22, targetEnd: 23, sourceStart: 101, sourceFormat: "rgb" },
    ];
    const proxy = new DmxProxy([
      { ...artnetTarget(), protocol: "ddp", pixelFormat: "rgb", routes },
    ]);
    assert.deepEqual(
      [...proxy.sourceChannels],
      [
        [
          5,
          [
            { start: 11, end: 22 },
            { start: 101, end: 106 },
          ],
        ],
      ],
    );
  });

  it("should start a DDP target that has no routes yet", () => {
    const target = { ...artnetTarget(), protocol: "ddp", pixelFormat: "rgb", routes: [] };
    const [status] = new DmxProxy([target]).getStatus();
    assert.equal(status.error, undefined);
    assert.equal(status.active, false);
  });

  it("should not use its own Art-Net output as input", async () => {
    const arrivals = new Array<number>();
    const running = await start([
      {
        id: "loop",
        protocol: "artnet",
        delivery: "unicast",
        address: "127.0.0.1",
        port: artnetPort,
        routes: [{ ...route, targetUniverse: 0 }],
      },
    ]);
    receiver?.on("packet", (_packet, source) => arrivals.push(source.port));
    sendChannels();
    await delay(150);
    const status = running.getStatus();
    assert.equal(arrivals.length, 2, "the controller frame and our own output arrive");
    assert.equal(status.artnet.frameCount, 1, "only the frame of the controller counts");
    assert.equal(status.proxyTargets[0].framesSent, 1);
  });

  it("should announce proxy source universes to controllers", async () => {
    const replies = new Array<number[]>();
    const artnet = new ArtNetReceiver({ bindAddress: "127.0.0.1", port: artnetPort });
    artnet.on("pollReply", (_target, universes) => replies.push(universes));
    const proxyTargets: ProxyTargetConfig[] = [
      {
        id: "s",
        protocol: "sacn",
        delivery: "multicast",
        routes: [{ ...route, sourceUniverse: 2 }],
      },
    ];
    const config = {
      version: CURRENT_CONFIG_VERSION,
      artnet: { bindAddress: "127.0.0.1", port: artnetPort },
      web: { port: 0, enabled: false },
      bridges: [],
      proxyTargets,
    };
    orchestrator = new BridgeOrchestrator(config, artnet, new Map(), { statsIntervalSec: 0 });
    await orchestrator.start();
    sender.sendPoll();
    await delay(50);
    assert.deepEqual(replies, [[2]]);
  });

  it("should forward channels that a shorter frame does not contain", async () => {
    await start([artnetTarget()]);
    sendChannels();
    await delay(60);
    sender.sendDmx(0, Uint8Array.from([9, 9]));
    await delay(60);
    const packet = parsePacket(received[1]);
    assert.ok(packet?.opcode === 0x5000);
    assert.deepEqual([...packet.data], [1, 2, 3, 4]);
  });

  it("should not mistake a controller with the same source port for its own output", async () => {
    const proxy = new DmxProxy([artnetTarget()]);
    await proxy.start();
    try {
      const status = proxy.getStatus();
      assert.equal(status[0].running, true);
      proxy.handleDmx(0, new Uint8Array(512));
      const [, info] = await once(target, "message");
      assert.equal(proxy.isOwnPacket({ address: "127.0.0.1", port: info.port }), true);
      assert.equal(proxy.isOwnPacket({ address: "192.0.2.1", port: info.port }), false);
      assert.equal(proxy.isOwnPacket({ address: "127.0.0.1", port: info.port + 1 }), false);
    } finally {
      await proxy.stop();
    }
  });

  it("should skip sequence 0 when the Art-Net sequence wraps", async () => {
    const output = createDmxOutput(artnetTarget(), assert.ifError);
    await output.start();
    for (let i = 0; i < 256; i++) {
      await new Promise((resolve) => output.send(3, new Uint8Array(4), resolve));
    }
    await delay(50);
    await output.stop();
    const sequences = received.map((data) => data[12]);
    assert.deepEqual([sequences[0], sequences[254], sequences[255]], [1, 255, 1]);
  });

  it("should terminate the sACN stream and send nothing more when the source is silent", async () => {
    const proxy = new DmxProxy([{ ...artnetTarget(), protocol: "sacn" }], {
      keepAliveMs: 20,
      sourceTimeoutMs: 60,
    });
    await proxy.start();
    try {
      proxy.handleDmx(0, new Uint8Array(512));
      await delay(200);
      assert.deepEqual(
        received.slice(-3).map((data) => data[112]),
        [0x40, 0x40, 0x40],
      );
      assert.equal(proxy.getStatus()[0].active, false);
    } finally {
      await proxy.stop();
    }
  });

  it("should send nothing after stop", async () => {
    const proxy = new DmxProxy([artnetTarget()], { keepAliveMs: 20 });
    await proxy.start();
    proxy.handleDmx(0, new Uint8Array(512));
    await proxy.stop();
    assert.equal(proxy.getStatus()[0].active, false);
    await delay(20);
    const count = received.length;
    proxy.handleDmx(0, new Uint8Array(512));
    await delay(60);
    assert.equal(received.length, count);
    assert.equal(proxy.getStatus()[0].active, false);
  });

  it("should log values on input channels that no route uses", async () => {
    await start([artnetTarget()]);
    const lines = new Array<unknown>();
    const originalWarn = console.warn;
    console.warn = (line: unknown) => lines.push(line);
    try {
      const data = new Uint8Array(512);
      data.set([5, 5], 13); // Channels 14 and 15, the route reads 11-14
      sender.sendDmx(0, data);
      await delay(60);
    } finally {
      console.warn = originalWarn;
    }
    assert.equal(lines.length, 1);
    assert.match(String(lines[0]), /Universe 0: unmapped channels 15 received/);
  });

  it("should start with a section that is no array and report the error", () => {
    const [status] = new DmxProxy({ id: "x" }).getStatus();
    assert.match(status.error ?? "", /must be an array/);
  });

  for (const protocol of ["artnet", "sacn", "ddp"]) {
    it(`should report failed ${protocol} sends once in the log and in the status`, async () => {
      const proxy = new DmxProxy([
        {
          id: "a",
          protocol,
          delivery: "unicast",
          address: "127.0.0.1",
          port: targetPort,
          pixelFormat: "rgb",
          routes: [{ ...route, sourceFormat: "rgb" }],
        },
      ]);
      const logged = new Array<unknown[]>();
      const originalError = console.error;
      const originalSend = Socket.prototype.send;
      await proxy.start();
      console.error = (...args: unknown[]) => logged.push(args);
      Socket.prototype.send = function (...args: unknown[]) {
        const callback = args.at(-1);
        // Node puts the destination into the message, so it differs between universes
        const error = new Error(`send ENETUNREACH ${logged.length}`);
        if (typeof callback === "function") process.nextTick(callback, error);
      };
      try {
        proxy.handleDmx(0, new Uint8Array(512));
        await delay(40);
        proxy.handleDmx(0, new Uint8Array(512));
        await delay(40);
        const [status] = proxy.getStatus();
        assert.match(status.error ?? "", /ENETUNREACH/);
        assert.equal(status.framesSent, 0);
        assert.equal(logged.length, 1);
      } finally {
        Socket.prototype.send = originalSend;
        console.error = originalError;
        await proxy.stop();
      }
    });
  }

  it("should keep other targets running when one cannot start or is invalid", async () => {
    const proxy = new DmxProxy([
      { id: "invalid", protocol: "artnet" },
      {
        id: "broken",
        protocol: "sacn",
        delivery: "multicast",
        interfaceAddress: "192.0.2.1",
        routes: [route],
      },
      {
        id: "good",
        protocol: "artnet",
        delivery: "unicast",
        address: "127.0.0.1",
        port: targetPort,
        routes: [route],
      },
    ]);
    await proxy.start();
    try {
      proxy.handleDmx(0, new Uint8Array(512));
      await delay(50);
      const [broken, good, invalid] = proxy.getStatus();
      assert.equal(invalid.id, "invalid");
      assert.equal(invalid.running, false);
      assert.match(invalid.error ?? "", /delivery must be/);
      assert.equal(broken.id, "broken");
      assert.equal(broken.running, false);
      assert.ok(broken.error);
      assert.equal(broken.framesSent, 0);
      assert.equal(good.running, true);
      assert.equal(good.framesSent, 1);
      assert.equal(received.length, 1);
    } finally {
      await proxy.stop();
    }
  });
});
