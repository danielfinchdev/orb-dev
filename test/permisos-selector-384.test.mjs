// The permission selector is one combobox with a listbox; values and test ids stay as the callers and e2e use them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const src = readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'components', 'autonomy-switch.jsx'), 'utf8');

test('one combobox labelled with the mode opens a listbox of options', () => {
  assert.match(src, /role="combobox"/);
  assert.match(src, /aria-label=\{t\('mode\.button', \{ name \}\)\}/);
  assert.match(src, /role="listbox"/);
  assert.match(src, /role="option" aria-selected=\{on\}/);
});

test('keeps the test ids and the current mode', () => {
  assert.match(src, /data-testid=\{testid\} data-mode=\{value\}/);
  assert.match(src, /data-testid=\{`\$\{testid\}-\$\{o\.value\}`\}/);
  assert.match(src, /\$\{testid\}-more/);
});

test('lists every level with an icon and a description', () => {
  const icons = src.slice(src.indexOf('const ICON = {'), src.indexOf('};', src.indexOf('const ICON = {')));
  for (const level of ['auto', 'editar', 'leer', 'probar', 'preguntar', 'plan', 'total']) assert.match(icons, new RegExp(`\\b${level}: [A-Z]\\w+`), level);
  assert.match(src, /t\(`mode\.l1\.\$\{o\.value\}`\)/, 'what the mode does');
  assert.match(src, /withAgent\(o\.value, agent\)/, 'and what it does with this chat\'s agent');
});

test('Cursor cannot take the two modes that ask: they are listed switched off, with the reason, and cannot be picked', () => {
  assert.match(src, /unavailable = \(mode, agent\) => agent === 'cursor' && \(mode === 'editar' \|\| mode === 'preguntar'\)/);
  assert.match(src, /aria-disabled=\{off \|\| undefined\}/);
  assert.match(src, /off \? t\('mode\.cursorWhy'\)/);
  assert.match(src, /const pick = \(v\) => \{ if \(unavailable\(v, agent\)\) return;/);
});

test('«Omitir permisos» sits apart from the four modes, and the phone is told it is only for the PC', () => {
  assert.match(src, /const skip = more\.find\(\(o\) => o\.value === 'total'\) \?\? null;/);
  assert.match(src, /\{skip \? rule : null\}\s*\{skip \? option\(skip, first\.length\) : null\}/);
  assert.match(src, /t\('mode\.needsPassword'\)/);
  assert.match(src, /bridge\.mobile && !skip && main\.length > 2 \? <p[^>]*>\{t\('mode\.onlyPc'\)\}/);
});

test('the callers keep the phone rule and the full-access flow', () => {
  const session = readFileSync(join(import.meta.dirname, '..', 'src', 'ui', 'views', 'session.jsx'), 'utf8');
  assert.match(session, /disabled=\{bridge\.mobile && s\.permission === 'total'\}/);
  assert.match(session, /\.\.\.\(bridge\.mobile \? \[\] : \[\{ value: 'total', label: PERMISSION\.total \}\]\)/, 'never offered on the phone');
  assert.match(session, /<AutonomySwitch value=\{s\.permission\} agent=\{s\.agent\} testid="session-permission"/, 'the same menu with and without a project');
  assert.doesNotMatch(session, /s\.project \? <AutonomySwitch/);
  assert.match(session, /unlockCore\('fullAccess', \{ request: \{ method: 'sessions\.grantTotal'/);
});
