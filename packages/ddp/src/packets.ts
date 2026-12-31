/** UDP port on which displays receive DDP */
export const DDP_PORT = 4048;

/** Data bytes per packet, small enough for one Ethernet packet: 480 RGB or 360 RGBW pixels */
export const MAX_DDP_DATA_LENGTH = 1440;

const HEADER_LENGTH = 10;
const FLAG_VERSION_1 = 0x40;
const FLAG_PUSH = 0x01;
const ID_DEFAULT_OUTPUT = 1;

/** Order of the bytes of one pixel, 8 bits each */
export type DdpPixelFormat = "rgb" | "rgbw";

export const DDP_BYTES_PER_PIXEL: Record<DdpPixelFormat, number> = { rgb: 3, rgbw: 4 };

/** Bits 5-3: 1 = RGB, 3 = RGBW. Bits 2-0: 3 = 8 bits per element */
const DATA_TYPES: Record<DdpPixelFormat, number> = { rgb: 0b00_001_011, rgbw: 0b00_011_011 };

export interface DdpPacketOptions {
  pixelFormat: DdpPixelFormat;
  /** Position of the data in the frame of the display, in bytes */
  offset: number;
  /** 1..15, or 0 if not used */
  sequence: number;
  /** Tells the display to show all data received so far */
  push: boolean;
}

/** Create a DDP packet that writes pixel data to the default output of a display. */
export function serializeDdpPacket(data: Uint8Array, options: DdpPacketOptions): Buffer {
  const { pixelFormat, offset, sequence, push } = options;
  if (data.length > MAX_DDP_DATA_LENGTH) {
    throw new RangeError(`DDP data must have at most ${MAX_DDP_DATA_LENGTH} bytes`);
  }
  const packet = Buffer.alloc(HEADER_LENGTH + data.length);
  packet[0] = FLAG_VERSION_1 | (push ? FLAG_PUSH : 0);
  packet[1] = sequence & 0x0f;
  packet[2] = DATA_TYPES[pixelFormat];
  packet[3] = ID_DEFAULT_OUTPUT;
  packet.writeUInt32BE(offset, 4);
  packet.writeUInt16BE(data.length, 8);
  packet.set(data, HEADER_LENGTH);
  return packet;
}
