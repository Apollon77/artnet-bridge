// ArtNet Bridge - main application package
export { ConfigManager } from "./config/ConfigManager.js";
export { ConfigLock } from "./config/ConfigLock.js";
export {
  type AppConfig,
  type BridgeConfig,
  CURRENT_CONFIG_VERSION,
  DEFAULT_CONFIG,
  validateConfig,
} from "./config/ConfigSchema.js";
export {
  type ArtNetProxyTarget,
  type DdpProxyTarget,
  type PixelFormat,
  type PixelRoute,
  type ProxyRoute,
  type ProxyTargetConfig,
  type SacnProxyTarget,
  type SourceFormat,
  validateProxyTargets,
} from "./config/ProxyConfig.js";
export type { ProxyTargetStatus } from "./proxy/DmxProxy.js";
export { DmxMapper, type ExtractedValue } from "./dmx/DmxMapper.js";
export { RealtimeScheduler } from "./scheduler/RealtimeScheduler.js";
export { LimitedScheduler } from "./scheduler/LimitedScheduler.js";
export {
  BridgeOrchestrator,
  type RuntimeStatus,
  type BridgeRuntimeStatus,
  type ProtocolAdapterFactory,
} from "./BridgeOrchestrator.js";
export { WebServer, type WebServerOptions } from "./web/WebServer.js";
export { WebSocketHandler } from "./web/WebSocketHandler.js";
