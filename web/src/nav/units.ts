import type { Lang } from '../contract';

export type DistUnit = 'nm' | 'km' | 'mi';
export type SpeedUnit = 'kn' | 'kmh' | 'ms';
export type TempUnit = 'c' | 'f';
export type DepthUnit = 'm' | 'ft' | 'fm';
export type CoordFormat = 'dmm' | 'dms' | 'dd';

export interface Units {
  dist: DistUnit;
  speed: SpeedUnit;
  temp: TempUnit;
  depth: DepthUnit;
  coord: CoordFormat;
}

export const defaultUnits: Units = { dist: 'nm', speed: 'kn', temp: 'c', depth: 'm', coord: 'dmm' };

const NM = 1852;
const MI = 1609.344;
const KN = NM / 3600;
const FATHOM = 1.8288;
const FT = 0.3048;

const locale = (lang: Lang) => (lang === 'es' ? 'es-AR' : 'en-US');

function fixed(x: number, digits: number, lang: Lang): string {
  // sin "-0" cuando el redondeo deja cero
  const v = Math.abs(x) < 0.5 * 10 ** -digits ? 0 : x;
  return new Intl.NumberFormat(locale(lang), { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(v);
}

/** Una cifra decimal para valores chicos, enteros para los grandes. */
const autoDigits = (x: number) => (Math.abs(x) < 10 ? 1 : 0);

export function distance(m: number, u: DistUnit, lang: Lang): { value: string; unit: string } {
  const v = u === 'nm' ? m / NM : u === 'mi' ? m / MI : m / 1000;
  const unit = u === 'nm' ? (lang === 'es' ? 'mn' : 'nm') : u === 'mi' ? 'mi' : 'km';
  return { value: fixed(v, autoDigits(v), lang), unit };
}

export function speedToMs(v: number, u: SpeedUnit): number {
  return u === 'kn' ? v * KN : u === 'kmh' ? v / 3.6 : v;
}

export function speedFromMs(ms: number, u: SpeedUnit): number {
  return u === 'kn' ? ms / KN : u === 'kmh' ? ms * 3.6 : ms;
}

const speedDigits = (u: SpeedUnit) => (u === 'ms' ? 2 : 1);

export function speed(ms: number, u: SpeedUnit, lang: Lang): { value: string; unit: string } {
  const unit = u === 'kn' ? (lang === 'es' ? 'nudos' : 'kn') : u === 'kmh' ? 'km/h' : 'm/s';
  return { value: fixed(speedFromMs(ms, u), speedDigits(u), lang), unit };
}

export function depth(m: number, u: DepthUnit, lang: Lang): { value: string; unit: string } {
  if (u === 'fm') return { value: fixed(m / FATHOM, 1, lang), unit: lang === 'es' ? 'brazas' : 'fathoms' };
  if (u === 'ft') return { value: fixed(m / FT, 0, lang), unit: 'ft' };
  return { value: fixed(m, 0, lang), unit: 'm' };
}

export function duration(seconds: number, _lang: Lang): string {
  // las abreviaturas son iguales en español e inglés
  const total = Math.round(seconds / 60);
  const d = Math.floor(total / 1440);
  const h = Math.floor((total % 1440) / 60);
  const m = total % 60;
  if (d > 0) return h > 0 ? `${d} d ${h} h` : `${d} d`;
  if (h > 0) return m > 0 ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

export function bearing(deg: number): string {
  const n = Math.round(((deg % 360) + 360) % 360) % 360;
  return `${String(n).padStart(3, '0')}°`;
}

const COMPASS_ES = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
const COMPASS_EN = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

export function compass(deg: number, lang: Lang): string {
  const i = Math.round((((deg % 360) + 360) % 360) / 22.5) % 16;
  return (lang === 'es' ? COMPASS_ES : COMPASS_EN)[i];
}

/** Descompone en grados, minutos y segundos enteros sin pasar a 60 por redondeo. */
function sexagesimal(abs: number, decimals: number): { d: number; m: number; s: number } {
  const scale = 10 ** decimals;
  const total = Math.round(abs * 3600 * scale);
  const d = Math.floor(total / (3600 * scale));
  const rest = total - d * 3600 * scale;
  const m = Math.floor(rest / (60 * scale));
  const s = rest - m * 60 * scale;
  return { d, m, s };
}

function formatOne(x: number, f: CoordFormat, lang: Lang, pos: string, neg: string, coarse: boolean): string {
  const hem = x >= 0 ? pos : neg;
  const abs = Math.abs(x);
  if (coarse) {
    // con una posición aproximada, más cifras serían inventadas
    if (f === 'dd') return `${fixed(abs, 2, lang)}° ${hem}`;
    const total = Math.round(abs * 60);
    return `${Math.floor(total / 60)}°${String(total % 60).padStart(2, '0')}′ ${hem}`;
  }
  if (f === 'dd') return `${fixed(abs, 5, lang)}° ${hem}`;
  if (f === 'dms') {
    const { d, m, s } = sexagesimal(abs, 1);
    const sec = fixed(s / 10, 1, lang);
    return `${d}°${String(m).padStart(2, '0')}′${sec.padStart(4, '0')}″ ${hem}`;
  }
  const total = Math.round(abs * 60000);
  const d = Math.floor(total / 60000);
  const m = (total - d * 60000) / 1000;
  return `${d}°${fixed(m, 3, lang).padStart(6, '0')}′ ${hem}`;
}

export function coord(p: [number, number], f: CoordFormat, lang: Lang, coarse = false): { lat: string; lon: string } {
  const [lon, lat] = p;
  return {
    lat: formatOne(lat, f, lang, 'N', 'S', coarse),
    lon: formatOne(lon, f, lang, 'E', lang === 'es' ? 'O' : 'W', coarse),
  };
}
