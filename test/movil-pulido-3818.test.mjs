import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/ui/app.css');

test('phone: hover fills only apply where a mouse hovers', () => {
  assert.match(css, /@media \(hover: hover\) and \(pointer: fine\) \{\s*button\.notice-row:hover/);
  assert.match(read('src/ui/code.css'), /@media \(hover: hover\) and \(pointer: fine\) \{\s*\.code-line:hover/);
});

test('phone: coarse pointers get press feedback, contained overscroll and the composer inset', () => {
  assert.match(css, /\[role="option"\]\):not\(:disabled[^)]*\.press[^)]*\.mobile-tab\):active \{ opacity: 0\.7/);
  assert.match(css, /\[data-slot="menu-content"\]\) \{ overscroll-behavior-y: contain; \}/);
  assert.doesNotMatch(css, /\.overflow-y-auto[^{]*\{ overscroll-behavior/, 'small nested scrollers keep chaining to the page');
  assert.match(css, /\.mobile-shell \.composer-dock \{ padding-bottom: calc\(14px \+ env\(safe-area-inset-bottom/);
  assert.match(css, /html \{[^}]*text-size-adjust: 100%/);
});

test('phone: the served page carries a theme-color pair that follows the scheme', () => {
  const remote = read('src/engine/transport/remote.mjs');
  assert.match(remote, /media="\(prefers-color-scheme: light\)" content="#fcfcfc"/);
  assert.match(remote, /media="\(prefers-color-scheme: dark\)" content="#0e0e0e"/);
  assert.doesNotMatch(remote, /content="#5b6ee8"><meta name="mobile-web-app-capable/);
  assert.match(read('src/ui/lib/store.js'), /if \(bridge\.mobile\) syncThemeColor\(dark\)/);
});
