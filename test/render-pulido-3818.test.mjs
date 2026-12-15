import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const schedules = read('src/ui/views/schedules.jsx');
const inbox = read('src/ui/views/orb/inbox.jsx');
const meter = read('src/ui/components/conversation/context-meter.jsx');
const projectPage = read('src/ui/views/project-page.jsx');

test('render: a schedule title without spaces wraps and the controls keep their size', () => {
  assert.match(schedules, /<span className="min-w-0 font-medium wrap-anywhere">\{s\.title\}<\/span>/);
  assert.match(schedules, /<div className="flex shrink-0 items-center gap-2">\s*\n\s*\{!s\.approved/);
});

test('render: the phone new-chat button sits inside the list, above whatever is stacked under it', () => {
  const fab = inbox.split('\n').find((l) => l.includes('data-testid="chats-new"') && l.includes('<button'));
  assert.ok(fab);
  assert.match(fab, /\babsolute right-4 bottom-4\b/);
  assert.doesNotMatch(fab, /\bfixed\b|84px/);
  assert.match(inbox, /cn\('relative flex min-h-0 flex-1 flex-col', page && 'bg-background'\)\} data-testid="orb-inbox"/);
});

test('render: the context meter never wraps its percentage', () => {
  assert.match(meter, /tabular-nums whitespace-nowrap shrink-0/);
});

test('render: the project branch chip truncates with its full name as title', () => {
  assert.match(projectPage, /<code className=\{cn\(code, 'max-w-full truncate'\)\} title=\{info\.branch\}>\{info\.branch\}<\/code>/);
});

test('render: the card layout of a project keeps a long branch name inside the card', () => {
  const projects = read('src/ui/views/projects.jsx');
  assert.match(projects, /<dd className="min-w-0 font-mono text-xs break-all">\{info\.branch\}<\/dd>/);
  // the badge is inline-flex, so the ellipsis has to live on an inner span
  assert.match(projects, /className="max-w-full min-w-0 font-mono font-normal" title=\{b\}><span className="truncate">\{b\}<\/span><\/Badge>/);
});

const css = read('src/ui/app.css');
const tabs = read('src/ui/components/mobile-tabs.jsx');
const digest = read('src/ui/components/day-digest.jsx');
const main = read('src/ui/main.jsx');

test('shift: phone rows reserve their real height before they are drawn', () => {
  assert.match(css, /@media \(max-width: 767px\) \{ \.lazy-row \{ contain-intrinsic-size: auto 66px; \} \}/);
});

test('shift: the context meter keeps a stable width for 1 to 3 digits', () => {
  assert.match(meter, /<span className="min-w-\[4\.5ch\] text-right">\{pct\} %<\/span>/);
});

test('shift: the tab badge has its pill width from the first paint', () => {
  assert.match(tabs, /min-w-5 rounded-full px-1 text-center/);
});

test('shift: the day digest is requested with the startup data and seeds the card', () => {
  assert.match(main, /await Promise\.all\(\[refresh\(\), prefetchDigest\(\)\]\)/);
  assert.match(digest, /useState\(known\)/);
  assert.match(digest, /Promise\.race\(\[asked, new Promise/);
  assert.match(digest, /const close = \(\) => \{ known = null;/);
  assert.match(digest, /ask\(\)\.then\(\(r\) => \{ if \(r\) known = r; if \(live && r\) setD\(r\);/);
});
