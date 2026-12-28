import { ChannelSettings } from '../types';

/**
 * Highest level ever recorded (cm), by ThingSpeak channel, for the stations
 * whose sensor height nobody has measured. November 2025 – December 2026.
 *
 * Such a station is registered with this figure as its installation height, and
 * the section is then drawn to the scale of the recorded maximum and says so.
 * Entering the measured height in the station form is all it takes to switch to
 * it: the two values stop matching.
 */
const RECORDED_MAXIMA_CM: Record<number, number> = {
  3185036: 118, // El León
  3185040: 109, // Colegio DAB
  3185042: 272, // Sauces Norte
};

/** True when the configured height is really the recorded maximum. */
export function isScaledToMaximum(settings: ChannelSettings): boolean {
  return RECORDED_MAXIMA_CM[settings.channelId] === settings.installationHeight;
}

/** True for those same stations, height measured or not: their radar's model is unknown. */
export function isSensorUnknown(settings: ChannelSettings): boolean {
  return settings.channelId in RECORDED_MAXIMA_CM;
}
