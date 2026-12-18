// The phone link's transport: notices missed between two streams come back on the replay, the per-chat live events reach
// a phone (and never a full-access chat's), long calls get their own deadline, and the web page's headers. Real engine on
// loopback, as test/remote-link-389.test.mjs.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fork } from 'node:child_process';
import { tempHome, ROOT, until, wait } from './helpers.mjs';
import * as C from '../src/shared/mobile-crypto.mjs';
import { hiddenFromPhones } from '../src/engine/transport/remote-calls.mjs';
import { callMs, CALL_MS } from '../src/engine/transport/remote-common.mjs';
import { HEADERS, SERVICE_WORKER } from '../src/engine/transport/remote-web.mjs';
import { TEST_MASTER } from './fixtures/phone-client.mjs';

let t; let engine; let n = 0; const pending = new Map(); let base; let port;
const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; pending.set(id, { resolve, reject }); engine.send({ type: 'call', id, method, params }); });

before(async () => {
  port = 20000 + Math.floor(Math.random() * 20000);
  t = tempHome({ mobile: { enabled: true, port } });
  if (!fs.existsSync(path.join(ROOT, 'src', 'renderer', 'index.html'))) throw new Error('compila antes la interfaz (npm run build)');
  engine = fork(path.join(ROOT, 'src', 'engine', 'engine.mjs'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ORB_REMOTE_BIND: '127.0.0.1', ORB_REMOTE_PING_MS: '300', ORB_FAKE_LOG: path.join(t.base, 'fake.jsonl') } });
  engine.on('message', (m) => { if (m.type === 'reply') { const p = pending.get(m.id); pending.delete(m.id); m.ok ? p.resolve(m.result) : p.reject(new Error(m.error)); } });
  await new Promise((resolve, reject) => { engine.once('message', (m) => (m.type === 'started' && m.ok ? resolve() : reject(new Error(m.error)))); engine.send({ type: 'start', home: t.home, version: 'test' }); });
  base = `http://127.0.0.1:${port}`;
  await until(async () => (await call('remote.status')).running, 'servidor del móvil');
  await call('master.create', { password: TEST_MASTER });
});
after(() => { engine?.send({ type: 'shutdown' }); t?.cleanup(); });

function phone() {
  const me = { kp: C.newKeyPair(), id: null, key: null };
  me.box = (kind, body, { at = Date.now() } = {}) => C.seal(me.key, { t: at, m: kind, b: body }, C.AAD.request(me.id));
  me.post = (pathname, box, { id = me.id } = {}) => fetch(base + pathname, { method: 'POST', headers: { 'X-Orb-Device': id, 'Content-Type': 'application/json' }, body: JSON.stringify(box) });
  me.open = async (res) => C.open(me.key, await res.json(), C.AAD.response(me.id));
  // a live stream: everything it receives, as { id, e } for events and { ping } for heartbeats
  me.stream = async (headers = {}, query = '') => {
    const ctrl = new AbortController();
    const auth = C.sealText(me.key, { t: Date.now(), m: 'events' }, C.AAD.request(me.id));
    const res = await fetch(`${base}/api/events${query}`, { headers: { 'X-Orb-Device': me.id, 'X-Orb-Auth': auth, ...headers }, signal: ctrl.signal });
    assert.equal(res.status, 200);
    const got = { items: [], close: () => ctrl.abort() };
    (async () => {
      const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read(); if (done) return;
          buf += dec.decode(value, { stream: true }); let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            if (block.startsWith(': ping')) { got.items.push({ ping: true }); continue; }
            const data = block.split('\n').find((l) => l.startsWith('data: '));
            if (!data) continue;
            const idLine = block.split('\n').find((l) => l.startsWith('id: '));
            got.items.push({ id: idLine?.slice(4) ?? null, e: C.openText(me.key, data.slice(6), C.AAD.event(me.id)).e });
          }
        }
      } catch { /* aborted */ }
    })();
    return got;
  };
  return me;
}
const qr = async () => { const { url, pc } = await call('remote.pair', {}); const h = new URLSearchParams(new URL(url).hash.slice(1)); return { code: h.get('vincular'), pc: C.b64.dec(h.get('pc')), fp: pc }; };
const postPair = (body) => fetch(`${base}/api/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function link(p) {
  const q = await qr(); const pub = C.b64.enc(p.kp.pub);
  const res = await postPair({ step: 'start', pub, proof: C.seal(C.pairingKey(p.kp.priv, q.pc, q.code), { pub, name: 'Android', t: Date.now(), v: 4 }, C.AAD.pair) });
  assert.equal(res.status, 200);
  const c = C.open(C.pairingKey(p.kp.priv, q.pc, q.code), (await res.json()).box, C.AAD.pairChallenge);
  const ver = await C.verifierOf(TEST_MASTER, c.kdf);
  const transcript = C.pakeTranscript({ via: 'qr', devPub: p.kp.pub, pcPub: q.pc, sid: c.sid, kdf: c.kdf });
  const K = C.pakeKey({ secret: q.code, dhDevice: C.sharedSecret(p.kp.priv, q.pc), dhPassword: C.sharedSecret(ver.priv, q.pc), transcript });
  const fin = await postPair({ step: 'finish', sid: c.sid, pub, mac: C.b64.enc(C.pakeMac(K, C.MAC_PHONE)) });
  assert.equal(fin.status, 200);
  const data = await fin.json();
  p.key = C.sessionKey(p.kp.priv, q.pc); p.id = data.id;
}
const projects = async () => (await call('projects.list')).length;

test('a notice sent while the stream is down comes back on the replay', async () => {
  const p = phone(); await link(p);
  const live = await p.stream();
  await call('projects.create', { name: 'nota-1' });
  await until(() => live.items.some((x) => x.id), 'an event with an id');
  const last = live.items.filter((x) => x.id).at(-1).id;
  live.close(); await wait(200);
  assert.equal((await call('app.updateFound', { version: '99.0.0' })).announced, true);
  const back = await p.stream({ 'Last-Event-ID': last });
  await until(() => back.items.some((x) => x.e === 'note'), 'the missed notice');
  assert.ok(back.items.find((x) => x.e === 'note').id, 'numbered, so the next replay starts after it');
  assert.ok(!back.items.some((x) => x.e === 'resync'));
  back.close();
});

test('a notice that reached the open stream carries an id', async () => {
  const p = phone(); await link(p);
  const live = await p.stream();
  await call('app.updateFound', { version: '99.0.1' });
  await until(() => live.items.some((x) => x.e === 'note'), 'the live notice');
  assert.ok(live.items.find((x) => x.e === 'note').id);
  live.close();
});

test('the per-chat live events of side chats, goals, debug, suggestions and account holds are never hidden for a normal chat', () => {
  const board = { one: () => ({ permission: 'ask' }) };
  for (const e of ['session:side', 'session:goal', 'session:debug', 'session:suggest', 'session:account']) assert.equal(hiddenFromPhones(board, e, { id: 1 }), false, e);
});

test('the same events are never streamed from a full-access chat', () => {
  const board = { one: () => ({ permission: 'total' }) };
  for (const e of ['session:side', 'session:goal', 'session:debug', 'session:suggest', 'session:account']) assert.equal(hiddenFromPhones(board, e, { id: 1 }), true, e);
});

test('the phone allow-list forwards the five per-chat events (and only through broadcast)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'engine', 'transport', 'remote.mjs'), 'utf8');
  const list = /const EVENTS = new Set\(\[([\s\S]*?)\]\);/.exec(src)[1];
  for (const e of ['session:side', 'session:goal', 'session:debug', 'session:suggest', 'session:account']) assert.ok(list.includes(`'${e}'`), e);
});

test('a compaction may take minutes; every other call keeps the global deadline', () => {
  const saved = process.env.ORB_REMOTE_CALL_MS; delete process.env.ORB_REMOTE_CALL_MS;
  try {
    assert.ok(callMs('sessions.compact') >= 5 * 60_000);
    assert.ok(callMs('chat.compact') >= 5 * 60_000);
    assert.equal(callMs('projects.list'), CALL_MS);
    process.env.ORB_REMOTE_CALL_MS = '50';
    assert.equal(callMs('sessions.compact', 50), 50, 'a test run can still shorten every deadline');
  } finally { if (saved === undefined) delete process.env.ORB_REMOTE_CALL_MS; else process.env.ORB_REMOTE_CALL_MS = saved; }
});

test('the linked page may use the microphone of its own origin only', () => {
  assert.match(HEADERS['Permissions-Policy'], /microphone=\(self\)/);
  assert.match(HEADERS['Permissions-Policy'], /camera=\(\)/);
  assert.match(HEADERS['Permissions-Policy'], /geolocation=\(\)/);
});

test('the service worker is still a valid script that shows every push it gets', () => {
  assert.doesNotThrow(() => new Function(SERVICE_WORKER));
  assert.match(SERVICE_WORKER, /showNotification\(title/);
  assert.doesNotMatch(SERVICE_WORKER, /silent:true/);
});
