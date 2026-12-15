// The image window and the «agent is working» indicators are redesigned: every control, text and behaviour they have
// today (test ids, locale keys, source tokens listed in the fixture) must still be there afterwards.
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from './helpers.mjs';

const inv = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'imagen-trabajo-inventario.json'), 'utf8'));
// the redesign may move code into new files; they are listed here so the check reads all of them
const EXTRA = { image: ['src/ui/lib/image-zone.js', 'src/ui/components/image-zone.jsx'], working: ['src/ui/components/work-mark.jsx', 'src/ui/lib/work-mark.js'] };
const read = (area) => [...inv[area].files, ...EXTRA[area].filter((f) => fs.existsSync(path.join(ROOT, f)))].map((f) => fs.readFileSync(path.join(ROOT, f), 'utf8')).join('\n');
const lacking = (list = [], has) => list.filter((x) => !has(x));

for (const area of ['image', 'working']) {
  test(`${area}: every test id is still rendered`, () => {
    const src = read(area);
    assert.deepEqual(lacking(inv[area].testids, (id) => src.includes(`testid="${id}"`) || src.includes(`'${id}'`)), []);
  });
  test(`${area}: every text key is still used`, () => {
    const src = read(area);
    assert.deepEqual(lacking(inv[area].keys, (k) => src.includes(`'${k}'`)), []);
    assert.deepEqual(lacking(inv[area].keyPrefixes, (p) => src.includes(`\`${p}`)), []);
  });
  test(`${area}: the behaviours (source tokens) are still there`, () => {
    const src = read(area);
    assert.deepEqual(lacking(inv[area].tokens, (tk) => src.includes(tk)), []);
  });
}
