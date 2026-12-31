/**
 * Serializer for the E1.31 Data Packet (ANSI E1.31-2018, section 4.1).
 * All multi-byte fields are big-endian.
 */

import {
  DEFAULT_SACN_PRIORITY,
  MAX_SACN_PRIORITY,
  MAX_SACN_SLOTS,
  MAX_SACN_UNIVERSE,
  MIN_SACN_UNIVERSE,
} from "./constants.js";

const ACN_PACKET_IDENTIFIER = Buffer.from("ASC-E1.17\0\0\0", "ascii");

const VECTOR_ROOT_E131_DATA = 0x00000004;
const VECTOR_E131_DATA_PACKET = 0x00000002;
const VECTOR_DMP_SET_PROPERTY = 0x02;

const ROOT_LAYER_OFFSET = 16;
const FRAMING_LAYER_OFFSET = 38;
const DMP_LAYER_OFFSET = 115;
const DATA_OFFSET = 126;

const CID_LENGTH = 16;
const SOURCE_NAME_LENGTH = 64;
const OPTION_STREAM_TERMINATED = 0x40;

export interface SacnDataPacketOptions {
  /** Component identifier of the sender, a 16 byte UUID */
  cid: Uint8Array;
  /** UTF-8 name shown by receivers. Truncated to 63 bytes. */
  sourceName: string;
  /** 1..63999 */
  universe: number;
  /** 0..255, incremented per universe */
  sequence: number;
  /** 0..200 (default: 100) */
  priority?: number;
  /** Tells receivers that this source stops sending the universe */
  streamTerminated?: boolean;
}

/**
 * Create an E1.31 data packet with null start code.
 *
 * @param data - DMX channel data, 1 to 512 bytes
 * @throws RangeError if universe, priority, CID or data length is out of range
 */
export function serializeSacnDataPacket(data: Uint8Array, options: SacnDataPacketOptions): Buffer {
  const { cid, sourceName, universe, sequence, streamTerminated = false } = options;
  const priority = options.priority ?? DEFAULT_SACN_PRIORITY;

  assertInRange("universe", universe, MIN_SACN_UNIVERSE, MAX_SACN_UNIVERSE);
  assertInRange("priority", priority, 0, MAX_SACN_PRIORITY);
  assertInRange("CID length", cid.length, CID_LENGTH, CID_LENGTH);
  assertInRange("data length", data.length, 1, MAX_SACN_SLOTS);

  const buf = Buffer.alloc(DATA_OFFSET + data.length);

  // Root layer
  buf.writeUInt16BE(0x0010, 0); // Preamble size
  ACN_PACKET_IDENTIFIER.copy(buf, 4);
  writeFlagsAndLength(buf, ROOT_LAYER_OFFSET);
  buf.writeUInt32BE(VECTOR_ROOT_E131_DATA, 18);
  buf.set(cid, 22);

  // Framing layer
  writeFlagsAndLength(buf, FRAMING_LAYER_OFFSET);
  buf.writeUInt32BE(VECTOR_E131_DATA_PACKET, 40);
  // Buffer.write never writes a partial UTF-8 character
  buf.write(sourceName, 44, SOURCE_NAME_LENGTH - 1, "utf8");
  buf[108] = priority;
  // Bytes 109-110: synchronization address 0 = not synchronized
  buf[111] = sequence & 0xff;
  buf[112] = streamTerminated ? OPTION_STREAM_TERMINATED : 0;
  buf.writeUInt16BE(universe, 113);

  // DMP layer
  writeFlagsAndLength(buf, DMP_LAYER_OFFSET);
  buf[117] = VECTOR_DMP_SET_PROPERTY;
  buf[118] = 0xa1; // Address type and data type
  // Bytes 119-120: first property address 0
  buf.writeUInt16BE(1, 121); // Address increment
  buf.writeUInt16BE(1 + data.length, 123); // Property count, including the start code
  // Byte 125: null start code
  buf.set(data, DATA_OFFSET);

  return buf;
}

/**
 * Multicast group of a universe: 239.255.<high byte>.<low byte>.
 *
 * @throws RangeError if the universe is out of range
 */
export function sacnMulticastAddress(universe: number): string {
  assertInRange("universe", universe, MIN_SACN_UNIVERSE, MAX_SACN_UNIVERSE);
  return `239.255.${universe >> 8}.${universe & 0xff}`;
}

/** Each layer starts with flags 0x7 in the top 4 bits and the length up to the packet end. */
function writeFlagsAndLength(buf: Buffer, offset: number): void {
  buf.writeUInt16BE(0x7000 | (buf.length - offset), offset);
}

function assertInRange(name: string, value: number, min: number, max: number): void {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`sACN ${name} ${value} outside ${min}..${max}`);
  }
}
