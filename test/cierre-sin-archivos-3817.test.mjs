// A task that ended its turn without closing and «changed no files» is held only when that is really known: not when the
// folder holds a repository of its own inside, and not when the run used an edit tool.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FinishPart, hasNestedRepo } from '../src/engine/scheduler/finish.mjs';

const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-nested-')));
fs.mkdirSync(path.join(dir, 'libs', 'inner', '.git'), { recursive: true });
fs.mkdirSync(path.join(dir, 'plain', 'deep'), { recursive: true });
fs.mkdirSync(path.join(dir, 'node_modules', 'x', '.git'), { recursive: true });
const vendored = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-vendored-')));
fs.mkdirSync(path.join(vendored, 'node_modules', 'x', '.git'), { recursive: true });

const fakeBoard = ({ edited = false } = {}) => ({
  project: () => ({ path: dir }),
  one: (sql) => (sql.includes('MAX(id)') ? { id: 1 } : sql.includes('SELECT at') ? { at: '' } : sql.includes('session_items') ? (edited ? { x: 1 } : null) : sql.includes("kind = 'files.changed'") ? { detail: 'ningún archivo' } : null)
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
