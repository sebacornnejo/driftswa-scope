import test from 'node:test';
import assert from 'node:assert/strict';
import { box, sha, HOUR, WEB } from './ayuda.mjs';

const DAY = 24 * HOUR;
const mail = sha('driftswa-descargas|persona@ejemplo.org');
const ana = 'a'.repeat(32);
const beto = 'b'.repeat(32);
const code = (c) => c.repeat(26);

const ask = (b, body = { mail }, extra = {}) => b.call('POST', '/v1/access', { body, ...extra });
const asks = async (b) => (await b.server('POST', 'claim', { max: 0 })).data.asks;
const open = (b, c) => b.call('POST', '/v1/access/open', { body: { code: c } });
const check = async (b, key) => (await b.call('POST', '/v1/access/check', { body: { key } })).data;
const beat = (b, extra = {}) => b.server('POST', 'beat', { sources: {}, notices: [], ...extra });
const rows = (b, table) => b.env.DB.db.prepare(`SELECT * FROM ${table}`).all().map((r) => ({ ...r }));

async function grant(b, c, who) {
  assert.equal((await ask(b)).status, 202);
  const list = await asks(b);
  return b.server('POST', `access/${list.at(-1).id}`, { hash: sha(c), who });
}

test('camino completo: pedir, enviar, abrir y comprobar', async () => {
  const b = box();
  const job = code('c');
  const sent = await ask(b, { mail, job });
  assert.deepEqual([sent.status, sent.data], [202, { ok: true }]);
  const [one] = await asks(b);
  assert.deepEqual({ mail: one.mail, job: one.job }, { mail, job });
  // sigue anotado hasta que se resuelve
  assert.equal((await asks(b)).length, 1);
  assert.equal((await b.server('POST', `access/${one.id}`, { hash: sha(code('d')), who: ana })).status, 200);
  assert.deepEqual(await asks(b), []);
  // repetir el aviso no hace daño
  assert.equal((await b.server('POST', `access/${one.id}`, { hash: sha(code('d')), who: ana })).status, 200);
  assert.equal(rows(b, 'links').length, 1);

  const got = await open(b, code('d'));
  assert.equal(got.status, 201);
  assert.match(got.data.key, /^[a-z2-7]{26}$/);
  assert.deepEqual(await check(b, got.data.key), { ok: true });
  assert.deepEqual(await check(b, code('z')), { ok: false });
});

test('un correo sin autorización recibe la misma respuesta y no deja rastro', async () => {
  const b = box();
  const sent = await ask(b);
  assert.deepEqual([sent.status, sent.data], [202, { ok: true }]);
  const [one] = await asks(b);
  assert.equal((await b.server('POST', `access/${one.id}`, {})).status, 200);
  assert.deepEqual([rows(b, 'asks'), rows(b, 'links'), rows(b, 'devices')], [[], [], []]);
});

test('solo se guardan huellas: ni el código ni la llave quedan en la base', async () => {
  const b = box();
  await grant(b, code('d'), ana);
  const { key } = (await open(b, code('d'))).data;
  const all = JSON.stringify([rows(b, 'asks'), rows(b, 'links'), rows(b, 'devices'), rows(b, 'visits')]);
  assert.ok(!all.includes(code('d')) && !all.includes(key) && !all.includes('@') && !all.includes('10.0.0.1'));
});

test('el enlace habilita cinco equipos y vence a los tres días', async () => {
  const b = box();
  await grant(b, code('d'), ana);
  const keys = new Set();
  for (let i = 0; i < 5; i++) keys.add((await open(b, code('d'))).data.key);
  assert.equal(keys.size, 5);
  assert.deepEqual([(await open(b, code('d'))).status, rows(b, 'devices').length], [404, 5]);
  await grant(b, code('e'), ana);
  b.advance(3 * DAY);
  assert.equal((await open(b, code('e'))).status, 404);
  await beat(b);
  assert.deepEqual(rows(b, 'links'), []);
  for (const key of keys) assert.deepEqual(await check(b, key), { ok: true });
});

test('quien sale de la lista pierde sus equipos y enlaces, los demás no', async () => {
  const b = box();
  await grant(b, code('d'), ana);
  await grant(b, code('e'), beto);
  const a = (await open(b, code('d'))).data.key;
  const z = (await open(b, code('e'))).data.key;
  // sin lista (no se pudo leer) no se toca nada
  assert.equal((await beat(b)).status, 200);
  assert.deepEqual([await check(b, a), await check(b, z)], [{ ok: true }, { ok: true }]);
  assert.equal((await beat(b, { people: [beto] })).status, 200);
  assert.deepEqual([await check(b, a), await check(b, z)], [{ ok: false }, { ok: true }]);
  assert.equal((await open(b, code('d'))).status, 404);
  assert.equal((await beat(b, { people: [] })).status, 200);
  assert.deepEqual(await check(b, z), { ok: false });
  for (const people of ['x', [1], ['corto'], Array(501).fill(ana)]) assert.equal((await beat(b, { people })).status, 400);
});

test('el equipo que se usa no vence; el olvidado, a los 180 días', async () => {
  const b = box();
  await grant(b, code('d'), ana);
  const used = (await open(b, code('d'))).data.key;
  const lost = (await open(b, code('d'))).data.key;
  b.advance(100 * DAY);
  await check(b, used);
  b.advance(100 * DAY);
  await beat(b, { people: [ana] });
  assert.deepEqual([await check(b, used), await check(b, lost)], [{ ok: true }, { ok: false }]);
});

test('límites por visitante y por día, sin gastar los de los pedidos', async () => {
  const b = box();
  for (let i = 0; i < 20; i++) assert.equal((await ask(b)).status, 202);
  assert.deepEqual([(await ask(b)).status, (await ask(b)).data], [429, { error: 'visitor' }]);
  assert.equal((await b.submit()).status, 201);
  for (let i = 0; i < 80; i++) assert.equal((await ask(b, { mail }, { ip: `10.0.1.${i}` })).status, 202);
  assert.deepEqual((await ask(b, { mail }, { ip: '10.0.2.1' })).data, { error: 'daily' });
  assert.equal((await asks(b)).length, 20);
  b.advance(DAY);
  await beat(b);
  assert.equal((await ask(b)).status, 202);
  assert.equal(rows(b, 'asks').length, 1);
});

test('rechaza lo que no corresponde', async () => {
  const b = box();
  for (const body of [{}, { mail: 'persona@ejemplo.org' }, { mail: mail.toUpperCase() }, { mail, job: 'x' }, { mail, job: 3 }, { mail: [mail] }]) {
    assert.equal((await ask(b, body)).status, 400, JSON.stringify(body));
  }
  for (const c of ['', 'corto', 5, null, `${code('d')}x`]) assert.equal((await open(b, c)).status, 400);
  assert.equal((await b.call('POST', '/v1/access/check', { body: {} })).status, 400);
  assert.equal((await ask(b, { mail }, { headers: { origin: 'https://otra.example' } })).status, 403);
  assert.equal((await ask(b, { mail }, { headers: { origin: WEB } })).status, 202);
  assert.equal((await b.call('GET', '/v1/access')).status, 404);
  const [one] = await asks(b);
  assert.equal((await b.call('POST', `/v1/worker/access/${one.id}`, { body: { hash: sha('x'), who: ana } })).status, 403);
  for (const body of [{ hash: 'x', who: ana }, { hash: sha('x') }, { hash: sha('x'), who: 'persona' }]) {
    assert.equal((await b.server('POST', `access/${one.id}`, body)).status, 400);
  }
  // un pedido de acceso que ya no existe no puede crear enlaces
  assert.equal((await b.server('POST', `access/${code('q')}`, { hash: sha('x'), who: ana })).status, 404);
  b.env.SECRETO = '';
  assert.equal((await ask(b)).status, 503);
});
