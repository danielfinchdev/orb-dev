// One decision asks the disk about each path once (real path, volume id); outside a decision nothing is kept, so a
// change of the disk between two decisions is always seen.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';
import { realOf, withFsCache } from '../src/domain/security/guard/roots.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cache-')));
const project = path.join(tmp, 'proj');
// outside the project and outside every temporary folder (those count as inside)
const away = fs.realpathSync(fs.mkdtempSync(path.join(os.homedir(), 'orb-cache-away-')));
after(() => fs.rmSync(away, { recursive: true, force: true }));
const internal = path.join(tmp, 'Orb', 'core');
for (const d of [project, internal]) fs.mkdirSync(d, { recursive: true });
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;

test('3.8.17 cache: the guard source has nothing asynchronous in a decision', () => {
  const dir = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/, '')), '..', 'src', 'domain', 'security');
  for (const f of [path.join(dir, 'guard.mjs'), ...fs.readdirSync(path.join(dir, 'guard')).map((n) => path.join(dir, 'guard', n))]) {
    assert.ok(!/\bawait\b|\basync\b|\.then\(/.test(fs.readFileSync(f, 'utf8')), f);
  }
});

test('3.8.17 cache: a path named many times is asked of the disk once per decision', () => {
  const real = fs.realpathSync.native;
  let calls = 0;
  fs.realpathSync.native = (...a) => { calls++; return real(...a); };
  try {
    const count = (cmd) => { calls = 0; run('auto', cmd); return calls; };
    const one = count('echo x > sub/a.txt');
    const many = count('echo x > sub/a.txt; '.repeat(40));
    assert.ok(one > 0);
    assert.equal(many, one);
    // and nothing is kept for the next decision
    assert.equal(count('echo x > sub/a.txt'), one);
  } finally { fs.realpathSync.native = real; }
});

test('3.8.17 cache: the disk changing between two decisions is seen', () => {
  const link = path.join(project, 'dest');
  fs.mkdirSync(link);
  assert.equal(run('auto', 'echo x > dest/f.txt'), 'allow');
  fs.rmSync(link, { recursive: true });
  fs.symlinkSync(away, link, 'junction');
  assert.equal(run('auto', 'echo x > dest/f.txt'), 'ask');
  fs.rmSync(link, { recursive: true, force: true });
  fs.mkdirSync(link);
  assert.equal(run('auto', 'echo x > dest/f.txt'), 'allow');
});

test('3.8.17 cache: outside a decision realOf asks the disk every time', () => {
  const link = path.join(tmp, 'moves');
  const a = path.join(tmp, 'a'); const b = path.join(tmp, 'b');
  fs.mkdirSync(a); fs.mkdirSync(b);
  fs.symlinkSync(a, link, 'junction');
  assert.equal(realOf(link), a);
  fs.rmSync(link, { recursive: true }); fs.symlinkSync(b, link, 'junction');
  assert.equal(realOf(link), b);
});

test('3.8.17 cache: inside withFsCache the answers are kept, nested calls share them, and an error clears them', () => {
  const link = path.join(tmp, 'kept');
  const a = path.join(tmp, 'a2'); const b = path.join(tmp, 'b2');
  fs.mkdirSync(a); fs.mkdirSync(b);
  fs.symlinkSync(a, link, 'junction');
  withFsCache(() => {
    assert.equal(realOf(link), a);
    fs.rmSync(link, { recursive: true }); fs.symlinkSync(b, link, 'junction');
    assert.equal(realOf(link), a);
    withFsCache(() => assert.equal(realOf(link), a));
    assert.equal(realOf(link), a);
  });
  assert.equal(realOf(link), b);
  assert.throws(() => withFsCache(() => { realOf(link); throw new Error('boom'); }), /boom/);
  fs.rmSync(link, { recursive: true }); fs.symlinkSync(a, link, 'junction');
  assert.equal(realOf(link), a);
});

test('3.8.17 cache: a decision inside a decision does not break the outer one', () => {
  const inner = () => run('auto', 'echo x > sub/a.txt');
  const out = withFsCache(() => [inner(), run('auto', 'echo x > /outside-orb-cache/f'), inner()]);
  assert.deepEqual(out, ['allow', 'ask', 'allow']);
});
