import type { BodyKey, SourceKey } from '../contract';
import { dict, number, span, utc, weekday, zone, moment, sameZone } from '../i18n';
import { rules } from '../lib/rules';
import { totals } from '../lib/runs';
import { parseCoord } from '../nav/parse';
import { hooks, isMobile, locate, openPanel } from './actions';
import { box, now } from './box';
import { h } from './dom';
import { interpreted } from './fix';
import {
  addPoint, canUndo, cancelSend, chosenSources, edit, editPoints, form, level, limits, nextHour, PASS_MIN, possible, post, removePoint, resetForm,
  setCount, shownName, STEPS, submit, toSpec, troubles, ui, undo, type StepId, type Trouble,
} from './form';
import { serviceNotes } from './notices';
import { button, check, flip, seg, tick } from './parts';
import { invalidate, state } from './state';
import { at, compatText, drifters, km, place, sourceLine, when } from './words';
import { world } from './world';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const t = () => dict(state.lang);
const set = (change: Partial<typeof ui>) => (Object.assign(ui, change), invalidate());

/* ------------------------------------------------------------- cuándo */

const dataEnd = (s: SourceKey): number | null => {
  const last = box.status?.sources[s]?.last;
  return last ? Date.parse(last) : null;
};

function stepWhen(): (Node | null)[] {
  const s = t().sim;
  const mode = seg('mode', s.steps.when, [{ id: 'past', text: t().names.mode.past }, { id: 'forecast', text: t().names.mode.forecast }], (m) => m === form.mode, (m) =>
    edit({ mode: m as typeof form.mode }),
  );
  if (form.mode === 'past') {
    const ends = chosenSources().map(dataEnd).filter((x): x is number => x !== null);
    return [
      mode,
      h('p', { class: 'note' }, s.pastHint),
      h('h4', {}, s.back),
      seg('back', s.back, rules.back.map((x) => ({ id: x, text: span(x, state.lang) })), (x) => form.back.includes(x), (x) => edit({ back: flip(form.back, x, !form.back.includes(x)) })),
      h('p', { class: 'note' }, s.backMany),
      h('h4', {}, s.sense),
      seg('sense', s.sense, [{ id: 1, text: s.forward }, { id: -1, text: s.backward }], (x) => x === form.sense, (x) => edit({ sense: x as 1 | -1 })),
      h('p', { class: 'note' }, form.sense === 1 ? s.forwardHint : s.backwardHint),
      ends.length ? h('p', { class: 'note' }, s.lastData(when(Math.min(...ends)))) : null,
    ];
  }
  const start = Date.parse(form.start ?? nextHour());
  const end = dataEnd('glorys');
  const first = Math.floor((now() - rules.startBackHours * HOUR) / DAY) * DAY;
  const lastDay = end ? Math.floor((end - DAY) / DAY) * DAY : first + 11 * DAY;
  const days: number[] = [];
  for (let d = first; d <= lastDay; d += DAY) days.push(d);
  const day = Math.floor(start / DAY) * DAY;
  if (!days.includes(day)) days.push(day);
  const go = (d: number, hr: number) => edit({ start: new Date(d + hr * HOUR).toISOString().replace('.000Z', 'Z') });
  return [
    mode,
    h('p', { class: 'note' }, s.forecastHint),
    h(
      'div',
      { class: 'pair' },
      h(
        'label',
        { class: 'field' },
        h('span', {}, s.day),
        h(
          'select',
          { 'data-k': 'start-day', value: day, onchange: (e: Event) => go(Number((e.target as HTMLSelectElement).value), new Date(start).getUTCHours()) },
          ...days.map((d) => h('option', { value: d }, weekday(d, state.lang))),
        ),
      ),
      h(
        'label',
        { class: 'field' },
        h('span', {}, s.hour),
        h(
          'select',
          { 'data-k': 'start-hour', value: new Date(start).getUTCHours(), onchange: (e: Event) => go(day, Number((e.target as HTMLSelectElement).value)) },
          ...Array.from({ length: 24 }, (_, k) => h('option', { value: k }, `${String(k).padStart(2, '0')}:00`)),
        ),
      ),
    ),
    sameZone(start) ? null : h('p', { class: 'note', role: 'status' }, s.local(moment(start, state.lang), zone(start))),
    button('start-now', s.now, () => edit({ start: nextHour() })),
    h('h4', {}, s.length),
    seg(
      'hours',
      s.length,
      rules.hours.map((x) => ({ id: x, text: span(x, state.lang), off: end && start + x * HOUR > end ? s.tooLong : undefined })),
      (x) => x === form.hours,
      (x) => edit({ hours: x }),
    ),
    h('p', { class: 'note' }, s.ends(when(start + form.hours * HOUR)), end ? ` ${s.until(at(end))}` : ''),
  ];
}

/* ------------------------------------------------------------- dónde */

function submitText(e: Event): void {
  e.preventDefault();
  const r = parseCoord(ui.text, rules.region);
  ui.assumed = r.ok && r.assumed ? r.p : null;
  ui.textError = r.ok ? null : r.reason;
  if (r.ok) {
    ui.text = '';
    addPoint(r.p);
    hooks.fly(r.p);
  }
  invalidate();
}

function pointRow(i: number): HTMLElement {
  const s = t().sim;
  const p = form.points[i];
  const { perPoint } = limits();
  const land = world.land?.isLand([p.lon, p.lat]);
  const on = ui.selected === i;
  return h(
    'li',
    { class: on ? 'pt on' : 'pt' },
    h('button', { type: 'button', class: 'ptgo', 'data-k': `see-${i}`, 'aria-label': `${s.see(i + 1)}: ${place([p.lon, p.lat])}, ${drifters(p.n)}`, 'aria-expanded': String(on), onclick: () => (hooks.fly([p.lon, p.lat]), set({ selected: i })) }, h('b', {}, String(i + 1)), h('span', {}, place([p.lon, p.lat]), on ? null : h('small', {}, drifters(p.n)))),
    h('button', { type: 'button', class: 'icon', 'data-k': `del-${i}`, 'aria-label': s.remove(i + 1), onclick: () => removePoint(i) }, '×'),
    // la cantidad se cambia en el punto elegido: con veinte puntos la lista sigue siendo corta
    on && h(
      'div',
      { class: 'stepper' },
      h('button', { type: 'button', 'data-k': `less-${i}`, 'aria-label': s.less(i + 1), disabled: p.n <= 1, onclick: () => setCount(i, p.n - (p.n > 10 ? 5 : 1)) }, '−'),
      h('input', { type: 'text', inputmode: 'numeric', value: p.n, 'data-k': `n-${i}`, 'aria-label': s.perPoint(i + 1), onchange: (e: Event) => setCount(i, Number((e.target as HTMLInputElement).value)) }),
      h('button', { type: 'button', 'data-k': `more-${i}`, 'aria-label': s.more(i + 1), disabled: p.n >= perPoint, onclick: () => setCount(i, p.n + (p.n >= 10 ? 5 : 1)) }, '+'),
      h('small', {}, drifters(p.n).replace(/^\S+ /, '')),
    ),
    land ? h('p', { class: 'warn' }, s.onLand) : null,
  );
}

type Doubt = 'none' | 'small' | 'real' | 'custom';
const DOUBTS: Record<Exclude<Doubt, 'custom'>, () => { diffusion: number; noise: number }> = {
  none: () => ({ diffusion: 0, noise: 0 }),
  small: () => ({ diffusion: rules.diffusion.default, noise: 0 }),
  real: () => ({ diffusion: rules.diffusion.default, noise: rules.noise.default }),
};
const doubt = (): Doubt =>
  (Object.keys(DOUBTS) as (keyof typeof DOUBTS)[]).find((k) => DOUBTS[k]().diffusion === form.diffusion && DOUBTS[k]().noise === form.noise) ?? 'custom';

function numberField(key: string, label: string, hint: string, value: number, max: number, done: (v: number) => void): HTMLElement {
  const change = (e: Event) => {
    const v = Number((e.target as HTMLInputElement).value.replace(',', '.'));
    done(Number.isFinite(v) ? Math.min(max, Math.max(0, v)) : value);
  };
  return h(
    'label',
    { class: 'field' },
    h('span', {}, label),
    h('input', { type: 'text', inputmode: 'decimal', value: number(value, state.lang, 3), 'data-k': key, onchange: change }),
    h('small', {}, hint),
  );
}

function stepWhere(): (Node | null)[] {
  const s = t().sim;
  const lim = limits();
  const total = form.points.reduce((x, p) => x + p.n, 0);
  const counts = new Set(form.points.map((p) => p.n));
  const boat = state.fix;
  const fromBoat = () => (boat ? (addPoint([boat.lon, boat.lat]), hooks.fly([boat.lon, boat.lat])) : locate(addPoint));
  const input = h('input', {
    type: 'text',
    'data-k': 'pt-text',
    value: ui.text,
    placeholder: `45°30′S 60°15′${state.lang === 'es' ? 'O' : 'W'}`,
    autocomplete: 'off',
    'aria-invalid': ui.textError ? 'true' : undefined,
    'aria-describedby': ui.textError ? 'pt-error' : undefined,
    oninput: (e: Event) => (ui.text = (e.target as HTMLInputElement).value),
  });
  const kind = doubt();
  return [
    isMobile()
      ? button('placing', s.tapPhone, () => (openPanel(null), set({ placing: true })), 'act solid wide')
      : h('p', { class: 'note' }, s.tapDesk),
    form.points.length
      ? h('ol', { class: 'pts', 'aria-label': t().count.points(form.points.length) }, ...form.points.map((_, i) => pointRow(i)))
      : h('p', { class: ui.tried ? 'warn' : 'note' }, s.noPoints),
    h('p', { class: total > lim.perRun || form.points.length > lim.points ? 'warn' : 'note', role: 'status' }, s.used(form.points.length, lim.points, total, lim.perRun)),
    form.points.length > 1
      ? h(
          'label',
          { class: 'field inline' },
          h('span', {}, s.perPointAll),
          h('input', {
            type: 'text',
            inputmode: 'numeric',
            'data-k': 'n-all',
            value: counts.size === 1 ? form.points[0].n : '',
            placeholder: s.mixed,
            onchange: (e: Event) => setCount(null, Number((e.target as HTMLInputElement).value)),
          }),
        )
      : null,
    h(
      'form',
      { class: 'field', onsubmit: submitText, novalidate: true },
      h('label', {}, h('span', {}, s.coords), h('span', { class: 'joined' }, input, h('button', { class: 'act', type: 'submit', 'data-k': 'pt-add' }, s.add))),
    ),
    ui.textError ? h('p', { class: 'warn', id: 'pt-error', role: 'alert' }, t().boat.parse[ui.textError]) : null,
    ui.assumed ? h('p', { class: 'warn', role: 'status' }, interpreted(ui.assumed)) : null,
    h(
      'div',
      { class: 'actions' },
      button('pt-boat', state.locating ? t().boat.locating : s.fromBoat, fromBoat, 'act', { disabled: state.locating }),
      canUndo() ? button('pt-undo', s.undo, undo) : null,
      form.points.length > 1 ? button('pt-clear', s.clear, () => editPoints([])) : null,
    ),
    state.gpsError ? h('p', { class: 'warn', role: 'alert' }, t().boat.errors[state.gpsError]) : null,

    h('h4', {}, s.radius),
    h(
      'label',
      { class: 'range' },
      h('span', { class: 'sr' }, s.radius),
      h('input', { type: 'range', min: 0, max: rules.radius.max, step: 1, value: form.radius, 'data-k': 'radius', 'aria-valuetext': `${form.radius} km`, oninput: (e: Event) => edit({ radius: Number((e.target as HTMLInputElement).value) }) }),
      h('b', { class: 'num' }, `${form.radius} km`, state.units.dist === 'km' ? null : h('small', {}, ` ${km(form.radius)}`)),
    ),
    h('p', { class: 'note' }, form.points.length && form.points.every((p) => p.n === 1) ? s.radiusOne : s.radiusHint),

    h('h4', {}, s.doubt),
    seg(
      'doubt',
      s.doubt,
      (kind === 'custom' ? (['none', 'small', 'real', 'custom'] as const) : (['none', 'small', 'real'] as const)).map((k) => ({ id: k, text: s.doubts[k] })),
      (k) => k === kind,
      (k) => k !== 'custom' && edit(DOUBTS[k]()),
    ),
    h('p', { class: 'note' }, s.doubtHints[kind]),
    h('button', { type: 'button', class: 'more', 'data-k': 'advanced', 'aria-expanded': String(ui.advanced), onclick: () => set({ advanced: !ui.advanced }) }, s.advanced),
    ui.advanced
      ? numberField('noise', s.noise, s.noiseHint(number(rules.noise.max, state.lang, 2), rules.noise.days), form.noise, rules.noise.max, (noise) => edit({ noise }))
      : null,
    ui.advanced
      ? numberField('diffusion', s.diffusion, s.diffusionHint(number(rules.diffusion.max, state.lang)), form.diffusion, rules.diffusion.max, (diffusion) => edit({ diffusion }))
      : null,
  ];
}

/* ------------------------------------------------------------- qué */

const joinWhy = (list: SourceKey[], body: BodyKey, lv: string): string | undefined => {
  const hit = list.filter((x) => level(x, body) === lv);
  if (!hit.length) return undefined;
  // con una sola corriente elegida sobra decir cuál
  return hit.map((x) => (list.length > 1 ? t().sim.withSource(t().names.source[x], compatText(x, body, lv)) : compatText(x, body, lv))).join(' ');
};

function stepWhat(): (Node | null)[] {
  const s = t().sim;
  const list = chosenSources();
  const on = (b: BodyKey) => form.bodies.includes(b) && possible(b);
  return [
    h('p', { class: 'note' }, s.whatHint),
    h(
      'div',
      { class: 'opts' },
      ...rules.bodies.map((b) =>
        tick({
          key: `body-${b}`,
          on: form.bodies.includes(b),
          text: t().names.body[b],
          hint: s.bodies[b],
          off: possible(b) ? undefined : joinWhy(list, b, 'no'),
          warn: on(b) ? [joinWhy(list, b, 'no'), joinWhy(list, b, 'warn')].filter(Boolean).join(' ') || undefined : undefined,
          set: (v) => edit({ bodies: flip(form.bodies, b, v) }),
        }),
      ),
    ),
    on('svp') && on('w15') ? h('p', { class: 'warn' }, s.sameAsSvp) : null,
    on('carthe') && form.mode === 'forecast' && form.stokes ? h('p', { class: 'note' }, s.cartheWaves) : null,
    on('svp') || on('carthe') ? h('p', { class: 'note' }, s.anchored) : null,
  ];
}

/* ------------------------------------------------------------- corrientes */

function stepCurrents(): (Node | null)[] {
  const s = t().sim;
  const list = rules.modes[form.mode];
  const only = list.length === 1;
  const chosen = chosenSources();
  const out: (Node | null)[] = [];
  for (const id of list) {
    const end = dataEnd(id);
    const on = chosen.includes(id);
    out.push(
      tick({
        key: `src-${id}`,
        on,
        text: t().names.source[id],
        hint: end ? `${s.sources[id]} ${s.dataTo(at(end))}` : s.sources[id],
        fixed: only,
        set: (v) => edit({ sources: { ...form.sources, [form.mode]: flip(form.sources[form.mode], id, v) } }),
      }),
    );
    const parts = rules.parts[id];
    if (!on || !parts.length) continue;
    const forecast = id === 'glorys';
    out.push(
      h(
        'div',
        { class: 'nested' },
        check(`base-${id}`, `${forecast ? s.base : s.geostrophic} · ${s.always}`, true, () => undefined, true),
        ...parts.map((k) => check(`part-${k}`, s.parts[k], form[k], (v) => edit({ [k]: v }))),
        h('p', { class: 'note' }, forecast ? s.glorysParts : form.ekman && form.tide ? s.totalOn : s.totalOff),
      ),
    );
  }
  return out;
}

/* ------------------------------------------------------------- modelo */

function stepModel(): (Node | null)[] {
  const s = t().sim;
  const both = form.models.length > 1;
  return [
    seg(
      'model',
      s.steps.model,
      [...rules.models.map((m) => ({ id: m as string, text: t().names.model[m] })), { id: 'both', text: s.both }],
      (id) => (id === 'both' ? both : !both && form.models[0] === id),
      (id) => edit({ models: id === 'both' ? [...rules.models] : rules.models.filter((m) => m === id) }),
    ),
    h('p', { class: 'note' }, both ? s.models.both : form.models[0] ? s.models[form.models[0]] : ''),
  ];
}

/* ------------------------------------------------------------- nombre y acceso */

function stepSend(): (Node | null)[] {
  const s = t().sim;
  return [
    h(
      'label',
      { class: 'field' },
      h('span', {}, s.name),
      h('input', {
        type: 'text',
        maxlength: 60,
        autocomplete: 'off',
        value: shownName(),
        'data-k': 'name',
        oninput: (e: Event) => edit({ name: (e.target as HTMLInputElement).value, named: true }),
      }),
      h('small', {}, s.nameHint),
    ),
    h('h4', {}, s.access),
    seg('access', s.access, [{ id: 'open', text: s.open }, { id: 'locked', text: s.locked }], (x) => (x === 'locked') === ui.locked, (x) => set({ locked: x === 'locked' })),
    h('p', { class: 'note' }, ui.locked ? s.lockedHint : s.openHint),
    ui.locked
      ? h(
          'label',
          { class: 'field' },
          h('span', {}, s.pass),
          h(
            'span',
            { class: 'joined' },
            h('input', {
              type: ui.showPass ? 'text' : 'password',
              autocomplete: 'new-password',
              value: ui.pass,
              'data-k': 'pass',
              oninput: (e: Event) => set({ pass: (e.target as HTMLInputElement).value }),
            }),
            button('pass-show', ui.showPass ? s.passHide : s.passShow, () => set({ showPass: !ui.showPass })),
          ),
          ui.pass && [...ui.pass].length < PASS_MIN ? h('small', { class: 'warn' }, s.passShort(PASS_MIN)) : null,
        )
      : null,
  ];
}

/* ------------------------------------------------------------- armado */

const BODY: Record<StepId, () => (Node | null)[]> = { when: stepWhen, where: stepWhere, what: stepWhat, currents: stepCurrents, model: stepModel, send: stepSend };

/** Lo elegido en cada paso, en un renglón. */
function gist(id: StepId): string {
  const s = t().sim;
  const spec = toSpec();
  switch (id) {
    case 'when':
      return form.mode === 'past'
        ? `${spec.back.map((x) => span(x, state.lang)).join(', ')} · ${(form.sense === 1 ? s.forward : s.backward).toLowerCase()}`
        : `${utc(Date.parse(spec.start!), state.lang)} · ${span(form.hours, state.lang)}`;
    case 'where':
      return `${t().count.points(form.points.length)} · ${drifters(totals(spec).drifters)}`;
    case 'what':
      return spec.bodies.map((b) => t().names.body[b]).join(', ');
    case 'currents':
      return sourceLine(spec, rules.parts);
    case 'model':
      return spec.models.map((m) => t().names.model[m]).join(', ');
    case 'send':
      return `${shownName()} · ${(ui.locked ? s.locked : s.open).toLowerCase()}`;
  }
}

export function problemText(p: Trouble): string {
  const x = t().sim.problems;
  const spec = toSpec();
  const points = Math.max(1, form.points.length);
  const { runs } = totals(spec);
  const max = p.max ?? 0;
  switch (p.code) {
    case 'name': return x.name(max);
    case 'tooManyPoints': return x.tooManyPoints(max);
    case 'outside': return x.outside((p.at ?? 0) + 1);
    case 'perPoint': return x.perPoint((p.at ?? 0) + 1, max);
    case 'perRun': return x.perRun(max, Math.floor(max / points));
    case 'radius': return x.radius(max);
    case 'diffusion': return x.diffusion(number(max, state.lang));
    case 'noise': return x.noise(number(max, state.lang, 2));
    case 'tooManyRuns': return x.tooManyRuns(runs, max);
    case 'tooManyTracks': return x.tooManyTracks(number(max, state.lang), Math.floor(max / Math.max(1, runs) / points));
    case 'startEarly': return x.startEarly(max);
    case 'beyond': return x.beyond(max);
    case 'noData': return x.noData(t().names.source[spec.sources[p.at ?? 0] ?? 'glorys'], max);
    case 'pass': return x.pass(max);
    case 'noPoints': case 'noSources': case 'noBodies': case 'noModels': case 'noRuns': case 'noBack': case 'hours': case 'start': case 'startLate': case 'full': case 'daily':
      return x[p.code];
    default: return x.spec;
  }
}

/** Lo que falta por ser un pedido nuevo no se marca como error hasta que se intenta enviar. */
const LATER = new Set(['noPoints', 'pass']);

export function simPanel(): Node[] {
  const s = t().sim;
  const bad = troubles();
  const locked = post.phase === 'busy' || post.phase === 'waiting';
  const steps = STEPS.map((id, i) => {
    const open = ui.step === id;
    const wrong = bad.filter((p) => p.step === id && p.code !== 'full' && p.code !== 'daily');
    const loud = wrong.filter((p) => ui.tried || !LATER.has(p.code));
    const next = STEPS[i + 1];
    return h(
      'li',
      { class: `step${open ? ' open' : ''}${loud.length ? ' bad' : ''}` },
      h(
        'h3',
        {},
        h(
          'button',
          { type: 'button', 'data-k': `step-${id}`, 'aria-expanded': String(open), onclick: () => set({ step: open ? null : id }) },
          h('span', { class: 'n' }, String(i + 1)),
          h('span', { class: 'q' }, s.steps[id]),
          open ? null : h('span', { class: wrong.length ? 'gist warn' : 'gist' }, id === 'where' && !form.points.length ? s.missing : gist(id) || s.missing),
        ),
      ),
      open
        ? h(
            'div',
            { class: 'stepbody', 'data-k': `body-${id}` },
            ...BODY[id]().filter((n): n is Node => n !== null),
            ...loud.map((p) => h('p', { class: 'warn', role: 'alert' }, problemText(p))),
            next ? button(`next-${id}`, `${s.next}: ${s.steps[next]}`, () => set({ step: next })) : null,
          )
        : null,
    );
  });
  return [
    ...serviceNotes(),
    ui.note ? h('p', { class: 'warn', role: 'status' }, ui.note) : h('p', { class: 'note' }, s.intro),
    h('ol', { class: 'steps', inert: locked }, ...steps),
    button('reset', s.reset, resetForm, 'more', { disabled: locked }),
  ];
}

/** Resumen y envío, siempre a la vista bajo el formulario. */
export function simFoot(): Node[] {
  const s = t().sim;
  const spec = toSpec();
  const lim = limits();
  const { drifters: d, runs, tracks } = totals(spec);
  const over = tracks > lim.tracks || runs > lim.runs || d > lim.perRun;
  const bad = troubles(spec);
  const cut = bad.find((p) => p.code === 'perRun' || p.code === 'tooManyRuns' || p.code === 'tooManyTracks');
  const bar = h('div', { class: over ? 'gauge over' : 'gauge', 'aria-hidden': 'true' }, h('i', {}));
  (bar.firstChild as HTMLElement).style.setProperty('width', `${Math.min(100, (100 * tracks) / lim.tracks)}%`);

  if (post.phase === 'waiting') {
    return [
      h('p', { class: 'warn', role: 'status' }, post.code === 'unavailable' ? s.errors.unavailable : s.waiting),
      button('send-cancel', t().cancel, cancelSend, 'act wide'),
    ];
  }
  const fix = ui.tried && !cut ? bad[0] : null;
  return [
    h('p', { class: 'sum', role: 'status' }, h('b', {}, d ? s.totalLine(t().count.runs(runs), drifters(d)) : s.noPoints), h('span', {}, s.totalOf(number(tracks, state.lang), number(lim.tracks, state.lang)))),
    bar,
    cut ? h('p', { class: 'warn', role: 'alert' }, problemText(cut)) : null,
    fix
      ? h('p', { class: 'warn', role: 'alert' }, `${s.fix} `, button('fix', problemText(fix), () => set({ step: fix.step }), 'link'))
      : null,
    post.phase === 'failed' && post.code && post.code !== 'network' ? h('p', { class: 'warn', role: 'alert' }, s.errors[post.code]) : null,
    // sin puntos no hay nada que enviar: el botón lleva a marcarlos
    !form.points.length && ui.step !== 'where'
      ? button('to-where', `${s.next}: ${s.steps.where}`, () => set({ step: 'where' }), 'act solid wide')
      : button('submit', post.phase === 'busy' ? s.sending : s.submit, () => void submit(), 'act solid wide', { disabled: post.phase === 'busy' || !form.points.length }),
  ].filter((n): n is HTMLElement => n !== null);
}
