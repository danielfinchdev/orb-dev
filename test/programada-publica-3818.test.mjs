// An approved schedule marked to publish passes «publish» to each run as the owner's request; without the mark (or while it
// is not approved, or when it comes from a phone or an agent) a push stays behind the card.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { Board } from '../src/domain/tasks/board.mjs';
import { createProject } from '../src/domain/projects/projects.mjs';
import { createSchedule, updateSchedule, runSchedule, getSchedule, scheduleHash } from '../src/domain/schedules/schedules.mjs';

let t; let board;
const base = { project: 'web', title: 'Release', description: 'Build the site and ship the new version', agent: 'any', every: 'daily', at_time: '09:00' };
before(() => { t = tempHome(); board = new Board(); createProject(board, { name: 'web', category: 'web' }, 'usuario'); });
after(() => { try { board.db.close(); } catch { /* closed */ } t.cleanup(); });

test('a schedule marked to publish runs with the owner\'s request to publish; one without the mark asks', () => {
  const marked = createSchedule(board, { ...base, publish: true }, 'usuario', { desktop: true });
  assert.equal(marked.publish, true);
  const run = runSchedule(board, marked);
  assert.deepEqual(board.task(run.id).user_asked, ['publish']);
  assert.equal(board.task(run.id).status, 'queued', 'no card for the push it was approved to do');
  const plain = createSchedule(board, base, 'usuario', { desktop: true });
  assert.deepEqual(board.task(runSchedule(board, plain).id).user_asked, []);
});

test('only this PC marks it; a phone cannot, an unapproved one passes nothing (the mark is the permission, whatever the text says)', () => {
  assert.equal(createSchedule(board, { ...base, publish: true }, 'usuario', { desktop: false }).publish, false, 'not from a phone');
  const agentMade = createSchedule(board, { ...base, publish: true }, 'orb');
  assert.equal(agentMade.publish, false);
  const s = createSchedule(board, base, 'usuario', { desktop: true });
  assert.equal(updateSchedule(board, s.id, { publish: true }, { desktop: false }).publish, false);
  assert.equal(updateSchedule(board, s.id, { publish: true }, { desktop: true }).publish, true);
  assert.equal(updateSchedule(board, s.id, { publish: false }, { desktop: false }).publish, false, 'any channel may switch it off');
  board.run('UPDATE schedules SET publish = 1, approved = 0 WHERE id = ?', agentMade.id);
  assert.deepEqual(board.task(runSchedule(board, getSchedule(board, agentMade.id), 'orb').id).user_asked, [], 'not approved: nothing passes');
  const vetoed = createSchedule(board, { ...base, description: 'Build the site. No push, no commits.', publish: true }, 'usuario', { desktop: true });
  assert.deepEqual(board.task(runSchedule(board, vetoed).id).user_asked, ['publish']);
  assert.notEqual(scheduleHash(getSchedule(board, s.id)), scheduleHash({ ...getSchedule(board, s.id), publish: true }), 'the approval covers the mark');
});
