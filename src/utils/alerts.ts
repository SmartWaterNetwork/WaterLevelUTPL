import { AlertConfig, StationState } from '../types';
import { LEVEL_THRESHOLDS } from '../theme';
import { convertFlowUnit, convertLevelValue, levelRateOfChange } from './flowCalculator';

/** How far back RATE_OF_CHANGE rules look to judge whether a rise is sustained. */
const RATE_OF_CHANGE_WINDOW_MIN = 60;

/**
 * How long a rule must stay clear before its event is over. Without it, a value
 * oscillating around the threshold would open a new event every few readings.
 */
const EVENT_QUIET_MS = 30 * 60_000;

/**
 * Tracks events by key, in reading time. Returns true only when this reading
 * opens a new one; `lastActive` maps each open event to when it last held.
 */
export function opensEvent(
  lastActive: Map<string, number>,
  key: string,
  isActive: boolean,
  tMs: number
): boolean {
  const last = lastActive.get(key);
  if (!isActive) {
    if (last !== undefined && tMs - last > EVENT_QUIET_MS) lastActive.delete(key);
    return false;
  }
  lastActive.set(key, tMs);
  return last === undefined;
}

/**
 * The threshold a rule applies to one station, in the rule's canonical unit
 * (cm, L/s or cm/h). High level is always the station's own `alerta`: 70 cm is
 * a flood in a gully and below the everyday minimum in the Malacatos.
 */
export function ruleThreshold(rule: AlertConfig, station: StationState): number {
  if (rule.type === 'MAX_LEVEL') {
    return (station.config.thresholds ?? LEVEL_THRESHOLDS).alerta;
  }
  return rule.threshold;
}

/**
 * Whether a rule is meant for this station. The network-wide flow limit was set
 * for the gullies, in L/s; a river that publishes its own flow carries several
 * times that on a dry day. A rule naming the station still applies to it.
 */
export function ruleCovers(rule: AlertConfig, station: StationState): boolean {
  if (rule.type !== 'MAX_FLOW') return true;
  // An estimate is good enough to show, not to raise an alarm.
  if (station.flowEstimate) return false;
  return rule.stationId === station.config.id || station.config.settings.conversionMode !== 'DIRECT';
}

export interface RuleResult {
  active: boolean;
  /** Value and threshold in the station's own display unit. */
  value: number;
  threshold: number;
  unit: string;
}

/**
 * Whether a rule holds on the station's latest reading; null when it cannot be
 * judged.
 */
export function evaluateRule(rule: AlertConfig, station: StationState): RuleResult | null {
  const { latest, config } = station;
  if (!latest || !ruleCovers(rule, station)) return null;

  const { levelUnit, flowUnit } = config.settings;
  const limit = ruleThreshold(rule, station);
  const above = (v: number) => v >= limit;
  const below = (v: number) => v <= limit;

  switch (rule.type) {
    case 'MAX_LEVEL':
    case 'MIN_LEVEL':
      return {
        active: rule.type === 'MAX_LEVEL' ? above(latest.levelCm) : below(latest.levelCm),
        value: latest.level,
        threshold: convertLevelValue(limit, levelUnit),
        unit: levelUnit,
      };
    case 'MAX_FLOW':
      if (latest.flow === null || latest.flowLps === null) return null;
      return {
        active: above(latest.flowLps),
        value: latest.flow,
        threshold: convertFlowUnit(limit, flowUnit),
        unit: flowUnit,
      };
    case 'RATE_OF_CHANGE': {
      const rate = levelRateOfChange(station.readings, RATE_OF_CHANGE_WINDOW_MIN);
      if (rate === null) return null;
      return {
        active: above(rate),
        value: convertLevelValue(rate, levelUnit),
        threshold: convertLevelValue(limit, levelUnit),
        unit: `${levelUnit}/h`,
      };
    }
    default:
      return null;
  }
}
