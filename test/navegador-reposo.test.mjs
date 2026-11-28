// The agents' pages are drawn only while somebody needs them (src/engine/browser/browser-rest.mjs), and are suspended
// while their conversation waits for a permission or no turn holds them. A stand-in plays the app's side: no WebView2.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createRest } from '../src/engine/browser/browser-rest.mjs';
import { createHostBrowser } from '../src/engine/browser/host-browser.mjs';
import { browserKey } from '../src/engine/browser/browser-key.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await wait(10); } throw new Error(`timeout: ${what}`); };
const GRACE = 40;

function harnessRest(flags = {}) {
  const applied = [];
  const rest = createRest({ graceMs: GRACE, apply: async (level) => { applied.push(level); }, needed: () => Boolean(flags.needed), suspendable: () => Boolean(flags.suspendable) });
  return { rest, applied, flags };
}

test('reposo: se oculta solo tras la espera, y al usarla vuelve antes', async () => {
  const { rest, applied } = harnessRest();
  assert.equal(rest.level, 'shown', 'a page is made visible');
  const a = rest.hold(); const b = rest.hold();
  a(); await wait(GRACE * 2);
  assert.deepEqual(applied, [], 'still held by the second use');
  b(); b(); // releasing twice counts once
  assert.deepEqual(applied, [], 'not before the grace period');
  await until(() => rest.level === 'hidden', 'hidden');
  const c = rest.hold();
  assert.equal(rest.level, 'shown');
  await rest.ready();
  assert.deepEqual(applied, ['hidden', 'shown']);
  c(); await wait(GRACE / 4); const d = rest.hold(); await wait(GRACE * 2);
  assert.deepEqual(applied, ['hidden', 'shown'], 'a use within the grace period keeps it visible');
  d(); rest.dispose();
});

test('reposo: mirada o grabada no se oculta; suspendible se duerme y cambia de nivel sin espera', async () => {
  const { rest, applied, flags } = harnessRest({ needed: true });
  rest.update(); await wait(GRACE * 2);
  assert.deepEqual(applied, []);
  flags.needed = false; flags.suspendable = true; rest.update();
  await until(() => rest.level === 'asleep', 'asleep');
  flags.suspendable = false; rest.update(); await rest.ready();
  assert.equal(rest.level, 'hidden');
  flags.needed = true; rest.update(); await rest.ready();
  assert.deepEqual(applied, ['asleep', 'hidden', 'shown']);
  rest.dispose();
});

test('reposo: ready espera al cambio anterior, un fallo se reintenta y al cerrar no se aplica nada más', async () => {
  const order = []; let fail = true;
  const rest = createRest({ graceMs: 5, apply: async (level) => { await wait(20); if (level === 'shown' && fail) { fail = false; order.push('failed'); throw new Error('no'); } order.push(level); } });
  rest.update(); await until(() => rest.level === 'hidden', 'hidden');
  const first = rest.hold(); await rest.ready();
  assert.deepEqual(order, ['hidden', 'failed'], 'the wake waited for the sleep');
  first();
  const second = rest.hold(); await rest.ready(); second();
  assert.equal(order.at(-1), 'shown', 'a failed wake is tried again');
  rest.dispose(); await wait(60);
  const n = order.length; rest.update(); rest.hold()(); await wait(60);
  assert.equal(order.length, n);
});

// ---- the engine's browser over a stand-in of the app: which state each page is in at every DevTools call
async function connect(pipe, token, who) {
  const socket = net.connect(pipe); socket.setEncoding('utf8');
  let buf = ''; let n = 0; const waiting = new Map(); let hello;
  const first = new Promise((r) => { hello = r; });
  socket.on('data', (c) => { buf += c; let nl; while ((nl = buf.indexOf('\n')) >= 0) { const m = JSON.parse(buf.slice(0, nl)); buf = buf.slice(nl + 1); if (hello) { hello(m); hello = null; } else waiting.get(m.id)?.(m); } });
  await new Promise((r) => socket.on('connect', r));
  socket.write(`${JSON.stringify({ hello: browserKey(token, who), ...who })}\n`);
  await first;
  return { act: (action, args = {}) => new Promise((resolve) => { const id = ++n; waiting.set(id, resolve); socket.write(`${JSON.stringify({ id, action, args })}\n`); }), end: () => socket.end() };
}

async function harness() {
  const approvals = new Set(); const log = []; let state = 'shown'; let focus = false; const asleepWith = []; const asleepCalls = []; const hiddenCalls = [];
  let listener = () => {};
  const SNAPSHOT = { title: 'T', url: 'http://127.0.0.1/', text: '', elements: [], scroll: { y: 0, height: 800, view: 800 }, challenge: null };
  const call = async (method, params = {}) => {
    if (method === 'host.browser.open') { state = 'shown'; return { page: 1 }; }
    if (method === 'host.browser.rest') { state = params.state; log.push(params.state); if (state === 'asleep') asleepWith.push(focus); return true; }
    if (method !== 'host.browser.cdp') return true;
    const m = params.method;
    if (m === 'Emulation.setFocusEmulationEnabled') { focus = params.params.enabled; return {}; }
    if (state === 'asleep') asleepCalls.push(m);
    if (state === 'hidden') hiddenCalls.push(m);
    if (m === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F', url: 'about:blank' } } };
    if (m === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (m === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: '1' };
    if (m === 'Page.captureScreenshot') return { data: '/9j/AAAA' };
    if (m === 'Runtime.evaluate') return { result: { value: String(params.params.expression).includes('__orbRefs = []') ? SNAPSHOT : null } };
    if (m === 'Page.startScreencast') listener('start');
    if (m === 'Page.stopScreencast') listener('stop');
    return {};
  };
  const casts = []; listener = (w) => casts.push(w);
  const hb = createHostBrowser({ call, restGraceMs: GRACE, waiting: (session) => approvals.has(session) });
  await hb.ready;
  return {
    hb, log, casts, asleepWith, asleepCalls, hiddenCalls,
    state: () => state, focus: () => focus,
    ask(session) { approvals.add(session); hb.attention(); },
    answer(session) { approvals.delete(session); hb.attention(); },
    connect: (session = 'c1') => connect(hb.pipe, hb.token, { agent: 'claude', session, task: '' })
  };
}

test('navegador del motor: sin nadie mirando, la página se oculta tras cada uso y se despierta antes del siguiente', async () => {
  const h = await harness();
  try {
    const c = await h.connect();
    h.hb.pip('pildora'); // no pictures
    assert.equal((await c.act('open', { url: 'http://127.0.0.1/' })).ok, true);
    await until(() => h.state() === 'hidden', 'hidden after the action');
    assert.equal(h.focus(), true, 'hidden during a turn: the page keeps believing it has the focus');
    const shot = await c.act('screenshot');
    assert.equal(shot.ok, true, shot.error);
    assert.deepEqual(h.log.slice(0, 2), ['hidden', 'shown']);
    await until(() => h.state() === 'hidden', 'hidden again');
    // A «wait» of the agent keeps the page drawn although it sends nothing meanwhile.
    const before = h.log.length;
    const waiting = c.act('wait', { ms: 600 });
    await wait(400);
    assert.deepEqual(h.log.slice(before), ['shown']);
    assert.equal((await waiting).ok, true);
    assert.deepEqual(h.asleepCalls, []);
    assert.deepEqual(h.hiddenCalls, [], 'nothing is asked of a page that is not shown');
    c.end();
    await until(() => h.state() === 'asleep', 'no turn holds it: suspended');
    assert.equal(h.asleepWith.at(-1), false, 'focus emulation keeps a page running: off before suspending');
  } finally { h.hb.shutdown(); }
});

test('navegador del motor: mirada se dibuja; esperando permiso se suspende y vuelve al responder', async () => {
  const h = await harness();
  try {
    const c = await h.connect('7');
    await c.act('open', { url: 'http://127.0.0.1/' });
    await wait(GRACE * 4);
    assert.equal(h.state(), 'shown', 'the little window is watching');
    h.ask('7');
    await until(() => h.state() === 'asleep', 'waiting for approval');
    assert.equal(h.casts.at(-1), 'stop');
    assert.equal(h.hb.state().tabs.length, 1, 'suspended, not closed');
    h.answer('7');
    await until(() => h.state() === 'shown' && h.casts.at(-1) === 'start', 'watched again');
    assert.equal(h.focus(), true);
    // Used while waiting (a parallel call): wakes, works, sleeps again.
    h.ask('7'); await until(() => h.state() === 'asleep', 'asleep again');
    assert.equal((await c.act('snapshot')).ok, true);
    await until(() => h.state() === 'asleep', 'asleep after the use');
    assert.deepEqual(h.asleepCalls, []);
    h.answer('7');
    // Another conversation's approval changes nothing.
    h.ask('8'); await wait(GRACE * 4); assert.equal(h.state(), 'shown');
    h.hb.pip('cerrar');
    await until(() => h.state() === 'hidden', 'the little window closed');
    h.hb.pip('show');
    await until(() => h.state() === 'shown', 'shown again');
    c.end();
  } finally { h.hb.shutdown(); }
});

test('navegador del motor: grabando se dibuja aunque nadie mire ni responda', async () => {
  const h = await harness();
  try {
    const c = await h.connect('7');
    await c.act('open', { url: 'http://127.0.0.1/' });
    h.hb.pip('grabar');
    h.hb.pip('pildora'); h.ask('7');
    await wait(GRACE * 4);
    assert.equal(h.state(), 'shown');
    await h.hb.lock(); // stops the recording
    await until(() => h.state() === 'asleep', 'nothing needs it now');
    c.end();
  } finally { h.hb.shutdown(); }
});
