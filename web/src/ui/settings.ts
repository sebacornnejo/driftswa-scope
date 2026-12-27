import { DYSWA } from '../config/api';
import { sources, type SourceId } from '../config/sources';
import { dict, size } from '../i18n';
import type { Units } from '../nav/units';
import { openPanel } from './actions';
import { h } from './dom';
import { meter } from './meter';
import { button, check } from './parts';
import { invalidate, save, state, type Overlay } from './state';

type Shown = 'dist' | 'speed' | 'coord';
const CHOICES = {
  dist: ['nm', 'km', 'mi'],
  speed: ['kn', 'kmh', 'ms'],
  coord: ['dmm', 'dms', 'dd'],
} as const;

export function setUnit<K extends Shown>(k: K, v: Units[K]): void {
  state.units = { ...state.units, [k]: v };
  save();
  invalidate();
}

export function cycleSpeed(): void {
  const list = CHOICES.speed;
  setUnit('speed', list[(list.indexOf(state.units.speed) + 1) % list.length]);
}

export function unitsPanel(): Node[] {
  const d = dict(state.lang);
  const t = d.units;
  const out: Node[] = (Object.keys(CHOICES) as Shown[]).map((k) => {
    const select = h(
      'select',
      { 'data-k': `unit-${k}`, value: state.units[k], onchange: (e: Event) => setUnit(k, (e.target as HTMLSelectElement).value as never) },
      ...CHOICES[k].map((v) => h('option', { value: v }, t[v])),
    );
    return h('label', { class: 'field inline' }, h('span', {}, t[k]), select);
  });
  const overlay = (k: Overlay) =>
    check(`ov-${k}`, t[k], state.overlays[k], (on) => {
      state.overlays = { ...state.overlays, [k]: on };
      save();
      invalidate();
    });
  out.push(h('h3', {}, t.map), h('div', { class: 'checks' }, ...(['particles', 'isobaths', 'places', 'graticule'] as const).map(overlay)));
  out.push(h('div', { class: 'actions mobonly-flex' }, button('to-boat', d.nav.boat, () => openPanel('boat')), button('to-about', d.nav.about, () => openPanel('about'))));
  if (meter.used) out.push(h('p', { class: 'note' }, d.used(size(meter.used, state.lang))));
  return out;
}

const sourceLink = (id: SourceId) => h('a', { href: sources[id].url, target: '_blank', rel: 'noopener', 'data-source': id }, sources[id].name);

export function aboutPanel(): Node[] {
  const t = dict(state.lang).about;
  return [
    h('p', {}, t.what),
    h('p', { class: 'warn' }, t.warning),
    h('h3', {}, t.errorTitle),
    h('p', {}, t.error),
    h('h3', {}, t.sourcesTitle),
    h('ul', { class: 'sources' }, ...(Object.keys(sources) as SourceId[]).map((id) => h('li', {}, sourceLink(id), `: ${sources[id].what[state.lang]}`))),
    h('h3', {}, t.addedTitle),
    ...t.added.map((x) => h('p', {}, x)),
    h('h3', {}, t.thanksTitle),
    h('p', { class: 'thanks' }, t.thanks),
    h('h3', {}, t.privacyTitle),
    h('p', { class: 'thanks' }, t.privacy),
    h('h3', {}, t.familyTitle),
    h('p', {}, h('a', { href: DYSWA }, 'dySWA Scope'), `: ${t.dyswa}`),
    h('h3', {}, t.who),
    // cuando esté el logo: reemplazar el texto 'SOPHyA' por un <img> con alt "SOPHyA"
    h('p', {}, h('a', { class: 'sophya', href: 'https://www.cima.fcen.uba.ar/sophya/', target: '_blank', rel: 'noopener' }, 'SOPHyA')),
    h('p', {}, `${t.sophya} ${t.and}`),
    h('p', {}, h('a', { href: '/portfoliog/' }, `>_ ${t.portfolio}`)),
  ];
}
