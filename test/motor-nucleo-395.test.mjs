// 3.9.5 engine core: follow-ups are not overwritten, long chat lines stay valid JSON, a folder rule needs a boundary,
// non-ASCII branch names are read, a failed clone leaves nothing behind.
import './helpers.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Scheduler, keepPendingFollowup } from '../src/engine/scheduler/index.mjs';
import { storedBody } from '../src/engine/sessions.mjs';
import { liveBranch } from '../src/engine/host/pr-cache.mjs';

test('followup: a second message is appended to the one still waiting', () => {
  const store = new Map();
  const fakeThis = {
    board: {
      task: () => ({ id: 7, status: 'running' }),
      settingJson: (k, v) => (v === undefined ? store.get(k) ?? null : store.set(k, v)),
      event() {}, requeue() {},
    },
  };
  Scheduler.prototype.followup.call(fakeThis, 7, 'cambia el título', ['a.png']);
  Scheduler.prototype.followup.call(fakeThis, 7, 'no toques el CSS', ['b.png']);
  const kept = store.get('followup:7');
  assert.match(kept.text, /cambia el título[\s\S]*no toques el CSS/);
  assert.deepEqual(kept.images, ['a.png', 'b.png']);
});

test('keepPendingFollowup: the resume line goes first and the user message survives', () => {
  const r = keepPendingFollowup({ text: 'hazlo así', images: ['x.png'] }, 'Orb se cerró');
  assert.equal(r.resume, true);
  assert.match(r.text, /^Orb se cerró[\s\S]*hazlo así$/);
  assert.deepEqual(r.images, ['x.png']);
  assert.deepEqual(keepPendingFollowup(null, 'solo'), { text: 'solo', images: [], resume: true });
  assert.equal(keepPendingFollowup({ text: 'old line', resume: true }, 'new').text, 'new');
});

test('storedBody: long text is clipped before serialising so the JSON stays valid', () => {
  const withPic = JSON.parse(storedBody({ text: 'x'.repeat(30000), images: ['p.png'] }, 'text'));
  assert.equal(withPic.text.length, 30000);
  const huge = JSON.parse(storedBody({ text: 'x'.repeat(250000), images: ['p.png'] }, 'text'));
  assert.deepEqual(huge.images, ['p.png']);
  assert.match(huge.text, /cortado/);
  assert.ok(storedBody('y'.repeat(30000), 'status').length < 20100);
  assert.ok(!storedBody('z'.repeat(250000), 'text').endsWith('z'.repeat(10)) || /cortado/.test(storedBody('z'.repeat(250000), 'text')));
});

test('liveBranch reads a branch name with non-ASCII letters, never one starting with a dash', () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-branch-'));
  try {
    fs.mkdirSync(path.join(repo, '.git'));
    fs.writeFileSync(path.join(repo, '.git', 'HEAD'), 'ref: refs/heads/feature/ñandú\n');
    assert.equal(liveBranch(repo), 'feature/ñandú');
  } finally { fs.rmSync(repo, { recursive: true, force: true }); }
  const dash = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-branch-'));
  try {
    fs.mkdirSync(path.join(dash, '.git'));
    fs.writeFileSync(path.join(dash, '.git', 'HEAD'), 'ref: refs/heads/-oops\n');
    assert.equal(liveBranch(dash), null);
  } finally { fs.rmSync(dash, { recursive: true, force: true }); }
});
