// What a theme's backdrop costs while nobody touches Orb (src/ui/lib/shaders.js): it asks the screen only for the
// frames it draws, and stands still while another window is in use.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startShader } from '../src/ui/lib/shaders.js';

const HZ = 144; // the faster the screen, the more it cost
function stage(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const st = { asked: 0, times: [], classes: new Set(), now: 0, pending: new Map(), id: 0, notify: null };
  const gl = new Proxy({
    getExtension: () => ({ loseContext() {} }), getProgramParameter: () => true, isContextLost: () => false,
    getUniformLocation: (_p, name) => name, uniform1f: (name, v) => { if (name === 'T') st.times.push(v); }
  }, { get: (o, k) => (k in o ? o[k] : /^[A-Z_]+$/.test(String(k)) ? k : () => ({})) });
  const canvas = { width: 400, height: 300, clientWidth: 800, clientHeight: 600, isConnected: true, getContext: () => gl, addEventListener() {}, removeEventListener() {} };
  const globals = {
    document: { documentElement: { dataset: {}, classList: { contains: (c) => st.classes.has(c) } }, hidden: false, addEventListener() {}, removeEventListener() {} },
    window: { addEventListener() {}, removeEventListener() {} },
    MutationObserver: class { constructor(f) { st.notify = f; } observe() {} disconnect() {} },
    requestAnimationFrame: (f) => { st.asked++; st.pending.set(++st.id, f); return st.id; },
    cancelAnimationFrame: (id) => st.pending.delete(id)
  };
  const before = Object.fromEntries(Object.keys(globals).map((k) => [k, globalThis[k]]));
  Object.assign(globalThis, globals);
  t.after(() => Object.assign(globalThis, before));
  // the screen's refreshes during `s` seconds
  st.run = (s) => {
    for (let i = 0; i < s * HZ; i++) {
      const to = st.now + 1000 / HZ;
      t.mock.timers.tick(Math.floor(to) - Math.floor(st.now)); st.now = to;
      const due = [...st.pending.values()]; st.pending.clear();
      for (const f of due) f(st.now);
    }
  };
  st.behind = (on) => { if (on) st.classes.add('window-idle'); else st.classes.delete('window-idle'); st.notify(); };
  return { st, canvas };
}

test('it asks the screen only for the frames it draws: thirty a second, not one per refresh', (t) => {
  const { st, canvas } = stage(t);
  const shader = startShader(canvas, 'retro');
  st.asked = 0; st.times = [];
  st.run(2);
  assert.ok(st.times.length >= 50 && st.times.length <= 61, `${st.times.length} frames in two seconds`);
  assert.ok(st.asked <= st.times.length + 1, `${st.asked} asked for ${st.times.length} drawn`);
  shader.stop();
  st.asked = 0; st.run(1);
  assert.equal(st.asked, 0, 'nothing is left running once stopped');
});

test('behind another window it stands still, and goes on from the same moment when it is back', (t) => {
  const { st, canvas } = stage(t);
  const shader = startShader(canvas, 'vaporwave');
  st.run(2);
  st.behind(true);
  const at = st.times.at(-1);
  st.asked = 0; st.times = [];
  st.run(30);
  assert.equal(st.asked, 0); assert.equal(st.times.length, 0);
  st.behind(false);
  st.run(0.2);
  assert.ok(st.times.length > 2, 'it moves again');
  assert.ok(st.times[0] - at < 0.1, `it jumped ${st.times[0] - at} s`);
  shader.stop();
});

test('started behind another window, it still has its picture', (t) => {
  const { st, canvas } = stage(t);
  st.classes.add('window-idle');
  const shader = startShader(canvas, 'candy');
  assert.equal(st.times.length, 1); assert.equal(st.asked, 0);
  shader.stop();
});
