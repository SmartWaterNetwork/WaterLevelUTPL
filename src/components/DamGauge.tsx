import React, { useId } from 'react';
import { StationState } from '../types';
import { LEVEL_THRESHOLDS, status as statusColor } from '../theme';
import { gaugeColor, gaugeFillPct } from '../utils/levelGauge';
import { isFlowing as isStationFlowing, surfacePath } from '../utils/channelWater';
import { ReservoirState } from '../utils/reservoir';

const W = 56;
const H = 38;
const BED = H - 3;
const WAVE = 28;
/** The wall, seen from the side: basin on its left, river on its right. */
const WALL_X = 36;
const WALL_W = 5;
const GATE_H = 8;

/**
 * The gated basin in miniature, the counterpart of ChannelGauge: the basin
 * filled to its level behind a wall whose crest is the spill level. Water runs
 * under the raised gate when the gates are open and over the crest when it is
 * full. A state the level cannot settle draws the gate dashed.
 */
export const DamGauge: React.FC<{
  station: StationState;
  spillCm: number;
  state: ReservoirState | null;
}> = ({ station, spillCm, state }) => {
  const clipId = useId();
  const { latest, status, config } = station;
  const thresholds = config.thresholds ?? LEVEL_THRESHOLDS;
  const yFor = (cm: number) => BED - (gaugeFillPct(cm, thresholds) / 100) * (BED - 2);

  const crestY = yFor(spillCm);
  const surfaceY = latest ? yFor(latest.levelCm) : BED;
  const depth = BED - surfaceY;
  const isMoving = isStationFlowing(station) && depth > 1;
  const color = gaugeColor(status);
  const surface = surfacePath(WALL_X, WAVE, isMoving ? Math.min(1, depth * 0.2) : 0);
  const isOpen = state === 'ABIERTAS';
  const isSpilling = state === 'CERRADAS' || state === 'REBOSANDO';
  const wallRight = WALL_X + WALL_W;
  const tailY = BED - (isOpen ? 5 : 3);

  return (
    <svg
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      className="shrink-0"
      style={{ '--wave-length': `${WAVE}px`, '--streak-run': `${W - WALL_X + 14}px` } as React.CSSProperties}
      role="img"
      aria-label={
        latest
          ? `${station.isStale ? 'Último nivel recibido' : 'Nivel del embalse'} ${latest.levelCm.toFixed(0)} cm; rebosa a ${spillCm} cm`
          : 'Sin lectura de nivel'
      }
    >
      <clipPath id={clipId}>
        <rect width={WALL_X} height={BED} />
      </clipPath>
      <rect width={W} height={BED} rx={2} className="fill-page" />

      <g clipPath={`url(#${clipId})`}>
        {depth > 0 && (
          <g className="channel-level" style={{ transform: `translateY(${surfaceY}px)` }}>
            <g className={isMoving ? 'channel-wave' : undefined}>
              <path d={`${surface} V${H} H${-WAVE} Z`} fill={color} fillOpacity={0.34} />
              <path d={surface} fill="none" stroke={color} strokeWidth={1.5} />
            </g>
          </g>
        )}
        {(
          [
            [thresholds.precaucion, statusColor.PRECAUCION],
            [thresholds.alerta, statusColor.ALERTA],
          ] as const
        ).map(([cm, stroke]) => (
          <line key={stroke} x1={0} x2={WALL_X} y1={yFor(cm)} y2={yFor(cm)} stroke={stroke} strokeDasharray="4 2" />
        ))}
      </g>

      {/* What gets past the wall: over the crest, or under the gate. */}
      {(isSpilling || isOpen) && (
        <rect x={wallRight} y={tailY} width={W - wallRight} height={BED - tailY} fill={color} fillOpacity={0.34} />
      )}
      {isSpilling && (
        <path
          d={`M${WALL_X} ${crestY - 1} H${wallRight} Q${wallRight + 5} ${crestY} ${wallRight + 6} ${tailY}`}
          fill="none"
          stroke={color}
          strokeWidth={2}
        />
      )}

      <rect
        x={WALL_X}
        y={crestY}
        width={WALL_W}
        height={BED - GATE_H - crestY}
        className="fill-ink-2"
      />
      {isOpen ? (
        <>
          <rect x={WALL_X} y={BED - GATE_H} width={WALL_W} height={GATE_H} fill={color} fillOpacity={0.34} />
          <g transform={`translate(${WALL_X - 5} 0)`}>
            <line
              x1={-9}
              x2={0}
              y1={BED - 2.5}
              y2={BED - 2.5}
              stroke={color}
              strokeWidth={1.5}
              strokeLinecap="round"
              className="channel-streak"
              style={{ animationDuration: '2.5s' }}
            />
          </g>
        </>
      ) : (
        <rect
          x={WALL_X + 0.5}
          y={BED - GATE_H + 0.5}
          width={WALL_W - 1}
          height={GATE_H - 0.5}
          className={state === 'CERRADAS' ? 'fill-ink stroke-ink' : 'fill-page stroke-ink-2'}
          strokeDasharray={state === 'CERRADAS' ? undefined : '2 1.5'}
        />
      )}

      <line x1={0} x2={W} y1={BED + 1} y2={BED + 1} className="stroke-ink-2" strokeWidth={2} />
    </svg>
  );
};
