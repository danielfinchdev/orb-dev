import { test } from 'node:test';
import assert from 'node:assert/strict';
import { encode } from '../src/engine/transport/stdio.mjs';

// serde_json refuses a lone surrogate, which would drop the whole line in the Rust shell.
test('a string cut inside an emoji leaves the engine well formed', () => {
  const line = encode({ type: 'reply', id: 1, ok: true, result: { t: 'x🎉'.slice(0, 2), ok: 'x🎉' } });
  assert.ok(!/\\ud[89ab][0-9a-f]{2}(?!\\ud[c-f])/i.test(line.replace(/\\ud[89ab][0-9a-f]{2}\\ud[c-f][0-9a-f]{2}/gi, '')), line);
  const back = JSON.parse(line);
  assert.equal(back.result.t, 'x\ufffd');
  assert.equal(back.result.ok, 'x🎉');
});
