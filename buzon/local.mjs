/**
 * El buzón corriendo en Node para desarrollo: D1 sobre node:sqlite y KV en memoria.
 * Uso: node buzon/local.mjs [puerto]     (SECRETO, ORIGINS y ARCHIVO por variables de entorno)
 * Con ARCHIVO la base y el KV quedan en ese archivo SQLite y sobreviven a un reinicio; sin él, en memoria.
 */
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import worker from './worker.js';

const read = (name) => readFileSync(new URL(name, import.meta.url), 'utf8');

export function checkRules() {
  const match = /\/\*REGLAS\*\/([\s\S]*?)\/\*FIN REGLAS\*\//.exec(read('./worker.js'));
  if (!match || !isDeepStrictEqual(JSON.parse(match[1]), JSON.parse(read('../reglas.json')))) {
    throw new Error('La constante REGLAS de worker.js no coincide con reglas.json');
  }
}

export function createD1(file = ':memory:') {
  const db = new DatabaseSync(file);
  db.exec(read('./esquema.sql'));
  const total = db.prepare('SELECT total_changes() AS n');
  const log = [];

  const execute = (sql, args) => {
    log.push({ sql, args });
    const before = total.get().n;
    const statement = db.prepare(sql);
    const results = statement.all(...bindings(sql, args)).map((row) => ({ ...row }));
    const changes = total.get().n - before;
    return { success: true, results, meta: { changes, rows_written: changes, rows_read: results.length, duration: 0 } };
  };

  const statement = (sql, args = []) => ({
    sql,
    args,
    bind: (...values) => {
      if (values.some((v) => v === undefined)) throw new TypeError('D1_TYPE_ERROR: undefined');
      return statement(sql, values);
    },
    async all() {
      await null;
      return execute(sql, args);
    },
    run() {
      return this.all();
    },
    async first(column) {
      const row = (await this.all()).results[0] ?? null;
      return column === undefined || row === null ? row : row[column];
    },
  });

  return {
    db,
    log,
    prepare: (sql) => statement(sql),
    // como en D1, el lote entero es una transacción
    async batch(statements) {
      await null;
      db.exec('BEGIN');
      try {
        const out = statements.map((s) => execute(s.sql, s.args));
        db.exec('COMMIT');
        return out;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

/** node:sqlite toma ?1, ?2… como parámetros con nombre; D1 los toma por posición. */
function bindings(sql, args) {
  return /\?\d/.test(sql) ? [Object.fromEntries(args.map((v, i) => [`?${i + 1}`, v]))] : args;
}

/** Lo que createKV usa de un Map, guardado en una tabla. */
function storedMap(db) {
  db.exec('CREATE TABLE IF NOT EXISTS _kv (k TEXT PRIMARY KEY, body BLOB NOT NULL, expires REAL NOT NULL)');
  return {
    get: (k) => db.prepare('SELECT body, expires FROM _kv WHERE k = ?').get(k),
    set: (k, v) => db.prepare('INSERT OR REPLACE INTO _kv (k, body, expires) VALUES (?, ?, ?)').run(k, v.body, v.expires),
    delete: (k) => db.prepare('DELETE FROM _kv WHERE k = ?').run(k),
    keys: () => db.prepare('SELECT k FROM _kv').all().map((row) => row.k),
    get size() {
      return db.prepare('SELECT COUNT(*) AS n FROM _kv').get().n;
    },
  };
}

export function createKV(now = Date.now, db) {
  const data = db ? storedMap(db) : new Map();
  const count = { put: 0, get: 0, delete: 0 };
  return {
    data,
    count,
    async put(key, value, { expirationTtl } = {}) {
      if (expirationTtl !== undefined && expirationTtl < 60) throw new Error('expirationTtl < 60');
      const body = new Uint8Array(await new Response(value).arrayBuffer());
      if (body.length > 25 * 1024 * 1024) throw new Error('valor de más de 25 MiB');
      count.put++;
      data.set(key, { body, expires: expirationTtl ? now() + expirationTtl * 1000 : Infinity });
    },
    async get(key, type = 'text') {
      count.get++;
      const item = data.get(key);
      if (!item || item.expires <= now()) return null;
      const kind = typeof type === 'string' ? type : type.type;
      const response = new Response(item.body);
      if (kind === 'stream') return response.body;
      if (kind === 'arrayBuffer') return response.arrayBuffer();
      return kind === 'json' ? response.json() : response.text();
    },
    async delete(key) {
      count.delete++;
      data.delete(key);
    },
  };
}

export function createEnv({ secret = 'local', origins = '', now, file } = {}) {
  const d1 = createD1(file);
  const env = { DB: d1, KV: createKV(now, file && d1.db), SECRETO: secret, ORIGINS: origins };
  if (now) env.NOW = now;
  return env;
}

export async function startServer({ port = 5195, env = createEnv() } = {}) {
  const server = createServer(async (req, res) => {
    try {
      const headers = new Headers();
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
      if (!headers.has('cf-connecting-ip')) headers.set('cf-connecting-ip', req.socket.remoteAddress ?? '');
      const hasBody = req.method !== 'GET' && req.method !== 'HEAD';
      const request = new Request(`http://127.0.0.1${req.url}`, {
        method: req.method,
        headers,
        body: hasBody ? Readable.toWeb(req) : null,
        duplex: 'half',
      });
      const response = await worker.fetch(request, env);
      // lo que quede sin leer del cuerpo se descarta para no trabar la conexión
      if (hasBody && !request.bodyUsed) req.resume();
      res.writeHead(response.status, Object.fromEntries(response.headers));
      if (response.body) await pipeline(Readable.fromWeb(response.body), res);
      else res.end();
    } catch (e) {
      console.error(e);
      res.destroy();
    }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok));
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  checkRules();
  const port = Number(process.argv[2] ?? 5195);
  const origins = ['http://127.0.0.1:*', 'http://localhost:*', process.env.ORIGINS].filter(Boolean).join(',');
  const file = process.env.ARCHIVO || undefined;
  await startServer({ port, env: createEnv({ secret: process.env.SECRETO || 'local', origins, file }) });
  console.log(`buzón local en http://127.0.0.1:${port}/v1/status`);
}
