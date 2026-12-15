// A cd that fails (or is hidden behind `command`) must not hide the closed folder a command really runs in.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cdoculto-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(path.join(project, 'src'), { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(path.join(internal, 'datos'), { recursive: true });
const T = tmp.split(path.sep).join('/');
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;

test('3.8.17 hidden cd: a search or copy from a closed folder stays denied', () => {
  for (const cmd of ['cd ~; command cd nosuch; grep -r x .', 'cd ~; command cd nosuch; cp -r . /tmp/a', `cd ${T}/Orb; command cd nosuch; rg x`, `cd ${T}/Orb; command cd nosuch; cat core/x`]) {
    for (const p of ['auto', 'probar']) assert.equal(run(p, cmd), 'deny', `${p}: ${cmd}`);
  }
});
test('3.8.17 hidden cd: a plain cd and .. never read the parent that holds Orb data', () => {
  const near = path.join(tmp, 'cerca'); const core = path.join(near, 'core'); const proj = path.join(near, 'proj');
  fs.mkdirSync(path.join(core, 'datos'), { recursive: true }); fs.mkdirSync(path.join(proj, 'src'), { recursive: true }); fs.mkdirSync(path.join(proj, 'web'));
  for (const command of ['cd src && grep -r foo ..', 'cd src; rg foo ..', 'cd web && npm test && grep -rn x ..', 'pushd src && rg x .. && popd']) {
    for (const permission of ['auto', 'editar', 'probar']) {
      const v = decide({ permission, tool: 'Bash', kind: 'execute', command, cwd: proj, projectDir: proj, internalDir: core, lang: 'en' }).decision;
      assert.notEqual(v, 'deny', `${permission}: ${command}`);
    }
  }
  for (const command of ['command cd src; grep -r foo ..', 'cd ..; grep -r foo .']) {
    assert.equal(decide({ permission: 'auto', tool: 'Bash', kind: 'execute', command, cwd: proj, projectDir: proj, internalDir: core, lang: 'en' }).decision, 'deny', command);
  }
});
test('3.8.17 hidden cd: ordinary commands keep their verdict', () => {
  for (const cmd of ['cd src && grep -r x .', 'cd src; cat a', 'cd src && npm test', 'cd sub; cat a']) {
    assert.notEqual(run('auto', cmd), 'deny', cmd);
  }
});
