// A guard that throws denies: nothing is allowed because the judging failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../src/domain/security/guard.mjs';

test('3.8.17 guard: an error while judging is a denial', () => {
  const broken = { permission: 'auto', tool: 'Bash', kind: 'execute', get command() { throw new Error('boom'); }, lang: 'en' };
  const v = decide(broken);
  assert.equal(v.decision, 'deny');
  assert.ok(v.reason);
  assert.equal(decide(null).decision, 'deny');
});
