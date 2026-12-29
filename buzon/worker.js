/**
 * Buzón de driftSWA Scope: recibe pedidos de la web, se los entrega al servidor de cálculo y guarda los resultados.
 * El contrato está en docs/contrato.md. Se despliega como un solo módulo, sin dependencias.
 */

// Copia de reglas.json (JSON estricto): local.mjs, desplegar.py y las pruebas comprueban que no difieran.
const REGLAS = /*REGLAS*/{
  "limits": {"points": 20, "perPoint": 50, "perRun": 400, "runs": 24, "tracks": 4000, "active": 40, "perDay": 60, "keepHours": 48},
  "region": [-71, -59, -42, -32.8],
  "back": [24, 48, 72, 120, 240, 360],
  "hours": [24, 48, 72, 120, 168, 216],
  "startBackHours": 72,
  "sampling": [[120, 3600], [360, 10800]],
  "radius": {"max": 25, "default": 5},
  "diffusion": {"max": 100, "default": 10},
  "noise": {"max": 0.2, "default": 0.1, "days": 3},
  "modes": {"past": ["duacs", "globcurrent"], "forecast": ["glorys"]},
  "parts": {"duacs": [], "globcurrent": ["ekman", "tide"], "glorys": ["tide", "stokes"]},
  "models": ["opendrift", "parcels"],
  "bodies": ["w0", "w15", "wavg", "carthe", "svp"],
  "compat": {"duacs": {"w0": "ok", "w15": "no", "wavg": "no", "carthe": "no", "svp": "warn"}, "globcurrent": {"w0": "ok", "w15": "ok", "wavg": "ok", "carthe": "warn", "svp": "ok"}, "glorys": {"w0": "ok", "w15": "ok", "wavg": "ok", "carthe": "ok", "svp": "ok"}}
}/*FIN REGLAS*/;

const WEB_ORIGIN = 'https://sebacornnejo.github.io';
const HOUR = 3_600_000;
const VISITOR_BUSY = 6;
const VISITOR_DAY = 15;
const PENDING_HOURS = 72;
const STALE_MS = 20 * 60_000;
const MAX_TRIES = 3;
const MAX_NEW_JOB = 16 * 1024;
const MAX_BEAT = 64 * 1024;
const MAX_SMALL = 2 * 1024;
const MAX_PART = 25 * 1024 * 1024;
const LIST_MAX = 200;
// descargas autorizadas
const ASK_HOURS = 24;
const ASKS_VISITOR = 20;
const ASKS_DAY = 100;
const ASKS_CLAIM = 20;
const LINK_HOURS = 72;
const LINK_DEVICES = 5;
const DEVICE_DAYS = 180;
const PEOPLE_MAX = 500;
const PARTS = ['summary', 'tracks', 'fields'];
const SOURCES = ['duacs', 'globcurrent', 'glorys', 'surface'];
const FAILS = ['data', 'land', 'timeout', 'internal'];
const ACTIVE = "state IN ('queued','running','ready')";
// lock.key y spec no están: ninguna ficha pública puede llevarlos
const CARD = 'id, name, state, progress, fail, created, done, expires, brief, salt, summary, tracks, fields';

class Fail extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const invalid = () => new Fail(400, 'invalid');
const gone = () => new Fail(404, 'gone');
const forbidden = () => new Fail(403, 'forbidden');

/* ------------------------------------------------------------------ utilidades */

const encoder = new TextEncoder();
const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const sha256 = async (text) => new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
const partKey = (id, part) => `${id}/${part}`;

function newId() {
  const abc = 'abcdefghijklmnopqrstuvwxyz234567';
  let out = '';
  let acc = 0;
  let bits = 0;
  for (const byte of crypto.getRandomValues(new Uint8Array(16))) {
    acc = ((acc << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += abc[(acc >> bits) & 31];
    }
  }
  if (bits) out += abc[(acc << (5 - bits)) & 31];
  return out;
}

async function visitorHash(secret, ip, day) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, encoder.encode(`${ip}|${day}`)));
}

/** Se comparan los resúmenes, de largo fijo, sin salir antes de tiempo. */
async function sameSecret(given, secret) {
  const [a, b] = await Promise.all([sha256(given), sha256(secret)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function readJson(request, max) {
  if (Number(request.headers.get('content-length') ?? 0) > max) throw invalid();
  const chunks = [];
  let size = 0;
  if (request.body) {
    const reader = request.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > max) {
        await reader.cancel().catch(() => {});
        throw invalid();
      }
      chunks.push(value);
    }
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    all.set(chunk, at);
    at += chunk.length;
  }
  try {
    const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(all));
    if (isObject(data)) return data;
  } catch {
    // cae en el error de abajo
  }
  throw invalid();
}

/* ------------------------------------------------------------------ validación */

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const within = (v, min, max) => typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;
const need = (ok) => {
  if (!ok) throw invalid();
};
const subset = (list, known) =>
  Array.isArray(list) && list.length > 0 && new Set(list).size === list.length && list.every((x) => known.includes(x));

function countRuns(spec) {
  const durations = spec.mode === 'past' ? spec.back.length : 1;
  let pairs = 0;
  for (const source of spec.sources) for (const body of spec.bodies) if (REGLAS.compat[source][body] !== 'no') pairs++;
  return spec.models.length * durations * pairs;
}

/** Devuelve una copia con solo las claves conocidas, o lanza invalid. */
function checkSpec(s) {
  const { limits, region } = REGLAS;
  const [west, south, east, north] = region;
  need(isObject(s) && s.v === 1);
  need(s.mode === 'past' || s.mode === 'forecast');
  need(Array.isArray(s.points) && s.points.length >= 1 && s.points.length <= limits.points);
  const points = s.points.map((p) => {
    need(isObject(p) && within(p.lon, west, east) && within(p.lat, south, north));
    need(Number.isInteger(p.n) && within(p.n, 1, limits.perPoint));
    return { lon: p.lon, lat: p.lat, n: p.n };
  });
  const drifters = points.reduce((sum, p) => sum + p.n, 0);
  need(drifters <= limits.perRun);
  need(within(s.radius, 0, REGLAS.radius.max));
  need(within(s.diffusion, 0, REGLAS.diffusion.max));
  need(within(s.noise, 0, REGLAS.noise.max));
  need(Array.isArray(s.back));
  if (s.mode === 'past') {
    need(subset(s.back, REGLAS.back));
    need((s.sense === 1 || s.sense === -1) && s.start === null && s.hours === 0);
  } else {
    need(s.back.length === 0 && s.sense === 1 && REGLAS.hours.includes(s.hours));
    need(typeof s.start === 'string' && /^\d{4}-\d\d-\d\dT\d\d:00:00Z$/.test(s.start));
    const t = Date.parse(s.start);
    // el ida y vuelta descarta fechas imposibles como el 30 de febrero
    need(Number.isFinite(t) && iso(t) === s.start);
  }
  need(subset(s.sources, REGLAS.modes[s.mode]));
  need(subset(s.bodies, REGLAS.bodies));
  need(subset(s.models, REGLAS.models));
  need([s.ekman, s.tide, s.stokes].every((v) => typeof v === 'boolean'));
  const spec = {
    v: 1,
    mode: s.mode,
    points,
    radius: s.radius,
    diffusion: s.diffusion,
    noise: s.noise,
    back: s.back,
    sense: s.sense,
    start: s.start,
    hours: s.hours,
    sources: s.sources,
    ekman: s.ekman,
    tide: s.tide,
    stokes: s.stokes,
    bodies: s.bodies,
    models: s.models,
  };
  const runs = countRuns(spec);
  need(runs >= 1 && runs <= limits.runs && drifters * runs <= limits.tracks);
  return { spec, drifters, runs };
}

function checkNewJob(body) {
  need(typeof body.name === 'string');
  const name = body.name.trim();
  const length = [...name].length;
  need(length >= 1 && length <= 60 && !/[\p{Cc}\p{Cs}]/u.test(name));
  need(typeof body.owner === 'string' && /^[0-9a-f]{64}$/.test(body.owner));
  let lock = null;
  if (body.lock !== undefined && body.lock !== null) {
    const { salt, key } = body.lock;
    // base64 de 16 y 32 bytes
    need(typeof salt === 'string' && /^[A-Za-z0-9+/]{22}==$/.test(salt));
    need(typeof key === 'string' && /^[A-Za-z0-9+/]{43}=$/.test(key));
    lock = { salt, key };
  }
  return { name, owner: body.owner, lock, ...checkSpec(body.spec) };
}

/* ------------------------------------------------------------------ fichas */

function card(row, ahead) {
  const job = {
    id: row.id,
    name: row.name,
    locked: row.salt !== null,
    state: row.state,
    progress: row.progress,
    created: iso(row.created),
    expires: iso(row.expires),
  };
  if (row.salt !== null) job.salt = row.salt;
  else if (row.brief !== null) job.brief = JSON.parse(row.brief);
  if (row.fail !== null) job.fail = row.fail;
  if (row.done !== null) job.done = iso(row.done);
  if (row.state === 'queued') job.ahead = ahead;
  if (row.state === 'ready') job.bytes = { summary: row.summary, tracks: row.tracks, fields: row.fields };
  return job;
}

/** pedidos por delante: los que ya se están calculando y los que esperan desde antes */
async function aheadOf(db, row, now) {
  if (row.state !== 'queued') return 0;
  const r = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM jobs WHERE state = 'running' AND expires > ?1)
            + (SELECT COUNT(*) FROM jobs WHERE state = 'queued' AND created < ?2 AND expires > ?1) AS n`,
    )
    .bind(now, row.created)
    .first();
  return r.n;
}

async function findJob(db, id, now) {
  const row = await db.prepare(`SELECT ${CARD} FROM jobs WHERE id = ?1 AND expires > ?2`).bind(id, now).first();
  if (!row) throw gone();
  return row;
}

async function jobCard(db, row, now) {
  return card(row, await aheadOf(db, row, now));
}

async function listJobs(db, now) {
  const { results } = await db
    .prepare(`SELECT ${CARD} FROM jobs WHERE expires > ?1 ORDER BY created DESC LIMIT ${LIST_MAX}`)
    .bind(now)
    .all();
  const running = results.filter((r) => r.state === 'running').length;
  let queued = 0;
  const ahead = new Map();
  for (let i = results.length - 1; i >= 0; i--) {
    if (results[i].state === 'queued') ahead.set(results[i].id, running + queued++);
  }
  return { jobs: results.map((r) => card(r, ahead.get(r.id))), now: iso(now) };
}

/* ------------------------------------------------------------------ parte pública */

async function status(db, now) {
  const [beat, active, today] = await db.batch([
    db.prepare("SELECT v FROM meta WHERE k = 'beat'"),
    db.prepare(`SELECT COUNT(*) AS n, MIN(expires) AS next FROM jobs WHERE ${ACTIVE} AND expires > ?1`).bind(now),
    db.prepare('SELECT n FROM daily WHERE day = ?1').bind(dayOf(now)),
  ]);
  const saved = beat.results[0] ? JSON.parse(beat.results[0].v) : { seen: null, sources: {}, notices: [] };
  const { n, next } = active.results[0];
  return {
    v: 1,
    seen: saved.seen,
    sources: saved.sources,
    notices: saved.notices,
    limits: REGLAS.limits,
    active: n,
    today: today.results[0]?.n ?? 0,
    nextFree: n >= REGLAS.limits.active ? iso(next) : null,
  };
}

async function createJob(request, env, now) {
  const db = env.DB;
  const job = checkNewJob(await readJson(request, MAX_NEW_JOB));
  const byOwner = () => db.prepare(`SELECT ${CARD} FROM jobs WHERE owner = ?1 AND expires > ?2`).bind(job.owner, now).first();

  const previous = await byOwner();
  if (previous) return jobCard(db, previous, now);

  if (!env.SECRETO) throw new Fail(503, 'unavailable');
  const day = dayOf(now);
  const visitor = await visitorHash(env.SECRETO, request.headers.get('cf-connecting-ip') ?? '', day);
  const id = newId();
  const brief = job.lock
    ? null
    : JSON.stringify({
        mode: job.spec.mode,
        sense: job.spec.sense,
        hours: job.spec.mode === 'past' ? [...job.spec.back].sort((a, b) => a - b) : [job.spec.hours],
        points: job.spec.points.length,
        drifters: job.drifters,
        runs: job.runs,
        sources: job.spec.sources,
        at: [job.spec.points[0].lon, job.spec.points[0].lat],
      });

  // un lote es una transacción: los límites se miran en la misma sentencia que inserta
  await db.batch([
    db.prepare('DELETE FROM jobs WHERE expires <= ?1').bind(now),
    db
      .prepare(
        `INSERT INTO jobs (id, name, owner, state, created, updated, expires, spec, brief, salt, key, visitor)
         SELECT ?1, ?2, ?3, 'queued', ?4, ?4, ?5, ?6, ?7, ?8, ?9, ?10
         WHERE (SELECT COUNT(*) FROM jobs WHERE ${ACTIVE} AND expires > ?4) < ?11
           AND COALESCE((SELECT n FROM daily WHERE day = ?13), 0) < ?12
           AND (SELECT COUNT(*) FROM jobs WHERE visitor = ?10 AND state IN ('queued','running')) < ?14
           AND COALESCE((SELECT n FROM visits WHERE day = ?13 AND visitor = ?10), 0) < ?15
         ON CONFLICT (owner) DO NOTHING`,
      )
      .bind(
        id, job.name, job.owner, now, now + PENDING_HOURS * HOUR, JSON.stringify(job.spec), brief,
        job.lock?.salt ?? null, job.lock?.key ?? null, visitor,
        REGLAS.limits.active, REGLAS.limits.perDay, day, VISITOR_BUSY, VISITOR_DAY,
      ),
    db
      .prepare(
        `INSERT INTO daily (day, n) SELECT ?1, 1 WHERE EXISTS (SELECT 1 FROM jobs WHERE id = ?2)
         ON CONFLICT (day) DO UPDATE SET n = n + 1`,
      )
      .bind(day, id),
    db
      .prepare(
        `INSERT INTO visits (day, visitor, n) SELECT ?1, ?2, 1 WHERE EXISTS (SELECT 1 FROM jobs WHERE id = ?3)
         ON CONFLICT (day, visitor) DO UPDATE SET n = n + 1`,
      )
      .bind(day, visitor, id),
  ]);

  const row = await byOwner();
  if (row) return jobCard(db, row, now);

  const s = await status(db, now);
  if (s.active >= REGLAS.limits.active) throw new Fail(409, 'full');
  if (s.today >= REGLAS.limits.perDay) throw new Fail(429, 'daily');
  throw new Fail(429, 'visitor');
}

async function removeJob(request, env, id, now) {
  const row = await env.DB.prepare('SELECT owner FROM jobs WHERE id = ?1 AND expires > ?2').bind(id, now).first();
  if (!row) throw gone();
  const secret = request.headers.get('x-owner');
  if (!secret || !(await sameSecret(hex(await sha256(secret)), row.owner))) throw forbidden();
  await env.DB.prepare('DELETE FROM jobs WHERE id = ?1').bind(id).run();
  await dropParts(env, id);
}

const dropParts = (env, id) => Promise.all(PARTS.map((part) => env.KV.delete(partKey(id, part))));

async function getPart(env, id, part, now) {
  const row = await findJob(env.DB, id, now);
  // solo se consulta KV cuando está lista: así no queda cacheada una ausencia
  if (row.state !== 'ready') throw gone();
  let body = await env.KV.get(partKey(id, part), 'stream');
  // figura lista pero KV todavía no la muestra en esta región: que la web reintente
  if (!body) throw new Fail(503, 'unavailable');
  const size = row[part];
  if (typeof FixedLengthStream === 'function') body = body.pipeThrough(new FixedLengthStream(size));
  return new Response(body, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-length': String(size),
      'cache-control': `private, immutable, max-age=${Math.max(0, Math.floor((row.expires - now) / 1000))}`,
    },
  });
}

/* ------------------------------------------------------------------ descargas autorizadas */

const HASH = /^[0-9a-f]{64}$/;
const WHO = /^[0-9a-f]{32}$/;
const CODE = /^[a-z2-7]{26}$/;

/** Anota la huella de un correo. La respuesta es la misma esté o no autorizado: aquí no se sabe. */
async function askAccess(request, env, now) {
  const { mail, job = null } = await readJson(request, MAX_SMALL);
  need(typeof mail === 'string' && HASH.test(mail));
  need(job === null || (typeof job === 'string' && CODE.test(job)));
  if (!env.SECRETO) throw new Fail(503, 'unavailable');
  const db = env.DB;
  const day = dayOf(now);
  // otra huella que la de los pedidos: los cupos no se mezclan ni se pueden cruzar
  const visitor = await visitorHash(env.SECRETO, `descargas|${request.headers.get('cf-connecting-ip') ?? ''}`, day);
  const id = newId();
  const count = 'COALESCE((SELECT n FROM visits WHERE day = ?5 AND visitor = ?6), 0)';
  const add = (who) =>
    db
      .prepare(
        `INSERT INTO visits (day, visitor, n) SELECT ?1, ?2, 1 WHERE EXISTS (SELECT 1 FROM asks WHERE id = ?3)
         ON CONFLICT (day, visitor) DO UPDATE SET n = n + 1`,
      )
      .bind(day, who, id);
  const [saved, , , used] = await db.batch([
    db
      .prepare(
        `INSERT INTO asks (id, mail, job, created) SELECT ?1, ?2, ?3, ?4
         WHERE ${count} < ?7 AND COALESCE((SELECT n FROM visits WHERE day = ?5 AND visitor = 'descargas'), 0) < ?8`,
      )
      .bind(id, mail, job, now, day, visitor, ASKS_VISITOR, ASKS_DAY),
    add(visitor),
    add('descargas'),
    db.prepare('SELECT n FROM visits WHERE day = ?1 AND visitor = ?2').bind(day, visitor),
  ]);
  if (!saved.meta.changes) throw new Fail(429, (used.results[0]?.n ?? 0) >= ASKS_VISITOR ? 'visitor' : 'daily');
  return { ok: true };
}

/** Cambia el código del correo por una llave propia de este equipo. */
async function openAccess(request, db, now) {
  const { code } = await readJson(request, MAX_SMALL);
  need(typeof code === 'string' && CODE.test(code));
  const link = hex(await sha256(code));
  const key = newId();
  const live = 'hash = ?1 AND uses > 0 AND expires > ?2';
  const [made] = await db.batch([
    db.prepare(`INSERT INTO devices (hash, who, seen) SELECT ?3, who, ?2 FROM links WHERE ${live}`).bind(link, now, hex(await sha256(key))),
    db.prepare(`UPDATE links SET uses = uses - 1 WHERE ${live}`).bind(link, now),
  ]);
  if (!made.meta.changes) throw gone();
  return { key };
}

/** ok es false solo si el equipo dejó de estar autorizado: una falla nunca se confunde con eso. */
async function checkAccess(request, db, now) {
  const { key } = await readJson(request, MAX_SMALL);
  need(typeof key === 'string' && CODE.test(key));
  const hash = hex(await sha256(key));
  const [found] = await db.batch([
    db.prepare('SELECT 1 AS yes FROM devices WHERE hash = ?1').bind(hash),
    db.prepare('UPDATE devices SET seen = ?2 WHERE hash = ?1 AND seen < ?3').bind(hash, now, now - 24 * HOUR),
  ]);
  return { ok: found.results.length > 0 };
}

/** El servidor de cálculo resolvió un pedido de acceso: con enlace si está autorizado, sin nada si no. */
async function settleAsk(request, db, id, now) {
  const { hash, who } = await readJson(request, MAX_SMALL);
  const drop = db.prepare('DELETE FROM asks WHERE id = ?1').bind(id);
  if (hash === undefined) {
    await drop.run();
    return { ok: true };
  }
  need(typeof hash === 'string' && HASH.test(hash) && typeof who === 'string' && WHO.test(who));
  const out = await db.batch([
    db
      .prepare(
        `INSERT INTO links (hash, who, uses, expires) SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (SELECT 1 FROM asks WHERE id = ?5)
         ON CONFLICT (hash) DO NOTHING`,
      )
      .bind(hash, who, LINK_DEVICES, now + LINK_HOURS * HOUR, id),
    drop,
    // si se repite el aviso porque no llegó la respuesta, el enlace ya está
    db.prepare('SELECT 1 AS yes FROM links WHERE hash = ?1').bind(hash),
  ]);
  if (!out[2].results.length) throw gone();
  return { ok: true };
}

/** Vence lo viejo y, si vino la lista de personas, deja sin acceso a quien ya no está. */
function tidyAccess(db, now, people) {
  const out = [
    db.prepare('DELETE FROM asks WHERE created <= ?1').bind(now - ASK_HOURS * HOUR),
    db.prepare('DELETE FROM links WHERE expires <= ?1').bind(now),
    db.prepare('DELETE FROM devices WHERE seen <= ?1').bind(now - DEVICE_DAYS * 24 * HOUR),
  ];
  if (people === undefined) return out;
  need(Array.isArray(people) && people.length <= PEOPLE_MAX && people.every((p) => typeof p === 'string' && WHO.test(p)));
  for (const table of ['links', 'devices']) {
    out.push(db.prepare(`DELETE FROM ${table} WHERE who NOT IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(people)));
  }
  return out;
}

/* ------------------------------------------------------------------ servidor de cálculo */

/** Los que dejaron de dar señales vuelven a la cola o, agotados los intentos, fallan. */
function reviveStale(db, now, limit = now - STALE_MS) {
  return [
    db
      .prepare(
        `UPDATE jobs SET state = 'failed', fail = 'timeout', updated = ?1, expires = ?2, spec = NULL, key = NULL, visitor = NULL
         WHERE state = 'running' AND updated <= ?3 AND tries >= ?4`,
      )
      .bind(now, now + REGLAS.limits.keepHours * HOUR, limit, MAX_TRIES),
    db
      .prepare("UPDATE jobs SET state = 'queued', progress = 0, updated = ?1 WHERE state = 'running' AND updated <= ?2")
      .bind(now, limit),
  ];
}

async function claim(request, db, now) {
  const { max, fresh = false } = await readJson(request, MAX_SMALL);
  need(Number.isInteger(max) && max >= 0 && typeof fresh === 'boolean');
  const out = await db.batch([
    db.prepare('SELECT id, mail, job FROM asks WHERE created > ?1 ORDER BY created LIMIT ?2').bind(now - ASK_HOURS * HOUR, ASKS_CLAIM),
    // recién arrancado, lo que figure en curso se cortó: hay un solo servidor
    ...reviveStale(db, now, fresh ? now : undefined),
    db
      .prepare(
        `UPDATE jobs SET state = 'running', progress = 0, tries = tries + 1, updated = ?1,
                summary = NULL, tracks = NULL, fields = NULL
         WHERE id IN (SELECT id FROM jobs WHERE state = 'queued' AND expires > ?1 ORDER BY created LIMIT ?2)
         RETURNING id, name, spec, salt, key, created, tries`,
      )
      .bind(now, Math.min(max, 10)),
  ]);
  const rows = out.at(-1).results.sort((a, b) => a.created - b.created);
  return {
    jobs: rows.map((r) => ({
      id: r.id,
      name: r.name,
      spec: JSON.parse(r.spec),
      ...(r.key === null ? {} : { lock: { salt: r.salt, key: r.key } }),
      created: iso(r.created),
      tries: r.tries,
    })),
    // siguen anotados hasta que se resuelven: un corte no pierde ninguno
    asks: out[0].results,
  };
}

async function update(request, env, id, now) {
  const body = await readJson(request, MAX_SMALL);
  const db = env.DB;
  const row = await findJob(db, id, now);
  if (body.state !== undefined) {
    need(body.state === 'failed' && FAILS.includes(body.fail));
    if (row.state === 'failed') return { ok: true };
    const r = await db
      .prepare(
        `UPDATE jobs SET state = 'failed', fail = ?1, updated = ?2, expires = ?3, spec = NULL, key = NULL, visitor = NULL
         WHERE id = ?4 AND state = 'running'`,
      )
      .bind(body.fail, now, now + REGLAS.limits.keepHours * HOUR, id)
      .run();
    if (!r.meta.changes) throw gone();
    await dropParts(env, id);
  } else {
    need(within(body.progress, 0, 100));
    const r = await db
      .prepare("UPDATE jobs SET progress = ?1, updated = ?2 WHERE id = ?3 AND state = 'running'")
      .bind(Math.round(body.progress), now, id)
      .run();
    if (!r.meta.changes) throw gone();
  }
  return { ok: true };
}

async function putPart(request, env, id, part, now) {
  const size = Number(request.headers.get('content-length'));
  need(Number.isInteger(size) && size > 0 && size <= MAX_PART && request.body);
  const row = await findJob(env.DB, id, now);
  if (row.state !== 'running') throw gone();
  const key = partKey(id, part);
  // el margen cubre el tiempo entre la subida y el «done», desde el que se cuentan las keepHours
  await env.KV.put(key, request.body, { expirationTtl: (REGLAS.limits.keepHours + 2) * 3600 });
  // part sale de PARTS, no del pedido
  const r = await env.DB.prepare(`UPDATE jobs SET ${part} = ?1, updated = ?2 WHERE id = ?3 AND state = 'running'`)
    .bind(size, now, id)
    .run();
  if (!r.meta.changes) {
    await env.KV.delete(key);
    throw gone();
  }
  return { ok: true };
}

async function finish(request, db, id, now) {
  const { bytes } = await readJson(request, MAX_SMALL);
  need(isObject(bytes));
  const row = await findJob(db, id, now);
  if (row.state === 'ready') return { ok: true };
  if (row.state !== 'running') throw gone();
  need(PARTS.every((part) => row[part] !== null && bytes[part] === row[part]));
  const r = await db
    .prepare(
      `UPDATE jobs SET state = 'ready', progress = 100, done = ?1, updated = ?1, expires = ?2,
              spec = NULL, key = NULL, visitor = NULL
       WHERE id = ?3 AND state = 'running' AND summary IS NOT NULL AND tracks IS NOT NULL AND fields IS NOT NULL`,
    )
    .bind(now, now + REGLAS.limits.keepHours * HOUR, id)
    .run();
  if (!r.meta.changes) throw gone();
  return { ok: true };
}

async function beat(request, db, now) {
  const { sources, notices, people } = await readJson(request, MAX_BEAT);
  need(isObject(sources) && Array.isArray(notices));
  const day = dayOf(now);
  const known = Object.fromEntries(Object.entries(sources).filter(([key]) => SOURCES.includes(key)));
  const out = await db.batch([
    db
      .prepare("INSERT INTO meta (k, v) VALUES ('beat', ?1) ON CONFLICT (k) DO UPDATE SET v = excluded.v")
      .bind(JSON.stringify({ seen: iso(now), sources: known, notices })),
    db.prepare('DELETE FROM jobs WHERE expires <= ?1').bind(now),
    db.prepare('DELETE FROM daily WHERE day < ?1').bind(day),
    db.prepare('DELETE FROM visits WHERE day < ?1').bind(day),
    ...reviveStale(db, now),
    ...tidyAccess(db, now, people),
    db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'queued' AND expires > ?1").bind(now),
    db.prepare("SELECT COUNT(*) AS n FROM jobs WHERE state = 'running' AND expires > ?1").bind(now),
  ]);
  return { queued: out.at(-2).results[0].n, running: out.at(-1).results[0].n };
}

/* ------------------------------------------------------------------ rutas */

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });

function allowedOrigin(origin, env) {
  if (!origin) return false;
  if (origin === WEB_ORIGIN) return true;
  return String(env.ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean)
    .some((o) => (o.endsWith(':*') ? origin.startsWith(o.slice(0, -1)) && /^\d+$/.test(origin.slice(o.length - 1)) : origin === o));
}

async function workerRoute(request, env, path, now) {
  if (!env.SECRETO) throw new Fail(503, 'unavailable');
  const auth = request.headers.get('authorization') ?? '';
  if (!(await sameSecret(auth, `Bearer ${env.SECRETO}`))) throw forbidden();
  const { method } = request;
  if (method === 'POST' && path === 'claim') return json(await claim(request, env.DB, now));
  if (method === 'POST' && path === 'beat') return json(await beat(request, env.DB, now));
  const ask = /^access\/([a-z2-7]{26})$/.exec(path);
  if (method === 'POST' && ask) return json(await settleAsk(request, env.DB, ask[1], now));
  const m = /^jobs\/([a-z2-7]{26})(?:\/(summary|tracks|fields|done))?$/.exec(path);
  if (m) {
    const [, id, tail] = m;
    if (method === 'POST' && !tail) return json(await update(request, env, id, now));
    if (method === 'DELETE' && !tail) {
      // quien administra puede borrar cualquier pedido: los nombres son públicos
      await findJob(env.DB, id, now);
      await env.DB.prepare('DELETE FROM jobs WHERE id = ?1').bind(id).run();
      await dropParts(env, id);
      return json({ ok: true });
    }
    if (method === 'POST' && tail === 'done') return json(await finish(request, env.DB, id, now));
    if (method === 'PUT' && tail && tail !== 'done') return json(await putPart(request, env, id, tail, now));
  }
  throw gone();
}

async function route(request, env, allowed) {
  // reloj inyectable para las pruebas
  const now = env.NOW ? env.NOW() : Date.now();
  const { pathname } = new URL(request.url);
  const { method } = request;
  if (pathname.startsWith('/v1/worker/')) return workerRoute(request, env, pathname.slice('/v1/worker/'.length), now);

  // otra página no puede crear ni borrar pedidos con el navegador de un visitante
  if (method !== 'GET' && request.headers.has('origin') && !allowed) throw forbidden();
  if (method === 'GET' && pathname === '/v1/status') return json(await status(env.DB, now));
  if (pathname === '/v1/jobs') {
    if (method === 'GET') return json(await listJobs(env.DB, now));
    if (method === 'POST') return json(await createJob(request, env, now), 201);
  }
  if (method === 'POST' && pathname === '/v1/access') return json(await askAccess(request, env, now), 202);
  if (method === 'POST' && pathname === '/v1/access/open') return json(await openAccess(request, env.DB, now), 201);
  if (method === 'POST' && pathname === '/v1/access/check') return json(await checkAccess(request, env.DB, now));
  const m = /^\/v1\/jobs\/([a-z2-7]{26})(?:\/(summary|tracks|fields))?$/.exec(pathname);
  if (m) {
    const [, id, part] = m;
    if (part && method === 'GET') return getPart(env, id, part, now);
    if (!part && method === 'GET') return json(await jobCard(env.DB, await findJob(env.DB, id, now), now));
    if (!part && method === 'DELETE') {
      await removeJob(request, env, id, now);
      return new Response(null, { status: 204 });
    }
  }
  throw gone();
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('origin');
    const allowed = allowedOrigin(origin, env);
    let response;
    if (request.method === 'OPTIONS') {
      response = new Response(null, { status: 204 });
      if (allowed) {
        response.headers.set('access-control-allow-methods', 'GET, POST, DELETE');
        response.headers.set('access-control-allow-headers', 'content-type, x-owner');
        response.headers.set('access-control-max-age', '86400');
      }
    } else {
      try {
        response = await route(request, env, allowed);
      } catch (e) {
        if (e instanceof Fail) response = json({ error: e.code }, e.status);
        else {
          console.error(e);
          response = json({ error: 'unavailable' }, 503);
        }
      }
    }
    const h = response.headers;
    if (allowed) h.set('access-control-allow-origin', origin);
    h.set('vary', 'Origin');
    h.set('x-content-type-options', 'nosniff');
    if (!h.has('cache-control')) h.set('cache-control', 'no-store');
    return response;
  },
};
