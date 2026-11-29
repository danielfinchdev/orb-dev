// The little window's X closes it for the whole conversation: pages opened or used afterwards do not bring it back
// until the turn ends, the user asks for it, or the conversation has no page left.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { createHostBrowser } from '../src/engine/browser/host-browser.mjs';
import { browserKey } from '../src/engine/browser/browser-key.mjs';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (fn()) return; await wait(10); } throw new Error(`timeout: ${what}`); };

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
  const calls = [];
  const SNAPSHOT = { title: 'T', url: 'http://127.0.0.1/', text: '', elements: [], scroll: { y: 0, height: 800, view: 800 }, challenge: null };
  const call = async (method, params = {}) => {
    if (method === 'host.pip.show' || method === 'host.pip.hide') calls.push(method.slice(9));
    if (method === 'host.browser.open') return { page: 1 };
    if (method !== 'host.browser.cdp') return true;
    const m = params.method;
    if (m === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F', url: 'about:blank' } } };
    if (m === 'Page.createIsolatedWorld') return { executionContextId: 1 };
    if (m === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: '1' };
    if (m === 'Page.captureScreenshot') return { data: '/9j/AAAA' };
    if (m === 'Runtime.evaluate') return { result: { value: String(params.params.expression).includes('__orbRefs = []') ? SNAPSHOT : null } };
    return {};
  };
  const hb = createHostBrowser({ call, restGraceMs: 40 });
  await hb.ready;
  return { hb, calls, connect: (session) => connect(hb.pipe, hb.token, { agent: 'claude', session, task: '' }) };
}
const open = async (c) => assert.equal((await c.act('open', { url: 'http://127.0.0.1/' })).ok, true);

test('cerrar: varias aperturas de la misma conversación no devuelven la ventana', async () => {
  const h = await harness();
  try {
    const c = await h.connect('c1');
    await open(c); assert.deepEqual(h.calls, ['show']);
    h.hb.pip('cerrar'); assert.deepEqual(h.calls, ['show', 'hide']);
    await open(c); await open(c);
    const c2 = await h.connect('c1'); await open(c2); // a new process of the same conversation
    assert.deepEqual(h.calls, ['show', 'hide']);
    c.end(); c2.end();
  } finally { h.hb.shutdown(); }
});

test('cerrar: al acabar el turno la siguiente actividad la muestra de nuevo', async () => {
  const h = await harness();
  try {
    const c = await h.connect('c1');
    await open(c); h.hb.pip('cerrar'); await open(c);
    h.hb.turn('c1', true); h.hb.turn('c1', false);
    await open(c);
    assert.deepEqual(h.calls, ['show', 'hide', 'show']);
    c.end();
  } finally { h.hb.shutdown(); }
});

test('cerrar: la acción show del usuario la muestra de nuevo', async () => {
  const h = await harness();
  try {
    const c = await h.connect('c1');
    await open(c); h.hb.pip('cerrar'); await open(c);
    h.hb.pip('show');
    assert.deepEqual(h.calls, ['show', 'hide', 'show']);
    await open(c);
    assert.deepEqual(h.calls, ['show', 'hide', 'show'], 'shown again and stays');
    c.end();
  } finally { h.hb.shutdown(); }
});

test('cerrar: con la bandera shown ya en falso, la X igualmente manda ocultar', async () => {
  const h = await harness();
  try {
    const c = await h.connect('c1');
    await open(c); h.hb.pip('cerrar'); h.hb.pip('cerrar');
    assert.deepEqual(h.calls, ['show', 'hide', 'hide']);
    c.end();
  } finally { h.hb.shutdown(); }
});

test('cerrar: la actividad de otra conversación sí la muestra', async () => {
  const h = await harness();
  try {
    const a = await h.connect('c1'); const b = await h.connect('c2');
    await open(a); h.hb.pip('cerrar'); await open(a);
    await open(b);
    assert.deepEqual(h.calls, ['show', 'hide', 'show']);
    a.end(); b.end();
  } finally { h.hb.shutdown(); }
});
