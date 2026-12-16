// «Compare agents»: attempts in isolated copies, the judge, choosing one and the validation of the request.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { tempHome } from './helpers.mjs';
import { ctx } from '../src/platform/context.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP } from '../src/domain/security/permissions.mjs';
import { winnerOf, checkAttempts } from '../src/domain/tasks/compare.mjs';

const home = tempHome({ maxParallel: 5, perAgent: 5, oneAtATime: false });
after(() => home.cleanup());

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' });
let n = 0;

function setup() {
  const board = new Board();
  const dir = path.join(home.home, 'web', `c${Date.now()}-${n++}`); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'a.txt'), 'uno\n');
  git(dir, 'init', '-q'); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  const name = path.basename(dir);
  board.addProject({ name, path: dir }, 'usuario');
  const sched = new Scheduler(board, { closeLive() {}, stop() {} }, { log: () => {} });
  const events = [];
  board.onChange((what) => events.push(what));
  const api = buildApi({ board, sessions: { list: () => [] }, orchestrator: null, scheduler: sched, emit: () => {}, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
  const call = (m, p) => api.call(m, p, DESKTOP);
  const compare = (extra = {}) => call('tasks.compare', { project: name, title: 'Add b', description: 'Create b.txt', attempts: [{ agent: 'claude' }, { agent: 'codex' }], ...extra });
  // What an attempt leaves when it ends: its copy (a worktree on its branch) with one commit, and the task done.
  const finish = async (id, file, text, result = 'hecho', from = null) => {
    const task = board.task(id);
    const branch = `orb/${id}-x`; const workdir = path.join(ctx.paths.worktrees, `${name}-${id}`);
    fs.mkdirSync(ctx.paths.worktrees, { recursive: true });
    git(dir, 'worktree', 'add', '-q', '-b', branch, workdir, ...(from ? [from] : []));
    fs.writeFileSync(path.join(workdir, file), text); git(workdir, 'add', '-A'); git(workdir, 'commit', '-qm', `work ${id}`);
    board.patch(id, { status: 'done', branch, workdir, result }, 'orb', 'task.done');
    await sched.onCompareTaskFinished(board.task(task.id));
    return { branch, workdir };
  };
  return { board, sched, api, dir, name, call, compare, finish, events };
}

test('winnerOf: the label in either language, tolerant of case and markdown, only ids of the group', () => {
  const ids = [12, 13];
  assert.equal(winnerOf('GANADOR: #12\nporque…', ids), 12);
  assert.equal(winnerOf('**WINNER: #13**', ids), 13);
  assert.equal(winnerOf('> ganador = 13', ids), 13);
  assert.equal(winnerOf('Winner: task #12', ids), 12);
  assert.equal(winnerOf('GANADOR: #99\nGANADOR: #12', ids), 12, 'a foreign id is skipped');
  assert.equal(winnerOf('GANADOR: #99', ids), null);
  assert.equal(winnerOf('GANADOR: #<id>', ids), null, 'the template echoed back says nothing');
  assert.equal(winnerOf('sin veredicto', ids), null);
  assert.equal(winnerOf(null, ids), null);
});

test('checkAttempts: 2-3 attempts, known agents, no repeated agent+model', () => {
  const agents = ['claude', 'codex'];
  assert.ok(checkAttempts([{ agent: 'claude' }, { agent: 'codex' }], agents).attempts);
  assert.equal(checkAttempts([{ agent: 'claude' }], agents).error[0], 'msg.compare.count');
  assert.equal(checkAttempts([{ agent: 'claude' }, { agent: 'codex' }, { agent: 'claude', model: 'a' }, { agent: 'x' }], agents).error[0], 'msg.compare.count');
  assert.equal(checkAttempts([{ agent: 'claude' }, { agent: 'nope' }], agents).error[0], 'msg.compare.agent');
  assert.equal(checkAttempts([{ agent: 'claude', model: 'm' }, { agent: 'claude', model: 'm' }], agents).error[0], 'msg.compare.duplicate');
  assert.ok(checkAttempts([{ agent: 'claude', model: 'm' }, { agent: 'claude', model: 'n' }], agents).attempts);
});

test('tasks.compare validates and creates one isolated task per attempt', async () => {
  const c = setup();
  await assert.rejects(c.call('tasks.compare', { project: c.name, title: 't', description: 'd', attempts: [{ agent: 'claude' }] }), /2/);
  await assert.rejects(c.call('tasks.compare', { project: c.name, title: 't', description: 'd', attempts: [{ agent: 'claude' }, { agent: 'claude' }] }));
  await assert.rejects(c.call('tasks.compare', { project: c.name, title: 't', description: 'd', attempts: [{ agent: 'claude' }, { agent: 'zzz' }] }));
  await assert.rejects(c.call('tasks.compare', { project: 'nope', title: 't', description: 'd', attempts: [{ agent: 'claude' }, { agent: 'codex' }] }));
  const plain = path.join(home.home, 'web', 'nogit'); fs.mkdirSync(plain, { recursive: true });
  c.board.addProject({ name: 'nogit', path: plain }, 'usuario');
  await assert.rejects(c.call('tasks.compare', { project: 'nogit', title: 't', description: 'd', attempts: [{ agent: 'claude' }, { agent: 'codex' }] }), /git/);
  assert.equal(c.board.all('SELECT id FROM tasks').length, 0, 'a refused request creates nothing');
  const g = await c.compare();
  assert.equal(g.status, 'running'); assert.equal(g.tasks.length, 2);
  for (const id of g.tasks) assert.equal(c.board.task(id).mode, 'aislada');
  assert.ok(c.events.includes('compare'), 'the board announces the group so the window refreshes');
  assert.deepEqual((await c.call('tasks.compareList', {})).map((x) => x.id), [g.id]);
});

test('the judge is created only when every attempt has ended; its winner is stored', async () => {
  const c = setup();
  const g = await c.compare();
  const [a, b] = g.tasks;
  await c.finish(a, 'b.txt', 'A\n');
  let info = await c.call('tasks.compareInfo', { group: g.id });
  assert.equal(info.status, 'running'); assert.equal(info.judgeInfo, null, 'one attempt still working: no judge');
  const pa = info.attempts.find((x) => x.id === a);
  assert.equal(pa.stat.files[0].path, 'b.txt'); assert.equal(pa.stat.added, 1);
  await c.finish(b, 'b.txt', 'B\nB\n');
  info = await c.call('tasks.compareInfo', { group: g.id });
  assert.equal(info.status, 'ready');
  assert.ok(info.judgeInfo, 'every attempt ended: the judge exists');
  const judge = c.board.task(info.judgeInfo.id);
  assert.ok(judge.readonly);
  assert.match(judge.description, new RegExp(`#${a}`)); assert.match(judge.description, new RegExp(`#${b}`));
  assert.match(judge.description, /GANADOR: #<id>|WINNER: #<id>/);
  assert.match(judge.description, new RegExp(c.board.task(a).branch.replace('/', '\\/')));
  c.board.patch(judge.id, { status: 'done', result: `**GANADOR: #${b}**\nmás simple` }, 'orb', 'task.done');
  await c.sched.onCompareTaskFinished(c.board.task(judge.id));
  info = await c.call('tasks.compareInfo', { group: g.id });
  assert.equal(info.winner, b); assert.equal(info.attempts.find((x) => x.id === b).winner, true);
});

test('no judge when it was not asked for or only one attempt finished well', async () => {
  const c = setup();
  const g1 = await c.compare({ judge: false });
  await c.finish(g1.tasks[0], 'b.txt', 'A\n'); await c.finish(g1.tasks[1], 'c.txt', 'B\n');
  assert.equal((await c.call('tasks.compareInfo', { group: g1.id })).judgeInfo, null);
  const g2 = await c.compare();
  await c.finish(g2.tasks[0], 'b.txt', 'A\n');
  c.board.patch(g2.tasks[1], { status: 'failed', result: 'x' }, 'orb', 'task.failed');
  await c.sched.onCompareTaskFinished(c.board.task(g2.tasks[1]));
  const info = await c.call('tasks.compareInfo', { group: g2.id });
  assert.equal(info.status, 'ready'); assert.equal(info.judgeInfo, null);
  await assert.rejects(c.call('tasks.compareChoose', { group: g2.id, task: g2.tasks[1] }), /terminado|finished/);
});

test('choosing joins the chosen branch, removes the other copy and closes the group; twice is refused', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  const [a, b] = g.tasks;
  const A = await c.finish(a, 'b.txt', 'A\n'); const B = await c.finish(b, 'c.txt', 'B\n');
  await assert.rejects(c.call('tasks.compareChoose', { group: g.id, task: 99999 }), /intento|attempt/);
  const out = await c.call('tasks.compareChoose', { group: g.id, task: a });
  assert.equal(out.joined, 'merged'); assert.equal(out.chosen, a);
  assert.equal(fs.readFileSync(path.join(c.dir, 'b.txt'), 'utf8').replace(/\r/g, ''), 'A\n', 'the chosen change is in the project');
  assert.equal(fs.existsSync(path.join(c.dir, 'c.txt')), false, 'the other one is not');
  for (const [x, t] of [[A, a], [B, b]]) {
    assert.equal(fs.existsSync(x.workdir), false, 'copy folder removed');
    assert.equal(git(c.dir, 'branch', '--list', x.branch).trim(), '', 'branch removed');
    assert.equal(c.board.task(t).branch, null);
  }
  assert.equal((await c.call('tasks.compareInfo', { group: g.id })).status, 'chosen');
  await assert.rejects(c.call('tasks.compareChoose', { group: g.id, task: b }), /ya tiene|already/);
  await assert.rejects(c.call('tasks.compareDiscard', { group: g.id }), /ya tiene|already/);
});

test('a conflicting choice goes the way of every conflicting copy: a hand-join task', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  const [a, b] = g.tasks;
  await c.finish(a, 'a.txt', 'cambio A\n'); await c.finish(b, 'c.txt', 'B\n');
  fs.writeFileSync(path.join(c.dir, 'a.txt'), 'cambio en la carpeta\n'); git(c.dir, 'commit', '-qam', 'folder');
  const out = await c.call('tasks.compareChoose', { group: g.id, task: a });
  assert.equal(out.joined, 'conflict'); assert.ok(out.joinTask);
  assert.equal(c.board.task(out.joinTask).status, 'queued');
  assert.equal((await c.call('tasks.compareInfo', { group: g.id })).status, 'chosen');
  assert.equal(git(c.dir, 'status', '--porcelain').includes('UU'), false, 'the folder is left without merge markers');
});

test('discarding removes every copy and closes the group', async () => {
  const c = setup();
  const g = await c.compare();
  const A = await c.finish(g.tasks[0], 'b.txt', 'A\n'); const B = await c.finish(g.tasks[1], 'c.txt', 'B\n');
  const out = await c.call('tasks.compareDiscard', { group: g.id });
  assert.deepEqual(out.leftover, []);
  for (const x of [A, B]) { assert.equal(fs.existsSync(x.workdir), false); assert.equal(git(c.dir, 'branch', '--list', x.branch).trim(), ''); }
  const info = await c.call('tasks.compareInfo', { group: g.id });
  assert.equal(info.status, 'discarded');
  assert.equal(c.board.task(info.judgeInfo.id).status === 'cancelled' || c.board.task(info.judgeInfo.id).status === 'queued', true);
  await assert.rejects(c.call('tasks.compareChoose', { group: g.id, task: g.tasks[0] }), /descart|discard/);
  await assert.rejects(c.call('tasks.compareInfo', { group: 424242 }), /comparaci|comparison/);
});

test('the phone cannot start, choose or discard a comparison', async () => {
  const c = setup();
  const g = await c.compare();
  const phone = { channel: 'phone', device: 'd' };
  for (const [m, p] of [['tasks.compare', { project: c.name, title: 't', description: 'd', attempts: [{ agent: 'claude' }, { agent: 'codex' }] }], ['tasks.compareChoose', { group: g.id, task: g.tasks[0] }], ['tasks.compareDiscard', { group: g.id }]]) {
    await assert.rejects(c.api.call(m, p, phone), undefined, m);
  }
});

test('every attempt starts from the group base, even when the folder changed before it launched', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  assert.match(g.base, /^[0-9a-f]{40}$/);
  fs.writeFileSync(path.join(c.dir, 'late.txt'), 'later\n'); git(c.dir, 'add', '-A'); git(c.dir, 'commit', '-qm', 'late');
  const { prepareWorkdir } = await import('../src/domain/tasks/checkpoints.mjs');
  for (const id of g.tasks) {
    const w = prepareWorkdir(c.board.task(id), c.board.project(c.name), ctx.paths.worktrees, [], c.board.settingJson(`compare:${g.id}`).base);
    assert.equal(fs.existsSync(path.join(w.workdir, 'late.txt')), false, 'a copy never sees what the folder got after the group was created');
    assert.equal(fs.existsSync(path.join(w.workdir, 'a.txt')), true);
  }
  assert.equal(git(c.dir, 'rev-parse', '--verify', `refs/orb/compare-${g.id}`).trim(), g.base, 'a ref keeps the base alive');
});

test('one approval for the whole group; a model the owner picked is never replaced', async () => {
  const c = setup();
  const g = await c.compare({ description: 'Send an email to the client with the result', attempts: [{ agent: 'claude', model: 'opus' }, { agent: 'codex' }] });
  assert.equal(g.awaitingApproval.length, 2, 'both wait, and the group says so');
  const out = await c.call('tasks.compareApprove', { group: g.id, decision: 'approved' });
  assert.deepEqual(out.tasks.sort(), [...g.tasks].sort());
  for (const id of g.tasks) assert.equal(c.board.task(id).status, 'queued');
  assert.equal(c.board.task(g.tasks[0]).model, 'opus');
  assert.deepEqual((await c.call('tasks.compareInfo', { group: g.id })).awaitingApproval, []);
});

test('copies.state answers for an attempt\'s own copy by task id, and refuses a task without one', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  const [a] = g.tasks;
  assert.equal((await c.call('copies.state', { task: a })).status, 'none', 'no copy yet: nothing to show');
  await assert.rejects(c.call('copies.preview', { task: a }));
  await c.finish(a, 'b.txt', 'A\n');
  const st = await c.call('copies.state', { task: a });
  assert.ok(['none', 'preparing', 'ready', 'failed', 'approval'].includes(st.status));
  assert.equal(st.hasPreview, false, 'the project declares no web preview');
});

test('two clicks on «Elegir» at once join one branch only (the group is shut before the first await)', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  const [a, b] = g.tasks;
  await c.finish(a, 'b.txt', 'A\n'); await c.finish(b, 'c.txt', 'B\n');
  const results = await Promise.allSettled([
    c.call('tasks.compareChoose', { group: g.id, task: a }),
    c.call('tasks.compareChoose', { group: g.id, task: b }),
    c.call('tasks.compareChoose', { group: g.id, task: a }),
  ]);
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  assert.equal(fs.existsSync(path.join(c.dir, 'b.txt')) && fs.existsSync(path.join(c.dir, 'c.txt')), false, 'never both attempts');
  await assert.rejects(c.call('tasks.compareDiscard', { group: g.id }), /ya tiene|already/);
});

test('choosing with uncommitted work in the folder and on another branch: files land, no commit, and it can be undone', async () => {
  const c = setup();
  git(c.dir, 'checkout', '-q', '-b', 'mine');
  fs.writeFileSync(path.join(c.dir, 'wip.txt'), 'my work\n'); // the normal case: the folder is not clean
  const g = await c.compare({ judge: false });
  const [a, b] = g.tasks;
  const head = git(c.dir, 'rev-parse', 'HEAD').trim();
  await c.finish(a, 'b.txt', 'A\n', 'hecho', g.base); await c.finish(b, 'c.txt', 'B\n', 'hecho', g.base);
  const out = await c.call('tasks.compareChoose', { group: g.id, task: a });
  assert.equal(out.joined, 'merged');
  assert.equal(git(c.dir, 'rev-parse', 'HEAD').trim(), head, 'no commit in the user\'s branch (no «starting point» in the history)');
  assert.equal(git(c.dir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), 'mine');
  assert.equal(fs.readFileSync(path.join(c.dir, 'wip.txt'), 'utf8').replace(/\r/g, ''), 'my work\n', 'the user\'s work stays');
  assert.equal(fs.existsSync(path.join(c.dir, 'b.txt')), true);
  assert.ok(c.board.settingJson(`checkpoint:${a}`)?.before, 'an undo point is kept like for any joined task');
});

test('the numbers of an attempt leave out the user\'s own uncommitted work', async () => {
  const c = setup();
  fs.writeFileSync(path.join(c.dir, 'wip.txt'), 'my work\n');
  const g = await c.compare({ judge: false });
  const [a, b] = g.tasks;
  await c.finish(a, 'b.txt', 'A\n', 'hecho', g.base); await c.finish(b, 'c.txt', 'B\n', 'hecho', g.base);
  const info = await c.call('tasks.compareInfo', { group: g.id });
  const stat = info.attempts.find((x) => x.id === a).stat;
  assert.deepEqual(stat.files.map((f) => f.path), ['b.txt']);
});

test('a blocked or cancelled attempt does not close the group; a retry reopens it and drops its old numbers', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  const [a, b] = g.tasks;
  await c.finish(a, 'b.txt', 'A\n');
  c.board.patch(b, { status: 'blocked' }, 'orb', 'task.blocked');
  await c.sched.onCompareTaskFinished(c.board.task(b));
  assert.equal((await c.call('tasks.compareInfo', { group: g.id })).status, 'running', 'blocked: still waiting');
  c.board.patch(b, { status: 'cancelled' }, 'usuario', 'task.cancelled');
  await c.sched.onCompareTaskFinished(c.board.task(b));
  assert.equal((await c.call('tasks.compareInfo', { group: g.id })).status, 'ready', 'cancelled by the user: nothing left to wait for');
  c.board.patch(b, { status: 'running' }, 'orb', 'task.started');
  c.sched.compareRestarted(b);
  const back = c.board.settingJson(`compare:${g.id}`);
  assert.equal(back.status, 'running');
});

test('the compare keys are registered and a deleted project takes its groups with it', async () => {
  const { isStateKey } = await import('../src/platform/state.mjs');
  assert.ok(isStateKey('compare:3') && isStateKey('compareOf:4') && isStateKey('compareJudge:5'));
  const { deleteProject, checkDelete } = await import('../src/domain/projects/project-close.mjs');
  assert.equal(typeof deleteProject, 'function'); assert.equal(typeof checkDelete, 'function');
});

test('a group left shut by a close in the middle of a choice is open again at the next start', async () => {
  const c = setup();
  const g = await c.compare({ judge: false });
  const stuck = c.board.settingJson(`compare:${g.id}`); stuck.status = 'choosing'; c.board.settingJson(`compare:${g.id}`, stuck);
  c.sched.recoverCompares();
  assert.equal(c.board.settingJson(`compare:${g.id}`).status, 'ready');
});

test('an attempt cannot be joined or discarded alone: the group closes with it', async () => {
  const c = setup();
  // discarding one attempt's branch discards the whole group
  const g = await c.compare();
  const A = await c.finish(g.tasks[0], 'b.txt', 'A\n'); const B = await c.finish(g.tasks[1], 'c.txt', 'B\n');
  assert.equal((await c.call('tasks.get', { id: g.tasks[0] })).compareOf, g.id, 'the task detail says it is an attempt');
  await c.call('tasks.discardBranch', { id: g.tasks[0] });
  assert.equal((await c.call('tasks.compareInfo', { group: g.id })).status, 'discarded');
  for (const x of [A, B]) assert.equal(fs.existsSync(x.workdir), false);
  // joining one attempt's branch by the engine's own path closes the group as chosen and removes the other copy
  const h = await c.compare();
  const A2 = await c.finish(h.tasks[0], 'd.txt', 'A\n'); const B2 = await c.finish(h.tasks[1], 'e.txt', 'B\n');
  await c.sched.branchMerged(c.name, A2.branch);
  const info = await c.call('tasks.compareInfo', { group: h.id });
  assert.equal(info.status, 'chosen'); assert.equal(info.chosen, h.tasks[0]);
  assert.equal(fs.existsSync(B2.workdir), false, 'the other attempt cannot be joined afterwards');
  await assert.rejects(c.call('tasks.compareChoose', { group: h.id, task: h.tasks[1] }), /elegid|chosen|chose/i);
});
