import * as assert from "node:assert/strict";
import type { PixelFormat, PixelRoute } from "../../src/config/ProxyConfig.js";
import { convertPixels } from "../../src/proxy/convertPixels.js";

function convert(
  route: Partial<PixelRoute>,
  format: PixelFormat,
  channels: number[],
  pixels: number,
): number[] {
  const source = new Uint8Array(512);
  source.set(channels, (route.sourceStart ?? 1) - 1);
  const frame = new Uint8Array(pixels * (format === "rgb" ? 3 : 4));
  const defaults = { targetStart: 1, targetEnd: pixels, sourceUniverse: 0, sourceStart: 1 };
  convertPixels({ ...defaults, sourceFormat: "rgb", ...route }, format, source, frame);
  return [...frame];
}

describe("convertPixels", () => {
  it("should copy RGB one to one by default", () => {
    assert.deepEqual(convert({}, "rgb", [1, 2, 3, 4, 5, 6], 2), [1, 2, 3, 4, 5, 6]);
  });

  it("should apply the dimmer to each color", () => {
    const channels = [255, 10, 20, 30, 128, 255, 100, 1, 0, 255, 255, 255];
    const expected = [10, 20, 30, 128, 50, 1, 0, 0, 0];
    assert.deepEqual(convert({ sourceFormat: "dimmer-rgb" }, "rgb", channels, 3), expected);
  });

  it("should move the common part of the color to white", () => {
    const channels = [255, 255, 255, 200, 100, 50, 255, 0, 0];
    const expected = [0, 0, 0, 255, 150, 50, 0, 50, 255, 0, 0, 0];
    assert.deepEqual(convert({}, "rgbw", channels, 3), expected);
  });

  it("should apply the dimmer before it calculates white", () => {
    const channels = [128, 255, 128, 64];
    assert.deepEqual(convert({ sourceFormat: "dimmer-rgb" }, "rgbw", channels, 1), [
      128 - 32,
      64 - 32,
      0,
      32,
    ]);
  });

  it("should show one input color on several pixels, the last group may be shorter", () => {
    const route = { pixelsPerInput: 2, sourceStart: 10 };
    const expected = [1, 2, 3, 1, 2, 3, 4, 5, 6];
    assert.deepEqual(convert(route, "rgb", [1, 2, 3, 4, 5, 6], 3), expected);
  });

  it("should write only the pixels of its route", () => {
    const route = { targetStart: 2, targetEnd: 2 };
    assert.deepEqual(convert(route, "rgb", [1, 2, 3, 4, 5, 6], 3), [0, 0, 0, 1, 2, 3, 0, 0, 0]);
  });
});
