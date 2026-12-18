// Failed loads and unsaved state in the views: source assertions for what needs a browser to run, plus the pure helper.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { splitArgs } from '../src/ui/views/text-args.js';

const view = (...p) => readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'views', ...p), 'utf8');

test('splitArgs keeps quoted arguments with spaces together and drops the quotes', () => {
  assert.deepEqual(splitArgs('-y @playwright/mcp@latest'), ['-y', '@playwright/mcp@latest']);
  assert.deepEqual(splitArgs('"C:\\Users\\Ana María\\server.js"'), ['C:\\Users\\Ana María\\server.js']);
  assert.deepEqual(splitArgs('--root="C:\\Mis documentos" --port 80'), ['--root=C:\\Mis documentos', '--port', '80']);
  assert.deepEqual(splitArgs("'a b' c"), ['a b', 'c']);
  assert.deepEqual(splitArgs('   '), []);
  assert.deepEqual(splitArgs(undefined), []);
});

test('whiteboard: a failed load never hands the canvas an empty scene, and leaving saves only after a change', () => {
  const src = view('whiteboard.jsx');
  assert.doesNotMatch(src, /setData\(\{ elements: \[\]/, 'no empty scene on failure');
  assert.match(src, /setLoadFailed\(true\)/);
  assert.match(src, /data-testid="whiteboard-retry"/);
  assert.match(src, /if \(latest\.current && dirty\.current\) save\(\{ withPng: true \}\)/);
  assert.match(src, /dirty\.current = true; setSaving\('pending'\)/);
  assert.match(src, /whiteboard\.note[^\n]*\)\)\) === undefined\) return;/, 'the note is kept only when the save worked');
});

test('extensions: loading and failed states, quoted arguments and serialised additions', () => {
  const src = view('extensions.jsx');
  assert.match(src, /data-testid="extensions-retry"/);
  assert.match(src, /splitArgs\(v\.args\)/);
  assert.match(src, /let lastAdd = Promise\.resolve\(\)/);
  assert.match(src, /'app\.alreadyAnswered'/);
  assert.doesNotMatch(src, /useStore\(\(s\) => s\.app\?\.config\)/, 'not the config object, which is new on every refresh');
});

test('lists are read on a slow version, not on every store refresh', () => {
  for (const f of ['usage.jsx', 'logs.jsx', 'agents.jsx', 'schedules.jsx']) assert.match(view(f), /useSlowVersion\(/, f);
  assert.match(view('view-helpers.js'), /export function useSlowVersion/);
});

test('copy actions go through copyText (no Clipboard API, refused write)', () => {
  for (const f of ['logs.jsx', 'activity.jsx', 'activity-report.jsx']) {
    const src = view(f);
    assert.match(src, /copyText\(/, f);
    assert.doesNotMatch(src, /navigator\.clipboard\.writeText/, f);
  }
});

test('activity keeps the older pages on a refresh that only moved the version', () => {
  const src = view('activity.jsx');
  assert.match(src, /const sameQuery = lastQuery\.current === keyNow/);
  assert.match(src, /appendPage\(n\.items, p\.items\)/);
});

test('settings: task switches roll back, rails keep their draft, Row puts the controls first', () => {
  const general = view('settings', 'general.jsx');
  assert.match(general, /const toggle = \(key, value, patch/);
  assert.doesNotMatch(general, /setV\(\{ \.\.\.v, (autoRun|resumeAfterRestart|resumeAtReset|delegation|review|trusted|high) \}\)/);
  assert.match(view('rules-cards.jsx'), /\[stored\]/);
  assert.match(view('settings', 'rows.jsx'), /order-2 flex flex-none/);
});

test('devices and Magic Link: no endless spinner, a code survives a rename', () => {
  const dev = view('settings', 'devices.jsx');
  assert.match(dev, /setSt\(failed\)/);
  assert.match(dev, /data-testid="mobile-retry"/);
  assert.match(dev, /r\.state === 'error'/);
  const ml = view('magic-link.jsx');
  assert.match(ml, /joined\(payload, known\.current\)/);
  assert.match(ml, /shown\.current && !asking\.current/);
  assert.doesNotMatch(ml, /finally \{ setTimeout\(\(\) => setBusy\(false\), 60_000\)/);
});

test('arrange overlay is a dialog under body; god mode viewer is keyed', () => {
  assert.match(view('projects-pc.jsx'), /role="dialog" aria-modal="true"[^>]*data-modal/);
  assert.match(view('expert.jsx'), /<TextViewer key=/);
});

test('the new texts exist in both languages', async () => {
  const es = (await import('../src/shared/locales/es/app.mjs')).default;
  const en = (await import('../src/shared/locales/en/app.mjs')).default;
  for (const k of ['app.loadFailed', 'app.retry', 'app.alreadyAnswered']) { assert.ok(es[k], `es ${k}`); assert.ok(en[k], `en ${k}`); }
});
