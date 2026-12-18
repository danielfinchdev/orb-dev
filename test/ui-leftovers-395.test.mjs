// UI leftovers of the 3.9.5 audit: the focused pane takes «Añadir al chat», compacting waits as long as the engine,
// the web speech mic needs a secure context, and a task that could not be read says so with a retry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { TIMEOUTS, callTimeout } from '../src/ui/lib/net.js';
import { micMode } from '../src/ui/lib/mic.js';

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('the chat views register with their own tab key so the focused pane takes the text', () => {
  assert.match(read('src/ui/views/chat.jsx'), /useAddToChat\(\(text\) => box\.set\(\(prev\) => appendToBox\(prev, text\)\), keyOfRoute\(route\)\)/);
  assert.match(read('src/ui/views/session.jsx'), /appendToBox\(prev, text\)\), `session:\$\{route\.id\}`\)/);
});

test('only the two compact calls get the long timeout', () => {
  assert.equal(callTimeout('sessions.compact'), TIMEOUTS.longCall);
  assert.equal(callTimeout('chat.compact'), TIMEOUTS.longCall);
  assert.ok(TIMEOUTS.longCall > 10 * 60_000, 'longer than the 10 minutes the engine waits');
  assert.equal(callTimeout('sessions.list'), TIMEOUTS.call);
  assert.match(read('src/ui/lib/web-bridge.js'), /post\('\/api\/call', 'call', \{ method, params: params \?\? \{\} \}, true, callTimeout\(method\)\)/);
  assert.match(read('android/app/src/main/java/dev/orb/app/link/net/LinkClient.kt'), /if \(method in LONG_CALLS\) timeouts\.longCall else timeouts\.call/);
});

test('the browser speech mic is offered only in a secure context', () => {
  assert.equal(micMode({ webSpeech: true, secure: true }), 'web');
  assert.equal(micMode({ webSpeech: true, secure: false }), null);
  assert.match(read('src/ui/components/conversation/composer.jsx'), /secure: window\.isSecureContext !== false/);
});

test('a task that fails to load is told apart from «select a task», with a retry', () => {
  const tasks = read('src/ui/views/tasks.jsx');
  assert.match(tasks, /setTask\(null\); setFailed\(true\); setSettled\(id\)/);
  assert.match(tasks, /<TaskReadFailed onRetry=\{reread\} \/>/);
  assert.match(tasks, /selFailed \? <TaskReadFailed onRetry=\{retrySel\} \/>/);
});

test('the pairing code is cancelled when its screen unmounts while shown', () => {
  assert.match(read('src/ui/views/magic-link.jsx'), /if \(shown\.current && !asking\.current\) call\('link\.codeCancel'\)/);
});
