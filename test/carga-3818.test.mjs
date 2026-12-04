// 3.8.18: the loading screen (splash), the wordmark on the start screens and the saved look that boot.js puts back
// before the first paint.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { ROOT } from './helpers.mjs';

const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

// Runs public/boot.js against a minimal fake document and returns what it did to <html>.
function runBoot({ saved, systemDark = false, throwing = false }) {
  const attrs = {}; const classes = new Set(); const style = {};
  const root = { setAttribute: (k, v) => { attrs[k] = v; }, classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c), toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); } }, style };
  const timers = [];
  const ctx = {
    document: { documentElement: root, fonts: { load: () => Promise.resolve([]) } },
    localStorage: { getItem: () => { if (throwing) throw new Error('blocked'); return saved ?? null; } },
    matchMedia: () => ({ matches: systemDark }),
    getComputedStyle: () => ({ getPropertyValue: () => '"Outfit Variable", system-ui' }),
    setTimeout: (fn) => { timers.push(fn); return timers.length; },
    Promise, JSON
  };
  vm.runInNewContext(read('src/ui/public/boot.js'), ctx);
  return { attrs, classes, style };
}

test('boot.js restores the saved look and falls back to the system scheme without one', () => {
  const a = runBoot({ saved: JSON.stringify({ dark: true, attrs: { 'data-skin': 'orb', 'data-font': 'outfit-fija', 'data-motion': 'minima' } }) });
  assert.equal(a.attrs['data-skin'], 'orb');
  assert.equal(a.attrs['data-motion'], 'minima');
  assert.ok(a.classes.has('dark'));
  assert.equal(a.style.colorScheme, 'dark');
  const none = runBoot({ saved: null, systemDark: true });
  assert.deepEqual(none.attrs, {});
  assert.ok(none.classes.has('dark'));
  assert.ok(!runBoot({ saved: null, systemDark: false }).classes.has('dark'));
});

test('boot.js only reads known names and plain short values, and survives broken storage', () => {
  const evil = runBoot({ saved: JSON.stringify({ dark: 'yes', attrs: { 'data-skin': '"><img src=x onerror=1>', 'onload': 'x', 'data-font': 'a'.repeat(40), 'data-palette': 'rosa-2' } }) });
  assert.deepEqual(evil.attrs, { 'data-palette': 'rosa-2' });
  assert.ok(!evil.classes.has('dark'));
  assert.doesNotThrow(() => runBoot({ saved: '{not json' }));
  assert.doesNotThrow(() => runBoot({ throwing: true, systemDark: true }));
  assert.ok(runBoot({ throwing: true, systemDark: true }).classes.has('dark'));
  assert.ok(read('src/ui/public/boot.js').split('\n').length <= 40);
});

test('index.html loads boot.js first and carries the splash that React replaces', () => {
  const html = read('src/ui/index.html');
  assert.match(html, /<script src="\.\/boot\.js"><\/script>/);
  assert.ok(html.indexOf('boot.js') < html.indexOf('main.jsx'));
  assert.match(html, /<div id="root"><div class="splash" role="status" aria-busy="true" data-testid="splash">/);
  assert.match(html, /wordmark wordmark-lg[\s\S]*?ORB[\s\S]*?wordmark-dot[\s\S]*?>E</);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)/, 'the CSP forbids inline scripts');
});

test('the engine serves boot.js to the phone browser', () => {
  assert.match(read('src/engine/transport/remote.mjs'), /rel === 'index\.html' \|\| rel === 'boot\.js'/);
});

test('applyTheme saves the look boot.js reads, only once the appearance is applied', () => {
  const store = read('src/ui/lib/store.js');
  assert.match(store, /rememberLook\(dark\);/);
  assert.match(store, /if \(!data\.skin\) return;/);
  assert.match(store, /localStorage\.setItem\('orb\.boot'/);
  assert.match(read('src/ui/public/boot.js'), /getItem\('orb\.boot'\)/);
});

test('the splash: the wordmark only, a breathing dot, still with reduced motion, never in the way', () => {
  const css = read('src/ui/splash.css');
  const jsx = read('src/ui/components/splash.jsx');
  assert.match(jsx, /role="status" aria-busy="true" data-testid="splash"/);
  assert.doesNotMatch(jsx.slice(jsx.indexOf('export function Splash'), jsx.indexOf('export function StartStrip')), /useT|t\('/, 'no text: no language');
  assert.match(css, /\.splash \.wordmark-dot \{ animation: splash-breathe 1\.6s ease-in-out infinite; \}/);
  assert.match(css, /html\[data-motion="minima"\] \.splash \.wordmark-dot/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.splash \.wordmark-dot \{ animation: none; \} \}/);
  assert.match(css, /\.splash-ghost \{ pointer-events: none; animation: splash-out 180ms var\(--ease-out/);
  assert.match(jsx, /reducedMotion\(\)\) return;/, 'with reduced motion the splash is removed at once');
  assert.match(jsx, /setTimeout\(done, 400\)/, 'the fading copy never stays mounted');
});

test('the wordmark is one component used by the sidebar, the preview sidebar and the splash', () => {
  const wm = read('src/ui/components/wordmark.jsx');
  assert.match(wm, /role="img" aria-label=\{PRODUCT\.assistant\} data-testid=\{testId\}/);
  assert.match(read('src/ui/components/sidebar.jsx'), /name === PRODUCT\.assistant \? <Wordmark \/>/);
  assert.doesNotMatch(read('src/ui/components/sidebar.jsx'), /className="wordmark"/);
  assert.doesNotMatch(read('src/ui/main.jsx'), /className="wordmark"/);
});

test('every full-window start screen sits under the strip with the logo; the lazy ones wait behind the splash', () => {
  const main = read('src/ui/main.jsx');
  assert.match(main, /const strip = <StartStrip \/>;/);
  for (const phase of ['previous', 'setup', 'update', 'offline', 'stoppedDelete', 'uninstalling', 'core', 'master', 'layout', 'migration', 'error']) {
    assert.match(main, new RegExp(`phase === '${phase}'\\) return <>\\{strip\\}`), phase);
  }
  assert.match(main, /phase === 'unlock'\) return <><StartStrip above \/>/, 'the lock veil would blur the logo');
  assert.match(main, /phase === 'pair' && bridge\.link\) return <>\{strip\}/);
  assert.match(main, /phase === 'pair'\) return \(\s*<div className="brand-sky[\s\S]*?\{strip\}/);
  assert.equal((main.match(/<Suspense fallback=\{<Splash \/>\}>/g) ?? []).length, 4);
  const splash = read('src/ui/components/splash.jsx');
  assert.match(splash, /app-titlebar fixed inset-x-0 top-0 z-40 h-14/, 'the strip still moves the PC window');
  assert.match(read('src/ui/splash.css'), /\.start-logo \{[^}]*pointer-events: none;/);
  assert.match(read('src/ui/splash.css'), /env\(safe-area-inset-top/);
});

test('no hard-coded colours in the new components and stylesheet', () => {
  for (const f of ['src/ui/components/splash.jsx', 'src/ui/components/wordmark.jsx', 'src/ui/splash.css']) {
    assert.doesNotMatch(read(f), /#[0-9a-fA-F]{3,8}\b|rgb\(|oklch\(/, f);
  }
});
