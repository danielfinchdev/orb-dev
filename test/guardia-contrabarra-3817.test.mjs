// Backslash paths in the guard (3.8.17): `cd\folder`, `C:\dir\cmd.exe` and the like must be read like their forward-slash twins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decide } from '../src/domain/security/guard.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

const project = 'C:\\orb-project\\proj';
const internal = 'C:\\Orb\\core';
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;

const DENY = [
  'C:\\Windows\\System32\\cmd.exe /c "cd \\Orb & type core"',
  'cd \\Orb && cd core && type orb.json',
  'cd\\Orb && type core/orb.json',
  'cd\\orb-project && type .env',
];
const ASK = [
  'cd\\Windows && del foo.txt',
  'cd\\ && node evil.js',
  'cd\\ && git commit -m x',
  'C:\\Windows\\System32\\cmd.exe /c del C:\\ext\\a.txt',
];

for (const tool of ['Bash', 'PowerShell']) {
  test(`3.8.17 backslash: the core folder and secrets stay denied (${tool})`, WIN_ONLY, () => {
    for (const c of DENY) for (const p of ['auto', 'editar']) assert.equal(run(p, c, tool), 'deny', `${p}: ${c}`);
  });
  test(`3.8.17 backslash: writes outside the project ask (${tool})`, () => {
    for (const c of ASK) for (const p of ['auto', 'editar']) assert.equal(run(p, c, tool), 'ask', `${p}: ${c}`);
  });
}
test('a rooted \\Orb uses the drive of the folder the command runs in, not the one Orb started from', WIN_ONLY, (t) => {
  t.mock.method(process, 'cwd', () => 'D:\\a\\orb-dev\\orb-dev');
  for (const tool of ['Bash', 'PowerShell']) for (const c of DENY) assert.equal(run('auto', c, tool), 'deny', `${tool}: ${c}`);
});
test('3.8.17 backslash: PowerShell by full path writing outside the project asks', () => {
  const c = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -Command Set-Content C:\\ext\\a.txt hi';
  for (const tool of ['Bash', 'PowerShell']) for (const p of ['auto', 'editar']) assert.equal(run(p, c, tool), 'ask', `${tool} ${p}`);
});
