import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { cursorRules } from '../src/agents/cursor.mjs';

const core = path.join(os.tmpdir(), 'Orb', 'core');

test('Cursor refuses shell commands naming Orb\'s core in every mode, «total» included', () => {
  for (const mode of ['leer', 'probar', 'editar', 'auto', 'preguntar', 'total']) {
    const rules = cursorRules(mode, core);
    for (const p of [core, core.replace(/\\/g, '/'), core.toLowerCase(), core.replace(/\\/g, '/').toLowerCase()]) {
      assert.ok(rules.includes(`Shell(*${p}*)`), `${mode}: ${p}`);
    }
  }
});

test('Cursor refuses shell commands naming Orb\'s own data under «total»', () => {
  const orbOwn = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'dev.orb.app');
  const rules = cursorRules('total', core);
  assert.ok(rules.includes(`Shell(*${orbOwn}*)`));
  assert.ok(rules.includes(`Shell(*${orbOwn.replace(/\\/g, '/')}*)`));
});

test('Cursor also refuses the distinctive last names of Orb\'s own folders', () => {
  const rules = cursorRules('total', core);
  for (const r of ['Shell(*dev.orb.app*)', 'Shell(*Orb.dev*)', 'Shell(*orb.dev*)', 'Shell(*orb-voz*)', 'Shell(*Orb\\core*)', 'Shell(*Orb/core*)', 'Shell(*orb\\core*)', 'Shell(*orb/core*)']) {
    assert.ok(rules.includes(r), r);
  }
  // a generic last name alone would catch unrelated commands
  assert.ok(!rules.includes('Shell(*core*)'));
  assert.ok(!rules.includes('Shell(*Handy*)'));
});
