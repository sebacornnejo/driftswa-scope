import type { ColorBy, FailCode, Field, Job, MapRun, PartKey, RunSummary, Summary, Tracks, TrackStyle } from '../contract';
import { hues, palettes } from '../config/palettes';
import { ApiFail } from '../lib/api';
import { openLock, unseal, WrongPass } from '../lib/crypto';
import * as mine from '../lib/mine';
import { decodeFields, decodeSummary, decodeTracks, leadTracks, speedAt } from '../lib/result';
import { metres } from '../nav/geodesy';
import { verify } from './access';
import { hooks, openPanel } from './actions';
import { api, box, waiting } from './box';
import { invalidate, state } from './state';
import { resetClock } from './time';

/** El resultado que se está mirando: qué se bajó, qué está prendido y cómo se pinta. */

type Stage = 'idle' | 'busy' | 'failed';
interface Part {
  stage: Stage;
  got: number;
}

export interface View {
  id: string;
  phase: 'loading' | 'pending' | 'locked' | 'opening' | 'ready' | 'failed';
  error: 'gone' | 'network' | 'broken' | 'insecure' | FailCode | null;
  job: Job | null;
  /** la última contraseña no era */
  wrong: boolean;
  pass: string;
  summary: Summary | null;
  runs: RunSummary[];
  colors: Map<string, string>;
  lead: Map<string, Tracks>;
  full: Map<string, Tracks> | null;
  fields: Field[] | null;
  parts: Record<'tracks' | 'fields', Part>;
  /** simulaciones prendidas */
  on: Set<string>;
  /** simulación cuya corriente media se muestra */
  focus: string;
  by: ColorBy;
  leadOnly: boolean;
  flow: boolean;
  /** m/s, tope de la escala de velocidad */
  top: number;
}

export const view = {
  now: null as View | null,
  /** el encuadre sigue al resultado hasta que la persona mueve el mapa */
  framed: true,
};

const AUTO_BYTES = 150_000;

function thrifty(): boolean {
  const c = (navigator as { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  return !!c?.saveData || /2g/.test(c?.effectiveType ?? '');
}

/* clave y resumen cifrado del pedido abierto: probar otra contraseña no vuelve a bajar nada */
let key: CryptoKey | null = null;
let sealed: Promise<Uint8Array> | null = null;

export function closeResult(): void {
  view.now = null;
  waiting.id = null;
  key = null;
  sealed = null;
  state.hit = null;
  resetClock();
  invalidate();
}

export function openResult(id: string): void {
  box.news = box.news.filter((n) => n.id !== id);
  if (view.now?.id === id && view.now.phase !== 'failed') {
    if (state.panel !== 'result') openPanel('result');
    return;
  }
  closeResult();
  view.now = {
    id,
    phase: 'loading',
    error: null,
    job: null,
    wrong: false,
    pass: '',
    summary: null,
    runs: [],
    colors: new Map(),
    lead: new Map(),
    full: null,
    fields: null,
    parts: { tracks: { stage: 'idle', got: 0 }, fields: { stage: 'idle', got: 0 } },
    on: new Set(),
    focus: '',
    by: 'age',
    leadOnly: false,
    flow: true,
    top: 1,
  };
  openPanel('result');
  void verify();
  void start(view.now);
}

const current = (v: View): boolean => view.now === v;

function fail(v: View, e: unknown): void {
  if (!current(v)) return;
  v.phase = 'failed';
  v.error = e instanceof ApiFail ? (e.code === 'gone' ? 'gone' : 'network') : 'broken';
  console.warn(e);
  invalidate();
}

async function start(v: View): Promise<void> {
  if (!api) return fail(v, new ApiFail('network'));
  try {
    const listed = box.jobs?.find((j) => j.id === v.id && j.state === 'ready');
    await enter(v, listed ?? (await api.job(v.id)));
  } catch (e) {
    fail(v, e);
  }
}

async function enter(v: View, job: Job): Promise<void> {
  if (!current(v) || !api) return;
  v.job = job;
  waiting.id = null;
  if (job.state === 'failed') {
    v.phase = 'failed';
    v.error = job.fail ?? 'internal';
  } else if (job.state !== 'ready') {
    v.phase = 'pending';
    waiting.id = v.id;
  } else if (job.locked) {
    if (!globalThis.crypto?.subtle) {
      v.phase = 'failed';
      v.error = 'insecure';
      return invalidate();
    }
    sealed = api.part(v.id, 'summary');
    sealed.catch(() => undefined);
    const known = mine.pass.get(v.id);
    v.phase = 'locked';
    if (known) return unlock(known);
  } else {
    show(v, decodeSummary(await api.part(v.id, 'summary')));
  }
  invalidate();
}

/** Un pedido en espera avanza con cada lectura de la lista. */
export function followPending(): void {
  const v = view.now;
  if (v?.phase !== 'pending') return;
  const job = box.jobs?.find((j) => j.id === v.id);
  if (job) enter(v, job).catch((e) => fail(v, e));
  else if (!box.failed) void start(v);
}

export async function unlock(pass: string): Promise<void> {
  const v = view.now;
  if (!v?.job?.salt || !api || !pass) return;
  v.phase = 'opening';
  v.wrong = false;
  invalidate();
  try {
    const [k, raw] = await Promise.all([openLock(pass, v.job.salt), (sealed ??= api.part(v.id, 'summary'))]);
    const summary = decodeSummary(await unseal(k, v.id, 'summary', raw));
    if (!current(v)) return;
    key = k;
    v.pass = '';
    mine.pass.set(v.id, pass);
    show(v, summary);
  } catch (e) {
    if (!current(v)) return;
    if (e instanceof WrongPass) {
      v.phase = 'locked';
      v.wrong = true;
      mine.pass.set(v.id, null);
      invalidate();
      return;
    }
    sealed = null;
    fail(v, e);
  }
}

export function retryResult(): void {
  const v = view.now;
  if (!v) return;
  view.now = null;
  openResult(v.id);
}

/* ------------------------------------------------------------- color */

function mix(hex: string, to: number, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const c = [n >> 16, (n >> 8) & 255, n & 255].map((x) => Math.round(x + (to - x) * k));
  return `#${c.map((x) => x.toString(16).padStart(2, '0')).join('')}`;
}

/**
 * Un color por simulación, fijo aunque se apaguen otras. Hasta ocho, un tono cada una; con más,
 * el tono dice la corriente y el cuerpo, y la claridad separa plazos y modelos.
 */
function family(runs: RunSummary[]): (r: RunSummary) => string {
  const pair = (r: RunSummary) => `${r.source}.${r.body}`;
  return new Set(runs.map(pair)).size > 1 ? pair : (r) => String(r.hours);
}

function paint(runs: RunSummary[]): Map<string, string> {
  if (runs.length <= hues.length) return new Map(runs.map((r, i) => [r.id, hues[i]]));
  const group = family(runs);
  const names = [...new Set(runs.map(group))];
  const out = new Map<string, string>();
  names.forEach((name, g) => {
    const mates = runs.filter((r) => group(r) === name);
    mates.forEach((r, i) => {
      const k = mates.length > 1 ? i / (mates.length - 1) : 0;
      const hue = hues[g % hues.length];
      out.set(r.id, k < 0.5 ? mix(hue, 255, 0.5 * (1 - 2 * k)) : mix(hue, 0, 0.35 * (2 * k - 1)));
    });
  });
  return out;
}

/** Un tono por familia, para la leyenda; null si cada simulación tiene el suyo. */
export function families(): { color: string; run: RunSummary }[] | null {
  const runs = view.now?.runs ?? [];
  if (runs.length <= hues.length) return null;
  const group = family(runs);
  const on = new Set(shownRuns().map(group));
  return [...new Set(runs.map(group))].map((name, g) => ({ name, color: hues[g % hues.length], run: runs.find((r) => group(r) === name)! })).filter((x) => on.has(x.name));
}

/** Tope redondo de la escala: deja afuera solo los picos. */
function topSpeed(v: View): number {
  const all: number[] = [];
  for (const r of v.runs) {
    const t = v.lead.get(r.id);
    if (!t) continue;
    for (let i = 0; i < t.n; i++) for (let k = 1; k <= t.end[i]; k++) all.push(speedAt(t, r.step * 1000, i, k));
  }
  all.sort((a, b) => a - b);
  const high = all[Math.floor(all.length * 0.98)] ?? 1;
  return Math.max(0.25, Math.ceil(high * 4) / 4);
}

/* ------------------------------------------------------------- mostrar */

function show(v: View, s: Summary): void {
  if (!current(v)) return;
  v.summary = s;
  v.runs = s.runs.filter((r) => r.ok);
  v.lead = leadTracks(s);
  v.colors = paint(v.runs);
  v.on = new Set(v.runs.map((r) => r.id));
  v.focus = v.runs[0]?.id ?? '';
  v.by = v.runs.length > 1 ? 'run' : 'age';
  v.top = topSpeed(v);
  v.phase = 'ready';
  view.framed = true;
  resetClock();
  invalidate();
  // el encuadre espera a que la hoja y el pie tengan su tamaño
  setTimeout(() => current(v) && view.framed && frame(), 60);
  const b = v.job?.bytes;
  if (b && b.tracks + b.fields < AUTO_BYTES && !thrifty()) {
    void fetchPart('tracks');
    void fetchPart('fields');
  }
}

export function frame(): void {
  const v = view.now;
  if (!v?.summary) return;
  let box: [number, number, number, number] | null = null;
  for (const r of shownRuns()) {
    const t = tracksOf(r.id)!;
    for (let i = 0; i < t.lon.length; i++) {
      const x = t.lon[i];
      const y = t.lat[i];
      box = box ? [Math.min(box[0], x), Math.min(box[1], y), Math.max(box[2], x), Math.max(box[3], y)] : [x, y, x, y];
    }
  }
  if (!box) return;
  const [w, s, e, n] = box;
  // un lance que casi no se movió no necesita el zoom máximo
  const dx = Math.max(0.12, (e - w) * 0.12);
  const dy = Math.max(0.08, (n - s) * 0.12);
  hooks.frame([w - dx, s - dy, e + dx, n + dy]);
}

async function bytes(v: View, part: PartKey, onBytes: (n: number) => void): Promise<Uint8Array> {
  const raw = await api!.part(v.id, part, onBytes);
  return v.job?.locked && key ? unseal(key, v.id, part, raw) : raw;
}

let last = 0;
const running = new Map<string, Promise<boolean>>();

/** Baja el conjunto completo o la corriente media. true si quedó disponible. */
export function fetchPart(part: 'tracks' | 'fields'): Promise<boolean> {
  const v = view.now;
  if (!v?.summary || !api) return Promise.resolve(false);
  if (part === 'tracks' ? v.full : v.fields) return Promise.resolve(true);
  const id = `${v.id}/${part}`;
  const old = running.get(id);
  if (old) return old;
  const p = v.parts[part];
  p.stage = 'busy';
  p.got = 0;
  invalidate();
  const job = (async () => {
    try {
      const raw = await bytes(v, part, (n) => {
        p.got = n;
        if (Date.now() - last > 150) {
          last = Date.now();
          invalidate();
        }
      });
      if (part === 'tracks') {
        const full = decodeTracks(raw);
        if (current(v)) translateHit(v, full);
        v.full = full;
        if (current(v) && view.framed) setTimeout(frame, 60);
      } else v.fields = decodeFields(raw);
      p.stage = 'idle';
      return true;
    } catch (e) {
      console.warn(e);
      p.stage = 'failed';
      return false;
    } finally {
      running.delete(id);
      invalidate();
    }
  })();
  running.set(id, job);
  return job;
}

/** El derivador elegido entre los centrales tiene otro número en el conjunto completo. */
function translateHit(v: View, full: Map<string, Tracks>): void {
  const hit = state.hit;
  if (!hit || v.full) return;
  const i = full.get(hit.run)?.point.indexOf(hit.drifter) ?? -1;
  state.hit = i < 0 ? null : { ...hit, drifter: i };
}

/* ------------------------------------------------------------- consultas */

export const tracksOf = (id: string): Tracks | undefined => view.now?.full?.get(id) ?? view.now?.lead.get(id);
export const runOf = (id: string): RunSummary | undefined => view.now?.runs.find((r) => r.id === id);
export const shownRuns = (): RunSummary[] => view.now?.runs.filter((r) => view.now!.on.has(r.id) && tracksOf(r.id)) ?? [];
export const t0 = (r: RunSummary): number => Date.parse(r.start);
export const dt = (r: RunSummary): number => r.step * 1000 * r.sense;

export function mapRuns(): MapRun[] {
  return shownRuns().map((r) => ({ id: r.id, tracks: tracksOf(r.id)!, t0: t0(r), dt: dt(r), color: view.now!.colors.get(r.id)! }));
}

export const longest = (): number => Math.max(24, ...(view.now?.runs.map((r) => ((r.nt - 1) * r.step) / 3600) ?? []));

export function trackStyle(): TrackStyle {
  const v = view.now;
  const lines = shownRuns().reduce((s, r) => s + (v?.leadOnly ? r.lead.length : tracksOf(r.id)!.n), 0);
  const few = lines <= 60;
  return {
    by: v?.by ?? 'age',
    palette: v?.by === 'point' ? [...hues] : [...palettes[state.palette].colors],
    range: v?.by === 'speed' ? [0, v.top] : [0, longest()],
    width: few ? 2.2 : lines <= 600 ? 1.6 : 1.2,
    opacity: few ? 0.95 : lines <= 600 ? 0.8 : lines <= 1500 ? 0.65 : 0.5,
    leadOnly: v?.leadOnly ?? false,
  };
}

/** Corriente media de la simulación elegida; null si está apagada o no se bajó. */
export function meanFlow(): Field | null {
  const v = view.now;
  if (!v?.flow || !v.fields) return null;
  const r = runOf(v.focus);
  return (r && v.fields[r.field]) ?? null;
}

/** Distancia entre los derivadores centrales de los dos modelos, en km. */
export interface Apart {
  a: RunSummary;
  end: number;
  max: number;
}

const compared = new WeakMap<Summary, Apart[]>();
export function apart(): Apart[] {
  const v = view.now;
  if (!v?.summary) return [];
  const done = compared.get(v.summary);
  if (done) return done;
  const out: Apart[] = [];
  for (const a of v.runs.filter((r) => r.model === 'opendrift')) {
    const b = v.runs.find((r) => r.model === 'parcels' && r.source === a.source && r.body === a.body && r.hours === a.hours);
    const x = v.lead.get(a.id);
    const y = b && v.lead.get(b.id);
    if (!x || !y) continue;
    const mean = (k: number) => {
      let sum = 0;
      for (let i = 0; i < x.n; i++) sum += metres([x.lon[i * x.nt + k], x.lat[i * x.nt + k]], [y.lon[i * y.nt + k], y.lat[i * y.nt + k]]);
      return sum / x.n / 1000;
    };
    const nt = Math.min(x.nt, y.nt);
    let max = 0;
    for (let k = 0; k < nt; k++) max = Math.max(max, mean(k));
    out.push({ a, end: mean(nt - 1), max });
  }
  compared.set(v.summary, out);
  return out;
}

export function setView(change: Partial<View>): void {
  if (!view.now) return;
  Object.assign(view.now, change);
  // apagar la simulación del derivador elegido cierra su ficha
  if (state.hit && !view.now.on.has(state.hit.run)) state.hit = null;
  invalidate();
}

