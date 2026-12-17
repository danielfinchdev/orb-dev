// 3.9.3: the desktop tools of «Acceso total» (src/engine/host/desktop.mjs). Nothing here touches the real desktop: the
// host call is a fake that records what the app would be asked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDesktop, desktopAllowed, DESKTOP_TOOLS } from '../src/engine/host/desktop.mjs';
import { checkHostRequest, HOST_METHODS } from '../src/engine/host/host.mjs';

const total = { id: 'c1', kind: 'chat', permission: 'total' };
const rig = (over = {}) => {
  const logs = []; const calls = [];
  const call = over.call ?? (async (method, params) => { calls.push({ method, params }); return params.action === 'screenshot' ? { image: 'AAAA', mime: 'image/jpeg', width: 1568, height: 441, sourceWidth: 5120, sourceHeight: 1440, monitors: [{ index: 1, primary: true, x: 0, y: 0, width: 2560, height: 1440 }] } : { ok: true }; });
  return { logs, calls, desktop: createDesktop({ log: (l) => logs.push(l), call, platform: over.platform ?? 'win32' }) };
};
const refused = async (p) => { await assert.rejects(p, (e) => e.userFacing === true); };

test('only a chat with «Acceso total» may use the desktop, checked on every call', async () => {
  assert.equal(desktopAllowed(total), true);
  for (const s of [null, undefined, { kind: 'chat', permission: 'escribir' }, { kind: 'chat', permission: 'leer' }, { kind: 'task', permission: 'total' }, { kind: 'chat', permission: 'preguntar', android: 1 }]) assert.equal(desktopAllowed(s), false);
  const t = rig();
  for (const s of [{ id: 'c2', kind: 'chat', permission: 'escribir' }, { id: 'c3', kind: 'task', permission: 'total' }, null]) await refused(t.desktop.tool(s, 'click', { x: 1, y: 1 }));
  assert.equal(t.calls.length, 0, 'nothing reached the app');
  assert.deepEqual(t.logs, []);
  // The grant vanishes between two calls: the second is refused.
  const s = { ...total };
  await t.desktop.tool(s, 'key', { key: 'enter' });
  s.permission = 'preguntar';
  await refused(t.desktop.tool(s, 'key', { key: 'enter' }));
  assert.equal(t.calls.length, 1);
});

test('a granted call sends one validated host request and writes one log line', async () => {
  const t = rig();
  await t.desktop.tool(total, 'click', { x: 10, y: 20, button: 'right', double: true });
  await t.desktop.tool(total, 'type', { text: 'secreto ñ 😀' });
  await t.desktop.tool(total, 'key', { key: 'ctrl+s' });
  await t.desktop.tool(total, 'scroll', { x: 5, y: 6, direction: 'down' });
  await t.desktop.tool(total, 'move', { x: 0, y: 0 });
  assert.deepEqual(t.calls.map((c) => c.method), Array(5).fill('host.desktop'));
  assert.deepEqual(t.calls.map((c) => c.params), [
    { action: 'click', x: 10, y: 20, button: 'right', double: true, chat: 'c1' },
    { action: 'type', text: 'secreto ñ 😀', chat: 'c1' },
    { action: 'key', key: 'ctrl+s', chat: 'c1' },
    { action: 'scroll', x: 5, y: 6, direction: 'down', amount: 3, chat: 'c1' },
    { action: 'move', x: 0, y: 0, chat: 'c1' }
  ]);
  assert.equal(t.logs.length, 5);
  assert.match(t.logs[0], /^desktop: click \(10,20 right doble\) · chat c1$/);
  assert.ok(t.logs.every((l) => l.startsWith('desktop: ') && l.endsWith('· chat c1')));
  assert.ok(!t.logs.join('\n').includes('secreto'), 'the typed text is never logged');
});

test('every request names its chat so the app keeps one picture geometry per chat', async () => {
  const t = rig();
  await t.desktop.tool({ ...total, id: 'c9' }, 'move', { x: 1, y: 1 });
  assert.equal(t.calls[0].params.chat, 'c9');
});

test('the screenshot comes back as an image with its size and the coordinate rule', async () => {
  const t = rig();
  const r = await t.desktop.tool(total, 'screenshot', { monitor: 1 });
  assert.deepEqual(t.calls[0].params, { action: 'screenshot', monitor: 1, chat: 'c1' });
  assert.equal(r.image, 'AAAA'); assert.equal(r.mime, 'image/jpeg');
  assert.match(r.text, /1568×441/); assert.match(r.text, /5120×1440/);
  assert.deepEqual((await rig().desktop.tool(total, 'screenshot')).text.length > 0, true);
});

test('bad arguments never leave the engine', async () => {
  const t = rig();
  for (const [name, args] of [
    ['click', { x: 1 }], ['click', { x: -1, y: 0 }], ['click', { x: 1.5, y: 0 }], ['click', { x: 1, y: 1, button: 'back' }], ['click', { x: 1, y: 1, double: 'yes' }],
    ['type', { text: '' }], ['type', { text: 'a'.repeat(2001) }], ['type', {}], ['key', { key: '' }], ['key', {}],
    ['scroll', { x: 1, y: 1, direction: 'sideways' }], ['scroll', { x: 1, y: 1, direction: 'up', amount: 99 }],
    ['screenshot', { monitor: 0 }], ['screenshot', { monitor: 'a' }], ['format_disk', {}], ['constructor', {}]
  ]) await refused(t.desktop.tool(total, name, args));
  assert.equal(t.calls.length, 0);
});

test('without the app (headless) or off Windows the tools refuse with a clear message', async () => {
  const noApp = rig({ call: async () => { throw Object.assign(new Error('host: sin app'), { code: 'noApp' }); } });
  await assert.rejects(noApp.desktop.tool(total, 'click', { x: 1, y: 1 }), (e) => e.userFacing && /app de Orb/.test(e.message));
  const mac = rig({ platform: 'darwin' });
  await assert.rejects(mac.desktop.tool(total, 'click', { x: 1, y: 1 }), (e) => e.userFacing && /Windows/.test(e.message));
  assert.equal(mac.calls.length, 0);
  const broke = rig({ call: async () => { throw new Error('Windows no aceptó la entrada'); } });
  await assert.rejects(broke.desktop.tool(total, 'key', { key: 'a' }), (e) => e.userFacing && /no aceptó/.test(e.message));
});

test('host.desktop is a known host method and its request is passed on whole', () => {
  assert.ok(HOST_METHODS.includes('host.desktop'));
  assert.deepEqual(checkHostRequest('host.desktop', { action: 'click', x: 1, y: 2 }), { action: 'click', x: 1, y: 2 });
  assert.deepEqual([...DESKTOP_TOOLS].sort(), ['click', 'key', 'move', 'screenshot', 'scroll', 'type']);
});

test('the MCP server lists the desktop tools for a chat session', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/mcp/server.mjs', import.meta.url), 'utf8');
  for (const n of DESKTOP_TOOLS) assert.match(src, new RegExp(`name: 'orb_desktop_${n}'`));
});

