// 3.6 (mensajería, paso M4), de punta a punta con el motor: los avisos llegan a los móviles enlazados, con el dibujo de
// Orbe; los silenciados no avisan; «Responder» se escribe en el propio aviso (3.8.0: la app no tiene bloqueo propio);
// «Aprobar» / «Rechazar» desde el aviso del navegador (POST /api/note-action, una sola vez, como ese móvil); la app
// abierta recibe el aviso como evento «note».
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { tempHome, startEngine, until } from './helpers.mjs';
import { createPhone, TEST_MASTER } from './fixtures/phone-client.mjs';
import * as C from '../src/shared/mobile-crypto.mjs';
import { Board } from '../src/domain/tasks/board.mjs';

let A; let t; let port; let dir; let pushLog; let conv;
const links = [];
const device = (name, kind = 'phone') => { const l = createPhone({ name, kind }); links.push(l); return l; };
// A phone with notifications on and its app closed: its pushes go to the mock log.
async function pushDevice(tag) {
  const l = device(`Avisos ${tag}`);
  const peer = await l.connect({ qr: (await A.call('link.qr', {})).url });
  const raw = l.raw(peer.id);
  const sub = { endpoint: `https://fcm.googleapis.com/fcm/send/${tag}-${crypto.randomUUID()}`, keys: { p256dh: Buffer.concat([Buffer.from([4]), crypto.randomBytes(64)]).toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') } };
  const r = await raw.post('/api/push', raw.box('push', { subscription: sub }));
  assert.equal(C.open(raw.key, await r.json(), C.AAD.response(raw.id)).ok, true);
  l.stop();
  return { id: peer.id, endpoint: sub.endpoint };
}
const pushes = (endpoint) => { try { return fs.readFileSync(pushLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((x) => !endpoint || x.endpoint === endpoint); } catch { return []; } };
const base = () => `http://127.0.0.1:${port}`;
const noteAction = (token) => fetch(`${base()}/api/note-action`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: base() }, body: JSON.stringify({ token }) });
let ana; let tablet;

before(async () => {
  port = 20000 + Math.floor(Math.random() * 20000);
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-avisos-'));
  pushLog = path.join(dir, 'avisos.jsonl');
  t = tempHome({ mobile: { enabled: true, port, name: 'Casa', preview: 'all' } });
  A = await startEngine(t.home, { env: { ORB_REMOTE_BIND: '127.0.0.1', ORB_PUSH_LOG: pushLog } });
  await until(async () => (await A.call('remote.status')).running, 'acceso');
  await A.call('master.create', { password: TEST_MASTER }); // 3.8: phones link with the master password
  // A 3.7 database keeps devices.person_id (dropped in 3.9). The column goes in before the engine prepares any SELECT * on
  // devices: a statement prepared earlier may not see a column added behind its back, which would hide the person.
  { const db = new Board(); try { if (!db.all('PRAGMA table_info(devices)').some((c) => c.name === 'person_id')) db.run('ALTER TABLE devices ADD COLUMN person_id TEXT'); } finally { db.db.close(); } }
  ana = await pushDevice('ana');
  tablet = await pushDevice('tablet');
  await A.call('projects.create', { name: 'web' });
});
after(async () => { for (const l of links) { try { l.stop(); } catch { /* stopped */ } } await A?.stop?.(); t?.cleanup(); });

test('la respuesta de Orbe avisa con su dibujo y abre esa conversación, en cada móvil enlazado', async () => {
  const n = pushes(ana.endpoint).length;
  const r = await A.call('chat.send', { text: 'hola Orbe' });
  conv = r.conversation;
  const p = await until(() => pushes(ana.endpoint).slice(n).find((x) => x.data.tag === `orb-conversation:${r.conversation}`), 'el aviso de Orbe', 30_000);
  assert.equal(p.data.icon, '/icon.png');
  assert.deepEqual(p.data.route, { view: 'chat', id: r.conversation });
  await until(() => pushes(tablet.endpoint).find((x) => x.data.tag === `orb-conversation:${r.conversation}`), 'también a la tablet', 30_000);
});

test('silenciado: sin aviso', async () => {
  await A.call('inbox.mute', { kind: 'conversation', id: conv });
  const n = pushes(ana.endpoint).length;
  await A.call('chat.send', { text: 'otra vez', conversation: conv });
  await until(async () => (await A.call('chat.list', { conversation: conv })).filter((l) => l.role === 'orb').length >= 2, 'la respuesta', 30_000);
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(pushes(ana.endpoint).slice(n).filter((x) => x.data.tag === `orb-conversation:${conv}`).length, 0);
  await A.call('inbox.mute', { kind: 'conversation', id: conv, muted: false });
});

test('Responder se escribe en el propio aviso', async () => {
  const n = pushes(ana.endpoint).length;
  await A.call('chat.send', { text: 'hola de nuevo', conversation: conv });
  const m = await until(() => pushes(ana.endpoint).slice(n).find((x) => x.data.tag === `orb-conversation:${conv}` && x.data.kind === 'message'), 'el mensaje', 30_000);
  assert.deepEqual(m.data.actions.map((a) => [a.id, Boolean(a.open)]), [['reply', false]]);
});

test('la app abierta recibe el aviso como evento «note» (lo muestra Android en segundo plano)', async () => {
  const l = device('Móvil de Ana');
  const peer = await l.connect({ qr: (await A.call('link.qr', {})).url });
  await until(() => l.peers().find((x) => x.id === peer.id)?.online, 'en directo');
  const notes = []; l.on('note', (p) => notes.push(p));
  const before = pushes(ana.endpoint).length;
  await A.call('chat.send', { text: 'y ahora', conversation: conv });
  const n = await until(() => notes.find((x) => x.key === `conversation:${conv}`), 'la nota', 30_000);
  assert.equal(n.largeIcon, 'av_orb');
  assert.ok(pushes(ana.endpoint).length >= before, 'el otro móvil (cerrado) sigue con su push');
  l.stop();
});

test('el permiso de una tarea llega con Aprobar y Rechazar; el token vale una vez', async () => {
  const n = pushes(ana.endpoint).length;
  await A.call('tasks.create', { project: 'web', title: 'Subir', description: 'PIDE_PERMISO', agent: 'codex' });
  const p = await until(() => pushes(ana.endpoint).slice(n).find((x) => x.data.kind === 'approval'), 'el permiso', 30_000);
  assert.ok(p.data.acts.allow && p.data.acts.deny);
  const r = await noteAction(p.data.acts.deny);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  assert.equal((await noteAction(p.data.acts.allow)).status, 401, 'el primer intento gasta los dos tokens del aviso');
});

// 3.8 (review F2.3, M4): «Aprobar» from the phone's notification really approves (the agent goes on with what it asked),
// and the same notification's «Rechazar» is spent with it.
test('«Aprobar» desde el aviso del móvil aprueba el permiso; después su «Rechazar» ya no vale', async () => {
  const n = pushes(ana.endpoint).length;
  const task = await A.call('tasks.create', { project: 'web', title: 'Subir aprobado', description: 'PIDE_PERMISO ESCRIBE_NUEVO', agent: 'codex' });
  const p = await until(() => pushes(ana.endpoint).slice(n).find((x) => x.data.kind === 'approval'), 'el permiso', 30_000);
  const r = await noteAction(p.data.acts.allow);
  assert.equal(r.status, 200, JSON.stringify(await r.clone().json()));
  const done = await until(async () => { const x = await A.call('tasks.get', { id: task.id }); return x.status === 'done' ? x : null; }, 'la tarea sigue y termina', 30_000);
  assert.match(done.result, /permiso concedido \(allow\)/, done.result);
  assert.equal((await noteAction(p.data.acts.deny)).status, 401, 'el «Rechazar» del mismo aviso ya no vale');
});

// 3.8 (revisión F2.5, B6): a device that still has a person (one of 3.6–3.7 the migration did not clear) gets no
// notifications, and its buttons do not work (remote.mjs › validDevice: only devices without a person are served).
test('un dispositivo con persona (de otro usuario de 3.7) no recibe avisos y sus botones no valen', async () => {
  const n = { ana: pushes(ana.endpoint).length, tablet: pushes(tablet.endpoint).length };
  await A.call('tasks.create', { project: 'web', title: 'Subir de otro', description: 'PIDE_PERMISO', agent: 'codex' });
  const onTablet = await until(() => pushes(tablet.endpoint).slice(n.tablet).find((x) => x.data.kind === 'approval'), 'el permiso en la tablet', 30_000);
  const onAna = await until(() => pushes(ana.endpoint).slice(n.ana).find((x) => x.data.kind === 'approval'), 'el permiso en el móvil', 30_000);
  const db = new Board();
  // A migrated 3.7 database keeps devices.person_id (dropped in 3.9); a new one has no such column.
  if (!db.all('PRAGMA table_info(devices)').some((c) => c.name === 'person_id')) db.run('ALTER TABLE devices ADD COLUMN person_id TEXT');
  db.run("UPDATE devices SET person_id = 'p-otra' WHERE id = ?", tablet.id);
  try {
    assert.equal((await noteAction(onTablet.data.acts.allow)).status, 401, 'su «Aprobar» no vale');
    assert.equal((await noteAction(onAna.data.acts.deny)).status, 200, 'el del móvil del dueño sí');
    // Replies of earlier tests may still be on their way (slow runner): let the tablet's log go quiet first.
    let before = -1; for (let i = 0; i < 40 && before !== pushes(tablet.endpoint).length; i++) { before = pushes(tablet.endpoint).length; await new Promise((r) => setTimeout(r, 250)); }
    const k = pushes(ana.endpoint).length;
    await A.call('chat.send', { text: 'una respuesta más', conversation: conv });
    const mine = await until(() => pushes(ana.endpoint).slice(k).find((x) => x.data.tag === `orb-conversation:${conv}`), 'el aviso al móvil del dueño', 30_000);
    // A push sent before the device got its person (an earlier reply, on a slow runner) may still land: only this message's counts.
    const late = pushes(tablet.endpoint).slice(before).filter((x) => x.data.tag === mine.data.tag);
    assert.equal(late.length, 0, `ninguno al de otra persona: ${JSON.stringify(late.map((x) => ({ title: x.data.title, body: x.data.body, kind: x.data.kind })))} devices=${JSON.stringify(db.all('SELECT id, kind, person_id, last_seen, created_at, push IS NOT NULL AS has_push FROM devices'))} tablet=${tablet.id} now=${new Date().toISOString()}`);
  } finally { db.run('UPDATE devices SET person_id = NULL WHERE id = ?', tablet.id); db.db.close(); }
});

// 3.8 (B2): pushes and their buttons follow the same rule as a call (remote.mjs › validDevice): a device unused for 30
// days gets no more notifications, and its buttons on the ones it already has no longer work.
test('un móvil caducado no recibe avisos y los botones de los que ya tiene no valen', async () => {
  const n = { ana: pushes(ana.endpoint).length, tablet: pushes(tablet.endpoint).length };
  await A.call('tasks.create', { project: 'web', title: 'Subir otra', description: 'PIDE_PERMISO', agent: 'codex' });
  const onTablet = await until(() => pushes(tablet.endpoint).slice(n.tablet).find((x) => x.data.kind === 'approval'), 'el permiso en la tablet', 30_000);
  const onAna = await until(() => pushes(ana.endpoint).slice(n.ana).find((x) => x.data.kind === 'approval'), 'el permiso en el móvil', 30_000);
  const db = new Board();
  const old = new Date(Date.now() - 31 * 86_400_000).toISOString();
  db.run('UPDATE devices SET last_seen = ?, created_at = ? WHERE id = ?', old, old, tablet.id);
  try {
    assert.equal((await noteAction(onTablet.data.acts.allow)).status, 401, 'su «Aprobar» ya no vale');
    assert.equal((await noteAction(onAna.data.acts.deny)).status, 200, 'el del móvil vigente sí');
    // Replies of earlier tests may still be on their way (slow runner): let the tablet's log go quiet first.
    let before = -1; for (let i = 0; i < 40 && before !== pushes(tablet.endpoint).length; i++) { before = pushes(tablet.endpoint).length; await new Promise((r) => setTimeout(r, 250)); }
    const k = pushes(ana.endpoint).length;
    await A.call('chat.send', { text: 'otra respuesta', conversation: conv });
    await until(() => pushes(ana.endpoint).slice(k).find((x) => x.data.tag === `orb-conversation:${conv}`), 'el aviso al móvil vigente', 30_000);
    assert.equal(pushes(tablet.endpoint).length, before, 'ninguno a la tablet caducada');
  } finally { db.db.close(); }
});
