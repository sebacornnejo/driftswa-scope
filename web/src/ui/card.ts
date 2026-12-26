import type { LngLat, RunSummary, Tracks } from '../contract';
import { dict } from '../i18n';
import { metres, rhumbBearing, rhumbMetres } from '../nav/geodesy';
import { bearing, compass, duration } from '../nav/units';
import { speedAt } from '../lib/result';
import { copyButton } from './copy';
import { h } from './dom';
import { button } from './parts';
import { invalidate, state } from './state';
import { indexAt } from './time';
import { dt, runOf, t0, tracksOf, view } from './view';
import { at, km, pace, place, runLabel, when } from './words';

/** Ficha del derivador elegido, en el momento que marca el reloj. */

interface Spot {
  run: RunSummary;
  tracks: Tracks;
  i: number;
  k: number;
  end: number;
}

export function spot(): Spot | null {
  const hit = state.hit;
  const run = hit && runOf(hit.run);
  const tracks = hit && tracksOf(hit.run);
  if (!hit || !run || !tracks || hit.drifter >= tracks.n) return null;
  const end = tracks.end[hit.drifter];
  const k = indexAt(t0(run), dt(run)) ?? hit.k;
  return { run, tracks, i: hit.drifter, k: Math.min(end, Math.max(0, k)), end };
}

/** Posición entre dos instantes guardados: la animación no salta de hora en hora. */
function position({ tracks: t, i, k }: Spot): LngLat {
  const a = i * t.nt + Math.floor(k);
  const b = i * t.nt + Math.ceil(k);
  const f = k - Math.floor(k);
  return [t.lon[a] + (t.lon[b] - t.lon[a]) * f, t.lat[a] + (t.lat[b] - t.lat[a]) * f];
}

export function cardTitle(): string {
  const t = dict(state.lang).card;
  return t.title((state.hit?.drifter ?? 0) + 1);
}

const row = (name: string, ...body: (Node | string | null)[]) => h('div', { class: 'row' }, h('dt', {}, name), h('dd', {}, ...body));

export function cardBody(s: Spot): Node[] {
  const d = dict(state.lang);
  const t = d.card;
  const { run, tracks, i, k, end } = s;
  const v = view.now!;
  const p = position(s);
  const origin: LngLat = [tracks.lon[i * tracks.nt], tracks.lat[i * tracks.nt]];
  const time = t0(run) + k * dt(run);
  const near = Math.round(k);
  const ms = speedAt(tracks, dt(run), i, Math.max(1, Math.min(end, Math.ceil(k))));
  let path = 0;
  const spotAt = (n: number): LngLat => [tracks.lon[i * tracks.nt + n], tracks.lat[i * tracks.nt + n]];
  for (let n = 1; n <= Math.floor(k); n++) path += metres(spotAt(n - 1), spotAt(n));
  if (k > Math.floor(k)) path += metres(spotAt(Math.floor(k)), p);
  const from = Math.max(0, Math.min(end - 1, Math.ceil(k) - 1));
  // hacia atrás, el agua va del instante posterior al anterior
  const heading = end > 0 ? rhumbBearing(spotAt(run.sense === 1 ? from : from + 1), spotAt(run.sense === 1 ? from + 1 : from)) : 0;
  const net = rhumbMetres(origin, p);
  const compassed = (m: number, a: LngLat, b: LngLat) => {
    const brg = rhumbBearing(a, b);
    return t.at(km(m / 1000), bearing(brg), compass(brg, state.lang));
  };
  const since = duration((k * run.step) / 60 >= 1 ? Math.round((k * run.step) / 60) * 60 : 0, state.lang);
  const why = tracks.why[i] as 0 | 1 | 2;
  const point = tracks.point[i];
  const central = i === tracks.point.indexOf(point);
  const jump = (to: number) => () => {
    state.hit = { ...state.hit!, k: to, at: spotAt(to) };
    invalidate();
  };
  const dot = h('i', { class: 'dot' });
  dot.style.setProperty('background', v.colors.get(run.id)!);
  const boat = state.fix;

  return [
    h('p', { class: 'who' }, dot, h('span', {}, runLabel(run, v.runs, true))),
    h('p', { class: 'note' }, d.names.point(point + 1), central ? ` · ${t.central}` : ''),
    h('p', { class: 'coords' }, place(p)),
    why && near >= end ? h('p', { class: 'warn' }, t.endedAt(t.ended[why], when(t0(run) + end * dt(run)))) : null,
    h(
      'dl',
      { class: 'rows' },
      row(t.time, when(time), h('em', {}, run.sense === 1 ? t.after(since) : t.before(since))),
      row(t.speed, h('b', { class: 'num' }, pace(ms)), h('em', {}, t.toward(compass(heading, state.lang), bearing(heading)))),
      row(t.path, h('b', { class: 'num' }, km(path / 1000))),
      row(t.net, compassed(net, origin, p)),
      boat ? row(t.fromBoat, compassed(rhumbMetres([boat.lon, boat.lat], p), [boat.lon, boat.lat], p)) : null,
    ),
    indexAt(0, 1) === null ? h('div', { class: 'actions' }, button('k0', t.start, jump(0), 'act', { disabled: k <= 0 }), button('k1', t.end, jump(end), 'act', { disabled: k >= end })) : null,
    ...copyButton('copy-pos', t.copy, `${place(p)} · ${at(time)}`),
  ].filter((n): n is HTMLElement => n !== null);
}

