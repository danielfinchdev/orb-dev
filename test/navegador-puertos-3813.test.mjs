// The agents' browser never opens the engine's own servers: their ports are listed while they listen, travel with every
// page and DevTools call, and a page closed for DNS rebinding tells the agent why. (The check of the address actually
// connected to is Rust's: src-tauri/src/browser_rules.rs.)
import { until } from './helpers.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { ownPorts } from '../src/engine/host/host.mjs';
import { createHtmlPages } from '../src/engine/host/html-pages.mjs';
import { createMcpExternal } from '../src/engine/host/mcp-external.mjs';
import { createHostBrowser } from '../src/engine/browser/host-browser.mjs';
import { browserKey } from '../src/engine/browser/browser-key.mjs';
import { attachPage } from '../src/engine/browser/browser-cdp.mjs';

test('the HTML pages server is an own port while it listens', async () => {
  const sessions = { get: () => ({ id: 's1' }), addItem: () => {} };
  const pages = createHtmlPages({ sessions });
  const before = new Set(ownPorts);
  await pages.show({ id: 's1' }, { html: '<p>hola</p>' });
  const added = [...ownPorts].filter((p) => !before.has(p));
  assert.equal(added.length, 1);
  pages.wipe();
  assert.ok(!ownPorts.has(added[0]));
});

test('the local MCP server is an own port while it listens', async () => {
  const mcp = createMcpExternal({ board: {}, master: () => 'x', createTask: () => {} });
  const { port } = await mcp.start(0);
  assert.ok(ownPorts.has(port));
  await mcp.stop();
  assert.ok(!ownPorts.has(port));
});

test('every DevTools call brings the own ports, also those opened after the page', async () => {
  const calls = [];
  const call = async (method, params = {}) => {
    calls.push([method, params]);
    if (method === 'host.browser.open') return { page: 1 };
    if (params.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F', url: 'about:blank' } } };
    if (params.method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: '1' };
    return {};
  };
  const hb = createHostBrowser({ call });
  await hb.ready;
  const who = { agent: 'claude', session: 'c1', task: '' };
  const socket = net.connect(hb.pipe);
  await new Promise((r) => socket.on('connect', r));
  try {
    ownPorts.add(45123);
    socket.write(`${JSON.stringify({ hello: browserKey(hb.token, who), ...who })}\n`);
    socket.write(`${JSON.stringify({ id: 1, action: 'open', args: { url: 'http://127.0.0.1/' } })}\n`);
    await until(() => calls.some(([, p]) => p.method === 'Page.navigate'), 'the navigation');
    for (const [m, p] of calls) if (m === 'host.browser.cdp') assert.ok(p.blockPorts.includes(45123), p.method);
  } finally { ownPorts.delete(45123); socket.destroy(); hb.shutdown(); }
});

test('a page closed for DNS rebinding tells the agent why', async () => {
  const listeners = new Map(); const tab = {};
  const source = {
    on: (m, fn) => listeners.set(m, fn),
    send: async (m) => (m === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'f', url: 'about:blank' } } } : {})
  };
  await attachPage(source, tab);
  listeners.get('Orb.blocked')({ kind: 'rebind', url: 'http://rebote.example.org/' });
  assert.match(tab.stopped, /DNS rebinding.*localhost/);
  assert.match(tab.console.at(-1).message, /DNS rebinding/);
});

test('the open that DNS rebinding cuts short already answers why', async () => {
  let hb;
  const call = async (method, params = {}) => {
    if (method === 'host.browser.open') return { page: 1 };
    if (params.method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'F', url: 'about:blank' } } };
    if (params.method === 'Page.addScriptToEvaluateOnNewDocument') return { identifier: '1' };
    // as the app does it: told, the page closed, and the call in flight left without an answer
    if (params.method === 'Page.navigate') {
      hb.event({ page: 1, method: 'Orb.blocked', params: { kind: 'rebind', url: params.params.url } });
      hb.event({ page: 1, method: 'Orb.crashed', params: {} });
      throw new Error('navegador: sin respuesta');
    }
    return {};
  };
  hb = createHostBrowser({ call });
  await hb.ready;
  const who = { agent: 'claude', session: 'c1', task: '' };
  const socket = net.connect(hb.pipe); socket.setEncoding('utf8');
  let received = '';
  socket.on('data', (c) => { received += c; });
  await new Promise((r) => socket.on('connect', r));
  try {
    socket.write(`${JSON.stringify({ hello: browserKey(hb.token, who), ...who })}\n`);
    socket.write(`${JSON.stringify({ id: 1, action: 'open', args: { url: 'http://rebote.example.org/' } })}\n`);
    await until(() => received.includes('"id":1'), 'the answer');
    const answer = JSON.parse(received.split('\n').find((l) => l.includes('"id":1')));
    assert.equal(answer.ok, false);
    assert.match(answer.error, /DNS rebinding.*localhost/);
  } finally { socket.destroy(); hb.shutdown(); }
});
