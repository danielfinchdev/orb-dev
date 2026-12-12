import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/ui/app.css');

const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const uiSources = walk(new URL('../src/ui', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')).filter((f) => /\.(jsx|js)$/.test(f));

test('motion: no transition-all anywhere in the UI', () => {
  for (const f of uiSources) assert.doesNotMatch(fs.readFileSync(f, 'utf8'), /transition-all/, f);
});

test('motion: the chat panel never exits with ease-in and honours the minimal setting', () => {
  const panel = css.split('\n').filter((l) => l.startsWith('.chat-panel[data-state'));
  assert.equal(panel.length, 2);
  for (const l of panel) assert.doesNotMatch(l, /ease-in|ease-out;/);
  assert.match(css, /\.chat-panel\[data-state="closed"\] \{ animation: chat-panel-out 160ms var\(--ease-out\) forwards;/);
  assert.match(css, /html\[data-motion="minima"\] \.chat-panel\[data-state\] \{ animation: none; \}/);
});

test('motion: tooltips pop without overshoot and skip the pop when opened instantly', () => {
  assert.match(css, /\.orb-tip \{[^\n]*animation: orb-tip-in 160ms var\(--ease-out\); \}/);
  assert.match(css, /\.orb-tip\[data-state="instant-open"\] \{ animation: none; \}/);
});

test('tooltips: a closing one never replays the pop, so two bubbles are never on screen together', () => {
  assert.match(css, /\.orb-tip\[data-state="closed"\] \{ animation: none; \}/);
});

test('menus: a viewport cap never lets a menu grow past the room it has in the window', () => {
  for (const f of uiSources) {
    for (const l of fs.readFileSync(f, 'utf8').split('\n').filter((x) => /DropdownMenuContent|BrainMenuContent/.test(x))) assert.doesNotMatch(l, /max-h-\[\d+d?vh\]/, f);
  }
  assert.equal(read('src/ui/components/brain-picker.jsx').match(/max-h-\[min\(\d+dvh,var\(--radix-dropdown-menu-content-available-height\)\)\]/g).length, 3);
});

test('motion: progress bars follow quickly and the games hover lift animates the real properties', () => {
  for (const f of ['views/tasks.jsx', 'components/live-tasks.jsx', 'components/update-card.jsx']) assert.match(read(`src/ui/${f}`), /transition-\[width\] duration-300 ease-out/, f);
  assert.match(read('src/ui/games/games.jsx'), /transition-\[background-color,translate\]/);
  assert.match(read('src/ui/games/chess.jsx'), /transition: 'translate 120ms[^']*scale 120ms/);
});

test('motion: games and smooth scrolls honour reduced motion and the minimal setting', () => {
  const helper = read('src/ui/lib/motion.js');
  assert.match(helper, /dataset\.motion === 'minima'/);
  assert.match(helper, /prefers-reduced-motion: reduce/);
  assert.match(read('src/ui/games/kit.js'), /reducedMotion/);
  for (const f of ['components/conversation/chat-notes.jsx', 'components/turn-changes.jsx']) {
    const src = read(`src/ui/${f}`);
    assert.doesNotMatch(src, /behavior: 'smooth'/, f);
    assert.match(src, /behavior: scrollBehavior\(\)/, f);
  }
});

test('motion: dialogs leave faster than they arrive and only decoration pauses with the window', () => {
  const overlay = read('src/ui/components/ui/overlay.jsx');
  assert.equal(overlay.match(/data-\[state=closed\]:duration-150/g).length, 2);
  assert.match(css, /html\.window-idle \.wordmark::after, html\.window-idle \.orb-ball > i \{ animation-play-state: paused; \}/);
  assert.match(read('src/ui/main.jsx'), /document\.addEventListener\('visibilitychange', idle\);\r?\nidle\(\);/, 'a window that opens in the background starts paused');
  // a spinner frozen in a window that is unfocused but in view would read as a hang
  assert.doesNotMatch(css, /html\.window-idle[^{]*animate-(?:spin|pulse)/);
});
