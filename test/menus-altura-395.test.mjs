// Chat-bar menus must be bounded by the room Radix measures around the trigger and scroll, so the first option never leaves the window.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const read = (...p) => readFileSync(join(import.meta.dirname, '..', 'src', 'ui', ...p), 'utf8');

test('the permission popover is limited to the available height and scrolls', () => {
  const src = read('components', 'autonomy-switch.jsx');
  assert.match(src, /<PopoverContent[^>]*max-h-\[min\(36rem,var\(--radix-popover-content-available-height\)\)\][^>]*overflow-y-auto/);
});

test('the shared popover and dropdown primitives are height-bounded and scrollable', () => {
  const src = read('components', 'ui', 'overlay.jsx');
  assert.match(src, /orb-pop[^']*max-h-\(--radix-popover-content-available-height\)[^']*overflow-y-auto/);
  assert.match(src, /max-h-\(--radix-dropdown-menu-content-available-height\)[^']*overflow-y-auto/);
  assert.doesNotMatch(src, /avoidCollisions=\{false\}/);
});
