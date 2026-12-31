# @artnet-bridge/ddp

Sends pixel data with the [Distributed Display Protocol](https://www.3waylabs.com/ddp/) (DDP), for example to WLED. Zero external dependencies -- uses only `node:dgram`.

Timecodes, discovery, queries and the JSON messages of the protocol are not implemented.

## DdpSender

```typescript
import { DdpSender } from "@artnet-bridge/ddp";

const sender = new DdpSender({
  targetAddress: "10.0.0.5",
  pixelFormat: "rgb",           // or "rgbw"
  // port: 4048,
});
await sender.waitReady();       // data sent earlier is dropped

sender.sendFrame(new Uint8Array(300 * 3)); // 300 RGB pixels

await sender.close();
```

| Method | Description |
|--------|-------------|
| `waitReady()` | Resolves when the socket can send |
| `sendFrame(data, callback?)` | Send all pixels, starting with the first one. The data is split into packets of at most 1440 bytes, and the last one tells the display to show the frame. The callback gets the first send error or `null`. |
| `close()` | Close the socket |

The sender does not repeat data. Displays can leave the network mode after a few seconds without data, so the caller has to repeat unchanged frames about once per second.

`serializeDdpPacket()` is available for direct use.
