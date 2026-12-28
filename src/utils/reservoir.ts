import { Reading, StationState } from '../types';

/**
 * Spill level (cm) of the stations that sit in a gated basin rather than in a
 * river, by ThingSpeak channel. With the gates shut the basin fills to the
 * crest and overflows, so the level parks there: in the record of station 01,
 * September – December 2026, it spends 72 % of the time between 4.90 and 5.00 m.
 */
const SPILL_LEVEL_CM: Record<number, number> = {
  3440458: 490, // Desarenador La Tebaida
};

/** How far below the crest still counts as full. */
const FULL_MARGIN_CM = 5;
/** A change smaller than this over half an hour is a steady level. */
const STEADY_CM = 5;
const HALF_HOUR_MS = 30 * 60_000;
const EDGE_MS = 5 * 60_000;

/**
 * What the level says about the gates; nobody reports their position.
 *
 * Below the crest the gates are the only way out, so water that is not rising
 * there must be leaving through them. Full and steady means they are shut. A
 * rising basin is ambiguous — gates just closed, or a flood outrunning them —
 * and so is a full one that is still changing: those say what the water does
 * and leave the gates out.
 */
export type ReservoirState = 'CERRADAS' | 'ABIERTAS' | 'LLENANDOSE' | 'REBOSANDO';

export const reservoirText: Record<ReservoirState, { value: string; label: string; phrase: string }> = {
  CERRADAS: { value: 'Cerradas', label: 'Compuertas est.', phrase: 'compuertas cerradas (est.)' },
  ABIERTAS: { value: 'Abiertas', label: 'Compuertas est.', phrase: 'compuertas abiertas (est.)' },
  LLENANDOSE: { value: 'Llenándose', label: 'Embalse', phrase: 'llenándose' },
  REBOSANDO: { value: 'Rebosando', label: 'Embalse', phrase: 'rebosando' },
};

export function spillLevelCm(station: StationState): number | null {
  return SPILL_LEVEL_CM[station.config.settings.channelId] ?? null;
}

const median = (readings: Reading[]) => {
  const levels = readings.map((r) => r.levelCm).sort((a, b) => a - b);
  return levels[Math.floor(levels.length / 2)];
};

/** Null for a river station, an out-of-date reading, or too short a record to judge. */
export function reservoirState(station: StationState): ReservoirState | null {
  const spill = spillLevelCm(station);
  const { latest, readings, isStale } = station;
  if (spill === null || !latest || isStale) return null;

  const recent = readings.filter((r) => r.tMs >= latest.tMs - HALF_HOUR_MS);
  const span = latest.tMs - recent[0].tMs;
  if (span < HALF_HOUR_MS / 2) return null;

  const now = median(recent.filter((r) => r.tMs >= latest.tMs - EDGE_MS));
  const before = median(recent.filter((r) => r.tMs <= recent[0].tMs + EDGE_MS));
  const change = ((now - before) * HALF_HOUR_MS) / span;

  if (now >= spill - FULL_MARGIN_CM) return Math.abs(change) <= STEADY_CM ? 'CERRADAS' : 'REBOSANDO';
  return change <= STEADY_CM ? 'ABIERTAS' : 'LLENANDOSE';
}
