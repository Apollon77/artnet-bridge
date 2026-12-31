import * as assert from "node:assert/strict";
import { UnmappedChannelLogger } from "../../src/dmx/UnmappedChannelLogger.js";

function frame(...channels: number[]): Uint8Array {
  const data = new Uint8Array(512);
  for (const channel of channels) data[channel - 1] = 1;
  return data;
}

describe("UnmappedChannelLogger", () => {
  const originalWarn = console.warn;
  let lines: string[];

  beforeEach(() => {
    lines = new Array<string>();
    console.warn = (line: string) => lines.push(line);
  });

  afterEach(() => {
    console.warn = originalWarn;
  });

  const mapped = new Map([[0, [{ start: 2, end: 4 }]]]);

  it("should log unmapped channels with a value, once per channel", () => {
    const logger = new UnmappedChannelLogger(mapped, 0);
    logger.check(0, frame(1, 2, 4, 5, 6, 512));
    logger.check(0, frame(1, 5));
    logger.check(0, frame(1, 9));
    assert.equal(lines.length, 2);
    assert.match(lines[0], /Universe 0: unmapped channels 1, 5-6, 512 received/);
    assert.match(lines[1], /unmapped channels 9 received/);
  });

  it("should stay silent for mapped channels, zeros and other universes", () => {
    const logger = new UnmappedChannelLogger(mapped, 0);
    logger.check(0, frame(2, 3, 4));
    logger.check(0, frame());
    logger.check(1, frame(1));
    assert.deepEqual(lines, []);
  });

  it("should collect channels until the next line is due", async () => {
    const logger = new UnmappedChannelLogger(mapped, 50);
    logger.check(0, frame(10));
    logger.check(0, frame(20));
    logger.check(0, frame(21));
    assert.equal(lines.length, 1);
    await new Promise((resolve) => setTimeout(resolve, 70));
    logger.check(0, frame());
    assert.match(lines[1], /unmapped channels 20-21 received/);
  });
});
