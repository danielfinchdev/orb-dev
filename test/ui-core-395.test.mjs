import test from 'node:test';
import assert from 'node:assert/strict';
import { attachPaths } from '../src/ui/lib/attach-paths.js';
import { pinchZoom } from '../src/ui/lib/pinch-zoom.js';

const file = (type, name = 'f') => ({ type, name });
const dt = (...files) => ({ files });

test('a pasted picture without a path is saved through images.mark', async () => {
  const marked = [];
  const r = await attachPaths(dt(file('image/png')), {
    pathForFile: async () => null,
    mark: async (url) => { marked.push(url); return { path: 'C:/orb/imagenes/zona-1.png' }; },
    toPng: async () => 'data:image/png;base64,AAAA',
  });
  assert.deepEqual(r, { paths: ['C:/orb/imagenes/zona-1.png'], failed: 0 });
  assert.deepEqual(marked, ['data:image/png;base64,AAAA']);
});

test('a file with a real path never goes through images.mark', async () => {
  const r = await attachPaths(dt(file('image/png'), file('text/plain')), {
    pathForFile: async (f) => `C:/x/${f.type === 'text/plain' ? 'a.txt' : 'p.png'}`,
    mark: async () => assert.fail('must not be called'),
  });
  assert.deepEqual(r.paths, ['C:/x/p.png', 'C:/x/a.txt']);
  assert.equal(r.failed, 0);
});

test('a picture that cannot be saved is counted, not dropped silently', async () => {
  const r = await attachPaths(dt(file('image/png')), { pathForFile: async () => null, mark: async () => undefined, toPng: async () => 'data:image/png;base64,AA' });
  assert.deepEqual(r, { paths: [], failed: 1 });
  const thrown = await attachPaths(dt(file('image/webp')), { pathForFile: async () => null, mark: async () => ({ path: 'p' }), toPng: async () => { throw new Error('decode'); } });
  assert.equal(thrown.failed, 1);
});

test('a linked device keeps only pictures and counts the ones that did not upload', async () => {
  const r = await attachPaths(dt(file('image/png'), file('application/pdf')), { mobile: true, pathForFile: async () => null, mark: async () => assert.fail('no local engine') });
  assert.deepEqual(r, { paths: [], failed: 1 });
});

test('pinch zoom: one step per 100 of accumulated delta, not one per event', async () => {
  let t = 0; const steps = [];
  const wheel = pinchZoom((d) => { steps.push(d); return Promise.resolve(); }, () => t);
  for (let i = 0; i < 9; i++) { wheel(-10); t += 10; } // 90 in 90 ms: not yet a step
  assert.deepEqual(steps, []);
  wheel(-10); // 100
  assert.deepEqual(steps, ['in']);
});

test('pinch zoom: the sum is dropped after 200 ms of silence', () => {
  let t = 0; const steps = [];
  const wheel = pinchZoom((d) => { steps.push(d); return Promise.resolve(); }, () => t);
  wheel(60); t += 300; wheel(60);
  assert.deepEqual(steps, []);
});

test('pinch zoom: events are ignored while a step is pending', async () => {
  let t = 0; const steps = []; let release;
  const wheel = pinchZoom((d) => { steps.push(d); return new Promise((r) => { release = r; }); }, () => t);
  wheel(120); assert.deepEqual(steps, ['out']);
  for (let i = 0; i < 10; i++) { t += 5; wheel(120); }
  assert.equal(steps.length, 1);
  release(); await new Promise((r) => setImmediate(r));
  t += 5; wheel(120);
  assert.equal(steps.length, 2);
});

// Views that need the app to render are checked on their source: each of these lines was the bug.
import fs from 'node:fs';
const src = (p) => fs.readFileSync(new URL(`../src/ui/${p}`, import.meta.url), 'utf8');

test('the Orbe chat loads by the id it was given, not by the store route', () => {
  assert.doesNotMatch(src('views/chat.jsx'), /getState\(\)\.route\?\.id === id/);
});
test('uninstall: the dialog reads the plan facts where the engine puts them', () => {
  assert.match(src('views/uninstall.jsx'), /mcpKeys: facts\?\.facts\?\.mcpKeys === true/);
});
test('master: the recovery code retry proves the password kept in typed', () => {
  assert.match(src('views/master.jsx'), /password: typed\.current \|\| v\.next/);
});
test('the agent chat leaves only when archive and delete worked', () => {
  const s = src('views/session.jsx');
  assert.match(s, /archived: !s\.archived \}\)\); if \(!s\.archived && ok !== undefined\)/);
  assert.doesNotMatch(s, /clearTimeout\(frame\)/);
});
