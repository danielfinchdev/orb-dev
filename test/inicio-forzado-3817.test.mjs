// 3.8.17: «Iniciar de todos modos» starts a manual task too, says why it cannot start now, and never reports a start
// that did not happen. Three outcomes: started, waiting (with the reason; it goes by itself) and an error.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP } from '../src/domain/security/permissions.mjs';
import { DELETING_PROJECTS } from '../src/platform/state.mjs';
import { recordRate } from '../src/domain/usage/budget.mjs';
import { ctx } from '../src/platform/context.mjs';

const home = tempHome({ maxParallel: 5, perAgent: 1, oneAtATime: false });
after(() => home.cleanup());

// A scheduler whose launch only marks the task running (no agent process), as the folder tests do.
function setup() {
  const board = new Board();
  // the database is shared by the tests of this file: what an earlier test left open is not this one's, and a new scheduler
  // would take it up as a restart does
  board.run("UPDATE tasks SET status = 'cancelled', pid = NULL WHERE status IN ('queued', 'running')");
  recordRate(board, 'claude', { utilization: 0.1, resetAt: Date.now() + 3_600_000, window: 'five_hour', status: 'allowed' });
  const sched = new Scheduler(board, { closeLive() {}, stop() {}, pendingApprovals: () => [] }, { log: () => {} });
  const launched = [];
  sched.launch = (task, agent, account) => {
    launched.push(task.id);
    board.patch(task.id, { status: 'running', workdir: board.project(task.project).path }, 'orb', 'task.launched');
    board.setting(`budget_ok:${task.id}`, ''); board.setting(`start_now:${task.id}`, ''); board.setting(`wait_notice:${task.id}`, '');
    sched.running.set(task.id, { agent, account });
  };
  const api = buildApi({ board, sessions: { list: () => [] }, orchestrator: null, scheduler: sched, emit: () => {}, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
  const dir = path.join(home.home, 'web', `forzado-${Math.random().toString(36).slice(2, 8)}`); fs.mkdirSync(dir, { recursive: true });
  const project = path.basename(dir);
  board.addProject({ name: project, path: dir }, 'usuario');
  const other = path.join(home.home, 'web', `otro-${Math.random().toString(36).slice(2, 8)}`); fs.mkdirSync(other, { recursive: true });
  board.addProject({ name: path.basename(other), path: other }, 'usuario');
  const mk = (title, extra = {}) => board.createTask({ project, title, description: 'x', agent: 'claude', ...extra }, 'usuario');
  const go = (id) => api.call('tasks.launchAnyway', { id }, DESKTOP);
  return { board, sched, api, launched, mk, go, project, other: path.basename(other) };
}

test('a manual task started anyway launches once, and no other manual task does', async () => {
  const { board, sched, launched, mk, go } = setup();
  const one = mk('Manual uno', { launch: 'manual' }); const two = mk('Manual dos', { launch: 'manual' });
  sched.tick();
  assert.deepEqual(launched, [], 'a manual task never starts by itself');
  const answer = await go(one.id);
  assert.equal(answer.outcome, 'started');
  assert.deepEqual(launched, [one.id]);
  sched.tick(); sched.tick();
  assert.deepEqual(launched, [one.id], 'not twice');
  assert.equal(board.task(two.id).status, 'queued', 'the other manual task is untouched');
});

test('a manual task that goes back to the queue does not start again by itself', async () => {
  const { board, sched, launched, mk, go } = setup();
  const one = mk('Manual', { launch: 'manual' });
  await go(one.id);
  board.patch(one.id, { status: 'done' }, 'orb', 'task.done'); sched.running.delete(one.id);
  board.requeue(one.id, 'usuario');
  sched.tick();
  assert.deepEqual(launched, [one.id]);
  assert.equal(board.task(one.id).status, 'queued');
  // a request left pending on a task that is cancelled before it starts does not survive either
  const two = mk('Manual dos', { launch: 'manual' });
  board.setting(`start_now:${two.id}`, '1');
  board.patch(two.id, { status: 'cancelled' }, 'usuario', 'task.cancelled');
  board.requeue(two.id, 'usuario');
  sched.tick();
  assert.deepEqual(launched, [one.id]);
});

test('with the agent busy it waits with the reason and starts by itself when the agent is free', async () => {
  const { board, sched, launched, mk, go } = setup();
  const busy = mk('Ocupa a Claude'); sched.tick();
  assert.deepEqual(launched, [busy.id]);
  const next = mk('Esperará', { launch: 'manual' });
  const answer = await go(next.id);
  assert.equal(answer.outcome, 'waiting');
  assert.equal(answer.reason.code, 'agentBusy');
  assert.equal(answer.reason.willStart, true);
  assert.match(answer.reason.text, new RegExp(`#${busy.id}`));
  assert.equal(board.waitReason(board.task(next.id)).kind, 'notice', 'the same place the other reasons are shown');
  assert.match(board.waitReason(board.task(next.id)).text, new RegExp(`#${busy.id}`));
  board.patch(busy.id, { status: 'done' }, 'orb', 'task.done'); sched.running.delete(busy.id);
  sched.tick();
  assert.deepEqual(launched, [busy.id, next.id]);
});

test('an unmet dependency, a missing approval and a project being deleted are errors', async () => {
  const { board, sched, mk, go, other } = setup();
  const dep = mk('Primero'); const waits = mk('Depende', { launch: 'manual', depends_on: [dep.id] });
  await assert.rejects(go(waits.id), new RegExp(`#${dep.id}`));
  const held = mk('Por aprobar', { launch: 'manual' });
  board.run("UPDATE tasks SET status = 'awaiting_approval' WHERE id = ?", held.id);
  await assert.rejects(go(held.id));
  const unsigned = mk('Sin firma', { launch: 'manual' });
  board.run('UPDATE tasks SET sensitivity = ? WHERE id = ?', JSON.stringify(['publish']), unsigned.id);
  await assert.rejects(go(unsigned.id), /aprob/i);
  const gone = board.createTask({ project: other, title: 'En proyecto borrado', description: 'x', agent: 'claude', launch: 'manual' }, 'usuario');
  board.settingJson(DELETING_PROJECTS, [{ name: other }]);
  await assert.rejects(go(gone.id), /eliminando/);
  sched.tick();
  assert.equal(board.task(gone.id).status, 'queued');
});

test('an automatic task over the usage limit starts, as before', async () => {
  const { board, sched, launched, mk, go } = setup();
  recordRate(board, 'claude', { utilization: 0.99, resetAt: Date.now() + 3_600_000, window: 'five_hour', status: 'allowed' });
  const one = mk('Automática');
  sched.tick();
  assert.deepEqual(launched, [], 'over the limit it waits');
  const answer = await go(one.id);
  assert.equal(answer.outcome, 'started');
  assert.deepEqual(launched, [one.id]);
});

test('a manual task started anyway and running at a restart goes on by itself, one agent-claimed task is still released', async () => {
  const { board, launched, mk, go, sched } = setup();
  const one = mk('Forzada', { launch: 'manual' });
  await go(one.id);
  assert.deepEqual(launched, [one.id]);
  const claimed = mk('Cogida por un agente', { launch: 'manual' });
  board.patch(claimed.id, { status: 'running', assigned_to: 'claude' }, 'claude', 'task.claimed');
  assert.deepEqual(board.releaseUnclaimed(), [claimed.id], 'only the one an agent took goes back to the queue');
  assert.equal(board.task(one.id).status, 'running');
  // the engine starts again: a new scheduler finds it running and continues it
  const again = new Scheduler(board, { closeLive() {}, stop() {}, pendingApprovals: () => [] }, { log: () => {} });
  const second = [];
  again.launch = (task) => { second.push(task.id); board.patch(task.id, { status: 'running', workdir: board.project(task.project).path }, 'orb', 'task.launched'); again.running.set(task.id, { agent: 'claude', account: 'claude' }); };
  assert.equal(board.task(one.id).status, 'queued');
  assert.equal(board.setting(`start_now:${one.id}`), '1');
  again.tick();
  assert.deepEqual(second, [one.id], 'it is launched again without anyone pressing the button');
  assert.equal(board.task(claimed.id).status, 'queued');
  assert.notDeepEqual(second.includes(claimed.id), true, 'the released manual task still waits for a conversation');
  again.tick();
  assert.deepEqual(second, [one.id], 'only once');
  assert.ok(sched);
});

test('when what holds the agent is not a task the reason does not say «#undefined»', async () => {
  const { sched, mk, go, board } = setup();
  const busy = mk('Ocupa'); sched.tick();
  const slot = sched.running.get(busy.id); sched.running.delete(busy.id); sched.running.set('chat-x', slot);
  board.patch(busy.id, { status: 'done' }, 'orb', 'task.done');
  const next = mk('Espera', { launch: 'manual' });
  const answer = await go(next.id);
  assert.equal(answer.outcome, 'waiting');
  assert.equal(answer.reason.code, 'agentBusy');
  assert.doesNotMatch(answer.reason.text, /undefined|#/);
  assert.match(answer.reason.text, /Claude/);
});

test('with no account usable now the reason says so instead of naming a holder', async () => {
  const { sched, mk, go } = setup();
  const limit = ctx.config.perAgent; ctx.config.perAgent = 0;
  try {
    const next = mk('Sin cuenta', { launch: 'manual' });
    const answer = await go(next.id);
    assert.equal(answer.outcome, 'waiting');
    assert.equal(answer.reason.code, 'noAccount');
    assert.doesNotMatch(answer.reason.text, /undefined|#/);
    assert.match(answer.reason.text, /cuenta/);
  } finally { ctx.config.perAgent = limit; }
  assert.ok(sched);
});

test('a manual task a chat claimed and left running at a restart is not started by Orb', async () => {
  const { board, mk } = setup();
  const task = mk('Cogida por un chat', { launch: 'manual' });
  board.patch(task.id, { status: 'running', assigned_to: 'claude', claimed_session: 'chat-1' }, 'claude', 'task.claimed');
  new Scheduler(board, { closeLive() {}, stop() {}, pendingApprovals: () => [] }, { log: () => {} });
  assert.notEqual(board.setting(`start_now:${task.id}`), '1', 'no start_now: the chat owns it');
});

test('a queued task kept out by the agent limit says so only while the holder waits for a permission', () => {
  const { board, sched, mk } = setup();
  const holder = mk('Espera permiso'); const next = mk('En cola');
  board.patch(holder.id, { status: 'running' }, 'orb', 'task.launched');
  sched.running.set(holder.id, { sessionId: 's1', agent: 'claude', account: 'claude' });
  let pending = [];
  sched.sessions.pendingApprovals = () => pending;
  const waiting = () => board.events?.(next.id) ?? board.all('SELECT id FROM events WHERE task_id = ? AND kind = ?', next.id, 'task.waiting');
  sched.tick(); sched.tick();
  assert.equal(board.waitReason(board.task(next.id)), null, 'an ordinary queue gets no notice');
  assert.equal(waiting().length, 0);
  pending = [{ id: 'r1' }];
  sched.tick(); sched.tick(); sched.tick();
  assert.match(board.waitReason(board.task(next.id)).text, new RegExp(`#${holder.id}.*permiso`));
  assert.equal(waiting().length, 1, 'written once, not every tick');
  pending = [];
  sched.tick();
  assert.equal(board.waitReason(board.task(next.id)), null, 'cleared when the permission is answered');
});

test('«one at a time» behind a task that waits for a permission says why', () => {
  const { board, sched, mk } = setup();
  const limit = ctx.config.oneAtATime; ctx.config.oneAtATime = true;
  try {
    const holder = mk('Espera permiso'); const next = mk('En cola');
    board.patch(holder.id, { status: 'running' }, 'orb', 'task.launched');
    sched.running.set(holder.id, { sessionId: 's1', agent: 'claude', account: 'claude' });
    sched.sessions.pendingApprovals = () => [{ id: 'r1' }];
    sched.tick();
    assert.match(board.waitReason(board.task(next.id)).text, /permiso/);
  } finally { ctx.config.oneAtATime = limit; }
});

test('a started manual task that Orb itself puts back in the queue starts again by itself', async () => {
  const { board, sched, launched, mk, go } = setup();
  // the usage limit resets: Orb's own continuation
  const one = mk('Limitada', { launch: 'manual' });
  await go(one.id);
  board.patch(one.id, { status: 'limited', limited_until: new Date(Date.now() - 1000).toISOString() }, 'orb', 'task.limited'); sched.running.delete(one.id);
  sched.tick();
  assert.deepEqual(launched, [one.id, one.id], 'it runs again without anyone pressing the button');
  board.patch(one.id, { status: 'done' }, 'orb', 'task.done'); sched.running.delete(one.id);
  // a followup the user left for the running task is Orb's continuation of the same run
  const two = mk('Con seguimiento', { launch: 'manual' });
  await go(two.id);
  board.patch(two.id, { status: 'done' }, 'orb', 'task.done'); sched.running.delete(two.id);
  board.requeue(two.id, 'usuario', 'task.followup', { own: true });
  assert.equal(board.setting(`start_now:${two.id}`), '1');
  // the one the user retries, an agent requeues or a chat claimed does not
  const three = mk('Reintento', { launch: 'manual' });
  await go(three.id);
  board.patch(three.id, { status: 'failed' }, 'orb', 'task.failed'); sched.running.delete(three.id);
  board.requeue(three.id, 'claude');
  assert.notEqual(board.setting(`start_now:${three.id}`), '1', 'an agent requeue never starts a manual task');
  const four = mk('Cogida', { launch: 'manual' });
  board.patch(four.id, { status: 'running', assigned_to: 'claude', claimed_session: 'c' }, 'claude', 'task.claimed');
  board.patch(four.id, { status: 'done' }, 'claude', 'task.done');
  board.requeue(four.id, 'orb', 'task.resumed', { own: true });
  assert.notEqual(board.setting(`start_now:${four.id}`), '1', 'claimed by a chat: not started by Orb');
  const five = mk('Cancelada', { launch: 'manual' });
  await go(five.id);
  board.patch(five.id, { status: 'cancelled' }, 'usuario', 'task.cancelled'); sched.running.delete(five.id);
  board.requeue(five.id, 'usuario');
  assert.notEqual(board.setting(`start_now:${five.id}`), '1');
});
