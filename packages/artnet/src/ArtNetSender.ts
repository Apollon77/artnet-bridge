/**
 * ArtNetSender sends Art-Net UDP packets to a target address.
 */

import { createSocket, type Socket } from "node:dgram";
import { ARTNET_PORT } from "./constants.js";
import { serializeDmxPacket, serializePollPacket } from "./packets.js";

export interface ArtNetSenderOptions {
  /** Target IP address (default: "255.255.255.255" broadcast) */
  targetAddress?: string;
  /** Target UDP port (default: 6454) */
  port?: number;
  /** Called for socket errors, and for send errors without a callback (default: log to console) */
  onError?: (error: Error) => void;
}

export class ArtNetSender {
  private readonly targetAddress: string;
  private readonly port: number;
  private readonly socket: Socket;
  private readonly onError: (error: Error) => void;
  private bound = false;
  private readonly readyPromise: Promise<void>;

  constructor(options?: ArtNetSenderOptions) {
    this.targetAddress = options?.targetAddress ?? "255.255.255.255";
    this.port = options?.port ?? ARTNET_PORT;
    this.socket = createSocket({ type: "udp4", reuseAddr: true });

    this.onError =
      options?.onError ?? ((err) => console.error("[ArtNet] Sender socket error:", err.message));

    // setBroadcast requires the socket to be bound; bind to an ephemeral port first
    this.readyPromise = new Promise<void>((resolve, reject) => {
      this.socket.on("error", (err) => {
        reject(err);
        this.onError(err);
      });
      this.socket.bind(0, () => {
        this.socket.setBroadcast(true);
        this.bound = true;
        resolve();
      });
    });
    this.readyPromise.catch(() => undefined);
  }

  /** Local UDP port the packets are sent from. Undefined until {@link waitReady} resolves. */
  get localPort(): number | undefined {
    return this.bound ? this.socket.address().port : undefined;
  }

  /** Wait until the socket is bound and ready to send. Rejects if binding fails. */
  waitReady(): Promise<void> {
    return this.readyPromise;
  }

  /**
   * Send an ArtDmx (OpOutput) packet.
   *
   * @param universe - 15-bit Port-Address
   * @param data     - DMX channel data (up to 512 bytes)
   * @param sequence - Sequence number (0 = disabled)
   * @param callback - Called with the result of the send. Not called if the socket is not ready.
   */
  sendDmx(
    universe: number,
    data: Uint8Array,
    sequence = 0,
    callback?: (error: Error | null) => void,
  ): void {
    if (!this.bound) return;
    this.send(serializeDmxPacket(universe, data, sequence), callback);
  }

  /** Send an ArtPoll packet. */
  sendPoll(): void {
    if (!this.bound) return;
    this.send(serializePollPacket());
  }

  private send(packet: Buffer, callback?: (error: Error | null) => void): void {
    this.socket.send(packet, this.port, this.targetAddress, (err) => {
      if (callback) callback(err);
      else if (err) this.onError(err);
    });
  }

  /** Close the underlying UDP socket. */
  close(): void {
    this.bound = false;
    try {
      this.socket.close();
    } catch {
      // Already closed
    }
  }
}
