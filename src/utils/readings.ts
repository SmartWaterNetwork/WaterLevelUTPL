import { ChannelSettings, Reading, ThingSpeakFeed } from '../types';
import { calculateFlowRate, convertFlowUnit, convertLevelValue, isCrestMissing, isManningUnmeasured, toCentimeters } from './flowCalculator';
import { STATION_CROSS_SECTIONS } from '../data/stationCrossSections';

/**
 * Flow in L/s for one entry; null when it has none to give.
 *
 * In DIRECT mode the logger already applied the station's own rating curve and
 * publishes the result in field3, in m³/s, so it is read, never recomputed.
 */
function flowLpsOf(feed: ThingSpeakFeed, fromLevel: () => number, settings: ChannelSettings): number | null {
  if (isCrestMissing(settings) || isManningUnmeasured(settings)) return null;
  if (settings.conversionMode !== 'DIRECT') return fromLevel();
  const published = parseFloat(feed.field3 ?? '');
  return Number.isFinite(published) && published >= 0 ? published * 1000 : null;
}

/** Raw ThingSpeak feed entries -> the derived, time-sorted samples the charts plot. */
export function feedsToReadings(
  feeds: ThingSpeakFeed[],
  settings: ChannelSettings,
  stationId: string
): Reading[] {
  const crossSection = STATION_CROSS_SECTIONS[stationId];
  return feeds
    .map((feed) => {
      const rawValue = Number(feed.field1);
      if (feed.field1 === null || feed.field1 === '' || Number.isNaN(rawValue)) return null;
      const levelCm = toCentimeters(rawValue, settings.sourceUnit);
      const tMs = new Date(feed.created_at).getTime();
      if (Number.isNaN(tMs)) return null;
      // Some loggers send -1 m when the sensor fails: an error code, not a level.
      if (levelCm <= -100) return null;

      const flowLps = flowLpsOf(
        feed,
        () => calculateFlowRate(levelCm, { ...settings, flowUnit: 'L/s' }, crossSection),
        settings
      );

      return {
        entryId: feed.entry_id,
        iso: feed.created_at,
        tMs,
        levelCm,
        level: Number(convertLevelValue(levelCm, settings.levelUnit).toFixed(2)),
        flow: flowLps === null ? null : Number(convertFlowUnit(flowLps, settings.flowUnit).toFixed(2)),
        flowLps: flowLps === null ? null : Number(flowLps.toFixed(2)),
      } satisfies Reading;
    })
    .filter((r): r is Reading => r !== null)
    .sort((a, b) => a.tMs - b.tMs);
}
