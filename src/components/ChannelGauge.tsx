import React, { useId } from 'react';
import { StationState } from '../types';
import { LEVEL_THRESHOLDS, status as statusColor } from '../theme';
import { gaugeColor, gaugeFillPct } from '../utils/levelGauge';
import { crossingSeconds, isFlowing as isStationFlowing, surfacePath } from '../utils/channelWater';

const W = 56;
const H = 38;
/** The bed takes the bottom of the box; the water stands on it. */
const BED = H - 3;
const WAVE = 28;

/**
 * The station's channel in miniature: how full it is against its own
 * precaución/alerta thresholds, with the water moving at the pace the reading
 * implies. Movement means the station is transmitting — an out-of-date reading
 * is drawn grey and still, and a station without readings has no water. It is
 * kept slow so it never competes with the map, where movement means a warning.
 */
export const ChannelGauge: React.FC<{ station: StationState; className?: string }> = ({
  station,
  className = '',
}) => {
  const clipId = useId();
  const { latest, status, config } = station;
  const thresholds = config.thresholds ?? LEVEL_THRESHOLDS;
  const yFor = (cm: number) => BED - (gaugeFillPct(cm, thresholds) / 100) * (BED - 2);

  const surfaceY = latest ? yFor(latest.levelCm) : BED;
  const depth = BED - surfaceY;
  const isFlowing = isStationFlowing(station) && depth > 1;
  const color = gaugeColor(status);
  const surface = surfacePath(W, WAVE, isFlowing ? Math.min(1.3, depth * 0.2) : 0);
  const seconds = crossingSeconds(station);

  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      className={`shrink-0 ${className}`}
      style={{ '--wave-length': `${WAVE}px`, '--streak-run': `${W + 9}px` } as React.CSSProperties}
      role="img"
      aria-label={
        latest
          ? `${station.isStale ? 'Último nivel recibido' : 'Nivel'} ${latest.levelCm.toFixed(0)} cm; alerta a ${thresholds.alerta} cm`
          : 'Sin lectura de nivel'
      }
    >
      <clipPath id={clipId}>
        <rect width={W} height={BED} rx={2} />
      </clipPath>
      <rect width={W} height={BED} rx={2} className="fill-page" />

      <g clipPath={`url(#${clipId})`}>
        {depth > 0 && (
          <g className="channel-level" style={{ transform: `translateY(${surfaceY}px)` }}>
            <g className={isFlowing ? 'channel-wave' : undefined}>
              <path d={`${surface} V${H} H${-WAVE} Z`} fill={color} fillOpacity={0.34} />
              <path d={surface} fill="none" stroke={color} strokeWidth={1.5} />
            </g>
          </g>
        )}

        {isFlowing &&
          // Fewer streaks in shallow water, where they would pile up.
          [0.35, 0.75, 0.55].slice(0, depth > 14 ? 3 : depth > 7 ? 2 : 0).map((lane, i) => (
            <line
              key={lane}
              x1={-9}
              x2={0}
              y1={surfaceY + depth * lane}
              y2={surfaceY + depth * lane}
              stroke="#ffffff"
              strokeOpacity={0.9}
              strokeWidth={1.3}
              strokeLinecap="round"
              className="channel-streak"
              style={{ animationDuration: `${seconds}s`, animationDelay: `${(-seconds * i) / 3}s` }}
            />
          ))}

        {/* Over the water, so they stay visible once it rises past them. */}
        {(
          [
            [thresholds.precaucion, statusColor.PRECAUCION],
            [thresholds.alerta, statusColor.ALERTA],
          ] as const
        ).map(([cm, stroke]) => (
          <line key={stroke} x1={0} x2={W} y1={yFor(cm)} y2={yFor(cm)} stroke={stroke} strokeDasharray="4 2" />
        ))}
      </g>

      <line x1={0} x2={W} y1={BED + 1} y2={BED + 1} className="stroke-ink-2" strokeWidth={2} />
    </svg>
  );
};
