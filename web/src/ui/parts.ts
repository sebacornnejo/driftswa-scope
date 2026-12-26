import { h } from './dom';

/** Piezas que se repiten en los paneles. */

export interface Choice<T extends string | number> {
  id: T;
  text: string;
  /** motivo por el que no se puede elegir */
  off?: string;
}

/** Botones pegados, de una o varias opciones. */
export function seg<T extends string | number>(key: string, label: string, list: Choice<T>[], on: (id: T) => boolean, pick: (id: T) => void): HTMLElement {
  return h(
    'div',
    { class: 'seg', role: 'group', 'aria-label': label },
    ...list.map((c) =>
      h(
        'button',
        { type: 'button', 'data-k': `${key}-${c.id}`, 'aria-pressed': String(on(c.id)), disabled: !!c.off, title: c.off, onclick: () => pick(c.id) },
        c.text,
      ),
    ),
  );
}

interface Tick {
  key: string;
  on: boolean;
  text: string;
  hint?: string;
  warn?: string;
  /** motivo por el que no se puede elegir */
  off?: string;
  /** siempre puesto: se muestra, no se toca */
  fixed?: boolean;
  set: (on: boolean) => void;
}

/** Casilla con explicación. La que no se puede elegir dice por qué. */
export function tick(t: Tick): HTMLElement {
  const id = `${t.key}-why`;
  const why = t.off ?? t.warn;
  return h(
    'label',
    { class: `opt${t.off ? ' off' : ''}${t.on && !t.off ? ' on' : ''}` },
    h('input', {
      type: 'checkbox',
      checked: t.on && !t.off,
      disabled: !!t.off || t.fixed,
      'data-k': t.key,
      'aria-describedby': why || t.hint ? id : undefined,
      onchange: (e: Event) => t.set((e.target as HTMLInputElement).checked),
    }),
    h(
      'span',
      {},
      h('b', {}, t.text),
      h('span', { id }, t.hint && !t.off ? h('small', {}, t.hint) : null, why ? h('small', { class: 'warn' }, why) : null),
    ),
  );
}

export function check(key: string, text: string, on: boolean, set: (on: boolean) => void, disabled = false): HTMLElement {
  return h(
    'label',
    { class: 'check' },
    h('input', { type: 'checkbox', checked: on, disabled, 'data-k': key, onchange: (e: Event) => set((e.target as HTMLInputElement).checked) }),
    h('span', {}, text),
  );
}

export const button = (key: string, text: string, run: () => void, cls = 'act', more: Record<string, unknown> = {}): HTMLElement =>
  h('button', { type: 'button', class: cls, 'data-k': key, onclick: run, ...more }, text);

const NS = 'http://www.w3.org/2000/svg';
export function icon(d: string, cls = ''): SVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

export const LOCK = 'M5 11h14v10H5zM8 11V7a4 4 0 0 1 8 0v4';

/** toggle de un valor en una lista */
export const flip = <T>(list: T[], x: T, on: boolean): T[] => (on ? [...list.filter((y) => y !== x), x] : list.filter((y) => y !== x));
