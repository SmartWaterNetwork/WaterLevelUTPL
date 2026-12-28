import React, { useCallback, useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet.vectorgrid';
import { StationState } from '../types';
import { status as statusColor, statusDotStyle, statusLabel, LEVEL_THRESHOLDS } from '../theme';
import {
  STRUCTURE_COLOR,
  WAVE_PERIOD_S,
  isRaised,
  reachColors,
  reachWeight,
  statusOf,
  velocityOf,
  waveDelaySeconds,
} from '../utils/reachFlow';
import { gaugeFillPct, gaugeColor } from '../utils/levelGauge';
import { UPSTREAM_REACH_FIDS } from '../data/upstreamReaches';
import { DOWNSTREAM_SEGMENTS, DownstreamEntry, ReachSegment } from '../data/downstreamReaches';
import { num, readingText, relativeTime } from '../utils/format';
import { layoutLabels } from '../utils/labelLayout';
import { Layers, X } from 'lucide-react';

export type BasemapStyle =
  | 'light-v11'
  | 'outdoors-v12'
  | 'satellite-streets-v12'
  | 'streets-v12'
  | 'dark-v11';

const BASEMAPS: { id: BasemapStyle; label: string }[] = [
  { id: 'light-v11', label: 'Claro' },
  { id: 'outdoors-v12', label: 'Topográfico' },
  { id: 'satellite-streets-v12', label: 'Satelital' },
  { id: 'streets-v12', label: 'Calles' },
  { id: 'dark-v11', label: 'Oscuro' },
];

/**
 * Recovers the first valid public Mapbox token if an env var is malformed
 * (for example duplicated as "pk...pk...").
 */
function normalizeMapboxToken(raw: string): string {
  const value = raw.trim();
  if (!value) return '';

  const firstPk = value.indexOf('pk.');
  if (firstPk < 0) return '';

  const secondPk = value.indexOf('pk.', firstPk + 3);
  const candidate = (secondPk >= 0 ? value.slice(firstPk, secondPk) : value.slice(firstPk)).trim();

  // Keep the checks intentionally light: we only need to avoid obviously
  // broken values and let the existing OSM fallback handle empty tokens.
  return candidate.startsWith('pk.') && candidate.length > 20 ? candidate : '';
}

const MAPBOX_TOKEN = normalizeMapboxToken(
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_MAPBOX_TOKEN ?? ''
);

const MAPBOX_ATTRIBUTION =
  '© <a href="https://www.mapbox.com/about/maps/" target="_blank" rel="noreferrer">Mapbox</a> © <a href="http://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

const OSM_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a>';

const RIVERS_MVT_URL =
  'https://api.ellipsis-drive.com/v3/ogc/mvt/c001410b-232a-43c7-945a-2989b88f0a6d/{z}/{x}/{y}?timestampId=6890e507-e7e8-45c7-82c8-0c411563fc5d&token=epat_g6H3SbsolcBukmxPlYifqUkp5BdyUYK3e4n09WUeT1GlXP1lUFAwIDfR1JN6fRjh';

/**
 * The finest zoom the river tiles are actually fetched at (verified against
 * the tile source: it 400s past 14) — every further zoom just re-scales this
 * tile with a CSS transform rather than fetching new geometry, which is what
 * inflates every reach's stroke-width past it; see weightCompensation below.
 */
const RIVERS_MAX_NATIVE_ZOOM = 14;

/** Lowercase and strip diacritics so "Río" matches the layer's "Rio". */
function normalize(value: unknown): string {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();
}

/** Stable identity of a reach, so it can be restyled without a refetch. */
function featureId(properties: Record<string, unknown>): string {
  return String(properties?.id ?? properties?.fid ?? properties?.objectid ?? '');
}

interface ReachMeta {
  fid: number;
  /** The source layer's structural classification — "Embalce" for a
   *  desarenador or similar built basin, otherwise a natural watercourse. */
  elemento: string;
}

/**
 * Maps each currently-rendered reach `<path>` to its source attributes, so
 * UPSTREAM_REACH_FIDS (computed once in QGIS against the same source layer)
 * can be looked up directly instead of re-deriving the network live, and so
 * a structure can be told apart from a natural channel regardless of state.
 *
 * leaflet.vectorgrid doesn't expose per-feature properties for a non-
 * interactive layer through any public API — `getFeatureId` only feeds its
 * own internal cache, keyed by whatever that callback returns (a UUID here,
 * not the fid; see the note on featureId above). This reads that cache
 * directly. It's undocumented, but it's the only way to get the properties
 * back without making the layer interactive just to read data off it.
 */
function collectFeatureMeta(layer: L.Layer): Map<SVGPathElement, ReachMeta> {
  const byPath = new Map<SVGPathElement, ReachMeta>();
  const vectorTiles = (
    layer as unknown as {
      _vectorTiles?: Record<
        string,
        { _features?: Record<string, { feature: { properties?: Record<string, unknown>; _path?: unknown } }> }
      >;
    }
  )._vectorTiles;
  if (!vectorTiles) return byPath;

  for (const tileKey in vectorTiles) {
    const features = vectorTiles[tileKey]._features;
    if (!features) continue;
    for (const key in features) {
      const { properties, _path } = features[key].feature;
      const fid = properties?.fid;
      if (_path instanceof SVGPathElement && typeof fid === 'number') {
        byPath.set(_path, { fid, elemento: String(properties?.elemento ?? '') });
      }
    }
  }
  return byPath;
}

/**
 * Where a fragment's own midpoint falls along a segment's reference line:
 * the segment's base distance plus however far it projects onto `coords`,
 * measured in real metres via Leaflet's own geodesic `map.distance` rather
 * than screen pixels — so it stays correct regardless of zoom. Without this,
 * every fragment of a segment got the *same* distance (the one at its
 * start), so a 5 km reach rendered as several tile fragments didn't crest
 * progressively along its length — the whole thing pulsed in lockstep, since
 * every fragment computed an identical animation delay. This is what makes
 * the wave actually travel.
 */
function projectAlongSegment(
  path: SVGPathElement,
  segment: ReachSegment,
  map: L.Map,
  originX: number,
  originY: number
): number {
  const refScreen = segment.coords.map(([lat, lng]) => {
    const p = map.latLngToContainerPoint([lat, lng]);
    return { x: p.x, y: p.y };
  });
  const cumMetres: number[] = [0];
  for (let i = 1; i < segment.coords.length; i++) {
    const d = map.distance(segment.coords[i - 1], segment.coords[i]);
    cumMetres.push(cumMetres[i - 1] + d);
  }

  const length = path.getTotalLength();
  const ctm = path.getScreenCTM();
  if (!length || !ctm || refScreen.length < 2) return segment.baseDistanceM;

  const mid = path.getPointAtLength(length * 0.5).matrixTransform(ctm);
  const x = mid.x - originX;
  const y = mid.y - originY;

  let bestDistSq = Infinity;
  let alongMetres = 0;
  for (let i = 0; i < refScreen.length - 1; i++) {
    const a = refScreen[i];
    const b = refScreen[i + 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lenSq = dx * dx + dy * dy;
    const t = lenSq > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lenSq)) : 0;
    const px = a.x + t * dx;
    const py = a.y + t * dy;
    const distSq = (px - x) ** 2 + (py - y) ** 2;
    if (distSq < bestDistSq) {
      bestDistSq = distSq;
      alongMetres = cumMetres[i] + t * (cumMetres[i + 1] - cumMetres[i]);
    }
  }
  return segment.baseDistanceM + alongMetres;
}

/**
 * Which station a rendered fragment belongs to, and how far downstream of
 * that station it actually sits (see projectAlongSegment).
 *
 * `DOWNSTREAM_SEGMENTS` used to hold an array here, because a single fid in
 * the old `redhidrica2023_loja` source could genuinely span two stations'
 * shares of the same reach, or a station's own short clipped stretch plus a
 * much longer unrelated one — and a `<path>` can't render half one colour
 * and half another, so this function used to have to vote between
 * candidates, and reject a fragment outright if it didn't land convincingly
 * on any of them. The network layer (`redhidrica2023_loja_flujo`) now splits
 * every such reach into its own fid at exactly the station boundary, so a
 * fid here means exactly one station, unambiguously — nothing left to
 * resolve, just a lookup and a projection.
 */
function resolveDownstreamEntry(
  path: SVGPathElement,
  segment: ReachSegment,
  map: L.Map,
  originX: number,
  originY: number
): DownstreamEntry {
  return { stationId: segment.stationId, distanceM: projectAlongSegment(path, segment, map, originX, originY) };
}

type ReachKind = 'PERENNE' | 'INTERMITENTE' | 'EMBAULADO';

/**
 * The layer's `tipo` field: "Permanente", "Intermitente", "Tramo embaulado",
 * plus a handful of long unclassified reaches coded "1", which are treated as
 * perennial because that is what their length and position suggest.
 */
function reachKind(properties: Record<string, unknown>): ReachKind {
  const tipo = normalize(properties?.tipo);
  if (tipo.includes('intermitente')) return 'INTERMITENTE';
  if (tipo.includes('embaulado')) return 'EMBAULADO';
  return 'PERENNE';
}

/** A desarenador or similar built basin, per the source layer's own
 *  classification — not a natural watercourse, so it never takes the plain
 *  river blue. */
function isEmbalce(properties: Record<string, unknown>): boolean {
  return normalize(properties?.elemento).includes('embalce');
}

/**
 * How a reach is drawn from its attributes alone, the way hydrographic maps
 * draw it: solid for a perennial course, dashed when it only runs seasonally,
 * dotted where the channel is culverted. Which gauge governs it, and whether it
 * is under warning, is decided later by `applyReachStates` — that needs the
 * reach's position on the network, which the style callback is never given.
 */
function reachStyleFor(properties: Record<string, unknown>) {
  if (isEmbalce(properties)) {
    return {
      weight: 1.5,
      color: STRUCTURE_COLOR,
      opacity: 0.9,
      fill: false,
      dashArray: undefined,
      className: 'river-reach river-reach--structure',
    };
  }

  const kind = reachKind(properties);

  if (kind === 'INTERMITENTE') {
    return {
      weight: 1.1,
      color: '#a9c4d8',
      opacity: 0.75,
      fill: false,
      dashArray: '3 4',
      className: 'river-reach river-reach--seasonal',
    };
  }
  if (kind === 'EMBAULADO') {
    return {
      weight: 1.1,
      color: '#b3b1a8',
      opacity: 0.8,
      fill: false,
      dashArray: '1 3',
      className: 'river-reach river-reach--culverted',
    };
  }
  return {
    weight: 1.5,
    color: '#9dc0dd',
    opacity: 0.9,
    fill: false,
    dashArray: undefined,
    className: 'river-reach river-reach--perennial',
  };
}

interface MapPanelProps {
  stations: StationState[];
  activeId: string;
  onSelect: (id: string) => void;
  center: [number, number];
  zoom: number;
}

function basemapUrl(style: BasemapStyle): string {
  return `https://api.mapbox.com/styles/v1/mapbox/${style}/tiles/512/{z}/{x}/{y}@2x?access_token=${MAPBOX_TOKEN}`;
}

/** Zoom past which the marker gains the level gauge — closer than the label
 *  threshold below, since reading the tube and its thresholds needs more
 *  room than reading the number next to it. */
const GAUGE_ZOOM = 15;
/** Zoom below which only the dots are drawn. */
const LABEL_ZOOM = 12;
const GAUGE_WIDTH = 11;
const GAUGE_HEIGHT = 34;

/** Same level scale as the station panel (see ChannelGauge.tsx), built as a
 *  plain HTML string since a Leaflet divIcon isn't React. Only called once
 *  zoomed in past GAUGE_ZOOM. */
function gaugeHtml(station: StationState): string {
  const thresholds = station.config.thresholds ?? LEVEL_THRESHOLDS;
  const hasData = station.latest !== null && station.status !== 'OFFLINE';
  const pct = hasData ? gaugeFillPct(station.latest!.levelCm, thresholds) : 0;
  const precaucionPct = gaugeFillPct(thresholds.precaucion, thresholds);
  const alertaPct = gaugeFillPct(thresholds.alerta, thresholds);
  const color = gaugeColor(station.status);

  const fill =
    hasData && pct > 0
      ? `<span class="station-gauge__fill" style="height:${pct}%;background:${color}"></span>`
      : '';

  return `
    <span class="station-gauge" style="width:${GAUGE_WIDTH}px;height:${GAUGE_HEIGHT}px">
      <span class="station-gauge__tick station-gauge__tick--precaucion" style="bottom:${precaucionPct}%"></span>
      <span class="station-gauge__tick station-gauge__tick--alerta" style="bottom:${alertaPct}%"></span>
      ${fill}
    </span>
  `;
}

/**
 * Marker markup, with the label in both lengths: a single line for every station
 * and the whole reading for the selected or hovered one (index.css picks). The
 * level gauge only joins once zoomed in past GAUGE_ZOOM, since it needs room to
 * actually read the thresholds on.
 */
function markerHtml(station: StationState, showGauge: boolean): string {
  const color = statusColor[station.status];
  const pulse = isRaised(statusOf(station)) && station.config.settings.conversionMode === 'WEIR';
  // `color` doubles as the pulse ring's currentColor — see structureAlertPulse.
  const modifier = pulse
    ? ' station-marker__dot--structure-alert'
    : station.status === 'STALE'
    ? ' station-marker__dot--stale'
    : '';
  const { riverName, settings } = station.config;
  const { latest } = station;
  const age = latest && station.status === 'STALE' ? relativeTime(latest.tMs) : null;
  const brief = !latest
    ? `<em>${statusLabel[station.status]}</em>`
    : age
    ? `<em>${age}</em>`
    : `${num(latest.level, 1)} ${settings.levelUnit}`;

  return `
    <div class="station-marker__inner">
      <span class="station-marker__dot${modifier}" style="background:${color};color:${color}"></span>
      <span class="station-marker__label">
        ${showGauge ? gaugeHtml(station) : ''}
        <span class="station-marker__brief">
          <span class="station-marker__name">${placeName(riverName)}</span>
          <span class="station-marker__value">${brief}</span>
        </span>
        <span class="station-marker__full">
          <span class="station-marker__name">${riverName}</span>
          <span class="station-marker__value">${
            latest ? readingText(station) : `<em>${statusLabel[station.status]}</em>`
          }</span>
          ${age ? `<span class="station-marker__value"><em>${statusLabel.STALE} · ${age}</em></span>` : ''}
        </span>
      </span>
    </div>
  `;
}

/** "Río Zamora · Sauces Norte" is on the Zamora, which the map already names. */
function placeName(riverName: string): string {
  return riverName.split(' · ').pop()!;
}

/** Who gets the better spot when labels compete for room. */
const LABEL_RANK: Record<StationState['status'], number> = {
  ALERTA: 1,
  PRECAUCION: 2,
  NORMAL: 3,
  STALE: 4,
  OFFLINE: 5,
};

/**
 * The map is the primary view: a quiet basemap, the river network as vector
 * tiles, and one marker per station. Everything else floats above it.
 */
export const MapPanel: React.FC<MapPanelProps> = ({ stations, activeId, onSelect, center, zoom }) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const baseLayerRef = useRef<L.TileLayer | null>(null);
  const riversLayerRef = useRef<L.Layer | null>(null);
  const markersRef = useRef<Record<string, L.Marker>>({});

  const [basemap, setBasemap] = useState<BasemapStyle>('light-v11');
  const [showRivers, setShowRivers] = useState(true);
  const [showWave, setShowWave] = useState(true);
  const [layersOpen, setLayersOpen] = useState(false);
  const [currentZoom, setCurrentZoom] = useState(zoom);

  // Callbacks registered on Leaflet layers outlive a render, so read live data
  // through refs instead of closing over it.
  const stationsRef = useRef(stations);
  stationsRef.current = stations;
  const onSelectRef = useRef(onSelect);
  onSelectRef.current = onSelect;
  const showWaveRef = useRef(showWave);
  showWaveRef.current = showWave;
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;

  /**
   * Follows each gauge downstream through the network and marks what it covers.
   *
   * Reaches under a gauge reporting Precaución or Alerta take its colour and
   * carry a crest that leaves the gauge and travels down the channel; every
   * other reach keeps the quiet hairline and stays still, so any movement on
   * the map means a warning and points at where the water is heading.
   *
   * The style callback cannot do this: it is handed a reach's attributes but
   * never its position, and position is the only thing that says which gauge
   * is upstream of it.
   *
   * Clicking a station adds a second, independent trace, in the opposite
   * direction: every reach upstream of that point — what the reading actually
   * represents — takes the same blue a calm reach uses at its crest
   * (`river-reach--upstream`, in index.css). It runs regardless of whether the
   * station currently has a reading, since it describes the network's shape,
   * not a live warning, and a real warning elsewhere always overrides it so a
   * click can never paint over a signal that matters.
   *
   * Both directions are precomputed lookups keyed by each reach's source
   * `fid` (src/data/downstreamReaches.ts, upstreamReaches.ts) rather than
   * derived from this on-screen geometry: a live version of the downstream
   * side used to have the same problem the upstream side did before it moved
   * to a lookup — reshuffling, or reaches that simply never joined the graph,
   * depending on which tiles happened to be loaded at the current zoom.
   */
  const applyReachStates = useCallback(() => {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container) return;

    const paths = container.querySelectorAll<SVGPathElement>('path.river-reach');
    if (paths.length === 0) return;

    // Tiles past RIVERS_MAX_NATIVE_ZOOM are the native tile re-scaled with a
    // CSS transform, not new geometry, which inflates every stroke-width
    // right along with it. Shrinking the weight asked for by exactly that
    // factor cancels it out, so a line looks the same width at zoom 20 as it
    // does at zoom 14.
    const zoom = map.getZoom();
    const weightCompensation = Math.pow(2, Math.min(0, RIVERS_MAX_NATIVE_ZOOM - zoom));

    const upstreamFids = new Set(UPSTREAM_REACH_FIDS[activeIdRef.current] ?? []);
    const metaByPath = riversLayerRef.current ? collectFeatureMeta(riversLayerRef.current) : null;
    const bounds = container.getBoundingClientRect();

    paths.forEach((path) => {
      const meta = metaByPath?.get(path);
      const segment = meta ? DOWNSTREAM_SEGMENTS[meta.fid] : undefined;
      const attributed = segment ? resolveDownstreamEntry(path, segment, map, bounds.left, bounds.top) : undefined;
      const station = attributed
        ? stationsRef.current.find((s) => s.config.id === attributed.stationId)
        : undefined;

      const status = statusOf(station);
      const raised = isRaised(status);

      // A real warning always wins: the click-driven upstream trace only gets
      // to recolour a reach that has nothing more important to say.
      const isEmbalceReach = normalize(meta?.elemento).includes('embalce');
      const isUpstream = !raised && meta !== undefined && upstreamFids.has(meta.fid);
      const { rest, crest } = reachColors(status, isEmbalceReach);
      const restColour = isUpstream ? crest : rest;
      const weight = (raised ? reachWeight(status) : isUpstream ? 2 : reachWeight(status)) * weightCompensation;

      path.classList.toggle('river-reach--upstream', isUpstream);
      path.style.setProperty('--reach-rest', restColour);
      path.style.setProperty('--reach-crest', crest);
      path.style.setProperty('--reach-weight', `${weight}px`);

      // A station on a weir or settling structure isn't reporting an open
      // channel: its level reflects the structure's own state (silting up,
      // an outlet choked with debris) rather than a flood wave in transit, so
      // sending a crest travelling downstream from it — through reaches that
      // are open channel, like st-1's fid 13303/134/13501 (2026-08: moved
      // here from st-3 in a station relabeling) — would show movement that
      // isn't happening there. The structure reach itself (fid 51, the
      // desarenador st-1 actually sits on) is the exception: that *is* where
      // the station's own reading lives, so it still animates to show the
      // alert is active, just without implying it's travelling any further
      // than the structure.
      const stationIsStructure = station?.config.settings.conversionMode === 'WEIR';
      const velocity = velocityOf(station);
      const animate =
        showWaveRef.current && isRaised(status) && velocity > 0 && attributed && (!stationIsStructure || isEmbalceReach);

      if (!animate) {
        path.classList.remove('river-reach--wave');
        path.style.removeProperty('animation-delay');
        return;
      }

      path.classList.add('river-reach--wave');
      path.style.animationDelay = `${waveDelaySeconds(attributed.distanceM, velocity).toFixed(2)}s`;
    });
  }, []);

  // --- Map instance -------------------------------------------------------
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center,
      zoom,
      zoomControl: true,
      attributionControl: true,
    });
    map.zoomControl.setPosition('bottomright');
    map.on('zoomend', () => setCurrentZoom(map.getZoom()));

    mapRef.current = map;
    setCurrentZoom(map.getZoom());

    return () => {
      map.remove();
      mapRef.current = null;
      markersRef.current = {};
    };
    // Mounting only; center/zoom are the initial view by design.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- Basemap ------------------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (baseLayerRef.current) map.removeLayer(baseLayerRef.current);

    // Without a Mapbox token the styled tiles 401 and the map renders blank —
    // fall back to plain OSM so the view still works.
    const layer = MAPBOX_TOKEN
      ? L.tileLayer(basemapUrl(basemap), {
          maxZoom: 19,
          tileSize: 512,
          zoomOffset: -1,
          attribution: MAPBOX_ATTRIBUTION,
        })
      : L.tileLayer(OSM_URL, { maxZoom: 19, attribution: OSM_ATTRIBUTION });

    layer.addTo(map);
    layer.bringToBack();
    baseLayerRef.current = layer;
  }, [basemap]);

  // --- River network (vector tiles) ---------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    if (riversLayerRef.current) {
      map.removeLayer(riversLayerRef.current);
      riversLayerRef.current = null;
    }
    if (!showRivers) return;

    const vectorGrid = (
      L as unknown as { vectorGrid?: { protobuf: (url: string, opts: unknown) => L.Layer } }
    ).vectorGrid;
    if (!vectorGrid?.protobuf) return;

    try {
      const layer = vectorGrid.protobuf(RIVERS_MVT_URL, {
        rendererFactory: (L as unknown as { svg: { tile: unknown } }).svg.tile,
        // leaflet.vectorgrid looks the style up by MVT layer name and has no
        // wildcard, so without this proxy every reach silently falls back to
        // Leaflet's default 3px #3388ff path.
        vectorTileLayerStyles: new Proxy({} as Record<string, unknown>, {
          get: () => reachStyleFor,
          has: () => true,
        }),
        getFeatureId: (feature: { properties: Record<string, unknown> }) =>
          featureId(feature.properties),
        maxNativeZoom: RIVERS_MAX_NATIVE_ZOOM,
        maxZoom: 22,
        minZoom: 1,
        interactive: false,
      });

      // Newly rendered tiles arrive unstyled by the pass, so run it as they land.
      layer.on('load', applyReachStates);
      layer.addTo(map);
      riversLayerRef.current = layer;
    } catch (err) {
      console.error('No se pudo cargar la capa de ríos:', err);
    }
  }, [showRivers, applyReachStates]);

  // Re-run the pass on new readings, a new selection, and whenever the view
  // brings in new tiles.
  useEffect(() => {
    applyReachStates();
  }, [stations, activeId, showWave, currentZoom, applyReachStates]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const handler = () => applyReachStates();
    map.on('moveend zoomend', handler);
    return () => {
      map.off('moveend zoomend', handler);
    };
  }, [applyReachStates]);

  /** Gives every label a free side of its dot, or hides it. */
  const placeLabels = useCallback(() => {
    const map = mapRef.current;
    const container = containerRef.current;
    if (!map || !container) return;
    const origin = container.getBoundingClientRect();
    const isFar = map.getZoom() < LABEL_ZOOM;

    const items = stationsRef.current.flatMap((station) => {
      const { id, lat, lng } = station.config;
      const label = markersRef.current[id]
        ?.getElement()
        ?.querySelector<HTMLElement>('.station-marker__label');
      if (!label) return [];
      const { x, y } = map.latLngToContainerPoint([lat, lng]);
      const isActive = id === activeIdRef.current;
      return {
        id,
        x,
        y,
        w: label.offsetWidth,
        h: label.offsetHeight,
        rank: isActive ? 0 : LABEL_RANK[station.status],
        isRequired: isActive || station.status === 'ALERTA',
      };
    });
    const obstacles = [...container.parentElement!.querySelectorAll('[data-map-overlay]')].map((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
    });

    const sides = layoutLabels(items, obstacles, { w: origin.width, h: origin.height });
    sides.forEach((side, id) => {
      markersRef.current[id].getElement()!.dataset.label = isFar ? 'hidden' : side;
    });
  }, []);

  // --- Station markers ----------------------------------------------------
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    const showGauge = currentZoom >= GAUGE_ZOOM;

    stations.forEach((station) => {
      const isActive = station.config.id === activeId;
      const icon = L.divIcon({
        className: `station-marker${isActive ? ' station-marker--active' : ''}`,
        html: markerHtml(station, showGauge),
        iconSize: undefined,
        iconAnchor: [7, 7],
      });

      const existing = markersRef.current[station.config.id];
      if (existing) {
        existing.setIcon(icon);
        existing.setZIndexOffset(isActive ? 1000 : 0);
      } else {
        const marker = L.marker([station.config.lat, station.config.lng], {
          icon,
          title: `${station.config.riverName} — ${station.config.name}`,
          zIndexOffset: isActive ? 1000 : 0,
        }).addTo(map);
        marker.on('click', () => onSelectRef.current(station.config.id));
        markersRef.current[station.config.id] = marker;
      }
    });

    // A station taken out of the catalogue must not leave its marker behind.
    const ids = new Set(stations.map((s) => s.config.id));
    Object.keys(markersRef.current).forEach((id) => {
      if (ids.has(id)) return;
      markersRef.current[id].remove();
      delete markersRef.current[id];
    });

    placeLabels();
  }, [stations, activeId, currentZoom, layersOpen, placeLabels]);

  // Panning and resizing change which labels still fit inside the view.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.on('moveend resize', placeLabels);
    return () => {
      map.off('moveend resize', placeLabels);
    };
  }, [placeLabels]);

  // Open on the whole network, then follow the selection. Flying straight to
  // the default station on load would hide the other three off-screen.
  const hasFramedRef = useRef(false);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || hasFramedRef.current || stations.length === 0) return;
    hasFramedRef.current = true;
    map.fitBounds(
      L.latLngBounds(stations.map((s) => [s.config.lat, s.config.lng] as [number, number])),
      { padding: [72, 72], maxZoom: 14 }
    );
  }, [stations]);

  const previousActiveRef = useRef<string | null>(null);

  useEffect(() => {
    const map = mapRef.current;
    const station = stations.find((s) => s.config.id === activeId);
    if (!map || !station) return;

    // Skip the first run so the initial fitBounds survives.
    if (previousActiveRef.current === null) {
      previousActiveRef.current = activeId;
      return;
    }
    if (previousActiveRef.current === activeId) return;
    previousActiveRef.current = activeId;

    // Pan only when the station is off-screen, and never zoom in: the reaches a
    // station speaks for run for kilometres, and tightening the view would cut
    // the very trace the selection is meant to show.
    const target = L.latLng(station.config.lat, station.config.lng);
    if (!map.getBounds().pad(-0.15).contains(target)) {
      map.panTo(target, { duration: 0.6 });
    }
    // Only react to the selection itself, not to every telemetry refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  // Leaflet needs a nudge whenever its container is resized by the layout.
  useEffect(() => {
    const map = mapRef.current;
    const el = containerRef.current;
    if (!map || !el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => map.invalidateSize());
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const legendStates = ['NORMAL', 'PRECAUCION', 'ALERTA', 'STALE', 'OFFLINE'] as const;

  return (
    <div
      className="relative w-full h-full"
      style={{ '--wave-period': `${WAVE_PERIOD_S}s` } as React.CSSProperties}
    >
      <div ref={containerRef} className="absolute inset-0 z-0" />

      {/* Layer controls */}
      <div data-map-overlay className="absolute top-3 right-3 z-20">
        {layersOpen ? (
          <div className="w-56 bg-surface border border-hairline rounded-lg shadow-sm animate-fadeIn">
            <div className="flex items-center justify-between px-3 py-2 border-b border-hairline">
              <span className="eyebrow">Capas</span>
              <button
                type="button"
                onClick={() => setLayersOpen(false)}
                className="text-ink-3 hover:text-ink"
                aria-label="Cerrar capas"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="p-3 space-y-3">
              <div>
                <label htmlFor="basemap" className="text-[11px] text-ink-2 block mb-1.5">
                  Mapa base
                </label>
                <select
                  id="basemap"
                  value={basemap}
                  onChange={(e) => setBasemap(e.target.value as BasemapStyle)}
                  className="w-full text-[12px] border border-hairline rounded-md px-2 py-1.5 bg-surface text-ink focus:outline-none focus:border-ink-3 focus:ring-2 focus:ring-ink/15"
                >
                  {BASEMAPS.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.label}
                    </option>
                  ))}
                </select>
              </div>

              <label className="flex items-center gap-2 text-[12px] text-ink-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showRivers}
                  onChange={(e) => setShowRivers(e.target.checked)}
                  className="accent-ink w-3.5 h-3.5"
                />
                Red hidrográfica
              </label>

              <label
                className={`flex items-center gap-2 text-[12px] cursor-pointer ${
                  showRivers ? 'text-ink-2' : 'text-ink-3 cursor-not-allowed'
                }`}
              >
                <input
                  type="checkbox"
                  checked={showWave && showRivers}
                  disabled={!showRivers}
                  onChange={(e) => setShowWave(e.target.checked)}
                  className="accent-ink w-3.5 h-3.5"
                />
                Propagación aguas abajo
              </label>

              {showRivers && showWave && (
                <p className="text-[10px] text-ink-3 leading-relaxed border-t border-hairline pt-2">
                  Cuando una estación entra en Precaución o Alerta, su tramo aguas abajo se tiñe y
                  una onda lo recorre en el sentido de la corriente. Sin aviso, la red está quieta.
                </p>
              )}
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setLayersOpen(true)}
            className="flex items-center gap-1.5 bg-surface border border-hairline rounded-lg px-2.5 py-1.5 text-[12px] text-ink-2 hover:text-ink shadow-sm"
          >
            <Layers className="w-3.5 h-3.5" />
            Capas
          </button>
        )}
      </div>

      {/* Legend — colour is always paired with its label. */}
      <div data-map-overlay className="absolute bottom-3 left-3 z-20 bg-surface/95 border border-hairline rounded-lg px-3 py-2 shadow-sm">
        <div className="eyebrow mb-1.5">Estado del nivel</div>
        <div className="flex flex-wrap gap-x-3 gap-y-1">
          {legendStates.map((key) => (
            <span key={key} className="flex items-center gap-1.5 text-[11px] text-ink-2">
              <span
                className="w-2 h-2 rounded-full"
                style={statusDotStyle(key)}
                aria-hidden="true"
              />
              {statusLabel[key]}
            </span>
          ))}
        </div>
        <p className="text-[10px] text-ink-3 mt-1.5 pt-1.5 border-t border-hairline">
          El color cubre el tramo aguas abajo de cada estación · al hacer clic se resalta lo que
          drena aguas arriba
        </p>
      </div>

      {!MAPBOX_TOKEN && (
        <div className="absolute top-3 left-3 z-20 bg-surface border border-hairline rounded-lg px-3 py-2 text-[11px] text-ink-2 shadow-sm max-w-xs">
          Sin <code>VITE_MAPBOX_TOKEN</code>: se está usando OpenStreetMap como mapa base.
        </div>
      )}
    </div>
  );
};
