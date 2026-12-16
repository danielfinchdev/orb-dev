// 3.8.24: the high-contrast theme keeps its promised ratios (text >= 7:1, borders and focus ring >= 4.5:1) and is wired in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { CONTRASTS, APPEARANCE_DEFAULTS } from '../src/shared/appearance.mjs';
import es from '../src/shared/locales/es/settings.mjs';
import en from '../src/shared/locales/en/settings.mjs';
import esApp from '../src/shared/locales/es/app.mjs';
import enApp from '../src/shared/locales/en/app.mjs';

const css = fs.readFileSync(new URL('../src/ui/themes/contrast.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// OKLCH → linear sRGB (Björn Ottosson), then WCAG relative luminance.
function lum(value) {
  const [L, C, h = 0] = value.match(/oklch\(([\d.]+) ([\d.]+)(?: ([\d.]+))?\)/).slice(1).map(Number);
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const [r, g, bl] = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((v) => Math.min(1, Math.max(0, v)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
const ratio = (x, y) => { const [p, q] = [lum(x), lum(y)]; return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05); };
const blocks = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, sel, body]) => ({ sel: sel.trim(), vars: Object.fromEntries([...body.matchAll(/--([\w-]+):\s*(oklch\([^)]*\))/g)].map((d) => [d[1], d[2]])) })).filter((b) => b.vars.background);

test('high contrast: light and dark both exist and every text pair is >= 7:1', () => {
  assert.equal(blocks.length, 2);
  assert.ok(blocks[0].sel.includes('data-contrast="alto"') && blocks[1].sel.startsWith('html.dark'));
  const text = [['foreground', 'background'], ['card-foreground', 'card'], ['muted-foreground', 'background'], ['muted-foreground', 'muted'], ['muted-foreground', 'sidebar'], ['muted-foreground', 'accent'], ['faint-foreground', 'background'], ['faint-foreground', 'muted'], ['primary-text', 'background'], ['primary-text', 'primary-soft'], ['primary-foreground', 'primary'], ['destructive', 'background'], ['success', 'background'], ['warning-ink', 'warning-soft'], ['info', 'background'], ['foreground', 'bubble'], ['destructive', 'destructive-soft'], ['success', 'success-soft'], ['foreground', 'accent']];
  for (const { sel, vars } of blocks) {
    for (const [f, b] of text) assert.ok(ratio(vars[f], vars[b]) >= 7, `${sel}: ${f} on ${b} = ${ratio(vars[f], vars[b]).toFixed(2)}`);
    for (const [f, b] of [['border', 'background'], ['border', 'card'], ['input', 'background'], ['ring', 'background'], ['ring', 'card']]) assert.ok(ratio(vars[f], vars[b]) >= 4.5, `${sel}: ${f} on ${b}`);
  }
});

test('high contrast is wired: setting, labels in both languages, boot restore, stylesheet import', () => {
  assert.ok(CONTRASTS.includes('alto') && CONTRASTS.includes('normal'));
  assert.equal(APPEARANCE_DEFAULTS.contrast, 'normal'); // «normal» is the automatic one: it follows prefers-contrast
  for (const dict of [es, en]) for (const id of ['normal', 'alto', 'suave']) assert.ok(dict[`appearance.contrast.${id}`], id);
  for (const dict of [esApp, enApp]) assert.ok(dict['app.skip']);
  const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../src/ui/themes.css'), /themes\/contrast\.css/);
  assert.match(read('../src/ui/public/boot.js'), /data-contrast/);
  assert.match(read('../src/ui/lib/store.js'), /prefers-contrast: more/);
});
