/**
 * ArtNetReceiver listens for Art-Net UDP packets and emits typed events.
 */

import { createSocket, type Socket } from "node:dgram";
import { networkInterfaces } from "node:os";
import { EventEmitter } from "node:events";
import { ARTNET_PORT } from "./constants.js";
import {
  type ArtNetPacket,
  describeParseFailure,
  parsePacket,
  serializePollReplyPacket,
} from "./packets.js";

const PORTS_PER_REPLY = 4;

export interface ArtNetReceiverOptions {
  /** Address to bind to (default: "0.0.0.0") */
  bindAddress?: string;
  /** UDP port to listen on (default: 6454) */
  port?: number;
  /** Whether to automatically reply to OpPoll packets (default: true) */
  autoReplyToPoll?: boolean;
  /** Short name for OpPollReply (default: "ArtNet Bridge", max 17 chars) */
  shortName?: string;
  /** Long name for OpPollReply (default: "ArtNet Bridge", max 63 chars) */
  longName?: string;
  /** Output universes to report in OpPollReply */
  outputUniverses?: number[];
}

export interface SourceInfo {
  address: string;
  port: number;
}

export interface ArtNetReceiverEvents {
  dmx: [universe: number, data: Uint8Array, source: SourceInfo];
  poll: [info: SourceInfo];
  packet: [packet: ArtNetPacket, rinfo: SourceInfo];
  /** A datagram that could not be parsed as a supported Art-Net packet. */
  unparsed: [data: Buffer, rinfo: SourceInfo, reason: string];
  /**
   * An OpPoll was answered. `universes` are the Port-Addresses announced by all
   * OpPollReply packets of this answer.
   */
  pollReply: [target: SourceInfo, universes: number[], broadcast: boolean];
  error: [error: Error];
}

type TypedEmitter = {
  on<K extends keyof ArtNetReceiverEvents>(
    event: K,
    listener: (...args: ArtNetReceiverEvents[K]) => void,
  ): TypedEmitter;
  emit<K extends keyof ArtNetReceiverEvents>(event: K, ...args: ArtNetReceiverEvents[K]): boolean;
  off<K extends keyof ArtNetReceiverEvents>(
    event: K,
    listener: (...args: ArtNetReceiverEvents[K]) => void,
  ): TypedEmitter;
  once<K extends keyof ArtNetReceiverEvents>(
    event: K,
    listener: (...args: ArtNetReceiverEvents[K]) => void,
  ): TypedEmitter;
};

/**
 * Get the first non-loopback IPv4 address as a 4-tuple.
 * Falls back to 0.0.0.0 if none found.
 */
function getLocalIpAddress(): readonly [number, number, number, number] {
  const interfaces = networkInterfaces();
  for (const name in interfaces) {
    const ifaceList = interfaces[name];
    if (!ifaceList) continue;
    for (const iface of ifaceList) {
      if (iface.family === "IPv4" && !iface.internal) {
        const parts = iface.address.split(".").map(Number);
        if (parts.length === 4) {
          return [parts[0], parts[1], parts[2], parts[3]] as const;
        }
      }
    }
  }
  return [0, 0, 0, 0] as const;
}

/**
 * Split universes into pages that fit one OpPollReply: at most 4 ports, all with
 * the same Net and SubSwitch. Without universes, the node still answers with one
 * empty page.
 */
function groupIntoPages(universes: number[]): number[][] {
  const pages = new Array<number[]>();
  for (const universe of universes) {
    const page = pages.find((p) => p.length < PORTS_PER_REPLY && p[0] >> 4 === universe >> 4);
    if (page) page.push(universe);
    else pages.push([universe]);
  }
  return pages.length > 0 ? pages : [[]];
}

export class ArtNetReceiver extends (EventEmitter as new () => EventEmitter & TypedEmitter) {
  private readonly bindAddress: string;
  private readonly port: number;
  private socket: Socket | undefined;
  /** Whether to automatically reply to OpPoll with an OpPollReply */
  readonly autoReplyToPoll: boolean;
  /** Short name reported in OpPollReply (max 17 chars) */
  readonly shortName: string;
  /** Long name reported in OpPollReply (max 63 chars) */
  readonly longName: string;
  /** Output universes reported in OpPollReply */
  private outputUniverses: number[];

  constructor(options?: ArtNetReceiverOptions) {
    super();
    this.bindAddress = options?.bindAddress ?? "0.0.0.0";
    this.port = options?.port ?? ARTNET_PORT;
    this.autoReplyToPoll = options?.autoReplyToPoll ?? true;
    this.shortName = options?.shortName ?? "ArtNet Bridge";
    this.longName = options?.longName ?? "ArtNet Bridge";
    this.outputUniverses = options?.outputUniverses ?? [];
  }

  /**
   * Update the output universes reported in OpPollReply (can be called at runtime).
   *
   * One OpPollReply holds at most 4 universes from one block of 16, so a poll is
   * answered with several packets if necessary.
   */
  setOutputUniverses(universes: number[]): void {
    this.outputUniverses = [...universes];
  }

  /** Bind the UDP socket and start listening for Art-Net packets. */
  async start(): Promise<void> {
    if (this.socket) {
      throw new Error("ArtNetReceiver is already started");
    }

    const socket = createSocket({ type: "udp4", reuseAddr: true });
    this.socket = socket;

    socket.on("error", (err) => {
      this.emit("error", err);
    });

    socket.on("message", (msg, rinfo) => {
      const buffer = Buffer.from(msg);
      const source: SourceInfo = { address: rinfo.address, port: rinfo.port };
      const packet = parsePacket(buffer);
      if (!packet) {
        if (this.listenerCount("unparsed") > 0) {
          this.emit("unparsed", buffer, source, describeParseFailure(buffer));
        }
        return;
      }

      this.emit("packet", packet, source);

      switch (packet.opcode) {
        case 0x5000:
          this.emit("dmx", packet.universe, packet.data, source);
          break;
        case 0x2000:
          this.emit("poll", source);
          if (this.autoReplyToPoll && this.socket) {
            // Per Art-Net spec, PollReply is sent to the Art-Net port (6454),
            // broadcast on the local network (or unicast to the sender's IP on port 6454)
            const sent = this.sendPollReplies(rinfo.address, ARTNET_PORT);
            this.emit(
              "pollReply",
              { address: rinfo.address, port: ARTNET_PORT },
              sent.advertisedUniverses,
              sent.broadcast,
            );
          }
          break;
      }
    });

    return new Promise<void>((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(this.port, this.bindAddress, () => {
        socket.removeListener("error", reject);
        resolve();
      });
    });
  }

  /**
   * Send one OpPollReply per page of ports to the given address and as broadcast.
   * Returns the announced Port-Addresses plus whether the broadcast copies went out.
   */
  private sendPollReplies(
    address: string,
    port: number,
  ): { advertisedUniverses: number[]; broadcast: boolean } {
    const pages = groupIntoPages(this.outputUniverses);
    const ipAddress = getLocalIpAddress();
    let broadcast = true;
    for (const [index, universes] of pages.entries()) {
      const reply = this.createPollReply(universes, ipAddress, index + 1);
      this.socket?.send(reply, 0, reply.length, port, address);
      try {
        this.socket?.setBroadcast(true);
        this.socket?.send(reply, 0, reply.length, port, "255.255.255.255");
      } catch {
        // Broadcast may not be available on all interfaces
        broadcast = false;
      }
    }
    return { advertisedUniverses: pages.flat(), broadcast };
  }

  /** @param universes - at most 4 universes that share Net and SubSwitch */
  private createPollReply(
    universes: number[],
    ipAddress: readonly [number, number, number, number],
    bindIndex: number,
  ): Buffer {
    const forEachPort = (
      value: (universe: number) => number,
    ): readonly [number, number, number, number] => {
      const port = (i: number): number => (i < universes.length ? value(universes[i]) : 0);
      return [port(0), port(1), port(2), port(3)];
    };
    const portAddress = universes[0] ?? 0;

    return serializePollReplyPacket({
      ipAddress,
      bindIp: ipAddress,
      bindIndex,
      shortName: this.shortName,
      longName: this.longName,
      numPorts: universes.length,
      portTypes: forEachPort(() => 0x80), // Output capable
      goodOutputA: forEachPort(() => 0x80), // Data being transmitted
      swOut: forEachPort((universe) => universe & 0x0f),
      netSwitch: (portAddress >> 8) & 0x7f,
      subSwitch: (portAddress >> 4) & 0x0f,
      style: 0x00, // StNode
      status1: 0xd0, // Indicators normal, Port-Address programming authority = network
      status2: 0x08, // Status2 bit 3: supports 15-bit Port-Address (Art-Net 3/4)
    });
  }

  /** Close the UDP socket and stop receiving. */
  async stop(): Promise<void> {
    const socket = this.socket;
    if (!socket) return;
    this.socket = undefined;

    return new Promise<void>((resolve) => {
      socket.close(() => {
        resolve();
      });
    });
  }
}
