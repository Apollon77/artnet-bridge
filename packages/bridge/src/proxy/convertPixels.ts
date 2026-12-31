import { DDP_BYTES_PER_PIXEL } from "@artnet-bridge/ddp";
import { type PixelFormat, type PixelRoute, SOURCE_CHANNELS } from "../config/ProxyConfig.js";

/**
 * Convert the input colors of a route and write them to its pixels.
 *
 * - The dimmer is multiplied into the color, because the target has no dimmer.
 * - For RGBW, the part that red, green and blue have in common is moved to white.
 *
 * @param source - all 512 channels of the source universe
 * @param frame  - all pixels of the target
 */
export function convertPixels(
  route: PixelRoute,
  format: PixelFormat,
  source: Uint8Array,
  frame: Uint8Array,
): void {
  const { sourceFormat, sourceStart, targetStart, targetEnd, pixelsPerInput = 1 } = route;
  const hasDimmer = sourceFormat === "dimmer-rgb";
  const bytesPerPixel = DDP_BYTES_PER_PIXEL[format];

  for (let pixel = targetStart; pixel <= targetEnd; pixel++) {
    const input = Math.floor((pixel - targetStart) / pixelsPerInput);
    const start = sourceStart - 1 + input * SOURCE_CHANNELS[sourceFormat];
    const colorStart = hasDimmer ? start + 1 : start;
    const dimmer = hasDimmer ? source[start] : 255;
    const red = Math.round((source[colorStart] * dimmer) / 255);
    const green = Math.round((source[colorStart + 1] * dimmer) / 255);
    const blue = Math.round((source[colorStart + 2] * dimmer) / 255);

    const position = (pixel - 1) * bytesPerPixel;
    if (format === "rgbw") {
      const white = Math.min(red, green, blue);
      frame.set([red - white, green - white, blue - white, white], position);
    } else {
      frame.set([red, green, blue], position);
    }
  }
}
