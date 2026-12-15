// A word that starts with a slash (3.8.17): for rm, rmdir, mv and cp under Bash it is a path (rm -rf /tmp, rm -rf "$D/a" /c),
// not a switch; under PowerShell and for the Windows tools it stays a switch (Remove-Item /x, xcopy a b /E).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-barra-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(project, { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(internal, { recursive: true });
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;

test('3.8.17 slash word: under Bash it is a path for rm, rmdir, mv and cp', WIN_ONLY, () => {
  for (const cmd of ['rm -rf /tmp', 'rm -rf "$D/a" /c', 'rm -rf /c', 'rm -r /outside-orb-barra', 'rmdir /outside-orb-barra', 'mv a /outside-orb-barra', 'cp a /outside-orb-barra', 'cp -r src /outside-orb-barra']) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'ask', `${p}: ${cmd}`);
  }
});
test('3.8.17 slash word: PowerShell and the Windows tools keep reading it as a switch', () => {
  for (const [cmd, tool] of [['Remove-Item /x', 'PowerShell'], ['cp a /x', 'PowerShell'], ['xcopy a b /E', 'PowerShell'], ['xcopy a b /E', 'Bash'], ['del /x', 'Bash']]) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd, tool), 'allow', `${p}: ${cmd}`);
  }
});
test('3.8.17 slash word: paths inside the project and plain relative ones still pass', () => {
  for (const cmd of ['rm -rf dist/a', 'rm -f a.txt', 'cp a b', 'mv a b', `rm -f ${project.split(path.sep).join('/')}/x`, 'rmdir old']) assert.equal(run('auto', cmd), 'allow', cmd);
});
