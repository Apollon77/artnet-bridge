# Web UI

## Accessing the UI

The web UI starts by default on port 8080. Open `http://localhost:8080` in a browser.

Change the port with `--port <number>` or in the config file under `web.port`. Disable the UI entirely with `--no-web` or `web.enabled: false`.

## Compact View (Default)

The default view shows a compact overview of the system:

- All configured bridges with connection status
- Entity count per bridge (realtime vs limited)
- ArtNet frame rate per active universe
- Proxy targets with their state: sending with frame rate, waiting for input, or error. Hidden if none is configured
- Link to protocol-specific pages per bridge (if the adapter registered web handlers)
- No live per-entity data by default (to keep bandwidth low)

## Detail Panels

Click a bridge to expand its detail panel. This shows:

- Per-entity status: current RGB/state, last update timestamp, control mode badge ("realtime" or "limited")
- Rate limit budget usage per category (e.g., "lights: 8/10 req/s used")
- DTLS streaming stats for realtime bridges (packets sent, connection state)
- Debug test controls: solid color buttons to send values directly (bypasses ArtNet, useful for testing). Only color entities are selected by default; entities without color, such as smart plugs, must be ticked explicitly

Detail panels are loaded on demand. Entity data is only pushed to the client for bridges with an active subscription.

## Proxy Targets

Open **Config** and scroll to **Proxy targets** to forward received channels to other Art-Net, sACN or DDP devices:

1. Click **Add Art-Net target** or **Add sACN target** and enter name, delivery and address.
2. Enter the target universe and the target channels, for example `1-16, 33-48`, and the input universe of this bridge that supplies the data. Click **Add channels**.
3. Each range becomes a row. The input channels are preset to the same numbers, or to the first free block if those are in use. Adjust them in the row. A warning is shown for input channels that also control something else.
4. Click **Save config** and restart the bridge.

For DDP devices such as WLED, click **Add DDP target**, enter the IP address and select the pixel format. Then enter the number of pixels, the input format and the first input universe, and click **Add pixels**. One row per input universe is created, because a universe holds only 170 RGB or 128 Dimmer+RGB colors. With **Pixels per input color** above 1, one input color controls several pixels.

**Wait for all input universes (ms)** helps if a target is fed by several input universes and shows breaks in fast effects. See [Waiting for All Source Universes](configuration.md#waiting-for-all-source-universes) for suitable values.

**Save config** keeps changes that were made elsewhere, for example with the CLI, in sections that were not edited on the page. If the ArtNet settings or the proxy settings were changed both on the page and elsewhere, nothing is saved and a message is shown.

See [Configuration](configuration.md#proxy-targets) for all options and the sending behavior.

## WebSocket Protocol

The UI uses a WebSocket connection for live status updates. The subscription model keeps traffic minimal: no data is pushed unless the client subscribes to specific bridges.

### Messages

Client to server:

```json
{ "type": "subscribe", "bridgeId": "hue-living-room" }
```

```json
{ "type": "unsubscribe", "bridgeId": "hue-living-room" }
```

Server to client (status updates for subscribed bridges):

```json
{ "type": "status", "bridgeId": "hue-living-room", "data": { "connected": true, "streaming": true, "stats": {} } }
```

Server to client (ArtNet stats):

```json
{ "type": "artnet", "data": { "universes": { "0": { "fps": 40 } } } }
```

All messages carry a `type` discriminator. The server pushes status updates at approximately 2Hz (500ms interval) for subscribed bridges.

## Config Editing

The web UI provides REST endpoints for configuration management:

- View current config
- Add/edit/remove bridge configurations
- Update channel mappings
- Changes are written to the config file with file locking to prevent conflicts with CLI operations

See the [Configuration](configuration.md) docs for the full schema.
