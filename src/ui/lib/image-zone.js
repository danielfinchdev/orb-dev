// Geometry of the image window, as pure functions. A zone is a rectangle {x, y, w, h} in the picture's own pixels, so it
// stays right whatever the zoom, the pan or the screen's pixel ratio are: the screen is only ever used through the
// on-screen rectangle of the (already scaled) picture, never through the zoom factor itself.

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 8;
const ZOOM_STEP = 1.25;

export const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

// The smallest zone worth sending: 2 % of the shorter side, never under 8 picture pixels.
export const minZone = (nat) => Math.max(8, Math.round(Math.min(nat.w, nat.h) * 0.02));

// A pointer position to picture pixels. rect is the picture's getBoundingClientRect() (it already includes the zoom and the
// pan). Points outside the picture land on its edge.
export function toNatural(point, rect, nat) {
  if (!rect.width || !rect.height) return { x: 0, y: 0 };
  const fx = clamp((point.clientX - rect.left) / rect.width, 0, 1);
  const fy = clamp((point.clientY - rect.top) / rect.height, 0, 1);
  return { x: Math.round(fx * nat.w), y: Math.round(fy * nat.h) };
}

// The rectangle between where the drag started and where it is now.
export const zoneBetween = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

export const zoneIsUsable = (z, nat) => Boolean(z) && z.w >= minZone(nat) && z.h >= minZone(nat);

// Moving keeps the size and stops at the picture's edges.
export const moveZone = (z, dx, dy, nat) => ({ ...z, x: clamp(z.x + dx, 0, nat.w - z.w), y: clamp(z.y + dy, 0, nat.h - z.h) });

// A handle ("n", "se", "w"…) follows the pointer; the opposite side stays where it was.
export function resizeZone(z, handle, p, nat) {
  const min = minZone(nat);
  let x1 = z.x; let y1 = z.y; let x2 = z.x + z.w; let y2 = z.y + z.h;
  if (handle.includes('w')) x1 = clamp(p.x, 0, x2 - min);
  if (handle.includes('e')) x2 = clamp(p.x, x1 + min, nat.w);
  if (handle.includes('n')) y1 = clamp(p.y, 0, y2 - min);
  if (handle.includes('s')) y2 = clamp(p.y, y1 + min, nat.h);
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

// Arrow keys on the zone: move it; with Shift they change its size from the bottom right corner. The step is 2 % of the picture.
export function nudgeZone(z, key, shift, nat) {
  const dir = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (!dir) return null;
  const dx = Math.max(1, Math.round(nat.w * 0.02)) * dir[0];
  const dy = Math.max(1, Math.round(nat.h * 0.02)) * dir[1];
  if (!shift) return moveZone(z, dx, dy, nat);
  const min = minZone(nat);
  return { ...z, w: clamp(z.w + dx, min, nat.w - z.x), h: clamp(z.h + dy, min, nat.h - z.y) };
}

// A zone to start from when the zone is asked for with the keyboard: the middle third of the picture.
export const centeredZone = (nat) => ({ x: Math.round(nat.w / 3), y: Math.round(nat.h / 3), w: Math.round(nat.w / 3), h: Math.round(nat.h / 3) });

// The zone as percentages of the picture, for CSS and for the sentence the agent reads.
export const zonePercent = (z, nat) => ({ x: Math.round((z.x / nat.w) * 100), y: Math.round((z.y / nat.h) * 100), w: Math.round((z.w / nat.w) * 100), h: Math.round((z.h / nat.h) * 100) });
export const zoneStyle = (z, nat) => ({ left: `${(z.x / nat.w) * 100}%`, top: `${(z.y / nat.h) * 100}%`, width: `${(z.w / nat.w) * 100}%`, height: `${(z.h / nat.h) * 100}%` });

// Everything outside the zone, as a polygon over the picture's box: the dimmed part.
export function dimPath(z, nat) {
  const p = (n, total) => `${((n / total) * 100).toFixed(3)}%`;
  const [x1, y1, x2, y2] = [p(z.x, nat.w), p(z.y, nat.h), p(z.x + z.w, nat.w), p(z.y + z.h, nat.h)];
  return `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${x1} ${y1}, ${x1} ${y2}, ${x2} ${y2}, ${x2} ${y1}, ${x1} ${y1})`;
}

// ---- zoom and pan. The zoom is relative to «Ajustar» (1 = the picture fits the stage).
export const clampZoom = (z) => clamp(z, MIN_ZOOM, MAX_ZOOM);
export const zoomIn = (z) => clampZoom(Math.round(z * ZOOM_STEP * 100) / 100);
export const zoomOut = (z) => clampZoom(Math.round((z / ZOOM_STEP) * 100) / 100);
// A wheel notch zooms by a factor that grows with how far the wheel went, so a touchpad glides and a mouse steps.
export const zoomByWheel = (z, deltaY) => clampZoom(z * Math.exp(-clamp(deltaY, -240, 240) * 0.0015));

// Zooming around a point keeps the spot under the pointer where it was: the pan is the offset of the picture's centre from
// the stage's centre, so the point's distance from the centre scales with the zoom.
export function panAfterZoom(pan, from, to, around) {
  const k = to / from;
  return { x: around.x - (around.x - pan.x) * k, y: around.y - (around.y - pan.y) * k };
}

// The picture cannot be pushed out of the stage: at most half of the scaled picture past the stage's edge; and not at all
// when it is smaller than the stage.
export function clampPan(pan, size, stage) {
  const lim = (len, view) => (len <= view ? 0 : (len - view) / 2);
  const lx = lim(size.w, stage.w); const ly = lim(size.h, stage.h);
  return { x: clamp(pan.x, -lx, lx) + 0, y: clamp(pan.y, -ly, ly) + 0 }; // «+ 0» turns -0 into 0
}

// The size the picture has on screen at «Ajustar» (never enlarged past its own size) inside a stage.
export function fitSize(nat, stage) {
  if (!nat.w || !nat.h || !stage.w || !stage.h) return { w: 0, h: 0 };
  const k = Math.min(1, stage.w / nat.w, stage.h / nat.h);
  return { w: nat.w * k, h: nat.h * k };
}

export const zoomLabel = (z) => `${Math.round(z * 100)} %`;
