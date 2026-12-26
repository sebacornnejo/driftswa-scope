import type { BodyKey, Job, LngLat, Mode, ModelKey, NewJob, ReleasePoint, SourceKey, Spec } from '../contract';
import { ApiFail } from '../lib/api';
import { makeLock, newOwner } from '../lib/crypto';
import * as mine from '../lib/mine';
import { rules } from '../lib/rules';
import { check, type Problem } from '../lib/validate';
import { dict, moment } from '../i18n';
import { openPanel } from './actions';
import { api, box, include, now, refresh } from './box';
import { invalidate, state, type ParseError } from './state';

/** El pedido que se está armando. Guarda lo elegido en los dos modos para no perderlo al ir y volver. */
export interface Form {
  name: string;
  /** la persona escribió el nombre: si no, se propone uno */
  named: boolean;
  mode: Mode;
  points: ReleasePoint[];
  /** cantidad con la que nace un punto nuevo */
  n: number;
  radius: number;
  diffusion: number;
  noise: number;
  back: number[];
  sense: 1 | -1;
  start: string | null;
  hours: number;
  sources: Record<Mode, SourceKey[]>;
  ekman: boolean;
  tide: boolean;
  stokes: boolean;
  bodies: BodyKey[];
  models: ModelKey[];
}

export type StepId = 'when' | 'where' | 'what' | 'currents' | 'model' | 'send';
export const STEPS: StepId[] = ['when', 'where', 'what', 'currents', 'model', 'send'];

const HOUR = 3_600_000;
export const PASS_MIN = 8;

const iso = (t: number) => new Date(t).toISOString().replace('.000Z', 'Z');
export const nextHour = (): string => iso(Math.ceil(now() / HOUR) * HOUR);

function blank(): Form {
  return {
    name: '',
    named: false,
    mode: 'past',
    points: [],
    n: 20,
    radius: rules.radius.default,
    diffusion: rules.diffusion.default,
    noise: rules.noise.default,
    back: [72],
    sense: 1,
    start: null,
    hours: 72,
    sources: { past: ['globcurrent'], forecast: [...rules.modes.forecast] },
    ekman: true,
    tide: true,
    stokes: true,
    bodies: ['w0'],
    models: ['opendrift'],
  };
}

const known = <T>(list: unknown, all: readonly T[], or: T[]): T[] => (Array.isArray(list) ? all.filter((x) => list.includes(x)) : or);
const within = (x: unknown, max: number, or: number) => (typeof x === 'number' && x >= 0 && x <= max ? x : or);

/** Un borrador puede venir de una versión anterior de la web: se toma lo que se entiende. */
function revive(raw: Partial<Form> | null): Form {
  const f = blank();
  if (!raw || typeof raw !== 'object') return f;
  const points = Array.isArray(raw.points) ? raw.points.filter((p) => p && Number.isFinite(p.lon) && Number.isFinite(p.lat) && Number.isInteger(p.n)) : [];
  return {
    ...f,
    name: typeof raw.name === 'string' ? raw.name.slice(0, 60) : '',
    named: raw.named === true,
    mode: raw.mode === 'forecast' ? 'forecast' : 'past',
    points: points.slice(0, rules.limits.points),
    n: Number.isInteger(raw.n) ? Math.min(rules.limits.perPoint, Math.max(1, raw.n!)) : f.n,
    radius: within(raw.radius, rules.radius.max, f.radius),
    diffusion: within(raw.diffusion, rules.diffusion.max, f.diffusion),
    noise: within(raw.noise, rules.noise.max, f.noise),
    back: known(raw.back, rules.back, f.back),
    sense: raw.sense === -1 ? -1 : 1,
    // un lanzamiento que ya quedó muy atrás no sirve
    start: typeof raw.start === 'string' && Date.parse(raw.start) > Date.now() - rules.startBackHours * HOUR ? raw.start : null,
    hours: rules.hours.includes(raw.hours!) ? raw.hours! : f.hours,
    sources: { past: known(raw.sources?.past, rules.modes.past, f.sources.past), forecast: f.sources.forecast },
    ekman: raw.ekman !== false,
    tide: raw.tide !== false,
    stokes: raw.stokes !== false,
    bodies: known(raw.bodies, rules.bodies, f.bodies),
    models: known(raw.models, rules.models, f.models),
  };
}

export const form: Form = revive(mine.draft.get<Partial<Form>>());

/** Lo que rodea al formulario y no se guarda. La contraseña vive solo aquí, en memoria. */
export const ui = {
  step: 'when' as StepId | null,
  selected: null as number | null,
  /** en el teléfono, marcar puntos con la hoja escondida */
  placing: false,
  text: '',
  textError: null as ParseError | null,
  assumed: null as LngLat | null,
  advanced: false,
  locked: false,
  pass: '',
  showPass: false,
  /** ya se intentó enviar: se muestran todos los problemas */
  tried: false,
  note: '',
};

let past: ReleasePoint[][] = [];

/** Cambia el pedido y guarda el borrador. */
export function edit(change: Partial<Form>): void {
  Object.assign(form, change);
  ui.note = '';
  mine.draft.set(form);
  invalidate();
}

export function resetForm(): void {
  Object.assign(form, blank());
  Object.assign(ui, { step: 'when', selected: null, text: '', textError: null, assumed: null, locked: false, pass: '', tried: false, note: '' });
  past = [];
  mine.draft.set(null);
  invalidate();
}

/* ------------------------------------------------------------- puntos */

export const canUndo = (): boolean => past.length > 0;

export function editPoints(points: ReleasePoint[], remember = true): void {
  if (remember) {
    past.push(form.points);
    if (past.length > 50) past.shift();
  }
  edit({ points });
}

const round = (x: number) => Math.round(x * 1e5) / 1e5;

export function addPoint([lon, lat]: LngLat): void {
  if (form.points.length >= limits().points) {
    ui.tried = true;
    ui.note = dict(state.lang).sim.problems.tooManyPoints(limits().points);
    invalidate();
    return;
  }
  // con muchos puntos la cantidad de siempre pasaría el máximo: se achica sola la del nuevo
  const used = form.points.reduce((s, p) => s + p.n, 0);
  const n = Math.max(1, Math.min(form.n, limits().perRun - used));
  editPoints([...form.points, { lon: round(lon), lat: round(lat), n }]);
  ui.selected = form.points.length - 1;
}

/** Suma un punto y muestra el paso donde se edita. */
export function dropAt(p: LngLat): void {
  addPoint(p);
  ui.step = 'where';
  openPanel('sim', false);
}

export function movePoint(i: number, [lon, lat]: LngLat, first: boolean): void {
  editPoints(form.points.map((p, k) => (k === i ? { ...p, lon: round(lon), lat: round(lat) } : p)), first);
}

export function removePoint(i: number): void {
  editPoints(form.points.filter((_, k) => k !== i));
  ui.selected = null;
}

export function setCount(i: number | null, n: number): void {
  const v = Math.min(limits().perPoint, Math.max(1, Math.round(n) || 1));
  form.n = v;
  editPoints(form.points.map((p, k) => (i === null || k === i ? { ...p, n: v } : p)), false);
}

export function undo(): void {
  const last = past.pop();
  if (!last) return;
  ui.selected = null;
  edit({ points: last });
}

/* ------------------------------------------------------------- pedido */

export const limits = () => box.status?.limits ?? rules.limits;

export const level = (source: SourceKey, body: BodyKey): string => rules.compat[source]?.[body] ?? 'ok';
export const chosenSources = (): SourceKey[] => rules.modes[form.mode].filter((s) => form.sources[form.mode].includes(s));
/** se puede calcular con alguna de las corrientes elegidas */
export const possible = (body: BodyKey): boolean => {
  const list = chosenSources();
  return !list.length || list.some((s) => level(s, body) !== 'no');
};

/** Qué componentes aplican según las corrientes elegidas. */
const part = (key: 'ekman' | 'tide' | 'stokes') => form[key] && chosenSources().some((s) => rules.parts[s].includes(key));

export function toSpec(): Spec {
  const isPast = form.mode === 'past';
  return {
    v: 1,
    mode: form.mode,
    points: form.points,
    radius: form.radius,
    diffusion: form.diffusion,
    noise: form.noise,
    back: isPast ? [...form.back].sort((a, b) => a - b) : [],
    sense: isPast ? form.sense : 1,
    start: isPast ? null : (form.start ?? nextHour()),
    hours: isPast ? 0 : form.hours,
    sources: chosenSources(),
    ekman: part('ekman'),
    tide: part('tide'),
    stokes: part('stokes'),
    bodies: rules.bodies.filter((b) => form.bodies.includes(b) && possible(b)),
    models: rules.models.filter((m) => form.models.includes(m)),
  };
}

/** Carga en el formulario un pedido ya hecho. */
export function fromSpec(s: Spec, name: string): void {
  Object.assign(
    form,
    revive({
      ...form,
      mode: s.mode,
      points: s.points,
      n: s.points[0]?.n ?? form.n,
      radius: s.radius,
      diffusion: s.diffusion,
      noise: s.noise,
      back: s.back.length ? s.back : form.back,
      sense: s.sense,
      start: s.start,
      hours: s.hours || form.hours,
      sources: { ...form.sources, [s.mode]: s.sources },
      ekman: s.sources.includes('globcurrent') ? s.ekman : form.ekman,
      tide: s.sources.some((x) => rules.parts[x].includes('tide')) ? s.tide : form.tide,
      stokes: s.mode === 'forecast' ? s.stokes : form.stokes,
      bodies: s.bodies,
      models: s.models,
      name: '',
      named: false,
    }),
  );
  past = [];
  edit({});
  ui.step = 'when';
  ui.selected = null;
  ui.note = dict(state.lang).sim.based(name);
  openPanel('sim');
}

export const shownName = (): string => (form.named ? form.name : dict(state.lang).sim.autoName(moment(now(), state.lang)));

export interface Trouble {
  step: StepId;
  code: Problem['code'] | 'pass';
  at?: number;
  max?: number;
}

const WHERE: Partial<Record<Problem['code'], StepId>> = {
  name: 'send',
  noPoints: 'where', tooManyPoints: 'where', outside: 'where', perPoint: 'where', perRun: 'where', radius: 'where', diffusion: 'where', noise: 'where',
  noSources: 'currents', sources: 'currents', flags: 'currents', noData: 'currents',
  noBodies: 'what', bodies: 'what', noRuns: 'what', tooManyRuns: 'when', tooManyTracks: 'where',
  noModels: 'model', models: 'model',
  full: 'send', daily: 'send',
};

export function troubles(spec = toSpec()): Trouble[] {
  const out: Trouble[] = check(shownName(), spec, box.status, now()).map((p) => ({ ...p, step: WHERE[p.code] ?? 'when' }));
  if (ui.locked && [...ui.pass].length < PASS_MIN) out.push({ step: 'send', code: 'pass', max: PASS_MIN });
  return out;
}

/* ------------------------------------------------------------- envío */

export const post = {
  phase: 'idle' as 'idle' | 'busy' | 'waiting' | 'failed',
  code: null as ApiFail['code'] | null,
  /** último pedido enviado desde esta pestaña */
  sent: null as string | null,
};

let outbox: { job: NewJob; secret: string; pass: string } | null = null;

export async function submit(): Promise<void> {
  const list = troubles();
  if (list.length) {
    ui.tried = true;
    ui.step = list[0].step;
    invalidate();
    return;
  }
  if (!api || post.phase === 'busy') return;
  post.phase = 'busy';
  post.code = null;
  invalidate();
  const pass = ui.locked ? ui.pass : '';
  const owner = await newOwner();
  outbox = {
    job: { name: shownName().trim(), spec: toSpec(), owner: owner.hash, ...(pass ? { lock: await makeLock(pass) } : {}) },
    secret: owner.secret,
    pass,
  };
  await attempt();
}

async function attempt(): Promise<void> {
  const mail = outbox;
  if (!mail || !api) return;
  post.phase = 'busy';
  invalidate();
  let job: Job;
  try {
    // el buzón reconoce el mismo dueño: repetir el envío no duplica el pedido
    job = await api.submit(mail.job);
  } catch (e) {
    if (outbox !== mail) return;
    const code = e instanceof ApiFail ? e.code : 'network';
    post.code = code;
    post.phase = code === 'network' || code === 'unavailable' ? 'waiting' : 'failed';
    if (post.phase === 'failed') outbox = null;
    if (code === 'full' || code === 'daily') void refresh();
    invalidate();
    return;
  }
  mine.add({ id: job.id, name: job.name, secret: mail.secret, created: job.created, locked: job.locked });
  if (mail.pass) mine.pass.set(job.id, mail.pass);
  if (outbox !== mail) return;
  outbox = null;
  Object.assign(post, { phase: 'idle', code: null, sent: job.id });
  Object.assign(ui, { tried: false, locked: false, pass: '', step: 'when', placing: false });
  edit({ name: '', named: false });
  include(job);
  openPanel('jobs');
}

export function cancelSend(): void {
  outbox = null;
  post.phase = 'idle';
  invalidate();
}

export function startOutbox(): void {
  const again = () => {
    if (post.phase === 'waiting' && navigator.onLine) void attempt();
  };
  addEventListener('online', again);
  setInterval(again, 30_000);
}
