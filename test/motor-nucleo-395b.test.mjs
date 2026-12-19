// 3.9.5: branch names can never read as a force refspec, a failing secret check fails closed, and a phone does not
// see the pending approvals of a full-access chat.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP, principalOf } from '../src/domain/security/permissions.mjs';
import { branchName, unpushedSecrets } from '../src/engine/host/github.mjs';
import { git } from '../src/platform/git.mjs';

let t; let board; let api; let sessions;
before(() => {
  t = tempHome(); board = new Board();
  const emit = () => {};
  sessions = new Sessions(board, { emit });
  const orchestrator = new Orchestrator(board, { emit });
  const scheduler = new Scheduler(board, sessions, { orchestrator, emit });
  api = buildApi({ board, sessions, orchestrator, scheduler, emit, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
});
after(() => { try { sessions.stopAll(); board.db.close(); } catch { /* closed */ } t.cleanup(); });

test('branchName refuses a plus (force refspec) and a leading dash, accepts ordinary and non-ASCII names', () => {
  for (const bad of ['+main', 'a+b', '-x', '--delete', 'a..b', 'a b', 'x.lock', 'a:b']) assert.throws(() => branchName(bad), undefined, bad);
  for (const ok of ['main', 'feature/ñandú', 'orb/12-fix']) assert.equal(branchName(ok), ok);
});

test('unpushedSecrets fails closed when git cannot read the range', async () => {
  const repo = path.join(t.home, 'web', 'sec'); fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x\n');
  git(repo, 'add', '-A'); git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'one');
  await assert.rejects(unpushedSecrets(repo, 'no-such-branch'));
  assert.deepEqual(await unpushedSecrets(repo, 'HEAD'), []);
});

test('approvals.list hides the pending approvals of a full-access chat from a phone', async () => {
  const mk = (permission) => sessions.create({ kind: 'chat', agent: 'claude', permission, cwd: t.home, title: permission });
  const total = mk('total'); const normal = mk('preguntar');
  for (const s of [total, normal]) {
    const item = sessions.addItem(s.id, 'system', 'approval', { status: 'pending', tool: 'Bash', title: 'rm -rf x' });
    sessions.approvals.set(`${s.id}:r1`, item.id);
  }
  const phone = principalOf({ device: { kind: 'phone', id: 'p1' } });
  const forPhone = await api.call('approvals.list', {}, phone);
  assert.deepEqual(forPhone.map((a) => a.session_id), [normal.id]);
  const forPc = await api.call('approvals.list', {}, DESKTOP);
  assert.equal(forPc.length, 2);
});
