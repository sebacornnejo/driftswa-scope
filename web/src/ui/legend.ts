import { hues, palettes } from '../config/palettes';
import { dict, number } from '../i18n';
import { speed, speedFromMs, speedToMs } from '../nav/units';
import { isMobile } from './actions';
import { $, h } from './dom';
import { cycleSpeed } from './settings';
import { state } from './state';
import { families, longest, shownRuns, view } from './view';
import { direction, runLabel } from './words';

/** Entre 3 y 5 marcas redondas de 0 a `hi`. */
function roundTicks(hi: number): number[] {
  const raw = hi / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => hi / s <= 5) ?? raw;
  const out: number[] = [];
  for (let k = 0; k * step <= hi * 1.0001; k++) out.push(Number((k * step).toPrecision(6)));
  return out;
}

function scale(marks: { at: number; text: string }[]): Node[] {
  const bar = h('div', { class: 'scale', 'aria-hidden': 'true' });
  bar.style.setProperty('background-image', `linear-gradient(90deg, ${palettes[state.palette].colors.join(',')})`);
  return [
    bar,
    h(
      'div',
      { class: 'ticks' },
      ...marks.map(({ at, text }) => {
        const el = h('span', {}, text);
        el.style.setProperty('left', `${at * 100}%`);
        el.style.setProperty('transform', `translateX(${-at * 100}%)`);
        return el;
      }),
    ),
  ];
}

const head = (name: string, extra: Node | null = null, sense: 1 | -1 | null = null) =>
  h('div', { class: 'lhead' }, h('span', { class: 'lname' }, name, sense ? h('small', {}, ` · ${direction(sense)}`) : null), extra);

const LINES = 4;
/** Cuántos rótulos entran en los renglones de la leyenda, con la letra de 11 px. */
function fitting(lengths: number[]): number {
  const width = ($('legend').clientWidth || 336) - 24;
  let line = 1;
  let x = 0;
  for (let i = 0; i < lengths.length; i++) {
    const w = 32 + 6.7 * lengths[i];
    if (x > 0 && x + w - 12 > width) {
      line++;
      x = 0;
    }
    if (line > LINES) return i;
    x += w;
  }
  return lengths.length;
}

function swatches(list: { color: string; text: string }[]): HTMLElement {
  const t = dict(state.lang).legend;
  // en el teléfono la lista se desliza
  const room = isMobile() ? list.length : fitting(list.map((x) => x.text.length));
  const cut = list.length > room ? room - 1 : room;
  return h(
    'ul',
    { class: 'keys' },
    ...list.slice(0, cut).map(({ color, text }) => {
      if (!color) return h('li', { class: 'dim' }, text);
      const dot = h('i', {});
      dot.style.setProperty('background', color);
      return h('li', {}, dot, h('span', {}, text));
    }),
    list.length > cut ? h('li', { class: 'dim' }, t.more(list.length - cut)) : null,
  );
}

export function legend(): Node[] {
  const t = dict(state.lang);
  const v = view.now;
  if (!v?.summary) return [];
  // va también en una captura de pantalla del mapa
  const sense = v.summary.spec.sense;
  if (v.by === 'age') {
    const hi = longest() / 24;
    const back = v.runs.every((r) => r.sense === -1);
    // hasta dos días conviene contar horas
    const marks = hi <= 2 ? [0, 12, 24, 36, 48].filter((x) => x <= hi * 24).map((x) => ({ at: x / (hi * 24), text: `${x} h` })) : roundTicks(hi).filter(Number.isInteger).map((x) => ({ at: x / hi, text: number(x, state.lang) }));
    // el título hacia atrás ya lo dice
    return [head(back ? t.legend.ageBack : t.legend.age, null, back ? null : sense), ...scale(marks)];
  }
  if (v.by === 'speed') {
    const u = state.units.speed;
    const unit = speed(1, u, state.lang).unit;
    const marks = roundTicks(speedFromMs(v.top, u)).map((x) => ({ at: speedToMs(x, u) / v.top, text: number(x, state.lang, 2) }));
    const button = h('button', { type: 'button', class: 'unit', 'data-k': 'unit', 'aria-label': `${t.legend.changeUnit}: ${unit}`, onclick: cycleSpeed }, unit);
    return [head(t.legend.speed, button, sense), ...scale(marks)];
  }
  if (v.by === 'point') {
    const n = v.summary.spec.points.length;
    return [head(t.legend.point, null, sense), swatches(Array.from({ length: n }, (_, i) => ({ color: hues[i % hues.length], text: String(i + 1) })))];
  }
  const kin = families();
  if (kin) {
    const all = kin.map((x) => x.run);
    // el título ya ocupa todo el ancho: el sentido abre la lista
    return [head(t.legend.families), swatches([{ color: '', text: direction(sense) }, ...kin.map((x) => ({ color: x.color, text: runLabel(x.run, all) }))])];
  }
  const runs = shownRuns();
  return [head(t.legend.run, null, sense), swatches(runs.map((r) => ({ color: v.colors.get(r.id)!, text: runLabel(r, v.runs) })))];
}

