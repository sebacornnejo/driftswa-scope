import type { ApiError, Job, NewJob, PartKey, Status } from '../contract';
import { NetError, pull, STALL_MS, WAIT_MS } from '../data/net';

export class ApiFail extends Error {
  constructor(
    readonly code: ApiError | 'network',
    message: string = code,
  ) {
    super(message);
    this.name = 'ApiFail';
  }
}

export interface Api {
  status(): Promise<Status>;
  jobs(): Promise<{ jobs: Job[]; now: string }>;
  job(id: string): Promise<Job>;
  submit(j: NewJob): Promise<Job>;
  remove(id: string, secret: string): Promise<void>;
  /** onBytes recibe el total recibido; vuelve a empezar de cero si hay que reintentar */
  part(id: string, part: PartKey, onBytes?: (received: number) => void): Promise<Uint8Array>;
  /** pide el enlace de descarga; la respuesta no dice si el correo está autorizado */
  askAccess(mail: string, job: string): Promise<void>;
  /** cambia el código del enlace por la llave de este equipo */
  openAccess(code: string): Promise<string>;
  checkAccess(key: string): Promise<boolean>;
}

/** plazo total de un envío: hasta 16 KB de ida por un enlace satelital */
const SEND_MS = WAIT_MS + 15_000;
const SEND_PAUSES = [2000, 4000, 8000];
const READ_PAUSES = [700, 1400];

const BY_STATUS: Record<number, ApiError> = { 400: 'invalid', 403: 'forbidden', 404: 'gone', 409: 'full', 429: 'visitor', 503: 'unavailable' };
const CODES: readonly string[] = ['full', 'daily', 'visitor', 'invalid', 'gone', 'forbidden', 'unavailable'];

const wait = (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms));
const byStatus = (status: number) => new ApiFail(BY_STATUS[status] ?? (status >= 500 ? 'unavailable' : 'network'), `HTTP ${status}`);

function parse<T>(bytes: Uint8Array): T {
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as T;
  } catch {
    // un portal cautivo o una respuesta cortada
    throw new ApiFail('network', 'respuesta ilegible');
  }
}

/** Corta la promesa si no hay avance en `ms`, aunque el navegador no atienda el aborto. */
function watchdog() {
  const stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cut = () => undefined as void;
  const stalled = new Promise<never>((_, fail) => {
    cut = () => {
      stop.abort();
      fail(new ApiFail('network', 'sin respuesta'));
    };
  });
  stalled.catch(() => undefined);
  return {
    signal: stop.signal,
    arm(ms: number) {
      clearTimeout(timer);
      timer = setTimeout(cut, ms);
    },
    race: <T>(p: Promise<T>) => Promise.race([p, stalled]),
    done: () => clearTimeout(timer),
  };
}

export function createApi(base: string): Api {
  const root = base.replace(/\/+$/, '').replace(/\/v1$/, '');
  const url = (path: string) => new URL(`${root}/v1/${path}`, globalThis.location?.href);
  const open: RequestInit = { credentials: 'omit', cache: 'no-store' };

  async function read<T>(path: string): Promise<T> {
    try {
      return parse<T>(await pull(url(path), open));
    } catch (e) {
      if (e instanceof NetError && e.status) throw byStatus(e.status);
      if (e instanceof ApiFail) throw e;
      throw new ApiFail('network', String(e));
    }
  }

  /** Un envío. Los errores con respuesta llevan el código que manda el buzón. */
  async function once(path: string, init: RequestInit): Promise<Uint8Array> {
    const dog = watchdog();
    try {
      dog.arm(SEND_MS);
      const r = await dog.race(fetch(url(path), { ...open, ...init, signal: dog.signal }));
      const body = new Uint8Array(await dog.race(r.arrayBuffer()));
      if (r.ok) return body;
      let code: unknown;
      try {
        code = (JSON.parse(new TextDecoder().decode(body)) as { error?: unknown }).error;
      } catch {
        code = undefined;
      }
      // 500, 502 y 504 son pasajeros: se tratan como servicio no disponible
      throw typeof code === 'string' && CODES.includes(code) ? new ApiFail(code as ApiError) : byStatus(r.status);
    } catch (e) {
      throw e instanceof ApiFail ? e : new ApiFail('network', String(e));
    } finally {
      dog.done();
    }
  }

  /** Repite ante falla de red o servicio caído. `retried` avisa que un intento anterior pudo haber llegado. */
  async function send<T>(attempt: (retried: boolean) => Promise<T>): Promise<T> {
    for (let k = 0; ; k++) {
      try {
        return await attempt(k > 0);
      } catch (e) {
        const again = e instanceof ApiFail && (e.code === 'network' || e.code === 'unavailable');
        if (!again || k === SEND_PAUSES.length) throw e;
      }
      await wait(SEND_PAUSES[k]);
    }
  }

  async function download(path: string, onBytes?: (received: number) => void): Promise<Uint8Array> {
    const dog = watchdog();
    try {
      dog.arm(WAIT_MS);
      const r = await dog.race(fetch(url(path), { credentials: 'omit', signal: dog.signal }));
      if (!r.ok) throw byStatus(r.status);
      if (!r.body) {
        const all = new Uint8Array(await dog.race(r.arrayBuffer()));
        onBytes?.(all.length);
        return all;
      }
      const reader = r.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        dog.arm(STALL_MS);
        const { done, value } = await dog.race(reader.read());
        if (done) break;
        chunks.push(value);
        size += value.length;
        onBytes?.(size);
      }
      const out = new Uint8Array(size);
      let at = 0;
      for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.length;
      }
      return out;
    } catch (e) {
      throw e instanceof ApiFail ? e : new ApiFail('network', String(e));
    } finally {
      dog.done();
    }
  }

  /** como texto simple, para ahorrar la consulta previa del navegador: con enlace satelital es una ida y vuelta menos */
  const post = (path: string, body: unknown) => send(() => once(path, { method: 'POST', body: JSON.stringify(body) }));

  const at = (id: string) => `jobs/${encodeURIComponent(id)}`;

  return {
    status: () => read<Status>('status'),
    jobs: () => read<{ jobs: Job[]; now: string }>('jobs'),
    job: (id) => read<Job>(at(id)),
    submit(j) {
      const body = JSON.stringify(j);
      return send(async () => parse<Job>(await once('jobs', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })));
    },
    remove(id, secret) {
      return send(async (retried) => {
        try {
          await once(at(id), { method: 'DELETE', headers: { 'X-Owner': secret } });
        } catch (e) {
          if (!(retried && e instanceof ApiFail && e.code === 'gone')) throw e;
        }
      });
    },
    async part(id, part, onBytes) {
      for (let k = 0; ; k++) {
        try {
          return await download(`${at(id)}/${part}`, onBytes);
        } catch (e) {
          const code = (e as ApiFail).code;
          if (k === READ_PAUSES.length || (code !== 'network' && code !== 'unavailable')) throw e;
        }
        await wait(READ_PAUSES[k]);
      }
    },
    askAccess: async (mail, job) => void (await post('access', { mail, job })),
    openAccess: async (code) => parse<{ key: string }>(await post('access/open', { code })).key,
    // una sola vez y sin reintentos: si no hay conexión el equipo sigue habilitado
    checkAccess: async (key) => parse<{ ok: boolean }>(await once('access/check', { method: 'POST', body: JSON.stringify({ key }) })).ok !== false,
  };
}
