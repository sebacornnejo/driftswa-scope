import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../desplegar.py', import.meta.url));
const python = existsSync('/usr/bin/python3') ? '/usr/bin/python3' : 'python3';
const TOKEN = 'token-de-mentira-123';

/** Imita los extremos de la API que usa el despliegue. */
async function fakeCloudflare() {
  const state = { db: [], kv: [], scripts: [], subdomain: null, writes: [], metadata: null, sql: '' };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url, 'http://x');
    const send = (status, result, errors = []) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ success: status < 300, result, errors, result_info: { total_count: result?.length ?? 0 } }));
    };
    if (url.pathname === '/v1/status') return res.end('{"v":1}');
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return send(403, null, [{ code: 9109, message: 'no' }]);
    const path = url.pathname.replace('/client/v4', '');
    if (req.method !== 'GET') state.writes.push(`${req.method} ${path}`);
    const route = `${req.method} ${path.replace('/accounts/acc', '')}`;
    switch (route) {
      case 'GET /accounts':
        return send(200, [{ id: 'acc', name: 'cuenta' }]);
      case 'GET /d1/database':
        return send(200, state.db);
      case 'POST /d1/database':
        state.db.push({ uuid: 'db-1', name: JSON.parse(body).name });
        return send(200, state.db[0]);
      case 'POST /d1/database/db-1/query':
        state.sql = JSON.parse(body).sql;
        return send(200, []);
      case 'GET /storage/kv/namespaces':
        return send(200, state.kv);
      case 'POST /storage/kv/namespaces':
        state.kv.push({ id: 'kv-1', title: JSON.parse(body).title });
        return send(200, state.kv[0]);
      case 'GET /workers/scripts':
        return send(200, state.scripts);
      case 'PUT /workers/scripts/driftswa-buzon': {
        const form = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
        const part = (name) => (typeof form.get(name) === 'string' ? form.get(name) : form.get(name).text());
        state.metadata = JSON.parse(await part('metadata'));
        state.code = await part('worker.js');
        state.scripts = [{ id: 'driftswa-buzon' }];
        return send(200, {});
      }
      case 'GET /workers/subdomain':
        return state.subdomain ? send(200, { subdomain: state.subdomain }) : send(404, null, [{ code: 10007, message: 'sin' }]);
      case 'PUT /workers/subdomain':
        state.subdomain = JSON.parse(body).subdomain;
        return send(200, {});
      case 'POST /workers/scripts/driftswa-buzon/subdomain':
        return send(200, JSON.parse(body));
      default:
        return send(404, null, [{ code: 7003, message: route }]);
    }
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { state, server, base: `http://127.0.0.1:${server.address().port}` };
}

test('despliegue contra un Cloudflare de mentira', async (t) => {
  const cf = await fakeCloudflare();
  const dir = mkdtempSync(join(tmpdir(), 'buzon-'));
  t.after(() => {
    cf.server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  writeFileSync(join(dir, 'cloudflare'), `${TOKEN}\n`, { mode: 0o600 });
  const seen = [];
  const run = (...extra) =>
    new Promise((done) => {
      const args = [script, '--api', `${cf.base}/client/v4`, '--config', dir, '--url', cf.base, '--espera', '0', ...extra];
      execFile(python, args, (error, stdout, stderr) => {
        seen.push(stdout + stderr);
        done({ code: error?.code ?? 0, out: stdout + stderr });
      });
    });
  const config = () => JSON.parse(readFileSync(join(dir, 'buzon.json'), 'utf8'));

  const review = await run('--revisar');
  assert.equal(review.code, 0, review.out);
  assert.match(review.out, /no existe/);
  assert.deepEqual(cf.state.writes, []);
  assert.ok(!existsSync(join(dir, 'buzon.json')));

  const without = await run();
  assert.equal(without.code, 1);
  assert.match(without.out, /--subdominio/);

  const first = await run('--subdominio', 'mi-sub', '--origenes', 'http://a.test');
  assert.equal(first.code, 0, first.out);
  const { secreto, url } = config();
  assert.equal(url, cf.base);
  assert.equal(secreto.length, 43);
  assert.equal(statSync(join(dir, 'buzon.json')).mode & 0o777, 0o600);
  assert.equal(cf.state.metadata.main_module, 'worker.js');
  assert.deepEqual(cf.state.metadata.bindings, [
    { type: 'd1', name: 'DB', id: 'db-1' },
    { type: 'kv_namespace', name: 'KV', namespace_id: 'kv-1' },
    { type: 'secret_text', name: 'SECRETO', text: secreto },
    { type: 'plain_text', name: 'ORIGINS', text: 'http://a.test' },
  ]);
  assert.equal(cf.state.code, readFileSync(new URL('../worker.js', import.meta.url), 'utf8'));
  assert.ok(cf.state.sql.includes('CREATE TABLE IF NOT EXISTS jobs') && !cf.state.sql.includes('--'));

  const again = await run();
  assert.equal(again.code, 0, again.out);
  assert.equal(config().secreto, secreto);
  assert.equal(config().origenes, 'http://a.test');
  assert.equal(cf.state.db.length, 1);
  assert.equal(cf.state.kv.length, 1);

  writeFileSync(join(dir, 'cloudflare'), 'otro-token-malo');
  const denied = await run();
  assert.equal(denied.code, 1);
  assert.match(denied.out, /HTTP 403/);

  for (const out of seen) {
    for (const hidden of [TOKEN, secreto, 'otro-token-malo']) assert.ok(!out.includes(hidden));
  }
});
