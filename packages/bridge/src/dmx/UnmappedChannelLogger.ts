const LOG_INTERVAL_MS = 10_000;

/** Inclusive range of 1-based DMX channels */
export interface ChannelRange {
  start: number;
  end: number;
}

interface UniverseState {
  mapped: ReadonlySet<number>;
  reported: Set<number>;
  pending: Set<number>;
  lastLogTime: number;
}

/**
 * Logs input channels that carry a value other than 0 although nothing uses them, which usually
 * means that a mapping is missing. Each channel is logged once, with at most one line per universe
 * and interval.
 */
export class UnmappedChannelLogger {
  private readonly universes = new Map<number, UniverseState>();

  /** @param mapped - used channels per universe; other universes are not checked */
  constructor(
    mapped: ReadonlyMap<number, ChannelRange[]>,
    private readonly logIntervalMs = LOG_INTERVAL_MS,
  ) {
    for (const [universe, ranges] of mapped) {
      const channels = new Set<number>();
      for (const { start, end } of ranges) {
        for (let channel = start; channel <= end; channel++) channels.add(channel);
      }
      this.universes.set(universe, {
        mapped: channels,
        reported: new Set<number>(),
        pending: new Set<number>(),
        lastLogTime: -Infinity,
      });
    }
  }

  check(universe: number, data: Uint8Array): void {
    const state = this.universes.get(universe);
    if (!state) return;

    for (let i = 0; i < data.length; i++) {
      const channel = i + 1;
      if (data[i] !== 0 && !state.mapped.has(channel) && !state.reported.has(channel)) {
        state.pending.add(channel);
      }
    }

    const now = performance.now();
    if (state.pending.size === 0 || now - state.lastLogTime < this.logIntervalMs) return;
    console.warn(
      `[Proxy] Universe ${universe}: unmapped channels ${formatChannels(state.pending)} ` +
        `received values other than 0 and are not forwarded`,
    );
    for (const channel of state.pending) state.reported.add(channel);
    state.pending.clear();
    state.lastLogTime = now;
  }
}

/** For example "1-3, 7" */
function formatChannels(channels: ReadonlySet<number>): string {
  const ranges = new Array<ChannelRange>();
  for (const channel of [...channels].sort((a, b) => a - b)) {
    const last = ranges.at(-1);
    if (last?.end === channel - 1) last.end = channel;
    else ranges.push({ start: channel, end: channel });
  }
  return ranges
    .map(({ start, end }) => (start === end ? `${start}` : `${start}-${end}`))
    .join(", ");
}
