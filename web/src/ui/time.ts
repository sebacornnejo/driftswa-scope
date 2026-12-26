import type { Clock } from '../contract';
import { dict, sameZone, utc, weekday } from '../i18n';
import { $, h, mount } from './dom';
import { seg } from './parts';
import { invalidate, state } from './state';
import { dt, shownRuns, t0, view } from './view';
import { duration } from '../nav/units';
import { here } from './words';

/** Línea de tiempo de las trayectorias. La animación no redibuja la interfaz: solo el reloj, el cursor y el mapa. */

const HOUR = 3_600_000;
const TAILS = [6, 12, 24, 72, Infinity];
const RATES = [1, 3, 6, 12, 24];
/** al llegar al final se queda un momento antes de volver a empezar */
const HOLD_MS = 1200;

type Base = 'date' | 'age';

const clock = { moving: false, base: 'date' as Base, at: 0, tail: 24, rate: 0, playing: false };
/** ajustes abiertos en el teléfono */
let options = false;

export const output = { set: (_c: Clock) => undefined as void };

interface Range {
  lo: number;
  hi: number;
  step: number;
}

/** Extremos y paso, en ms UTC para la fecha y en horas para el reloj desde el lance. */
function range(base = clock.base): Range | null {
  const runs = shownRuns();
  if (!runs.length) return null;
  const step = Math.min(...runs.map((r) => r.step));
  if (base === 'age') return { lo: 0, hi: Math.max(...runs.map((r) => ((r.nt - 1) * r.step) / 3600)), step: step / 3600 };
  const ends = runs.flatMap((r) => [t0(r), t0(r) + (r.nt - 1) * dt(r)]);
  return { lo: Math.min(...ends), hi: Math.max(...ends), step: step * 1000 };
}

const hours = (r: Range): number => (clock.base === 'age' ? r.hi - r.lo : (r.hi - r.lo) / HOUR);
const rate = (r: Range): number => clock.rate || (RATES.find((x) => hours(r) / x <= 16) ?? RATES.at(-1)!);

export function resetClock(): void {
  stop();
  const first = view.now?.runs[0];
  Object.assign(clock, { moving: false, at: 0, rate: 0, base: first?.sense === -1 ? 'age' : 'date', tail: 24 });
  options = false;
}

export const currentClock = (): Clock => (clock.moving ? { kind: clock.base, at: clock.at, tail: clock.tail } : { kind: 'all' });

/** Instante de una simulación que corresponde al reloj; null con las trayectorias completas. */
export function indexAt(start: number, step: number): number | null {
  if (!clock.moving) return null;
  return clock.base === 'date' ? (clock.at - start) / step : (clock.at * HOUR) / Math.abs(step);
}

/* ------------------------------------------------------------- reproducción */

let raf = 0;
let before = 0;
let held = 0;
let told = 0;

function frame(now: number): void {
  if (!clock.playing) return;
  raf = requestAnimationFrame(frame);
  const r = range();
  if (!r) return stop();
  // al volver de otra pestaña no se salta
  const s = Math.min(0.1, (now - before) / 1000);
  before = now;
  if (clock.at >= r.hi) {
    held += s * 1000;
    if (held < HOLD_MS) return;
    held = 0;
    clock.at = r.lo;
  } else clock.at = Math.min(r.hi, clock.at + s * rate(r) * (clock.base === 'date' ? HOUR : 1));
  push(r);
  if (state.hit && now - told > 300) {
    told = now;
    invalidate();
  }
}

export function stop(): void {
  if (!clock.playing) return;
  clock.playing = false;
  cancelAnimationFrame(raf);
  invalidate();
}

export function play(): void {
  const r = range();
  if (!r) return;
  if (!clock.moving || clock.at >= r.hi) clock.at = r.lo;
  clock.moving = true;
  clock.playing = true;
  held = 0;
  before = performance.now();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
  invalidate();
}

export const togglePlay = (): void => (clock.playing ? stop() : play());

function goTo(at: number): void {
  const r = range();
  if (!r) return;
  stop();
  clock.moving = true;
  clock.at = Math.min(r.hi, Math.max(r.lo, at));
  invalidate();
}

/** Un paso, siempre sobre los instantes guardados. */
export function stepTime(way: 1 | -1): void {
  const r = range();
  if (!r) return;
  const from = clock.moving ? clock.at : way > 0 ? r.lo - r.step : r.hi + r.step;
  const k = (from - r.lo) / r.step;
  goTo(r.lo + (way > 0 ? Math.floor(k + 1e-6) + 1 : Math.ceil(k - 1e-6) - 1) * r.step);
}

function setBase(base: Base): void {
  const a = range();
  const b = range(base);
  if (a && b && clock.moving && a.hi > a.lo) clock.at = b.lo + ((clock.at - a.lo) / (a.hi - a.lo)) * (b.hi - b.lo);
  clock.base = base;
  invalidate();
}

/* ------------------------------------------------------------- dibujo */

function caption(r: Range): string {
  const t = dict(state.lang).time;
  const { lang } = state;
  if (!clock.moving) {
    const d = clock.base === 'date' ? r : range('date')!;
    return `${utc(d.lo, lang).replace(' UTC', '')} → ${utc(d.hi, lang)}`;
  }
  if (clock.base === 'date') {
    const day = `${weekday(clock.at, lang)} ${utc(clock.at, lang).split(' ').at(-2)} UTC`;
    return sameZone(clock.at) ? day : `${day} · ${here(clock.at)} local`;
  }
  const since = duration(Math.round(clock.at) * 3600, lang);
  const runs = shownRuns();
  const text = runs.every((x) => x.sense === -1) ? t.beforeNow(since) : t.sinceLaunch(since);
  const starts = new Set(runs.map((x) => `${x.start}/${x.sense}`));
  return starts.size === 1 ? `${text} · ${utc(t0(runs[0]) + clock.at * HOUR * runs[0].sense, lang)}` : text;
}

const slider = () => $<HTMLInputElement>('slider');

/** Lo mínimo por cuadro: mapa, cursor y hora. */
function push(r: Range): void {
  output.set(currentClock());
  const el = slider();
  const k = clock.moving ? (clock.at - r.lo) / (r.hi - r.lo || 1) : 1;
  el.value = String(Math.round(k * 1000));
  $('days').style.setProperty('--at', `${k * 100}%`);
  const text = caption(r);
  if ($('when').textContent !== text) {
    $('when').textContent = text;
    el.setAttribute('aria-valuetext', text);
  }
}

export function initTimeline(): void {
  const el = slider();
  el.addEventListener('input', () => {
    const r = range();
    if (!r) return;
    const raw = r.lo + (Number(el.value) / 1000) * (r.hi - r.lo);
    goTo(r.lo + Math.round((raw - r.lo) / r.step) * r.step);
  });
  // con el teclado, un paso guardado por pulsación
  el.addEventListener('keydown', (e) => {
    const way = e.key === 'ArrowRight' || e.key === 'ArrowUp' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowDown' ? -1 : 0;
    if (!way) return;
    e.preventDefault();
    stepTime(way);
  });
}

let ticked = '';
/** px que ocupa un rótulo de día */
const LABEL = 44;

/** Marcas de día bajo el cursor. */
function marks(r: Range): void {
  const { lang } = state;
  const host = $('ticks');
  const room = Math.max(1, Math.floor(host.clientWidth / 46));
  const id = `${lang}:${clock.base}:${r.lo}:${r.hi}:${room}`;
  if (id === ticked) return;
  ticked = id;
  const day = clock.base === 'date' ? 24 * HOUR : 24;
  const first = Math.ceil(r.lo / day - 1e-9);
  const count = Math.floor(r.hi / day + 1e-9) - first + 1;
  const every = Math.max(1, Math.ceil(count / room));
  const width = Math.max(host.clientWidth, 1);
  let taken = -Infinity; // px hasta donde llega el último rótulo
  host.replaceChildren(
    ...Array.from({ length: Math.max(0, count) }, (_, i) => {
      const at = (first + i) * day;
      const text = clock.base === 'date' ? weekday(at, lang).split(' ').slice(1).join(' ') : `${(first + i)} d`;
      const k = (at - r.lo) / (r.hi - r.lo || 1);
      // el que no entra a la derecha se escribe hacia la izquierda, si no pisa al anterior
      const last = k > 1 - LABEL / width;
      const left = k * width - (last ? LABEL : 0);
      const named = i % every === 0 && left >= taken;
      if (named) taken = left + LABEL;
      const el = h('span', { class: named ? 'named' : '' }, named ? text : '');
      el.style.setProperty('left', `${k * 100}%`);
      if (last) el.classList.add('last');
      return el;
    }),
  );
}

function controls(r: Range): HTMLElement[] {
  const t = dict(state.lang).time;
  const pick = (key: string, label: string, value: string | number, list: [string | number, string][], set: (v: string) => void) =>
    h(
      'label',
      { class: 'tset' },
      h('span', {}, label),
      h('select', { 'data-k': key, value, onchange: (e: Event) => set((e.target as HTMLSelectElement).value) }, ...list.map(([v, text]) => h('option', { value: v }, text))),
    );
  return [
    seg('tview', t.view, [{ id: 'all', text: t.whole }, { id: 'move', text: t.animated }], (x) => (x === 'move') === clock.moving, (x) => {
      stop();
      clock.moving = x === 'move';
      if (clock.moving) clock.at = r.lo;
      invalidate();
    }),
    pick('tbase', t.clock, clock.base, [['date', t.date], ['age', t.age]], (v) => setBase(v as Base)),
    pick('trate', t.speed, rate(r), RATES.map((x) => [x, t.perSecond(x)]), (v) => ((clock.rate = Number(v)), invalidate())),
    pick('ttail', t.tail, clock.tail, TAILS.map((x) => [x, x === Infinity ? t.tailAll : x <= 24 ? `${x} h` : `${x / 24} d`]), (v) => ((clock.tail = Number(v)), invalidate())),
  ];
}

export function timeline(): void {
  const t = dict(state.lang).time;
  const r = range();
  $('timebar').classList.toggle('idle', !r);
  if (!r) {
    if (clock.playing) stop();
    return;
  }
  // al apagar simulaciones el reloj puede quedar afuera
  if (clock.moving) clock.at = Math.min(r.hi, Math.max(r.lo, clock.at));
  const btn = (text: string, label: string, run: () => void, key: string, more = {}) =>
    h('button', { type: 'button', class: 'tbtn', 'aria-label': label, title: label, 'data-k': key, onclick: run, ...more }, text);
  mount($('playbox'), btn(clock.playing ? '❚❚' : '▶', clock.playing ? t.pause : t.play, togglePlay, 'play'));
  mount($('prevbox'), btn('‹', t.prev, () => stepTime(-1), 'prev', { disabled: clock.moving && clock.at <= r.lo }));
  mount($('nextbox'), btn('›', t.next, () => stepTime(1), 'next', { disabled: clock.moving && clock.at >= r.hi && !clock.playing }));
  mount($('gearbox'), btn('⋯', t.options, () => ((options = !options), invalidate()), 'topts', { 'aria-expanded': String(options), 'aria-controls': 'clockset' }));
  const set = $('clockset');
  set.classList.toggle('open', options);
  mount(set, ...controls(r));
  slider().setAttribute('aria-label', t.slider);
  $('days').classList.toggle('whole', !clock.moving);
  marks(r);
  push(r);
}

export const closeOptions = (): boolean => {
  if (!options) return false;
  options = false;
  invalidate();
  return true;
};
