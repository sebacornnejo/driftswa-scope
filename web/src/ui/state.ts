import type { Lang, LngLat, TrackHit, VesselFix } from '../contract';
import { palettes, type PaletteId } from '../config/palettes';
import { browserLang } from '../i18n';
import { defaultUnits, type Units } from '../nav/units';

export type PanelId = 'sim' | 'jobs' | 'result' | 'boat' | 'notices' | 'units' | 'about';
export type Overlay = 'particles' | 'isobaths' | 'places' | 'graticule';
export type ParseError = 'empty' | 'format' | 'range' | 'hemisphere';
export type GpsError = 'denied' | 'timeout' | 'unavailable' | 'unsupported';

const PREFS = 'driftswa-prefs';

interface Prefs {
  lang?: Lang;
  units?: Partial<Units>;
  overlays?: Partial<Record<Overlay, boolean>>;
  palette?: string;
  welcomed?: boolean;
}

function readPrefs(): Prefs {
  try {
    return (JSON.parse(localStorage.getItem(PREFS) ?? '{}') as Prefs) ?? {};
  } catch {
    return {};
  }
}

const prefs = readPrefs();
export const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

function units(): Units {
  const u = { ...defaultUnits };
  const allowed: Partial<Record<keyof Units, string[]>> = {
    dist: ['nm', 'km', 'mi'],
    speed: ['kn', 'kmh', 'ms'],
    coord: ['dmm', 'dms', 'dd'],
  };
  for (const [k, list] of Object.entries(allowed) as [keyof Units, string[]][]) {
    const v = prefs.units?.[k];
    if (v && list.includes(v)) Object.assign(u, { [k]: v });
  }
  return u;
}

export const state = {
  lang: (prefs.lang === 'es' || prefs.lang === 'en' ? prefs.lang : browserLang()) as Lang,
  units: units(),
  overlays: { particles: !calm, isobaths: true, places: true, graticule: true, ...prefs.overlays } as Record<Overlay, boolean>,
  palette: (prefs.palette && prefs.palette in palettes ? prefs.palette : 'scope') as PaletteId,
  welcomed: prefs.welcomed === true,

  geoFailed: false,
  mapError: null as null | 'webgl' | 'mapfail',

  panel: null as PanelId | null,
  /** punto tocado en el mapa, con su menú */
  held: null as LngLat | null,
  /** derivador elegido: abre su ficha */
  hit: null as TrackHit | null,

  fix: null as VesselFix | null,
  follow: false,
  /** el mapa se movió con la mano: el GPS sigue, el recentrado espera */
  followPaused: false,
  locating: false,
  gpsError: null as GpsError | null,
  manualText: '',
  manualError: null as ParseError | null,
  /** las coordenadas venían sin hemisferio y se tomaron como sur y oeste */
  manualAssumed: null as LngLat | null,
};

export function save(): void {
  const data: Prefs = { lang: state.lang, units: state.units, overlays: state.overlays, palette: state.palette, welcomed: state.welcomed };
  try {
    localStorage.setItem(PREFS, JSON.stringify(data));
  } catch {
    /* modo privado: las preferencias duran lo que dure la pestaña */
  }
}

let renderer: () => void = () => undefined;
let queued = false;

export const onRender = (fn: () => void): void => void (renderer = fn);

export function invalidate(): void {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    renderer();
  });
}
