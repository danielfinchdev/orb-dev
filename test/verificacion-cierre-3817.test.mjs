// 3.8.17: a verification that ends with failures (or without the verdict it was asked for) keeps back what waits for
// it until the user accepts it.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Board } from '../src/domain/tasks/board.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { verdictOf, isVerification } from '../src/domain/tasks/verdict.mjs';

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
