// Where the notices sit on the PC (main.jsx › ThemedToaster, components/notices.jsx): the window's bottom right corner,
// whatever is open. Only a text box that reaches into that corner changes it: the notice is made narrower to fit beside
// the box, and when there is no room for that either (a narrow window) it goes just over the box, so it never covers
// its send button. Over the whiteboard they clear its status bar and zoom controls; with a dialog open they stay outside
// its box (beside it, under it or above it, wherever the notice's real height fits) and only as a last resort sit in the
// window's corner.
import { useEffect, useState } from 'react';
import { holdNotices } from './notify.js';
import { phoneLayout } from '@/lib/store.js';

export const TOAST_GAP = 24;
export const TOAST_W = 356;
const TOAST_H = 56;
// a notice with a title, a description and a button
const TOAST_TALL = 140;
// Narrower than this a notice is a column of loose words. It fits beside the box in a 1600 px window with the sidebar open.
export const TOAST_MIN = 230;

// → { bottom, right, width }. All in CSS px of a window of `w` × `h`. `boxes`: the text boxes on screen; `barTop`: the
// top of the whiteboard's bars; `dialog`: the open dialog's box; `toastH`: the height of the notice on screen; `min`:
// the narrowest the notice can be.
export function placeNotice({ w, h, boxes = [], barTop = null, dialog = null, toastH = TOAST_H, min = TOAST_MIN }) {
  const corner = { bottom: TOAST_GAP, right: TOAST_GAP, width: TOAST_W };
  if (dialog) {
    const below = h - dialog.bottom;
    const edge = Math.max(TOAST_GAP, Math.round(w - dialog.right));
    if (w - dialog.right >= TOAST_W + 2 * TOAST_GAP) return corner;
    if (below >= toastH + 8) return { ...corner, bottom: Math.max(4, Math.floor((below - toastH) / 2)), right: edge };
    if (dialog.top >= toastH + 8) return { ...corner, bottom: Math.round(h - dialog.top + 8), right: edge };
    // nowhere outside the box: the window's corner, so the notice never sits inside the dialog's own area higher up
    return { ...corner, bottom: 4, right: 4 };
  }
  // With two conversations side by side the box nearest the right edge is the one in the way. One that sits higher up (the
  // box of a new chat, in the middle of the window) is not: even a tall notice passes under it.
  const box = boxes.filter((r) => r.bottom > h - TOAST_GAP - Math.max(toastH, TOAST_TALL)).sort((a, b) => b.right - a.right)[0];
  if (box) {
    const room = Math.floor(w - box.right - TOAST_GAP - 12);
    if (room >= min) return { ...corner, width: Math.min(TOAST_W, room) };
    return { ...corner, bottom: Math.max(TOAST_GAP, Math.round(h - box.top + 8)) };
  }
  return barTop != null ? { ...corner, bottom: Math.max(TOAST_GAP, Math.round(h - barTop + 8)) } : corner;
}

export function useNoticePlace({ min } = {}) {
  const [place, setPlace] = useState({ bottom: TOAST_GAP, right: TOAST_GAP, width: TOAST_W });
  useEffect(() => {
    // a phone keeps its notices at the top: nothing to measure there
    if (phoneLayout()) return undefined;
    let frame = 0;
    const seen = new Set();
    const resizes = new ResizeObserver(() => schedule());
    const BOARD_BAR = '[data-testid="whiteboard-status"], .zoom-actions, .layer-ui__wrapper__footer-left';
    // the notice itself is watched too: a long text makes it taller than the guess, and the gap beside a dialog depends on it.
    // The dock is as wide as its column: it tells when the box, of a fixed width, moves sideways.
    const WATCHED = `.composer-dock, [data-slot="composer"], [data-testid="chat-panel"], [data-slot="dialog-content"], [data-sonner-toast], ${BOARD_BAR}`;
    const measure = () => {
      frame = 0;
      // a box or panel that left the page is let go, or the observer would keep its whole view alive
      for (const el of seen) if (!el.isConnected) { resizes.unobserve(el); seen.delete(el); }
      // boxes and panels come and go with the views: watch each as it appears, and its size from then on
      for (const el of document.querySelectorAll(WATCHED)) if (!seen.has(el)) { seen.add(el); resizes.observe(el); }
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? r : null; };
      const all = (selector) => [...document.querySelectorAll(selector)].map(shown).filter(Boolean);
      const bars = all(BOARD_BAR);
      // the newest dialog is the last one in the page
      const dialog = all('[data-slot="dialog-content"]').pop() ?? null;
      const next = placeNotice({ w: innerWidth, h: innerHeight, boxes: all('[data-slot="composer"]'), barTop: bars.length ? Math.min(...bars.map((r) => r.top)) : null, dialog, toastH: all('[data-sonner-toast]')[0]?.height ?? TOAST_H, min });
      // no room for a tall notice at the right of the dialog, below it or above it: those wait until it closes
      holdNotices(Boolean(dialog) && innerWidth - dialog.right < TOAST_W + 2 * TOAST_GAP && innerHeight - dialog.bottom < TOAST_TALL + 8 && dialog.top < TOAST_TALL + 8);
      setPlace((old) => (old.bottom === next.bottom && old.right === next.right && old.width === next.width ? old : next));
    };
    function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
    // Only a box or a panel coming or going moves the notices (their size is the ResizeObserver's): an agent writing its
    // answer changes the page many times a second and must not cost a measure each time.
    const touches = (nodes) => { for (const n of nodes) if (n.nodeType === 1 && (n.matches(WATCHED) || n.querySelector(WATCHED))) return true; return false; };
    const mutations = new MutationObserver((list) => { if (list.some((m) => touches(m.addedNodes) || touches(m.removedNodes))) schedule(); });
    mutations.observe(document.body, { childList: true, subtree: true });
    addEventListener('resize', schedule);
    schedule();
    return () => { cancelAnimationFrame(frame); mutations.disconnect(); resizes.disconnect(); removeEventListener('resize', schedule); };
  }, [min]);
  return place;
}
