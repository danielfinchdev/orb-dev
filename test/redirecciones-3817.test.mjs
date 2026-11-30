// Redirections of every shape write a file: `2>f`, `1>f`, `3>f`, `&>f`, `>|f`, `>&f`, `a1>f` and PowerShell's `*>f` are
// judged exactly like `>f`; only stream copies (`2>&1`) and the null devices are not files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';
import { writesProjectFile, writesOutside, writesGitRunsFile, projectRoots } from '../src/domain/security/guard/project-writes.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-redir-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(project, { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(internal, { recursive: true });
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;
const O = '/outside-orb-redir/f';
const W = 'C:\\outside-orb-redir\\f';

const SH = ['2>', '1>', '3>', '&>', '&>>', '>|', '>&', '>& ', '> ', '>>', '2>>', '2> ', '1>>'];
for (const op of SH) {
  for (const [q, label] of [['', 'bare'], ['"', 'double'], ["'", 'single']]) {
    test(`3.8.17 redirection: echo x ${op}${label} target outside asks`, () => {
      const cmd = `echo x ${op}${q}${O}${q}`;
      for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'ask', `${p}: ${cmd}`);
      assert.ok(writesOutside(cmd, project, projectRoots({ projectDir: project, internalDir: internal })), cmd);
    });
  }
}
test('3.8.17 redirection: a digit glued to a word still redirects (echo a1>O)', () => {
  for (const p of ['auto', 'editar']) assert.equal(run(p, `echo a1>${O}`), 'ask', p);
});
for (const op of ['2>', '3>>', '*>', '1>', '>']) {
  for (const q of ['', '"', "'"]) {
    test(`3.8.17 redirection: PowerShell ${op}${q ? ' quoted' : ''} target outside asks`, () => {
      for (const p of ['auto', 'editar']) assert.equal(run(p, `Get-Date ${op}${q}${W}${q}`, 'PowerShell'), 'ask', p);
      assert.equal(run('auto', `Get-Date ${op} ${q}${W}${q}`, 'PowerShell'), 'ask');
    });
  }
}
test('3.8.17 redirection: the read-only verdict of `2> f` is that of `> f`', () => {
  for (const f of ['out.txt', 'sub/out.txt']) {
    for (const op of ['2>', '1>', '&>', '>|']) assert.equal(run('probar', `node a.js ${op} ${f}`), run('probar', `node a.js > ${f}`), `${op} ${f}`);
  }
  assert.equal(run('probar', 'node a.js 2> build/err.log'), run('probar', 'node a.js > build/err.log'));
  assert.equal(writesProjectFile('node a.js 2> out.txt'), true);
  assert.equal(writesProjectFile('node a.js &>out.txt'), true);
  assert.equal(writesProjectFile('node a.js 2> build/err.log'), false);
});
test('3.8.17 redirection: a redirection into .git config is seen after any prefix', () => {
  for (const op of ['2>', '&>', '>|', '3>>']) assert.equal(writesGitRunsFile(`echo x ${op} .git/config`, project), true, op);
});

const QUIET = [
  'node a.js 2>&1', 'echo x >&2', 'echo x 1>&2', 'node a.js 2>&-', 'node a.js 2>/dev/null', 'node a.js >/dev/null 2>&1',
  'node a.js &>/dev/null', 'node a.js 2>NUL', 'node a.js >"/dev/null"', 'node a.js 2>"NUL"', 'cmd > inside.txt 2>&1', 'node a.js 2> build/err.log',
  'node a.js 3>&1 1>&2 2>&3', "echo 'x' > inside.txt",
];
for (const cmd of QUIET) test(`3.8.17 redirection: stays allowed: ${cmd}`, () => { for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'allow', `${p}: ${cmd}`); });
for (const cmd of ['Get-Date *>$null', 'Get-Date 2>$null', 'Get-Date 2>"$null"', 'Get-Date > $null']) test(`3.8.17 redirection: PowerShell stays allowed: ${cmd}`, () => { assert.equal(run('auto', cmd, 'PowerShell'), 'allow'); });
test('3.8.17 redirection: ordinary code with comparisons and arrows keeps its verdict', () => {
  for (const cmd of ['node -e "a=>b&&c"', 'node -e "const f = x => x > 1; x&&y>z"', 'node -e "if (a1>b) 1>0"', 'echo $((1>0))']) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'allow', `${p}: ${cmd}`);
  }
});

// ---- the null device is the whole target, whatever closes the construct around it
const NULL_IN = [
  'x=$(git rev-parse HEAD 2>/dev/null)', 'echo "$(cat a 2>/dev/null)"', '(npm test 2>/dev/null)', 'echo `ls 2>/dev/null`', "bash -c 'npm test 2>/dev/null'",
  'sh -c "ls 2>/dev/null"', 'cat < <(ls 2>/dev/null)', 'ls 2>/dev/tty', 'ls 2>/dev/stderr', 'ls >/dev/stdout', '{ ls 2>/dev/null; }', 'ls 2>/dev/null,',
];
for (const cmd of NULL_IN) {
  test(`3.8.17 redirection: null device inside a construct stays allowed: ${cmd}`, () => {
    for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, cmd), 'allow', `${p}: ${cmd}`);
    assert.equal(writesProjectFile(cmd), false);
  });
}
for (const cmd of ['@(git status 2>$null)', 'cmd /c "dir 2>nul"', "powershell.exe -Command 'git status 2>$null'", '(Get-Date 2>$null)', 'cmd /c "dir 2>NUL"']) {
  test(`3.8.17 redirection: PowerShell null device inside a construct stays allowed: ${cmd}`, () => {
    for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, cmd, 'PowerShell'), 'allow', `${p}: ${cmd}`);
  });
}
test('3.8.17 redirection: what is left after the closers must be exactly a null device', () => {
  for (const t of ['/dev/null/../x', '/dev/nullx', '/dev/null)x', '/dev/null/x', 'NUL.txt', 'nulx', '$nullx', 'con.txt']) {
    assert.equal(writesProjectFile(`ls 2>${t}`), true, t);
  }
  for (const t of ['/dev/null/../x', '/dev/nullx', '/dev/null)x', '/dev/null/x']) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, `ls 2>${t}`), 'ask', `${p}: ${t}`);
  }
});

// ---- a digit is an fd only at the start of a word; inside a quoted string a `>` after a word ending in a digit is text
test('3.8.17 redirection: `>` after a word ending in a digit inside quotes is text, unquoted it is judged', () => {
  for (const cmd of ["rg '<h1>/' src", 'git log --format="%an <%ae1>"', 'node -e "console.log(1>0)"']) {
    assert.equal(writesProjectFile(cmd), false, cmd);
    for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, cmd), 'allow', `${p}: ${cmd}`);
  }
  assert.equal(writesProjectFile('echo a1>O'), true);
  for (const p of ['auto', 'editar']) assert.equal(run(p, `echo a1>${O}`), 'ask', p);
});
test('3.8.17 redirection: quotes do not hide a redirection the shell would run', () => {
  for (const cmd of [`echo "'"; echo a1>${O}`, `echo '"'; echo a1>${O}`, `echo \\"; echo a1>${O}`, `echo "$(echo a1>${O})"`, `echo 'x'; echo a1>${O}`, `echo "x" a1>${O}`, `echo a2>${O} 'x'`, `echo it's; echo a1>${O} ;'`]) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, cmd), 'ask', `${p}: ${cmd}`);
  }
});
