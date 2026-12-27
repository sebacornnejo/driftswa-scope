import type { Notice } from '../contract';
import { dayLabel, dict, utc } from '../i18n';
import { duration } from '../nav/units';
import { access, openLink } from './access';
import { resumeFollow } from './actions';
import { api, box, now, refresh, silence } from './box';
import { h } from './dom';
import { button } from './parts';
import { invalidate, save, state } from './state';
import { openResult } from './view';
import { left, when } from './words';

export interface Alert {
  id: string;
  level: Notice['level'];
  text: string;
  action?: { label: string; run: () => void };
  /** se muestra sola sobre el mapa aunque no sea un error */
  shows?: boolean;
  /** habla del servicio de pedidos: también va en «Simular» y «Pedidos» */
  service?: boolean;
  closed?: () => void;
}

const dismissed = new Set<string>();
export const reload = { geo: () => undefined as void };

function fromServer(n: Notice): string {
  const t = dict(state.lang).notices;
  // el identificador trae la fuente: así el nombre sale en el idioma elegido
  const names: Record<string, string> = dict(state.lang).names.source;
  const what = names[n.id.replace(/^st-/, '')] ?? n.source ?? t.whole;
  const last = n.last && /^\d{4}-\d\d-\d\d/.test(n.last) ? dayLabel(n.last.slice(0, 10), state.lang) : '';
  if (n.code === 'manual') return n.text?.[state.lang] ?? `${what}: ${t.manual}`;
  if (n.code === 'compute') return t.compute;
  return (t[n.code] ?? t.stale)(what, last);
}

/** próxima medianoche UTC: cuando se renueva el cupo diario */
const tomorrow = (): number => (Math.floor(now() / 864e5) + 1) * 864e5;

export function alerts(): Alert[] {
  const d = dict(state.lang);
  const t = d.notices;
  const out: Alert[] = [];
  const retry = (run: () => void) => ({ label: d.retry, run });

  if (state.mapError) out.push({ id: 'map', level: 'error', text: state.mapError === 'webgl' ? t.webgl : t.mapfail });
  if (!navigator.onLine) out.push({ id: 'offline', level: 'error', text: t.offline });
  if (!api) out.push({ id: 'no-api', level: 'error', text: t.noApi, service: true });
  else if (box.failed && navigator.onLine) out.push({ id: 'mailbox', level: 'warn', shows: true, service: true, text: t.mailbox, action: retry(() => void refresh()) });
  if (state.geoFailed) out.push({ id: 'geo', level: 'error', text: t.geo, action: retry(reload.geo) });

  if (access.link) {
    const a = d.access.link;
    const ok = access.link === 'ok' || access.link === 'opening';
    out.push({
      id: `link:${access.link}`,
      level: ok ? 'info' : 'warn',
      shows: true,
      text: a[access.link],
      action: access.link === 'failed' ? retry(() => void openLink()) : undefined,
      closed: () => (access.link = null),
    });
  }

  for (const n of box.news) {
    out.push({
      id: `news:${n.id}:${n.ok}`,
      level: n.ok ? 'info' : 'warn',
      shows: true,
      text: n.ok ? d.jobs.readyNote(n.name) : d.jobs.failedNote(n.name),
      action: { label: d.jobs.view, run: () => openResult(n.id) },
      closed: () => (box.news = box.news.filter((x) => x !== n)),
    });
  }

  const s = box.status;
  if (s) {
    if (s.active >= s.limits.active) {
      const free = s.nextFree ? Date.parse(s.nextFree) : null;
      out.push({ id: 'full', level: 'warn', service: true, text: t.full(s.limits.active, free ? when(free) : '', free ? left(free - now()) : '') });
    }
    if (s.today >= s.limits.perDay) out.push({ id: 'daily', level: 'warn', service: true, text: t.daily(s.limits.perDay, when(tomorrow())) });
    const quiet = silence();
    if (quiet !== null) {
      out.push({ id: 'quiet', level: 'warn', service: true, text: quiet === Infinity ? t.never : t.quiet(duration(quiet / 1000, state.lang)) });
    }
    for (const n of s.notices ?? []) out.push({ id: n.id, level: n.level === 'error' ? 'warn' : n.level, text: fromServer(n) });
  }
  const rank = { error: 0, warn: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

const item = (a: Alert, ...extra: Node[]) =>
  h('li', { class: `notice ${a.level}` }, h('p', {}, a.text), a.action ? button(`do-${a.id}`, a.action.label, a.action.run) : null, ...extra);

/** Cómo está el servicio cuando no hay nada que avisar: hasta cuándo llegan los datos y si el servidor vive. */
function service(): Node[] {
  const s = box.status;
  if (!s) return [];
  const { notices: t, names } = dict(state.lang);
  const row = (name: string, text: string) => h('div', { class: 'row' }, h('dt', {}, name), h('dd', {}, text));
  const seen = s.seen ? [h('h3', {}, t.serverTitle), h('p', {}, t.seen(duration(Math.max(60, (now() - Date.parse(s.seen)) / 1000), state.lang)))] : [];
  return [
    h('h3', {}, t.dataTitle),
    h('dl', { class: 'rows' }, ...(['duacs', 'globcurrent', 'glorys', 'surface'] as const).map((k) => row(names.source[k], s.sources[k]?.last ? utc(Date.parse(s.sources[k]!.last!), state.lang) : t.noData))),
    ...seen,
    ...(box.at ? [h('p', { class: 'note' }, t.checked(utc(box.at, state.lang)))] : []),
  ];
}

export function noticesPanel(): Node[] {
  const t = dict(state.lang);
  const list = alerts();
  return [
    list.length ? h('ul', { class: 'notices' }, ...list.map((a) => item(a))) : h('p', { class: 'note' }, t.notices.none),
    ...service(),
  ];
}

/** Lo que conviene saber antes de pedir, dentro del panel. */
export function serviceNotes(): Node[] {
  return alerts()
    .filter((a) => a.service)
    .map((a) => h('p', { class: `strip-note ${a.level}`, role: 'status', 'data-k': `sn-${a.id}` }, a.text));
}

/** Los errores se muestran solos, y también la advertencia de bienvenida una única vez. */
export function floating(): Node[] {
  const t = dict(state.lang);
  const panel = state.panel;
  const out: Node[] = [];
  if (state.follow && state.followPaused) {
    out.push(h('li', { class: 'mapnote', id: 'paused' }, h('p', {}, t.boat.paused), button('resume', t.boat.resume, resumeFollow)));
  }
  for (const a of alerts()) {
    if (!(a.level === 'error' || a.shows) || dismissed.has(a.id)) continue;
    // ya está dicho dentro del panel abierto
    if (a.service && (panel === 'sim' || panel === 'jobs' || panel === 'notices')) continue;
    const close = () => {
      if (a.closed) a.closed();
      else dismissed.add(a.id);
      invalidate();
    };
    out.push(item(a, h('button', { type: 'button', class: 'icon', 'aria-label': t.close, 'data-k': `x-${a.id}`, onclick: close }, '×')));
  }
  if (!state.welcomed) {
    const ok = () => {
      state.welcomed = true;
      save();
      invalidate();
    };
    out.push(h('li', { class: 'notice info' }, h('p', {}, t.about.welcome), button('welcome', t.about.ok, ok)));
  }
  return out;
}
