import type { Job, Status } from '../contract';
import { API } from '../config/api';
import { ApiFail, createApi, type Api } from '../lib/api';
import * as mine from '../lib/mine';
import { invalidate, state } from './state';

/** El buzón: estado del servicio, lista de pedidos y cada cuánto se vuelve a preguntar. */

export const api: Api | null = API ? createApi(API) : null;

const SECOND = 1000;
const BUSY_MS = 15 * SECOND;
const IDLE_MS = 60 * SECOND;
const QUIET_MS = 15 * 60 * SECOND;

export const box = {
  status: null as Status | null,
  jobs: null as Job[] | null,
  /** última lectura buena, en el reloj de este equipo */
  at: 0,
  failed: false,
  loading: false,
  /** pedidos propios que cambiaron con la página abierta */
  news: [] as { id: string; name: string; ok: boolean }[],
  /** borrado en curso o fallido, por pedido */
  removing: new Map<string, 'ask' | 'busy' | 'failed'>(),
};

/** diferencia con el reloj del servidor: el de un barco puede estar corrido */
let skew = 0;
export const now = (): number => Date.now() + skew;

export const own = (id: string): mine.Mine | undefined => mine.list().find((m) => m.id === id);

/** ms desde la última señal del servidor de cálculo; null si está bien o no se sabe; Infinity si nunca se conectó */
export function silence(): number | null {
  if (!box.status) return null;
  if (!box.status.seen) return Infinity;
  const age = now() - Date.parse(box.status.seen);
  return age > QUIET_MS ? age : null;
}

export const watchers = { changed: () => undefined as void };

let tried = 0;

export async function refresh(): Promise<void> {
  if (!api || box.loading) return;
  box.loading = true;
  tried = Date.now();
  invalidate();
  const [status, list] = await Promise.allSettled([api.status(), api.jobs()]);
  box.loading = false;
  box.failed = status.status === 'rejected' || list.status === 'rejected';
  if (status.status === 'fulfilled') box.status = status.value;
  if (list.status === 'fulfilled') {
    skew = Date.parse(list.value.now) - Date.now();
    // menos de unos segundos es la demora de la red, no el reloj
    if (Math.abs(skew) < 5 * SECOND) skew = 0;
    take(list.value.jobs);
    box.at = Date.now();
  }
  watchers.changed();
  invalidate();
}

function take(jobs: Job[]): void {
  const before = new Map(box.jobs?.map((j) => [j.id, j.state]));
  const ids = new Set(jobs.map((j) => j.id));
  for (const m of mine.list()) {
    // recién enviado puede faltar en una lista que ya venía en camino
    if (!ids.has(m.id) && now() - Date.parse(m.created) > 10 * 60 * SECOND) mine.remove(m.id);
    const job = jobs.find((j) => j.id === m.id);
    const old = before.get(m.id);
    // si se lo está esperando en pantalla, el resultado aparece solo
    if (job && old && old !== job.state && job.id !== waiting.id && (job.state === 'ready' || job.state === 'failed')) {
      box.news = [{ id: job.id, name: job.name, ok: job.state === 'ready' }, ...box.news.filter((n) => n.id !== job.id)];
    }
  }
  box.jobs = jobs;
}

/** Suma a la lista un pedido recién enviado, sin esperar la próxima lectura. */
export function include(job: Job): void {
  box.jobs = [job, ...(box.jobs ?? []).filter((j) => j.id !== job.id)];
  invalidate();
}

export async function removeJob(id: string): Promise<void> {
  const secret = own(id)?.secret;
  if (!api || !secret) return;
  box.removing.set(id, 'busy');
  invalidate();
  try {
    await api.remove(id, secret);
  } catch (e) {
    if (!(e instanceof ApiFail && e.code === 'gone')) {
      box.removing.set(id, 'failed');
      invalidate();
      return;
    }
  }
  box.removing.delete(id);
  mine.remove(id);
  box.jobs = box.jobs?.filter((j) => j.id !== id) ?? null;
  box.news = box.news.filter((n) => n.id !== id);
  invalidate();
  void refresh();
}

const pendingJob = (j: Job) => j.state === 'queued' || j.state === 'running';

/** pedido que se está mirando y todavía no terminó: lo escribe la vista */
export const waiting = { id: null as string | null };

/** Cada cuánto preguntar: seguido si se espera algo, poco con la lista a la vista y nunca si no hace falta. */
function pace(): number {
  if (waiting.id) return BUSY_MS;
  const ids = new Set(mine.list().map((m) => m.id));
  if (box.jobs?.some((j) => pendingJob(j) && ids.has(j.id))) return BUSY_MS;
  return state.panel === 'jobs' || state.panel === 'sim' || box.failed ? IDLE_MS : Infinity;
}

const due = () => !document.hidden && navigator.onLine && Date.now() - tried >= pace();

export function startPolling(): void {
  setInterval(() => {
    if (due()) void refresh();
  }, 5 * SECOND);
  document.addEventListener('visibilitychange', () => {
    if (due()) void refresh();
  });
  addEventListener('online', () => void refresh());
}

/** Al abrir la lista se pide de nuevo si lo que hay tiene más de unos segundos. */
export function refreshIfOld(): void {
  if (Date.now() - tried > 10 * SECOND) void refresh();
}
