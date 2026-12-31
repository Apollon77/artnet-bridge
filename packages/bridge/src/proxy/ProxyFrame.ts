import type { SendCallback } from "./DmxOutput.js";

/** Duration of a full DMX512 frame (22.7 ms), rounded up. */
export const MIN_FRAME_INTERVAL_MS = 23;

/** Art-Net and E1.31 both recommend repeating unchanged data every 800 to 1000 ms. */
const KEEP_ALIVE_MS = 900;

/** Silence of the source after which sending stops. */
const SOURCE_TIMEOUT_MS = 10_000;

/** Longest wait for the first frame of every source universe. */
const COLLECT_MS = 1000;

/** Shorter than the pause between two images, also at 44 fps, the maximum of DMX512. */
export const DEFAULT_FRAME_WAIT_MS = 15;

export interface ProxyFrameTiming {
  keepAliveMs?: number;
  sourceTimeoutMs?: number;
  collectMs?: number;
  /**
   * Longest wait for the other source universes after the first one arrived (default: 15). 0 sends
   * at once.
   */
  frameWaitMs?: number;
}

/** Writes the data of one source universe to its place in the frame */
export interface FrameInput {
  sourceUniverse: number;
  /** @param source - all 512 channels of the source universe */
  write(source: Uint8Array, frame: Uint8Array): void;
}

export interface FrameOutput {
  send(frame: Uint8Array, callback: SendCallback): void;
  /** Tell the target that no more data follows, if the protocol supports it. */
  end(): Promise<void>;
}

/**
 * Builds and sends one frame of a proxy target: a DMX universe, or all pixels of a DDP device.
 *
 * ```
 * idle ----- source frame -------> active: collect one frame of each source universe
 *                                  (at most collectMs), send, then repeat every keepAliveMs
 * active --- source frame -------> collect the other universes (at most frameWaitMs), then send
 *                                  the newest finished frame, at most one per
 *                                  MIN_FRAME_INTERVAL_MS
 * active --- source silent for sourceTimeoutMs --> idle: end the stream
 * ```
 *
 * Controllers send the universes of one image one after the other. Without a wait, a frame can mix
 * two images. Only universes that contributed to the previous frame are waited for, so a silent one
 * does not delay the others.
 */
export class ProxyFrame {
  /** Newest data of all source universes. */
  private readonly data: Uint8Array;
  /** Copy of `data` from when the last frame was finished. Only this copy is sent. */
  private readonly finishedFrame: Uint8Array;
  private readonly keepAliveMs: number;
  private readonly sourceTimeoutMs: number;
  private readonly collectMs: number;
  private readonly frameWaitMs: number;
  /** Source universes the next frame waits for. */
  private expectedSources = new Set<number>();
  /** Source universes received since the last finished frame. */
  private receivedSources = new Set<number>();
  private timer?: ReturnType<typeof setTimeout>;
  /** Latest time to finish the frame that is being collected. */
  private deadline?: number;
  /** True while a finished frame waits for the minimum frame interval. */
  private sendPending = false;
  private lastSourceTime = 0;
  private lastSendTime = -Infinity;
  private _active = false;

  constructor(
    size: number,
    private readonly inputs: FrameInput[],
    private readonly output: FrameOutput,
    private readonly onSendResult: SendCallback,
    timing?: ProxyFrameTiming,
  ) {
    this.data = new Uint8Array(size);
    this.finishedFrame = new Uint8Array(size);
    this.keepAliveMs = timing?.keepAliveMs ?? KEEP_ALIVE_MS;
    this.sourceTimeoutMs = timing?.sourceTimeoutMs ?? SOURCE_TIMEOUT_MS;
    this.collectMs = timing?.collectMs ?? COLLECT_MS;
    this.frameWaitMs = timing?.frameWaitMs ?? DEFAULT_FRAME_WAIT_MS;
  }

  /** True while frames are sent to the target. */
  get active(): boolean {
    return this._active;
  }

  /** @param source - all 512 channels of the source universe */
  handleSource(sourceUniverse: number, source: Uint8Array): void {
    const inputs = this.inputs.filter((input) => input.sourceUniverse === sourceUniverse);
    if (inputs.length === 0) return;
    for (const input of inputs) input.write(source, this.data);

    const now = performance.now();
    this.lastSourceTime = now;
    this.deadline ??= now + (this._active ? this.frameWaitMs : this.collectMs);
    if (!this._active) {
      this._active = true;
      this.expectedSources = new Set(this.inputs.map((input) => input.sourceUniverse));
    }
    this.receivedSources.add(sourceUniverse);
    if ([...this.expectedSources].every((s) => this.receivedSources.has(s))) this.finishFrame();
    this.update();
  }

  /** Return to idle. The next start begins with all values at 0. */
  stop(): void {
    this.data.fill(0);
    clearTimeout(this.timer);
    this.timer = undefined;
    this.deadline = undefined;
    this.sendPending = false;
    this.receivedSources.clear();
    this._active = false;
  }

  private readonly onTimer = (): void => {
    if (this.deadline === undefined && !this.sendPending) {
      if (performance.now() - this.lastSourceTime >= this.sourceTimeoutMs) {
        this.stop();
        this.output.end().catch((err) => {
          console.error("[Proxy] Ending the stream failed:", err);
        });
        return;
      }
      this.send();
    }
    this.update();
  };

  /** Do what is due now and set the timer for the next step. */
  private update(): void {
    const now = performance.now();
    if (this.deadline !== undefined && now >= this.deadline) this.finishFrame();
    if (this.sendPending && now >= this.lastSendTime + MIN_FRAME_INTERVAL_MS) this.send();

    const steps = new Array<number>();
    if (this.deadline !== undefined) steps.push(this.deadline);
    if (this.sendPending) steps.push(this.lastSendTime + MIN_FRAME_INTERVAL_MS);
    if (steps.length === 0) steps.push(this.lastSendTime + this.keepAliveMs);
    clearTimeout(this.timer);
    this.timer = setTimeout(this.onTimer, Math.min(...steps) - now);
  }

  private finishFrame(): void {
    this.finishedFrame.set(this.data);
    this.sendPending = true;
    this.deadline = undefined;
    this.expectedSources = this.receivedSources;
    this.receivedSources = new Set<number>();
  }

  private send(): void {
    this.sendPending = false;
    this.lastSendTime = performance.now();
    this.output.send(this.finishedFrame, this.onSendResult);
  }
}
