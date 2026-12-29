import type { Job } from '../contract';
import { dict, size } from '../i18n';
import { list as mineList } from '../lib/mine';
import { duration } from '../nav/units';
import { openPanel } from './actions';
import { box, now, refresh, removeJob } from './box';
import { h } from './dom';
import { post } from './form';
import { serviceNotes } from './notices';
import { button, icon, LOCK } from './parts';
import { invalidate, state } from './state';
import { closeResult, openResult, view } from './view';
import { direction, drifters, left, place, spans } from './words';

function statusLine(j: Job): Node[] {
  const t = dict(state.lang).jobs;
  const gone = h('small', {}, t.expires(left(Date.parse(j.expires) - now())));
  switch (j.state) {
    case 'queued':
      return [h('b', { class: 'st wait' }, t.queued), h('small', {}, j.ahead ? t.ahead(j.ahead) : t.next)];
    case 'running':
      return [h('b', { class: 'st run' }, t.running(Math.round(j.progress)))];
    case 'ready':
      return [h('b', { class: 'st ok' }, t.ready), gone];
    case 'failed':
      return [h('b', { class: 'st bad' }, t.failedState), gone];
  }
}

export function progress(j: Job): HTMLElement {
  const p = Math.round(j.progress);
  const bar = h('div', { class: 'gauge', role: 'progressbar', 'aria-valuenow': p, 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-label': j.name }, h('i', {}));
  (bar.firstChild as HTMLElement).style.setProperty('width', `${p}%`);
  return bar;
}

function brief(j: Job): string {
  const d = dict(state.lang);
  if (!j.brief) return d.jobs.locked;
  const b = j.brief;
  // un pronóstico va siempre hacia adelante; en el pasado, los pedidos viejos no lo dicen
  const sense = b.sense ?? (b.mode === 'forecast' ? 1 : null);
  return [sense ? `${d.names.mode[b.mode]}, ${direction(sense)}` : d.names.mode[b.mode], b.hours ? spans(b.hours) : '', b.sources.map((s) => d.names.source[s]).join(', '), d.count.points(b.points), drifters(b.drifters), d.count.runs(b.runs)].filter(Boolean).join(' · ');
}

function removal(j: Job): Node {
  const d = dict(state.lang);
  const t = d.jobs;
  const step = box.removing.get(j.id);
  const to = (s: 'ask' | null) => () => {
    if (s) box.removing.set(j.id, s);
    else box.removing.delete(j.id);
    invalidate();
    // el botón tocado desaparece: el foco sigue en la pregunta, que además queda a la vista
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-k="${s ? 'rm-no' : 'rm'}-${j.id}"]`)?.focus());
  };
  const remove = async () => {
    await removeJob(j.id);
    if (view.now?.id === j.id && !box.removing.has(j.id)) closeResult();
  };
  if (step === 'busy') return h('p', { class: 'note', role: 'status' }, t.removing);
  if (step === 'ask' || step === 'failed') {
    return h(
      'div',
      { class: 'ask', role: 'group', 'aria-label': t.remove },
      h('p', { class: 'warn', role: 'alert' }, step === 'ask' ? t.removeAsk : t.removeFailed),
      button(`rm-yes-${j.id}`, step === 'ask' ? t.remove : d.retry, () => void remove(), 'act danger'),
      button(`rm-no-${j.id}`, d.cancel, to(null)),
    );
  }
  return button(`rm-${j.id}`, t.remove, to('ask'), 'act quiet', { 'aria-label': `${t.remove}: ${j.name}` });
}

function card(j: Job, own: boolean): HTMLElement {
  const t = dict(state.lang).jobs;
  const seen = view.now?.id === j.id;
  const all = j.bytes ? j.bytes.summary + j.bytes.tracks + j.bytes.fields : 0;
  return h(
    'li',
    { class: `job ${j.state}${j.id === post.sent ? ' new' : ''}${seen ? ' seen' : ''}`, 'data-k': j.id },
    h('p', { class: 'jname' }, j.locked ? icon(LOCK, 'lock') : null, h('b', {}, j.name)),
    h('p', { class: 'jstate' }, ...statusLine(j)),
    j.state === 'running' ? progress(j) : null,
    h('p', { class: 'note' }, brief(j)),
    j.brief ? h('p', { class: 'note' }, place(j.brief.at)) : null,
    j.state === 'failed' ? h('p', { class: 'warn' }, t.fails[j.fail ?? 'internal']) : null,
    j.bytes ? h('p', { class: 'note' }, t.weight(size(j.bytes.summary, state.lang), size(all, state.lang))) : null,
    h(
      'div',
      { class: 'jact' },
      j.state === 'ready' ? button(`view-${j.id}`, seen ? t.viewing : t.view, () => openResult(j.id), own ? 'act solid' : 'act', { 'aria-label': `${t.view}: ${j.name}` }) : null,
      own ? removal(j) : null,
    ),
  );
}

function age(): string {
  const t = dict(state.lang).jobs;
  const s = (Date.now() - box.at) / 1000;
  return s < 60 ? t.justNow : t.updated(duration(s, state.lang));
}

export function jobsPanel(): Node[] {
  const d = dict(state.lang);
  const t = d.jobs;
  const s = box.status;
  const own = new Set(mineList().map((m) => m.id));
  const list = box.jobs ?? [];
  const mine = list.filter((j) => own.has(j.id));
  const rest = list.filter((j) => !own.has(j.id));
  const out: (Node | null)[] = [
    ...serviceNotes(),
    post.sent && mine.some((j) => j.id === post.sent && (j.state === 'queued' || j.state === 'running')) ? h('p', { class: 'strip-note good', role: 'status' }, d.sim.sent) : null,
    h(
      'div',
      { class: 'jhead' },
      h('p', { class: 'note' }, s ? h('span', {}, t.places(s.active, s.limits.active)) : null, s ? h('span', {}, t.today(s.today, s.limits.perDay)) : null, h('span', {}, box.loading ? t.loading : box.at ? age() : '')),
      button('jobs-refresh', t.refresh, () => void refresh(), 'act', { disabled: box.loading }),
    ),
  ];
  if (!box.jobs) {
    // con conexión, la nota del servicio ya lo dice arriba
    if (box.failed && !navigator.onLine) out.push(h('p', { class: 'warn', role: 'alert' }, t.failed));
  } else {
    out.push(h('h3', {}, t.mine));
    out.push(mine.length ? h('ul', { class: 'jobs' }, ...mine.map((j) => card(j, true))) : button('jobs-new', t.emptyMine, () => openPanel('sim'), 'act wide'));
    if (rest.length) out.push(h('h3', {}, t.others), h('ul', { class: 'jobs' }, ...rest.map((j) => card(j, false))));
    else if (!mine.length) out.push(h('p', { class: 'note' }, t.empty));
  }
  return out.filter((n): n is Node => n !== null);
}
