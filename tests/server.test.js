// Starts server.py on a free port and checks its responses.
// Skipped when python3 isn't installed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const hasPython = spawnSync('python3', ['--version']).status === 0;
let proc;
let base;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

before(async () => {
  if (!hasPython) return;
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  proc = spawn('python3', ['server.py'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error('server.py did not start');
});

after(() => proc?.kill());

test('health check reports the version from package.json', { skip: !hasPython && 'python3 not installed' }, async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, version: pkg.version });
});

test('serves the app and refuses paths outside static/', { skip: !hasPython && 'python3 not installed' }, async () => {
  const home = await fetch(`${base}/`);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /<title>NC Viewer<\/title>/);
  const out = await fetch(`${base}/%2e%2e/server.py`);
  assert.equal(out.status, 404);
});
