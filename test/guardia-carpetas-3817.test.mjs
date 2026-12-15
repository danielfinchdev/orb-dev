// Relative write targets after a directory change (3.8.17): a target is judged from the folder the command starts in and
// from each folder a cd may have left it in, since a cd can fail. One that follows a cd that cannot be placed asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';
import { workDirs } from '../src/domain/security/guard/shell-text.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-carpetas-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(path.join(project, 'sub'), { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(internal, { recursive: true });
const P = project.split(path.sep).join('/');
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;
const OUT = '/outside-orb-carpetas';
const WOUT = 'C:\\outside-orb-carpetas';

const ASK = [
  `cd ${OUT}; cat a > b`, `cd ${OUT} && echo x >> b`, `cd ${OUT}; echo a &> b`, `cd ${OUT}; cd ${P}; echo a > b`, `pushd ${OUT}; echo a > b; popd`,
  `(cd ${OUT} && echo a > b)`, `cd ${OUT} || true; echo a > b`,
  // a cd that cannot be placed
  'cd $X; echo y > b', 'cd - ; echo y > b', 'cd $OLDPWD && echo y > b', 'command cd /x; echo y > b', 'builtin cd /x; echo y > b', 'cd "$(echo /x)" && echo y > b', 'cd `echo /x` && echo y > b',
];
for (const cmd of ASK) {
  test(`3.8.17 folders: relative redirect after a cd asks: ${cmd}`, () => {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'ask', `${p}: ${cmd}`);
  });
}
test('3.8.17 folders: PowerShell Set-Location then a relative write asks', () => {
  for (const cmd of [`Set-Location ${WOUT}; Set-Content b x`, `Push-Location ${WOUT}; "x" > b`, `sl ${WOUT}; Out-File b`, 'Set-Location $env:NOPE; Set-Content b x']) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd, 'PowerShell'), 'ask', `${p}: ${cmd}`);
  }
});
test('3.8.17 folders: a read-only task asks for a build folder that is outside from the folder it may be in', () => {
  for (const cmd of [`cd ${OUT} && echo x > build/x`, `cd ${OUT}; echo x > dist/x`, 'cd $X; echo x > dist/x']) assert.equal(run('probar', cmd), 'ask', cmd);
});

const PASS = [
  'cd src && echo x > a.txt', 'cd sub; npm test > out.log', '(cd sub && make > log)', 'cd build && cd .. && echo > x', 'cd sub && cd .. && echo y > z',
  `cd ${P} && cat > f.mjs <<'EOF'\nconsole.log(1)\nEOF`, `cd ${OUT} && cd ${P} && echo a > b`, `cd ${OUT} && grep x a | head`, `cd ${OUT} && grep x a > /dev/null`,
  'cd "$(git rev-parse --show-toplevel)" && ls', 'cd "$(git rev-parse --show-toplevel)" && grep x a | head', 'cd sub && echo a > x.txt && cd .. && echo b > y.txt',
];
for (const cmd of PASS) {
  test(`3.8.17 folders: common shapes keep passing: ${cmd.split('\n')[0]}`, () => {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'allow', `${p}: ${cmd}`);
  });
}
test('3.8.17 folders: a read-only task still lets a build folder be written from inside', () => {
  for (const cmd of ['cd sub && npm run build > dist/out.log', 'cd build && cd .. && echo x > dist/x']) assert.equal(run('probar', cmd), 'allow', cmd);
});

test('3.8.17 folders: workDirs lists every folder a part may run in; && keeps only the folder that worked', () => {
  const at = (command) => workDirs(command, project).find((p) => p.words[0] === 'echo');
  assert.deepEqual(at('cd sub; echo').alts.map((d) => path.basename(d)), ['proj', 'sub']);
  assert.deepEqual(at('cd sub && echo').alts.map((d) => path.basename(d)), ['proj', 'sub']);
  assert.equal(at('cd sub && cd .. && echo').alts.length, 1);
  assert.equal(at('cd sub; cd ..; echo').alts.length, 3);
  assert.equal(at('cd sub; echo').unknown, false);
  assert.equal(at('cd $X; echo').unknown, true);
  assert.equal(at(`cd $X && cd ${path.resolve('/abs')} && echo`).unknown, false);
  if (process.platform === 'win32') assert.equal(at('cd /abs && echo').unknown, true); // Git Bash's /abs is under its install folder
  assert.equal(at('cd -; echo').unknown, true);
});
