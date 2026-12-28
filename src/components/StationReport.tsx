import React, { Suspense, lazy } from 'react';
import { ArrowLeft, Maximize2, Minimize2 } from 'lucide-react';
import { AlertConfig, StationState } from '../types';
import { LEVEL_THRESHOLDS, statusDotStyle, statusLabel } from '../theme';
import { isScaledToMaximum } from '../data/recordedMaxima';
import { CATCHMENT_AREA_KM2 } from '../data/catchmentAreas';
import { num, readingText, relativeTime } from '../utils/format';
import { spillLevelCm } from '../utils/reservoir';
import { Section } from './Section';
import { SensorSchematic } from './SensorSchematic';

// The charting library is only needed once a station is opened, not by the map.
const Hydrograph = lazy(() => import('./Hydrograph').then((m) => ({ default: m.Hydrograph })));

interface StationReportProps {
  station: StationState;
  alerts: AlertConfig[];
  onRefresh: () => void;
  /** For the station picker, shown while the report hides the map and the list. */
  stations: StationState[];
  onSelect: (id: string) => void;
  /** Back to the map and the station list. */
  onClose: () => void;
  isExpanded: boolean;
  onToggleExpanded: () => void;
}

/**
 * Everything about one station: identity and state, charts, details, sensor.
 * Expanded, the identity folds into the header band to leave the room to the chart.
 */
export const StationReport: React.FC<StationReportProps> = ({
  station,
  alerts,
  onRefresh,
  stations,
  onSelect,
  onClose,
  isExpanded,
  onToggleExpanded,
}) => {
  const { config, latest, status, isStale } = station;
  const thresholds = config.thresholds ?? LEVEL_THRESHOLDS;
  const area = CATCHMENT_AREA_KM2[config.id];
  const reading = readingText(station, 2);
  const spillCm = spillLevelCm(station);
  const details: [string, string][] = [
    ['Código', config.id],
    ['Canal', String(config.settings.channelId)],
    ['Coordenadas UTM 17S', config.locationName],
    ['Latitud, longitud', `${num(config.lat, 5)}, ${num(config.lng, 5)}`],
    ['Área de cuenca', area !== undefined ? `${num(area, 2)} km²` : '—'],
    [
      isScaledToMaximum(config.settings) ? 'Máximo registrado' : 'Altura de instalación',
      `${config.settings.installationHeight} cm`,
    ],
    ['Umbral de precaución', `${thresholds.precaucion} cm`],
    ['Umbral de alerta', `${thresholds.alerta} cm`],
    ...(spillCm === null
      ? []
      : ([
          ['Nivel de rebose (según el historial)', `${spillCm} cm`],
          [
            'Cómo se deducen las compuertas',
            'Lleno y estable: cerradas. Por debajo del rebose y sin subir: abiertas. Si el nivel sube, no se puede saber.',
          ],
        ] as [string, string][])),
  ];

  return (
    <article className="bg-surface border border-hairline rounded-lg overflow-hidden">
      <header>
        <div className="flex items-center gap-3 px-4 min-h-11 py-1.5 bg-brand text-white">
          <button
            type="button"
            onClick={onClose}
            className="shrink-0 flex items-center gap-1.5 -ml-1 px-1 py-1 rounded text-[12px] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            <ArrowLeft className="w-4 h-4" aria-hidden="true" />
            Mapa
          </button>

          {isExpanded && (
            <>
              <select
                value={config.id}
                onChange={(e) => onSelect(e.target.value)}
                aria-label="Estación"
                className="bg-brand text-white text-[14px] font-semibold border border-white/30 rounded px-1.5 py-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
              >
                {stations.map((s) => (
                  <option key={s.config.id} value={s.config.id}>
                    {s.config.riverName}
                  </option>
                ))}
              </select>
              <span className="flex items-center gap-1.5 text-[12px] whitespace-nowrap">
                <span
                  className="w-2.5 h-2.5 rounded-full ring-1 ring-white"
                  style={statusDotStyle(status)}
                  aria-hidden="true"
                />
                {statusLabel[status]}
              </span>
              <span className="text-[12px] tabular-nums truncate">
                {latest ? `${reading} · ${relativeTime(latest.tMs)}` : 'Sin lecturas'}
              </span>
            </>
          )}

          <button
            type="button"
            onClick={onToggleExpanded}
            title={isExpanded ? 'Volver a la ficha junto al mapa (Esc)' : 'Ver la ficha a todo el ancho'}
            className="hidden lg:flex ml-auto shrink-0 items-center gap-1.5 border border-white/40 rounded px-2 py-1 text-[12px] hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/70"
          >
            {isExpanded ? (
              <Minimize2 className="w-3.5 h-3.5" aria-hidden="true" />
            ) : (
              <Maximize2 className="w-3.5 h-3.5" aria-hidden="true" />
            )}
            {isExpanded ? 'Reducir' : 'Ampliar'}
          </button>
        </div>

        {!isExpanded && (
          <div className="flex items-start justify-between gap-3 px-4 py-3 border-b border-hairline">
            <div className="min-w-0">
              <h2 className="text-[16px] font-semibold text-brand">{config.riverName}</h2>
              <p className="text-[11px] text-ink-2 mt-0.5">{config.name}</p>
              <p className={`text-[11px] mt-0.5 ${isStale ? 'text-crit font-medium' : 'text-ink-3'}`}>
                {latest
                  ? `${isStale ? '⚠ Última lectura ' : 'Actualizado '}${relativeTime(latest.tMs)}`
                  : 'Sin lecturas'}
              </p>
            </div>
            <div className="text-right shrink-0">
              <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-ink-2">
                <span className="w-2.5 h-2.5 rounded-full" style={statusDotStyle(status)} aria-hidden="true" />
                {statusLabel[status]}
              </span>
              {latest && <p className="text-[13px] font-semibold text-ink tabular-nums mt-1">{reading}</p>}
            </div>
          </div>
        )}
      </header>

      <Section title="Gráficas de tiempo" defaultOpen>
        <Suspense
          fallback={
            <div className="h-[560px] flex items-center justify-center text-[12px] text-ink-3">
              Cargando gráficas…
            </div>
          }
        >
          <Hydrograph station={station} alerts={alerts} onRefresh={onRefresh} isTall={isExpanded} />
        </Suspense>
      </Section>

      <Section title="Más detalles">
        <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 px-4 pb-4 text-[11px]">
          {details.map(([label, value]) => (
            <div key={label}>
              <dt className="text-ink-3">{label}</dt>
              <dd className="text-ink font-medium mt-0.5">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section title="Sensor y canal">
        <SensorSchematic station={station} />
      </Section>
    </article>
  );
};
