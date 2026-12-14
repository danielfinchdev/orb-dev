// When Orb's decoration stands still (src/ui/lib/window-idle.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { pauseDecoration, UNTOUCHED_MS } from '../src/ui/lib/window-idle.js';

function stage(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const on = {}; const add = (n, f) => { (on[n] ??= []).push(f); };
  const w = { idle: false, focus: true, now: 0, fire: (n, x = w.now) => on[n].forEach((f) => f({ type: n, screenX: x, screenY: 0 })) };
  const doc = { hidden: false, hasFocus: () => w.focus, addEventListener: add, documentElement: { classList: { toggle: (_c, v) => { w.idle = v; } } } };
  w.pass = (ms) => { w.now += ms; t.mock.timers.tick(ms); };
  pauseDecoration({ win: { addEventListener: add }, doc, now: () => w.now });
  return w;
}

test('a minute without a touch stops it; any touch starts it again', (t) => {
  const w = stage(t);
  assert.equal(w.idle, false);
  w.pass(UNTOUCHED_MS - 1000); w.fire('pointermove'); w.pass(UNTOUCHED_MS - 1000);
  assert.equal(w.idle, false, 'counted from the last touch');
  w.pass(1000); assert.equal(w.idle, true);
  w.fire('pointermove', UNTOUCHED_MS - 1000); assert.equal(w.idle, true, 'a pointer that has not moved is not a touch');
  w.fire('keydown'); assert.equal(w.idle, false);
  w.pass(UNTOUCHED_MS); assert.equal(w.idle, true, 'and again after another minute');
});

test('another window in use stops it at once, and coming back starts it', (t) => {
  const w = stage(t);
  w.focus = false; w.fire('blur'); assert.equal(w.idle, true);
  w.fire('pointermove'); assert.equal(w.idle, true, 'the pointer passing over it is not using it');
  w.pass(UNTOUCHED_MS * 2); w.focus = true; w.fire('focus'); assert.equal(w.idle, false);
});
