import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const css = read('src/ui/app.css');
const overlay = read('src/ui/components/ui/overlay.jsx');
const primitives = read('src/ui/components/ui/primitives.jsx');
const basic = read('src/ui/components/ui/basic.jsx');

test('details: small controls press like a Button and wide rows do not', () => {
  const rule = css.split('\n').find((l) => /:is\(\[data-slot="tabs-trigger"\]/.test(l));
  assert.ok(rule, 'press rule for small controls');
  assert.match(rule, /\[data-slot="segmented"\] > button/);
  assert.match(rule, /\[data-slot="select-trigger"\]/);
  assert.match(rule, /\.side-foot-icon/);
  assert.match(rule, /scale\(0\.96\)/);
  assert.doesNotMatch(rule, /nav-row|list-row|lrow|inbox/);
  assert.match(css, /\.side-foot-icon \{[^\n]*transform 100ms var\(--ease-out\)/);
  assert.match(primitives, /transition-\[color,background-color,box-shadow,transform\]/);
  assert.match(overlay, /transition-\[background-color,border-color,transform\]/);
});

test('details: .press has its own eased transition', () => {
  assert.match(css, /^ {2}\.press \{ transition-property: transform,[^\n]*transition-duration: 160ms; transition-timing-function: var\(--ease-out\); \}$/m);
});

test('details: the tooltip provider is tuned once', () => {
  assert.match(read('src/ui/main.jsx'), /<TooltipProvider delayDuration=\{300\} skipDelayDuration=\{600\} disableHoverableContent>/);
});

test('details: busy buttons keep their label mounted so the width is stable', () => {
  assert.match(basic, /export function BusyLabel[\s\S]*?<span className=\{busy \? 'invisible' : undefined\}>\{children\}<\/span>[\s\S]*?aria-hidden="true"/);
  for (const f of ['components/dialogs.jsx', 'main.jsx', 'views/core-missing.jsx', 'views/activity.jsx']) assert.match(read(`src/ui/${f}`), /<BusyLabel busy=\{/, f);
  assert.doesNotMatch(read('src/ui/components/dialogs.jsx'), /\{busy \? <LoaderCircle className="animate-spin" \/> : null\}\{d\.ok\}/);
});

test('details: select closes with the matching zoom, the switch uses the app curve, the collapsible fades in', () => {
  assert.match(overlay, /data-\[state=closed\]:zoom-out-95 origin-\(--radix-select-content/);
  assert.match(overlay, /duration-200 ease-\(--ease-out\) data-\[state=unchecked\]:translate-x-0/);
  assert.match(overlay, /function CollapsibleContent[\s\S]*?data-\[state=open\]:animate-in data-\[state=open\]:fade-in-0 data-\[state=open\]:duration-150/);
});

test('details: the focus ring does not fade in from the text colour on rows and the dialog close', () => {
  assert.doesNotMatch(primitives, /transition-colors/);
  assert.match(primitives, /transition-\[color,background-color\] outline-none/);
  assert.match(overlay, /data-slot="dialog-close"[^\n]*transition-\[color,background-color\]/);
});

test('details: the usage bar eases its width, the spinner is faster, short texts balance', () => {
  assert.match(read('src/ui/components/usage-bits.jsx'), /transition-\[width\] duration-300 ease-out/);
  assert.match(read('src/ui/tokens.css'), /@theme \{\s*--animate-spin: spin 700ms linear infinite;/);
  assert.match(overlay, /DialogTitle[^\n]*text-balance/);
  assert.match(overlay, /DialogDescription[^\n]*text-pretty/);
  assert.match(basic, /font-semibold text-balance">\{title\}/);
  assert.match(basic, /text-control text-pretty">\{children\}/);
});
