import * as assert from "node:assert/strict";
import type { DmxOutput } from "../../src/proxy/DmxOutput.js";
import { ProxyUniverse, type ProxyUniverseTiming } from "../../src/proxy/ProxyUniverse.js";

class RecordingOutput implements DmxOutput {
  readonly sent = new Array<{ universe: number; data: number[]; time: number }>();
  readonly ended = new Array<number>();
  async start(): Promise<void> {}
  send(universe: number, data: Uint8Array): void {
    this.sent.push({ universe, data: [...data], time: performance.now() });
  }
  async endUniverse(universe: number): Promise<void> {
    this.ended.push(universe);
  }
  async stop(): Promise<void> {}
}

function source(values: Record<number, number>): Uint8Array {
  const data = new Uint8Array(512);
  for (const [channel, value] of Object.entries(values)) data[Number(channel) - 1] = value;
  return data;
}

async function waitUntil(condition: () => boolean): Promise<void> {
  const deadline = performance.now() + 5000;
  while (!condition()) {
    assert.ok(performance.now() < deadline, "condition not reached in time");
    await delay(5);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe("ProxyUniverse", () => {
  let output: RecordingOutput;
  let universe: ProxyUniverse;

  const routes = [
    { targetUniverse: 7, targetStart: 2, targetEnd: 3, sourceUniverse: 0, sourceStart: 101 },
    { targetUniverse: 7, targetStart: 5, targetEnd: 5, sourceUniverse: 1, sourceStart: 512 },
  ];

  beforeEach(() => {
    output = new RecordingOutput();
  });

  afterEach(() => universe.stop());

  function create(timing?: ProxyUniverseTiming): void {
    universe = new ProxyUniverse(7, routes, output, () => undefined, timing);
  }

  it("should combine ranges of several source universes", async () => {
    create();
    universe.handleSource(0, source({ 100: 9, 101: 11, 102: 12, 103: 9 }));
    universe.handleSource(0, source({ 101: 21, 102: 22 }));
    assert.equal(output.sent.length, 0, "waits for the first frame of the other source");
    universe.handleSource(1, source({ 511: 9, 512: 55 }));
    assert.equal(output.sent[0].universe, 7);
    assert.deepEqual(output.sent[0].data, [0, 21, 22, 0, 55]);
  });

  it("should send without a source universe that stays silent", async () => {
    create({ collectMs: 30 });
    universe.handleSource(0, source({ 101: 11 }));
    await waitUntil(() => output.sent.length > 0);
    assert.deepEqual(output.sent[0].data, [0, 11, 0, 0, 0]);
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    universe.handleSource(0, source({ 101: 12 }));
    assert.equal(output.sent.length, 2, "no second wait while active");
  });

  it("should ignore universes without a route", () => {
    create();
    universe.handleSource(3, source({ 101: 1 }));
    assert.equal(output.sent.length, 0);
    assert.equal(universe.active, false);
  });

  it("should limit the frame rate and still send the latest values", async () => {
    create({ collectMs: 0 });
    universe.handleSource(1, source({}));
    for (let value = 1; value <= 10; value++) universe.handleSource(0, source({ 101: value }));
    assert.equal(output.sent.length, 1);
    await waitUntil(() => output.sent.length > 1);
    assert.equal(output.sent.length, 2);
    assert.equal(output.sent[1].data[1], 10);
    assert.ok(output.sent[1].time - output.sent[0].time >= 20);
  });

  it("should repeat unchanged data and stop after the source is silent", async () => {
    create({ keepAliveMs: 30, sourceTimeoutMs: 600 });
    universe.handleSource(0, source({ 101: 1 }));
    universe.handleSource(1, source({}));
    await waitUntil(() => output.sent.length >= 2);
    assert.equal(universe.active, true);
    assert.deepEqual(output.ended, []);
    await waitUntil(() => !universe.active);
    assert.ok(performance.now() - output.sent[0].time >= 600);
    assert.deepEqual(output.ended, [7]);

    const count = output.sent.length;
    await delay(80);
    assert.equal(output.sent.length, count, "no frames after the timeout");

    universe.handleSource(0, source({ 101: 2 }));
    universe.handleSource(1, source({}));
    assert.equal(output.sent.length, count + 1, "sending resumes with the source");
  });

  it("should not send old values of a source that did not return after a timeout", async () => {
    create({ keepAliveMs: 10, sourceTimeoutMs: 30, collectMs: 10 });
    universe.handleSource(0, source({ 101: 10 }));
    universe.handleSource(1, source({ 512: 200 }));
    await waitUntil(() => !universe.active);
    const count = output.sent.length;
    universe.handleSource(0, source({ 101: 11 }));
    await waitUntil(() => output.sent.length > count);
    assert.deepEqual(output.sent[count].data, [0, 11, 0, 0, 0]);
  });

  it("should send at once again after a delayed frame", async () => {
    create({ collectMs: 0 });
    universe.handleSource(0, source({ 101: 1 }));
    universe.handleSource(1, source({}));
    universe.handleSource(0, source({ 101: 2 }));
    await waitUntil(() => output.sent.length === 2);
    await waitUntil(() => performance.now() - output.sent[1].time > 25);
    universe.handleSource(0, source({ 101: 3 }));
    assert.equal(output.sent.length, 3);
    assert.equal(output.sent[2].data[1], 3);
  });

  it("should repeat data within the 800 to 1000 ms both protocols recommend", async () => {
    create();
    universe.handleSource(0, source({}));
    universe.handleSource(1, source({}));
    await delay(700);
    assert.equal(output.sent.length, 1);
    await waitUntil(() => output.sent.length > 1);
    assert.ok(output.sent[1].time - output.sent[0].time < 1400);
  });

  it("should not send after stop", async () => {
    create({ keepAliveMs: 20 });
    universe.handleSource(0, source({ 101: 1 }));
    universe.handleSource(1, source({}));
    universe.handleSource(0, source({ 101: 2 }));
    universe.stop();
    await delay(60);
    assert.equal(output.sent.length, 1);
  });
});
