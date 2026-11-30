// A task stopping its own process by number is allowed without a card only when the whole command is known and is just that.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mayBeOwnKill } from '../src/engine/sessions.mjs';
import { Approvals } from '../src/agents/live.mjs';

const win = process.platform === 'win32';
test('3.8.17 own kill: judged on the raw command, never without it', { skip: !win }, () => {
  assert.equal(mayBeOwnKill('taskkill /PID 1234 /F'), true);
  assert.equal(mayBeOwnKill(undefined), false);
  assert.equal(mayBeOwnKill(null), false);
});
test('3.8.17 own kill: a command padded past the card limit is not auto-allowed', { skip: !win }, () => {
  assert.equal(mayBeOwnKill(`taskkill /PID 1234 /F${' '.repeat(5000)}; rm -rf x`), false);
  assert.equal(mayBeOwnKill('taskkill /PID 1234 /F; rm -rf x'), false);
});
test('3.8.17 own kill: the raw command rides on the request in memory only', () => {
  let seen;
  const approvals = new Approvals((ev) => { seen = ev.request; });
  approvals.ask({ id: 'a', tool: 'Bash', title: 'short', raw: 'the whole command' });
  assert.equal(seen.raw, 'the whole command');
  assert.equal(JSON.stringify(seen).includes('whole'), false);
  assert.deepEqual(Object.keys(seen), ['id', 'tool', 'title']);
});
