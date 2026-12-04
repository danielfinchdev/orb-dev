// A chat without a project works in <home>\sin-proyecto\<chat id>: made on its first turn, never in core or the workspace's
// own folder when it may write, kept when it holds files, not read as a project or a category.
import fs from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, until } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { ctx } from '../src/platform/context.mjs';
import { isConfigName, isReservedName, isCategory, categoryOf } from '../src/platform/paths.mjs';

let t; let board; let sessions;
before(() => { t = tempHome(); board = new Board(); sessions = new Sessions(board, { emit: () => {} }); });
after(() => { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } t.cleanup(); });
const idle = (id) => until(() => !sessions.isRunning(id) && sessions.get(id), 'turn');
const folder = (id) => path.join(ctx.paths.noProject, id);

test('the folder is named in the layout and is neither a project nor a category', () => {
  assert.equal(ctx.paths.noProject, path.join(ctx.paths.home, 'sin-proyecto'));
  assert.ok(isConfigName('sin-proyecto') && isReservedName('sin-proyecto') && !isCategory('sin-proyecto'));
  assert.equal(categoryOf(ctx.paths.home, path.join(ctx.paths.noProject, 'x')), null);
});

test('a new chat has its folder path from the start and the folder from its first turn', async () => {
  const s = sessions.create({ agent: 'claude', title: 'libre', permission: 'editar' });
  assert.equal(s.cwd, folder(s.id));
  assert.ok(!fs.existsSync(s.cwd), 'nothing is made at creation');
  sessions.send(s.id, 'hola'); await idle(s.id);
  assert.ok(fs.statSync(s.cwd).isDirectory());
});

test('a chat that sat in the workspace folder and may write moves to its own folder, with a new conversation and one line', async () => {
  const s = sessions.create({ agent: 'claude', title: 'viejo', permission: 'plan' });
  board.run('UPDATE sessions SET cwd = ?, cli_session = ?, permission = ? WHERE id = ?', ctx.paths.home, 'old-session', 'editar', s.id);
  sessions.send(s.id, 'escribe algo'); await idle(s.id);
  const now = sessions.get(s.id);
  assert.equal(now.cwd, folder(s.id), 'never core or the workspace folder with a write mode');
  assert.notEqual(now.cli_session, 'old-session');
  assert.equal(sessions.items(s.id).filter((i) => i.kind === 'status' && /carpeta/i.test(String(i.body))).length, 1);
  // read-only keeps its folder and its conversation
  const r = sessions.create({ agent: 'claude', title: 'lee', permission: 'plan' });
  board.run('UPDATE sessions SET cwd = ?, cli_session = ? WHERE id = ?', ctx.paths.home, 'keep', r.id);
  sessions.send(r.id, 'mira'); await idle(r.id);
  assert.equal(sessions.get(r.id).cwd, ctx.paths.home);
});

test('raising the mode of a chat that sits in the workspace folder never raises its process there: a turn under way stops', () => {
  const fake = () => { const calls = []; return { calls, live: { caps: {}, setPermission: (p) => calls.push(['mode', p]), interrupt: () => calls.push(['stop']), close: () => calls.push(['close']), isClosed: () => false } }; };
  // working: the turn stops, the chat says why once, and the process is not told the new mode
  const s = sessions.create({ agent: 'claude', title: 'en marcha', permission: 'plan' });
  board.run('UPDATE sessions SET cwd = ? WHERE id = ?', ctx.paths.home, s.id);
  const a = fake(); sessions.lives.set(s.id, { key: 'k', live: a.live }); sessions.running.set(s.id, { live: a.live, stopped: false });
  sessions.update(s.id, { permission: 'auto' });
  assert.deepEqual(a.calls.map((c) => c[0]), ['stop']);
  assert.equal(sessions.items(s.id).filter((i) => i.kind === 'status' && /carpeta propia/.test(String(i.body))).length, 1);
  sessions.running.delete(s.id); sessions.lives.delete(s.id);
  // idle: its process is closed, and the next message starts one in the chat's own folder
  const q = sessions.create({ agent: 'claude', title: 'quieto', permission: 'plan' });
  board.run('UPDATE sessions SET cwd = ? WHERE id = ?', ctx.paths.home, q.id);
  const b = fake(); sessions.lives.set(q.id, { key: 'k', live: b.live });
  sessions.update(q.id, { permission: 'editar' });
  assert.deepEqual(b.calls.map((c) => c[0]), ['close']);
  // a chat that already has a folder of its own follows the mode at once
  const o = sessions.create({ agent: 'claude', title: 'propio', permission: 'plan' });
  const c = fake(); sessions.lives.set(o.id, { key: 'k', live: c.live });
  sessions.update(o.id, { permission: 'auto' });
  assert.deepEqual(c.calls, [['mode', 'auto']]);
  sessions.lives.delete(o.id);
});

test('removing a chat deletes its empty folder and keeps one with files, and says so', async () => {
  const e = sessions.create({ agent: 'claude', title: 'vacío', permission: 'editar' });
  sessions.send(e.id, 'hola'); await idle(e.id);
  assert.deepEqual(sessions.remove(e.id), { keptFolder: null });
  assert.ok(!fs.existsSync(folder(e.id)));
  const f = sessions.create({ agent: 'claude', title: 'con archivos', permission: 'editar' });
  sessions.send(f.id, 'hola'); await idle(f.id);
  fs.writeFileSync(path.join(folder(f.id), 'obra.txt'), 'mío');
  const out = sessions.remove(f.id);
  assert.equal(out.keptFolder, folder(f.id));
  assert.match(out.note, /conservado/);
  assert.equal(fs.readFileSync(path.join(folder(f.id), 'obra.txt'), 'utf8'), 'mío', 'never deleted');
  const never = sessions.create({ agent: 'claude', title: 'sin turno' });
  assert.deepEqual(sessions.remove(never.id), { keptFolder: null }, 'a chat that never ran has no folder to remove');
});
