// The permission detail kept in the chat line says how much was left out instead of cutting it silently.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clipCounted } from '../src/agents/common.mjs';

const engine = fs.readFileSync(new URL('../src/engine/engine.mjs', import.meta.url), 'utf8');

test('the task-approval detail is cut with clipCounted, not a bare slice', () => {
  const line = engine.split('\n').find((l) => l.includes("kind: 'task-approval'"));
  assert.match(line, /detail: clipCounted\(/);
  assert.doesNotMatch(line, /\.slice\(0, 4000\)/);
});

test('clipCounted at 4000 keeps the result within the limit and names the missing characters', () => {
  const out = clipCounted('x'.repeat(9000), 4000, 'en');
  assert.ok(out.length <= 4000);
  assert.match(out, /\d+ more characters not shown/);
  assert.equal(clipCounted('short', 4000), 'short');
});
