import { isIPv4 } from "node:net";
import { ARTNET_PORT, MAX_DMX_LENGTH, MAX_PORT_ADDRESS } from "@artnet-bridge/artnet";
import { DDP_PORT, type DdpPixelFormat } from "@artnet-bridge/ddp";
import {
  MAX_SACN_PRIORITY,
  MAX_SACN_UNIVERSE,
  MIN_SACN_UNIVERSE,
  SACN_PORT,
  sacnMulticastAddress,
} from "@artnet-bridge/sacn";

/**
 * Copies one channel range of a universe we receive to a range of the same length in a universe
 * of the target.
 */
export interface ProxyRoute {
  /** Universe sent to the target. Art-Net: 0..32767, sACN: 1..63999 */
  targetUniverse: number;
  /** First channel written in the target universe, 1..512 */
  targetStart: number;
  /** Last channel written in the target universe (inclusive) */
  targetEnd: number;
  /** Art-Net universe received by this bridge, 0-based */
  sourceUniverse: number;
  /** First channel read from the source universe, 1..512 */
  sourceStart: number;
}

/** Format of the pixels of the target */
export type PixelFormat = DdpPixelFormat;

/** Channels of one input color: red, green, blue, optionally with a dimmer in front */
export type SourceFormat = "rgb" | "dimmer-rgb";

export const SOURCE_CHANNELS: Record<SourceFormat, number> = { rgb: 3, "dimmer-rgb": 4 };

/** Limits the frame size for a typing error in the config. The protocol allows more. */
const MAX_PIXELS = 65535;

/** Shows the input colors of a channel range on a range of pixels. */
export interface PixelRoute {
  /** First pixel of the target, 1..65535 */
  targetStart: number;
  /** Last pixel of the target (inclusive) */
  targetEnd: number;
  /** Art-Net universe received by this bridge, 0-based */
  sourceUniverse: number;
  /** First channel read from the source universe, 1..512 */
  sourceStart: number;
  sourceFormat: SourceFormat;
  /** Number of consecutive pixels that show one input color (default: 1) */
  pixelsPerInput?: number;
}

interface ProxyTargetBase {
  id: string;
  name?: string;
  /** Default: 6454 for Art-Net, 5568 for sACN, 4048 for DDP */
  port?: number;
}

export type ArtNetProxyTarget = ProxyTargetBase & {
  protocol: "artnet";
  routes: ProxyRoute[];
} & (
    | { delivery: "unicast"; address: string }
    /** Address defaults to 255.255.255.255 */
    | { delivery: "broadcast"; address?: string }
  );

export type SacnProxyTarget = ProxyTargetBase & {
  protocol: "sacn";
  routes: ProxyRoute[];
  /** 0..200, default 100 */
  priority?: number;
} & (
    | { delivery: "unicast"; address: string }
    /** `interfaceAddress`: IPv4 address of the local interface, default chosen by the OS */
    | { delivery: "multicast"; interfaceAddress?: string }
  );

export type DdpProxyTarget = ProxyTargetBase & {
  protocol: "ddp";
  delivery: "unicast";
  address: string;
  pixelFormat: PixelFormat;
  routes: PixelRoute[];
};

export type ProxyTargetConfig = ArtNetProxyTarget | SacnProxyTarget | DdpProxyTarget;

const DELIVERIES = {
  artnet: ["unicast", "broadcast"],
  sacn: ["unicast", "multicast"],
  ddp: ["unicast"],
};

const DEFAULT_PORTS = { artnet: ARTNET_PORT, sacn: SACN_PORT, ddp: DDP_PORT };

export const DEFAULT_BROADCAST_ADDRESS = "255.255.255.255";

export function proxyTargetPort(target: ProxyTargetConfig): number {
  return target.port ?? DEFAULT_PORTS[target.protocol];
}

export function routeSourceEnd(route: ProxyRoute): number {
  return route.sourceStart + route.targetEnd - route.targetStart;
}

function pixelRouteSourceEnd(route: PixelRoute): number {
  const { sourceStart, targetStart, targetEnd, sourceFormat, pixelsPerInput = 1 } = route;
  const inputs = Math.ceil((targetEnd - targetStart + 1) / pixelsPerInput);
  return sourceStart + inputs * SOURCE_CHANNELS[sourceFormat] - 1;
}

/** The channels a target reads. */
export function proxySourceRanges(
  target: ProxyTargetConfig,
): Array<{ universe: number; start: number; end: number }> {
  if (target.protocol === "ddp") {
    return target.routes.map((route) => ({
      universe: route.sourceUniverse,
      start: route.sourceStart,
      end: pixelRouteSourceEnd(route),
    }));
  }
  return target.routes.map((route) => ({
    universe: route.sourceUniverse,
    start: route.sourceStart,
    end: routeSourceEnd(route),
  }));
}

/** Everything that only one target may send to. */
function destinationKeys(target: ProxyTargetConfig): string[] {
  const port = proxyTargetPort(target);
  if (target.protocol === "ddp") return [`ddp ${target.address}:${port}`];
  return [...new Set(target.routes.map((route) => route.targetUniverse))].map(
    (universe) =>
      `${target.protocol} ${proxyTargetAddress(target, universe)}:${port} universe ${universe}`,
  );
}

/** Address one universe of the target is sent to. */
export function proxyTargetAddress(target: ProxyTargetConfig, universe: number): string {
  switch (target.delivery) {
    case "unicast":
      return target.address;
    case "broadcast":
      return target.address ?? DEFAULT_BROADCAST_ADDRESS;
    case "multicast":
      return sacnMulticastAddress(universe);
  }
}

function isProxyTargetConfig(value: unknown): value is ProxyTargetConfig {
  return validateProxyTarget(value).length === 0;
}

/** One entry of the `proxyTargets` section, either usable or with the reasons why it is not. */
export type ResolvedProxyTarget = { id: string; name: string } & (
  | { config: ProxyTargetConfig }
  | { errors: string[] }
);

/**
 * Check the `proxyTargets` section, including its structure, since it can come from a hand-edited
 * file. Of two targets that conflict with each other, the first one stays usable.
 */
export function resolveProxyTargets(value: unknown): ResolvedProxyTarget[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    return [{ id: "proxyTargets", name: "proxyTargets", errors: ["must be an array"] }];
  }

  const ids = new Set<string>();
  const destinations = new Map<string, string>();
  return value.map((target: unknown, index) => {
    const label = describeProxyTarget(target, index);
    if (!isProxyTargetConfig(target)) return { ...label, errors: validateProxyTarget(target) };

    const errors = new Array<string>();
    if (ids.has(target.id)) errors.push(`id "${target.id}" is used more than once`);
    const keys = destinationKeys(target);
    for (const key of keys) {
      const other = destinations.get(key);
      if (other !== undefined) {
        errors.push(`"${other}" already sends to ${key}. Put all routes into one target`);
      }
    }
    if (errors.length > 0) return { ...label, errors };

    ids.add(target.id);
    for (const key of keys) destinations.set(key, label.name);
    return { ...label, config: target };
  });
}

/** Returns array of error messages (empty = valid). */
export function validateProxyTargets(value: unknown): string[] {
  return resolveProxyTargets(value).flatMap((target) =>
    "errors" in target ? target.errors.map((err) => `Proxy target "${target.name}": ${err}`) : [],
  );
}

function describeProxyTarget(target: unknown, index: number): { id: string; name: string } {
  const text = (key: string): string | undefined => {
    const value = isRecord(target) ? target[key] : undefined;
    return typeof value === "string" && value.length > 0 ? value : undefined;
  };
  const id = text("id") ?? `#${index + 1}`;
  return { id, name: text("name") ?? id };
}

function validateProxyTarget(target: unknown): string[] {
  if (!isRecord(target)) return ["must be an object"];

  const errors = new Array<string>();
  if (typeof target.id !== "string" || target.id.length === 0) {
    errors.push("id must be a non-empty string");
  }
  if (target.name !== undefined && typeof target.name !== "string") {
    errors.push("name must be a string");
  }
  if (target.port !== undefined && !isIntegerIn(target.port, 1, 65535)) {
    errors.push("port must be 1-65535");
  }

  const { protocol } = target;
  if (protocol !== "artnet" && protocol !== "sacn" && protocol !== "ddp") {
    errors.push('protocol must be "artnet", "sacn" or "ddp"');
    return errors;
  }

  const { delivery } = target;
  if (typeof delivery !== "string" || !DELIVERIES[protocol].includes(delivery)) {
    errors.push(`delivery must be ${DELIVERIES[protocol].map((d) => `"${d}"`).join(" or ")}`);
  }
  if (delivery === "unicast" && !isUnicastIPv4(target.address)) {
    errors.push("address must be the IPv4 address of one device");
  } else if (target.address !== undefined && !isIPv4String(target.address)) {
    errors.push("address must be an IPv4 address");
  }
  if (target.interfaceAddress !== undefined && !isIPv4String(target.interfaceAddress)) {
    errors.push("interfaceAddress must be an IPv4 address");
  }
  if (target.priority !== undefined && !isIntegerIn(target.priority, 0, MAX_SACN_PRIORITY)) {
    errors.push(`priority must be 0-${MAX_SACN_PRIORITY}`);
  }

  if (protocol === "ddp" && target.pixelFormat !== "rgb" && target.pixelFormat !== "rgbw") {
    errors.push('pixelFormat must be "rgb" or "rgbw"');
  }

  if (!Array.isArray(target.routes)) {
    errors.push("routes must be an array");
    return errors;
  }
  const ranges = new Array<TargetRange>();
  for (const [index, route] of target.routes.entries()) {
    const routeErrors =
      protocol === "ddp" ? validatePixelRoute(route) : validateRoute(route, protocol);
    errors.push(...routeErrors.map((err) => `route ${index + 1}: ${err}`));
    if (routeErrors.length > 0) continue;
    const universe = protocol === "ddp" ? 0 : route.targetUniverse;
    ranges.push({ universe, start: route.targetStart, end: route.targetEnd });
  }
  errors.push(...findTargetOverlaps(ranges, protocol));
  return errors;
}

function validateRoute(route: unknown, protocol: "artnet" | "sacn"): string[] {
  if (!isRecord(route)) return ["must be an object"];

  const errors = new Array<string>();
  const [minUniverse, maxUniverse] =
    protocol === "artnet" ? [0, MAX_PORT_ADDRESS] : [MIN_SACN_UNIVERSE, MAX_SACN_UNIVERSE];
  if (!isIntegerIn(route.targetUniverse, minUniverse, maxUniverse)) {
    errors.push(`target universe must be ${minUniverse}-${maxUniverse}`);
  }
  if (!isIntegerIn(route.sourceUniverse, 0, MAX_PORT_ADDRESS)) {
    errors.push(`source universe must be 0-${MAX_PORT_ADDRESS}`);
  }

  const { targetStart, targetEnd, sourceStart } = route;
  if (
    !isIntegerIn(targetStart, 1, MAX_DMX_LENGTH) ||
    !isIntegerIn(targetEnd, targetStart, MAX_DMX_LENGTH)
  ) {
    errors.push(`target channels must be a range within 1-${MAX_DMX_LENGTH}`);
  } else if (!isIntegerIn(sourceStart, 1, MAX_DMX_LENGTH - (targetEnd - targetStart))) {
    errors.push(`source channels must be within 1-${MAX_DMX_LENGTH}`);
  }
  return errors;
}

function validatePixelRoute(route: unknown): string[] {
  if (!isRecord(route)) return ["must be an object"];

  const errors = new Array<string>();
  if (!isIntegerIn(route.sourceUniverse, 0, MAX_PORT_ADDRESS)) {
    errors.push(`source universe must be 0-${MAX_PORT_ADDRESS}`);
  }
  const { targetStart, targetEnd, sourceStart, sourceFormat, pixelsPerInput = 1 } = route;
  if (sourceFormat !== "rgb" && sourceFormat !== "dimmer-rgb") {
    errors.push('sourceFormat must be "rgb" or "dimmer-rgb"');
  } else if (!isIntegerIn(pixelsPerInput, 1, MAX_PIXELS)) {
    errors.push(`pixelsPerInput must be 1-${MAX_PIXELS}`);
  } else if (
    !isIntegerIn(targetStart, 1, MAX_PIXELS) ||
    !isIntegerIn(targetEnd, targetStart, MAX_PIXELS)
  ) {
    errors.push(`target pixels must be a range within 1-${MAX_PIXELS}`);
  } else {
    const inputs = Math.ceil((targetEnd - targetStart + 1) / pixelsPerInput);
    const lastStart = MAX_DMX_LENGTH - inputs * SOURCE_CHANNELS[sourceFormat] + 1;
    if (lastStart < 1) {
      errors.push("needs more than one source universe. Split the pixels into several routes");
    } else if (!isIntegerIn(sourceStart, 1, lastStart)) {
      errors.push(`source channels must be within 1-${MAX_DMX_LENGTH}`);
    }
  }
  return errors;
}

/** Longest wait that `proxyFrameWaitMs` accepts */
const MAX_FRAME_WAIT_MS = 1000;

/** Returns array of error messages (empty = valid). */
export function validateFrameWait(value: unknown): string[] {
  return value === undefined || isIntegerIn(value, 0, MAX_FRAME_WAIT_MS)
    ? []
    : [`proxyFrameWaitMs must be 0-${MAX_FRAME_WAIT_MS}`];
}

interface TargetRange {
  /** 0 for DDP, which has no universes */
  universe: number;
  start: number;
  end: number;
}

function findTargetOverlaps(
  ranges: TargetRange[],
  protocol: ProxyTargetConfig["protocol"],
): string[] {
  const errors = new Array<string>();
  const sorted = [...ranges].sort((a, b) => a.universe - b.universe || a.start - b.start);
  let widest = sorted[0];
  for (const range of sorted.slice(1)) {
    if (range.universe === widest.universe && range.start <= widest.end) {
      const overlap = `${widest.start}-${widest.end} and ${range.start}-${range.end} overlap`;
      errors.push(
        protocol === "ddp"
          ? `target pixels ${overlap}`
          : `target channels ${overlap} in universe ${range.universe}`,
      );
    }
    if (range.universe !== widest.universe || range.end > widest.end) widest = range;
  }
  return errors;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIntegerIn(value: unknown, min: number, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
}

/** False for multicast groups, 255.255.255.255 and 0.x.x.x. Subnet broadcast is not detected. */
function isUnicastIPv4(value: unknown): value is string {
  return isIPv4String(value) && isIntegerIn(Number.parseInt(value, 10), 1, 223);
}

function isIPv4String(value: unknown): value is string {
  return typeof value === "string" && isIPv4(value);
}
