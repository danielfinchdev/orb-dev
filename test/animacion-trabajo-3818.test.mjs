// Orb's «working» marks: four marks picked per turn, three states, cheap to run and still when motion is reduced; and the
// image window's texts exist in both languages.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from './helpers.mjs';
import { MARKS, STATES, pickMark, markFor, forgetMarks, workState, markIsStill } from '../src/ui/lib/work-mark.js';
import es from '../src/shared/locales/es.mjs';
import en from '../src/shared/locales/en.mjs';

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const css = read('src/ui/components/work-mark.css');
const jsx = read('src/ui/components/work-mark.jsx');

test('there are four marks and three states', () => {
  assert.deepEqual(MARKS, ['orbit', 'ink', 'breath', 'quill']);
  assert.deepEqual(STATES, ['thinking', 'writing', 'tool']);
});

test('a turn gets the same mark every time and every mark gets used', () => {
  const seen = new Set();
  for (let i = 0; i < 400; i++) {
    const seed = `turn-${i}`;
    assert.equal(pickMark(seed), pickMark(seed));
    seen.add(pickMark(seed));
  }
  assert.equal(seen.size, 4);
});

test('a turn never gets the mark the previous turn had', () => {
  for (let i = 0; i < 400; i++) for (const previous of MARKS) assert.notEqual(pickMark(`turn-${i}`, previous), previous);
});

test('markFor keeps a turn\'s mark however often it is asked and never repeats the last one picked', () => {
  forgetMarks();
  let before = null;
  for (let i = 0; i < 200; i++) {
    const m = markFor(`t${i}`);
    assert.equal(markFor(`t${i}`), m);
    assert.notEqual(m, before);
    before = m;
  }
  // asking for an old turn does not change what the next one avoids
  const first = markFor('t0');
  assert.equal(markFor('t0'), first);
});

test('the state follows the step: a tool in use, text coming in, or thinking', () => {
  assert.equal(workState({ tools: [{ name: 'Read' }], partial: true }), 'tool');
  assert.equal(workState({ tools: [], partial: true }), 'writing');
  assert.equal(workState({ tools: [], partial: false }), 'thinking');
  assert.equal(workState({ tools: ['junk', null] }), 'thinking');
  assert.equal(workState(), 'thinking');
});

test('the mark stands still with Orb\'s minimal motion or the system\'s reduced motion', () => {
  assert.equal(markIsStill('minima', false), true);
  assert.equal(markIsStill('completa', true), true);
  assert.equal(markIsStill('completa', false), false);
});

test('only transform and opacity move: every keyframe step touches nothing else', () => {
  const frames = [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{([\s\S]*?\})\s*\}/g)];
  assert.ok(frames.length >= 10);
  for (const [, name, body] of frames) {
    const props = [...body.matchAll(/([a-z-]+)\s*:/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(props)].filter((p) => !['transform', 'opacity'].includes(p)), [], name);
  }
  assert.doesNotMatch(css, /filter\s*:|backdrop-filter|box-shadow\s*:[^;]*var\(--wm/);
});

test('nothing animates unless the system and Orb both allow motion', () => {
  const gate = css.indexOf('@media (prefers-reduced-motion: no-preference)');
  assert.ok(gate > 0);
  const firstUse = css.search(/animation(-delay|-play-state)?\s*:/);
  assert.ok(firstUse > gate, 'every animation declaration sits inside the gated block');
  assert.match(css.slice(gate), /html:not\(\[data-motion="minima"\]\) \.wm/);
  // out of sight: paused
  assert.match(css, /data-paused="true"\][^{]*\{[^}]*animation-play-state: paused/);
});

test('each mark has a different shape for each state when it is still', () => {
  for (const mark of MARKS) for (const state of ['writing', 'tool']) assert.ok(css.includes(`.wm[data-mark="${mark}"][data-s="${state}"]`), `${mark} ${state}`);
});

test('the component costs nothing per frame and stops when nobody sees it', () => {
  assert.doesNotMatch(jsx, /requestAnimationFrame|setInterval|setTimeout|<filter|filter=/);
  assert.match(jsx, /IntersectionObserver/);
  assert.match(jsx, /visibilitychange/);
  assert.match(jsx, /quill:/);
});

test('every place that shows an agent working uses the mark', () => {
  const places = ['src/ui/components/chat-live.jsx', 'src/ui/components/chat-tabs.jsx', 'src/ui/views/orb/inbox.jsx', 'src/ui/views/session.jsx', 'src/ui/components/chat-side.jsx', 'src/ui/views/expert.jsx', 'src/ui/views/chat.jsx'];
  for (const f of places) assert.match(read(f), /<WorkMark /, f);
  // the old spinning pictures are gone from the lines that said «working»
  assert.doesNotMatch(read('src/ui/components/chat-live.jsx'), /<Spinner/);
  assert.doesNotMatch(read('src/ui/components/chat-tabs.jsx'), /LoaderCircle/);
  assert.doesNotMatch(read('src/ui/views/orb/inbox.jsx'), /LoaderCircle/);
  assert.match(read('src/ui/views/orb/inbox.jsx'), /<WorkMark[^>]*data-testid="orb-working"/);
});

test('the words next to the mark are the same as before', () => {
  assert.equal(es['chat.thinking'], 'Pensando…');
  assert.equal(es['chat.act.writing'], 'Escribiendo…');
  assert.equal(es['chat.act.otherAny'], 'Usando una herramienta');
  assert.equal(en['chat.thinking'], 'Thinking…');
});

test('the image window has its texts in Spanish and English', () => {
  const src = [read('src/ui/components/image-viewer.jsx'), read('src/ui/lib/image-zone.js')].join('\n');
  const keys = new Set([...src.matchAll(/t\('(img\.[\w.]+)'/g)].map((m) => m[1]));
  assert.ok(keys.size >= 25);
  for (const k of keys) { assert.ok(es[k], `es ${k}`); assert.ok(en[k], `en ${k}`); }
  assert.match(es['img.markZone'], /Marcar zona/);
  assert.match(es['img.clearZone'], /Quitar zona/);
});

test('the image window leaves room for the window buttons and keeps its dark canvas in every theme', () => {
  const win = read('src/ui/components/image-window.css');
  assert.match(win, /html\.has-win-controls \.iw-bar[^{]*\{[^}]*--wco-inset/);
  assert.match(win, /--iw-canvas: oklch\(0\.15/);
  assert.doesNotMatch(win, /var\(--background\)|var\(--card\)|var\(--foreground\)/);
  assert.match(win, /@container \(max-width: 760px\)/);
});

test('the image window keeps the keyboard: focus trap, Esc order, zoom keys and a keyboard zone', () => {
  const v = read('src/ui/components/image-viewer.jsx');
  assert.match(v, /@radix-ui\/react-dialog/);
  assert.match(v, /onEscapeKeyDown=\{escape\}/);
  assert.match(v, /if \(zone\) \{ e\.preventDefault\(\); clearZone\(\)/);
  assert.match(v, /e\.key === '\+'/);
  assert.match(v, /e\.key === '0'/);
  assert.match(v, /markWithKeyboard/);
  assert.match(v, /passive: false/);
});
