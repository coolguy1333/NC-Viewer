// Loads the app in headless Chromium (Playwright) with and without WebGL.
// Skipped when Playwright or python3 isn't installed, unless REQUIRE_BROWSER=1 (set in CI),
// which turns a missing browser into a failure so the test can't silently stop running.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
let chromium = null;
try { ({ chromium } = createRequire(import.meta.url)('playwright')); } catch { /* not installed */ }
const hasPython = spawnSync('python3', ['--version']).status === 0;
const missing = !chromium ? 'Playwright not installed' : !hasPython ? 'python3 not installed' : '';
if (missing && process.env.REQUIRE_BROWSER === '1') throw new Error(`browser tests required but ${missing}`);
const skip = missing || false;

const NO_WEBGL = ['--disable-webgl', '--disable-webgl2', '--disable-3d-apis'];
let server, base, browser;

function freePort() {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
    s.on('error', reject);
  });
}

before(async () => {
  if (skip) return;
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn('python3', ['server.py'], { cwd: root, env: { ...process.env, PORT: String(port) }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) {
    try { if ((await fetch(`${base}/api/health`)).ok) break; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 100));
  }
});

after(async () => {
  await browser?.close();
  server?.kill();
});

/** A fresh page that records uncaught errors and console errors. */
async function openPage(args) {
  await browser?.close();
  browser = await chromium.launch({ args });
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
  return { context, page, errors };
}

const editorText = (page) => page.evaluate(() => window.ncviewer.editor.value);
// polling, not requestAnimationFrame: software 3D (SwiftShader) makes frames slow
const waitForProgram = (page, text) => page.waitForFunction((t) => document.getElementById('progMeta').textContent.includes(t), text, { polling: 100 });
const waitForEditor = (page, text) => page.waitForFunction((t) => window.ncviewer.editor.value === t, text, { polling: 100 });

test('the app works without WebGL and says the 3D view is unavailable', { skip, timeout: 60000 }, async () => {
  const { context, page, errors } = await openPage(NO_WEBGL);
  await page.goto(`${base}/`);
  await waitForProgram(page, 'lines');
  assert.equal(await page.evaluate(() => {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  }), false, 'WebGL should be off in this browser');

  // the note in the 3D panel, and the 3D-only controls hidden
  const note = page.locator('#viewport .no3d');
  assert.equal(await note.isVisible(), true);
  assert.match(await note.textContent(), /3D view not available/);
  assert.match(await note.textContent(), /hardware acceleration/);
  assert.match(await note.textContent(), /checks.*still work/);
  for (const sel of ['.playbar', '.view-tools', '#hud', '#legend', '#quickstart']) {
    assert.equal(await page.locator(sel).isVisible(), false, `${sel} should be hidden`);
  }

  // lists are filled in
  assert.ok((await page.locator('#demoSelect option').count()) > 10, 'Examples list is filled');
  assert.ok((await page.locator('#stMaterial option').count()) > 3, 'Material list is filled');

  // examples load and get checked (a lathe one too: it uses its own stock model)
  await page.selectOption('#demoSelect', 'lathe');
  await waitForProgram(page, 'Lathe');
  assert.match(await editorText(page), /G71/);
  assert.ok((await page.locator('#issueList li').count()) > 0, 'Checks list is filled');
  assert.notEqual((await page.textContent('#verdict')).trim(), 'Paste a program');

  // open a file
  const file = 'G21 G90\nT1 M6\nS8000 M3\nG0 X0 Y0 Z5\nG1 Z-1 F200\nG1 X20\nG1 Y20\nM30\n';
  await page.setInputFiles('#fileInput', { name: 'part.nc', mimeType: 'text/plain', buffer: Buffer.from(file) });
  await waitForEditor(page, file);
  await waitForProgram(page, '9 lines · mm · Mill');

  // paste from the clipboard
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const pasted = 'G20\nG0 X1 Y1\nG1 Z-0.1 F10\nG2 X2 Y2 I1 J0\nM30\n';
  await page.evaluate((t) => navigator.clipboard.writeText(t), pasted);
  await page.click('#btnPaste');
  await waitForEditor(page, pasted);
  await waitForProgram(page, '6 lines · in · Mill');

  // every side tab still works
  for (const tab of ['tools', 'stats', 'settings', 'stock']) {
    await page.click(`.tabs button[data-tab="${tab}"]`);
    assert.equal(await page.locator(`.tab[data-tab="${tab}"]`).isVisible(), true, `${tab} tab opens`);
  }
  await page.click('.tabs button[data-tab="tools"]');
  assert.ok((await page.locator('.tool-card').count()) > 0, 'Tools tab lists the tools');
  assert.equal(await page.locator('.tool-card .thumb').first().isVisible(), false, 'no tool picture without WebGL');
  await page.click('.tabs button[data-tab="stats"]');
  assert.match(await page.textContent('#stats'), /Estimated run time/);
  await page.click('.tabs button[data-tab="stock"]');
  await page.selectOption('#stOriginXY', 'custom');
  assert.equal(await page.locator('#stCustom').isVisible(), true, 'custom origin fields show up');

  // playback keys do nothing instead of throwing
  await page.locator('body').press('Space');
  await page.locator('body').press('ArrowRight');
  assert.equal(await page.evaluate(() => window.ncviewer.state.playing), false);

  // the G-code reference
  const ref = await context.newPage();
  ref.on('pageerror', (e) => errors.push(`reference pageerror: ${e.message}`));
  await ref.goto(`${base}/reference.html`);
  assert.match(await ref.title(), /G-code Reference/);

  assert.deepEqual(errors, []);
});

// Software WebGL (SwiftShader) takes ~20 s when idle but far longer when the shared homelab
// runner is busy with other repos' jobs, so the limit has headroom.
test('with WebGL the 3D view and playback controls are shown', { skip, timeout: 180000 }, async () => {
  const { page, errors } = await openPage(['--enable-unsafe-swiftshader', '--use-angle=swiftshader']);
  await page.goto(`${base}/`);
  await waitForProgram(page, 'lines');
  assert.equal(await page.locator('#viewport canvas').count(), 1);
  assert.equal(await page.locator('#viewport .no3d').count(), 0);
  assert.equal(await page.locator('.playbar').isVisible(), true);
  assert.equal(await page.locator('.view-tools').isVisible(), true);
  await page.click('#pbPlay');
  assert.equal(await page.evaluate(() => window.ncviewer.state.playing), true);

  // loading programs again and again must not pile up GPU memory (geometries, textures)
  const gpu = () => page.evaluate(() => { const m = window.ncviewer.viewer.renderer.info.memory; return [m.geometries, m.textures]; });
  const loadAll = async () => {
    for (const d of ['bracket', 'lathe', 'laser']) {
      await page.selectOption('#demoSelect', d);
      await page.waitForFunction((n) => window.ncviewer.editor.value.length > 0 && document.getElementById('progMeta').textContent.includes(n), d === 'lathe' ? 'Lathe' : d === 'laser' ? 'Laser' : 'Mill', { polling: 100 });
      await page.click('#pbEnd');
    }
  };
  await loadAll();
  const first = await gpu();
  await loadAll();
  await loadAll();
  assert.deepEqual(await gpu(), first);
  assert.deepEqual(errors, []);
});
