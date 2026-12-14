// Where the passing notices sit on the PC (src/ui/lib/notice-place.js): the window's bottom right corner, narrower beside a
// text box that reaches it and over the box only when there is no room, so its send button is never covered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';

const source = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'lib', 'notice-place.js'), 'utf8');
// the geometry alone: no React, no window
const pure = source.slice(source.indexOf('export const TOAST_GAP'), source.indexOf('export function useNoticePlace'));
const { placeNotice, TOAST_GAP, TOAST_W, TOAST_MIN } = await import(`data:text/javascript,${encodeURIComponent(pure)}`);
// a text box of 720 px in the middle of a column that starts at `left`
const box = (w, h, left = 260, height = 110) => { const x = left + (w - left - Math.min(720, w - left - 40)) / 2; return { left: x, right: x + Math.min(720, w - left - 40), top: h - height - 14, bottom: h - 14 }; };
const corner = { bottom: TOAST_GAP, right: TOAST_GAP, width: TOAST_W };

test('the corner of the window, with no text box and beside one that leaves room', () => {
  assert.deepEqual(placeNotice({ w: 1360, h: 880 }), corner);
  assert.deepEqual(placeNotice({ w: 2048, h: 1152, boxes: [box(2048, 1152)] }), corner);
});

test('it never touches the text box, at any window width', () => {
  for (let w = 700; w <= 2600; w += 10) {
    const b = box(w, 900); const p = placeNotice({ w, h: 900, boxes: [b] });
    const left = w - p.right - p.width; const bottom = 900 - p.bottom;
    assert.ok(left >= b.right || bottom <= b.top, `${w}: over the box`);
    assert.ok(p.width >= TOAST_MIN && p.width <= TOAST_W, `${w}: ${p.width} wide`);
    assert.equal(p.right, TOAST_GAP, `${w}: always at the right edge`);
  }
});

test('narrower before leaving the corner, and over the box only in a narrow window', () => {
  const at = (w) => placeNotice({ w, h: 900, boxes: [box(w, 900)] });
  const tight = at(1600); assert.equal(tight.bottom, TOAST_GAP); assert.ok(tight.width < TOAST_W);
  assert.ok(at(1200).bottom > 110, 'no room beside the box');
  // the robot's notice does not shrink
  assert.ok(placeNotice({ w: 1600, h: 900, boxes: [box(1600, 900)], min: TOAST_W }).bottom > 110);
});

test('a box in the middle of the window (a new chat) does not move it; of two, the nearest to the edge counts', () => {
  assert.deepEqual(placeNotice({ w: 1200, h: 900, boxes: [{ left: 300, right: 1020, top: 400, bottom: 510 }] }), corner);
  const p = placeNotice({ w: 1800, h: 900, boxes: [{ left: 280, right: 900, top: 776, bottom: 886 }, { left: 1100, right: 1780, top: 700, bottom: 886 }] });
  assert.equal(p.bottom, 900 - 700 + 8);
});

test('a dialog and the whiteboard keep their places', () => {
  const dialog = { left: 400, right: 1000, top: 200, bottom: 700 };
  assert.deepEqual(placeNotice({ w: 1800, h: 900, dialog }), corner);
  assert.equal(placeNotice({ w: 1200, h: 900, dialog }).bottom, 72);
  assert.deepEqual(placeNotice({ w: 1200, h: 720, dialog: { left: 100, right: 1150, top: 20, bottom: 700 } }), { ...corner, bottom: 4, right: 4 });
  assert.equal(placeNotice({ w: 1200, h: 900, barTop: 860 }).bottom, 48);
});
