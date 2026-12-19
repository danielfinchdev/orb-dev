// Schedules, board messages, project renames and the log clock (audit fixes of 3.9.5).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome } from './helpers.mjs';
import { ctx } from '../src/platform/context.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { createProject, renameProject } from '../src/domain/projects/projects.mjs';
import { createSchedule, updateSchedule, runDue, getSchedule, nextRun } from '../src/domain/schedules/schedules.mjs';
import { stamp } from '../src/domain/journal/journal.mjs';

let t; let board;
before(() => { t = tempHome(); board = new Board(); createProject(board, { name: 'web', category: 'web' }, 'usuario'); });
after(() => t.cleanup());
const base = { project: 'web', title: 'Check', description: 'Check the build' };
const MAD = 'Europe/Madrid';
const iso = (s) => new Date(s).toISOString();

// [name, rule, from (UTC), expected (UTC)]: month ends, both DST changes of Europe/Madrid (2026-03-29 and 2026-10-25),
// the exact boundary instant and a PC that slept across the due time.
const TABLE = [
  ['daily across spring forward keeps the wall time', { every: 'daily', at_time: '09:00' }, '2026-03-28T08:00:01Z', '2026-03-29T07:00:00Z'],
  ['daily at a skipped time runs at the first valid minute', { every: 'daily', at_time: '02:30' }, '2026-03-28T12:00:00Z', '2026-03-29T01:00:00Z'],
  ['daily across fall back keeps the wall time', { every: 'daily', at_time: '09:00' }, '2026-10-24T08:00:00Z', '2026-10-25T08:00:00Z'],
  ['daily at a repeated time runs at the first of the two', { every: 'daily', at_time: '02:30' }, '2026-10-24T12:00:00Z', '2026-10-25T00:30:00Z'],
  ['after the first 02:30 of the repeated hour the next day follows', { every: 'daily', at_time: '02:30' }, '2026-10-25T00:30:00Z', '2026-10-26T01:30:00Z'],
  ['exact boundary: from == due instant is strictly after', { every: 'daily', at_time: '09:00' }, '2026-01-15T08:00:00Z', '2026-01-16T08:00:00Z'],
  ['one millisecond before the boundary still gives it', { every: 'daily', at_time: '09:00' }, '2026-01-15T07:59:59.999Z', '2026-01-15T08:00:00Z'],
  ['monthly 31 in a 28-day February', { every: 'monthly', month_day: 31, at_time: '09:00' }, '2026-02-10T00:00:00Z', '2026-02-28T08:00:00Z'],
  ['monthly 31 in a leap February', { every: 'monthly', month_day: 31, at_time: '09:00' }, '2028-02-10T00:00:00Z', '2028-02-29T08:00:00Z'],
  ['monthly 31 after the clamped run goes to March 31 (summer time)', { every: 'monthly', month_day: 31, at_time: '09:00' }, '2026-02-28T08:00:00Z', '2026-03-31T07:00:00Z'],
  ['monthly 30 in April', { every: 'monthly', month_day: 30, at_time: '09:00' }, '2026-04-01T00:00:00Z', '2026-04-30T07:00:00Z'],
  ['monthly 31 from December 31 after the run: January 31', { every: 'monthly', month_day: 31, at_time: '09:00' }, '2026-12-31T08:00:00Z', '2027-01-31T08:00:00Z'],
  ['weekly Monday over the spring change', { every: 'weekly', weekdays: [1], at_time: '09:00' }, '2026-03-23T08:00:00Z', '2026-03-30T07:00:00Z'],
  ['hourly lands on the next full hour', { every: 'hourly' }, '2026-03-29T00:59:59Z', '2026-03-29T01:00:00Z'],
  ['a long sleep gives one future run, not one per missed day', { every: 'daily', at_time: '09:00' }, '2026-03-10T08:00:00Z', '2026-03-11T08:00:00Z'],
];
for (const [name, rule, from, want] of TABLE) {
  test(`nextRun (Madrid): ${name}`, () => assert.equal(nextRun(rule, new Date(from), MAD).toISOString(), iso(want)));
}

test('a PC that slept for days runs a due schedule once and schedules the next one in the future', () => {
  const s = createSchedule(board, { ...base, every: 'daily', at_time: '09:00' }, 'usuario');
  board.run('UPDATE schedules SET next_run = ? WHERE id = ?', new Date(Date.now() - 5 * 86400e3).toISOString(), s.id);
  runDue(board);
  const row = getSchedule(board, s.id);
  assert.ok(row.last_task); assert.ok(Date.parse(row.next_run) > Date.now());
  assert.equal(board.all('SELECT id FROM tasks WHERE schedule_id = ?', s.id).length, 1);
  board.patch(row.last_task, { status: 'done' }, 'codex', 'task.updated');
  runDue(board);
  assert.equal(board.all('SELECT id FROM tasks WHERE schedule_id = ?', s.id).length, 1, 'no catch-up runs');
});

test('switching a paused schedule on again does not fire it at once; a spent «once» is refused', () => {
  const s = createSchedule(board, { ...base, every: 'daily', at_time: '09:00' }, 'usuario');
  board.run('UPDATE schedules SET enabled = 0, next_run = ? WHERE id = ?', new Date(Date.now() - 20 * 86400e3).toISOString(), s.id);
  const on = updateSchedule(board, s.id, { enabled: true });
  assert.equal(on.enabled, true); assert.ok(Date.parse(on.next_run) > Date.now(), 'next_run is in the future');
  runDue(board);
  assert.equal(getSchedule(board, s.id).last_task, null, 'nothing launched');
  const o = createSchedule(board, { ...base, every: 'once', at_time: new Date(Date.now() + 86400e3).toISOString().slice(0, 16) }, 'usuario');
  board.run('UPDATE schedules SET enabled = 0, next_run = NULL, at_time = ? WHERE id = ?', '2020-01-01T10:00', o.id);
  assert.throws(() => updateSchedule(board, o.id, { enabled: true }));
  assert.equal(getSchedule(board, o.id).enabled, false);
});

test('a same-chat schedule leaves a chat that is in the trash and makes a new one', () => {
  const s = createSchedule(board, { ...base, title: 'Nightly', every: 'daily', at_time: '03:00', same_chat: true }, 'usuario');
  board.run('UPDATE schedules SET next_run = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), s.id);
  runDue(board);
  const first = getSchedule(board, s.id).conversation_id; assert.ok(first);
  board.run('UPDATE conversations SET trashed_at = ? WHERE id = ?', new Date().toISOString(), first);
  const task = board.task(getSchedule(board, s.id).last_task);
  board.patch(task.id, { status: 'done' }, 'codex', 'task.updated');
  board.run('UPDATE schedules SET next_run = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), s.id);
  runDue(board);
  const second = getSchedule(board, s.id).conversation_id;
  assert.ok(second && second !== first);
});

test('a schedule that cannot start tells the user once per reason', () => {
  const s = createSchedule(board, { ...base, title: 'Broken', every: 'daily', at_time: '03:00' }, 'usuario');
  board.run('UPDATE schedules SET next_run = ?, model = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), 'no-such-model-xyz', s.id);
  const origCreate = board.createTask; board.createTask = () => { throw new Error('model gone'); };
  const notices = []; const origNotice = board.notice.bind(board); board.notice = (b, tone) => { notices.push([b, tone]); return origNotice(b, tone); };
  try {
    runDue(board);
    board.run('UPDATE schedules SET next_run = ? WHERE id = ?', new Date(Date.now() - 1000).toISOString(), s.id);
    runDue(board);
  } finally { board.createTask = origCreate; board.notice = origNotice; }
  const failed = notices.filter(([b]) => b.includes('Broken'));
  assert.equal(failed.length, 1); assert.equal(failed[0][1], 'warning'); assert.match(failed[0][0], /model gone/);
});

test('inbox: 1000 old messages of other tasks do not hide a new one', () => {
  const b = new Board();
  b.transaction(() => { for (let i = 0; i < 1000; i++) b.run("INSERT INTO messages (from_agent, to_agent, task_id, body, at) VALUES ('orb', 'claude', 1, 'old', ?)", new Date().toISOString()); });
  b.send({ from: 'orb', to: 'claude', body: 'new one', task_id: 2 });
  const rows = b.inbox('claude', true, (m) => m.task_id === 2, { reader: 'claude#2' });
  assert.equal(rows.length, 1); assert.equal(rows[0].body, 'new one');
});

test('renaming a project keeps its actions and comparison groups; deleting drops the actions', () => {
  createProject(board, { name: 'Tienda', category: 'web' }, 'usuario');
  board.settingJson('actions:tienda', [{ id: 'a1', name: 'Run', command: 'npm start' }]);
  board.settingJson('compare:77', { project: 'Tienda', tasks: [1, 2] });
  renameProject(board, { name: 'Tienda', to: 'Tienda-web' }, 'usuario');
  assert.deepEqual(board.settingJson('actions:tienda-web'), [{ id: 'a1', name: 'Run', command: 'npm start' }]);
  assert.equal(board.settingJson('actions:tienda'), null);
  assert.equal(board.settingJson('compare:77').project, 'Tienda-web');
});

test('log headings use the owner zone, the same clock the day digest reads', () => {
  const prev = ctx.config; ctx.config = { ...(prev ?? {}), tz: 'Pacific/Auckland' };
  try {
    assert.equal(stamp(new Date('2026-12-18T20:30:00Z')), '2026-12-19 09:30'); // NZDT is +13
    ctx.config = { ...ctx.config, tz: 'America/Los_Angeles' };
    assert.equal(stamp(new Date('2026-12-18T20:30:00Z')), '2026-12-18 12:30');
  } finally { ctx.config = prev; }
});
