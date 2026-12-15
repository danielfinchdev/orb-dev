// A task's permission nobody answers: by default the task keeps waiting and the owner is reminded (once, then every 4 h at
// most); with «Denegar» it is denied as before; a Codex hook about to end closes the task as blocked, never as done.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/engine/sessions.mjs';
import { ctx } from '../src/platform/context.mjs';
import { approvalWaitAction } from '../src/domain/rules/rails.mjs';
import { DEFAULT_CONFIG } from '../src/platform/config-file.mjs';

let t;
before(() => { t = tempHome(); });
after(() => t.cleanup());

const MIN = 60_000; const HOUR = 60 * MIN;
// A Sessions with just what watchRun touches: one pending card of session «s» that was asked `ageMs` ago.
function fake({ ageMs, agent = 'claude', status = 'pending' }) {
  const log = { responded: [], steered: [], overdue: [], expired: [], done: [], items: [], interrupted: 0, ended: 0 };
  const row = { id: 7, session_id: 's', role: 'system', kind: 'approval', body: JSON.stringify({ id: 'r1', title: 'git push', status }), at: new Date(Date.now() - ageMs).toISOString() };
  const live = { respond: (id, d) => { log.responded.push([id, d]); return true; }, steer: (x) => log.steered.push(x), caps: { steer: true }, interrupt: async () => { log.interrupted++; } };
  const run = { agent, startedAt: Date.now() - ageMs, waitMs: 0, pausedAt: null };
  const self = Object.assign(Object.create(Sessions.prototype), {
    running: new Map([['s', run]]), approvals: new Map([['s:r1', 7]]), reminded: new Map(), lives: new Map([['s', { live }]]),
    board: { one: () => row }, get: () => ({ id: 's', kind: 'task', task_id: 3 }), log: () => {}, emit: () => {},
    updateItem: (id, body) => log.items.push(body.status), addItem: () => {}, tellStop: () => {}, closeLive: () => {},
    onApprovalOverdue: (s, item, o) => log.overdue.push(o), onApprovalExpired: () => log.expired.push(1), onApprovalDone: (s, r, st) => log.done.push(st), onAgentEnd: () => { log.ended++; }
  });
  return { self, run, log };
}
const tick = (self, run) => Sessions.prototype.watchRun.call(self, 's', run, { timeoutMs: 0, taskId: 3 });
const setConfig = (patch) => { ctx.config = { ...ctx.config, approvalWaitMinutes: 10, ...patch }; };

test('a config with no value waits (the default), and only «deny» denies', () => {
  assert.equal(DEFAULT_CONFIG.approvalWaitAction, 'wait');
  setConfig({ approvalWaitAction: undefined }); assert.equal(approvalWaitAction(), 'wait');
  setConfig({ approvalWaitAction: 'whatever' }); assert.equal(approvalWaitAction(), 'wait');
  setConfig({ approvalWaitAction: 'deny' }); assert.equal(approvalWaitAction(), 'deny');
});

test('wait: past the time nothing is denied, one reminder, none per tick, one more after 4 h', () => {
  setConfig({ approvalWaitAction: 'wait' });
  const { self, run, log } = fake({ ageMs: 11 * MIN });
  tick(self, run); tick(self, run); tick(self, run);
  assert.deepEqual(log.overdue, [{ again: false }], 'one reminder');
  assert.deepEqual(log.responded, [], 'never answered for the owner (never allowed, never denied)');
  assert.deepEqual(log.items, []); assert.ok(self.approvals.has('s:r1'), 'still pending and answerable');
  self.reminded.set('s:r1', Date.now() - 3 * HOUR - 50 * MIN); tick(self, run);
  assert.equal(log.overdue.length, 1, 'under 4 h since the last one: none');
  self.reminded.set('s:r1', Date.now() - 4 * HOUR - MIN); tick(self, run);
  assert.deepEqual(log.overdue.map((o) => o.again), [false, true]);
});

test('wait: before the time there is no reminder, and 0 minutes means wait for ever with none', () => {
  setConfig({ approvalWaitAction: 'wait' });
  let f = fake({ ageMs: 5 * MIN }); tick(f.self, f.run); assert.deepEqual(f.log.overdue, []);
  setConfig({ approvalWaitAction: 'wait', approvalWaitMinutes: 0 });
  f = fake({ ageMs: 5 * HOUR }); tick(f.self, f.run); assert.deepEqual(f.log.overdue, []); assert.deepEqual(f.log.responded, []);
});

test('wait: the reminder memory of an answered card is dropped', () => {
  setConfig({ approvalWaitAction: 'wait' });
  const f = fake({ ageMs: 11 * MIN }); tick(f.self, f.run); assert.ok(f.self.reminded.has('s:r1'));
  f.self.approvals.clear(); tick(f.self, f.run); assert.equal(f.self.reminded.size, 0);
});

test('deny: past the time it is denied, the agent told, the old way', () => {
  setConfig({ approvalWaitAction: 'deny' });
  const { self, run, log } = fake({ ageMs: 11 * MIN });
  tick(self, run);
  assert.deepEqual(log.responded, [['r1', 'deny']]); assert.deepEqual(log.items, ['timeout']);
  assert.equal(log.steered.length, 1); assert.equal(log.expired.length, 1); assert.deepEqual(log.overdue, []);
});

test('Codex: a card near the end of its 24 h hook is denied cleanly and the turn ends halted (blocked, not done), in both modes and with 0 minutes', () => {
  for (const patch of [{ approvalWaitAction: 'wait' }, { approvalWaitAction: 'deny' }, { approvalWaitAction: 'wait', approvalWaitMinutes: 0 }]) {
    setConfig(patch);
    const { self, run, log } = fake({ ageMs: 24 * HOUR - 10 * MIN, agent: 'codex' });
    tick(self, run);
    assert.deepEqual(log.responded, [['r1', 'deny']], JSON.stringify(patch));
    assert.ok(run.halted?.why, 'halted: the task waits for review as blocked');
    assert.equal(run.stopped, undefined, 'not a user stop (that one ends as failed)');
    assert.equal(log.interrupted, 1); assert.deepEqual(log.overdue, [{ gaveUp: true }]); assert.equal(log.ended, 1);
    assert.equal(self.approvals.has('s:r1'), false);
  }
});

test('Claude has no hook limit: a day later it only keeps reminding', () => {
  setConfig({ approvalWaitAction: 'wait' });
  const { self, run, log } = fake({ ageMs: 30 * HOUR, agent: 'claude' });
  tick(self, run);
  assert.deepEqual(log.responded, []); assert.equal(run.halted, undefined); assert.equal(log.overdue.length, 1);
});

test('Ajustes has the choice, in both languages, and the schedule form hint is true for each mode', async () => {
  const fs = await import('node:fs');
  const general = fs.readFileSync(new URL('../src/ui/views/settings/general.jsx', import.meta.url), 'utf8');
  assert.match(general, /save\(\{ approvalWaitAction: a \}\)/);
  assert.match(general, /data-testid="approval-action"/);
  const sched = fs.readFileSync(new URL('../src/ui/views/schedules.jsx', import.meta.url), 'utf8');
  assert.match(sched, /app\?\.approvalWaitAction === 'deny' \? 'schedules\.permHint' : 'schedules\.permHintWait'/);
  for (const lg of ['es', 'en']) {
    const st = fs.readFileSync(new URL(`../src/shared/locales/${lg}/settings.mjs`, import.meta.url), 'utf8');
    for (const k of ['approvalAction', 'approvalActionWait', 'approvalActionDeny', 'approvalActionHint']) assert.ok(st.includes(`'settings.${k}'`), `${lg} ${k}`);
    assert.ok(fs.readFileSync(new URL(`../src/shared/locales/${lg}/schedules.mjs`, import.meta.url), 'utf8').includes("'schedules.permHintWait'"));
  }
});
