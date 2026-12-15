// A task that ended its turn without closing and «changed no files» is held only when that is really known: not when the
// folder holds a repository of its own inside, and not when the run used an edit tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { FinishPart, hasNestedRepo } from '../src/engine/scheduler/finish.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-nested-')));
fs.mkdirSync(path.join(dir, 'libs', 'inner', '.git'), { recursive: true });
fs.mkdirSync(path.join(dir, 'plain', 'deep'), { recursive: true });
fs.mkdirSync(path.join(dir, 'node_modules', 'x', '.git'), { recursive: true });
const vendored = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-vendored-')));
fs.mkdirSync(path.join(vendored, 'node_modules', 'x', '.git'), { recursive: true });

const fakeBoard = ({ edited = false, rows = null, failed = false } = {}) => ({
  project: () => ({ path: dir }),
  all: () => rows ?? (edited ? [{ kind: 'file', body: JSON.stringify({ path: 'a.txt' }) }] : []),
  one: (sql) => (sql.includes('MAX(id)') ? { id: 1 } : sql.includes('SELECT at') ? { at: '' } : sql.includes("kind = 'tool_result'") ? (failed ? { x: 1 } : null) : sql.includes("kind = 'files.changed'") ? { detail: 'ningún archivo' } : null)
});
const task = { id: 1, project: 'p', mode: 'carpeta', workdir: dir, session_id: 's1' };

test('3.8.17 nested repos: found two levels down, vendored folders ignored', () => {
  assert.equal(hasNestedRepo(dir), true);
  assert.equal(hasNestedRepo(path.join(dir, 'plain')), false);
  assert.equal(hasNestedRepo(vendored), false, 'a vendored folder does not count');
  assert.equal(hasNestedRepo(path.join(dir, 'plain', 'deep')), false);
});
test('3.8.17 changedNoFiles: unknown with a nested repository, false after an edit tool', async () => {
  assert.equal(await FinishPart.prototype.changedNoFiles.call({ board: fakeBoard() }, task), null);
  const clean = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-clean-')));
  const b = fakeBoard(); b.project = () => ({ path: clean });
  assert.equal(await FinishPart.prototype.changedNoFiles.call({ board: b }, { ...task, workdir: clean }), true, 'nothing in the way: still held');
  const e = fakeBoard({ edited: true }); e.project = () => ({ path: clean });
  assert.equal(await FinishPart.prototype.changedNoFiles.call({ board: e }, { ...task, workdir: clean }), false, 'an edit tool was used');
});

const cleanDir = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-clean-')));
const run = (board, t) => FinishPart.prototype.changedNoFiles.call({ board }, t);
test('3.8.17 changedNoFiles: a failed edit or an edit outside the project does not count as writing', async () => {
  const clean = cleanDir();
  const tool = (input) => ({ kind: 'tool', body: JSON.stringify({ id: 't1', name: 'Edit', input }) });
  const mk = (opts) => { const b = fakeBoard(opts); b.project = () => ({ path: clean }); return b; };
  const t = { ...task, workdir: clean };
  assert.equal(await run(mk({ rows: [tool(path.join(clean, 'a.txt'))] }), t), false, 'an edit inside the project');
  assert.equal(await run(mk({ rows: [tool(path.join(clean, 'a.txt'))], failed: true }), t), true, 'the edit failed');
  assert.equal(await run(mk({ rows: [tool(path.join(os.tmpdir(), 'elsewhere', 'a.txt'))] }), t), true, 'it wrote outside the project');
  assert.equal(await run(mk({ rows: [{ kind: 'file', body: JSON.stringify({ path: path.join(os.tmpdir(), 'elsewhere', 'b.txt') }) }] }), t), true, 'a file change outside');
  assert.equal(await run(mk({ rows: [tool(`..${path.sep}x.txt`)] }), t), true, 'a path that climbs out');
});
test('3.8.17 changedNoFiles: a nested repository with no changes since the launch does not hide the answer', async () => {
  const clean = cleanDir();
  const inner = path.join(clean, 'libs', 'inner'); fs.mkdirSync(inner, { recursive: true });
  const g = (...a) => spawnSync('git', ['-C', inner, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  g('init'); fs.writeFileSync(path.join(inner, 'f.txt'), '1'); g('add', '.'); g('commit', '-m', 'x');
  const b = fakeBoard(); b.project = () => ({ path: clean });
  const t = { ...task, workdir: clean };
  assert.equal(await run(b, t), true, 'quiet nested repository: the outer answer stands');
  fs.writeFileSync(path.join(inner, 'f.txt'), '2');
  assert.equal(await run(b, t), null, 'a change inside it is not seen by the outer git');
});

test('3.8.17 changedNoFiles: not held for a followup, a resume or a task whose earlier run changed files', async () => {
  const clean = cleanDir();
  const board = (events) => ({
    project: () => ({ path: clean }), all: () => [],
    one: (sql, ...a) => {
      if (sql.includes('MAX(id)') && sql.includes('id < ?')) return { id: 1 };
      if (sql.includes('MAX(id)')) return { id: 10 };
      if (sql.includes("'task.followup'")) return events.followup ? { id: 5 } : null;
      if (sql.includes("'git.commit'")) return events.changed ? { id: 3 } : null;
      if (sql.includes('SELECT at')) return { at: '' };
      if (sql.includes("kind = 'files.changed'")) return { detail: 'ningún archivo' };
      return null;
    }
  });
  const t = { ...task, workdir: clean };
  assert.equal(await run(board({}), t), true, 'a first run keeps the hold');
  assert.equal(await run(board({ followup: true }), t), null, 'a followup or a resume');
  assert.equal(await run(board({ changed: true }), t), null, 'an earlier run changed files');
});
