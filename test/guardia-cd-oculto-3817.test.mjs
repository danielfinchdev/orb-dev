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
test('3.8.17 hidden cd: ordinary commands keep their verdict', () => {
  for (const cmd of ['cd src && grep -r x .', 'cd src; cat a', 'cd src && npm test', 'cd sub; cat a']) {
    assert.notEqual(run('auto', cmd), 'deny', cmd);
  }
});
