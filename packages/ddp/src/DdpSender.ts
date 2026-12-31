import { createSocket, type Socket } from "node:dgram";
import {
  DDP_PORT,
  type DdpPixelFormat,
  MAX_DDP_DATA_LENGTH,
  serializeDdpPacket,
} from "./packets.js";

const MAX_SEQUENCE = 15;

export interface DdpSenderOptions {
  /** IP address of the display */
  targetAddress: string;
  /** Target UDP port (default: 4048) */
  port?: number;
  pixelFormat: DdpPixelFormat;
  /** Called for socket errors, and for send errors without a callback (default: log to console) */
  onError?: (error: Error) => void;
}

/** Sends pixel data to one display with the Distributed Display Protocol. */
export class DdpSender {
  private readonly options: DdpSenderOptions;
  private readonly onError: (error: Error) => void;
  private readonly socket: Socket;
  private readonly readyPromise: Promise<void>;
  private sequence = 0;
  private bound = false;
  private closed = false;
  private readonly pendingFrames = new Set<Promise<void>>();

  constructor(options: DdpSenderOptions) {
    this.options = options;
    this.onError =
      options.onError ?? ((err) => console.error("[DDP] Sender socket error:", err.message));
    this.socket = createSocket("udp4");
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.socket.on("error", (err) => {
        reject(err);
        this.onError(err);
      });
      this.socket.bind(0, () => {
        this.bound = true;
        resolve();
      });
    });
    this.readyPromise.catch(() => undefined);
  }

  /** Wait until the socket is ready to send. */
  waitReady(): Promise<void> {
    return this.readyPromise;
  }

  /**
   * Send a frame, split into several packets if necessary. The display shows it when the last
   * packet arrives. Data sent before the socket is ready is dropped.
   *
   * @param data     - All pixels from the first one, in the configured pixel format
   * @param callback - Called once with the first error or `null`. Not called if the data is dropped.
   */
  sendFrame(data: Uint8Array, callback?: (error: Error | null) => void): void {
    if (!this.bound || this.closed) return;
    const { pixelFormat } = this.options;
    const sends = new Array<Promise<void>>();
    for (let offset = 0; offset < data.length; offset += MAX_DDP_DATA_LENGTH) {
      const end = offset + MAX_DDP_DATA_LENGTH;
      this.sequence = (this.sequence % MAX_SEQUENCE) + 1;
      const { sequence } = this;
      const push = end >= data.length;
      sends.push(
        this.sendPacket(
          serializeDdpPacket(data.subarray(offset, end), { pixelFormat, offset, sequence, push }),
        ),
      );
    }
    const frame = Promise.all(sends)
      .then(() => callback?.(null), callback ?? this.onError)
      .finally(() => this.pendingFrames.delete(frame));
    this.pendingFrames.add(frame);
  }

  /** Send the frames that were already passed to `sendFrame`, then close the socket. */
  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await Promise.allSettled(this.pendingFrames);
    await new Promise<void>((resolve) => this.socket.close(() => resolve()));
  }

  private sendPacket(packet: Buffer): Promise<void> {
    const { port = DDP_PORT, targetAddress } = this.options;
    return new Promise((resolve, reject) => {
      this.socket.send(packet, port, targetAddress, (err) => (err ? reject(err) : resolve()));
    });
  }
}
