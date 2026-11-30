// A temporary folder per task run (src/engine/scheduler/task-temp.mjs): made when the task starts, given to the agent as
// TEMP/TMP/TMPDIR/ORB_TASK_TEMP, told in one line of its brief, kept while the task may be resumed, removed when it is over,
// and old leftovers cleaned at start. Removal never follows a link and refuses anything that is not a task folder.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Board } from '../src/domain/tasks/board.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { cleanLeftoverTaskTemps, createTaskTemp, currentTaskTemp, dropTaskTemp, ensureTaskTemp, removeTaskTemp, taskTempBase, taskTempBrief, taskTempEnv } from '../src/engine/scheduler/task-temp.mjs';
import { taskTempRoot } from '../src/domain/security/guard/task-scope.mjs';

let t; let board; let sched; const made = [];
before(() => {
  t = tempHome(); board = new Board();
  sched = new Scheduler(board, { closeLive() {}, stop() {} }, { log: () => {}, announce: () => {} });
});
after(async () => {
  await sched.drain();
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  try { board.db.close(); } catch { /* closed */ }
  t.cleanup();
});
const mine = (dir) => { made.push(dir); return dir; };
const link = (target, at) => { try { fs.symlinkSync(target, at, 'junction'); return true; } catch { return false; } };

test('a folder is made under orb-tareas: real, one level down, not a link, different for each run', () => {
  const a = mine(createTaskTemp(901)); const b = mine(createTaskTemp(901));
  assert.notEqual(a, b);
  const base = taskTempBase();
  assert.equal(path.dirname(a), base);
  assert.equal(path.basename(base), 'orb-tareas');
  assert.equal(path.dirname(base), fs.realpathSync(os.tmpdir()));
  assert.match(path.basename(a), /^901-/);
  assert.ok(taskTempRoot(a));
  assert.equal(fs.lstatSync(a).isSymbolicLink(), false);
});

test('removal takes the files and folders, never what a link inside points to, and refuses what is not a task folder', () => {
  const dir = mine(createTaskTemp(902));
  const outside = fs.mkdtempSync(path.join(t.base, 'outside-'));
  fs.writeFileSync(path.join(outside, 'keep.txt'), 'keep');
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true }); fs.writeFileSync(path.join(dir, 'a', 'b', 'f.txt'), 'x'); fs.writeFileSync(path.join(dir, 'g.txt'), 'y');
  const linked = link(outside, path.join(dir, 'a', 'to-outside'));
  assert.equal(removeTaskTemp(dir), true);
  assert.equal(fs.existsSync(dir), false);
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'keep', linked ? 'the target of the link is untouched' : 'no link here');
  // what is not one level under orb-tareas is never removed
  const project = fs.mkdtempSync(path.join(t.base, 'proj-')); fs.writeFileSync(path.join(project, 'p.txt'), 'p');
  assert.equal(removeTaskTemp(project), false);
  assert.equal(removeTaskTemp(taskTempBase()), false, 'orb-tareas itself');
  assert.equal(removeTaskTemp(path.join(taskTempBase(), '..')), false);
  assert.equal(removeTaskTemp('relative'), false);
  const inner = mine(createTaskTemp(903)); fs.mkdirSync(path.join(inner, 'sub'));
  assert.equal(removeTaskTemp(path.join(inner, 'sub')), false, 'two levels down is not a task folder');
  assert.ok(fs.existsSync(path.join(project, 'p.txt')));
  // a task folder that is itself a link: only the link is not followed
  const real = fs.mkdtempSync(path.join(t.base, 'real-')); fs.writeFileSync(path.join(real, 'r.txt'), 'r');
  const asLink = path.join(taskTempBase(), `904-link${process.pid}`);
  if (link(real, asLink)) { mine(asLink); assert.equal(removeTaskTemp(asLink), false); assert.ok(fs.existsSync(path.join(real, 'r.txt'))); try { fs.unlinkSync(asLink); } catch { fs.rmdirSync(asLink); } }
});

test('the environment and the brief line', () => {
  const dir = mine(createTaskTemp(905));
  assert.deepEqual(taskTempEnv(dir), { TEMP: dir, TMP: dir, TMPDIR: dir, ORB_TASK_TEMP: dir });
  assert.deepEqual(taskTempEnv(null), {});
  const line = taskTempBrief(dir);
  assert.ok(line.includes(dir)); assert.equal(line.split('\n').length, 1);
  assert.match(line, /sin pedir permiso/); assert.match(line, /solo lectura/);
  assert.equal(taskTempBrief(null), '');
});

test('a folder is remembered per task: the same one when resumed or after a restart, a new one once it is gone', () => {
  const p = repo(); const id = board.createTask({ project: p.name, title: 'R', description: 'x', agent: 'claude' }, 'usuario').id;
  const dir = ensureTaskTemp(board, id); mine(dir);
  assert.equal(ensureTaskTemp(board, id), dir);
  assert.equal(currentTaskTemp(board, id), dir);
  const restarted = new Scheduler(board, { closeLive() {}, stop() {} }, { log: () => {}, announce: () => {} }); // a new engine over the same data
  assert.equal(ensureTaskTemp(board, id), dir, 'after a restart');
  restarted.drain();
  assert.equal(dropTaskTemp(board, id), true);
  assert.equal(fs.existsSync(dir), false); assert.equal(currentTaskTemp(board, id), null);
  const next = mine(ensureTaskTemp(board, id));
  assert.notEqual(next, dir); dropTaskTemp(board, id);
  assert.equal(dropTaskTemp(board, 999), false, 'a task that never had one');
});

// ---- the scheduler: brief, env, and when it goes away
const gitRaw = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { stdio: 'pipe', encoding: 'utf8' });
let n = 0;
function repo() {
  const name = `tmp${++n}`; const dir = path.join(t.home, 'web', name); fs.mkdirSync(dir, { recursive: true });
  gitRaw(dir, 'init', '-q'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  gitRaw(dir, 'add', '-A'); gitRaw(dir, 'commit', '-q', '-m', 'base');
  board.addProject({ name, path: dir }, 'usuario', { fromUser: true });
  return { name, dir };
}
const ended = (extra = {}) => ({ code: 0, state: { final: 'hecho', text: 'hecho', isError: false }, stderr: '', stopped: false, timedOut: false, limit: null, ...extra });
const running = (p, extra = {}) => {
  const task = board.createTask({ project: p.name, title: 'Trabajo', description: 'x', agent: 'claude', ...extra }, 'usuario');
  sched.folderWorkspace(board.task(task.id), board.project(p.name));
  board.patch(task.id, { status: 'running', pid: 4242, workdir: p.dir }, 'orb', 'task.launched');
  const dir = mine(ensureTaskTemp(board, task.id));
  fs.writeFileSync(path.join(dir, 'x.txt'), 'x'); fs.writeFileSync(path.join(p.dir, `w${task.id}.txt`), 'w'); // it changed a file, so it ends done
  return { id: task.id, dir };
};
const finish = async (id, info = ended()) => { sched.running.set(id, { sessionId: 's', agent: 'claude' }); await sched.finish(id, info); };

test('the launch gives the brief its one line, with the folder of the task', () => {
  const p = repo();
  const task = board.createTask({ project: p.name, title: 'T', description: 'x', agent: 'claude' }, 'usuario');
  const brief = sched.promptFor(board.task(task.id), board.project(p.name), { cwd: p.dir, branch: null, folder: true }, 'claude');
  const dir = currentTaskTemp(board, task.id); mine(dir);
  assert.ok(dir && fs.existsSync(dir));
  assert.ok(brief.split('\n').includes(taskTempBrief(dir)), 'the line is in the brief, alone on its line');
  assert.equal(brief.split(dir).length - 1, 1, 'and nowhere else');
});

test('it is removed when the task ends done, failed or cancelled', async () => {
  const p = repo();
  const done = running(p); await finish(done.id);
  assert.equal(board.task(done.id).status, 'done');
  assert.equal(fs.existsSync(done.dir), false); assert.equal(currentTaskTemp(board, done.id), null);
  const failed = running(p); await finish(failed.id, ended({ code: 1, state: { final: '', text: '', isError: true } }));
  assert.equal(board.task(failed.id).status, 'failed');
  assert.equal(fs.existsSync(failed.dir), false);
  const stopped = running(p); await finish(stopped.id, ended({ code: 1, stopped: true, state: { final: '', text: '', isError: true } }));
  assert.equal(fs.existsSync(stopped.dir), false, 'stopped by the user: failed, gone');
});

test('it is kept while the task may be resumed: blocked, timed out, held, with a message waiting', async () => {
  const p = repo();
  const timedOut = running(p); await finish(timedOut.id, ended({ timedOut: true }));
  assert.equal(board.task(timedOut.id).status, 'blocked');
  assert.ok(fs.existsSync(timedOut.dir), 'blocked: kept');
  const waiting = running(p); board.settingJson(`followup:${waiting.id}`, { text: 'sigue', images: [] });
  await finish(waiting.id);
  assert.ok(fs.existsSync(waiting.dir), 'a message from the user is waiting: kept');
  assert.equal(currentTaskTemp(board, waiting.id), waiting.dir);
});

test('at start, leftovers older than a week go; recent ones and those of tasks still to be resumed stay; links are not followed', () => {
  const base = taskTempBase();
  const old = mine(createTaskTemp(910)); const recent = mine(createTaskTemp(911)); const resumable = mine(createTaskTemp(912));
  const outside = fs.mkdtempSync(path.join(t.base, 'outside2-')); fs.writeFileSync(path.join(outside, 'keep.txt'), 'k');
  const linkedOld = path.join(base, `913-link${process.pid}`);
  const linked = link(outside, linkedOld); if (linked) mine(linkedOld);
  const deep = path.join(old, 'x', 'y'); fs.mkdirSync(deep, { recursive: true }); fs.writeFileSync(path.join(deep, 'f.txt'), 'f');
  const stale = new Date(Date.now() - 8 * 24 * 3600_000);
  for (const d of [old, resumable, linkedOld]) { try { fs.lutimesSync(d, stale, stale); } catch { fs.utimesSync(d, stale, stale); } }
  const p = repo();
  const task = board.createTask({ project: p.name, title: 'R', description: 'x', agent: 'claude' }, 'usuario');
  board.patch(task.id, { status: 'blocked' }, 'orb', 'task.blocked');
  board.settingJson(`task_temp:${task.id}`, { dir: resumable, at: new Date().toISOString() });
  const removed = cleanLeftoverTaskTemps(board);
  assert.ok(removed >= 1);
  assert.equal(fs.existsSync(old), false, 'old and not in use: gone');
  assert.ok(fs.existsSync(recent), 'recent: stays');
  assert.ok(fs.existsSync(resumable), 'old but its task may be resumed: stays');
  assert.equal(fs.readFileSync(path.join(outside, 'keep.txt'), 'utf8'), 'k', 'the target of a link is untouched');
  if (linked) assert.equal(fs.existsSync(linkedOld), false, 'an old link is taken away as a link');
});

test('a task that is over and whose folder is old is cleaned at start, and its setting goes with it', () => {
  const p = repo();
  const task = board.createTask({ project: p.name, title: 'D', description: 'x', agent: 'claude' }, 'usuario');
  const dir = mine(createTaskTemp(task.id));
  board.settingJson(`task_temp:${task.id}`, { dir, at: new Date().toISOString() });
  board.patch(task.id, { status: 'done', result: 'ok' }, 'orb', 'task.finished');
  const stale = new Date(Date.now() - 9 * 24 * 3600_000); fs.utimesSync(dir, stale, stale);
  cleanLeftoverTaskTemps(board);
  assert.equal(fs.existsSync(dir), false);
});

// ---- the live of an agent: its environment and its folder
test('the agent starts with TEMP, TMP, TMPDIR and ORB_TASK_TEMP set to the folder, and the guard is told it', async () => {
  const wrapped = path.join(t.base, 'fake-env-adapter.mjs');
  fs.writeFileSync(wrapped, `import { fakeAdapter as base } from ${JSON.stringify(new URL('./fixtures/fake-live.mjs', import.meta.url).href)};
export function fakeAdapter(id, real) { const a = base(id, real); const make = a.createLive; return { ...a, createLive: (o) => { (globalThis.__orbLives ??= []).push({ env: o.env, taskTemp: o.taskTemp }); return make(o); } }; }
`);
  const child = path.join(t.base, 'probe-env.mjs');
  fs.writeFileSync(child, `
import { tempHome } from ${JSON.stringify(new URL('./helpers.mjs', import.meta.url).href)};
import { Board } from ${JSON.stringify(new URL('../src/domain/tasks/board.mjs', import.meta.url).href)};
import { Sessions } from ${JSON.stringify(new URL('../src/engine/sessions.mjs', import.meta.url).href)};
import { dropTaskTemp } from ${JSON.stringify(new URL('../src/engine/scheduler/task-temp.mjs', import.meta.url).href)};
import fs from 'node:fs';
const t = tempHome(); const board = new Board(); const sessions = new Sessions(board, { emit() {} });
const dir = fs.mkdtempSync(t.base + '/p-');
const s = sessions.create({ kind: 'task', agent: 'claude', project: null, cwd: dir, title: 'x', taskId: 5 });
const acc = { id: 'claude', agent: 'claude' };
const first = sessions.getLive(s, acc, { taskId: 5 });
const again = sessions.getLive(s, acc, { taskId: 5 });
const noTask = sessions.getLive(s, acc, {});
const chat = sessions.create({ kind: 'chat', agent: 'claude', project: null, cwd: dir, title: 'c' });
sessions.getLive(chat, acc, {});
dropTaskTemp(board, 5);
const after = sessions.getLive(s, acc, { taskId: 5 });
console.log(JSON.stringify({ lives: globalThis.__orbLives, sameLive: first === again, reusedWithoutTask: noTask === first, newAfterDrop: after !== first }));
dropTaskTemp(board, 5); sessions.stopAll?.(); t.cleanup(); process.exit(0);
`);
  const out = execFileSync(process.execPath, [child], { env: { ...process.env, ORB_FAKE_AGENTS: wrapped }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const r = JSON.parse(out.trim().split('\n').at(-1));
  const [task, , chat, rebuilt] = [r.lives[0], null, r.lives[1], r.lives[2]];
  for (const k of ['TEMP', 'TMP', 'TMPDIR', 'ORB_TASK_TEMP']) assert.equal(task.env[k], task.taskTemp, k);
  assert.match(path.basename(task.taskTemp), /^5-/);
  assert.equal(r.sameLive, true, 'the same live for the same folder');
  assert.equal(r.reusedWithoutTask, true, 'a message to the task\'s conversation with no task id keeps the live while the folder exists');
  assert.equal(chat.taskTemp ?? null, null, 'a chat has none');
  assert.equal(chat.env.TEMP, undefined);
  assert.equal(r.newAfterDrop, true); assert.notEqual(rebuilt.taskTemp, task.taskTemp, 'a new live and a new folder once the old one is gone');
  fs.rmSync(path.join(taskTempBase(), path.basename(rebuilt.taskTemp)), { recursive: true, force: true });
});
