# Configuration

## File Location

| Path | Purpose |
|------|---------|
| `~/.artnet-bridge/config.json` | Default config file |
| `~/.artnet-bridge/config.lock` | PID-based lock file (prevents concurrent writes) |
| `~/.artnet-bridge/config.backup.json` | Auto-created before schema migrations |

Override the config path with `--config <path>`.

If the config file does not exist on first run, a default one is created.

## Full Schema

```jsonc
{
  "version": 1,

  "artnet": {
    "bindAddress": "0.0.0.0",   // UDP bind address
    "port": 6454                // ArtNet UDP port (standard: 6454)
  },

  "web": {
    "port": 8080,               // Web UI HTTP port
    "enabled": true             // Set false to disable web UI in config
  },

  "bridges": [
    {
      "id": "hue-living-room",           // Unique bridge identifier
      "name": "Living Room Hue",         // Display name (optional)
      "protocol": "hue",                 // Protocol adapter type
      "universe": 0,                     // ArtNet universe (0-based)

      "connection": {                    // Protocol-specific credentials
        "host": "192.168.1.42",
        "username": "abc123...",
        "clientkey": "def456..."         // Required for entertainment streaming
      },

      "channelMappings": [              // DMX channel assignments
        {
          "targetId": "abc-def-123",
          "targetType": "light",
          "dmxStart": 1,
          "channelMode": "8bit"
        }
      ],

      "rateLimits": {                   // Optional: override default rates
        "light": 8,
        "group": 1
      },

      "protocolConfig": {               // Protocol-specific settings
        "entertainmentConfigId": "ent-area-uuid"
      }
    }
  ],

  "proxyTargets": [                     // Optional: forward DMX to other devices
    {
      "id": "stage-left",
      "name": "Stage left node",
      "protocol": "artnet",
      "delivery": "unicast",
      "address": "192.168.1.50",
      "routes": [
        {
          "sourceUniverse": 0,          // Universe received by this bridge
          "sourceStart": 101,
          "targetUniverse": 0,          // Universe sent to the target
          "targetStart": 1,
          "targetEnd": 16
        }
      ]
    }
  ],

  "proxyFrameWaitMs": 15                // Optional: wait for all source universes, in ms
}
```

## Bridge Fields

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | yes | Unique identifier for this bridge |
| `name` | string | no | Human-readable display name |
| `protocol` | string | yes | Protocol adapter type (`"hue"`) |
| `connection` | object | yes | Protocol-specific credentials (from pairing) |
| `universe` | number | yes | ArtNet universe, 0-based |
| `channelMappings` | array | yes | DMX channel assignments (see below) |
| `rateLimits` | object | no | Override default rate limits per category |
| `protocolConfig` | object | no | Protocol-specific settings |

## Channel Mappings

Each mapping assigns a contiguous block of DMX channels to a target entity.

| Field | Type | Description |
|-------|------|-------------|
| `targetId` | string | Entity ID from the protocol adapter |
| `targetType` | string | Entity type (`"light"`, `"group"`, `"scene-selector"`) |
| `dmxStart` | number | First DMX channel (1-512) |
| `channelMode` | string | One of the modes below |

### Channel Modes

| Mode | Channels | Layout |
|------|----------|--------|
| `8bit` | 3 | R, G, B (0-255 each) |
| `8bit-dimmable` | 4 | Dim, R, G, B (0-255 each) |
| `16bit` | 6 | R-coarse, R-fine, G-coarse, G-fine, B-coarse, B-fine |
| `scene-selector` | 1 | Value 0 = no action, 1-255 maps to scene list |
| `brightness` | 1 | 0-255, scaled to 16-bit for group brightness |

The end address is computed automatically: `dmxEnd = dmxStart + channelWidth - 1`.

## Proxy Targets

A proxy target is another Art-Net, sACN or [DDP](https://www.3waylabs.com/ddp/) receiver that gets selected channels of the Art-Net data this bridge receives. sACN and DDP are supported as output only.

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `id` | string | yes | Unique identifier. For sACN the source CID is derived from it and the host name. If either changes, receivers see a new source |
| `name` | string | no | Display name. sACN receivers see `ArtNet Bridge: <name>` |
| `protocol` | string | yes | `"artnet"`, `"sacn"` or `"ddp"` |
| `delivery` | string | yes | Art-Net: `"unicast"` or `"broadcast"`. sACN: `"unicast"` or `"multicast"`. DDP: `"unicast"` |
| `address` | string | unicast | IPv4 address of the device. For `"broadcast"` optional, default `255.255.255.255` |
| `port` | number | no | Default 6454 (Art-Net), 5568 (sACN) or 4048 (DDP) |
| `priority` | number | no | sACN only, 0-200, default 100 |
| `interfaceAddress` | string | no | sACN multicast only: IPv4 address of the local network interface to send from. Set it when the machine has several networks |
| `pixelFormat` | string | DDP | DDP only: `"rgb"` or `"rgbw"`, the format of all pixels of the device |
| `routes` | array | yes | Channel ranges to forward |

For Art-Net and sACN, each route copies one range. The source range has the same length as the target range.

| Field | Description |
|-------|-------------|
| `targetUniverse` | Universe sent to the target. Art-Net: 0-32767, sACN: 1-63999 |
| `targetStart`, `targetEnd` | First and last channel in the target universe, 1-512 |
| `sourceUniverse` | Art-Net universe received by this bridge, 0-based |
| `sourceStart` | First channel in the source universe, 1-512 |

### DDP Pixels

A DDP device, for example a WLED controller, is one row of pixels without universes. Each route shows the colors of one source universe on a range of pixels.

| Field | Description |
|-------|-------------|
| `targetStart`, `targetEnd` | First and last pixel, starting with 1 |
| `sourceUniverse`, `sourceStart` | As above |
| `sourceFormat` | `"rgb"`: 3 channels R, G, B. `"dimmer-rgb"`: 4 channels Dim, R, G, B |
| `pixelsPerInput` | Number of consecutive pixels that show one input color, default 1 |

A universe holds 170 `rgb` or 128 `dimmer-rgb` colors, so longer strips need one route per universe. This example converts two universes one to one to 300 pixels:

```json
{
  "id": "strip",
  "protocol": "ddp",
  "delivery": "unicast",
  "address": "192.168.1.60",
  "pixelFormat": "rgb",
  "routes": [
    { "targetStart": 1, "targetEnd": 170, "sourceUniverse": 10, "sourceStart": 1, "sourceFormat": "rgb" },
    { "targetStart": 171, "targetEnd": 300, "sourceUniverse": 11, "sourceStart": 1, "sourceFormat": "rgb" }
  ]
}
```

- The dimmer is multiplied into the color: `red * dimmer / 255`.
- For `"rgbw"`, white is the smallest of red, green and blue. It is subtracted from all three.
- Timecodes, discovery and the JSON messages of DDP are not supported.
- Pixels without a route are sent as black, up to the highest routed one.
- DDP cannot announce the end of the data. The device decides what it shows when no more data arrives.

### Waiting for All Source Universes

A controller sends the universes of one image one after the other. If several source universes feed one frame, the frame can contain new data of the first universe and old data of the others. On a long LED strip this can be visible as a break in fast effects.

`proxyFrameWaitMs` is a setting at the top level of the config, next to `proxyTargets`, and applies to all targets. It is the longest time in milliseconds, 0-1000, that a frame waits for the other universes after the first one arrived. The frame is sent earlier when all of them have arrived. The default is 15, which suits controllers with 25 to 44 fps that send all universes of an image within about 7 ms. With 0, a frame does not wait: it is sent with the data that is there, at most every 23 ms. Only the first frame after a start, or after sending stopped because the source was silent, waits up to one second for all universes.

The wait must be longer than the controller needs to send all universes of one image, and shorter than the pause before the next image. With a longer wait, one lost packet is enough to combine the end of each image with the start of the next one, and this can continue until the source pauses. About half the time between two images is a good start:

| Controller frame rate | Time between images | Suggested wait |
|-----------------------|---------------------|----------------|
| 25 fps | 40 ms | 20 ms |
| 30 fps | 33 ms | 15 ms |
| 40 fps | 25 ms | 12 ms |
| 44 fps (DMX maximum) | 23 ms | 10 ms |

- Above 43 fps, some images are skipped, because at most one frame is sent every 23 ms.
- If you still see breaks, the controller may need longer to send one image. Raise the value in small steps, but keep it below the pause between two images.
- If a universe stops, one frame waits the full time. After that, the universe is not waited for until it sends again.

### Behavior

- A frame is sent when source data arrives, at most about 43 per second and universe (DDP: per device). Unchanged data is repeated about once per second.
- About 10 seconds after the last source frame, sending stops, so the target can detect the signal loss. If several source universes feed one target universe, sending stops when all of them are silent. Until then the last values of a silent one are kept.
- When sending starts, the first frame waits up to 1 second until every source universe has delivered data.
- Art-Net 4 expects unicast. Use broadcast only for older devices that need it.
- Art-Net packets are sent to port 6454 (or the configured `port`) from a random source port. The specification also names 6454 as source port. A device or firewall that checks the source port ignores the data.
- A frame always starts at channel 1 and ends at the highest routed channel (Art-Net: at the next even channel). Channels in between without a route are sent as 0, because a DMX frame has no gaps. If another controller sends to the same universe, these zeros can conflict with it.
- Source channels without a route are not forwarded. If one has a value other than 0 and is not mapped to a bridge entity either, a warning is logged once per channel and start.
- One source channel can feed several targets and also a bridge entity.
- Source universes are announced to controllers in ArtPollReply together with the bridge universes.
- Changes need a restart.

## Rate Limit Configuration

Protocol adapters declare rate limits per category with a hard maximum and a default. Users can override the default but not exceed the maximum.

For Hue bridges:

| Category | Max/sec | Default/sec | Description |
|----------|---------|-------------|-------------|
| `light` | 10 | 10 | Individual light REST calls |
| `group` | 1 | 1 | Group state changes |
| `scene` | 1 | 1 | Scene activations |

Realtime entities (entertainment streaming) are rate-limited separately at approximately 6Hz for value changes, while the DTLS stream itself runs at 50Hz.

To override:

```json
"rateLimits": {
  "light": 5
}
```

This reduces the light update rate to 5/sec on that bridge.

## Validation Rules

The following are validated at config save time and at startup:

- `dmxStart` must be between 1 and 512
- Computed `dmxEnd` must not exceed 512
- No overlapping DMX ranges within the same universe (checked across all bridges)
- `channelMode` must be compatible with the entity's `channelLayout` type
- `universe` must be >= 0
- Each bridge must have a non-empty `id` and `protocol`
- User rate limit overrides must be between 0 and the declared maximum
- Proxy targets: unique `id`, valid IPv4 addresses, universes and channels within range
- Proxy routes of one target must not overlap in the target universe or pixels
- Two proxy targets must not send the same universe to the same address and port. For DDP, only one target per address and port is allowed
- `proxyFrameWaitMs` must be between 0 and 1000

An invalid proxy target in a hand-edited file is skipped and the reason is shown in the log and the web UI. The bridge still starts, but no config change can be saved until the target is fixed or removed. Of two conflicting targets, the first one runs. An invalid `proxyFrameWaitMs` is replaced by the default, with a message in the log. Correct it in the web UI or in the file, because it can also block saving.

## Default Values

A fresh config file contains:

```json
{
  "version": 1,
  "artnet": {
    "bindAddress": "0.0.0.0",
    "port": 6454
  },
  "web": {
    "port": 8080,
    "enabled": true
  },
  "bridges": []
}
```
