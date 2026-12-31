import { networkInterfaces } from "node:os";
import type { SourceInfo } from "@artnet-bridge/artnet";
import { DDP_BYTES_PER_PIXEL } from "@artnet-bridge/ddp";
import {
  type ProxyRoute,
  type ProxyTargetConfig,
  proxySourceRanges,
  proxyTargetAddress,
  proxyTargetPort,
  resolveProxyTargets,
  routeSourceEnd,
} from "../config/ProxyConfig.js";
import type { ChannelRange } from "../dmx/UnmappedChannelLogger.js";
import { convertPixels } from "./convertPixels.js";
import { type DmxOutput, type SendCallback, createDmxOutput } from "./DmxOutput.js";
import { type FrameOutput, ProxyFrame, type ProxyFrameTiming } from "./ProxyFrame.js";

/** How long a send error stays in the status after the last failed send. */
const ERROR_VISIBLE_MS = 5000;

export interface ProxyTargetStatus {
  id: string;
  name: string;
  /** Not set if the configuration is invalid */
  protocol?: ProxyTargetConfig["protocol"];
  /** For example "192.168.1.50:6454" or "multicast:5568" */
  destination?: string;
  /** False if the configuration is invalid or the output failed to start; see `error`. */
  running: boolean;
  /** True while frames are sent, at least for one universe. */
  active: boolean;
  /** Frames handed to the network without an error */
  framesSent: number;
  lastFrameTime?: number;
  error?: string;
}

/**
 * Forwards channel ranges of received universes to other Art-Net, sACN or DDP receivers.
 *
 * A target that is invalid or fails to start is reported in the log and the status. The others run.
 */
export class DmxProxy {
  private readonly targets = new Array<ProxyTarget>();
  private readonly invalidTargets = new Array<ProxyTargetStatus>();
  private loopLogged = false;

  /** @param section - the `proxyTargets` section of the config, which can be hand-edited */
  constructor(section: unknown, timing?: ProxyFrameTiming) {
    for (const target of resolveProxyTargets(section)) {
      if ("config" in target) {
        this.targets.push(new ProxyTarget(target.config, timing));
        continue;
      }
      const { id, name } = target;
      const error = target.errors.join("; ");
      this.invalidTargets.push({ id, name, running: false, active: false, framesSent: 0, error });
      console.error(`[Proxy] "${name}" skipped, invalid configuration: ${error}`);
    }
  }

  /** Channels that the targets read, per Art-Net universe. */
  get sourceChannels(): Map<number, ChannelRange[]> {
    const channels = new Map<number, ChannelRange[]>();
    for (const { universe, start, end } of this.targets.flatMap((t) => t.sourceRanges)) {
      const ranges = channels.get(universe) ?? [];
      ranges.push({ start, end });
      channels.set(universe, ranges);
    }
    return channels;
  }

  async start(): Promise<void> {
    await Promise.all(this.targets.map((target) => target.start()));
  }

  async stop(): Promise<void> {
    await Promise.all(this.targets.map((target) => target.stop()));
  }

  /** @param data - all 512 channels of the universe */
  handleDmx(universe: number, data: Uint8Array): void {
    for (const target of this.targets) target.handleDmx(universe, data);
  }

  /**
   * True for a packet one of the targets sent and our own receiver got back, for example through
   * broadcast. Such a packet must not be used as input, or the data circulates endlessly.
   */
  isOwnPacket(source: SourceInfo): boolean {
    if (!this.targets.some((t) => t.artnetSourcePort === source.port)) return false;
    if (!isLocalAddress(source.address)) return false;
    if (!this.loopLogged) {
      this.loopLogged = true;
      console.log("[Proxy] Ignoring our own Art-Net output received on the Art-Net input");
    }
    return true;
  }

  getStatus(): ProxyTargetStatus[] {
    return [...this.targets.map((target) => target.getStatus()), ...this.invalidTargets];
  }
}

class ProxyTarget {
  private readonly frames: ProxyFrame[];
  private readonly output: DmxOutput;
  private readonly name: string;
  private readonly destination: string;
  private running = false;
  private startError?: string;
  private sendError?: { message: string; time: number };
  private framesSent = 0;
  private lastFrameTime?: number;

  constructor(
    private readonly config: ProxyTargetConfig,
    timing?: ProxyFrameTiming,
  ) {
    this.name = config.name || config.id;
    this.destination = formatDestination(config);
    this.output = createDmxOutput(config, (err) => this.handleSendError(err));

    const onSendResult = (err: Error | null): void => {
      if (err) {
        this.handleSendError(err);
        return;
      }
      this.framesSent++;
      this.lastFrameTime = Date.now();
    };
    this.frames = createFrames(config, this.output, onSendResult, timing);
  }

  get sourceRanges(): ReturnType<typeof proxySourceRanges> {
    return proxySourceRanges(this.config);
  }

  get artnetSourcePort(): number | undefined {
    return this.output.artnetSourcePort;
  }

  async start(): Promise<void> {
    try {
      await this.output.start();
      this.running = true;
      console.log(
        `[Proxy] "${this.name}" forwards ${this.config.routes.length} range(s) to ` +
          `${this.config.protocol} ${this.destination}`,
      );
    } catch (err) {
      this.startError = err instanceof Error ? err.message : String(err);
      console.error(`[Proxy] "${this.name}" could not be started:`, this.startError);
    }
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const frame of this.frames) frame.stop();
    try {
      await this.output.stop();
    } catch (err) {
      console.error(`[Proxy] "${this.name}" stop error:`, err);
    }
  }

  handleDmx(universe: number, data: Uint8Array): void {
    if (!this.running) return;
    for (const frame of this.frames) frame.handleSource(universe, data);
  }

  getStatus(): ProxyTargetStatus {
    return {
      id: this.config.id,
      name: this.name,
      protocol: this.config.protocol,
      destination: this.destination,
      running: this.running,
      active: this.frames.some((frame) => frame.active),
      framesSent: this.framesSent,
      lastFrameTime: this.lastFrameTime,
      error: this.startError ?? this.recentSendError()?.message,
    };
  }

  private handleSendError(err: Error): void {
    // Sends fail at frame rate while a target is unreachable
    if (!this.recentSendError()) {
      console.error(`[Proxy] "${this.name}" send error:`, err.message);
    }
    this.sendError = { message: err.message, time: performance.now() };
  }

  private recentSendError(): { message: string } | undefined {
    if (!this.sendError) return undefined;
    return performance.now() - this.sendError.time < ERROR_VISIBLE_MS ? this.sendError : undefined;
  }
}

/** One frame per target universe. A DDP target has a single frame with all pixels. */
function createFrames(
  config: ProxyTargetConfig,
  output: DmxOutput,
  onSendResult: SendCallback,
  timing?: ProxyFrameTiming,
): ProxyFrame[] {
  const frameOutput = (universe: number): FrameOutput => ({
    send: (frame, callback) => output.send(universe, frame, callback),
    end: () => output.endUniverse(universe),
  });

  if (config.protocol === "ddp") {
    const { routes, pixelFormat } = config;
    if (routes.length === 0) return [];
    const pixels = Math.max(...routes.map((route) => route.targetEnd));
    const inputs = routes.map((route) => ({
      sourceUniverse: route.sourceUniverse,
      write: (source: Uint8Array, frame: Uint8Array) =>
        convertPixels(route, pixelFormat, source, frame),
    }));
    const size = pixels * DDP_BYTES_PER_PIXEL[pixelFormat];
    return [new ProxyFrame(size, inputs, frameOutput(0), onSendResult, timing)];
  }

  const byUniverse = new Map<number, ProxyRoute[]>();
  for (const route of config.routes) {
    const routes = byUniverse.get(route.targetUniverse) ?? [];
    routes.push(route);
    byUniverse.set(route.targetUniverse, routes);
  }
  return [...byUniverse].map(([universe, routes]) => {
    const size = Math.max(...routes.map((route) => route.targetEnd));
    const inputs = routes.map((route) => ({
      sourceUniverse: route.sourceUniverse,
      write: (source: Uint8Array, frame: Uint8Array) =>
        frame.set(
          source.subarray(route.sourceStart - 1, routeSourceEnd(route)),
          route.targetStart - 1,
        ),
    }));
    return new ProxyFrame(size, inputs, frameOutput(universe), onSendResult, timing);
  });
}

function formatDestination(config: ProxyTargetConfig): string {
  const port = proxyTargetPort(config);
  if (config.delivery === "multicast") return `multicast:${port}`;
  return `${proxyTargetAddress(config, 0)}:${port}`;
}

function isLocalAddress(address: string): boolean {
  return Object.values(networkInterfaces()).some((list) =>
    list?.some((entry) => entry.address === address),
  );
}
