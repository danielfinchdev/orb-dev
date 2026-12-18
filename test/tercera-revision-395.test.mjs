// 3.9.5 third review: files joined outside the project stay visible and kept, a copy left on another branch or in the
// middle of an operation is never switched, ignored litter does not keep a copy, and a join's partial files are undone.
import { tempHome, until } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP } from '../src/domain/security/permissions.mjs';
import { git } from '../src/platform/git.mjs';
import { ChatWorktrees, regenerable } from '../src/engine/chat-worktrees.mjs';
import { ChatCopy } from '../src/engine/chat-copy.mjs';
import { prepareWorkdir, integrateInto } from '../src/domain/tasks/checkpoints.mjs';

let t; let board; let api; let sessions; let scheduler; let chatTrees; let copy; let sent; let counter = 0;
const call = (method, params = {}) => api.call(method, params, DESKTOP);
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const g = (dir, ...a) => git(dir, ...a).stdout.trim();
const commitAll = (dir, msg = 'x') => { git(dir, 'add', '-A'); git(dir, ...ident, 'commit', '-q', '-m', msg); };

before(() => {
  t = tempHome(); board = new Board();
  const emit = () => {};
  const orchestrator = new Orchestrator(board, { emit });
  sessions = new Sessions(board, { emit });
  scheduler = new Scheduler(board, sessions, { orchestrator, emit });
  api = buildApi({ board, sessions, orchestrator, scheduler, emit, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
  chatTrees = new ChatWorktrees({ board, sessions });
  copy = new ChatCopy({ board, sessions, chatTrees, hold: (n) => scheduler.hold(n), held: (n) => scheduler.held(n), claudeDir: () => path.join(t.base, 'claude-config') });
  sent = [];
  sessions.getLive = (s) => ({ lastUsed: Date.now(), logFile: null, live: { caps: {}, close() {}, isClosed: () => false, async send({ text }) {
    sent.push({ id: s.id, text, cwd: s.cwd });
    for (const w of text.matchAll(/write (\S+)=(\S+)/g)) { fs.mkdirSync(path.dirname(path.join(s.cwd, w[1])), { recursive: true }); fs.writeFileSync(path.join(s.cwd, w[1]), `${w[2]}\n`); }
    return { final: 'ok', text: 'ok', isError: false, usage: {} };
  } } });
});
after(() => { try { sessions.stopAll(); board.db.close(); } catch { /* closed */ } t.cleanup(); });

const mkRepo = (files = { 'a.txt': 'one\n' }) => {
  const repo = path.join(t.home, `r${++counter}`); fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), c); }
  commitAll(repo, 'first');
  return repo;
};

test('T1: a join that left files outside the project keeps the copy and its branch, and says so in the chat', async () => {
  const name = `sub${++counter}`; const repo = path.join(t.home, 'web', `repo${counter}`); const dir = path.join(repo, 'sub');
  fs.mkdirSync(dir, { recursive: true }); git(repo, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(repo, 'shared')); fs.writeFileSync(path.join(repo, 'sub', 'a.txt'), 'one\n'); fs.writeFileSync(path.join(repo, 'shared', 'k.txt'), 'k\n');
  commitAll(repo, 'first');
  board.addProject({ name, path: dir }, 'usuario', { fromUser: true });
  const s = await call('sessions.create', { agent: 'claude', project: name, permission: 'editar', title: 'x' });
  const p = await copy.preview(s.id);
  await copy.toCopy(s.id, { fingerprint: p.fingerprint, ack: true });
  const info = chatTrees.info(s.id);
  fs.writeFileSync(path.join(info.path, 'sub', 'a.txt'), 'two\n');
  fs.writeFileSync(path.join(info.path, 'shared', 'x.js'), 'outside\n');
  commitAll(info.path, 'agent');
  const out = await copy.merge(s.id);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(out.outside, ['shared/x.js']);
  assert.ok(fs.existsSync(info.path), 'the copy stays: it holds the only copy of the file');
  assert.ok(!fs.existsSync(path.join(repo, 'shared', 'x.js')), 'never written outside the project');
  assert.equal(chatTrees.info(s.id).detached, true);
  const items = JSON.stringify(sessions.get(s.id).items ?? sessions.items?.(s.id) ?? []);
  assert.match(items, /shared\/x\.js/);
  // the expiry of the undo point must not delete the branch
  const cp = copy.point(s.id);
  assert.deepEqual(cp.outside, ['shared/x.js']);
  await copy.dropPoint({ ...cp, branch: info.branch });
  assert.equal(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${info.branch}`).status, 0, 'branch kept');
});

test('T2: a copy left on another named branch with commits the task branch lacks is not switched back', () => {
  const repo = mkRepo(); const worktrees = path.join(t.home, 'wt'); const project = { name: 'p', path: repo };
  const task = { id: 7, title: 'job' };
  const first = prepareWorkdir(task, project, worktrees);
  const own = { ...task, branch: first.branch, workdir: first.workdir };
  git(first.workdir, 'checkout', '-q', '-b', 'side');
  fs.writeFileSync(path.join(first.workdir, 'side.txt'), 's\n'); commitAll(first.workdir, 'side work');
  assert.throws(() => prepareWorkdir(own, project, worktrees), /side|branch|rama/i);
  assert.equal(g(first.workdir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'side');
  // a branch with nothing the task branch lacks does go back, and the run records it
  git(first.workdir, 'checkout', '-q', first.branch); git(first.workdir, 'branch', '-D', 'side');
  git(first.workdir, 'checkout', '-q', '-b', 'same');
  const again = prepareWorkdir(own, project, worktrees);
  assert.equal(g(first.workdir, 'rev-parse', '--abbrev-ref', 'HEAD'), first.branch);
  assert.ok(again.notes.some((n) => /same/.test(n)), 'noted');
});

test('T3: no switch in the middle of a merge, and another task branch does not make a detached HEAD safe', () => {
  const repo = mkRepo(); const worktrees = path.join(t.home, 'wt3'); const project = { name: 'p', path: repo };
  const task = { id: 8, title: 'job' };
  const first = prepareWorkdir(task, project, worktrees);
  const own = { ...task, branch: first.branch, workdir: first.workdir };
  const w = first.workdir;
  // an operation in progress: a fake MERGE_HEAD in the worktree's own git dir
  git(w, 'checkout', '-q', '-b', 'same');
  const mh = path.resolve(w, g(w, 'rev-parse', '--git-path', 'MERGE_HEAD'));
  fs.writeFileSync(mh, `${g(w, 'rev-parse', 'HEAD')}\n`);
  assert.throws(() => prepareWorkdir(own, project, worktrees));
  assert.equal(g(w, 'rev-parse', '--abbrev-ref', 'HEAD'), 'same');
  fs.rmSync(mh);
  // detached HEAD whose only branch is another task's
  git(w, 'checkout', '-q', first.branch); git(w, 'branch', '-D', 'same');
  git(w, 'checkout', '-q', '-b', 'orb/99-other');
  fs.writeFileSync(path.join(w, 'o.txt'), 'o\n'); commitAll(w, 'other');
  git(w, 'checkout', '-q', '--detach');
  assert.throws(() => prepareWorkdir(own, project, worktrees));
  assert.equal(g(w, 'rev-parse', '--abbrev-ref', 'HEAD'), 'HEAD');
});

test('T4: ignored litter is not unsaved work, but .env, databases and keys still are', () => {
  for (const p of ['debug.log', 'a/.DS_Store', 'Thumbs.db', 'desktop.ini', 'x.swp', 'x.swo', 'note.txt~', 'tsconfig.tsbuildinfo', '.eslintcache', '.stylelintcache', 'pkg.egg-info/', '.idea/', '.vscode/', 'run.pid', 'a.tmp', '.cache/', 'coverage/', '.pytest_cache/', '__pycache__/', '.mypy_cache/', '.ruff_cache/', '.turbo/', '.parcel-cache/', 'node_modules/']) assert.equal(regenerable(p), true, p);
  for (const p of ['.env', '.env.local', 'data.db', 'app.sqlite', 'id_rsa', 'server.pem', 'notes.md', 'secrets/']) assert.equal(regenerable(p), false, p);
});

test('T5: a new file whose write fails half-way is removed by the rollback; a file that appeared meanwhile is never touched', () => {
  const repo = mkRepo({ 'a.txt': 'one\n' });
  const base = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'copy');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'new\n'); fs.writeFileSync(path.join(repo, 'a.txt'), 'two\n'); commitAll(repo, 'work');
  const tip = g(repo, 'rev-parse', 'HEAD'); git(repo, 'checkout', '-q', 'main');
  const real = fs.writeFileSync;
  // a disk that fills up: the file is created, only part of it is written, then the call fails
  fs.writeFileSync = (file, data, opts) => {
    if (String(file).endsWith('new.txt') && opts?.flag === 'wx') { real(file, 'par', opts); const e = new Error('no space'); e.code = 'ENOSPC'; throw e; }
    return real(file, data, opts);
  };
  let out;
  try { out = integrateInto(repo, { base, tip }); } finally { fs.writeFileSync = real; }
  assert.equal(out.ok, false);
  assert.ok(!fs.existsSync(path.join(repo, 'new.txt')), 'the partial file is gone');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').replace(/\r/g, ''), 'one\n');
});

test('T6: a prefix that differs only in case still counts as the project when git ignores case', () => {
  const repo = mkRepo({ 'Sub/a.txt': 'one\n' });
  git(repo, 'config', 'core.ignorecase', 'true');
  const base = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'copy');
  fs.writeFileSync(path.join(repo, 'Sub', 'a.txt'), 'two\n'); commitAll(repo, 'work');
  const tip = g(repo, 'rev-parse', 'HEAD'); git(repo, 'checkout', '-q', 'main');
  const out = integrateInto(repo, { base, tip }, { prefix: 'sub' });
  assert.equal(out.ok, true);
  assert.deepEqual(out.changed.map((c) => c.path), ['Sub/a.txt']);
  assert.deepEqual(out.outside, []);
});
