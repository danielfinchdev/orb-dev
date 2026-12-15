// The themes' backdrop is prepared by the GPU without stopping the window (src/ui/lib/shaders.js): asking for
// its result before it is done blocked the page until it was (up to 0.26 s for one theme).
import test from 'node:test';
import assert from 'node:assert/strict';
import { startShader } from '../src/ui/lib/shaders.js';

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function fakes({ parallel = true, links = true } = {}) {
  const calls = []; const st = { done: false, calls, polls: 0 };
  const gl = new Proxy({
    COMPLETION: 1,
    getExtension: (n) => (n === 'KHR_parallel_shader_compile' && parallel ? { COMPLETION_STATUS_KHR: 'completion' } : { loseContext: () => calls.push('lose') }),
    getProgramParameter: (_p, what) => { if (what === 'completion') { st.polls++; return st.done; } calls.push('link-status'); return links; },
    isContextLost: () => false
  }, { get: (o, k) => (k in o ? o[k] : /^[A-Z_]+$/.test(String(k)) ? k : (...a) => { calls.push(String(k)); return { k, a }; }) });
  const on = new Map();
  const canvas = { width: 0, height: 0, clientWidth: 800, clientHeight: 600, isConnected: true, getContext: () => gl, addEventListener: (n, f) => on.set(n, f), removeEventListener: (n) => on.delete(n) };
  const root = { dataset: { motion: 'minima' }, classList: { contains: () => false } };
  globalThis.document = { documentElement: root, hidden: false, addEventListener() {}, removeEventListener() {} };
  globalThis.window = { addEventListener() {}, removeEventListener() {} };
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.requestAnimationFrame ??= () => 1; globalThis.cancelAnimationFrame ??= () => {};
  return { st, canvas, on };
}
const count = (calls, name) => calls.filter((c) => c === name).length;

test('nothing that waits for the GPU is asked until the shader is ready, and then it is drawn', async () => {
  const { st, canvas } = fakes();
  const shader = startShader(canvas, 'retro');
  await wait(120);
  assert.ok(st.polls >= 2, 'it keeps asking whether it is done');
  for (const blocking of ['link-status', 'getShaderParameter', 'getUniformLocation', 'useProgram', 'drawArrays']) assert.equal(count(st.calls, blocking), 0, blocking);
  st.done = true; await wait(80);
  assert.equal(count(st.calls, 'drawArrays'), 1, 'a still frame with the animations off');
  const polls = st.polls; await wait(100); assert.equal(st.polls, polls, 'it stops asking');
  shader.stop();
});

test('stopped or lost while it is being prepared, it asks no more and lets go of what it had', async () => {
  for (const how of ['stop', 'lost']) {
    const { st, canvas, on } = fakes();
    const shader = startShader(canvas, 'orb');
    if (how === 'stop') { shader.stop(); assert.equal(count(st.calls, 'deleteProgram'), 1); assert.equal(count(st.calls, 'deleteShader'), 2); }
    else on.get('webglcontextlost')({ preventDefault() {} });
    const polls = st.polls; st.done = true; await wait(100);
    assert.equal(st.polls, polls, how); assert.equal(count(st.calls, 'drawArrays'), 0, how);
    if (how === 'lost') { on.get('webglcontextrestored')(); assert.equal(count(st.calls, 'drawArrays'), 1, 'prepared again'); shader.stop(); }
  }
});

test('without the extension it is still drawn, and one that does not compile leaves the theme\'s colour', () => {
  const old = fakes({ parallel: false }); startShader(old.canvas, 'retro').stop(); assert.equal(count(old.st.calls, 'drawArrays'), 1);
  const bad = fakes({ parallel: false, links: false }); const s = startShader(bad.canvas, 'retro'); s.redraw(); s.stop(); assert.equal(count(bad.st.calls, 'drawArrays'), 0);
});
