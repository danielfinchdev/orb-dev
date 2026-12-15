// html.window-idle: nobody is looking at the window's decoration (it is hidden, another window is in use, or it has not
// been touched for a minute). The moving backdrop (lib/shaders.js) and the endless small animations (app.css) stand still
// meanwhile: drawing them costs over a third of a processor core, also with nothing happening.
export const UNTOUCHED_MS = 60_000;
const TOUCHES = ['pointermove', 'pointerdown', 'keydown', 'wheel', 'touchstart'];

export function pauseDecoration({ win = window, doc = document, after = UNTOUCHED_MS, now = () => performance.now() } = {}) {
  let touched = now(); let untouched = false; let timer = 0;
  const update = () => doc.documentElement.classList.toggle('window-idle', doc.hidden || !doc.hasFocus() || untouched);
  // One timer that looks at when the last touch was: moving the pointer only writes down the time.
  const look = () => {
    const left = after - (now() - touched);
    if (left > 0) { timer = setTimeout(look, left); return; }
    timer = 0; untouched = true; update();
  };
  let at = '';
  const touch = (e) => {
    // Chromium repeats the last move when something changes under a pointer that is still.
    if (e?.type === 'pointermove') { const here = `${e.screenX},${e.screenY}`; if (here === at) return; at = here; }
    touched = now();
    if (!timer) timer = setTimeout(look, after);
    if (untouched) { untouched = false; update(); }
  };
  const focus = () => { touch(); update(); };
  win.addEventListener('blur', update); win.addEventListener('focus', focus); doc.addEventListener('visibilitychange', update);
  for (const name of TOUCHES) win.addEventListener(name, touch, { passive: true, capture: true });
  touch(); update(); // a window that opens behind another one starts paused
}
