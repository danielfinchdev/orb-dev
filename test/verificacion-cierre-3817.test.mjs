// 3.8.17: a verification that ends with failures (or without the verdict it was asked for) keeps back what waits for
// it until the user accepts it; a task that wrote nothing and was never closed by its agent waits for review.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Board } from '../src/domain/tasks/board.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { verdictOf, isVerification } from '../src/domain/tasks/verdict.mjs';
import { prepareWorkdir } from '../src/domain/tasks/checkpoints.mjs';
import { ctx } from '../src/platform/context.mjs';

let t; let board; let facts; let sched;
const runners = [];
before(() => {
  t = tempHome();
  board = new Board();
  facts = [];
  sched = new Scheduler(board, { closeLive() {}, stop() {} }, { log: () => {}, announce: (f) => facts.push(f) });
  runners.push(sched);
});
after(async () => {
  for (const s of runners) await s.drain();
  try { board.db.close(); } catch { /* closed */ }
  t.cleanup();
});

const gitRaw = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'core.autocrlf=false', ...a], { stdio: 'pipe', encoding: 'utf8' });
let n = 0;
function repo() {
  const name = `cierre${++n}`; const dir = path.join(t.home, 'web', name); fs.mkdirSync(dir, { recursive: true });
  gitRaw(dir, 'init', '-q'); fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  gitRaw(dir, 'add', '-A'); gitRaw(dir, 'commit', '-q', '-m', 'base');
  board.addProject({ name, path: dir }, 'usuario', { fromUser: true });
  return { name, dir };
}
const mk = (p, title, extra = {}) => board.createTask({ project: p.name, title, description: 'x', agent: 'claude', ...extra }, 'usuario');
const ASK = 'Comprueba y responde. En su result: VEREDICTO: CORRECTO o CON FALLOS.';
const finishedWith = (id, result) => { board.patch(id, { status: 'done', result }, 'orb', 'task.finished'); return board.task(id); };

// ---- A: the verdict of a verification

test('verdictOf reads the first verdict line, in one place', () => {
  assert.equal(verdictOf('VEREDICTO: CORRECTO\nsin problemas'), 'correcto');
  assert.equal(verdictOf('VEREDICTO: CON FALLOS\n1. no arranca'), 'con fallos');
  assert.equal(verdictOf('VEREDICTO: SEGURO'), 'correcto');
  assert.equal(verdictOf('VEREDICTO: CON RIESGOS'), 'con fallos');
  assert.equal(verdictOf('VEREDICTO: CON FALLOS. Antes estaba VEREDICTO: CORRECTO'), 'con fallos');
  assert.equal(verdictOf('todo bien'), 'sin veredicto claro');
  assert.equal(verdictOf(null), 'sin veredicto claro');
});

test('only a read-only task asked for a verdict is a verification', () => {
  assert.equal(isVerification({ readonly: true, review_of: 3, description: 'x' }), true);
  assert.equal(isVerification({ readonly: true, review_of: null, description: ASK }), true);
  assert.equal(isVerification({ readonly: false, review_of: null, description: ASK }), false);
  assert.equal(isVerification({ readonly: true, review_of: null, description: 'revisa los logs' }), false);
});

test('a verification with failures keeps back its dependants until the user accepts it', () => {
  const p = repo();
  const piece = mk(p, 'Pieza'); const check = mk(p, 'Verificación', { readonly: true, depends_on: [piece.id], description: ASK });
  const next = mk(p, 'Siguiente', { depends_on: [check.id] });
  finishedWith(piece.id, 'hecho');
  finishedWith(check.id, 'VEREDICTO: CON FALLOS\n1. no compila');
  assert.equal(board.depsDone(board.task(next.id)), false);
  assert.deepEqual(board.readyTasks('auto').map((x) => x.id).filter((id) => id === next.id), []);
  const why = board.waitReason(board.task(next.id));
  assert.equal(why.kind, 'deps'); assert.equal(why.on[0].verdict, 'failed');
  // not releasable by the agent's own status changes: only the user's accept
  assert.equal(board.depsDone(board.task(next.id)), false);
  board.accept([check.id], 'usuario');
  assert.equal(board.depsDone(board.task(next.id)), true);
  assert.deepEqual(board.readyTasks('auto').map((x) => x.id).filter((id) => id === next.id), [next.id]);
  assert.equal(board.waitReason(board.task(next.id)), null);
});

test('a verification without the verdict it was asked for holds too; a correct one releases', () => {
  const p = repo();
  const none = mk(p, 'Sin veredicto', { readonly: true, description: ASK }); const afterNone = mk(p, 'Tras sin', { depends_on: [none.id] });
  finishedWith(none.id, 'He mirado todo, parece bien.');
  assert.equal(board.depsDone(board.task(afterNone.id)), false);
  assert.equal(board.waitReason(board.task(afterNone.id)).on[0].verdict, 'none');
  const ok = mk(p, 'Correcta', { readonly: true, description: ASK }); const afterOk = mk(p, 'Tras correcta', { depends_on: [ok.id] });
  finishedWith(ok.id, 'VEREDICTO: CORRECTO\nnada que arreglar');
  assert.equal(board.depsDone(board.task(afterOk.id)), true);
  const review = mk(p, 'Review', { readonly: true, review_of: ok.id }); const afterReview = mk(p, 'Tras review', { depends_on: [review.id] });
  finishedWith(review.id, 'sin formato');
  assert.equal(board.depsDone(board.task(afterReview.id)), false, 'a Task Review also has to give its verdict');
});

test('a normal task that only mentions the words does not hold anything', () => {
  const p = repo();
  const writer = mk(p, 'Escribe', { description: ASK }); const read = mk(p, 'Lee', { readonly: true, description: 'resume el repositorio' });
  const afterWriter = mk(p, 'Tras escribe', { depends_on: [writer.id] }); const afterRead = mk(p, 'Tras lee', { depends_on: [read.id] });
  finishedWith(writer.id, 'VEREDICTO: CON FALLOS en mi opinión'); finishedWith(read.id, 'VEREDICTO: CON FALLOS dice el informe antiguo');
  assert.equal(board.depsDone(board.task(afterWriter.id)), true);
  assert.equal(board.depsDone(board.task(afterRead.id)), true);
});

test('a dependant already running is not touched; the owner is told once, and a rerun asks for a new OK', () => {
  const p = repo();
  const check = mk(p, 'Verificación', { readonly: true, description: ASK });
  const started = mk(p, 'Ya en marcha', { depends_on: [check.id] }); const queued = mk(p, 'En cola', { depends_on: [check.id] });
  board.patch(started.id, { status: 'running' }, 'orb', 'task.launched');
  facts.length = 0;
  const notices = () => board.all("SELECT body FROM chat WHERE role = 'notice' AND body LIKE ?", `%#${check.id}%`).length;
  const done = finishedWith(check.id, 'VEREDICTO: CON FALLOS');
  sched.holdOnVerdict(done);
  assert.equal(board.task(started.id).status, 'running');
  assert.equal(facts.length, 1); assert.equal(facts[0].kind, 'held'); assert.equal(facts[0].task, check.id);
  assert.equal(notices(), 1);
  assert.match(board.all("SELECT body FROM chat WHERE role = 'notice' ORDER BY id DESC LIMIT 1")[0].body, new RegExp(`#${queued.id}`));
  // accepted, then repeated and failing again: held again
  board.accept([check.id], 'usuario');
  assert.equal(board.depsDone(board.task(queued.id)), true);
  sched.holdOnVerdict(finishedWith(check.id, 'VEREDICTO: CON FALLOS otra vez'));
  assert.equal(board.depsDone(board.task(queued.id)), false);
});

test('with no dependants waiting nobody is told', () => {
  const p = repo();
  const check = mk(p, 'Sola', { readonly: true, description: ASK });
  facts.length = 0;
  sched.holdOnVerdict(finishedWith(check.id, 'VEREDICTO: CON FALLOS'));
  assert.deepEqual(facts, []);
});

// ---- B: a task its agent never closed

const ended = { code: 0, state: { final: 'te cuento lo que haré', text: 'te cuento lo que haré', isError: false }, stderr: '', stopped: false, timedOut: false, limit: null };
const folderTask = (p, extra = {}) => {
  const task = mk(p, 'Trabajo', extra);
  sched.folderWorkspace(board.task(task.id), board.project(p.name));
  board.patch(task.id, { status: 'running', pid: 4242, workdir: p.dir }, 'orb', 'task.launched');
  return board.task(task.id);
};
const finish = async (id) => { sched.running.set(id, { sessionId: 's', agent: 'claude' }); await sched.finish(id, ended); };

test('a writing task never closed that changed no file waits for review and holds its dependants', async () => {
  const p = repo(); const task = folderTask(p); const next = mk(p, 'Sigue', { depends_on: [task.id] });
  await finish(task.id);
  assert.equal(board.task(task.id).status, 'blocked');
  assert.ok(board.heldInfo(board.task(task.id)), 'a hold the user can accept');
  assert.equal(board.depsDone(board.task(next.id)), false);
  board.patch(task.id, { status: 'done' }, 'usuario', 'task.review_accepted');
  assert.equal(board.depsDone(board.task(next.id)), true);
});

test('a task never closed that did change files, or a read-only one, stays done', async () => {
  const p = repo();
  const wrote = folderTask(p); fs.writeFileSync(path.join(p.dir, 'nuevo.txt'), 'n\n');
  await finish(wrote.id);
  assert.equal(board.task(wrote.id).status, 'done');
  const reader = folderTask(p, { readonly: true });
  await finish(reader.id);
  assert.equal(board.task(reader.id).status, 'done');
  const review = folderTask(p, { review_of: wrote.id, readonly: true });
  await finish(review.id);
  assert.equal(board.task(review.id).status, 'done');
});

test('a task closed by its agent is not held even with no files', async () => {
  const p = repo(); const task = folderTask(p);
  board.patch(task.id, { status: 'done', result: 'nada que cambiar: ya estaba' }, 'orb', 'task.updated');
  await finish(task.id);
  assert.equal(board.task(task.id).status, 'done');
});

test('a copy (isolated) task that wrote nothing is held; one that wrote is not; no repository keeps today', async () => {
  const p = repo();
  const copy = (file) => {
    const task = mk(p, `copia ${file ?? 'vacía'}`, { mode: 'aislada' });
    const wt = prepareWorkdir(board.task(task.id), board.project(p.name), ctx.paths.worktrees);
    if (file) fs.writeFileSync(path.join(wt.workdir, file), 'n\n');
    board.patch(task.id, { status: 'running', pid: 4242, branch: wt.branch, workdir: wt.workdir }, 'orb', 'task.launched');
    return task;
  };
  const empty = copy(null); const wrote = copy('c.txt');
  await finish(empty.id); await finish(wrote.id);
  assert.equal(board.task(empty.id).status, 'blocked');
  assert.equal(board.task(wrote.id).status, 'done');
  // a folder that is not a repository: the answer is unknown and the task stays done
  const plain = path.join(t.home, 'web', 'sinrepo'); fs.mkdirSync(plain, { recursive: true });
  board.addProject({ name: 'sinrepo', path: plain }, 'usuario', { fromUser: true });
  const noGit = board.createTask({ project: 'sinrepo', title: 'Sin git', description: 'x', agent: 'claude' }, 'usuario');
  sched.folderWorkspace(board.task(noGit.id), board.project('sinrepo'));
  board.patch(noGit.id, { status: 'running', pid: 4242, workdir: plain }, 'orb', 'task.launched');
  await finish(noGit.id);
  assert.equal(board.task(noGit.id).status, 'done');
});

// ---- C: the hold is only for what finished under this rule, and the report's OK does not release it

test('a verification marked when it finished holds also when its dependant comes later; an unmarked old one does not', () => {
  const p = repo();
  const check = mk(p, 'Verificación', { readonly: true, description: ASK });
  finishedWith(check.id, 'VEREDICTO: CON FALLOS');
  assert.equal(board.setting(`verdict_held:${check.id}`), '1', 'marked at the finish, with nothing waiting yet');
  const late = mk(p, 'Llega tarde', { depends_on: [check.id] });
  assert.equal(board.depsDone(board.task(late.id)), false, 'a dependant created later is held');
  board.accept([check.id], 'usuario');
  assert.equal(board.setting(`verdict_held:${check.id}`), '', 'cleared on accept');
  assert.equal(board.depsDone(board.task(late.id)), true);
  // finished before the mark existed: no hold
  const old = mk(p, 'Antigua', { readonly: true, description: ASK });
  finishedWith(old.id, 'VEREDICTO: CON FALLOS'); board.setting(`verdict_held:${old.id}`, '');
  assert.equal(board.depsDone(board.task(mk(p, 'Tras antigua', { depends_on: [old.id] }).id)), true);
  // a rerun clears the mark until it finishes again
  const again = mk(p, 'Repetida', { readonly: true, description: ASK });
  finishedWith(again.id, 'VEREDICTO: CON FALLOS');
  board.patch(again.id, { status: 'running' }, 'orb', 'task.launched');
  assert.equal(board.setting(`verdict_held:${again.id}`), '');
  finishedWith(again.id, 'VEREDICTO: CORRECTO');
  assert.equal(board.setting(`verdict_held:${again.id}`), '');
});

test('the OK to the coordinator\'s report does not accept a verification with a verdict hold', async () => {
  const { buildApi } = await import('../src/engine/api/index.mjs');
  const { DESKTOP } = await import('../src/domain/security/permissions.mjs');
  const api = buildApi({ board, sessions: { list: () => [] }, orchestrator: null, scheduler: sched, emit: () => {}, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
  const p = repo();
  const check = mk(p, 'Verificación', { readonly: true, description: ASK }); const plain = mk(p, 'Normal');
  board.patch(check.id, { status: 'running' }, 'orb', 'task.launched'); board.patch(plain.id, { status: 'running' }, 'orb', 'task.launched');
  finishedWith(check.id, 'VEREDICTO: CON FALLOS'); finishedWith(plain.id, 'hecho');
  const lastRun = (id) => board.one("SELECT MAX(id) AS id FROM events WHERE task_id = ? AND kind = 'task.launched'", id).id;
  const report = board.addChat('assistant', 'informe', { kind: 'report', project: p.name, tasks: [check.id, plain.id], runs: { [check.id]: lastRun(check.id), [plain.id]: lastRun(plain.id) } });
  const out = await api.call('chat.accept', { id: report.id }, DESKTOP);
  assert.deepEqual(out, [plain.id]);
  assert.equal(board.isAccepted(check.id), false);
  assert.ok(board.verdictHold(board.task(check.id)), 'the wait reason stays');
});
