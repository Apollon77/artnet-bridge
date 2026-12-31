import * as assert from "node:assert/strict";
import { ArtNetReceiver } from "@artnet-bridge/artnet";
import type {
  Entity,
  ProtocolAdapter,
  ProtocolBridge,
  EntityUpdate,
  EntityValue,
  DiscoveredBridge,
  PairingResult,
  AdapterStatus,
} from "@artnet-bridge/protocol";
import type { AppConfig } from "../../src/config/ConfigSchema.js";
import { CURRENT_CONFIG_VERSION } from "../../src/config/ConfigSchema.js";
import { ConfigManager } from "../../src/config/ConfigManager.js";
import { BridgeOrchestrator } from "../../src/BridgeOrchestrator.js";
import { WebServer } from "../../src/web/WebServer.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";

// --- Test helpers ---

function makeTestConfig(): AppConfig {
  return {
    version: CURRENT_CONFIG_VERSION,
    artnet: { bindAddress: "127.0.0.1", port: 6454 },
    web: { port: 0, enabled: true },
    bridges: [],
  };
}

function limitedEntity(id: string, layout: "rgb" | "brightness"): Entity {
  return {
    id,
    metadata: { name: id, type: "light" },
    controlMode: "limited",
    category: "light",
    channelLayout: { type: layout },
  };
}

class StubAdapter implements ProtocolAdapter {
  readonly id = "stub-adapter";
  readonly name = "Stub";
  readonly type = "stub";

  async connect(): Promise<void> {}
  async disconnect(): Promise<void> {}
  async discover(): Promise<DiscoveredBridge[]> {
    return [{ id: "disc-1", host: "192.168.1.1", protocol: "stub", metadata: {} }];
  }
  async pair(_target: DiscoveredBridge): Promise<PairingResult> {
    return { success: true, connection: { key: "test-key" } };
  }
  readonly limitedUpdates = new Array<string>();

  async getBridges(): Promise<ProtocolBridge[]> {
    const metadata = { name: "Stub bridge", host: "192.168.1.1" };
    return [
      {
        id: "mixed-bridge",
        metadata,
        entities: [limitedEntity("color-light", "rgb"), limitedEntity("plug", "brightness")],
        rateLimits: {},
      },
      {
        id: "plug-bridge",
        metadata,
        entities: [limitedEntity("plug", "brightness")],
        rateLimits: {},
      },
    ];
  }
  async handleRealtimeUpdate(_bridgeId: string, _updates: EntityUpdate[]): Promise<void> {}
  async handleLimitedUpdate(
    _bridgeId: string,
    entityId: string,
    _value: EntityValue,
  ): Promise<void> {
    this.limitedUpdates.push(entityId);
  }
  getStatus(): AdapterStatus {
    return { connected: true, bridges: {} };
  }
}

describe("WebServer", () => {
  let server: WebServer;
  let baseUrl: string;
  let tmpDir: string;
  let configManager: ConfigManager;
  let adapter: StubAdapter;

  before(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "webserver-test-"));
    const configPath = join(tmpDir, "config.json");
    configManager = new ConfigManager(configPath);

    const config = makeTestConfig();
    const artnet = new ArtNetReceiver({ bindAddress: "127.0.0.1", port: 0 });
    const factories = new Map();
    const orchestrator = new BridgeOrchestrator(config, artnet, factories);

    adapter = new StubAdapter();

    server = new WebServer({
      port: 0, // ephemeral port
      orchestrator,
      configManager,
      adapters: [adapter],
    });

    await server.start();
    const addr = server.address;
    assert.ok(addr, "Server should have an address after start");
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await server.stop();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  it("GET /api/config returns config", async () => {
    const res = await fetch(`${baseUrl}/api/config`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.version, CURRENT_CONFIG_VERSION);
  });

  it("PUT /api/config with valid config saves it", async () => {
    const config = makeTestConfig();
    const res = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(config),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
  });

  it("PUT /api/config rejects a save based on an older revision", async () => {
    const get = async (): Promise<string> => {
      const res = await fetch(`${baseUrl}/api/config`);
      return res.headers.get("X-Config-Revision") ?? "";
    };
    const put = (port: number, revision: string): Promise<Response> =>
      fetch(`${baseUrl}/api/config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-Config-Revision": revision },
        body: JSON.stringify({
          ...makeTestConfig(),
          artnet: { bindAddress: "127.0.0.1", port },
        }),
      });

    configManager.save(makeTestConfig());
    const old = await get();
    assert.equal((await put(7000, old)).status, 200);
    const rejected = await put(7001, old);
    assert.equal(rejected.status, 409);
    assert.match((await rejected.json()).error, /changed in the meantime/);
    assert.equal(configManager.load().artnet.port, 7000, "file stays unchanged");
    assert.equal((await put(7001, await get())).status, 200);
  });

  it("PUT /api/config with invalid config returns 400", async () => {
    const badConfig = { version: 999, artnet: {}, web: {}, bridges: [] };
    const res = await fetch(`${baseUrl}/api/config`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(badConfig),
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(Array.isArray(body.errors));
    assert.ok(body.errors.length > 0);
  });

  it("PUT /api/config saves valid proxy targets and rejects invalid ones", async () => {
    const target = {
      id: "p1",
      protocol: "sacn",
      delivery: "multicast",
      routes: [
        { targetUniverse: 1, targetStart: 1, targetEnd: 8, sourceUniverse: 0, sourceStart: 1 },
      ],
    };
    const put = (proxyTargets: unknown): Promise<Response> =>
      fetch(`${baseUrl}/api/config`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...makeTestConfig(), proxyTargets }),
      });

    assert.equal((await put([target])).status, 200);
    assert.deepEqual(configManager.load().proxyTargets, [target]);

    const rejected = await put([{ ...target, routes: undefined }]);
    assert.equal(rejected.status, 400);
    assert.match((await rejected.json()).errors[0], /routes must be an array/);
    assert.deepEqual(configManager.load().proxyTargets, [target], "file stays unchanged");
  });

  it("GET /api/status returns status", async () => {
    const res = await fetch(`${baseUrl}/api/status`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok("artnet" in body);
    assert.ok("bridges" in body);
  });

  it("GET /api/bridges/discover returns discovered bridges", async () => {
    const res = await fetch(`${baseUrl}/api/bridges/discover`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body));
    assert.equal(body.length, 1);
    assert.equal(body[0].id, "disc-1");
  });

  it("GET /api/bridges/:id/resources returns 404 for unknown bridge", async () => {
    const res = await fetch(`${baseUrl}/api/bridges/nonexistent/resources`);
    assert.equal(res.status, 404);
  });

  it("POST /api/bridges/pair reports an error if the config cannot be saved", async () => {
    const pair = (host: string): Promise<Response> =>
      fetch(`${baseUrl}/api/bridges/pair`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: "stub", id: "x", host }),
      });
    assert.equal((await pair("10.0.0.1")).status, 200);

    const saved = readFileSync(configManager.configPath, "utf-8");
    writeFileSync(
      configManager.configPath,
      JSON.stringify({ ...makeTestConfig(), proxyTargets: "invalid" }),
    );
    try {
      const res = await pair("10.0.0.2");
      assert.equal(res.status, 500);
      assert.match((await res.json()).error, /config was not saved/);
    } finally {
      writeFileSync(configManager.configPath, saved);
    }
  });

  describe("POST /api/bridges/:id/test", () => {
    function postTest(bridgeId: string, body: object) {
      adapter.limitedUpdates.length = 0;
      return fetch(`${baseUrl}/api/bridges/${bridgeId}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    }

    it("sends only to color entities without a selection", async () => {
      const res = await postTest("mixed-bridge", { color: [255, 0, 0] });
      assert.equal(res.status, 200);
      assert.deepEqual(adapter.limitedUpdates, ["color-light"]);
    });

    it("sends to an entity without color if it is selected", async () => {
      const res = await postTest("mixed-bridge", { color: [255, 0, 0], entityIds: ["plug"] });
      assert.equal(res.status, 200);
      assert.deepEqual(adapter.limitedUpdates, ["plug"]);
    });

    it("rejects a test without a selection if the bridge has no color entities", async () => {
      const res = await postTest("plug-bridge", { color: [255, 0, 0] });
      assert.equal(res.status, 400);
      assert.deepEqual(adapter.limitedUpdates, []);
    });
  });
});
