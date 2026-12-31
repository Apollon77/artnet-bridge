# @artnet-bridge/sacn

Sends DMX data as sACN (ANSI E1.31-2018). Zero external dependencies -- uses only `node:dgram`.

Receiving sACN, universe discovery packets and synchronization are not implemented.

## SacnSender

```typescript
import { SacnSender } from "@artnet-bridge/sacn";

const sender = new SacnSender({
  cid,                          // 16 byte UUID, the same after every restart
  sourceName: "My source",
  // targetAddress: "10.0.0.5", // unicast; without it each universe goes to its multicast group
  // multicastInterface: "10.0.0.2",
  // port: 5568,
  // priority: 100,
});
await sender.waitReady();       // data sent earlier is dropped

sender.sendDmx(1, new Uint8Array(512)); // universe 1..63999

await sender.close();           // tells receivers that the stream ends
```

| Method | Description |
|--------|-------------|
| `waitReady()` | Resolves when the socket can send. Rejects if the multicast interface is unusable. |
| `sendDmx(universe, data, callback?)` | Send one data packet. The callback gets the send error or `null`. Sequence numbers are counted per universe. |
| `terminate(universe)` | Send three packets with the Stream_Terminated option for one universe |
| `close()` | Terminate all universes and close the socket |

The sender does not repeat data. E1.31 receivers drop a source after 2.5 seconds without packets, so the caller has to repeat unchanged data about once per second.

`serializeSacnDataPacket()` and `sacnMulticastAddress()` are available for direct use.
