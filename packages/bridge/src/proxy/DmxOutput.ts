import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { ArtNetSender } from "@artnet-bridge/artnet";
import { DdpSender } from "@artnet-bridge/ddp";
import { SacnSender } from "@artnet-bridge/sacn";
import {
  type ArtNetProxyTarget,
  type DdpProxyTarget,
  type ProxyTargetConfig,
  type SacnProxyTarget,
  DEFAULT_BROADCAST_ADDRESS,
  proxyTargetPort,
} from "../config/ProxyConfig.js";

export type SendCallback = (error: Error | null) => void;

/** Sends the data of one proxy target. DDP has no universes, so its output ignores the number. */
export interface DmxOutput {
  /** Local UDP port if the output sends Art-Net, so that our receiver can ignore its packets. */
  readonly artnetSourcePort?: number;
  start(): Promise<void>;
  send(universe: number, data: Uint8Array, callback: SendCallback): void;
  /** Tell the target that no more data follows for this universe, if the protocol supports it. */
  endUniverse(universe: number): Promise<void>;
  stop(): Promise<void>;
}

/** @param onError - called for errors that do not belong to a send with a callback */
export function createDmxOutput(
  target: ProxyTargetConfig,
  onError: (error: Error) => void,
): DmxOutput {
  switch (target.protocol) {
    case "artnet":
      return new ArtNetOutput(target, onError);
    case "sacn":
      return new SacnOutput(target, onError);
    case "ddp":
      return new DdpOutput(target, onError);
  }
}

class ArtNetOutput implements DmxOutput {
  private readonly sender: ArtNetSender;
  private readonly sequences = new Map<number, number>();

  constructor(target: ArtNetProxyTarget, onError: (error: Error) => void) {
    this.sender = new ArtNetSender({
      targetAddress: target.address ?? DEFAULT_BROADCAST_ADDRESS,
      port: proxyTargetPort(target),
      onError,
    });
  }

  get artnetSourcePort(): number | undefined {
    return this.sender.localPort;
  }

  start(): Promise<void> {
    return this.sender.waitReady();
  }

  send(universe: number, data: Uint8Array, callback: SendCallback): void {
    // 1..255, because 0 disables sequence checking in the receiver
    const sequence = ((this.sequences.get(universe) ?? 0) % 255) + 1;
    this.sequences.set(universe, sequence);
    this.sender.sendDmx(universe, data, sequence, callback);
  }

  async endUniverse(): Promise<void> {}

  async stop(): Promise<void> {
    this.sender.close();
  }
}

class SacnOutput implements DmxOutput {
  private readonly sender: SacnSender;

  constructor(target: SacnProxyTarget, onError: (error: Error) => void) {
    this.sender = new SacnSender({
      targetAddress: target.delivery === "unicast" ? target.address : undefined,
      multicastInterface: target.delivery === "multicast" ? target.interfaceAddress : undefined,
      port: proxyTargetPort(target),
      cid: createCid(target.id),
      sourceName: `ArtNet Bridge: ${target.name || target.id}`,
      priority: target.priority,
      onError,
    });
  }

  start(): Promise<void> {
    return this.sender.waitReady();
  }

  send(universe: number, data: Uint8Array, callback: SendCallback): void {
    this.sender.sendDmx(universe, data, callback);
  }

  endUniverse(universe: number): Promise<void> {
    return this.sender.terminate(universe);
  }

  stop(): Promise<void> {
    return this.sender.close();
  }
}

class DdpOutput implements DmxOutput {
  private readonly sender: DdpSender;

  constructor(target: DdpProxyTarget, onError: (error: Error) => void) {
    this.sender = new DdpSender({
      targetAddress: target.address,
      port: proxyTargetPort(target),
      pixelFormat: target.pixelFormat,
      onError,
    });
  }

  start(): Promise<void> {
    return this.sender.waitReady();
  }

  send(_universe: number, data: Uint8Array, callback: SendCallback): void {
    this.sender.sendFrame(data, callback);
  }

  async endUniverse(): Promise<void> {}

  stop(): Promise<void> {
    return this.sender.close();
  }
}

/**
 * The CID identifies a source to sACN receivers and must survive restarts. Derived from the host
 * name and target id, so no extra value has to be stored.
 */
function createCid(targetId: string): Uint8Array {
  const cid = createHash("sha256").update(`${hostname()}\0${targetId}`).digest().subarray(0, 16);
  cid[6] = (cid[6] & 0x0f) | 0x80; // UUID version 8 (custom)
  cid[8] = (cid[8] & 0x3f) | 0x80; // RFC 9562 variant
  return cid;
}
