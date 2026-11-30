// git in another repository (3.8.17): with -C, after a cd, or with --git-dir, --work-tree, GIT_DIR or GIT_WORK_TREE pointing
// outside the project, only forms known to read pass; anything else, and any form not on the lists, asks. The project's own
// verdicts do not change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';
import { gitReadsOnly, parseGit } from '../src/domain/security/guard/git-elsewhere.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-git-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(project, { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(internal, { recursive: true });
const run = (permission, command, tool = 'Bash') => decide({ permission, tool, kind: 'execute', command, cwd: project, projectDir: project, internalDir: internal, lang: 'en' }).decision;
const O = '/outside-orb-git';
const W = 'C:\\outside-orb-git';

// the same command given in each way of being in another repository
const WAYS = [
  (g) => `git -C ${O} ${g}`, (g) => `cd ${O} && git ${g}`, (g) => `pushd ${O}; git ${g}`, (g) => `git --git-dir=${O}/.git ${g}`,
  (g) => `git --git-dir ${O}/.git --work-tree ${O} ${g}`, (g) => `git --work-tree=${O} ${g}`, (g) => `GIT_WORK_TREE=${O} git ${g}`, (g) => `env GIT_WORK_TREE=${O} git ${g}`,
];
const POWERSHELL = [(g) => `Set-Location ${W}; git ${g}`, (g) => `Push-Location ${W}; git ${g}`, (g) => `git -C ${W} ${g}`];

const ASK = [
  'config user.name x', 'config --unset user.name', 'config set user.name x', 'config unset user.name', 'config --edit', 'config -e', 'config --add a b', 'config --unset-all a',
  'config --replace-all a b', 'config --rename-section a b', 'config --remove-section a', 'config --file x.cfg a b', 'config -f x.cfg a b', 'config --blob HEAD:x a b', 'config edit',
  'fetch --upload-pack=/x/evil origin', 'fetch --upload-pa=/x origin', 'fetch --upload-pack /x origin', 'fetch /x/repo', 'fetch ../other', 'fetch https://h.example/r', 'fetch ext::sh',
  'fetch origin a:b', 'fetch origin +main', 'fetch origin refs/heads/a:refs/heads/b', 'fetch --prune', 'fetch -p', 'fetch --force', 'fetch -f', 'fetch --refmap= origin',
  'fetch --update-head-ok', 'fetch -u origin', 'fetch --recurse-submodules', 'fetch --recurse-submodules=on-demand',
  'branch -D x', 'branch -d x', 'branch -f x HEAD', 'branch -m a b', 'branch -M a b', 'branch -c a b', 'branch -C a b', 'branch -u o/x', 'branch -qD x', 'branch --delete x', 'branch --move a b',
  'branch --set-upstream-to=o/x', 'branch --unset-upstream', 'branch --edit-description', 'branch newbranch', 'branch -v newbranch',
  'remote add x /y', 'remote rm x', 'remote remove x', 'remote rename a b', 'remote prune origin', 'remote update', 'remote set-url origin /x', 'remote set-head origin -a', 'remote set-branches origin x',
  'log --output=/x/f', 'log --outp=/x/f', 'diff --output /x/f', 'show --ou=/x/f', 'diff --ext-diff', 'log --ext-diff -p', 'show --textconv HEAD', 'diff --textc',
  '-c core.pager=x log', '-c core.fsmonitor=/x/m status', '--config-env=core.pager=P log', 'push', 'commit -m x', 'checkout x', 'foo',
];
for (const g of ASK) {
  test(`3.8.17 git elsewhere: asks in every way and mode: ${g}`, () => {
    for (const way of WAYS) for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, way(g)), 'ask', `${p}: ${way(g)}`);
    for (const way of POWERSHELL) for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, way(g), 'PowerShell'), 'ask', `${p}: ${way(g)}`);
  });
}

const PASS = [
  'status', 'log', 'log --oneline -5', 'log --format=%H', 'log --no-ext-diff', 'diff', 'show HEAD', 'rev-parse HEAD', 'branch', 'branch -a', 'branch -v', 'branch -vv', 'branch -r', 'branch --list',
  'branch --list "feat*"', 'branch --show-current', 'branch --contains HEAD', 'branch --merged main', 'remote', 'remote -v', 'remote get-url origin', 'config --get user.name', 'config --get-all a',
  'config --list', 'config -l', 'config get user.name', 'config list', 'config user.name', 'fetch', 'fetch origin', 'fetch origin main', 'fetch origin feature/x', 'fetch --all', 'fetch --tags',
  'ls-files', 'describe', 'blame f', 'check-ignore f', 'merge-base a b', 'ls-tree HEAD', 'for-each-ref', 'shortlog', 'rev-list HEAD',
];
for (const g of PASS) {
  test(`3.8.17 git elsewhere: reading forms keep passing: ${g}`, () => {
    for (const way of WAYS.slice(0, 3)) for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, way(g)), 'allow', `${p}: ${way(g)}`);
    for (const way of POWERSHELL.slice(0, 2)) for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, way(g), 'PowerShell'), 'allow', `${p}: ${way(g)}`);
  });
}

test('3.8.17 git elsewhere: git in the project itself keeps its verdicts', () => {
  for (const cmd of ['git config a b', 'git config --get a', 'git fetch --upload-pack=/x o', 'git -c core.pager=x log', 'git remote add x /y', 'git -C sub config a b', 'git branch newbranch', 'git fetch origin a:b']) {
    assert.equal(run('auto', cmd), cmd === 'git remote add x /y' ? 'ask' : 'allow', cmd);
  }
});
test('3.8.17 git elsewhere: the parser reads options, prefixes and wrappers', () => {
  const g = parseGit(['env', 'GIT_DIR=/x/.git', '/usr/bin/git', '-C', 'a', '-C', 'b', '--work-tree=/w', 'config', '--get', 'k']);
  assert.deepEqual(g.dirs, { C: ['a', 'b'], gitDir: '/x/.git', workTree: '/w' });
  assert.equal(g.sub, 'config');
  assert.equal(gitReadsOnly(g), true);
  assert.equal(parseGit(['ls', '-C']), null);
  assert.equal(gitReadsOnly(parseGit(['git', '-c', 'a=b', 'status'])), false);
  assert.equal(gitReadsOnly(parseGit(['GIT_EXTERNAL_DIFF=x', 'git', 'diff'])), false);
});

// git hidden by quotes, backticks, commas or a wrapper's own quoting, and a cd that may not have run
test('git written with glued quotes, backticks or commas, or inside a shell string, asks like the plain form', () => {
  for (const g of ['commit -m x', 'add .', 'checkout main', 'pull', 'merge x', 'push']) {
    for (const c of [
      `bash -c "git -C ${O} ${g}; ls"`, `cmd /c "git -C ${O} ${g} & dir"`, `"C:/Program Files/Git/bin/bash.exe" -c "git -C ${O} ${g}; git status"`,
      `\`git -C ${O} ${g}\``, `git, -C ${O} ${g}`, `"git" -C ${O} ${g}`, `git "-C" ${O} ${g}`, `'git' '-C' '${O}' ${g}`,
    ]) for (const p of ['auto', 'editar']) for (const tool of ['Bash', 'PowerShell']) assert.equal(run(p, c, tool), 'ask', `${p} ${tool} ${c}`);
  }
  assert.equal(run('auto', `bash -c "git -C ${O} log; ls"`), 'allow', 'a read still passes inside a shell string');
});
test('a cd that cannot be placed leaves the later part outside the project: it asks', () => {
  for (const p of ['auto', 'editar']) for (const tool of ['Bash', 'PowerShell']) {
    assert.equal(run(p, 'command cd nosuch; cd ../other; node x.js', tool), 'ask', `${p} ${tool}`);
    assert.equal(run(p, 'cd $NOWHERE; node x.js', tool), 'ask', `${p} ${tool} variable`);
  }
});
