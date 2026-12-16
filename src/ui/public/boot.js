// Runs before the page paints (classic script, no dependencies). It puts back on <html> the look the last run ended with
// (store.js › applyTheme saves it in localStorage), so the loading screen has the right colours, theme and wordmark
// from the first frame. The saved value is only read as data: known names, short plain strings, never markup.
// Anything that goes wrong leaves the page exactly as if this file did not exist.
try {
  var root = document.documentElement;
  var NAMES = ['data-skin', 'data-palette', 'data-font', 'data-code-font', 'data-code-theme', 'data-motion', 'data-contrast'];
  var snap = null;
  try { snap = JSON.parse(localStorage.getItem('orb.boot')); } catch (e) { snap = null; }
  var dark = matchMedia('(prefers-color-scheme: dark)').matches;
  if (snap && typeof snap === 'object' && snap.attrs && typeof snap.attrs === 'object') {
    if (typeof snap.dark === 'boolean') dark = snap.dark;
    NAMES.forEach(function (n) {
      var v = snap.attrs[n];
      if (typeof v === 'string' && /^[a-z0-9-]{1,32}$/.test(v)) root.setAttribute(n, v);
    });
  }
  root.classList.toggle('dark', dark);
  root.style.colorScheme = dark ? 'dark' : 'light';
  // The title font of the wordmark: hold the letters back until it is loaded (or 1.5 s), so they never jump from a fallback face.
  root.classList.add('wm-wait');
  var show = function () { root.classList.remove('wm-wait'); };
  setTimeout(show, 1500);
  // polled, not tied to a frame: a hidden window paints none, and the stylesheet may still be on its way
  (function poll() {
    if (!root.classList.contains('wm-wait')) return;
    var title = getComputedStyle(root).getPropertyValue('--title');
    if (!title.trim()) return setTimeout(poll, 30);
    Promise.all(title.split(',').map(function (f) { return document.fonts.load('600 1em ' + f.trim()); })).then(show, show);
  })();
} catch (e) { document.documentElement.classList.remove('wm-wait'); }
