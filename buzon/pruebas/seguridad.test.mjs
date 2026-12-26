import test from 'node:test';
import assert from 'node:assert/strict';
import { box, past, lock, sha, WEB, SECRET } from './ayuda.mjs';

test('el servidor de cálculo necesita el secreto exacto', async () => {
  const b = box();
  for (const authorization of [undefined, '', 'Bearer ', `Bearer ${SECRET}x`, `Bearer ${SECRET.slice(1)}`, SECRET]) {
    const res = await b.call('POST', '/v1/worker/claim', {
      body: { max: 1 },
      headers: authorization === undefined ? {} : { authorization },
    });
    assert.equal(res.status, 403, String(authorization));
    assert.deepEqual(res.data, { error: 'forbidden' });
  }
  b.env.SECRETO = '';
  assert.equal((await b.server('POST', 'claim', { max: 1 })).status, 503);
});

test('borrado: solo con el secreto del dueño, y con sus partes', async () => {
  const b = box();
  const r = await b.submit(past(), { secret: 'mío' });
  const ascii = await b.submit(past(), { secret: 'abc123' });
  await b.claim();
  await b.complete(ascii.id);
  assert.equal(b.env.KV.data.size, 3);
  const del = (id, secret) => b.call('DELETE', `/v1/jobs/${id}`, { headers: secret ? { 'x-owner': secret } : {} });
  assert.equal((await del(ascii.id)).status, 403);
  assert.equal((await del(ascii.id, 'otro')).status, 403);
  // tener el hash no alcanza
  assert.equal((await del(ascii.id, sha('abc123'))).status, 403);
  assert.equal((await del(ascii.id, 'abc123')).status, 204);
  assert.equal(b.env.KV.data.size, 0);
  assert.equal((await del(ascii.id, 'abc123')).status, 404);
  assert.equal((await b.call('GET', `/v1/jobs/${r.id}`)).status, 200);
});

test('borrar mientras se calcula no deja restos', async () => {
  const b = box();
  const r = await b.submit(past(), { secret: 'x' });
  await b.claim();
  await b.upload(r.id, { summary: 4 });
  assert.equal((await b.call('DELETE', `/v1/jobs/${r.id}`, { headers: { 'x-owner': 'x' } })).status, 204);
  assert.equal((await b.server('PUT', `jobs/${r.id}/tracks`, 'abcd')).status, 404);
  assert.equal((await b.server('POST', `jobs/${r.id}`, { progress: 1 })).status, 404);
  assert.equal(b.env.KV.data.size, 0);
});

test('ninguna respuesta pública lleva claves, dueño, spec ni huella', async () => {
  const b = box();
  const l = lock();
  const secret = 'secreto-del-dueño-1';
  const sent = await b.submit(past({ points: [{ lon: -61.2345, lat: -44.4321, n: 2 }] }), { lock: l, secret: 'cerrado' });
  const open = await b.submit(past(), { secret: 'abierto' });
  const seen = [sent, open, await b.submit(past(), { secret: 'cerrado' })];
  const look = async () => {
    for (const path of ['/v1/jobs', `/v1/jobs/${sent.id}`, `/v1/jobs/${open.id}`, '/v1/status']) seen.push(await b.call('GET', path));
  };
  const hidden = () => {
    const rows = [sent.id, open.id].map((id) => b.row(id));
    return rows.flatMap((r) => [r.owner, r.visitor]).filter(Boolean);
  };
  const private_ = [l.key, sha('cerrado'), sha('abierto'), secret, ...hidden(), '61.2345', '44.4321'];
  await look();
  await b.claim();
  await look();
  await b.complete(sent.id);
  await look();
  for (const res of seen) {
    const text = JSON.stringify(res.data);
    for (const value of private_) assert.ok(!text.includes(value), `${value} en ${text}`);
    assert.ok(!/"(key|owner|spec|visitor|lock)"/.test(text), text);
  }
});

test('CORS exacto', async () => {
  const b = box('http://extra.test, http://localhost:*');
  const get = async (origin, method = 'GET') => b.call(method, '/v1/status', { headers: { origin } });
  for (const origin of [WEB, 'http://extra.test', 'http://localhost:5173']) {
    const res = await get(origin);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    assert.equal(res.headers.get('vary'), 'Origin');
  }
  for (const origin of [
    'https://sebacornnejo.github.io.evil.test', 'http://sebacornnejo.github.io', 'http://extra.test:81',
    'http://localhost:5173.evil.test', 'http://localhost', 'null',
  ]) {
    const res = await get(origin);
    assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
    assert.equal(res.headers.get('vary'), 'Origin');
  }
  const pre = await get(WEB, 'OPTIONS');
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('access-control-allow-methods'), 'GET, POST, DELETE');
  assert.equal(pre.headers.get('access-control-allow-headers'), 'content-type, x-owner');
  assert.equal((await get('http://evil.test', 'OPTIONS')).headers.get('access-control-allow-methods'), null);
});

test('otra página no puede crear ni borrar', async () => {
  const b = box();
  const res = await b.call('POST', '/v1/jobs', {
    body: { name: 'a', spec: past(), owner: sha('x') },
    headers: { origin: 'http://evil.test' },
  });
  assert.equal(res.status, 403);
});

test('cabeceras en todas las respuestas, también en errores', async () => {
  const b = box();
  const r = await b.submit();
  for (const res of [r, await b.call('GET', '/v1/nada'), await b.call('PUT', '/v1/jobs'), await b.call('GET', '/v1/jobs/%27')]) {
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});

test('una falla interna da 503 sin detalles', async (t) => {
  t.mock.method(console, 'error', () => {});
  const b = box();
  b.env.DB.prepare = () => {
    throw new Error('detalle');
  };
  const res = await b.call('GET', '/v1/jobs');
  assert.equal(res.status, 503);
  assert.deepEqual(res.data, { error: 'unavailable' });
});

test('ids distintos y largos', async () => {
  const b = box();
  const ids = new Set();
  for (let i = 0; i < 30; i++) ids.add((await b.submit(past(), { ip: `10.9.0.${i}` })).id);
  assert.equal(ids.size, 30);
  for (const id of ids) assert.match(id, /^[a-z2-7]{26}$/);
});

test('quien administra borra cualquier pedido; sin la clave, nadie', async () => {
  const b = box();
  const { id } = await b.submit();
  await b.claim();
  await b.complete(id);
  assert.equal((await b.call('DELETE', `/v1/worker/jobs/${id}`)).status, 403);
  assert.equal((await b.call('DELETE', `/v1/worker/jobs/${id}`, { headers: { authorization: 'Bearer otra' } })).status, 403);
  assert.equal((await b.call('GET', `/v1/jobs/${id}/summary`)).status, 200);
  assert.equal((await b.server('DELETE', `jobs/${id}`)).status, 200);
  assert.equal((await b.call('GET', `/v1/jobs/${id}`)).status, 404);
  assert.equal(await b.env.KV.get(`${id}/summary`), null);
  assert.equal((await b.server('DELETE', `jobs/${id}`)).status, 404);
});
