import React, { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import * as echarts from 'echarts/core';
import { BarChart, LineChart, ScatterChart } from 'echarts/charts';
import {
  AxisPointerComponent,
  DataZoomComponent,
  GridComponent,
  MarkLineComponent,
  MarkPointComponent,
  TitleComponent,
  TooltipComponent,
} from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import { Reading } from '../types';
import { STALE_AFTER_MS, ink, series as seriesColor } from '../theme';
import { verticalScale } from '../utils/chartScale';
import { fullDateTime, num } from '../utils/format';

// Only the pieces this chart uses, so the rest of ECharts stays out of the bundle.
echarts.use([
  LineChart,
  BarChart,
  ScatterChart,
  GridComponent,
  TooltipComponent,
  AxisPointerComponent,
  DataZoomComponent,
  MarkLineComponent,
  MarkPointComponent,
  TitleComponent,
  CanvasRenderer,
]);

export interface ChartThreshold {
  value: number;
  label: string;
  color: string;
}

export interface HydrographChartHandle {
  resetZoom: () => void;
  /** PNG of the chart as currently zoomed, as a data URL. */
  toImage: () => string | null;
}

interface HydrographChartProps {
  /** What the lines draw — smoothed, if the user asked for it. */
  data: Reading[];
  /** Unsmoothed readings: the pins mark the real extremes. */
  raw: Reading[];
  riverName: string;
  levelUnit: string;
  flowUnit: string;
  levelThresholds: ChartThreshold[];
  flowThresholds: ChartThreshold[];
  /** Without any flow, the level takes the whole chart. */
  hasFlow: boolean;
  /** Fit the axes to zero and every threshold rather than to the readings. */
  fullScale: boolean;
  /** Grow with the window instead of keeping the compact height. */
  isTall: boolean;
  /** Changing it means a different series: the zoom starts over. */
  viewKey: string;
  /** Rain as [time, mm]. Drawn hanging from the top; absent until there is a source. */
  rain?: [number, number][];
}

/** Compact height; anything beyond it is shared out between the two plots. */
const MIN_HEIGHT = 460;

type Point = [number, number | null];

/**
 * Plot points with the line broken wherever the station went silent: joining
 * two readings a month apart would draw a river nobody measured. A reading with
 * silence on both sides has no line to belong to, so it is returned apart.
 */
export function toSegments(data: Reading[], key: 'level' | 'flow') {
  const line: Point[] = [];
  const isolated: Point[] = [];
  data.forEach((r, i) => {
    const gapBefore = i === 0 || r.tMs - data[i - 1].tMs > STALE_AFTER_MS;
    const gapAfter = i === data.length - 1 || data[i + 1].tMs - r.tMs > STALE_AFTER_MS;
    if (gapBefore && i > 0) line.push([data[i - 1].tMs + 1, null]);
    line.push([r.tMs, r[key]]);
    if (gapBefore && gapAfter && r[key] !== null) isolated.push([r.tMs, r[key]]);
  });
  return { line, isolated };
}

function extremes(raw: Reading[]) {
  if (raw.length === 0) return null;
  let min = raw[0];
  let max = raw[0];
  for (const r of raw) {
    if (r.level < min.level) min = r;
    if (r.level > max.level) max = r;
  }
  return { min, max };
}

function yAxis(gridIndex: number, readings: (number | null)[], thresholds: ChartThreshold[], fullScale: boolean) {
  const values = readings.filter((v): v is number => v !== null);
  const scale = verticalScale(fullScale ? [...values, 0, ...thresholds.map((t) => t.value)] : values);
  return {
    type: 'value',
    gridIndex,
    scale: true,
    ...(scale && {
      min: scale.domain[0],
      max: scale.domain[1],
      interval: scale.ticks[1] - scale.ticks[0],
    }),
    axisLabel: {
      color: ink.muted,
      fontSize: 10,
      formatter: (v: number) => num(v, scale?.decimals ?? 0),
    },
    splitLine: { lineStyle: { color: ink.grid } },
  };
}

const TIME_LABELS = {
  year: '{b|{dd}/{MM}}',
  month: '{b|{dd}/{MM}}',
  day: '{b|{dd}/{MM}}',
  hour: '{HH}:{mm}',
  minute: '{HH}:{mm}',
  second: '{HH}:{mm}:{ss}',
  none: '{HH}:{mm}',
};

function buildOption(p: HydrographChartProps, height: number): echarts.EChartsCoreOption {
  const level = toSegments(p.data, 'level');
  const flow = toSegments(p.data, 'flow');
  const ends = extremes(p.raw);
  const pinDecimals = p.levelUnit === 'm' ? 2 : 1;
  const pin = (r: Reading, name: string) => ({
    name,
    coord: [r.tMs, r.level],
    value: num(r.level, pinDecimals),
  });

  const line = (name: string, axis: number, color: string, points: Point[], limits: ChartThreshold[]) => ({
    id: name,
    name,
    type: 'line',
    xAxisIndex: axis,
    yAxisIndex: axis,
    data: points,
    showSymbol: false,
    connectNulls: false,
    // Resampled to the visible window, keeping peaks, on every zoom.
    sampling: 'minmax',
    lineStyle: { color, width: 2 },
    itemStyle: { color },
    areaStyle: { color, opacity: 0.08, origin: 'start' },
    markLine: {
      silent: true,
      symbol: 'none',
      animation: false,
      data: limits.map((t) => ({
        yAxis: t.value,
        lineStyle: { color: t.color, type: 'dashed', width: 1.5 },
        label: {
          formatter: t.label,
          position: 'insideStartTop',
          color: ink.secondary,
          fontSize: 10,
          // The curve can run right through the label.
          backgroundColor: 'rgba(255, 255, 255, 0.85)',
          padding: [1, 3],
        },
      })),
    },
  });
  const dots = (name: string, axis: number, color: string, points: Point[]) => ({
    id: `${name}-aislada`,
    name,
    type: 'scatter',
    xAxisIndex: axis,
    yAxisIndex: axis,
    data: points,
    symbolSize: 6,
    itemStyle: { color },
  });
  const xAxis = (gridIndex: number, showLabels: boolean) => ({
    type: 'time',
    gridIndex,
    axisLine: { lineStyle: { color: ink.axis } },
    axisTick: { show: showLabels, lineStyle: { color: ink.axis } },
    axisLabel: {
      show: showLabels,
      hideOverlap: true,
      color: ink.muted,
      fontSize: 10,
      formatter: TIME_LABELS,
      rich: { b: { fontWeight: 'bold', fontSize: 10, color: ink.secondary } },
    },
    axisPointer: { label: { show: false } },
  });
  const title = (text: string, top: number) => ({
    text,
    top,
    left: 8,
    textStyle: { fontSize: 12, fontWeight: 600, color: ink.primary },
  });
  const units: Record<string, string> = { Nivel: p.levelUnit, Caudal: p.flowUnit, Lluvia: 'mm' };
  const rain = p.rain ?? [];
  const spare = Math.max(0, height - MIN_HEIGHT);
  const levelHeight = p.hasFlow ? 165 + spare * 0.6 : 332 + spare;
  const flowTop = 56 + levelHeight + 47;

  return {
    animation: false,
    textStyle: { fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif' },
    title: [
      title(`Nivel del agua (${p.levelUnit}) · ${p.riverName}`, 0),
      ...(p.hasFlow ? [title(`Caudal (${p.flowUnit})`, flowTop - 28)] : []),
    ],
    grid: [
      { left: 52, right: rain.length ? 48 : 16, top: 56, height: levelHeight },
      ...(p.hasFlow
        ? [{ left: 52, right: rain.length ? 48 : 16, top: flowTop, height: 120 + spare * 0.4 }]
        : []),
    ],
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    tooltip: {
      trigger: 'axis',
      confine: true,
      padding: [8, 12],
      textStyle: { fontSize: 11, color: ink.primary },
      formatter: (params: { seriesName: string; marker: string; value: Point }[]) => {
        const seen = new Map(params.filter((x) => x.value?.[1] != null).map((x) => [x.seriesName, x]));
        if (seen.size === 0) return '';
        const rows = [...seen.values()].map(
          (x) => `${x.marker}${x.seriesName} <b>${num(x.value[1], 2)}</b> ${units[x.seriesName] ?? ''}`
        );
        return [fullDateTime([...seen.values()][0].value[0]), ...rows].join('<br/>');
      },
    },
    xAxis: p.hasFlow ? [xAxis(0, false), xAxis(1, true)] : [xAxis(0, true)],
    yAxis: [
      yAxis(0, p.data.map((d) => d.level), p.levelThresholds, p.fullScale),
      ...(p.hasFlow ? [yAxis(1, p.data.map((d) => d.flow), p.flowThresholds, p.fullScale)] : []),
      ...(rain.length
        ? [
            {
              type: 'value',
              gridIndex: 0,
              position: 'right',
              inverse: true,
              min: 0,
              // Twice the peak: the rain keeps to the top half, off the level line.
              max: Math.max(10, ...rain.map((r) => r[1])) * 2,
              name: 'Lluvia (mm)',
              nameLocation: 'middle',
              nameGap: 32,
              nameTextStyle: { fontSize: 10, color: ink.muted },
              axisLabel: { color: ink.muted, fontSize: 10 },
              splitLine: { show: false },
            },
          ]
        : []),
    ],
    series: [
      {
        ...line('Nivel', 0, seriesColor.level, level.line, p.levelThresholds),
        markPoint: {
          symbol: 'pin',
          symbolSize: 42,
          silent: true,
          itemStyle: { color: seriesColor.level },
          label: { color: '#ffffff', fontSize: 9, fontWeight: 'bold', formatter: '{c}' },
          data: ends
            ? [
                pin(ends.max, 'Máximo'),
                ...(ends.min.level < ends.max.level ? [pin(ends.min, 'Mínimo')] : []),
              ]
            : [],
        },
      },
      dots('Nivel', 0, seriesColor.level, level.isolated),
      ...(p.hasFlow
        ? [
            line('Caudal', 1, seriesColor.flow, flow.line, p.flowThresholds),
            dots('Caudal', 1, seriesColor.flow, flow.isolated),
          ]
        : []),
      ...(rain.length
        ? [
            {
              id: 'Lluvia',
              name: 'Lluvia',
              type: 'bar',
              xAxisIndex: 0,
              yAxisIndex: p.hasFlow ? 2 : 1,
              data: rain,
              itemStyle: { color: '#9cc3ee' },
            },
          ]
        : []),
    ],
  };
}

function zoomOption(hasFlow: boolean): echarts.EChartsCoreOption {
  const xAxisIndex = hasFlow ? [0, 1] : [0];
  // On a touch screen, dragging over the chart has to keep scrolling the page;
  // the slider below is enough there.
  const canHover = window.matchMedia('(hover: hover)').matches;
  return {
    dataZoom: [
      { type: 'inside', xAxisIndex, start: 0, end: 100, disabled: !canHover },
      {
        type: 'slider',
        xAxisIndex,
        start: 0,
        end: 100,
        bottom: 8,
        height: 26,
        showDetail: false,
        borderColor: ink.hairline,
        fillerColor: 'rgba(11, 122, 117, 0.12)',
        handleStyle: { color: '#ffffff', borderColor: '#0b7a75' },
        moveHandleStyle: { color: '#0b7a75', opacity: 0.5 },
        dataBackground: {
          lineStyle: { color: ink.axis },
          areaStyle: { color: ink.grid },
        },
        selectedDataBackground: {
          lineStyle: { color: seriesColor.level },
          areaStyle: { color: seriesColor.level, opacity: 0.15 },
        },
      },
    ],
  };
}

/** Level over flow, sharing one time axis, one pointer and one zoom. */
export const HydrographChart = forwardRef<HydrographChartHandle, HydrographChartProps>((props, ref) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<echarts.ECharts | null>(null);
  const viewKeyRef = useRef<string | null>(null);
  const [height, setHeight] = useState(MIN_HEIGHT);
  const { data, raw, riverName, levelUnit, flowUnit, levelThresholds, flowThresholds, fullScale, isTall, viewKey, rain, hasFlow } =
    props;

  useEffect(() => {
    const chart = echarts.init(containerRef.current!);
    chartRef.current = chart;
    const observer = new ResizeObserver(() => {
      chart.resize();
      setHeight(chart.getHeight());
    });
    observer.observe(containerRef.current!);
    return () => {
      observer.disconnect();
      chart.dispose();
      chartRef.current = null;
      viewKeyRef.current = null;
    };
  }, []);

  const option = useMemo(
    () => buildOption(props, height),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, raw, riverName, levelUnit, flowUnit, levelThresholds, flowThresholds, fullScale, rain, hasFlow, height]
  );

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart) return;
    if (viewKeyRef.current === viewKey) {
      // A new live reading must not throw away the zoom, so it is left out.
      chart.setOption(option, { replaceMerge: ['series', 'yAxis'] });
    } else {
      viewKeyRef.current = viewKey;
      chart.setOption({ ...option, ...zoomOption(hasFlow) }, { notMerge: true });
    }
  }, [option, viewKey]);

  useImperativeHandle(ref, () => ({
    resetZoom: () => chartRef.current?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 }),
    toImage: () =>
      chartRef.current?.getDataURL({ type: 'png', pixelRatio: 2, backgroundColor: '#ffffff' }) ?? null,
  }));

  return (
    <div
      ref={containerRef}
      role="img"
      aria-label={`Hidrograma de ${riverName}: nivel en ${levelUnit}${hasFlow ? ` y caudal en ${flowUnit}` : ''}. Los valores están en la tabla de lecturas.`}
      className={`w-full ${isTall ? 'h-[max(460px,calc(100vh-350px))]' : 'h-[460px]'}`}
    />
  );
});
HydrographChart.displayName = 'HydrographChart';
