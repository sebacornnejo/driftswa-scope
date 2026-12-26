import type { Lang } from '../contract';
import { en } from './en';
import { es, type Dict } from './es';

const dicts: Record<Lang, Dict> = { es, en };

export const dict = (lang: Lang): Dict => dicts[lang];

export const browserLang = (): Lang => (navigator.language?.toLowerCase().startsWith('es') ? 'es' : 'en');

const locale = (lang: Lang) => (lang === 'es' ? 'es-AR' : 'en-GB');

const formats = new Map<string, Intl.DateTimeFormat>();
/** Se crean una sola vez: la animación pide la hora en cada cuadro. */
function format(t: number, lang: Lang, key: string, options: Intl.DateTimeFormatOptions): string {
  const id = `${lang}:${key}`;
  let f = formats.get(id);
  if (!f) formats.set(id, (f = new Intl.DateTimeFormat(locale(lang), options)));
  return f.format(t).replace(/\./g, '').replace(',', '');
}

const DAY: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
const HOUR: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' };

/** «22 dic», UTC */
export const dayLabel = (day: string, lang: Lang): string => format(Date.parse(`${day}T00:00:00Z`), lang, 'day', { ...DAY, timeZone: 'UTC' });

/** «sáb 27 dic», UTC */
export const weekday = (t: number, lang: Lang): string => format(t, lang, 'week', { weekday: 'short', ...DAY, timeZone: 'UTC' });

/** «27 dic 06:00 UTC» */
export const utc = (t: number, lang: Lang): string => `${format(t, lang, 'utc', { ...DAY, ...HOUR, timeZone: 'UTC' })} UTC`;

/** Fecha y hora en el huso del equipo. */
export const moment = (t: number, lang: Lang): string => format(t, lang, 'local', { ...DAY, ...HOUR });

export const clockTime = (t: number, lang: Lang): string => format(t, lang, 'hour', HOUR);

/** «UTC−3» para el instante dado */
export function zone(t: number): string {
  const min = -new Date(t).getTimezoneOffset();
  const h = Math.floor(Math.abs(min) / 60);
  const m = Math.abs(min) % 60;
  return `UTC${min < 0 ? '−' : '+'}${h}${m ? `:${String(m).padStart(2, '0')}` : ''}`;
}

export const sameZone = (t: number): boolean => new Date(t).getTimezoneOffset() === 0;

export function number(x: number, lang: Lang, digits = 0): string {
  return new Intl.NumberFormat(lang === 'es' ? 'es-AR' : 'en-US', { maximumFractionDigits: digits }).format(x);
}

export function size(bytes: number, lang: Lang): string {
  return bytes < 1e6 ? `${number(Math.max(1, Math.round(bytes / 1000)), lang)} KB` : `${number(bytes / 1e6, lang, 1)} MB`;
}

/** Plazos del pedido: 24 y 48 en horas, el resto en días. */
export const span = (hours: number, _lang: Lang): string => (hours <= 48 || hours % 24 ? `${hours}\u00a0h` : `${hours / 24}\u00a0d`);
