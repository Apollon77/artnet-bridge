import { createSocket, type Socket } from "node:dgram";
import { SACN_PORT } from "./constants.js";
import { sacnMulticastAddress, serializeSacnDataPacket } from "./packets.js";

/** E1.31 asks for three terminated packets, because UDP may lose some. */
const TERMINATION_PACKETS = 3;

export interface SacnSenderOptions {
  /** Unicast receiver address. Without it, each universe goes to its multicast group. */
  targetAddress?: string;
  /** Target UDP port (default: 5568) */
  port?: number;
  /** IPv4 address of the local network interface used for multicast (default: chosen by the OS) */
  multicastInterface?: string;
  /** Component identifier, a 16 byte UUID. Must stay the same across restarts of one source. */
  cid: Uint8Array;
  /** Name shown by receivers */
  sourceName: string;
  /** 0..200 (default: 100) */
  priority?: number;
  /** Called for socket errors, and for send errors without a callback (default: log to console) */
  onError?: (error: Error) => void;
}

interface UniverseStream {
  /** Continues after a termination, or receivers could reject a resumed stream as out of order */
  sequence: number;
  /** Undefined while the stream is terminated */
  lastData?: Uint8Array;
}

/** Sends DMX data as sACN (ANSI E1.31) data packets. */
export class SacnSender {
  private readonly options: SacnSenderOptions;
  private readonly onError: (error: Error) => void;
  private readonly socket: Socket;
  private readonly readyPromise: Promise<void>;
  private readonly streams = new Map<number, UniverseStream>();
  private bound = false;
  private closed = false;

  constructor(options: SacnSenderOptions) {
    this.options = options;
    this.onError =
      options.onError ?? ((err) => console.error("[sACN] Sender socket error:", err.message));
    this.socket = createSocket("udp4");

    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.socket.on("error", (err) => {
        reject(err);
        this.onError(err);
      });
      this.socket.bind(0, () => {
        try {
          if (options.multicastInterface !== undefined) {
            this.socket.setMulticastInterface(options.multicastInterface);
          }
          this.bound = true;
          resolve();
        } catch (err) {
          reject(toError(err));
        }
      });
    });
    this.readyPromise.catch(() => undefined);
  }

  /** Wait until the socket is ready to send. Rejects if the multicast interface is unusable. */
  waitReady(): Promise<void> {
    return this.readyPromise;
  }

  /**
   * Send the channel values of one universe. Data sent before the socket is ready is dropped.
   *
   * @param universe - 1..63999
   * @param data     - DMX channel data, 1 to 512 bytes
   * @param callback - Called with the result of the send. Not called if the data is dropped.
   */
  sendDmx(universe: number, data: Uint8Array, callback?: (error: Error | null) => void): void {
    if (!this.bound || this.closed) return;
    const sequence = ((this.streams.get(universe)?.sequence ?? -1) + 1) & 0xff;
    this.streams.set(universe, { sequence, lastData: Uint8Array.from(data) });
    this.sendPacket(universe, data, sequence, false).then(
      () => callback?.(null),
      callback ?? this.onError,
    );
  }

  /**
   * Tell receivers that this source stops sending the universe. No-op if nothing was sent.
   *
   * All packets are queued before this returns, so data sent afterwards starts a new stream.
   */
  async terminate(universe: number): Promise<void> {
    const stream = this.streams.get(universe);
    if (!stream?.lastData || this.closed) return;
    const { lastData } = stream;
    stream.lastData = undefined;
    const sends = new Array<Promise<void>>();
    for (let i = 0; i < TERMINATION_PACKETS; i++) {
      stream.sequence = (stream.sequence + 1) & 0xff;
      sends.push(this.sendPacket(universe, lastData, stream.sequence, true));
    }
    try {
      await Promise.all(sends);
    } catch (err) {
      this.onError(toError(err));
    }
  }

  /** Terminate all universes and close the socket. */
  async close(): Promise<void> {
    if (this.closed) return;
    await Promise.all([...this.streams.keys()].map((universe) => this.terminate(universe)));
    if (this.closed) return;
    this.closed = true;
    await new Promise<void>((resolve) => this.socket.close(() => resolve()));
  }

  private async sendPacket(
    universe: number,
    data: Uint8Array,
    sequence: number,
    streamTerminated: boolean,
  ): Promise<void> {
    const { cid, sourceName, priority, targetAddress, port = SACN_PORT } = this.options;
    const packet = serializeSacnDataPacket(data, {
      cid,
      sourceName,
      universe,
      sequence,
      priority,
      streamTerminated,
    });
    const address = targetAddress ?? sacnMulticastAddress(universe);
    await new Promise<void>((resolve, reject) => {
      this.socket.send(packet, port, address, (err) => (err ? reject(err) : resolve()));
    });
  }
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err));
}
