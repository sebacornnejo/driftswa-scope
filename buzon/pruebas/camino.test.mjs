import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import worker from '../worker.js';
import { box, past, forecast, lock, sha, HOUR } from './ayuda.mjs';
import { startServer, createEnv, checkRules } from '../local.mjs';
import rules from '../../reglas.json' with { type: 'json' };

test('la constante REGLAS es igual a reglas.json', () => {
  checkRules();
});

test('camino completo: pedir, tomar, subir, publicar y bajar', async () => {
  const b = box();
  const sent = await b.submit();
  assert.equal(sent.status, 201);
  assert.match(sent.id, /^[a-z2-7]{26}$/);
  assert.equal(sent.data.state, 'queued');
  assert.equal(sent.data.ahead, 0);
  assert.deepEqual(sent.data.brief, { mode: 'past', sense: 1, hours: [24], points: 1, drifters: 3, runs: 1, sources: ['duacs'], at: [-60, -40] });

  const [job] = await b.claim();
  assert.equal(job.id, sent.id);
  assert.equal(job.tries, 1);
  assert.deepEqual(job.spec, past());
  assert.equal(job.lock, undefined);
  assert.deepEqual(await b.claim(), []);

  assert.equal((await b.server('POST', `jobs/${job.id}`, { progress: 42.4 })).status, 200);
  assert.equal((await b.call('GET', `/v1/jobs/${job.id}`)).data.progress, 42);
  assert.equal((await b.call('GET', `/v1/jobs/${job.id}/summary`)).status, 404);

  b.advance(HOUR);
  await b.complete(job.id);
  const ready = (await b.call('GET', `/v1/jobs/${job.id}`)).data;
  assert.equal(ready.state, 'ready');
  assert.equal(ready.progress, 100);
  assert.deepEqual(ready.bytes, { summary: 10, tracks: 20, fields: 30 });
  assert.equal(Date.parse(ready.expires) - Date.parse(ready.done), 48 * HOUR);
  assert.equal(b.row(job.id).spec, null);
  assert.equal(b.row(job.id).visitor, null);

  const part = await b.call('GET', `/v1/jobs/${job.id}/tracks`);
  assert.equal(part.status, 200);
  assert.deepEqual(part.bytes, new Uint8Array(20).fill(20));
  assert.equal(part.headers.get('content-length'), '20');
  assert.match(part.headers.get('cache-control'), /^private, immutable, max-age=\d+$/);

  // el servidor puede repetir el «done» si no le llegó la respuesta
  assert.equal((await b.server('POST', `jobs/${job.id}/done`, { bytes: ready.bytes })).status, 200);
});

test('la ficha dice el sentido y los plazos, de menor a mayor', async () => {
  const b = box();
  const back = (await b.submit(past({ sense: -1, back: [120, 24, 72] }))).data.brief;
  assert.deepEqual([back.sense, back.hours], [-1, [24, 72, 120]]);
  const next = (await b.submit(forecast())).data.brief;
  assert.deepEqual([next.sense, next.hours], [1, [48]]);
});

test('pronóstico válido y estado general', async () => {
  const b = box();
  assert.equal((await b.submit(forecast())).status, 201);
  const status = (await b.call('GET', '/v1/status')).data;
  assert.deepEqual(status.limits, rules.limits);
  assert.deepEqual([status.seen, status.active, status.today, status.nextFree], [null, 1, 1, null]);

  const beat = await b.server('POST', 'beat', {
    sources: { glorys: { first: '2026-12-01T00:00:00Z', last: '2027-01-04T00:00:00Z' }, wind: {} },
    notices: [{ id: 'x', level: 'warn', code: 'stale' }],
  });
  assert.deepEqual(beat.data, { queued: 1, running: 0 });
  const after = (await b.call('GET', '/v1/status')).data;
  assert.equal(after.seen, '2026-12-26T12:00:00Z');
  assert.equal(after.sources.glorys.last, '2027-01-04T00:00:00Z');
  assert.equal(after.notices[0].code, 'stale');
  assert.deepEqual(Object.keys(after.sources), ['glorys']);
});

test('lista de la más nueva a la más vieja, con los pedidos por delante', async () => {
  const b = box();
  const ids = [];
  for (const name of ['uno', 'dos', 'tres']) {
    ids.push((await b.submit(past(), { name })).id);
    b.advance(1000);
  }
  await b.claim(1);
  const { jobs, now } = (await b.call('GET', '/v1/jobs')).data;
  assert.equal(now, '2026-12-26T12:00:03Z');
  assert.deepEqual(jobs.map((j) => j.name), ['tres', 'dos', 'uno']);
  assert.deepEqual(jobs.map((j) => j.ahead), [2, 1, undefined]);
  assert.equal((await b.call('GET', `/v1/jobs/${ids[2]}`)).data.ahead, 2);
});

test('servidor local por HTTP: subida y bajada en streaming', async () => {
  const env = createEnv({ secret: 'local' });
  const server = await startServer({ port: 0, env });
  const base = `http://127.0.0.1:${server.address().port}/v1`;
  const auth = { authorization: 'Bearer local' };
  try {
    const made = await fetch(`${base}/jobs`, { method: 'POST', body: JSON.stringify({ name: 'http', spec: past(), owner: sha('s') }) });
    assert.equal(made.status, 201);
    const { id } = await made.json();
    await fetch(`${base}/worker/claim`, { method: 'POST', headers: auth, body: '{"max":1}' });
    const bytes = { summary: 3_000_000, tracks: 5, fields: 6 };
    for (const [part, n] of Object.entries(bytes)) {
      const r = await fetch(`${base}/worker/jobs/${id}/${part}`, { method: 'PUT', headers: auth, body: new Uint8Array(n).fill(7) });
      assert.equal(r.status, 200);
    }
    const done = await fetch(`${base}/worker/jobs/${id}/done`, { method: 'POST', headers: auth, body: JSON.stringify({ bytes }) });
    assert.equal(done.status, 200);
    const got = new Uint8Array(await (await fetch(`${base}/jobs/${id}/summary`)).arrayBuffer());
    assert.equal(got.length, 3_000_000);
    const big = await fetch(`${base}/jobs`, { method: 'POST', body: 'x'.repeat(100_000) });
    assert.equal(big.status, 400);
    const del = await fetch(`${base}/jobs/${id}`, { method: 'DELETE', headers: { 'x-owner': 's' } });
    assert.equal(del.status, 204);
    assert.equal(env.KV.data.size, 0);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test('un pedido cerrado entrega sal y clave solo al servidor', async () => {
  const b = box();
  const l = lock();
  const sent = await b.submit(past(), { lock: l });
  assert.equal(sent.data.locked, true);
  assert.equal(sent.data.salt, l.salt);
  assert.equal(sent.data.brief, undefined);
  const [job] = await b.claim();
  assert.deepEqual(job.lock, l);
  await b.complete(job.id);
  assert.equal(b.row(job.id).key, null);
  assert.equal((await b.call('GET', `/v1/jobs/${job.id}`)).data.salt, l.salt);
});

test('con ARCHIVO la base y el KV sobreviven a un reinicio', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'buzon-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'buzon.sqlite');
  const call = async (env, path, init) => worker.fetch(new Request(`http://buzon/v1/${path}`, init), env);
  const server = (env, method, path, body) =>
    call(env, `worker/${path}`, { method, body, headers: { authorization: 'Bearer local', 'content-length': String(body.length) } });

  const first = createEnv({ file });
  const made = await call(first, 'jobs', { method: 'POST', body: JSON.stringify({ name: 'corte', spec: past(), owner: sha('s') }) });
  const { id } = await made.json();
  await server(first, 'POST', 'claim', '{"max":1}');
  await server(first, 'PUT', `jobs/${id}/summary`, 'abc');
  first.DB.db.close();

  const second = createEnv({ file });
  assert.equal((await (await call(second, `jobs/${id}`)).json()).state, 'running');
  assert.equal(second.KV.data.size, 1);
  await server(second, 'PUT', `jobs/${id}/tracks`, 'de');
  await server(second, 'PUT', `jobs/${id}/fields`, 'f');
  const done = await server(second, 'POST', `jobs/${id}/done`, '{"bytes":{"summary":3,"tracks":2,"fields":1}}');
  assert.equal(done.status, 200);
  assert.equal(await (await call(second, `jobs/${id}/summary`)).text(), 'abc');
  second.DB.db.close();
});
