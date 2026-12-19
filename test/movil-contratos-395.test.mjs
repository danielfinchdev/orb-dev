import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { removeMethod } from '../src/ui/lib/chat-remove.js';
import { METHODS } from '../src/domain/security/permissions.mjs';
import { SECRET_METHODS } from '../src/domain/security/permissions.mjs';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('a linked phone deletes chats through the remote trash methods', () => {
  for (const kind of ['conversations', 'sessions']) {
    assert.equal(METHODS[removeMethod(kind, true)], 'remote');
    assert.equal(METHODS[removeMethod(kind, false)], 'pc');
  }
});

test('every chat delete in the UI picks its method by principal', () => {
  for (const f of ['src/ui/views/orb/inbox.jsx', 'src/ui/views/session.jsx']) {
    const src = read(f);
    assert.doesNotMatch(src, /call\('(conversations|sessions)\.remove'/, f);
    assert.match(src, /removeMethod\(/, f);
  }
});

test('pasted or dropped pictures are uploaded on a linked browser', () => {
  const src = read('src/ui/lib/web-bridge.js');
  assert.doesNotMatch(src, /pathForFile: \(\) => null/);
  assert.match(src, /pathForFile: \(file\) => .*uploadOne\(file\)/);
});

test('PC-only actions are hidden on a linked phone', () => {
  assert.match(read('src/ui/components/new-task.jsx'), /agents\.length >= 2 && fullPc\(\)/);
  assert.match(read('src/ui/components/chat-side.jsx'), /fullPc\(\) \? <div/);
  assert.match(read('src/ui/views/tasks.jsx'), /\{fullPc\(\) && t\.branch && t\.status === 'done'/);
});

test('the master-password dialog has a text for every literal unlock action', () => {
  for (const a of ['uninstall', 'previous']) {
    assert.ok(es[`master.ask.${a}`] && en[`master.ask.${a}`], a);
  }
  for (const f of ['src/ui/views/uninstall.jsx', 'src/ui/views/settings/general.jsx']) {
    for (const [, a] of read(f).matchAll(/unlockCore\('(\w+)'/g)) assert.ok(es[`master.ask.${a}`], `${f} ${a}`);
  }
});

test('the Android approval screen names every method a phone may approve', () => {
  const kt = read('android/app/src/main/java/dev/orb/app/approve/ApproveTexts.kt');
  for (const m of [...SECRET_METHODS, 'permissions.setStartTotal', 'config.save']) assert.ok(kt.includes(`"${m}" ->`), m);
});
