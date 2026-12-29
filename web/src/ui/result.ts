import type { ColorBy, Run, RunSummary, SourceKey, Spec } from '../contract';
import { palettes, type PaletteId } from '../config/palettes';
import { dict, size, span } from '../i18n';
import { rules } from '../lib/rules';
import { allowed, gate } from './access';
import { isMobile, openPanel } from './actions';
import { now } from './box';
import { copyButton } from './copy';
import { h } from './dom';
import { download, files } from './files';
import { fromSpec } from './form';
import { progress } from './jobs';
import { button, check, icon, LOCK, seg } from './parts';
import { save, state } from './state';
import { play } from './time';
import { apart, fetchPart, retryResult, runOf, setView, shownRuns, t0, unlock, view, type View } from './view';
import { at, drifters, km, left, pace, runLabel, sourceLine, spans, when } from './words';
import { onShelf } from './world';

const t = () => dict(state.lang);

/* ------------------------------------------------------------- antes de verlo */

function lockForm(v: View): Node[] {
  const r = t().result;
  const busy = v.phase === 'opening';
  const submit = (e: Event) => {
    e.preventDefault();
    void unlock(v.pass);
  };
  return [
    h('p', { class: 'jname' }, icon(LOCK, 'lock'), h('b', {}, v.job?.name ?? '')),
    h(
      'form',
      { class: 'field', onsubmit: submit },
      h(
        'label',
        {},
        h('span', {}, r.lockedAsk),
        h('input', {
          type: 'password',
          autocomplete: 'off',
          value: v.pass,
          'data-k': 'unlock-pass',
          'aria-invalid': v.wrong ? 'true' : undefined,
          'aria-describedby': v.wrong ? 'wrong' : undefined,
          oninput: (e: Event) => (v.pass = (e.target as HTMLInputElement).value),
        }),
      ),
      h('button', { class: 'act solid', type: 'submit', disabled: busy, 'data-k': 'unlock' }, busy ? r.unlocking : r.unlock),
    ),
    ...(v.wrong ? [h('p', { class: 'warn', id: 'wrong', role: 'alert' }, r.wrongPass)] : []),
  ];
}

function failure(v: View): Node[] {
  const d = t();
  const e = v.error ?? 'broken';
  const text = e === 'gone' || e === 'network' || e === 'broken' || e === 'insecure' ? d.result[e] : d.jobs.fails[e];
  return [
    ...(v.job ? [h('p', { class: 'jname' }, h('b', {}, v.job.name))] : []),
    h('p', { class: 'warn', role: 'alert' }, text),
    ...(e === 'network' || e === 'broken' ? [button('res-retry', d.retry, retryResult, 'act wide')] : []),
    button('res-jobs', d.result.toJobs, () => openPanel('jobs'), 'act wide'),
  ];
}

/* ------------------------------------------------------------- secciones */

function headline(spec: Spec, runs: RunSummary[]): string {
  const r = t().result;
  if (!runs.length) return '';
  const a = t0(runs[0]);
  if (spec.mode === 'forecast') return r.releaseLine(when(a));
  if (spec.sense === -1) return r.backwardLine(when(a));
  return r.forwardLine(when(a + runs[0].hours * 3_600_000));
}

/** Lo que el resultado no dice solo. Se suma a lo que mande el cálculo, sin repetir. */
function cautions(v: View): string[] {
  const r = t().result;
  const s = v.summary!;
  const codes = new Set(s.warnings);
  if (v.runs.some((x) => x.hours > 120)) codes.add('long');
  if (s.spec.points.some((x) => onShelf([x.lon, x.lat]))) codes.add('shelf');
  if (v.runs.some((x) => x.body === 'wavg')) codes.add('wavg');
  if (v.runs.length < s.runs.length) codes.add('failed');
  if (v.runs.some((x) => x.stats && x.stats.stranded > 0)) codes.add('stranded');
  if (v.runs.some((x) => x.stats && x.stats.left > 0)) codes.add('left');
  const pairs = new Set(v.runs.map((x) => `${x.source}.${x.body}`));
  const compat = [...pairs].flatMap((p) => {
    const [source, body] = p.split('.') as [SourceKey, Run['body']];
    const why = rules.compat[source][body] === 'warn' ? t().sim.compat[`${p}.warn`] : undefined;
    return why ? [`${t().names.body[body]}, ${t().names.source[source]}: ${why[0].toLowerCase()}${why.slice(1)}`] : [];
  });
  return [...[...codes].map((c) => r.warnings[c] ?? r.warningOther(c)), ...compat];
}

function part(v: View, id: 'tracks' | 'fields'): Node | null {
  const r = t().result;
  const total = v.job?.bytes?.[id] ?? 0;
  const p = v.parts[id];
  if (id === 'tracks' ? v.full : v.fields) return null;
  if (p.stage === 'busy') {
    const bar = h('div', { class: 'gauge', 'aria-hidden': 'true' }, h('i', {}));
    (bar.firstChild as HTMLElement).style.setProperty('width', `${total ? Math.min(100, (100 * p.got) / total) : 0}%`);
    return h('div', { class: 'getting' }, h('p', { class: 'note', role: 'status' }, r.getting(size(p.got, state.lang), size(total, state.lang))), bar);
  }
  const label = p.stage === 'failed' ? r.getFailed : (id === 'tracks' ? r.getTracks : r.getFields)(size(total, state.lang));
  return button(`get-${id}`, label, () => void fetchPart(id), 'act wide');
}

type Dim = 'model' | 'source' | 'body' | 'hours';

function value(dim: Dim, x: string | number): string {
  const n = t().names;
  return dim === 'hours' ? span(x as number, state.lang) : dim === 'body' ? n.bodyShort[x as Run['body']] : (n[dim] as Record<string, string>)[x];
}

/** Prender y apagar por grupo: cada botón mueve todas las que comparten ese valor. */
function groups(v: View): Node[] {
  const dims: Dim[] = ['model', 'source', 'body', 'hours'];
  return dims.flatMap((dim) => {
    const values = [...new Set(v.runs.map((r) => r[dim]))];
    if (values.length < 2) return [];
    const has = (x: string | number) => v.runs.some((r) => r[dim] === x && v.on.has(r.id));
    const toggle = (x: string | number) => {
      const on = new Set(v.on);
      const mates = v.runs.filter((r) => r[dim] === x);
      if (has(x)) mates.forEach((r) => on.delete(r.id));
      else {
        // vuelve lo que coincide con los otros grupos prendidos; si no hay nada, todo el grupo
        const back = mates.filter((r) => dims.every((d) => d === dim || !v.on.size || v.runs.some((q) => q[d] === r[d] && v.on.has(q.id))));
        (back.length ? back : mates).forEach((r) => on.add(r.id));
      }
      setView({ on });
    };
    const label = t().names.dims[dim];
    return [h('div', { class: 'dim-row' }, h('span', {}, label), seg(`dim-${dim}`, label, values.map((x) => ({ id: x, text: value(dim, x) })), has, toggle))];
  });
}

function runList(v: View): Node {
  const s = v.summary!;
  return h(
    'ul',
    { class: 'runs' },
    ...s.runs.map((r) => {
      const on = v.on.has(r.id);
      const dot = h('i', { class: 'dot' });
      dot.style.setProperty('background', v.colors.get(r.id) ?? 'transparent');
      const set = (e: Event) => {
        const next = new Set(v.on);
        if ((e.target as HTMLInputElement).checked) next.add(r.id);
        else next.delete(r.id);
        setView({ on: next });
      };
      return h(
        'li',
        {},
        h(
          'label',
          { class: 'check' },
          h('input', { type: 'checkbox', checked: on, disabled: !r.ok, 'data-k': `run-${r.id}`, onchange: set }),
          dot,
          h('span', {}, runLabel(r, s.runs), r.ok ? null : h('small', { class: 'warn' }, ` ${t().result.runFailed}`)),
        ),
      );
    }),
  );
}

function colours(v: View): Node[] {
  const r = t().result;
  const list: ColorBy[] = v.runs.length > 1 ? ['run', 'age', 'speed', 'point'] : ['age', 'speed', 'point'];
  const out: Node[] = [h('h3', {}, r.colour), seg('by', r.colour, list.filter((x) => x !== 'point' || v.summary!.spec.points.length > 1).map((x) => ({ id: x, text: r.by[x] })), (x) => x === v.by, (by) => setView({ by }))];
  if (v.by === 'age' || v.by === 'speed') {
    out.push(
      h(
        'div',
        { class: 'palettes', role: 'group', 'aria-label': r.palette },
        ...(Object.keys(palettes) as PaletteId[]).map((id) => {
          const p = palettes[id];
          const set = () => {
            state.palette = id;
            save();
            setView({});
          };
          const b = h('button', { type: 'button', 'data-k': `pal-${id}`, 'aria-pressed': String(state.palette === id), 'aria-label': p.name[state.lang], title: p.name[state.lang], onclick: set }, h('i', {}));
          (b.firstChild as HTMLElement).style.setProperty('background-image', `linear-gradient(90deg, ${p.colors.join(',')})`);
          return b;
        }),
      ),
      h('p', { class: 'note' }, palettes[state.palette].name[state.lang]),
    );
  }
  return out;
}

function flow(v: View): Node[] {
  const r = t().result;
  const get = part(v, 'fields');
  const out: Node[] = [];
  if (get) out.push(get);
  else {
    out.push(check('flow', r.flow, v.flow, (on) => setView({ flow: on })));
    if (v.flow && v.runs.length > 1) {
      out.push(
        h(
          'label',
          { class: 'field inline' },
          h('span', {}, r.flowOf),
          h('select', { 'data-k': 'focus', value: v.focus, onchange: (e: Event) => setView({ focus: (e.target as HTMLSelectElement).value }) }, ...v.runs.map((x) => h('option', { value: x.id }, runLabel(x, v.runs)))),
        ),
      );
    }
  }
  return out;
}

function stats(v: View): Node[] {
  const r = t().result;
  const runs = shownRuns().filter((x) => x.stats);
  if (!runs.length) return [];
  const cell = (name: string, text: string) => h('div', {}, h('dt', {}, name), h('dd', {}, text));
  return [
    h('h3', {}, r.stats),
    h('p', { class: 'note' }, r.statsNote),
    h(
      'ul',
      { class: 'stats' },
      ...runs.map((x) => {
        const s = x.stats!;
        const dot = h('i', { class: 'dot' });
        dot.style.setProperty('background', v.colors.get(x.id)!);
        return h(
          'li',
          {},
          h('p', { class: 'who' }, dot, h('span', {}, runLabel(x, v.runs))),
          h('dl', {}, cell(r.net, km(s.net)), cell(r.path, km(s.path)), cell(r.mean, pace(s.mean)), cell(r.spread, `±${km(s.spread)}`), s.stranded + s.left > 0 ? cell(r.ended, `${s.stranded} / ${s.left}`) : null),
        );
      }),
    ),
  ];
}

function compare(v: View): Node[] {
  const r = t().result;
  const list = apart();
  if (!list.length) return [];
  const others = v.runs.filter((x) => x.model === 'opendrift');
  return [
    h('h3', {}, r.apart),
    h(
      'table',
      { class: 'apart' },
      h('thead', {}, h('tr', {}, h('th', {}, h('span', { class: 'sr' }, r.runs)), h('th', { scope: 'col' }, r.apartEnd), h('th', { scope: 'col' }, r.apartMax))),
      h('tbody', {}, ...list.map((x) => h('tr', {}, h('th', { scope: 'row' }, runLabel(x.a, others)), h('td', {}, km(x.end)), h('td', {}, km(x.max))))),
    ),
    h('p', { class: 'note' }, r.apartNote),
  ];
}

function downloads(v: View): Node[] {
  const r = t().result;
  if (!allowed()) return [h('h3', {}, r.files), ...gate(v.id)];
  const any = shownRuns().length > 0;
  const go = (kind: 'csv' | 'nc', text: string) => button(`dl-${kind}`, files.busy === kind ? '…' : text, () => void download(kind), 'act', { disabled: !any || !!files.busy });
  const tracks = v.job?.bytes?.tracks ?? 0;
  const note = [r.csvHint, any && shownRuns().length > 1 ? r.zipHint : '', v.full ? '' : r.needsAll(size(tracks, state.lang))].filter(Boolean).join(' ');
  return [
    h('h3', {}, r.files),
    h('div', { class: 'actions' }, go('csv', 'CSV'), go('nc', 'NetCDF')),
    h('p', { class: 'note' }, note),
    ...(files.note ? [h('p', { class: files.note === 'made' ? 'note' : 'warn', role: 'status' }, files.note === 'made' ? r.made : r.makeFailed)] : []),
  ];
}

function made(v: View): Node[] {
  const r = t().result;
  const s = v.summary!;
  const lines = Object.entries(s.through).map(([k, x]) => r.through(t().names.source[k as SourceKey] ?? k, at(Date.parse(x))));
  const how = [r.direction(s.spec.sense === -1), r.lasts(spans(s.runs.map((x) => x.hours)))];
  const versions = Object.entries(s.versions).map(([k, x]) => `${t().names.model[k as 'opendrift']} ${x}`);
  return [h('h3', {}, r.dataTitle), h('ul', { class: 'plain' }, ...[...how, ...lines, ...versions, r.generated(at(Date.parse(s.generated)))].map((x) => h('li', {}, x)))];
}

/* ------------------------------------------------------------- panel */

export function resultPanel(): Node[] {
  const d = t();
  const r = d.result;
  const v = view.now;
  if (!v) return [h('p', {}, r.none), button('res-jobs', r.toJobs, () => openPanel('jobs'), 'act solid wide')];
  if (v.phase === 'loading') return [h('p', { role: 'status' }, r.loading)];
  if (v.phase === 'failed') return failure(v);
  if (v.phase === 'locked' || v.phase === 'opening') return lockForm(v);
  if (v.phase === 'pending') {
    const j = v.job!;
    return [
      h('p', { class: 'jname' }, h('b', {}, j.name)),
      h('p', { class: 'note', role: 'status' }, j.state === 'running' ? d.jobs.running(Math.round(j.progress)) : `${d.jobs.queued} · ${j.ahead ? d.jobs.ahead(j.ahead) : d.jobs.next}`),
      progress(j),
      h('p', { class: 'note' }, r.waiting),
    ];
  }
  const s = v.summary!;
  const spec = s.spec;
  const n = spec.points.reduce((x, p) => x + p.n, 0);
  const warnings = cautions(v);
  const expires = v.job ? d.jobs.expires(left(Date.parse(v.job.expires) - now())) : '';
  const link = new URL(`#r=${v.id}`, location.href).href;
  const animate = () => {
    if (isMobile()) openPanel(null);
    play();
  };
  return [
    h('p', { class: 'jname' }, v.job?.locked ? icon(LOCK, 'lock') : null, h('b', {}, s.name)),
    h('p', { class: 'lead-line' }, headline(spec, v.runs)),
    h('p', { class: 'note' }, [d.names.mode[spec.mode], sourceLine(spec, rules.parts), d.count.points(spec.points.length), drifters(n), expires].filter(Boolean).join(' · ')),
    button('animate', `▶ ${r.animate}`, animate, 'act solid wide', { disabled: !shownRuns().length }),
    v.full ? null : h('p', { class: 'note' }, r.leadOnlyNow),
    part(v, 'tracks'),
    h('div', { class: 'cautions' }, h('p', {}, h('b', {}, r.warningsTitle)), h('ul', {}, h('li', {}, r.error), ...warnings.map((x) => h('li', {}, x)))),

    v.runs.length > 1 ? h('h3', {}, r.runs) : null,
    ...(v.runs.length > 1 ? groups(v) : []),
    v.runs.length > 1 || v.runs.length < s.runs.length ? runList(v) : null,
    v.on.size ? null : h('p', { class: 'warn' }, r.noneOn),

    ...colours(v),
    ...(v.full
      ? [h('h3', {}, r.show), seg('lead', r.show, [{ id: 'all', text: r.ensemble }, { id: 'lead', text: r.lead }], (x) => (x === 'lead') === v.leadOnly, (x) => setView({ leadOnly: x === 'lead' }))]
      : []),
    ...flow(v),
    ...stats(v),
    ...compare(v),
    ...downloads(v),
    h('h3', {}, r.share),
    ...copyButton('share', r.share, link),
    v.job?.locked ? h('p', { class: 'note' }, r.shareLocked) : null,
    button('reuse', r.reuse, () => fromSpec(spec, s.name), 'act wide'),
    ...made(v),
  ].filter((x): x is Node => x !== null);
}

export const focusName = (): string => {
  const v = view.now;
  const r = v && runOf(v.focus);
  return r ? runLabel(r, v.runs, v.runs.length === 1) : '';
};

