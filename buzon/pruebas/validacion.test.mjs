import test from 'node:test';
import assert from 'node:assert/strict';
import { box, past, forecast, lock, sha } from './ayuda.mjs';

const point = (extra = {}) => ({ lon: -60, lat: -40, n: 1, ...extra });
const many = (count, n = 1) => Array.from({ length: count }, () => point({ n }));

async function send(spec, extra) {
  const b = box();
  return b.submit(spec, extra);
}

const good = {
  'back completo y sentido inverso': past({ back: [360, 24, 48], sense: -1 }),
  'bordes de la región': past({ points: [{ lon: -71, lat: -59, n: 50 }, { lon: -42, lat: -32.8, n: 1 }] }),
  'radio y difusión en los extremos': past({ radius: 0, diffusion: 100, noise: 0.2 }),
  'sin ruido': past({ noise: 0 }),
  '20 puntos': past({ points: many(20, 20) }),
  '24 corridas': past({ sources: ['globcurrent'], bodies: ['w0', 'w15', 'wavg', 'carthe'], back: [24, 48, 72, 120, 240, 360] }),
  '4000 trayectorias': past({ points: many(8, 50), sources: ['globcurrent'], bodies: ['w0', 'w15'], back: [24, 48, 72, 120, 240] }),
  'duacs con cuerpo incompatible que se omite': past({ bodies: ['w0', 'w15'] }),
  'combinaciones con aviso': past({ sources: ['duacs', 'globcurrent'], bodies: ['svp', 'carthe'] }),
  'dos modelos en pronóstico': forecast({ models: ['opendrift', 'parcels'], tide: true, stokes: true }),
};

const bad = {
  'versión': past({ v: 2 }),
  'modo': past({ mode: 'now' }),
  'sin puntos': past({ points: [] }),
  '21 puntos': past({ points: many(21) }),
  'punto nulo': past({ points: [null] }),
  'longitud fuera': past({ points: [point({ lon: -41.9 })] }),
  'latitud fuera': past({ points: [point({ lat: -59.1 })] }),
  'latitud texto': past({ points: [point({ lat: '-40' })] }),
  'n cero': past({ points: [point({ n: 0 })] }),
  'n 51': past({ points: [point({ n: 51 })] }),
  'n decimal': past({ points: [point({ n: 1.5 })] }),
  'más de 400 por corrida': past({ points: [...many(8, 50), point()] }),
  'más de 24 corridas': past({ sources: ['globcurrent'], bodies: ['w0', 'w15', 'wavg', 'carthe', 'svp'], back: [24, 48, 72, 120, 240] }),
  'más de 4000 trayectorias': past({ points: [...many(6, 50), point({ n: 34 })], sources: ['globcurrent'], bodies: ['w0', 'w15'], back: [24, 48, 72, 120, 240, 360] }),
  'cero corridas': past({ bodies: ['w15'] }),
  'radio negativo': past({ radius: -1 }),
  'radio grande': past({ radius: 25.1 }),
  'difusión grande': past({ diffusion: 101 }),
  'ruido negativo': past({ noise: -0.01 }),
  'ruido grande': past({ noise: 0.21 }),
  'ruido ausente': past({ noise: undefined }),
  'ruido texto': past({ noise: '0.1' }),
  'difusión nula': past({ diffusion: null }),
  'back vacío': past({ back: [] }),
  'back repetido': past({ back: [24, 24] }),
  'back desconocido': past({ back: [25] }),
  'back no es lista': past({ back: 24 }),
  'sentido': past({ sense: 0 }),
  'start en past': past({ start: '2026-12-27T06:00:00Z' }),
  'hours en past': past({ hours: 24 }),
  'back en forecast': forecast({ back: [24] }),
  'forecast hacia atrás': forecast({ sense: -1 }),
  'duración desconocida': forecast({ hours: 36 }),
  'start ausente': forecast({ start: null }),
  'start no en punto': forecast({ start: '2026-12-27T06:30:00Z' }),
  'start sin Z': forecast({ start: '2026-12-27T06:00:00' }),
  'start imposible': forecast({ start: '2027-02-30T06:00:00Z' }),
  'start hora 24': forecast({ start: '2026-12-27T24:00:00Z' }),
  'sin fuentes': past({ sources: [] }),
  'fuente repetida': past({ sources: ['duacs', 'duacs'] }),
  'fuente desconocida': past({ sources: ['hycom'] }),
  'fuente de otro modo': past({ sources: ['glorys'] }),
  'sin cuerpos': past({ bodies: [] }),
  'cuerpo repetido': past({ bodies: ['w0', 'w0'] }),
  'cuerpo desconocido': past({ bodies: ['w0', 'x'] }),
  'sin modelos': past({ models: [] }),
  'modelo repetido': past({ models: ['parcels', 'parcels'] }),
  'modelo desconocido': past({ models: ['otro'] }),
  'ekman no booleano': past({ ekman: 1 }),
  'tide ausente': past({ tide: undefined }),
  'stokes texto': past({ stokes: 'no' }),
  'spec ausente': null,
};

test('pedidos válidos', async (t) => {
  for (const [label, spec] of Object.entries(good)) {
    await t.test(label, async () => assert.equal((await send(spec)).status, 201));
  }
});

test('pedidos inválidos', async (t) => {
  for (const [label, spec] of Object.entries(bad)) {
    await t.test(label, async () => {
      const res = await send(spec);
      assert.equal(res.status, 400);
      assert.deepEqual(res.data, { error: 'invalid' });
    });
  }
});

test('nombre, dueño y candado', async () => {
  for (const name of ['', '   ', 'a'.repeat(61), 'a\nb', 'a\u0000b', 7]) {
    assert.equal((await send(past(), { name })).status, 400, JSON.stringify(name));
  }
  assert.equal((await send(past(), { name: `  ${'ñ'.repeat(60)}  ` })).data.name, 'ñ'.repeat(60));
  assert.equal((await send(past(), { name: '🌊'.repeat(60) })).status, 201);
  const l = lock();
  for (const value of [{}, { salt: l.salt }, { salt: l.key, key: l.key }, { salt: l.salt, key: 'abc' }, 'x']) {
    assert.equal((await send(past(), { lock: value })).status, 400, JSON.stringify(value));
  }
  const b = box();
  for (const owner of [undefined, 'abc', sha('x').toUpperCase()]) {
    assert.equal((await b.call('POST', '/v1/jobs', { body: { name: 'a', spec: past(), owner } })).status, 400);
  }
});

test('cuerpo: tamaño máximo y JSON', async () => {
  const b = box();
  const big = JSON.stringify({ name: 'a', spec: past(), owner: sha('x'), pad: 'x'.repeat(17_000) });
  assert.equal((await b.call('POST', '/v1/jobs', { body: big })).status, 400);
  // aunque la cabecera mienta, se corta al leer
  assert.equal((await b.call('POST', '/v1/jobs', { body: big, headers: { 'content-length': '10' } })).status, 400);
  for (const body of ['', '{', '[]', 'null', '3']) assert.equal((await b.call('POST', '/v1/jobs', { body })).status, 400);
});

test('no se guardan claves de más', async () => {
  const b = box();
  await b.submit({ ...past(), extra: 'x', points: [{ ...point(), extra: 1 }] });
  const [job] = await b.claim();
  assert.equal(job.spec.extra, undefined);
  assert.deepEqual(Object.keys(job.spec.points[0]), ['lon', 'lat', 'n']);
});

test('pedidos del servidor inválidos', async () => {
  const b = box();
  const { id } = await b.submit();
  assert.equal((await b.server('POST', 'claim', { max: 1.5 })).status, 400);
  assert.equal((await b.server('POST', 'beat', { sources: [], notices: [] })).status, 400);
  await b.claim();
  for (const body of [{}, { progress: 101 }, { progress: 'x' }, { state: 'ready' }, { state: 'failed', fail: 'x' }]) {
    assert.equal((await b.server('POST', `jobs/${id}`, body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await b.server('PUT', `jobs/${id}/summary`, new Uint8Array(0))).status, 400);
  assert.equal((await b.server('PUT', `jobs/${id}/summary`, 'x', { 'content-length': String(26 * 1024 * 1024) })).status, 400);
  assert.equal((await b.server('PUT', `jobs/${id}/otro`, 'x')).status, 404);
});
