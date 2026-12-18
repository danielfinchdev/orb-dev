// 3.9.5: an isolated copy with work that could not be committed is never removed; a join that cannot write puts the folder
// back; the leftover cleanup tells web-12 from web-123; «@bitacora:» names with spaces.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../src/domain/tasks/board.mjs';
import { git } from '../src/platform/git.mjs';
import { FinishPart } from '../src/engine/scheduler/finish.mjs';
import { FoldersPart } from '../src/engine/scheduler/folders.mjs';
import { integrateInto } from '../src/domain/tasks/checkpoints.mjs';
import { namesFolder, taskProcesses } from '../src/platform/proc-list.mjs';
import { expandMentions } from '../src/engine/mentions.mjs';

let t; let board; let n = 0;
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const g = (dir, ...a) => git(dir, ...a).stdout.trim();
before(() => { t = tempHome(); board = new Board(); });
after(() => { try { board.db.close(); } catch { /* closed */ } t.cleanup(); });

// A repository and a worktree of it on branch `orb/t1`, as an isolated task has.
function mkCopy() {
  const repo = path.join(t.home, `r${++n}`); fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'first');
  const workdir = path.join(t.home, `c${n}`);
  git(repo, 'worktree', 'add', '-q', '-b', 'orb/t1', workdir);
  return { repo, workdir, task: { id: 1, title: 'x', branch: 'orb/t1', workdir } };
}
const finish = { board: { event() {} } };

test('commitIsolated: a failed git add is reported, not taken as «nothing to commit»', async () => {
  const c = mkCopy();
  fs.writeFileSync(path.join(c.workdir, 'a.txt'), 'two\n');
  fs.mkdirSync(path.join(c.workdir, 'sub')); git(path.join(c.workdir, 'sub'), 'init', '-q'); // a repository with no commit: add fails as a whole
  fs.writeFileSync(path.join(c.workdir, 'sub', 'f.txt'), 'x\n');
  const why = await FinishPart.prototype.commitIsolated.call(finish, c.task);
  assert.notEqual(why, '', 'the task is held');
  assert.match(g(c.workdir, 'status', '--porcelain'), /a\.txt/, 'the work is still there');
});

test('commitIsolated: work on another branch is not taken for the copy’s branch', async () => {
  const c = mkCopy();
  git(c.workdir, 'checkout', '-q', '-b', 'feature/x'); fs.writeFileSync(path.join(c.workdir, 'a.txt'), 'two\n');
  assert.notEqual(await FinishPart.prototype.commitIsolated.call(finish, c.task), '');
});

test('commitIsolated: a clean copy on its branch commits normally', async () => {
  const c = mkCopy(); fs.writeFileSync(path.join(c.workdir, 'a.txt'), 'two\n');
  assert.equal(await FinishPart.prototype.commitIsolated.call(finish, c.task), '');
  assert.equal(g(c.workdir, 'status', '--porcelain'), '');
});

test('copyAtRisk: a copy with uncommitted or off-branch work must be kept', async () => {
  const c = mkCopy();
  assert.equal(await FoldersPart.prototype.copyAtRisk.call({}, c.task), '');
  fs.writeFileSync(path.join(c.workdir, 'new.txt'), 'x\n');
  assert.match(await FoldersPart.prototype.copyAtRisk.call({}, c.task), /new\.txt/);
  fs.rmSync(path.join(c.workdir, 'new.txt'));
  git(c.workdir, 'checkout', '-q', '--detach');
  assert.notEqual(await FoldersPart.prototype.copyAtRisk.call({}, c.task), '');
});

test('integrateInto: a folder where a new file goes is a conflict, and a write that fails puts back what was written', () => {
  const repo = path.join(t.home, `r${++n}`); fs.mkdirSync(path.join(repo, 'conf'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'conf', 'x.txt'), 'x\n'); fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n'); fs.writeFileSync(path.join(repo, 'b.txt'), 'b\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'first');
  const base = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'tip');
  fs.rmSync(path.join(repo, 'conf'), { recursive: true }); fs.writeFileSync(path.join(repo, 'conf'), 'now a file\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'dir to file');
  const tip1 = g(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  const out = integrateInto(repo, { base, tip: tip1 });
  assert.equal(out.ok, false); assert.deepEqual(out.conflicts, ['conf']);
  // a read-only target: nothing stays half joined
  if (process.getuid?.() === 0) return;
  git(repo, 'checkout', '-q', '-b', 'tip2', base);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'A2\n'); fs.writeFileSync(path.join(repo, 'b.txt'), 'B2\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'edit');
  const tip2 = g(repo, 'rev-parse', 'HEAD'); git(repo, 'checkout', '-q', 'main');
  fs.chmodSync(path.join(repo, 'b.txt'), 0o444);
  try {
    const res = integrateInto(repo, { base, tip: tip2 });
    assert.equal(res.ok, false);
    assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8').replace(/\r/g, ''), 'a\n', 'a.txt, written before the failure, is back');
  } finally { fs.chmodSync(path.join(repo, 'b.txt'), 0o644); }
});

test('namesFolder: web-12 is not web-123', () => {
  assert.equal(namesFolder('node C:\\x\\web-123\\node_modules\\vite\\bin\\vite.js', 'c:/x/web-12'), false);
  assert.equal(namesFolder('node C:\\x\\web-12\\node_modules\\vite\\bin\\vite.js', 'c:/x/web-12'), true);
  assert.equal(namesFolder('node index.js --workspace "C:\\x\\web-12"', 'c:/x/web-12'), true);
  assert.equal(namesFolder('node a C:\\x\\web-123\\a C:\\x\\web-12', 'c:/x/web-12'), true);
});

test('taskProcesses: the folder rule leaves the programs of a sibling folder alone', () => {
  const since = 1_000_000; const dir = process.platform === 'win32' ? 'D:\\p\\web-12' : '/p/web-12'; const sib = dir.replace('web-12', 'web-123');
  const list = [{ id: 1, ppid: 0, at: 0, name: null, cmd: null }, { id: 500, ppid: 7, at: since + 10, name: 'node.exe', cmd: `node ${sib}${path.sep}vite.js` }, { id: 501, ppid: 7, at: since + 10, name: 'node.exe', cmd: `node ${dir}${path.sep}vite.js` }];
  assert.deepEqual(taskProcesses(list, { since, dir, engine: 1 }).map((p) => p.id), [501]);
});

test('@bitacora: a project name with spaces and accents is found whole', () => {
  fs.mkdirSync(path.join(t.home, 'web', 'dw'), { recursive: true });
  board.addProject({ name: 'Diseño web', path: path.join(t.home, 'web', 'dw') }, 'usuario', { fromUser: true });
  const out = expandMentions(board, null, 'mira @bitacora:Diseño web y dime');
  assert.match(out, /Bitácora Diseño web/);
});
