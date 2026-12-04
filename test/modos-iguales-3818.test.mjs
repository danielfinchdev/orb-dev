// The same permission modes in every chat, with or without a project, from the PC and a phone; «total» only with the master
// password; a chat without a project that was read-only keeps that as «plan».
import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, startEngine } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { migrate } from '../src/domain/data/db.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { REMOTE_METHODS } from '../src/domain/security/permissions.mjs';
import { guardCall } from '../src/engine/transport/remote-calls.mjs';
import { globalPermission, globalAutonomy, permissionAfterTotal } from '../src/domain/security/guard.mjs';

let t; let e;
before(async () => { t = tempHome({ permissions: { mode: 'preguntar', chatMode: 'editar' } }); e = await startEngine(t.home); await e.call('projects.create', { name: 'web' }); });
after(async () => { await e?.stop(); t?.cleanup(); });

test('a chat without a project takes the global mode and every mode but total', async () => {
  const s = await e.call('sessions.create', { agent: 'claude' });
  assert.equal(s.permission, 'editar', 'the global default, as a project chat gets');
  assert.equal((await e.call('sessions.create', { agent: 'claude', project: 'web' })).permission, 'editar');
  for (const permission of ['auto', 'preguntar', 'plan', 'editar']) {
    assert.equal((await e.call('sessions.update', { id: s.id, permission })).permission, permission);
    assert.equal((await e.call('sessions.create', { agent: 'claude', permission })).permission, permission);
  }
  assert.equal((await e.call('sessions.update', { id: s.id, permission: 'leer' })).permission, 'plan', 'the old read-only value is «plan»');
});

test('«total» never comes from update or create, with or without a project', async () => {
  const s = await e.call('sessions.create', { agent: 'claude' });
  const p = await e.call('sessions.create', { agent: 'claude', project: 'web' });
  for (const id of [s.id, p.id]) await assert.rejects(e.call('sessions.update', { id, permission: 'total' }), /contraseña maestra/);
  await assert.rejects(e.call('sessions.create', { agent: 'claude', permission: 'total' }), /contraseña maestra/);
});

test('the global setting takes the four modes and refuses total', async () => {
  for (const chatMode of ['plan', 'preguntar', 'auto', 'editar']) assert.deepEqual(await e.call('permissions.setMode', { chatMode }), { mode: chatMode === 'auto' ? 'auto' : 'preguntar', chatMode });
  for (const bad of ['total', 'leer', 'probar']) await assert.rejects(e.call('permissions.setMode', { chatMode: bad }), /./);
  assert.equal((await e.call('sessions.create', { agent: 'claude' })).permission, 'editar');
  // the apps of 3.8.17 and older send `mode` with its two values: 'preguntar' was «ask before commands», never «Manual»
  assert.deepEqual(await e.call('permissions.setMode', { mode: 'preguntar' }), { mode: 'preguntar', chatMode: 'editar' });
  assert.equal((await e.call('sessions.create', { agent: 'claude' })).permission, 'editar');
  // and it never loosens a PC that already asks for more: «Planificar» and «Manual» stay
  for (const chatMode of ['plan', 'preguntar']) { await e.call('permissions.setMode', { chatMode }); assert.deepEqual(await e.call('permissions.setMode', { mode: 'preguntar' }), { mode: 'preguntar', chatMode }); }
  assert.deepEqual(await e.call('permissions.setMode', { mode: 'auto' }), { mode: 'auto', chatMode: 'auto' });
  for (const bad of ['plan', 'editar', 'total']) await assert.rejects(e.call('permissions.setMode', { mode: bad }), /./, `mode ${bad}: only its two old values`);
  await e.call('permissions.setMode', { chatMode: 'editar' });
});

test('a phone may choose the other four, never total', () => {
  const board = { one: () => ({ permission: 'editar' }) };
  assert.equal(guardCall(board, 'sessions.update', { id: 'x', permission: 'plan' }, { allowed: REMOTE_METHODS }), null);
  assert.equal(guardCall(board, 'sessions.create', { agent: 'claude', permission: 'auto' }, { allowed: REMOTE_METHODS }), null);
  assert.ok(guardCall(board, 'sessions.update', { id: 'x', permission: 'total' }, { allowed: REMOTE_METHODS }));
  assert.ok(guardCall(board, 'sessions.create', { agent: 'claude', permission: 'total' }, { allowed: REMOTE_METHODS }));
  assert.ok(guardCall(board, 'sessions.grantTotal', { id: 'x' }, { allowed: REMOTE_METHODS }), 'only from the PC');
});

test('a no-project chat that was read-only becomes «plan»; project chats are left alone', () => {
  const home = tempHome(); const board = new Board(); const sessions = new Sessions(board, { emit: () => {} });
  try {
    const a = sessions.create({ agent: 'claude', cwd: home.home, title: 'a', permission: 'leer' });
    const b = sessions.create({ agent: 'claude', cwd: home.home, title: 'b', project: 'web', permission: 'leer' });
    const c = sessions.create({ agent: 'claude', cwd: home.home, title: 'c', permission: 'preguntar' });
    migrate(board.db);
    assert.equal(sessions.get(a.id).permission, 'plan');
    assert.equal(sessions.get(b.id).permission, 'leer');
    assert.equal(sessions.get(c.id).permission, 'preguntar');
  } finally { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } home.cleanup(); }
});

test('taking total back never leaves a chat without a project in the internal read-only value', () => {
  assert.equal(permissionAfterTotal('leer', false), 'plan');
  assert.equal(permissionAfterTotal('probar', false), 'plan');
  assert.equal(permissionAfterTotal('leer', true), 'leer');
  assert.equal(permissionAfterTotal('auto', false), 'auto');
  assert.ok(['auto', 'editar', 'preguntar', 'plan'].includes(globalPermission()));
  assert.ok(['auto', 'preguntar'].includes(globalAutonomy()));
});

test('an approved plan moves the chat to «preguntar», and nothing else raises it', () => {
  const home = tempHome(); const board = new Board(); const sessions = new Sessions(board, { emit: () => {} });
  try {
    const s = sessions.create({ agent: 'claude', cwd: home.home, title: 'p', permission: 'plan' });
    sessions.onLiveEvent(s.id, { type: 'permission', permission: 'total', reason: 'plan-approved' });
    sessions.onLiveEvent(s.id, { type: 'permission', permission: 'preguntar', reason: 'other' });
    assert.equal(sessions.get(s.id).permission, 'plan');
    sessions.onLiveEvent(s.id, { type: 'permission', permission: 'preguntar', reason: 'plan-approved' });
    assert.equal(sessions.get(s.id).permission, 'preguntar');
    const a = sessions.create({ agent: 'claude', cwd: home.home, title: 'a', permission: 'auto' });
    sessions.onLiveEvent(a.id, { type: 'permission', permission: 'preguntar', reason: 'plan-approved' });
    assert.equal(sessions.get(a.id).permission, 'auto', 'only a chat in plan moves');
  } finally { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } home.cleanup(); }
});

test('a mode changed while a turn is being prepared is the one the message is sent in', async () => {
  // A process that has no turn yet does not follow a change (Codex's mode is fixed at start): the key is asked again right
  // before the message goes, after the attachments and the photo of the folder, and another process is taken when it differs.
  const src = (await import('node:fs')).readFileSync(new URL('../src/engine/sessions.mjs', import.meta.url), 'utf8');
  const send = src.slice(src.indexOf('prepared.then(async (p) =>'));
  const check = send.indexOf('this.liveKey(asTurn(now), acc) !== entry.key');
  assert.ok(check > 0 && check < send.indexOf('entry.live.send('), 'checked before the message is sent');
  assert.match(send.slice(check, check + 200), /entry = this\.getLive\(asTurn\(now\), acc, \{ taskId, budgetUsd \}\); run\.live = entry\.live; entry\.planOnly = planOnly;/);
});

test('getLive keeps a process only for what it was started for: its permission and whether git\'s push barrier goes in', () => {
  const home = tempHome(); const board = new Board(); const sessions = new Sessions(board, { emit: () => {} });
  try {
    const s = sessions.create({ agent: 'claude', cwd: home.home, title: 'b', permission: 'editar' });
    const acc = { id: 'claude' };
    const entry = sessions.getLive(sessions.get(s.id), acc);
    assert.equal(sessions.getLive(sessions.get(s.id), acc), entry, 'the same turn shape: the same process');
    sessions.asked.set(s.id, ['publish']);
    const publishing = sessions.getLive(sessions.get(s.id), acc);
    assert.notEqual(publishing, entry, 'a turn that publishes runs without the barrier: another process');
    sessions.asked.set(s.id, []);
    const again = sessions.getLive(sessions.get(s.id), acc);
    assert.notEqual(again, publishing, 'and the next one with it again');
    assert.notEqual(sessions.getLive({ ...sessions.get(s.id), permission: 'plan' }, acc), again, 'another permission: another process');
    // full access has no barrier: what the message asks changes nothing
    const total = sessions.getLive({ ...sessions.get(s.id), permission: 'total' }, acc);
    sessions.asked.set(s.id, ['publish']);
    assert.equal(sessions.getLive({ ...sessions.get(s.id), permission: 'total' }, acc), total);
  } finally { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } home.cleanup(); }
});
