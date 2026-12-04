// Review fixes of the engine: one decision on a live process (new / hold / reuse), a chat that moves keeps its conversation,
// copies of old chats, schedule marks, the queue's order, and the global mode kept apart from 3.8.17's key.
import fs from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, until } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { createProject } from '../src/domain/projects/projects.mjs';
import { createSchedule, updateSchedule, runSchedule } from '../src/domain/schedules/schedules.mjs';
import { globalPermission, globalAutonomy } from '../src/domain/security/guard.mjs';
import { validateConfig } from '../src/platform/config.mjs';
import { ctx } from '../src/platform/context.mjs';

let t; let board; let sessions;
before(() => { t = tempHome(); board = new Board(); sessions = new Sessions(board, { emit: () => {} }); createProject(board, { name: 'web', category: 'web' }, 'usuario'); });
after(() => { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } t.cleanup(); });
const idle = (id) => until(() => !sessions.isRunning(id) && sessions.get(id), 'turn');
const texts = (id) => sessions.items(id).filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => (typeof i.body === 'string' ? i.body : i.body.text));
const statuses = (id) => sessions.items(id).filter((i) => i.kind === 'status').map((i) => String(typeof i.body === 'string' ? i.body : JSON.stringify(i.body)));
const oldChat = (permission) => {
  const s = sessions.create({ agent: 'claude', title: 'viejo', permission: 'plan' });
  board.run('UPDATE sessions SET cwd = ?, permission = ?, cli_session = ? WHERE id = ?', ctx.paths.home, permission, 'old-cli', s.id);
  board.run("INSERT INTO session_items (session_id, role, kind, body, at) VALUES (?, 'user', 'text', ?, ?)", s.id, JSON.stringify('lo que hablamos'), new Date().toISOString());
  return sessions.get(s.id);
};

test('a turn never runs in a process that has more than its mode: background work stops with it, said once; a dead process is replaced', async () => {
  const s = sessions.create({ agent: 'claude', title: 'bg', permission: 'editar', project: 'web', cwd: board.project('web').path });
  sessions.send(s.id, 'hola'); await idle(s.id);
  const first = sessions.lives.get(s.id).live;
  // the same permission and nothing asked: the process goes on
  sessions.send(s.id, 'otra'); await idle(s.id);
  assert.equal(sessions.lives.get(s.id).live, first);
  // a read-only «/plan» turn while the chat's process has subagents in the background: never in that process
  first.hasBackground = () => true;
  sessions.send(s.id, '/plan x', { turnPermission: 'leer' }); await idle(s.id);
  const planning = sessions.lives.get(s.id).live;
  assert.notEqual(planning, first); assert.equal(first.isClosed(), true, 'the process with more than the turn needs is gone');
  assert.equal(statuses(s.id).filter((l) => /segundo plano/.test(l)).length, 1, 'the chat says what stopped');
  // and back: the chat's own permission needs its own process again
  sessions.send(s.id, 'sigue'); await idle(s.id);
  assert.notEqual(sessions.lives.get(s.id).live, planning);
  assert.equal(statuses(s.id).filter((l) => /segundo plano/.test(l)).length, 1, 'nothing ran in the background this time');
  // the owner's message asks to publish: git's push barrier is in the environment of the process, so it starts again, and again after
  const barred = sessions.lives.get(s.id).live;
  sessions.send(s.id, 'súbelo a GitHub'); await idle(s.id);
  const publishing = sessions.lives.get(s.id).live;
  assert.notEqual(publishing, barred);
  sessions.send(s.id, 'gracias'); await idle(s.id);
  assert.notEqual(sessions.lives.get(s.id).live, publishing);
  // a process that says it cannot serve another turn, and a dead one
  const tired = sessions.lives.get(s.id).live; tired.needsRestart = () => true;
  sessions.send(s.id, 'una más'); await idle(s.id);
  assert.notEqual(sessions.lives.get(s.id).live, tired);
  const dead = sessions.lives.get(s.id).live; dead.isClosed = () => true; dead.hasBackground = () => true;
  sessions.send(s.id, 'otra'); await idle(s.id);
  assert.notEqual(sessions.lives.get(s.id).live, dead);
  assert.equal(statuses(s.id).filter((l) => /segundo plano/.test(l)).length, 1, 'a process that already ended lost nothing now');
});

test('the queue keeps its order when a send cannot go', async () => {
  const s = sessions.create({ agent: 'claude', title: 'cola', permission: 'editar', project: 'web', cwd: board.project('web').path });
  sessions.enqueue(s.id, 'uno'); sessions.enqueue(s.id, 'dos');
  const send = sessions.send.bind(sessions); let refused = 0;
  sessions.send = (...a) => { if (!refused++) throw new Error('ahora no'); return send(...a); };
  try {
    assert.equal(sessions.sendQueued(s.id), null);
    assert.deepEqual(sessions.queue(s.id).map((q) => q.text), ['uno', 'dos'], 'the message went back to the front');
    sessions.sendQueued(s.id);
    await until(() => texts(s.id).length === 2 && !sessions.isRunning(s.id), 'both go, in order');
    assert.deepEqual(texts(s.id), ['Recibido: uno', 'Recibido: dos']);
  } finally { sessions.send = send; }
});

test('a queued attachment that is gone is named and the message still goes', async () => {
  const s = sessions.create({ agent: 'claude', title: 'adj', permission: 'preguntar' });
  sessions.enqueue(s.id, 'con adjunto'); sessions.enqueue(s.id, 'siguiente');
  board.run('UPDATE session_queue SET images = ? WHERE session_id = ? AND text = ?', JSON.stringify([path.join(ctx.paths.noProject, 'no-existe.png')]), s.id, 'con adjunto');
  sessions.sendQueued(s.id);
  await until(() => texts(s.id).length === 2 && !sessions.isRunning(s.id), 'both go');
  assert.ok(statuses(s.id).some((l) => /no-existe\.png/.test(l)));
});

test('an old chat that now writes moves with its conversation (a summary at least) and is told where it works', () => {
  const s = oldChat('editar');
  sessions.ensureOwnFolder(s.id);
  const now = sessions.get(s.id);
  assert.equal(now.cwd, path.join(ctx.paths.noProject, s.id));
  assert.ok(board.settingJson(`handoff_summary:${s.id}`) || now.cli_session === 'old-cli', 'the agent keeps what was said');
  assert.ok(board.settingJson(`folder_note:${s.id}`), 'and is told where it works');
});

test('an approved plan in an old chat that sat in Orb\'s folder moves it before anything is written', async () => {
  const s = oldChat('plan');
  sessions.onLiveEvent(s.id, { type: 'permission', permission: 'preguntar', reason: 'plan-approved' });
  assert.equal(sessions.get(s.id).permission, 'preguntar');
  assert.equal(sessions.get(s.id).cwd, path.join(ctx.paths.noProject, s.id), 'moved when the plan was approved');
});

test('a chat whose own folder path is stale (restored elsewhere) gets its path recomputed', () => {
  const s = sessions.create({ agent: 'claude', title: 'restaurado', permission: 'editar' });
  board.run('UPDATE sessions SET cwd = ? WHERE id = ?', path.join('D:\\otro-orb', 'sin-proyecto', s.id), s.id);
  sessions.ensureOwnFolder(s.id);
  assert.equal(sessions.get(s.id).cwd, path.join(ctx.paths.noProject, s.id));
  assert.ok(fs.existsSync(sessions.get(s.id).cwd));
});

test('a copy of an old chat that moves goes on from a summary, not from an id bound to the old folder; total returns to what it had', () => {
  const s = oldChat('editar');
  const copy = sessions.fork(s.id);
  assert.notEqual(copy.cwd, s.cwd);
  assert.equal(board.settingJson(`fork_pending:${copy.id}`), null);
  assert.ok(board.settingJson(`fork_summary:${copy.id}`));
  const ro = oldChat('plan');
  assert.equal(sessions.fork(ro.id).cwd, ro.cwd, 'a read-only copy stays where it was');
  const t2 = sessions.create({ agent: 'claude', title: 'total', permission: 'editar' });
  board.run("UPDATE sessions SET permission = 'total' WHERE id = ?", t2.id);
  board.settingJson(`grant_prev:${t2.id}`, 'preguntar');
  assert.equal(sessions.fork(t2.id).permission, 'preguntar');
});

test('schedule edits drop the publish mark unless the PC window states it again', () => {
  const base = { project: 'web', title: 'Release', description: 'Ship the site', agent: 'any', every: 'daily', at_time: '09:00' };
  const mk = () => createSchedule(board, { ...base, publish: true }, 'usuario', { desktop: true });
  let s = mk();
  assert.equal(updateSchedule(board, s.id, { description: 'Ship it elsewhere' }, { desktop: false }).publish, false, 'phone edit');
  s = mk();
  assert.equal(updateSchedule(board, s.id, { title: 'Otro' }, { desktop: true }).publish, false, 'a client unaware of the mark');
  s = mk();
  assert.equal(updateSchedule(board, s.id, { title: 'Otro', publish: true }, { desktop: true }).publish, true, 'stated again');
  assert.equal(updateSchedule(board, s.id, { enabled: false }, { desktop: false }).publish, true, 'an edit that changes nothing it covers keeps it');
});

test('the mark is the permission: a «no push» in the text does not take it back', () => {
  const s = createSchedule(board, { project: 'web', title: 'Release', description: 'Build it. No push.', agent: 'any', every: 'daily', at_time: '09:00', publish: true }, 'usuario', { desktop: true });
  assert.deepEqual(board.task(runSchedule(board, s).id).user_asked, ['publish']);
});

test('the global mode lives next to 3.8.17\'s key, which keeps its two values', () => {
  assert.throws(() => validateConfig({ ...ctx.config, permissions: { mode: 'editar' } }));
  assert.doesNotThrow(() => validateConfig({ ...ctx.config, permissions: { mode: 'preguntar', chatMode: 'plan' } }));
  assert.throws(() => validateConfig({ ...ctx.config, permissions: { mode: 'auto', chatMode: 'total' } }));
  const keep = ctx.config.permissions;
  try {
    ctx.config.permissions = { mode: 'preguntar' };
    assert.equal(globalPermission(), 'editar', 'what 3.8.17 meant by «preguntar»');
    ctx.config.permissions = { mode: 'preguntar', chatMode: 'plan' };
    assert.equal(globalPermission(), 'plan'); assert.equal(globalAutonomy(), 'preguntar');
    ctx.config.permissions = { mode: 'auto', chatMode: 'auto' };
    assert.equal(globalPermission(), 'auto'); assert.equal(globalAutonomy(), 'auto');
  } finally { ctx.config.permissions = keep; }
});

test('helper agents start outside core, and a connector name cannot pass for one of Orb\'s own tools', async () => {
  const { helperDir } = await import('../src/platform/paths.mjs'); const { MCP_NAME } = await import('../src/domain/extensions/basics.mjs');
  const dir = helperDir(ctx.home);
  assert.ok(fs.statSync(dir).isDirectory());
  const fromCore = path.relative(ctx.paths.core, dir);
  assert.ok(fromCore.startsWith('..') || path.isAbsolute(fromCore), 'a sandbox that closes core would close the folder the helper starts in');
  assert.equal(helperDir(ctx.home), dir, 'the same folder each time');
  for (const ok of ['github', 'my-server_2']) assert.equal(MCP_NAME.test(ok), true, ok);
  for (const bad of ['orb__x', 'a__b', '']) assert.equal(MCP_NAME.test(bad), false, bad);
});

test('a follow-up with a file to a task whose isolated copy is gone does not make a plain folder where the copy must go', () => {
  const file = path.join(t.home, 'web', 'web', 'nota.txt');
  fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, 'hola');
  const s = sessions.create({ agent: 'claude', title: 'tarea', cwd: path.dirname(file), permission: 'editar' });
  const gone = path.join(ctx.paths.worktrees, 'web-999');
  board.run("UPDATE sessions SET kind = 'task', cwd = ? WHERE id = ?", gone, s.id);
  assert.deepEqual(sessions.settle(s.id, [file]), [file], 'the file keeps its own path');
  assert.equal(fs.existsSync(gone), false);
  // with its folder there, the file is placed among the task's attachments as before
  fs.mkdirSync(gone, { recursive: true });
  const [placed] = sessions.settle(s.id, [file]);
  assert.ok(placed.startsWith(path.join(gone, '.orb-adjuntos')), placed);
});
