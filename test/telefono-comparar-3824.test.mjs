// 3.8.24 phone parity: a task that is an attempt of a comparison links to the read-only group view (choosing stays on the PC),
// and the phone says why a copy's website is not offered. A locale folder is found by the window without code.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import es from '../src/shared/locales/es/tasks.mjs';
import en from '../src/shared/locales/en/tasks.mjs';
import esCopy from '../src/shared/locales/es/copia.mjs';
import enCopy from '../src/shared/locales/en/copia.mjs';

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('the task detail shows the comparison note, and the group view only lets the PC decide', () => {
  assert.match(read('src/ui/views/tasks.jsx'), /<CompareOfTask task=\{t\}/);
  const view = read('src/ui/views/compare-view.jsx');
  assert.match(view, /export function CompareOfTask/);
  assert.match(view, /const owner = fullPc\(\)/);
  assert.match(view, /canChoose=\{owner && /);
  for (const dict of [es, en]) for (const k of ['tasks.compare.ofTask', 'tasks.compare.pcOnlyChoose']) assert.ok(dict[k], k);
});

test('the phone explains that the copy website is for the PC', () => {
  assert.match(read('src/ui/components/task-copy-web.jsx'), /copy\.pcOnlyWeb/);
  for (const dict of [esCopy, enCopy]) assert.ok(dict['copy.pcOnlyWeb']);
});

test('the window loads any locales/<code>.mjs and the config accepts every registered language', () => {
  assert.match(read('src/ui/lib/i18n.js'), /import\.meta\.glob\('\.\.\/\.\.\/shared\/locales\/\*\.mjs'\)/);
  assert.match(read('src/platform/config.mjs'), /Object\.keys\(LANGUAGES\)\.includes\(c\.language\)/);
});
