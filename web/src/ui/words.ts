import type { BodyKey, Run, Spec, SourceKey } from '../contract';
import { clockTime, dict, moment, number, sameZone, span, utc } from '../i18n';
import { coord, distance, duration, speed } from '../nav/units';
import { state } from './state';

/** Textos armados que usan varios paneles, en el idioma y las unidades elegidas. */

/** «27 dic 06:00 UTC (03:00 local)»: la hora del equipo solo si es otra, y su día si también cambia */
export function when(t: number): string {
  const text = utc(t, state.lang);
  return sameZone(t) ? text : `${text} (${here(t)} local)`;
}

export function here(t: number): string {
  const d = new Date(t);
  return (d.getDate() === d.getUTCDate() ? clockTime : moment)(t, state.lang);
}

export const at = (t: number): string => utc(t, state.lang);

/** distancia en km a la unidad elegida */
export function km(x: number): string {
  const d = distance(x * 1000, state.units.dist, state.lang);
  return `${d.value} ${d.unit}`;
}

export function pace(ms: number): string {
  const s = speed(ms, state.units.speed, state.lang);
  return `${s.value} ${s.unit}`;
}

export function place(p: [number, number]): string {
  const c = coord(p, state.units.coord, state.lang);
  return `${c.lat} ${c.lon}`;
}

export const left = (ms: number): string => duration(Math.max(0, ms) / 1000, state.lang);

export function drifters(n: number): string {
  return dict(state.lang).count.drifters(number(n, state.lang), n === 1);
}

/** Con qué se pinta cada corrida: solo lo que cambia entre las del mismo pedido. */
export function runLabel(run: Run, all: Run[], full = false): string {
  const t = dict(state.lang).names;
  const varies = (k: 'model' | 'source' | 'body' | 'hours') => full || new Set(all.map((r) => r[k])).size > 1;
  const out: string[] = [];
  if (varies('model')) out.push(t.model[run.model]);
  if (varies('source')) out.push(t.source[run.source]);
  if (varies('body')) out.push(t.bodyShort[run.body]);
  if (varies('hours')) out.push(span(run.hours, state.lang));
  return out.length ? out.join(' · ') : `${t.source[run.source]} · ${t.bodyShort[run.body]}`;
}

export function compatText(source: SourceKey, body: BodyKey, level: string): string {
  const c = dict(state.lang).sim.compat;
  return c[`${source}.${body}.${level}`] ?? c[`${source}.${level}`] ?? c[level] ?? level;
}

/** «hacia adelante» o «hacia atrás» */
export function direction(sense: 1 | -1): string {
  const s = dict(state.lang).sim;
  return (sense === 1 ? s.forward : s.backward).toLowerCase();
}

export const spans = (hours: number[]): string => [...new Set(hours)].sort((a, b) => a - b).map((x) => span(x, state.lang)).join(', ');

/** Componentes que se sumaron a la corriente base, para resumir un pedido. */
export function sourceLine(s: Pick<Spec, 'sources' | 'ekman' | 'tide' | 'stokes'>, parts: Record<SourceKey, string[]>): string {
  const t = dict(state.lang);
  return s.sources
    .map((id) => {
      const off = (parts[id] as ('ekman' | 'tide' | 'stokes')[]).filter((k) => !s[k]).map((k) => t.sim.parts[k].replace(/ \(.*/, '').toLowerCase());
      return off.length ? `${t.names.source[id]} ${t.sim.without(off.join(', '))}` : t.names.source[id];
    })
    .join(', ');
}
