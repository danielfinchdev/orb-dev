// 3.9.1: the fast part of the accessibility pass. The browser part (axe-core over the real desktop UI: npm run test:a11y,
// test/accesibilidad-391.e2e.mjs) is not run by `npm test`; this keeps what it fixed from coming back and checks the
// pass itself is wired (dependency, script, report helpers, no telemetry).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { AXE_TAGS, BLOCKING, blocking, summarize } from './fixtures/a11y-axe.mjs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

// OKLCH → linear sRGB (Björn Ottosson), then WCAG relative luminance (same maths as test/contraste-alto.test.mjs).
function lum(value) {
  const [L, C, h = 0] = value.match(/oklch\(([\d.]+) ([\d.]+)(?: ([\d.]+))?\)/).slice(1).map(Number);
  const a = C * Math.cos((h * Math.PI) / 180), b = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3, m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3, s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const [r, g, bl] = [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s].map((v) => Math.min(1, Math.max(0, v)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
}
const ratio = (x, y) => { const [p, q] = [lum(x), lum(y)]; return (Math.max(p, q) + 0.05) / (Math.min(p, q) + 0.05); };

test('the pass is wired: axe-core as a dev dependency, a script, WCAG 2.2 AA rules', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.ok(pkg.devDependencies['axe-core'], 'axe-core is a devDependency');
  assert.equal(pkg.dependencies?.['axe-core'], undefined, 'and never ships with the app');
  assert.equal(pkg.scripts['test:a11y'], 'node test/accesibilidad-391.e2e.mjs');
  assert.ok(fs.existsSync(new URL('./accesibilidad-391.e2e.mjs', import.meta.url)));
  for (const tag of ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']) assert.ok(AXE_TAGS.includes(tag), tag);
  assert.deepEqual([...BLOCKING].sort(), ['critical', 'serious']);
});

test('report helpers keep only serious and critical violations as blocking', () => {
  const v = (id, impact) => ({ id, impact, help: id, nodes: [{ target: '#x', html: '<b>', why: 'why' }] });
  const results = [{ view: 'chat', mode: 'light', violations: [v('a', 'minor'), v('b', 'serious')] }, { view: 'tasks', mode: 'dark', violations: [v('c', 'critical'), v('d', 'moderate')] }];
  assert.deepEqual(blocking(results).map((x) => [x.view, x.id]), [['chat', 'b'], ['tasks', 'c']]);
  const text = summarize(results).text;
  assert.match(text, /chat\s+1 violation/);
  assert.ok(!/\ba: /.test(text), 'still matches /\ba: /');
  assert.match(summarize(results, { all: true }).text, /\[minor\] a/);
  assert.equal(summarize([{ view: 'x', mode: 'light', violations: [] }]).blocking, 0);
});

test('text tokens of the default theme reach 4.5:1 on the surfaces they sit on, light and dark', () => {
  const css = strip(read('src/ui/tokens.css'));
  const block = (sel) => { const m = css.match(new RegExp(`${sel}\\s*\\{([^{}]*)\\}`)); assert.ok(m, sel); return Object.fromEntries([...m[1].matchAll(/--([\w-]+):\s*(oklch\([^)]*\))/g)].map((d) => [d[1], d[2]])); };
  const pairs = [['muted-foreground', 'background'], ['muted-foreground', 'muted'], ['muted-foreground', 'secondary'], ['muted-foreground', 'accent'],
    ['faint-foreground', 'background'], ['faint-foreground', 'muted'], ['faint-foreground', 'secondary'], ['faint-foreground', 'accent'],
    ['primary-text', 'primary-soft'], ['success', 'success-soft'], ['warning-ink', 'warning-soft'], ['destructive', 'destructive-soft'], ['info', 'background']];
  for (const [name, vars] of [['light', block(':root')], ['dark', { ...block(':root'), ...block('\\.dark') }]]) {
    for (const [f, b] of pairs) assert.ok(ratio(vars[f], vars[b]) >= 4.5, `${name}: ${f} on ${b} = ${ratio(vars[f], vars[b]).toFixed(2)}`);
  }
});

test('ARIA slips axe found stay fixed in the shared components', () => {
  const primitives = read('src/ui/components/ui/primitives.jsx');
  const row = primitives.slice(primitives.indexOf('export function ListRow'), primitives.indexOf('export function ListCard'));
  assert.doesNotMatch(row, /aria-selected/, 'a plain button or div cannot carry aria-selected: aria-current says «the open one»');
  assert.match(row, /aria-current/);
  // Orb's tabs never render a TabsContent, so the trigger must not point at a panel that is not there
  assert.match(read('src/ui/components/ui/overlay.jsx'), /Trigger data-slot="tabs-trigger" aria-controls=\{undefined\}/);
  assert.equal(/TabsContent/.test(fs.readdirSync(new URL('../src/ui/views', import.meta.url)).map((f) => (f.endsWith('.jsx') ? read(`src/ui/views/${f}`) : '')).join('')), false, 'no view renders a TabsContent (else keep the aria-controls)');
  // a control named by an aria-label must keep its visible words in the name (WCAG 2.5.3): these say it with hidden text instead
  assert.ok(!/data-testid="bar-clock" aria-label=/.test(read('src/ui/components/bar-clock.jsx')), 'still matches /data-testid="bar-clock" aria-label=/');
  assert.ok(!/aria-label=\{t\('brain\.title'\)\}/.test(read('src/ui/components/brain-picker.jsx')), 'still matches /aria-label=\{t\(brain\.title\)\}/');
  // a tablist holds tabs only
  assert.ok(!/<span className="flex-1" \/>\s*<Button onClick=\{\(\) => chatHereFlow/.test(read('src/ui/views/project-page.jsx')), 'still matches /<span className="flex-1" \/>\s*<Button onClick=\{');
});

test('the accessibility pass adds no telemetry or network call of its own', () => {
  for (const f of ['test/accesibilidad-391.e2e.mjs', 'test/fixtures/a11y-axe.mjs']) assert.doesNotMatch(read(f), /https?:\/\/(?!127\.0\.0\.1|x['"`])/, f);
});
