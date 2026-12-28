import { Reading, StationConfig } from '../types';
import { convertFlowUnit } from './flowCalculator';

/**
 * Flow for a station whose bed moves, so that no fixed rating curve holds.
 *
 * Q = a · (h − h0)^b, where h0 — the level at which the channel would run dry —
 * is found again for every reading: it is the median of what h0 had to be, over
 * the previous day, for the curve to give the flow measured upstream. The last
 * hours are left out of that window so a flood cannot correct itself away.
 *
 * It is a lower bound: tributaries without a gauge between the stations are not
 * in the reference. No alert is raised from it (see alerts.ts).
 */
export interface EstimatedFlowModel {
  a: number;
  b: number;
  /** ThingSpeak channels upstream whose flows add up to the reference. */
  sourceChannels: number[];
  /** Travel time from the upstream stations. */
  lagMs: number;
}

/** A model together with the stations that feed it. */
export interface FlowEstimate {
  model: EstimatedFlowModel;
  /** Short of `model.sourceChannels` when one is not in the catalogue. */
  sources: StationConfig[];
}

const HOUR = 3_600_000;
const WINDOW_MS = 24 * HOUR;
const GAP_MS = 3 * HOUR;
/** Two readings this far apart still count as simultaneous. */
const MATCH_MS = 10 * 60_000;
/** Fewer matches than this (6 h of the 24, at one every 10 min) is no base. */
const MIN_MATCHES = 36;

/** Readings needed before the first one that is to have a flow. */
export const WARMUP_MS = WINDOW_MS + GAP_MS;

/** Live depth for the stations involved: the warm-up plus what is on screen. */
export const LIVE_POINTS = 300;

/**
 * By channel, because it identifies the site: codes are chosen on registration.
 *
 * Sauces Norte (Río Zamora) from El León + Colegio DAB. Fitted on January–July
 * 2026 and checked on August–December 2026 against the upstream sum: within
 * ±30 % for 95 % of readings, 80 % above 15 m³/s and 69 % above 25 m³/s. Not
 * checked against a gauging yet. Its own published curve is not usable: for the
 * same upstream flow, the level there moved by a metre within the year.
 */
const MODELS: Record<number, EstimatedFlowModel> = {
  3185042: { a: 14, b: 1.3, sourceChannels: [3185036, 3185040], lagMs: HOUR },
};

export function flowEstimateFor(config: StationConfig, catalogue: StationConfig[]): FlowEstimate | null {
  const model = MODELS[config.settings.channelId];
  if (!model) return null;
  const sources = model.sourceChannels
    .map((id) => catalogue.find((c) => c.settings.channelId === id))
    .filter((c): c is StationConfig => c !== undefined);
  return { model, sources };
}

/** Index of the first reading at or after `t`. */
function firstAtOrAfter(tMs: number[], t: number): number {
  let lo = 0;
  let hi = tMs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (tMs[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function median(values: number[]): number {
  const v = [...values].sort((x, y) => x - y);
  const mid = v.length >> 1;
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * The same readings with their flow replaced by the estimate, or by null where
 * there is not enough upstream data to make one. `upstream` holds the readings
 * of each source, in any order; all inputs are sorted by time.
 */
export function withEstimatedFlow(
  readings: Reading[],
  upstream: Reading[][],
  { model, sources }: FlowEstimate,
  flowUnit: StationConfig['settings']['flowUnit']
): Reading[] {
  const { a, b, lagMs } = model;
  const isComplete = sources.length === model.sourceChannels.length;
  const series = upstream.map((s) => s.filter((r) => r.flowLps !== null));
  const seriesTimes = series.map((s) => s.map((r) => r.tMs));

  /** Upstream flow (m³/s) that is passing the station at `t`. */
  const referenceAt = (t: number): number | null => {
    let sum = 0;
    for (let s = 0; s < series.length; s++) {
      const i = firstAtOrAfter(seriesTimes[s], t - lagMs);
      const near = [series[s][i - 1], series[s][i]]
        .filter((r) => r !== undefined)
        .sort((x, y) => Math.abs(x.tMs - t + lagMs) - Math.abs(y.tMs - t + lagMs))[0];
      if (!near || Math.abs(near.tMs - t + lagMs) > MATCH_MS) return null;
      sum += near.flowLps! / 1000;
    }
    return sum;
  };

  const zeros: { t: number; h0: number }[] = [];
  if (isComplete) {
    for (const r of readings) {
      const q = referenceAt(r.tMs);
      if (q !== null) zeros.push({ t: r.tMs, h0: r.levelCm / 100 - Math.pow(q / a, 1 / b) });
    }
  }
  const zeroTimes = zeros.map((z) => z.t);

  return readings.map((r) => {
    const from = firstAtOrAfter(zeroTimes, r.tMs - GAP_MS - WINDOW_MS);
    const to = firstAtOrAfter(zeroTimes, r.tMs - GAP_MS);
    if (to - from < MIN_MATCHES) return { ...r, flow: null, flowLps: null };
    const h0 = median(zeros.slice(from, to).map((z) => z.h0));
    const flowLps = a * Math.pow(Math.max(0, r.levelCm / 100 - h0), b) * 1000;
    return {
      ...r,
      flow: Number(convertFlowUnit(flowLps, flowUnit).toFixed(2)),
      flowLps: Number(flowLps.toFixed(2)),
    };
  });
}
