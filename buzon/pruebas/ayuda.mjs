import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import worker from '../worker.js';
import { createEnv } from '../local.mjs';

export const SECRET = 'secreto-de-prueba';
export const WEB = 'https://sebacornnejo.github.io';
export const HOUR = 3_600_000;
export const MIN = 60_000;

export const sha = (text) => createHash('sha256').update(text).digest('hex');

export const past = (extra = {}) => ({
  v: 1, mode: 'past', points: [{ lon: -60, lat: -40, n: 3 }], radius: 5, diffusion: 10, noise: 0.1, back: [24], sense: 1,
  start: null, hours: 0, sources: ['duacs'], ekman: false, tide: false, stokes: false, bodies: ['w0'], models: ['opendrift'],
  ...extra,
});

export const forecast = (extra = {}) =>
  past({ mode: 'forecast', back: [], start: '2026-12-27T06:00:00Z', hours: 48, sources: ['glorys'], ...extra });

export const lock = () => ({ salt: randomBytes(16).toString('base64'), key: randomBytes(32).toString('base64') });

/** Un buzón nuevo con reloj propio. */
export function box(origins = '') {
  let time = Date.parse('2026-12-26T12:00:00Z');
  const env = createEnv({ secret: SECRET, origins, now: () => time });

  const call = async (method, path, { body, headers = {}, ip = '10.0.0.1' } = {}) => {
    const raw = body === undefined || typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
    const h = new Headers({ 'cf-connecting-ip': ip, ...headers });
    if (raw !== undefined && !h.has('content-length')) h.set('content-length', String(Buffer.byteLength(raw)));
    const res = await worker.fetch(new Request(`http://buzon${path}`, { method, headers: h, body: raw }), env);
    const bytes = new Uint8Array(await res.arrayBuffer());
    const data = res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(Buffer.from(bytes)) : null;
    return { status: res.status, headers: res.headers, data, bytes };
  };

  const server = (method, path, body, headers = {}) =>
    call(method, `/v1/worker/${path}`, { body, headers: { authorization: `Bearer ${SECRET}`, ...headers } });

  const submit = async (spec = past(), { name = 'prueba', secret = randomBytes(16).toString('hex'), ip, ...extra } = {}) => {
    const res = await call('POST', '/v1/jobs', { body: { name, spec, owner: sha(secret), ...extra }, ip });
    return { ...res, secret, id: res.data?.id };
  };

  const claim = async (max = 10) => (await server('POST', 'claim', { max })).data.jobs;

  const upload = async (id, sizes = { summary: 10, tracks: 20, fields: 30 }) => {
    for (const [part, n] of Object.entries(sizes)) {
      assert.equal((await server('PUT', `jobs/${id}/${part}`, new Uint8Array(n).fill(n))).status, 200);
    }
    return sizes;
  };

  const complete = async (id) => {
    const bytes = await upload(id);
    assert.equal((await server('POST', `jobs/${id}/done`, { bytes })).status, 200);
  };

  const row = (id) => env.DB.db.prepare('SELECT * FROM jobs WHERE id = ?').get(id);

  return { env, call, server, submit, claim, upload, complete, row, advance: (ms) => (time += ms), now: () => time };
}
