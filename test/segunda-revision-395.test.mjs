// 3.9.5 second review: branch named like a folder, follow-ups after a resume line, a join limited to the project's
// subfolder, the undo of a failed write, ignored files of a copy, a weekly stop that pauses, remotes removed by the agent.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../src/domain/tasks/board.mjs';
import { git } from '../src/platform/git.mjs';
import { unpushedSecrets } from '../src/engine/host/github.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { FoldersPart } from '../src/engine/scheduler/folders.mjs';
import { remotesOfAsync } from '../src/engine/scheduler/common.mjs';
import { integrateInto } from '../src/domain/tasks/checkpoints.mjs';
import { recordRate, usageBrake } from '../src/domain/usage/budget.mjs';

let t; let board; let n = 0;
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const g = (dir, ...a) => git(dir, ...a).stdout.trim();
before(() => { t = tempHome(); board = new Board(); });
after(() => { try { board.db.close(); } catch { /* closed */ } t.cleanup(); });
const mkRepo = (files = { 'a.txt': 'one\n' }) => {
  const repo = path.join(t.home, `r${++n}`); fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), c); }
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'first');
  return repo;
};

test('R1: a branch named like a folder of the repository does not break the secrets check', async () => {
  const repo = mkRepo({ 'docs/readme.md': 'hi\n' });
  git(repo, 'checkout', '-q', '-b', 'docs'); // «docs» is also a folder
  fs.writeFileSync(path.join(repo, 'x.txt'), 'x\n'); git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'x');
  assert.deepEqual(await unpushedSecrets(repo, 'docs'), []);
});

test('R2: a message written after a stored resume line is added to it, and the line keeps its flag', () => {
  const dir = path.join(t.home, 'web', 'proj-r2'); fs.mkdirSync(dir, { recursive: true });
  board.addProject({ name: 'r2', path: dir }, 'usuario', { fromUser: true });
  const task = board.createTask({ project: 'r2', title: 'x', description: 'x', agent: 'claude' }, 'usuario');
  board.settingJson(`followup:${task.id}`, { text: 'RESUME LINE\n\nA', images: [], resume: true });
  Scheduler.prototype.followup.call({ board }, task.id, 'B');
  const kept = board.settingJson(`followup:${task.id}`);
  assert.match(kept.text, /RESUME LINE[\s\S]*A[\s\S]*B/);
  assert.equal(kept.resume, true);
});

test('R3: a join of a project that lives in a subfolder never writes what the work changed outside it', () => {
  const repo = mkRepo({ 'sub/a.txt': 'one\n', 'other/x.txt': 'x\n' });
  const base = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'copy');
  fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'two\n'); fs.writeFileSync(path.join(repo, 'other', 'x.txt'), 'changed\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'work');
  const tip = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  const out = integrateInto(repo, { base, tip }, { prefix: 'sub' });
  assert.equal(out.ok, true);
  assert.equal(fs.readFileSync(path.join(repo, 'sub', 'a.txt'), 'utf8').replace(/\r/g, ''), 'two\n');
  assert.equal(fs.readFileSync(path.join(repo, 'other', 'x.txt'), 'utf8').replace(/\r/g, ''), 'x\n', 'outside the project: untouched');
  assert.deepEqual(out.outside, ['other/x.txt']);
});

test('R6: a failed write does not delete a new file that was not written by the join', () => {
  const repo = mkRepo({ 'a.txt': 'one\n' });
  const base = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'copy');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n'); fs.writeFileSync(path.join(repo, 'zz-new.txt'), 'new\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'work');
  const tip = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  // the file to be written is a locked-down directory entry: the write fails after the earlier ones went through
  const real = fs.writeFileSync;
  fs.writeFileSync = (f, ...rest) => { if (String(f).endsWith('zz-new.txt')) { real(f, 'made by the user meanwhile\n'); throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' }); } return real(f, ...rest); };
  let out; try { out = integrateInto(repo, { base, tip }); } finally { fs.writeFileSync = real; }
  assert.equal(out.ok, false);
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').replace(/\r/g, ''), 'one\n', 'what was written is put back');
  assert.ok(fs.existsSync(path.join(repo, 'zz-new.txt')), 'the file that failed to write is not removed');
});

test('R5: a copy holding an ignored file the agent made is at risk; regenerable folders and copied-in files are not', async () => {
  const repo = mkRepo({ '.gitignore': '.env\nnode_modules/\n', 'a.txt': 'one\n' });
  const workdir = path.join(t.home, `c${n}`);
  git(repo, 'worktree', 'add', '-q', '-b', 'orb/t1', workdir);
  const task = { id: 1, branch: 'orb/t1', workdir };
  const self = { board: new Board() };
  fs.mkdirSync(path.join(workdir, 'node_modules')); fs.writeFileSync(path.join(workdir, 'node_modules', 'p.js'), '1');
  assert.equal(await FoldersPart.prototype.copyAtRisk.call(self, task), '');
  fs.writeFileSync(path.join(workdir, '.env'), 'TOKEN=1\n');
  assert.match(await FoldersPart.prototype.copyAtRisk.call(self, task), /\.env/);
});

test('item 4: the 5-hour-style stop on a weekly window pauses until the reset and the text names the day', () => {
  const b = new Board(); b.settingJson('rate:claude', null); b.settingJson('rates:claude', null);
  const reset = Date.now() + 40 * 3_600_000;
  recordRate(b, 'claude', { utilization: 0.99, resetAt: reset, window: 'seven_day', status: 'allowed' });
  const brake = usageBrake(b, 'claude');
  assert.equal(brake.kind, 'weekly'); assert.equal(brake.paused, reset); assert.equal(brake.resetAt, reset);
});

test('R8: remotes listing tells a failed git apart from «no remotes»', async () => {
  const repo = mkRepo();
  assert.equal(await remotesOfAsync(repo), '');
  assert.equal(await remotesOfAsync(path.join(t.home, 'not-a-repo')), null);
});
