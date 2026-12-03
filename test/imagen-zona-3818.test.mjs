// The marked zone of the image window is computed in the picture's own pixels, so it has to come out the same at any zoom,
// pan and pixel ratio.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toNatural, zoneBetween, zoneIsUsable, moveZone, resizeZone, nudgeZone, centeredZone, zonePercent, zoneStyle, dimPath, zoomIn, zoomOut, zoomByWheel, panAfterZoom, clampPan, fitSize, minZone, MIN_ZOOM, MAX_ZOOM } from '../src/ui/lib/image-zone.js';

const nat = { w: 2000, h: 1000 };
// the picture on screen: size = fit × zoom, centred on the stage's centre plus the pan (CSS pixels)
const rectOf = (stage, zoom, pan) => {
  const fit = fitSize(nat, stage); const w = fit.w * zoom; const h = fit.h * zoom;
  return { left: stage.w / 2 + pan.x - w / 2, top: stage.h / 2 + pan.y - h / 2, width: w, height: h };
};

test('the same screen point of the picture gives the same picture pixel at any zoom and pan', () => {
  const stage = { w: 900, h: 600 };
  for (const zoom of [0.5, 1, 2.5, 8]) for (const pan of [{ x: 0, y: 0 }, { x: 120, y: -40 }]) {
    const r = rectOf(stage, zoom, pan);
    // a point that is 25 % across and 75 % down the picture, wherever the picture is
    const p = toNatural({ clientX: r.left + r.width * 0.25, clientY: r.top + r.height * 0.75 }, r, nat);
    assert.deepEqual(p, { x: 500, y: 750 }, `zoom ${zoom}`);
  }
});

test('a different pixel ratio does not move the zone: only the on-screen rectangle matters', () => {
  const css = { left: 10, top: 20, width: 400, height: 200 };
  for (const dpr of [1, 1.25, 2, 3]) {
    // a browser reports the rectangle in CSS pixels whatever the ratio; the physical size only changes the canvas
    const p = toNatural({ clientX: 10 + 100, clientY: 20 + 100 }, css, nat);
    assert.deepEqual(p, { x: 500, y: 500 }, `dpr ${dpr}`);
  }
});

test('a point outside the picture lands on its edge; a picture with no size gives the origin', () => {
  const r = { left: 100, top: 100, width: 200, height: 100 };
  assert.deepEqual(toNatural({ clientX: 0, clientY: 999 }, r, nat), { x: 0, y: 1000 });
  assert.deepEqual(toNatural({ clientX: 5, clientY: 5 }, { left: 0, top: 0, width: 0, height: 0 }, nat), { x: 0, y: 0 });
});

test('a drag in any direction gives the same rectangle', () => {
  const a = { x: 700, y: 600 }; const b = { x: 300, y: 200 };
  assert.deepEqual(zoneBetween(a, b), { x: 300, y: 200, w: 400, h: 400 });
  assert.deepEqual(zoneBetween(b, a), zoneBetween(a, b));
});

test('a zone smaller than the minimum is not usable', () => {
  assert.equal(minZone(nat), 20);
  assert.equal(zoneIsUsable({ x: 0, y: 0, w: 19, h: 400 }, nat), false);
  assert.equal(zoneIsUsable({ x: 0, y: 0, w: 20, h: 20 }, nat), true);
  assert.equal(zoneIsUsable(null, nat), false);
});

test('moving a zone keeps its size and stops at the edges', () => {
  const z = { x: 100, y: 100, w: 400, h: 300 };
  assert.deepEqual(moveZone(z, -500, -500, nat), { x: 0, y: 0, w: 400, h: 300 });
  assert.deepEqual(moveZone(z, 5000, 5000, nat), { x: 1600, y: 700, w: 400, h: 300 });
});

test('a handle moves its own sides and never crosses the opposite one', () => {
  const z = { x: 100, y: 100, w: 400, h: 300 };
  assert.deepEqual(resizeZone(z, 'se', { x: 800, y: 600 }, nat), { x: 100, y: 100, w: 700, h: 500 });
  assert.deepEqual(resizeZone(z, 'nw', { x: 0, y: 0 }, nat), { x: 0, y: 0, w: 500, h: 400 });
  assert.deepEqual(resizeZone(z, 'e', { x: 0, y: 999 }, nat), { x: 100, y: 100, w: 20, h: 300 });
  assert.deepEqual(resizeZone(z, 'n', { x: 999, y: 5000 }, nat), { x: 100, y: 380, w: 400, h: 20 });
  assert.deepEqual(resizeZone(z, 'e', { x: 9999, y: 0 }, nat), { x: 100, y: 100, w: 1900, h: 300 });
});

test('the keys move the zone, with Shift they resize it, and other keys do nothing', () => {
  const z = { x: 100, y: 100, w: 400, h: 300 };
  assert.deepEqual(nudgeZone(z, 'ArrowRight', false, nat), { x: 140, y: 100, w: 400, h: 300 });
  assert.deepEqual(nudgeZone(z, 'ArrowUp', false, nat), { x: 100, y: 80, w: 400, h: 300 });
  assert.deepEqual(nudgeZone(z, 'ArrowRight', true, nat), { x: 100, y: 100, w: 440, h: 300 });
  assert.deepEqual(nudgeZone(z, 'ArrowLeft', true, { w: 2000, h: 1000 }).w, 360);
  assert.equal(nudgeZone(z, 'a', false, nat), null);
  assert.equal(nudgeZone({ x: 0, y: 0, w: 22, h: 22 }, 'ArrowLeft', true, nat).w, 20);
});

test('the zone asked for with the keyboard starts in the middle', () => {
  assert.deepEqual(centeredZone({ w: 900, h: 600 }), { x: 300, y: 200, w: 300, h: 200 });
});

test('the zone is described in percentages and clipped with a hole over it', () => {
  const z = { x: 500, y: 250, w: 1000, h: 500 };
  assert.deepEqual(zonePercent(z, nat), { x: 25, y: 25, w: 50, h: 50 });
  assert.deepEqual(zoneStyle(z, nat), { left: '25%', top: '25%', width: '50%', height: '50%' });
  assert.match(dimPath(z, nat), /^polygon\(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, 25\.000% 25\.000%, 25\.000% 75\.000%, 75\.000% 75\.000%, 75\.000% 25\.000%, 25\.000% 25\.000%\)$/);
});

test('zoom steps stay inside the limits and come back to where they were', () => {
  assert.equal(zoomIn(1), 1.25);
  assert.equal(zoomOut(1.25), 1);
  let z = 1; for (let i = 0; i < 40; i++) z = zoomIn(z);
  assert.equal(z, MAX_ZOOM);
  for (let i = 0; i < 40; i++) z = zoomOut(z);
  assert.equal(z, MIN_ZOOM);
});

test('the wheel zooms in on a negative delta, out on a positive one, and a huge notch is capped', () => {
  assert.ok(zoomByWheel(1, -100) > 1);
  assert.ok(zoomByWheel(1, 100) < 1);
  assert.equal(zoomByWheel(1, 0), 1);
  assert.equal(zoomByWheel(1, -1e9), zoomByWheel(1, -240));
});

test('zooming around a point keeps the spot under the pointer where it was', () => {
  const around = { x: 100, y: -50 }; // from the stage's centre
  const pan = { x: 30, y: 20 };
  const next = panAfterZoom(pan, 1, 2, around);
  // the picture point under the pointer, in picture units at zoom 1: (around - pan) / zoom
  assert.equal((around.x - pan.x) / 1, (around.x - next.x) / 2);
  assert.equal((around.y - pan.y) / 1, (around.y - next.y) / 2);
});

test('the pan cannot push the picture out of the stage, and a picture that fits does not move', () => {
  const stage = { w: 800, h: 600 };
  assert.deepEqual(clampPan({ x: 999, y: -999 }, { w: 1600, h: 600 }, stage), { x: 400, y: 0 });
  assert.deepEqual(clampPan({ x: 50, y: 50 }, { w: 400, h: 300 }, stage), { x: 0, y: 0 });
});

test('«Ajustar» never enlarges a small picture and shrinks a big one to the stage', () => {
  assert.deepEqual(fitSize({ w: 400, h: 200 }, { w: 800, h: 600 }), { w: 400, h: 200 });
  assert.deepEqual(fitSize({ w: 2000, h: 1000 }, { w: 800, h: 600 }), { w: 800, h: 400 });
  assert.deepEqual(fitSize({ w: 0, h: 0 }, { w: 800, h: 600 }), { w: 0, h: 0 });
});

// The window's content mounts in a portal after the editor's first effects: measuring the stage or listening to its wheel
// before its node exists broke the whole screen («Algo falló en esta pantalla») the first time a picture was opened.
test('the image window waits for its stage node before measuring it or listening to its wheel', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/ui/components/image-viewer.jsx', import.meta.url), 'utf8');
  assert.match(src, /<div ref=\{stageNode\} className="iw-stage"/);
  assert.equal((src.match(/if \(!stageEl\) return undefined;/g) ?? []).length, 2);
  assert.equal((src.match(/\}, \[stageEl\]\);/g) ?? []).length, 2);
  assert.doesNotMatch(src, /const el = stageRef\.current;/);
});
