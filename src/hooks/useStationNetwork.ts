import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChannelSettings, Reading, StationConfig, StationState, ThingSpeakFeed, Trend } from '../types';
import { STALE_AFTER_MS, levelToStatus } from '../theme';
import { fetchStationFeeds } from '../lib/thingspeak';
import { feedsToReadings } from '../utils/readings';
import { LIVE_POINTS, flowEstimateFor, withEstimatedFlow } from '../utils/estimatedFlow';

/** Points pulled for the stations you are not currently looking at. */
const BACKGROUND_POINTS = 60;

/** A rise or fall smaller than this (cm) over the window still reads as stable. */
const TREND_DEADBAND_CM = 0.5;

/** Readings a station shows: the active one at full depth, the rest a sparkline's worth. */
function visiblePoints(config: StationConfig, activeId: string): number {
  const { resultsCount } = config.settings;
  return config.id === activeId ? resultsCount : Math.min(resultsCount, BACKGROUND_POINTS);
}

/** Stations whose flow is estimated, and the ones it is estimated from. */
function idsNeedingDepth(configs: StationConfig[]): Set<string> {
  const ids = new Set<string>();
  configs.forEach((config) => {
    const estimate = flowEstimateFor(config, configs);
    if (estimate) [config, ...estimate.sources].forEach((c) => ids.add(c.id));
  });
  return ids;
}

/** Compares the mean of the two halves of the window. */
function computeTrend(readings: Reading[]): Trend {
  if (readings.length < 4) return 'STABLE';
  const mid = Math.floor(readings.length / 2);
  const mean = (arr: Reading[]) => arr.reduce((sum, r) => sum + r.levelCm, 0) / arr.length;
  const delta = mean(readings.slice(mid)) - mean(readings.slice(0, mid));
  if (delta > TREND_DEADBAND_CM) return 'RISING';
  if (delta < -TREND_DEADBAND_CM) return 'FALLING';
  return 'STABLE';
}

interface ChannelData {
  feeds: ThingSpeakFeed[];
  loading: boolean;
  error: string | null;
  /** The channel answered at least once. Distinguishes "empty" from "not asked yet". */
  fetched: boolean;
}

const emptyChannel: ChannelData = { feeds: [], loading: true, error: null, fetched: false };

export interface StationNetwork {
  stations: StationState[];
  /** Null only while the catalogue is empty — no stations configured yet. */
  active: StationState | null;
  activeId: string;
  setActiveId: (id: string) => void;
  /** Per-station overrides applied on top of the static config. */
  updateSettings: (stationId: string, settings: ChannelSettings) => void;
  refresh: () => void;
  /** True while any channel is in flight. */
  isRefreshing: boolean;
  /** False when every channel failed — i.e. the browser or server is offline. */
  isOnline: boolean;
  lastSyncedAt: number | null;
}

/**
 * Polls every station in the network and derives the state the UI renders.
 *
 * The active station is fetched at its full configured depth; the rest use a
 * shorter window, which is all the side-panel sparklines need.
 */
export function useStationNetwork(configs: StationConfig[]): StationNetwork {
  const [overrides, setOverrides] = useState<Record<string, ChannelSettings>>({});
  const [channels, setChannels] = useState<Record<string, ChannelData>>(() =>
    Object.fromEntries(configs.map((c) => [c.id, emptyChannel]))
  );
  // Empty until the catalogue arrives: with the stations in the database, the
  // first render happens before there is anything to select.
  const [activeId, setActiveId] = useState<string>(configs[0]?.id ?? '');
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number>(() => Date.now());

  /** Config with any user override applied. */
  const resolved = useMemo<StationConfig[]>(
    () => configs.map((c) => (overrides[c.id] ? { ...c, settings: overrides[c.id] } : c)),
    [configs, overrides]
  );

  // Read inside the polling loop so the interval never closes over stale config.
  const resolvedRef = useRef(resolved);
  resolvedRef.current = resolved;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  const load = useCallback(async (stationIds?: string[]) => {
    const targets = resolvedRef.current.filter((c) => !stationIds || stationIds.includes(c.id));
    if (targets.length === 0) return;

    setChannels((prev) => {
      const next = { ...prev };
      targets.forEach((c) => {
        next[c.id] = { ...(next[c.id] ?? emptyChannel), loading: true };
      });
      return next;
    });

    const deep = idsNeedingDepth(resolvedRef.current);
    await Promise.all(
      targets.map(async (config) => {
        const visible = visiblePoints(config, activeIdRef.current);
        const points = deep.has(config.id) ? Math.max(visible, LIVE_POINTS) : visible;

        try {
          const feeds = await fetchStationFeeds(config, { results: points });
          setChannels((prev) => ({
            ...prev,
            [config.id]: { feeds, loading: false, error: null, fetched: true },
          }));
        } catch (err) {
          setChannels((prev) => ({
            ...prev,
            [config.id]: {
              feeds: prev[config.id]?.feeds ?? [],
              loading: false,
              error: err instanceof Error ? err.message : String(err),
              fetched: true,
            },
          }));
        }
      })
    );

    setLastSyncedAt(Date.now());
  }, []);

  // Initial load plus the polling loop. The shortest configured interval wins.
  const pollSeconds = useMemo(
    () =>
      resolved.length === 0
        ? 60
        : Math.max(10, Math.min(...resolved.map((c) => c.settings.autoRefreshInterval))),
    [resolved]
  );

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), pollSeconds * 1000);
    return () => clearInterval(timer);
  }, [load, pollSeconds]);

  // Keep the selection on a station that still exists: the catalogue arrives
  // after the first render, and an admin can delete the one you were looking at.
  const ids = resolved.map((c) => c.id).join('|');
  useEffect(() => {
    const available = ids ? ids.split('|') : [];
    if (available.length === 0) {
      if (activeId !== '') setActiveId('');
    } else if (!available.includes(activeId)) {
      setActiveId(available[0]);
    }
  }, [ids, activeId]);

  // Refetch the newly selected station at full depth right away.
  useEffect(() => {
    if (!activeId) return;
    void load([activeId]);
  }, [activeId, load]);

  // Drives the "hace N minutos" labels and the staleness flag without a refetch.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const stations = useMemo<StationState[]>(
    () =>
      resolved.map((config) => {
        const channel = channels[config.id] ?? emptyChannel;
        const readingsOf = (c: StationConfig) =>
          feedsToReadings((channels[c.id] ?? emptyChannel).feeds, c.settings, c.id);
        const flowEstimate = flowEstimateFor(config, resolved);
        const all = flowEstimate
          ? withEstimatedFlow(
              readingsOf(config),
              flowEstimate.sources.map(readingsOf),
              flowEstimate,
              config.settings.flowUnit
            )
          : readingsOf(config);
        const readings = all.slice(-visiblePoints(config, activeId));
        const latest = readings.length > 0 ? readings[readings.length - 1] : null;
        const isStale = latest !== null && now - latest.tMs > STALE_AFTER_MS;

        return {
          config,
          flowEstimate,
          readings,
          latest,
          status: !latest
            ? 'OFFLINE'
            : isStale
            ? 'STALE'
            : levelToStatus(latest.levelCm, config.thresholds),
          trend: computeTrend(readings),
          isStale,
          isLoading: channel.loading,
          isEmpty: channel.fetched && channel.error === null && readings.length === 0,
          error: channel.error,
        };
      }),
    [resolved, channels, now, activeId]
  );

  const active = stations.find((s) => s.config.id === activeId) ?? stations[0] ?? null;

  const updateSettings = useCallback(
    (stationId: string, settings: ChannelSettings) => {
      setOverrides((prev) => ({ ...prev, [stationId]: settings }));
      // Pull again with the new depth/channel so the change is visible at once.
      window.setTimeout(() => void load([stationId]), 0);
    },
    [load]
  );

  const isRefreshing = stations.some((s) => s.isLoading);
  // Nothing configured is not the same as nothing reachable.
  const isOnline = stations.length === 0 || stations.some((s) => s.error === null);

  return {
    stations,
    active,
    activeId,
    setActiveId,
    updateSettings,
    refresh: () => void load(),
    isRefreshing,
    isOnline,
    lastSyncedAt,
  };
}
