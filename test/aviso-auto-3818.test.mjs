// The one-time «Modo Automático activado» notice waits for room: not over a dialog, menu, list or the picture window,
// and not in a window as narrow as a phone, where it covered the whole message box. And the picture window's change box
// keeps its text off its focus ring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('the Automatic notice is held until the window has room and nothing is open on top', () => {
  const src = read('src', 'ui', 'components', 'autonomy-switch.jsx');
  const room = src.match(/export const noticeRoom = \(\) => (.+);\r?\n/)?.[1];
  assert.ok(room, 'noticeRoom is defined');
  assert.match(room, /window\.innerWidth > 640/);
  for (const role of ['dialog', 'alertdialog', 'menu', 'listbox']) assert.ok(room.includes(`[role=${role}]`), `holds while a ${role} is open`);
  // it checks again until there is room, and only then marks the notice as seen
  assert.match(src, /const wait = \(ms\) => \{ id = setTimeout\(\(\) => \(noticeRoom\(\) \? show\(\) : wait\(2000\)\), ms\); \};/);
  assert.ok(src.indexOf('const show = async') < src.indexOf("patch: { ui: { autoNoticed: true } }"), 'autoNoticed is saved when it is shown, not before');
  assert.match(src, /if \(globalMode\(config\) !== 'auto'\) return;/);
});

test('the picture window change box has side padding', () => {
  assert.match(read('src', 'ui', 'components', 'image-window.css'), /\.iw-input \{[^}]*padding: 0 8px;/);
});
