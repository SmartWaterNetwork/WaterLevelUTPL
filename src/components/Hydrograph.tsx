import React, { useMemo, useRef, useState } from 'react';
import { Download, ImageDown, Maximize2, RefreshCw, RotateCcw, X } from 'lucide-react';
import { AlertConfig, Reading, StationState } from '../types';
import { LEVEL_THRESHOLDS, status as statusColor } from '../theme';
import { axisDateTime, fullDateTime, num } from '../utils/format';
import { ruleCovers } from '../utils/alerts';
import { convertFlowUnit, convertLevelValue } from '../utils/flowCalculator';
import { useHydrographHistory } from '../hooks/useHydrographHistory';
import { ChartThreshold, HydrographChart, HydrographChartHandle } from './HydrographChart';
import { Section } from './Section';

interface HydrographProps {
  station: StationState;
  alerts: AlertConfig[];
  onRefresh: () => void;
  /** Let the chart use the height of the window. */
  isTall?: boolean;
}

type PeriodId = '24H' | '3D' | '7D' | '1M';

const PERIODS: { id: PeriodId; label: string; ms: number }[] = [
  { id: '24H', label: '24h', ms: 24 * 3_600_000 },
  { id: '3D', label: '3D', ms: 3 * 24 * 3_600_000 },
  { id: '7D', label: '7D', ms: 7 * 24 * 3_600_000 },
  { id: '1M', label: '1M', ms: 30 * 24 * 3_600_000 },
];

/** Rows the table draws; the CSV always carries every reading. */
const TABLE_MAX_ROWS = 1000;

type SmoothingId = 'NONE' | '5MIN' | '15MIN' | '30MIN';

const SMOOTHING_OPTIONS: { id: SmoothingId; label: string; ms: number }[] = [
  { id: 'NONE', label: 'Crudo', ms: 0 },
  { id: '5MIN', label: '5 min', ms: 5 * 60_000 },
  { id: '15MIN', label: '15 min', ms: 15 * 60_000 },
  { id: '30MIN', label: '30 min', ms: 30 * 60_000 },
];

/** yyyy-mm-dd for a Date, in local time — what the date <input> needs. */
function toDateInputValue(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * Centred moving average over `windowMs`, for the chart line only — stats,
 * the table, the CSV export and alerts all keep reading the raw values.
 * Both window edges move only forward as `i` advances (data is tMs-sorted),
 * so this is a single O(n) sweep rather than an average recomputed per point.
 */
function smoothReadings(data: Reading[], windowMs: number): Reading[] {
  if (data.length === 0) return data;
  const half = windowMs / 2;
  let lo = 0;
  let hi = 0;
  let levelSum = 0;
  let flowSum = 0;
  let flowCount = 0;
  const result: Reading[] = new Array(data.length);

  for (let i = 0; i < data.length; i++) {
    const t = data[i].tMs;
    while (hi < data.length && data[hi].tMs <= t + half) {
      levelSum += data[hi].level;
      if (data[hi].flow !== null) {
        flowSum += data[hi].flow!;
        flowCount++;
      }
      hi++;
    }
    while (data[lo].tMs < t - half) {
      levelSum -= data[lo].level;
      if (data[lo].flow !== null) {
        flowSum -= data[lo].flow!;
        flowCount--;
      }
      lo++;
    }
    const count = hi - lo;
    result[i] = {
      ...data[i],
      level: levelSum / count,
      // Smoothing must not fill in a flow that is missing.
      flow: data[i].flow === null ? null : flowSum / flowCount,
    };
  }
  return result;
}

export const Hydrograph: React.FC<HydrographProps> = ({ station, alerts, onRefresh, isTall = false }) => {
  const [period, setPeriod] = useState<PeriodId>('24H');
  const [pickedDate, setPickedDate] = useState('');
  const [fullScale, setFullScale] = useState(false);
  const chartRef = useRef<HydrographChartHandle>(null);
  const [smoothing, setSmoothing] = useState<SmoothingId>('5MIN');

  const { config } = station;
  const { levelUnit, flowUnit } = config.settings;

  // Relative periods anchor on the latest known reading rather than "now": a
  // channel that stopped reporting two days ago should still show its last
  // 24 h of real data, not an empty window measured from the present.
  const { start, end } = useMemo(() => {
    if (pickedDate) {
      return {
        start: new Date(`${pickedDate}T00:00:00`),
        end: new Date(`${pickedDate}T23:59:59`),
      };
    }
    const anchor = station.latest?.tMs ?? Date.now();
    const ms = PERIODS.find((p) => p.id === period)?.ms ?? PERIODS[0].ms;
    return { start: new Date(anchor - ms), end: new Date(anchor) };
  }, [pickedDate, period, station.latest?.tMs]);

  const history = useHydrographHistory(config, station.flowEstimate, start, end);
  const data = history.readings;
  const isLoading = history.isLoading;

  // Chart-only transform: stats, the table, the CSV and alerts all read `data`.
  const chartData = useMemo(() => {
    const windowMs = SMOOTHING_OPTIONS.find((s) => s.id === smoothing)?.ms ?? 0;
    return windowMs > 0 ? smoothReadings(data, windowMs) : data;
  }, [data, smoothing]);

  const hasFlow = useMemo(() => data.some((d) => d.flow !== null), [data]);

  const stats = useMemo(() => {
    if (data.length === 0) return null;
    const levels = data.map((d) => d.level);
    const flows = data.flatMap((d) => (d.flow === null ? [] : [d.flow]));
    // Not Math.min(...arr): a month of readings overflows the argument list.
    const min = (arr: number[]) => arr.reduce((a, b) => (b < a ? b : a));
    const max = (arr: number[]) => arr.reduce((a, b) => (b > a ? b : a));
    const mean = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
    return {
      minLevel: min(levels),
      maxLevel: max(levels),
      avgLevel: mean(levels),
      avgFlow: flows.length ? mean(flows) : null,
      maxFlow: flows.length ? max(flows) : null,
    };
  }, [data]);

  // The station's own pair, plus the low-level rule while it is switched on.
  const { precaucion, alerta } = config.thresholds ?? LEVEL_THRESHOLDS;
  const levelThresholds = useMemo<ChartThreshold[]>(() => {
    const at = (cm: number, name: string, color: string) => {
      const value = convertLevelValue(cm, levelUnit);
      return { value, label: `${name} ${Number(value.toFixed(2))}`, color };
    };
    return [
      at(alerta, 'Alerta', statusColor.ALERTA),
      at(precaucion, 'Precaución', statusColor.PRECAUCION),
      ...alerts
        .filter((a) => a.enabled && a.type === 'MIN_LEVEL')
        .map((a) => at(a.threshold, 'Nivel bajo', '#8b3fd1')),
    ];
  }, [alerts, precaucion, alerta, levelUnit]);

  const flowThresholds = useMemo<ChartThreshold[]>(
    () =>
      alerts
        .filter((a) => a.enabled && a.type === 'MAX_FLOW' && ruleCovers(a, station))
        .map((a) => {
          const value = convertFlowUnit(a.threshold, flowUnit);
          return { value, label: `Máx ${Number(value.toFixed(2))}`, color: statusColor.ALERTA };
        }),
    [alerts, flowUnit, station]
  );

  const fileName = (extension: string) =>
    `${config.riverName.replace(/\s+/g, '_').toLowerCase()}_${new Date().toISOString().slice(0, 10)}.${extension}`;

  const handleExportImage = () => {
    const url = chartRef.current?.toImage();
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName('png');
    link.click();
  };

  const handleExportCsv = () => {
    if (data.length === 0) return;
    const header = ['entry_id', 'fecha_iso', `nivel_${levelUnit}`, `caudal_${station.flowEstimate ? 'estimado_' : ''}${flowUnit}`].join(',');
    const rows = data.map((d) => [d.entryId, d.iso, d.level, d.flow].join(','));
    const blob = new Blob([[header, ...rows].join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName('csv');
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="@container">
      {/* Controls: one row above the plots, scoping both of them. */}
      <div className="flex flex-wrap items-end justify-between gap-3 px-4 pb-3 border-b border-hairline">
        <div>
          <p className="text-[11px] text-ink-3 mt-0.5">
            {data.length} lectura{data.length === 1 ? '' : 's'} · nivel medido,{' '}
            {data.length > 0 && !hasFlow
              ? 'sin caudal'
              : station.flowEstimate
              ? 'caudal estimado con las estaciones de aguas arriba'
              : config.settings.conversionMode === 'DIRECT'
              ? 'caudal publicado por la estación'
              : `caudal estimado con ${config.settings.conversionMode}`}
          </p>
          {data.length > 0 && (
            <p className="text-[11px] text-ink-3 mt-0.5 tabular-nums">
              {axisDateTime(data[0].tMs)} – {axisDateTime(data[data.length - 1].tMs)}
              {isLoading && ' · cargando el periodo completo…'}
            </p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div
            className={`flex items-center border rounded-md pl-2 transition-colors ${
              pickedDate ? 'border-ink/40 bg-tint' : 'border-hairline'
            }`}
          >
            <input
              type="date"
              value={pickedDate}
              max={toDateInputValue(new Date())}
              onChange={(e) => setPickedDate(e.target.value)}
              aria-label="Ver un día específico"
              className="bg-transparent text-[11px] text-ink cursor-pointer tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-ink/30 rounded-sm py-1"
            />
            {pickedDate && (
              <button
                type="button"
                onClick={() => setPickedDate('')}
                aria-label="Quitar fecha y volver a los periodos"
                className="p-1 mr-0.5 text-ink-3 hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/30 rounded"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </div>

          <div className="flex items-center border border-hairline rounded-md overflow-hidden">
            {PERIODS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setPickedDate('');
                  setPeriod(p.id);
                }}
                aria-pressed={!pickedDate && period === p.id}
                className={`px-2.5 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/30 ${
                  !pickedDate && period === p.id ? 'bg-ink text-white' : 'text-ink-2 hover:bg-hover'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div
            className="flex items-center border border-hairline rounded-md overflow-hidden"
            role="group"
            aria-label="Suavizado de la curva"
          >
            {SMOOTHING_OPTIONS.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setSmoothing(s.id)}
                title={s.id === 'NONE' ? 'Sin suavizar' : `Promedio móvil de ${s.label}`}
                aria-pressed={smoothing === s.id}
                className={`px-2.5 py-1 text-[11px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink/30 ${
                  smoothing === s.id ? 'bg-ink text-white' : 'text-ink-2 hover:bg-hover'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setFullScale((v) => !v)}
            aria-pressed={fullScale}
            title="Escala completa: desde cero y con todos los umbrales"
            className={`flex items-center gap-1.5 border rounded-md px-2.5 py-1.5 text-[11px] ${
              fullScale ? 'bg-ink text-white border-ink' : 'border-hairline text-ink-2 hover:text-ink'
            }`}
          >
            <Maximize2 className="w-3.5 h-3.5" />
            Escala completa
          </button>

          <button
            type="button"
            onClick={() => chartRef.current?.resetZoom()}
            disabled={data.length === 0}
            aria-label="Restablecer zoom"
            title="Restablecer zoom"
            className="p-1.5 border border-hairline rounded-md text-ink-2 hover:text-ink disabled:opacity-40"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={handleExportImage}
            disabled={data.length === 0}
            aria-label="Descargar gráfica como imagen"
            title="Descargar gráfica como imagen"
            className="p-1.5 border border-hairline rounded-md text-ink-2 hover:text-ink disabled:opacity-40"
          >
            <ImageDown className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => {
              onRefresh();
              history.reload();
            }}
            disabled={isLoading}
            className="p-1.5 border border-hairline rounded-md text-ink-2 hover:text-ink disabled:opacity-40"
            title="Actualizar"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={data.length === 0}
            className="flex items-center gap-1.5 border border-hairline rounded-md px-2.5 py-1.5 text-[11px] text-ink-2 hover:text-ink disabled:opacity-40"
          >
            <Download className="w-3.5 h-3.5" />
            CSV
          </button>
        </div>
      </div>

      {history.error ? (
        <div className="px-4 py-16 text-center">
          <p className="text-[13px] text-crit font-medium">No se pudo cargar el histórico.</p>
          <p className="text-[11px] text-ink-3 mt-1.5">{history.error}</p>
        </div>
      ) : data.length === 0 ? (
        <div className="px-4 py-16 text-center">
          <p className="text-[13px] text-ink-2">
            {isLoading ? 'Consultando el canal…' : 'No hay lecturas para el periodo seleccionado.'}
          </p>
          {!isLoading && (
            <p className="text-[11px] text-ink-3 mt-1.5">
              El canal {config.settings.channelId} no registró datos{' '}
              {pickedDate ? `el ${pickedDate.split('-').reverse().join('/')}` : 'en este periodo'}.
            </p>
          )}
        </div>
      ) : (
        <div className={`px-2 pt-3 ${isLoading ? 'opacity-60 transition-opacity' : 'transition-opacity'}`}>
          <HydrographChart
            ref={chartRef}
            data={chartData}
            raw={data}
            riverName={config.riverName}
            levelUnit={levelUnit}
            flowUnit={flowUnit}
            levelThresholds={levelThresholds}
            flowThresholds={flowThresholds}
            fullScale={fullScale}
            isTall={isTall}
            hasFlow={hasFlow}
            viewKey={`${config.id}|${pickedDate || period}|${hasFlow}`}
          />
        </div>
      )}

      {/* Summary of the visible window. */}
      {stats && (
        <dl className="grid grid-cols-2 @xl:grid-cols-5 border-t border-hairline divide-x divide-hairline">
          {[
            { label: 'Nivel mín', value: num(stats.minLevel, 1), unit: levelUnit },
            { label: 'Nivel máx', value: num(stats.maxLevel, 1), unit: levelUnit },
            { label: 'Nivel medio', value: num(stats.avgLevel, 1), unit: levelUnit },
            ...(hasFlow
              ? [
                  { label: 'Caudal medio', value: num(stats.avgFlow, 1), unit: flowUnit },
                  { label: 'Caudal máx', value: num(stats.maxFlow, 1), unit: flowUnit },
                ]
              : []),
          ].map((s) => (
            <div key={s.label} className="px-4 py-2.5">
              <dt className="eyebrow">{s.label}</dt>
              <dd className="text-[15px] font-semibold text-ink mt-0.5">
                {s.value}
                <span className="text-[11px] font-normal text-ink-3 ml-1">{s.unit}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}

      {data.length > 0 && (
        <div className="border-t border-hairline">
          <Section title="Tabla de lecturas">
            <div className="max-h-[520px] overflow-auto thin-scroll">
              <table className="w-full text-[11px] tabular-nums">
                <thead className="sticky top-0 bg-surface border-b border-hairline">
                  <tr className="text-left text-ink-3">
                    <th className="px-4 py-2 font-medium">Fecha y hora</th>
                    <th className="px-4 py-2 font-medium text-right">Nivel ({levelUnit})</th>
                    {hasFlow && (
                      <th className="px-4 py-2 font-medium text-right">Caudal ({flowUnit})</th>
                    )}
                  </tr>
                </thead>
                <tbody className="divide-y divide-hairline">
                  {data.slice(-TABLE_MAX_ROWS).reverse().map((d) => (
                    <tr key={d.entryId} className="hover:bg-hover-soft">
                      <td className="px-4 py-1.5 text-ink-2">{fullDateTime(d.tMs)}</td>
                      <td className="px-4 py-1.5 text-right text-ink font-medium">{num(d.level, 2)}</td>
                      {hasFlow && (
                        <td className="px-4 py-1.5 text-right text-ink">{num(d.flow, 2)}</td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
              {data.length > TABLE_MAX_ROWS && (
                <p className="px-4 py-2.5 text-[11px] text-ink-3 border-t border-hairline">
                  Se muestran las {TABLE_MAX_ROWS} lecturas más recientes de {data.length}. El CSV las incluye todas.
                </p>
              )}
            </div>
          </Section>
        </div>
      )}
    </div>
  );
};
