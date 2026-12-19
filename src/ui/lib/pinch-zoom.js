// Ctrl + wheel (and a touchpad pinch, which the web view reports as a stream of small Ctrl + wheel events) zooms the
// window one step per ±100 of accumulated delta. Without it a single pinch sends dozens of events and the zoom goes
// straight to its limit. The sum is dropped after a short silence, and events that arrive while a step is still being
// applied are ignored.
export const PINCH_STEP = 100;
export const PINCH_IDLE_MS = 200;

export function pinchZoom(step, now = () => Date.now()) {
  let sum = 0; let last = 0; let pending = false;
  return (deltaY) => {
    const at = now();
    if (at - last > PINCH_IDLE_MS) sum = 0;
    last = at;
    if (pending || !deltaY) return;
    sum += deltaY;
    if (Math.abs(sum) < PINCH_STEP) return;
    const dir = sum < 0 ? 'in' : 'out';
    sum = 0; pending = true;
    Promise.resolve(step(dir)).finally(() => { pending = false; });
  };
}
