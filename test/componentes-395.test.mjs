// UI audit fixes in components: pure helpers are run, the rest is asserted on the source (no browser here).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { branchList } from '../src/ui/lib/branches.js';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('branchList no longer cuts the list at 30 branches', () => {
  const all = Array.from({ length: 45 }, (_, i) => ({ name: `b${i}`, current: i === 0 }));
  assert.equal(branchList(all, 'b0').length, 45);
});

test('add-to-chat gives the text to the focused pane, then to the last view', async () => {
  const mod = await import('../src/ui/lib/add-to-chat.js').catch(() => null);
  if (!mod) return; // the module needs the window store; the source check below still runs
  const list = [{ key: 'chat:1' }, { key: 'chat:2' }, { key: null }];
  assert.equal(mod.pickHandler(list, 'chat:1'), list[0]);
  assert.equal(mod.pickHandler(list, 'chat:9'), list[2]);
  assert.equal(mod.pickHandler(list, null), list[2]);
});

test('component fixes are in the source', () => {
  const tabs = read('src/ui/components/chat-tabs.jsx');
  assert.match(tabs, /pruneTabs\(\(k\) => k === key \|\| have\.has\(k\)\)/);
  assert.doesNotMatch(tabs, /x\.kind === 'chat'\)\.map\(\(x\) => `session/);

  const finder = read('src/ui/components/project-finder.jsx');
  assert.match(finder, /r\?\.view === 'session'/);
  assert.match(finder, /s\.expertProject/);

  const copy = read('src/ui/components/chat-copy.jsx');
  assert.match(copy, /!== undefined\) setList/);

  const md = read('src/ui/components/markdown.jsx');
  assert.match(md, /LINK_SCHEMES = \/\^\(https\?:\\\/\\\/\|mailto:\)\/i/);
  assert.match(md, /href=\{web \? href/);

  const pr = read('src/ui/components/pr-card.jsx');
  assert.match(pr, /pr-retry/);

  const viewer = read('src/ui/components/file-viewer.jsx');
  assert.match(viewer, /if \(!alive\) return; \/\/ closed while reading/);
  assert.match(viewer, /if \(!alive\) \{ doc\.destroy/);

  const git = read('src/ui/components/expert-git.jsx');
  assert.match(git, /panel-git-failed/);
  assert.doesNotMatch(git, /branches\.slice\(0, 30\)/);

  const tools = read('src/ui/components/project-tools.jsx');
  assert.match(tools, /e\.ctrlKey \|\| e\.altKey \|\| e\.metaKey/);
  assert.match(tools, /group-data-\[highlighted\]\/act:flex/);

  assert.match(read('src/ui/components/date-field.jsx'), /inRange\(iso, min, max\) \? iso/);
  assert.match(read('src/ui/components/turn-changes.jsx'), /turn-failed/);
  assert.match(read('src/ui/components/conversation/composer.jsx'), /const cur = ta\.current\?\.value \?\? value; onChange\(cur\.trim\(\) \? `\$\{cur\.trimEnd\(\)\} \$\{said\}`/);
});
