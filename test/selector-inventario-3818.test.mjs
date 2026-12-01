// What the model selector and the model guide offer today must not disappear when they are redesigned: the test ids,
// the texts (locale keys) and the behaviours (read as source tokens) listed in the fixture are all still there.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from './helpers.mjs';

const inv = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'selector-modelos-inventario.json'), 'utf8'));
// the selector may be split into more files; they are listed here so the check reads all of them
const extra = ['src/ui/components/brain-search.jsx'].filter((f) => fs.existsSync(path.join(ROOT, f)));
const src = [...inv.files, ...extra].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
const lacking = (list, has) => list.filter((x) => !has(x));

test('every test id of the selector and the guide is still rendered', () => {
  assert.deepEqual(lacking(inv.testids, (id) => src.includes(`data-testid="${id}"`)), []);
  assert.deepEqual(lacking(inv.testidPrefixes, (p) => src.includes(`data-testid={\`${p}`)), []);
});

test('every text key and key family is still used', () => {
  assert.deepEqual(lacking(inv.keys, (k) => src.includes(`'${k}'`)), []);
  assert.deepEqual(lacking(inv.keyPrefixes, (p) => src.includes(`\`${p}\${`)), []);
});

test('the behaviours are still there: favourites, recommended, accounts with usage and limits, automatic account, default, heavy flame, hidden help, reasoning menu', () => {
  assert.deepEqual(lacking(inv.tokens, (tk) => src.includes(tk)), []);
});
