// Starts server.py on a free port and checks its responses.
// Skipped when python3 isn't installed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer, connect } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const hasPython = spawnSync('python3', ['--version']).status === 0;
const skip = !hasPython && 'python3 not installed';
const procs = [];
let base;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

async function startServer(env = {}) {
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const proc = spawn('python3', ['server.py'], { cwd: root, env: { ...process.env, PORT: String(port), ...env }, stdio: 'ignore' });
  procs.push(proc);
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${url}/api/health`)).ok) return { url, port, proc }; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server.py did not start');
}

/** Raw HTTP request (fetch refuses some of the odd requests we want to send). */
function rawRequest(port, text, { waitForClose = true } = {}) {
  return new Promise((resolve, reject) => {
    const sock = connect(port, '127.0.0.1');
    let data = '';
    const t0 = Date.now();
    sock.on('data', (d) => { data += d; });
    sock.on('error', reject);
    sock.on('close', () => resolve({ data, ms: Date.now() - t0 }));
    sock.on('connect', () => { sock.write(text); if (!waitForClose) sock.end(); });
  });
}

before(async () => {
  if (hasPython) base = await startServer();
});

after(() => { for (const p of procs) p.kill(); });

test('health check reports the version from package.json', { skip }, async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const res = await fetch(`${base.url}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: pkg.version });
});

test('serves the app and refuses paths outside static/', { skip }, async () => {
  const home = await fetch(`${base.url}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>NC Viewer<\/title>/);
  assert.equal((await fetch(`${base.url}/%2e%2e/server.py`)).status, 404);
});

test('a NUL byte in the path is a plain 404, not a crash', { skip }, async () => {
  for (const p of ['/%00', '/js/ma%00in.js', '/index.html%00.js', '/%00/']) {
    const res = await fetch(`${base.url}${p}`);
    assert.equal(res.status, 404, p);
    assert.equal(await res.text(), 'Not found');
  }
  assert.equal((await fetch(`${base.url}/api/health`)).status, 200); // still serving
});

test('CSP allows the import map by hash instead of unsafe-inline', { skip }, async () => {
  const res = await fetch(`${base.url}/`);
  const csp = res.headers.get('content-security-policy');
  const scriptSrc = csp.split(';').map((s) => s.trim()).find((s) => s.startsWith('script-src'));
  assert.ok(!scriptSrc.includes('unsafe-inline'), scriptSrc);
  const html = readFileSync(new URL('../static/index.html', import.meta.url), 'utf8');
  const importMap = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
  const hash = createHash('sha256').update(importMap, 'utf8').digest('base64');
  assert.ok(scriptSrc.includes(`'sha256-${hash}'`), scriptSrc);
  // every inline script in every page is covered
  for (const page of ['index.html', 'reference.html']) {
    const text = readFileSync(new URL(`../static/${page}`, import.meta.url), 'utf8');
    for (const m of text.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)) {
      const h = createHash('sha256').update(m[1], 'utf8').digest('base64');
      assert.ok(scriptSrc.includes(`'sha256-${h}'`), `${page} inline script not in CSP`);
    }
  }
});

test('request timeout defaults to 15 s', { skip }, () => {
  const r = spawnSync('python3', ['-c', 'import server; print(server.Handler.timeout)'], { cwd: root, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), '15.0');
});

test('a client that stalls is dropped after REQUEST_TIMEOUT', { skip }, async () => {
  const srv = await startServer({ REQUEST_TIMEOUT: '1' });
  const { ms } = await rawRequest(srv.port, 'GET / HTTP/1.1\r\nHost: x\r\n'); // never finishes the headers
  assert.ok(ms < 5000, `connection held for ${ms} ms`);
  assert.equal((await fetch(`${srv.url}/api/health`)).status, 200); // server still fine
});

test('ETag revalidation understands lists and weak tags', { skip }, async () => {
  const first = await fetch(`${base.url}/js/main.js`);
  const etag = first.headers.get('etag');
  assert.ok(etag);
  for (const inm of [etag, `"nope", ${etag}`, `W/${etag}`, '*']) {
    const res = await fetch(`${base.url}/js/main.js`, { headers: { 'If-None-Match': inm } });
    assert.equal(res.status, 304, inm);
    assert.ok(res.headers.get('content-security-policy'), '304 keeps the security headers');
  }
  assert.equal((await fetch(`${base.url}/js/main.js`, { headers: { 'If-None-Match': '"other"' } })).status, 200);
});

test('unsupported methods get 405', { skip }, async () => {
  for (const method of ['POST', 'PUT', 'DELETE', 'OPTIONS']) {
    const res = await fetch(`${base.url}/`, { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
  }
});

test('invalid PORT / REQUEST_TIMEOUT exit with a clear message', { skip }, () => {
  for (const env of [{ PORT: 'abc' }, { PORT: '70000' }, { REQUEST_TIMEOUT: '0' }, { REQUEST_TIMEOUT: 'nan' }]) {
    const r = spawnSync('python3', ['server.py'], { cwd: root, env: { ...process.env, ...env }, encoding: 'utf8', timeout: 5000 });
    assert.notEqual(r.status, 0, JSON.stringify(env));
    assert.match(r.stderr, /must be a number/, JSON.stringify(env));
    assert.doesNotMatch(r.stderr, /Traceback/);
  }
});
