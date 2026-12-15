// The little window is shown with a raw ShowWindow, so tao never learns it is visible and its hide() does nothing:
// every hide path must go through the one helper in pip.rs that hides with SW_HIDE.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (f) => fs.readFileSync(new URL(`../src-tauri/src/${f}`, import.meta.url), 'utf8');
const pip = read('pip.rs');

test('pip.rs hides through a single SW_HIDE helper on the UI thread', () => {
  assert.match(pip, /pub fn hide\(app: &AppHandle\)/);
  assert.match(pip, /SW_HIDE/);
  assert.match(pip, /run_on_main_thread/);
});

test('no path calls tao hide() on the little window outside the helper fallback', () => {
  const calls = pip.split('\n').filter((l) => /\.hide\(\)/.test(l));
  assert.equal(calls.length, 1, 'only the non-Windows fallback inside hide()');
  assert.match(read('engine.rs'), /crate::pip::hide\(&self\.app\)/);
  assert.doesNotMatch(read('engine.rs'), /get_webview_window\("pip"\)/);
});
