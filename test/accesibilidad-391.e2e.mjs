// 3.9.1: automated accessibility pass over the desktop UI (what a Narrator / 200 % zoom pass would look for, without a
// screen). Builds the desktop page, serves it from a local port with a stand-in for the Tauri bridge (window.orb) that
// forwards to a real engine with the fake agents, and runs axe-core (WCAG 2.0/2.1 A+AA and 2.2 AA) on the main views in
// light, dark and high contrast, plus the reflow (640 px wide, the same layout a 200 % zoom gives a 1280 px window).
// Fails on any serious or critical violation. Headless (Edge without a window on Windows). Run: npm run test:a11y
// ORB_A11Y_REPORT=1 prints every violation (also minor and moderate) without failing; ORB_A11Y_SHOTS=1 leaves a screenshot of each
// view in test-results/; ORB_A11Y_ONLY=reflow runs the 640 px part only.
import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fork, execFileSync } from 'node:child_process';
import { tempHome, ROOT, until } from './helpers.mjs';
import { TEST_MASTER } from './fixtures/e2e-flows.mjs';
import { blocking, summarize, AXE_TAGS } from './fixtures/a11y-axe.mjs';

const REPORT_ALL = process.env.ORB_A11Y_REPORT === '1';
const axeSource = fs.readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

const www = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-a11y-'));
execFileSync(process.execPath, [path.join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--outDir', www, '--logLevel', 'error'], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname); if (p === '/') p = '/index.html';
  const file = path.join(www, p);
  if (!file.startsWith(www) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404).end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));

const t = tempHome({});
const engine = fork(path.join(ROOT, 'src', 'engine', 'engine.mjs'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env } });
let n = 0; const pending = new Map(); let page = null;
engine.on('message', (m) => {
  if (m.type === 'reply') { const p = pending.get(m.id); pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error)); }
  if (m.type === 'event' && page) page.evaluate(([e, p]) => window.__orbFire?.(e, p), [m.event, m.payload]).catch(() => {});
});
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; pending.set(id, { resolve, reject }); engine.send({ type: 'call', id, method, params }); });
await new Promise((resolve, reject) => { engine.once('message', (m) => (m.type === 'started' && m.ok ? resolve() : reject(new Error(m.error)))); engine.send({ type: 'start', home: t.home, version: 'test' }); });

const browser = await chromium.launch({ channel: process.platform === 'win32' ? 'msedge' : 'chrome', headless: true });
let ctx = null;
const results = []; // { view, mode, violations }
const errors = [];
let step = 'inicio';
const close = async () => { try { await browser.close(); } catch { /* gone */ } try { engine.kill(); } catch { /* gone */ } server.close(); };

// A stand-in for src/ui/lib/tauri-bridge.js: the same window.orb shape, answered by the engine of this test. Whatever the
// page asks of the desktop shell (folder pickers, the updater, window buttons) answers nothing.
const BRIDGE = () => {
  const listeners = new Map();
  window.__orbFire = (e, p) => { for (const f of listeners.get(e) ?? []) f(p); for (const f of listeners.get('*') ?? []) f(e, p); };
  const none = async () => null;
  const engine = (m, p) => window.__orbCall(m, p ?? {});
  // Same keys as the real bridge (src/ui/lib/tauri-bridge.js), no more: a missing key must stay undefined (bridge.mobile!).
  window.orb = {
    call: engine,
    on: (e, f) => { if (!listeners.has(e)) listeners.set(e, new Set()); listeners.get(e).add(f); return () => listeners.get(e).delete(f); },
    info: async () => ({ version: 'test', home: 'x', needsSetup: false, previous: null, platform: 'win32', startError: null }),
    platform: 'win32', desktop: true,
    retryStart: none, setup: none, switchHome: none, previous: none, uninstall: none, pickFolder: none, pickAttachments: none, dictateWindows: none, pickProgram: none,
    pickFiles: none, openPath: none, openExternal: none, deleteProject: none, showBrowser: none, zoom: none, windowReady: none,
    windowControls: { act: none, onState: () => () => {} },
    openTerminal: (dir) => engine('app.openTerminal', { dir }), editors: () => engine('app.editors'),
    runAction: (a) => engine('app.runAction', a ?? {}), moreApps: () => engine('app.moreApps'),
    dictationEngines: () => engine('app.dictationEngines'), voiceEngine: () => engine('app.voiceEngine'),
    feedback: { capture: none, images: none, send: (d) => engine('app.feedbackSend', d ?? {}) },
    update: { get: none, check: none, download: none, install: none }, pathForFile: none
  };
};

async function open({ scheme = 'light', contrast = 'no-preference', width = 1360, height = 860 } = {}) {
  if (ctx) await ctx.close();
  ctx = await browser.newContext({ viewport: { width, height }, locale: 'es-ES', colorScheme: scheme, contrast, reducedMotion: 'reduce' });
  page = await ctx.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('__orbCall', (m, p) => call(m, p));
  await page.addInitScript(BRIDGE);
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForSelector('[data-testid=chat-input]');
  // transitions would hand getComputedStyle the half-way values: the focus check compares exact before/after styles
  await page.addStyleTag({ content: '*, *::before, *::after { transition: none !important; animation: none !important; scroll-behavior: auto !important; }' });
}

// axe runs on the whole page (dialogs are modal: the page behind is inert, so only what is open is checked)
async function scan(view, mode) {
  await page.waitForTimeout(400);
  if (process.env.ORB_A11Y_SHOTS === '1') await page.screenshot({ path: path.join(ROOT, 'test-results', `a11y-${mode}-${view}.png`) });
  const found = await page.evaluate(async ([source, tags]) => {
    if (!window.axe) (0, eval)(source);
    const r = await window.axe.run(document, { runOnly: { type: 'tag', values: tags }, resultTypes: ['violations'] });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.map((x) => ({ target: x.target.join(' '), html: x.html.slice(0, 160), why: x.failureSummary?.split('\n').slice(1).join(' ').slice(0, 200) })) }));
  }, [axeSource, AXE_TAGS]);
  results.push({ view, mode, violations: found });
  return found;
}

// Reflow and focus: at 640 px wide nothing may need a horizontal scroll (WCAG 1.4.10) and the focused control must not sit
// under a fixed bar (2.4.11).
async function reflow(view) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  if (wide > 1) results.push({ view, mode: 'reflow', violations: [{ id: 'reflow', impact: 'serious', help: 'content needs a horizontal scroll at 640 px', nodes: [{ target: 'html', html: `scrollWidth overflows by ${wide}px`, why: '' }] }] });
}


// Tab through the page: every control that takes the focus must stay on screen, must not be covered by another element
// (WCAG 2.4.11, focus not obscured) and must change how it looks when focused (2.4.7, focus visible).
// A dialog is left alone for the «looks different when focused» half: taking its focus away to compare styles can close it.
async function keyboardWalk(view, mode, { steps = 45, dialog = false } = {}) {
  await page.evaluate(() => { document.activeElement?.blur?.(); window.scrollTo(0, 0); });
  const bad = [];
  const seen = new Set();
  for (let i = 0; i < steps; i++) {
    await page.keyboard.press('Tab');
    await page.waitForTimeout(80); // a container that scrolls the focused control into view may do it smoothly
    const r = await page.evaluate((dialog) => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      // the control itself and up to three wrappers (a field draws its ring on the box around the input: :focus-within)
      const sig = () => { const parts = []; for (let n = el, i = 0; n && i < 4; n = n.parentElement, i++) { const s = getComputedStyle(n); parts.push([s.outlineStyle, s.outlineWidth, s.outlineColor, s.boxShadow, s.backgroundColor, s.borderColor, s.color, s.textDecorationLine, s.opacity].join('|')); } return parts.join('||'); };
      const on = sig();
      const box = el.getBoundingClientRect();
      const name = `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ''}${el.getAttribute('aria-label') ? `"${el.getAttribute('aria-label')}"` : ''}`;
      if (box.width === 0 || box.height === 0) return { name, key: name + box.x, skip: true };
      const inView = box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
      const cx = Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2)), cy = Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2));
      const top = document.elementFromPoint(cx, cy);
      const covered = inView && top && !(el === top || el.contains(top) || top.contains(el));
      let off = null;
      if (!dialog) { el.blur(); off = sig(); el.focus({ focusVisible: true }); }
      return { name, cls: String(el.className).slice(0, 60), key: name + Math.round(box.x) + Math.round(box.y), inView, covered: covered ? `${top.tagName.toLowerCase()}.${String(top.className).slice(0, 40)} testid=${top.dataset.testid} text=${top.textContent.slice(0, 30)} box=${JSON.stringify([box.x, box.y, cx, cy])} scrolled=${(() => { const o = []; for (let n = el.parentElement; n; n = n.parentElement) if (n.scrollTop) o.push(`${n.tagName}.${String(n.className).slice(0, 30)}:${n.scrollTop}/${getComputedStyle(n).overflowY}`); return o.join(";"); })()} stack=${document.elementsFromPoint(cx, cy).slice(0, 5).map((e) => `${e.tagName}.${String(e.className).slice(0, 25)}[${e.getAttribute('role')}|${e.getAttribute('data-state')}]`).join(' > ')}` : null, plain: off !== null && on === off };
    }, dialog);
    if (!r) continue;
    if (seen.has(r.key)) break; seen.add(r.key);
    if (r.skip) continue;
    if (!r.inView) bad.push(`${r.name} ${r.cls}: focused but off screen`);
    if (r.covered) bad.push(`${r.name}: covered by ${r.covered}`);
    if (r.plain) bad.push(`${r.name}: no visible focus change`);
  }
  results.push({ view: `${view} (keyboard)`, mode, violations: bad.map((b) => ({ id: 'focus', impact: 'serious', help: 'keyboard focus must be visible and not covered', nodes: [{ target: b, html: '', why: '' }] })) });
}

const openSettings = async (id) => { await go({ view: 'settings' }); await page.locator('[data-testid=settings-dialog]').waitFor(); if (id) await page.click(`[data-testid=settings-nav-${id}]`); await page.waitForTimeout(300); };
// The app's own navigation event (what a click on a link does), so each view opens without a reload.
const go = async (route) => { await page.keyboard.press('Escape').catch(() => {}); await page.evaluate((r) => window.__orbFire('ui:navigate', r), route); await page.waitForTimeout(500); };
const closeDialog = async () => { await page.keyboard.press('Escape'); await page.waitForTimeout(250); };

async function allViews(mode) {
  step = `${mode}: chat`;
  await page.waitForSelector('[data-testid=chat-input]');
  // the first-run tour (19 steps) opens over the chat; its card is checked, then skipped as a user would
  await page.getByRole('button', { name: 'Saltar tutorial' }).waitFor();
  await scan('tour', mode);
  await page.getByRole('button', { name: 'Saltar tutorial' }).click(); await page.waitForTimeout(400);
  await scan('chat', mode);
  if (mode === 'light') await keyboardWalk('chat', mode);
  step = `${mode}: tareas`;
  await page.click('[data-testid=nav-tasks]'); await page.locator('[data-testid=task-detail]').waitFor();
  // opens on «Por aprobar» (the payment waits for the user): the list and the approval card of the open task
  await scan('approval', mode);
  await page.getByRole('tab', { name: /Todas/ }).click();
  await page.getByRole('button', { name: /Revisar la portada/ }).first().click();
  await page.locator('[data-testid=task-detail]').getByText('Revisar la portada').first().waitFor();
  await scan('tasks-list', mode);
  step = `${mode}: tarea con cambios`;
  if (await page.locator('[data-testid=task-changes-open]').count()) {
    await page.locator('[data-testid=task-changes-open]').first().click(); await page.waitForTimeout(500);
    await scan('task-review', mode);
    await closeDialog();
  } else await scan('task-detail', mode);
  step = `${mode}: proyectos`;
  await go({ view: 'projects' });
  await page.locator('main').getByText('mi-web', { exact: true }).first().waitFor();
  await scan('projects-list', mode);
  await go({ view: 'projects', name: 'mi-web' });
  await page.getByRole('button', { name: 'Encargar una tarea' }).waitFor();
  await scan('project', mode);
  step = `${mode}: tarea nueva`;
  await page.getByRole('button', { name: 'Encargar una tarea' }).click(); await page.getByRole('dialog').waitFor();
  await scan('new-task', mode);
  await closeDialog();
  step = `${mode}: nuevo chat`;
  await page.click('[data-testid=chats-new]'); await page.waitForTimeout(400);
  await scan('new-chat-menu', mode);
  await page.locator('[data-testid=new-conversation]:visible').first().click(); await page.waitForTimeout(400);
  await scan('new-chat-picker', mode);
  await closeDialog(); await closeDialog();
  step = `${mode}: comparar`;
  await go({ view: 'tasks', compare: group, project: 'mi-web' });
  await page.waitForSelector('[data-testid=compare-view]');
  await scan('compare', mode);
  await go({ view: 'home' });
  for (const id of ['general', 'apariencia', 'agentes', 'permisos', 'atajos', 'datos', 'avanzado', 'acerca']) {
    step = `${mode}: ajustes ${id}`;
    await openSettings(id);
    await scan(`settings-${id}`, mode);
    await closeDialog();
  }
}

let group = null;
try {
  await call('master.create', { password: TEST_MASTER });
  await call('projects.create', { name: 'mi-web' }); await call('projects.setActive', { name: 'mi-web' });
  await call('tasks.create', { project: 'mi-web', title: 'Revisar la portada', description: 'ESCRIBE la portada', agent: 'claude' });
  await call('tasks.create', { project: 'mi-web', title: 'Cobrar la factura', description: 'haz el pago de la factura con la tarjeta', agent: 'codex' });
  await until(async () => (await call('tasks.list')).some((x) => x.status === 'done'), 'tarea hecha', 30000);
  const made = await call('tasks.compare', { project: 'mi-web', title: 'Comparar dos agentes', description: 'ESCRIBE una prueba', attempts: [{ agent: 'claude' }, { agent: 'codex' }], judge: false });
  group = made.group ?? made.id;
  await until(async () => { const i = await call('tasks.compareInfo', { group }); return i.attempts?.every?.((a) => !['queued', 'running', 'waiting'].includes(a.status)); }, 'comparación hecha', 60000);

  for (const mode of process.env.ORB_A11Y_ONLY === 'reflow' ? [] : ['light', 'dark', 'high-contrast']) {
    await call('config.save', { patch: { ui: { tourDone: false } } }); // each mode starts with the tour again
    await open({ scheme: mode === 'dark' ? 'dark' : 'light', contrast: mode === 'high-contrast' ? 'more' : 'no-preference' });
    if (mode === 'high-contrast') assert.equal(await page.evaluate(() => document.documentElement.dataset.contrast), 'alto', 'prefers-contrast: more turns the high-contrast theme on');
    await allViews(mode);
  }
  // 200 % zoom on a 1280 px window = 640 CSS px wide; the same on a 1280 px high-contrast window with the sidebar folded
  await call('config.save', { patch: { ui: { tourDone: true } } });
  await open({ width: 640, height: 430 });
  for (const [view, route] of [['chat', { view: 'home' }], ['tasks', { view: 'tasks' }], ['projects', { view: 'projects', name: 'mi-web' }], ['settings', { view: 'settings' }]]) {
    step = `reflow: ${view}`;
    if (view !== 'chat') await go(route);
    await scan(view, 'reflow-640'); await reflow(view);
    await keyboardWalk(view, 'reflow-640', { dialog: view === 'settings' });
    if (view === 'settings') await closeDialog();
  }
} catch (e) {
  console.error(`falló en «${step}»`); try { console.error(await page.evaluate(() => { const e = document.querySelector('[data-testid=task-new]'); if (!e) return 'no element'; const r = e.getBoundingClientRect(); let p = e, chain = []; while (p && chain.length < 6) { const q = p.getBoundingClientRect(); chain.push(p.tagName + ':' + Math.round(q.x) + ',' + Math.round(q.y) + ',' + Math.round(q.width) + 'x' + Math.round(q.height) + ':' + getComputedStyle(p).display); p = p.parentElement; } return chain.join(' < '); })); await page.screenshot({ path: path.join(ROOT, 'test-results', 'a11y-fallo.png') }); } catch { /* no page */ } await close(); throw e;
}
await close();
t.cleanup(); fs.rmSync(www, { recursive: true, force: true });

const out = summarize(results, { all: REPORT_ALL });
console.log(out.text);
if (errors.length) console.log(`page errors: ${[...new Set(errors)].slice(0, 5).join(' | ')}`);
if (!REPORT_ALL) assert.equal(blocking(results).length, 0, `serious or critical violations: ${blocking(results).length}`);
console.log('accesibilidad 3.9.1: OK');
process.exit(0);
