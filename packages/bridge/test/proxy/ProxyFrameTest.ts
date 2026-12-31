import * as assert from "node:assert/strict";
import {
  type FrameInput,
  type FrameOutput,
  ProxyFrame,
  type ProxyFrameTiming,
} from "../../src/proxy/ProxyFrame.js";

class RecordingOutput implements FrameOutput {
  readonly sent = new Array<{ data: number[]; time: number }>();
  ended = 0;
  send(data: Uint8Array): void {
    this.sent.push({ data: [...data], time: performance.now() });
  }
  async end(): Promise<void> {
    this.ended++;
  }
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

describe("ProxyFrame", () => {
  let output: RecordingOutput;
  let frame: ProxyFrame;

  const inputs: FrameInput[] = [
    {
      sourceUniverse: 0,
      write: (source, data) => data.set(source.subarray(100, 102), 1),
    },
    {
      sourceUniverse: 1,
      write: (source, data) => data.set(source.subarray(511, 512), 4),
    },
  ];

  beforeEach(() => {
    output = new RecordingOutput();
  });

  afterEach(() => frame.stop());

  function create(timing?: ProxyFrameTiming): void {
    frame = new ProxyFrame(5, inputs, output, () => undefined, timing);
  }

  it("should combine ranges of several source universes", async () => {
    create();
    frame.handleSource(0, source({ 100: 9, 101: 11, 102: 12, 103: 9 }));
    frame.handleSource(0, source({ 101: 21, 102: 22 }));
    assert.equal(output.sent.length, 0, "waits for the first frame of the other source");
    frame.handleSource(1, source({ 511: 9, 512: 55 }));
    assert.deepEqual(output.sent[0].data, [0, 21, 22, 0, 55]);
  });

  it("should send without a source universe that stays silent", async () => {
    create({ collectMs: 30 });
    frame.handleSource(0, source({ 101: 11 }));
    await waitUntil(() => output.sent.length > 0);
    assert.deepEqual(output.sent[0].data, [0, 11, 0, 0, 0]);
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    frame.handleSource(0, source({ 101: 12 }));
    assert.equal(output.sent.length, 2, "no second wait while active");
  });

  it("should ignore universes without a route", () => {
    create();
    frame.handleSource(3, source({ 101: 1 }));
    assert.equal(output.sent.length, 0);
    assert.equal(frame.active, false);
  });

  it("should limit the frame rate and still send the latest values", async () => {
    create({ collectMs: 0 });
    frame.handleSource(1, source({}));
    for (let value = 1; value <= 10; value++) frame.handleSource(0, source({ 101: value }));
    assert.equal(output.sent.length, 1);
    await waitUntil(() => output.sent.length > 1);
    assert.equal(output.sent.length, 2);
    assert.equal(output.sent[1].data[1], 10);
    assert.ok(output.sent[1].time - output.sent[0].time >= 20);
  });

  it("should repeat unchanged data and stop after the source is silent", async () => {
    create({ keepAliveMs: 30, sourceTimeoutMs: 600 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    await waitUntil(() => output.sent.length >= 2);
    assert.equal(frame.active, true);
    assert.equal(output.ended, 0);
    await waitUntil(() => !frame.active);
    assert.ok(performance.now() - output.sent[0].time >= 600);
    assert.equal(output.ended, 1);

    const count = output.sent.length;
    await delay(80);
    assert.equal(output.sent.length, count, "no frames after the timeout");

    frame.handleSource(0, source({ 101: 2 }));
    frame.handleSource(1, source({}));
    assert.equal(output.sent.length, count + 1, "sending resumes with the source");
  });

  it("should not send old values of a source that did not return after a timeout", async () => {
    create({ keepAliveMs: 10, sourceTimeoutMs: 30, collectMs: 10 });
    frame.handleSource(0, source({ 101: 10 }));
    frame.handleSource(1, source({ 512: 200 }));
    await waitUntil(() => !frame.active);
    const count = output.sent.length;
    frame.handleSource(0, source({ 101: 11 }));
    await waitUntil(() => output.sent.length > count);
    assert.deepEqual(output.sent[count].data, [0, 11, 0, 0, 0]);
  });

  it("should send at once again after a delayed frame", async () => {
    create({ collectMs: 0, frameWaitMs: 0 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    frame.handleSource(0, source({ 101: 2 }));
    await waitUntil(() => output.sent.length === 2);
    await waitUntil(() => performance.now() - output.sent[1].time > 25);
    frame.handleSource(0, source({ 101: 3 }));
    assert.equal(output.sent.length, 3);
    assert.equal(output.sent[2].data[1], 3);
  });

  it("should repeat data within the 800 to 1000 ms both protocols recommend", async () => {
    create();
    frame.handleSource(0, source({}));
    frame.handleSource(1, source({}));
    await delay(700);
    assert.equal(output.sent.length, 1);
    await waitUntil(() => output.sent.length > 1);
    assert.ok(output.sent[1].time - output.sent[0].time < 1400);
  });

  it("should send at once with a wait of 0", async () => {
    create({ frameWaitMs: 0 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({ 512: 1 }));
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    frame.handleSource(0, source({ 101: 2 }));
    assert.deepEqual(output.sent.at(-1)?.data, [0, 2, 0, 0, 1]);
  });

  it("should wait 15 ms by default", async () => {
    create();
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    const start = performance.now();
    frame.handleSource(0, source({ 101: 2 }));
    assert.equal(output.sent.length, 1);
    await waitUntil(() => output.sent.length === 2);
    assert.ok(output.sent[1].time - start >= 14);
  });

  it("should wait for the other source universe before it sends", async () => {
    create({ frameWaitMs: 1000 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({ 512: 1 }));
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    frame.handleSource(0, source({ 101: 2 }));
    assert.equal(output.sent.length, 1);
    frame.handleSource(1, source({ 512: 2 }));
    assert.equal(output.sent.length, 2, "complete, so it is sent before the wait ends");
    assert.deepEqual(output.sent[1].data, [0, 2, 0, 0, 2]);
  });

  it("should wait only once for a source universe that became silent", async () => {
    create({ frameWaitMs: 60 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    const start = performance.now();
    frame.handleSource(0, source({ 101: 2 }));
    await waitUntil(() => output.sent.length === 2);
    assert.ok(output.sent[1].time - start >= 55, "the first frame waits");
    await waitUntil(() => performance.now() - output.sent[1].time > 25);
    frame.handleSource(0, source({ 101: 3 }));
    assert.equal(output.sent.length, 3, "the next one does not");
  });

  it("should still wait for all source universes after repeated frames", async () => {
    create({ frameWaitMs: 1000, keepAliveMs: 30 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    await waitUntil(() => output.sent.length >= 3);
    await waitUntil(() => performance.now() - (output.sent.at(-1)?.time ?? 0) > 24);
    const count = output.sent.length;
    frame.handleSource(0, source({ 101: 2 }));
    assert.equal(output.sent.length, count);
    frame.handleSource(1, source({ 512: 2 }));
    assert.deepEqual(output.sent.at(-1)?.data, [0, 2, 0, 0, 2]);
  });

  it("should wait for every source universe again after stop", () => {
    create();
    frame.handleSource(0, source({ 101: 1 }));
    frame.stop();
    frame.handleSource(1, source({ 512: 1 }));
    assert.equal(output.sent.length, 0);
  });

  it("should not mix the next image into a finished frame", async () => {
    create({ frameWaitMs: 1000 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({ 512: 1 }));
    frame.handleSource(0, source({ 101: 2 }));
    frame.handleSource(1, source({ 512: 2 }));
    frame.handleSource(0, source({ 101: 3 }));
    await waitUntil(() => output.sent.length === 2);
    assert.deepEqual(output.sent[1].data, [0, 2, 0, 0, 2]);
  });

  it("should not extend the wait when a source universe repeats", async () => {
    create({ frameWaitMs: 60 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    const start = performance.now();
    const repeat = setInterval(() => frame.handleSource(0, source({ 101: 2 })), 10);
    try {
      await waitUntil(() => output.sent.length === 2);
    } finally {
      clearInterval(repeat);
    }
    assert.ok(performance.now() - start < 200);
  });

  it("should wait again for a source universe that returns", async () => {
    create({ frameWaitMs: 60 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    frame.handleSource(0, source({ 101: 2 }));
    await waitUntil(() => output.sent.length === 2);
    frame.handleSource(1, source({ 512: 3 }));
    frame.handleSource(0, source({ 101: 3 }));
    await waitUntil(() => output.sent.length === 3);
    await waitUntil(() => performance.now() - output.sent[2].time > 70);
    const count = output.sent.length;
    frame.handleSource(0, source({ 101: 4 }));
    assert.equal(output.sent.length, count, "waits for the returned one");
    frame.handleSource(1, source({ 512: 4 }));
    assert.deepEqual(output.sent.at(-1)?.data, [0, 4, 0, 0, 4]);
  });

  it("should not send a frame from before stop after a restart", async () => {
    create();
    for (const value of [1, 2]) {
      frame.handleSource(0, source({ 101: value }));
      frame.handleSource(1, source({}));
    }
    frame.stop();
    await waitUntil(() => performance.now() - output.sent[0].time > 25);
    frame.handleSource(0, source({ 101: 3 }));
    assert.equal(output.sent.length, 1);
  });

  it("should collect for the full time after a restart", async () => {
    create({ collectMs: 60 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.stop();
    await new Promise<void>((resolve) => setTimeout(resolve, 70));
    frame.handleSource(0, source({ 101: 2 }));
    assert.equal(output.sent.length, 0);
    await waitUntil(() => output.sent.length === 1);
  });

  it("should not send after stop", async () => {
    create({ keepAliveMs: 20 });
    frame.handleSource(0, source({ 101: 1 }));
    frame.handleSource(1, source({}));
    frame.handleSource(0, source({ 101: 2 }));
    frame.stop();
    await delay(60);
    assert.equal(output.sent.length, 1);
  });
});
