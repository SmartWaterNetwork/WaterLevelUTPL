import { useEffect, useRef, useState } from 'react';
import { Reading, StationConfig } from '../types';
import { fetchStationFeeds } from '../lib/thingspeak';
import { fetchFeedRange } from '../lib/feedHistory';
import { feedsToReadings } from '../utils/readings';
import { FlowEstimate, WARMUP_MS, withEstimatedFlow } from '../utils/estimatedFlow';

interface HydrographHistoryState {
  /** Station + settings these readings were derived with. */
  key: string;
  readings: Reading[];
  isLoading: boolean;
  error: string | null;
}

export interface HydrographHistory {
  readings: Reading[];
  isLoading: boolean;
  error: string | null;
  reload: () => void;
}

interface Target {
  key: string;
  config: StationConfig;
  flowEstimate: FlowEstimate | null;
  startMs: number;
  endMs: number;
  nonce: number;
}

/** What has already been downloaded: every reading in [startMs, endMs]. */
interface Cache {
  key: string;
  nonce: number;
  startMs: number;
  endMs: number;
  readings: Reading[];
}

function mergeReadings(a: Reading[], b: Reading[]): Reading[] {
  const byId = new Map<number, Reading>();
  a.forEach((r) => byId.set(r.entryId, r));
  b.forEach((r) => byId.set(r.entryId, r));
  return [...byId.values()].sort((x, y) => x.tMs - y.tMs);
}

/** Every reading of one station between two instants, with its flow. */
async function loadReadings(
  config: StationConfig,
  flowEstimate: FlowEstimate | null,
  from: number,
  to: number
): Promise<Reading[]> {
  const load = async (c: StationConfig, start: number) =>
    feedsToReadings(await fetchFeedRange((q) => fetchStationFeeds(c, q), start, to), c.settings, c.id);
  if (!flowEstimate) return load(config, from);

  const { model, sources } = flowEstimate;
  const [own, ...upstream] = await Promise.all([
    load(config, from - WARMUP_MS),
    // The level is worth showing even if a station upstream cannot be read.
    ...sources.map((c) => load(c, from - WARMUP_MS - model.lagMs).catch((): Reading[] => [])),
  ]);
  return withEstimatedFlow(own, upstream, flowEstimate, config.settings.flowUnit).filter(
    (r) => r.tMs >= from
  );
}

/** Downloads whatever `target` needs beyond the cache, and returns the new cache. */
async function extendCache(cache: Cache | null, target: Target): Promise<Cache> {
  const { key, nonce, config, flowEstimate, startMs } = target;
  // A picked day can end in the future; that part is not downloaded yet.
  const endMs = Math.min(target.endMs, Date.now());
  const load = (from: number, to: number) => loadReadings(config, flowEstimate, from, to);

  const usable =
    cache !== null &&
    cache.key === key &&
    cache.nonce === nonce &&
    startMs <= cache.endMs &&
    endMs >= cache.startMs;
  if (!usable) return { key, nonce, startMs, endMs, readings: await load(startMs, endMs) };

  const [head, tail] = await Promise.all([
    startMs < cache.startMs ? load(startMs, cache.startMs) : [],
    endMs > cache.endMs ? load(cache.endMs, endMs) : [],
  ]);
  return {
    key,
    nonce,
    startMs: Math.min(startMs, cache.startMs),
    endMs: Math.max(endMs, cache.endMs),
    readings: head.length || tail.length ? mergeReadings(cache.readings, [...head, ...tail]) : cache.readings,
  };
}

/** Same request, merely moved along by a new live reading. */
function isSameRequest(a: Target, b: Target): boolean {
  return a.key === b.key && a.nonce === b.nonce && a.endMs - a.startMs === b.endMs - b.startMs
    && Math.abs(a.endMs - b.endMs) < 3_600_000;
}

/**
 * On-demand fetch for the hydrograph's period/date picker, kept independent
 * of useStationNetwork's live poll — otherwise viewing "1 mes" of history
 * would get silently overwritten by the next 30 s refresh of "last N" live
 * readings, which always targets the active station at full depth.
 *
 * The window slides with every live reading, and a month takes many calls, so
 * what is already downloaded is kept and only the missing ends are requested.
 * A slide that arrives mid-download waits for it instead of restarting it.
 */
export function useHydrographHistory(
  config: StationConfig,
  flowEstimate: FlowEstimate | null,
  start: Date,
  end: Date
): HydrographHistory {
  const key = [config, ...(flowEstimate?.sources ?? [])]
    .map((c) => `${c.id}|${c.remote ? 1 : 0}|${JSON.stringify(c.settings)}`)
    .join('|');
  const [state, setState] = useState<HydrographHistoryState>({
    key,
    readings: [],
    isLoading: true,
    error: null,
  });
  const [nonce, setNonce] = useState(0);

  const cacheRef = useRef<Cache | null>(null);
  const wantedRef = useRef<Target | null>(null);
  const runningRef = useRef<{ target: Target } | null>(null);

  const startMs = start.getTime();
  const endMs = end.getTime();

  useEffect(() => {
    const wanted: Target = { key, config, flowEstimate, startMs, endMs, nonce };
    wantedRef.current = wanted;
    if (runningRef.current && isSameRequest(runningRef.current.target, wanted)) return;

    const run = { target: wanted };
    runningRef.current = run;
    setState((prev) => ({
      key,
      // Never leave one station's curve on screen under another's name.
      readings: prev.key === key ? prev.readings : [],
      isLoading: true,
      error: null,
    }));

    void (async () => {
      try {
        for (;;) {
          const target = run.target;
          const cache = await extendCache(cacheRef.current, target);
          if (runningRef.current !== run) return;
          cacheRef.current = cache;

          const latest = wantedRef.current ?? target;
          setState({
            key: target.key,
            readings: cache.readings.filter((r) => r.tMs >= target.startMs && r.tMs <= target.endMs),
            isLoading: false,
            error: null,
          });
          if (latest === target) break;
          run.target = latest;
        }
      } catch (err) {
        if (runningRef.current !== run) return;
        setState({
          key: run.target.key,
          readings: [],
          isLoading: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      runningRef.current = null;
    })();
    // `key` stands in for config: the catalogue may hand over an equal copy.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, startMs, endMs, nonce]);

  // Drops an in-flight download when the view closes.
  useEffect(
    () => () => {
      runningRef.current = null;
    },
    []
  );

  const isCurrent = state.key === key;
  return {
    readings: isCurrent ? state.readings : [],
    isLoading: isCurrent ? state.isLoading : true,
    error: isCurrent ? state.error : null,
    reload: () => setNonce((n) => n + 1),
  };
}
