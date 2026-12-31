# Proxy targets -- Agent Context

Forwards channel ranges of received Art-Net universes to other Art-Net, sACN or DDP receivers. The config types and validation are in `../config/ProxyConfig.ts`.

- `DmxProxy` -- all targets. `BridgeOrchestrator` passes it the accumulated 512 channel buffer of each received frame.
- `ProxyFrame` -- one frame of one target, which is a DMX universe or all pixels of a DDP device: merges routes, waits for the other source universes, limits the frame rate, repeats unchanged data, stops after the source is silent. See the state diagram in its JSDoc.
  It collects into one buffer and sends a copy, so the next image cannot change a finished frame that waits for the frame rate limit.
- `convertPixels()` -- color conversion for DDP: dimmer, white, pixels per input color.
- `DmxOutput` -- the protocol-specific sender.

Non-obvious:

- Art-Net packets our own targets sent can arrive at our receiver (broadcast, or a target on this host). `DmxProxy.isOwnPacket()` filters them by source port and local address. Without the filter the data circulates endlessly. `--debug-artnet` still logs them.
- Sending stops when all source universes of a target universe stop. A proxy that repeats old data forever would hide the signal loss from the receiver.
- Frames end at the highest routed channel, for Art-Net at the next even one. Unrouted channels below it are sent as 0, because a DMX frame always starts at channel 1.
- A DDP device calculates pixel positions from the type byte of each packet, so the pixel format belongs to the target and not to a route.
- Two targets must not send the same universe to the same address, because the receiver would alternate between two different frames. `resolveProxyTargets()` is the only place that decides which targets are usable. Validation, runtime and status all use it.
- Changes apply after a restart, as for bridges.
