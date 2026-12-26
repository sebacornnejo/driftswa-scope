import test from 'node:test';
import assert from 'node:assert/strict';
import { box, past, sha, HOUR, MIN } from './ayuda.mjs';
import rules from '../../reglas.json' with { type: 'json' };

const { active, perDay } = rules.limits;
const ip = (i) => `10.1.${i >> 8}.${i & 255}`;
const count = (list, status) => list.filter((r) => r.status === status).length;

test('el tope de activos aguanta pedidos simultáneos', async () => {
  const b = box();
  const all = await Promise.all(Array.from({ length: active + 15 }, (_, i) => b.submit(past(), { ip: ip(i) })));
  assert.equal(count(all, 201), active);
  assert.equal(count(all, 409), 15);
  assert.deepEqual(all.find((r) => r.status === 409).data, { error: 'full' });
  const status = (await b.call('GET', '/v1/status')).data;
  assert.equal(status.active, active);
  assert.equal(status.today, active);
  assert.equal(status.nextFree, '2026-12-29T12:00:00Z');
});

test('cupo diario: borrar no lo devuelve y se renueva al día UTC siguiente', async () => {
  const b = box();
  for (let i = 0; i < perDay; i++) {
    const r = await b.submit(past(), { ip: ip(i) });
    assert.equal(r.status, 201);
    assert.equal((await b.call('DELETE', `/v1/jobs/${r.id}`, { headers: { 'x-owner': r.secret } })).status, 204);
  }
  const over = await b.submit(past(), { ip: ip(999) });
  assert.equal(over.status, 429);
  assert.deepEqual(over.data, { error: 'daily' });
  b.advance(12 * HOUR);
  assert.equal((await b.submit(past(), { ip: ip(999) })).status, 201);
});

test('por visitante: 6 en curso, incluso a la vez', async () => {
  const b = box();
  const all = await Promise.all(Array.from({ length: 10 }, () => b.submit()));
  assert.equal(count(all, 201), 6);
  assert.deepEqual(all.find((r) => r.status === 429).data, { error: 'visitor' });
  assert.equal((await b.submit(past(), { ip: ip(1) })).status, 201);
  const [job] = await b.claim(1);
  await b.complete(job.id);
  assert.equal((await b.submit()).status, 201);
});

test('por visitante: 15 por día', async () => {
  const b = box();
  for (let i = 0; i < 15; i++) {
    const r = await b.submit();
    assert.equal(r.status, 201);
    await b.claim(1);
    await b.complete(r.id);
  }
  assert.deepEqual((await b.submit()).data, { error: 'visitor' });
  b.advance(12 * HOUR);
  assert.equal((await b.submit()).status, 201);
});

test('la IP no queda guardada', async () => {
  const b = box();
  await b.submit(past(), { ip: '203.0.113.77' });
  const dump = JSON.stringify(['jobs', 'visits', 'daily'].map((t) => b.env.DB.db.prepare(`SELECT * FROM ${t}`).all()));
  assert.ok(!dump.includes('203.0.113.77'));
  b.advance(24 * HOUR);
  await b.server('POST', 'beat', { sources: {}, notices: [] });
  assert.equal(b.env.DB.db.prepare('SELECT COUNT(*) AS n FROM visits').get().n, 0);
});

test('repetir el mismo dueño devuelve el pedido ya creado', async () => {
  const b = box();
  const all = await Promise.all(Array.from({ length: 5 }, () => b.submit(past(), { secret: 'uno' })));
  assert.equal(count(all, 201), 5);
  assert.equal(new Set(all.map((r) => r.id)).size, 1);
  assert.equal((await b.call('GET', '/v1/status')).data.today, 1);
  assert.equal(b.env.DB.db.prepare('SELECT n FROM visits').get().n, 1);
});

test('el reintento de un pedido aceptado funciona aunque ya esté lleno', async () => {
  const b = box();
  for (let i = 0; i < active; i++) await b.submit(past(), { secret: `s${i}`, ip: ip(i) });
  assert.equal((await b.submit(past(), { secret: 's0', ip: ip(0) })).status, 201);
});

test('claim simultáneos no reparten dos veces y respetan el orden', async () => {
  const b = box();
  const ids = [];
  for (let i = 0; i < 5; i++) {
    ids.push((await b.submit(past(), { ip: ip(i) })).id);
    b.advance(1000);
  }
  const [x, y] = await Promise.all([b.claim(3), b.claim(3)]);
  assert.deepEqual([...x, ...y].map((j) => j.id), ids);
});

test('un running sin novedades vuelve a la cola y al tercer intento falla', async () => {
  const b = box();
  const { id } = await b.submit();
  for (let tries = 1; tries <= 3; tries++) {
    const [job] = await b.claim();
    assert.equal(job.tries, tries);
    b.advance(19 * MIN);
    // dar señales aplaza el plazo
    assert.equal((await b.server('POST', `jobs/${id}`, { progress: 10 })).status, 200);
    await b.upload(id);
    b.advance(19 * MIN);
    assert.deepEqual(await b.claim(0), []);
    assert.equal(b.row(id).state, 'running');
    b.advance(2 * MIN);
    if (tries < 3) await b.server('POST', 'beat', { sources: {}, notices: [] });
    else await b.claim();
  }
  const job = (await b.call('GET', `/v1/jobs/${id}`)).data;
  assert.deepEqual([job.state, job.fail], ['failed', 'timeout']);
  assert.equal(b.row(id).spec, null);
  assert.equal(b.row(id).visitor, null);
});

test('tras volver a la cola hay que subir las partes otra vez', async () => {
  const b = box();
  const { id } = await b.submit();
  await b.claim();
  const bytes = await b.upload(id);
  b.advance(21 * MIN);
  await b.claim(0);
  assert.equal((await b.server('POST', `jobs/${id}`, { progress: 5 })).status, 404);
  assert.equal((await b.server('POST', `jobs/${id}/done`, { bytes })).status, 404);
  await b.claim();
  assert.equal((await b.server('POST', `jobs/${id}/done`, { bytes })).status, 400);
});

test('done sin las tres partes o con otros tamaños se rechaza', async () => {
  const b = box();
  const { id } = await b.submit();
  await b.claim();
  await b.upload(id, { summary: 1, tracks: 2 });
  for (const bytes of [{ summary: 1, tracks: 2 }, { summary: 1, tracks: 2, fields: 3 }]) {
    assert.equal((await b.server('POST', `jobs/${id}/done`, { bytes })).status, 400);
  }
  await b.upload(id, { fields: 3 });
  assert.equal((await b.server('POST', `jobs/${id}/done`, { bytes: { summary: 9, tracks: 2, fields: 3 } })).status, 400);
  assert.equal((await b.server('POST', `jobs/${id}/done`, {})).status, 400);
  assert.equal(b.row(id).state, 'running');
});

test('un pedido fallado borra sus partes y libera lugar', async () => {
  const b = box();
  const { id } = await b.submit();
  await b.claim();
  await b.upload(id);
  assert.equal((await b.server('POST', `jobs/${id}`, { state: 'failed', fail: 'land' })).status, 200);
  assert.equal((await b.server('POST', `jobs/${id}`, { state: 'failed', fail: 'land' })).status, 200);
  assert.equal(b.env.KV.data.size, 0);
  assert.equal((await b.call('GET', '/v1/status')).data.active, 0);
  assert.equal((await b.call('GET', `/v1/jobs/${id}`)).data.fail, 'land');
});

test('vencimientos: listo a las 48 h, pendiente a las 72 h', async () => {
  const b = box();
  const a = await b.submit(past(), { ip: ip(1) });
  await b.claim();
  await b.complete(a.id);
  const c = await b.submit(past(), { ip: ip(2) });
  b.advance(48 * HOUR - 1000);
  assert.equal((await b.call('GET', `/v1/jobs/${a.id}/summary`)).status, 200);
  b.advance(2000);
  assert.deepEqual((await b.call('GET', `/v1/jobs/${a.id}`)).data, { error: 'gone' });
  assert.equal((await b.call('GET', `/v1/jobs/${a.id}/summary`)).status, 404);
  assert.equal((await b.call('GET', '/v1/jobs')).data.jobs.length, 1);
  b.advance(24 * HOUR);
  assert.equal((await b.call('GET', `/v1/jobs/${c.id}`)).status, 404);
  assert.deepEqual(await b.claim(), []);
  await b.server('POST', 'beat', { sources: {}, notices: [] });
  assert.equal(b.env.DB.db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n, 0);
  for (const key of b.env.KV.data.keys()) assert.equal(await b.env.KV.get(key), null);
});

test('las consultas usan índices', async () => {
  const b = box();
  const r = await b.submit(past(), { lock: undefined });
  await b.call('GET', '/v1/jobs');
  await b.call('GET', `/v1/jobs/${r.id}`);
  await b.call('GET', '/v1/status');
  await b.claim();
  await b.server('POST', `jobs/${r.id}`, { progress: 1 });
  await b.complete(r.id);
  await b.server('POST', 'beat', { sources: {}, notices: [] });
  await b.call('DELETE', `/v1/jobs/${r.id}`, { headers: { 'x-owner': r.secret } });
  for (const { sql, args } of [...b.env.DB.log]) {
    const bound = /\?\d/.test(sql) ? [Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))] : args;
    for (const { detail } of b.env.DB.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...bound)) {
      assert.ok(!/^SCAN (jobs|visits|daily|meta)\b(?!.*INDEX)/.test(detail), `${detail}\n${sql}`);
    }
  }
});

test('claim con fresh recupera lo cortado sin esperar y sin perder la cuenta de intentos', async () => {
  const b = box();
  const ids = [];
  for (let i = 0; i < 3; i++) {
    ids.push((await b.submit(past(), { ip: ip(i) })).id);
    b.advance(1000);
  }
  const fresh = async () => (await b.server('POST', 'claim', { max: 10, fresh: true })).data.jobs;
  await b.claim(2);
  await b.server('POST', `jobs/${ids[0]}`, { progress: 60 });
  assert.equal((await b.server('POST', 'claim', { max: 0, fresh: false })).status, 200);
  assert.equal(b.row(ids[0]).state, 'running');

  const again = await fresh();
  assert.deepEqual(again.map((j) => [j.id, j.tries]), [[ids[0], 2], [ids[1], 2], [ids[2], 1]]);
  assert.equal(b.row(ids[0]).progress, 0);

  assert.deepEqual((await fresh()).map((j) => j.tries), [3, 3, 2]);
  assert.deepEqual((await fresh()).map((j) => j.id), [ids[2]]);
  for (const id of ids.slice(0, 2)) assert.deepEqual([b.row(id).state, b.row(id).fail], ['failed', 'timeout']);
  assert.equal((await b.server('POST', 'claim', { max: 1, fresh: 'si' })).status, 400);
});
