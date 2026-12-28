import { StationState } from '../types';
import { velocityOf } from './reachFlow';

/**
 * The moving water shared by the station cards (ChannelGauge) and the 2D
 * section (SensorSchematic), so both say the same thing: water moves only while
 * the station transmits. The motion itself is CSS — `channel-*` in index.css.
 */

export function isFlowing(station: StationState): boolean {
  return station.latest !== null && !station.isStale && station.latest.levelCm > 0;
}

/** A wavy surface at y = 0, starting one wavelength early so it can slide. */
export function surfacePath(width: number, wave: number, amplitude: number): string {
  let d = `M${-wave} 0`;
  for (let x = -wave; x < width; x += wave) {
    d += ` q${wave / 4} ${-amplitude * 2} ${wave / 2} 0 t${wave / 2} 0`;
  }
  return d;
}

/**
 * Seconds for a current streak to cross the drawing. Rounded, because every new
 * reading nudges the velocity and changing the duration makes the streak jump.
 */
export function crossingSeconds(station: StationState): number {
  const v = Math.min(3, Math.max(0.3, velocityOf(station)));
  return Math.round((3 + 3 / v) * 2) / 2;
}
