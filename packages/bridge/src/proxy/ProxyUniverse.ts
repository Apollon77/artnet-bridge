import { type ProxyRoute, routeSourceEnd } from "../config/ProxyConfig.js";
import type { DmxOutput, SendCallback } from "./DmxOutput.js";

/** Duration of a full DMX512 frame (22.7 ms), rounded up. */
export const MIN_FRAME_INTERVAL_MS = 23;

/** Art-Net and E1.31 both recommend repeating unchanged data every 800 to 1000 ms. */
const KEEP_ALIVE_MS = 900;

/** Silence of the source after which sending stops. */
const SOURCE_TIMEOUT_MS = 10_000;

/** Longest wait for the first frame of every source universe. */
const COLLECT_MS = 1000;

export interface ProxyUniverseTiming {
  keepAliveMs?: number;
  sourceTimeoutMs?: number;
  collectMs?: number;
}

/**
 * Builds and sends one universe of a proxy target.
 *
 * ```
 * idle ----- source frame -------> active: collect one frame of each source universe
 *                                  (at most collectMs), send, then repeat every keepAliveMs
 * active --- source frame -------> send, at most one frame per MIN_FRAME_INTERVAL_MS
 * active --- source silent for sourceTimeoutMs --> idle: end the universe
 * ```
 *
 * Without collecting, the first frame would contain 0 for the channels of the other universes.
 */
export class ProxyUniverse {
  private readonly data: Uint8Array;
  private readonly keepAliveMs: number;
  private readonly sourceTimeoutMs: number;
  private readonly collectMs: number;
  /** Source universes that sent nothing since the universe became active. */
  private readonly missingSources = new Set<number>();
  private timer?: ReturnType<typeof setTimeout>;
  /** True while a source frame waits for the minimum frame interval or for other sources. */
  private framePending = false;
  private lastSourceTime = 0;
  private lastSendTime = -Infinity;
  private _active = false;

  /** @param routes - routes that all write to `universe` */
  constructor(
    readonly universe: number,
    private readonly routes: ProxyRoute[],
    private readonly output: DmxOutput,
    private readonly onSendResult: SendCallback,
    timing?: ProxyUniverseTiming,
  ) {
    this.data = new Uint8Array(Math.max(...routes.map((r) => r.targetEnd)));
    this.keepAliveMs = timing?.keepAliveMs ?? KEEP_ALIVE_MS;
    this.sourceTimeoutMs = timing?.sourceTimeoutMs ?? SOURCE_TIMEOUT_MS;
    this.collectMs = timing?.collectMs ?? COLLECT_MS;
  }

  /** True while frames are sent to the target. */
  get active(): boolean {
    return this._active;
  }

  /** @param source - all 512 channels of the source universe */
  handleSource(sourceUniverse: number, source: Uint8Array): void {
    const routes = this.routes.filter((r) => r.sourceUniverse === sourceUniverse);
    if (routes.length === 0) return;
    for (const route of routes) {
      const values = source.subarray(route.sourceStart - 1, routeSourceEnd(route));
      this.data.set(values, route.targetStart - 1);
    }

    const now = performance.now();
    this.lastSourceTime = now;
    if (!this._active) {
      this._active = true;
      for (const route of this.routes) this.missingSources.add(route.sourceUniverse);
      this.framePending = true;
      this.schedule(this.collectMs);
    }
    if (this.missingSources.delete(sourceUniverse) && this.missingSources.size === 0) {
      this.framePending = false;
    }
    if (this.framePending) return;

    const wait = MIN_FRAME_INTERVAL_MS - (now - this.lastSendTime);
    if (wait <= 0) {
      this.send();
    } else {
      this.framePending = true;
      this.schedule(wait);
    }
  }

  /** Return to idle. The next start begins with all channels at 0. */
  stop(): void {
    this.data.fill(0);
    clearTimeout(this.timer);
    this.timer = undefined;
    this.framePending = false;
    this.missingSources.clear();
    this._active = false;
  }

  private readonly onTimer = (): void => {
    if (!this.framePending && performance.now() - this.lastSourceTime >= this.sourceTimeoutMs) {
      this.stop();
      this.output.endUniverse(this.universe).catch((err) => {
        console.error(`[Proxy] Ending universe ${this.universe} failed:`, err);
      });
      return;
    }
    this.send();
  };

  private send(): void {
    this.framePending = false;
    this.missingSources.clear();
    this.lastSendTime = performance.now();
    this.output.send(this.universe, this.data, this.onSendResult);
    this.schedule(this.keepAliveMs);
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(this.onTimer, delayMs);
  }
}
