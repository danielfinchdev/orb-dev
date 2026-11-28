// Codex reports a command as its argv in POSIX shlex quoting: the guard has to judge the script PowerShell receives,
// not that rendering, and never find a really closed access harmless because of it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexScript, deniedRun } from '../src/agents/codex.mjs';
import { decide } from '../src/domain/security/guard.mjs';

const WIN = process.platform === 'win32';
const real = JSON.parse(fs.readFileSync(new URL('./fixtures/codex-comando-3814.json', import.meta.url), 'utf8'));
const PS = 'C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';

// One argument as Codex's shlex join writes it: single-quoted chunks, double-quoted ones where a «'» or a «\» appears.
function quote(word) {
  if (/^[\w+\-./:@\]]+$/.test(word)) return word;
  return word.match(/[^'\\]+|(?:['\\][^$`]*)/g).map((c) => (/['\\]/.test(c) ? `"${c.replace(/[\\"]/g, '\\$&')}"` : `'${c}'`)).join('');
}
const render = (script, exe = PS) => [exe, '-Command', script].map(quote).join(' ');

let base; let proj; let internal;
before(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-codex-shlex-')));
  proj = path.join(base, 'proyectos', 'bots'); internal = path.join(base, 'Orb', 'core');
  for (const d of [path.join(proj, 'privado'), path.join(internal, 'datos')]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(proj, 'Cargo.lock'), ''); fs.writeFileSync(path.join(internal, 'datos', 'orb.db'), '');
});
after(() => { try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* temp */ } });

const why = (command, cwd = proj) => deniedRun(command, { internalDir: internal, cwd, projectDir: cwd });

test('Codex: the quoted command decodes to the script it runs', () => {
  assert.equal(codexScript(real.command), real.script);
  for (const s of ["rg -n 'a b' x", 'Get-Content "C:\\a b\\c"; echo \'$x\'', 'git status', "echo 'it''s' \\\\x"]) assert.equal(codexScript(render(s)), s, s);
  assert.equal(codexScript('pwsh -NoProfile -Command "echo \'a\'"'), "echo 'a'");
});

test('Codex: what cannot be decoded without doubt is left as it came', () => {
  for (const c of [
    "powershell.exe -Command 'sin cerrar", 'powershell.exe -Command "a\\qb"', 'powershell.exe -Command "$x"',
    "powershell.exe -Command 'a' 'b'", "powershell.exe -Command 'a';whoami", "powershell.exe -EncodedCommand 'a' -Command 'b'",
    "C:\\\\x\\\\powershell.exe -Command 'a'", `${quote('C:\\Orb\\core\\powershell.exe')} -Command 'a'`, "bash -lc 'ls'", 'git status'
  ]) assert.equal(codexScript(c), null, c);
});

test('Codex: a search inside one named file is not taken for a search of the folder', { skip: !WIN }, () => {
  assert.equal(why(real.command), null);
  assert.equal(why(real.script), null);
});

const escaped = String.raw`rg -n 'name = \"(serde|argon2)\"' Cargo.lock`;

test('Codex: «\\"» inside a single-quoted pattern is not taken for the drive root', { skip: !WIN }, () => {
  for (const s of [escaped, String.raw`rg -n '\"' Cargo.lock`, String.raw`rg -n 'a \" b|c' Cargo.lock`]) {
    assert.equal(why(s), null, s);
    assert.equal(why(render(s)), null, s);
  }
});

test('Codex: escaped quotes open nothing closed', { skip: !WIN }, () => {
  const db = path.join(internal, 'datos', 'orb.db');
  const rows = [
    ['the folder it runs in holds core', escaped, base],
    ['a closed folder after the pattern', `${escaped.replace('Cargo.lock', '')}'${base}'`, proj],
    ['a closed folder, no brackets', `rg 'a|b' '${base}'`, proj],
    ['the drive root', 'rg x \\', proj],
    ['the drive root in double quotes', 'rg x "\\"', proj],
    ['the drive root after a comment with a quote', '# it\'s\nrg x \\" ; echo \'', proj],
    ['an unpaired quote before a second statement', `rg 'a\\" ; Get-Content '${db}'`, proj],
    ['a double-quoted escape before a second statement', `rg "a\\" ; Get-Content "${db}"`, proj],
    ['a real pipe', `rg x Cargo.lock | rg y '${base}'`, proj],
    ['a real second statement', `${escaped}; rg x '${base}'`, proj]
  ];
  for (const [what, script, cwd] of rows) {
    assert.ok(why(script, cwd), what);
    assert.ok(why(render(script), cwd), `${what}, as Codex writes it`);
  }
});

test('Codex: a double-quoted folder ending in «\\» is read as PowerShell reads it', { skip: !WIN }, () => {
  // the folder above core, ending in a backslash
  const up = `${path.dirname(internal)}\\`;
  for (const s of [
    `rg -i "${up}" "key"`,
    `rg -r key "${up}" -g "*.txt"`,
    `Get-ChildItem "${up}" -Recurse -Filter "*.db" | Select-String key`,
    `Get-ChildItem -Recurse "${up}" "*.env" | Get-Content`,
    `Copy-Item "${up}" "out" -Recurse`
  ]) {
    for (const command of [s, render(s)]) assert.ok(why(command), command);
  }
});

test('Codex: closed accesses stay denied through the quoting', { skip: !WIN }, () => {
  const db = path.join(internal, 'datos', 'orb.db');
  const env = '$env:CARGO_HOME=\'C:\\x\\cargo\'; ';
  const rows = [
    // the folder it runs in holds core
    ['rg -n x over the folder', `${env}rg -n x`, base],
    ['rg x .', `${env}rg x .`, base],
    ['a pattern with quotes, still over the folder', `${env}rg -n 'name = "(a|b)"'`, base],
    // a search of a folder that holds core, also with separators inside the quoted pattern
    ['a search of a closed parent', `rg x '${base}'`, proj],
    ['the same after a pattern with «|» and «(»', `rg -n 'name = "(a|b)"' '${base}'`, proj],
    ['an owner key', `${env}Get-Content '~/.ssh/id_rsa'`, proj],
    ['core', `${env}Get-Content '${db}'`, proj],
    ['a second statement after a quoted chunk', `rg -n 'name = "(a|b)"' Cargo.lock; Get-Content '${db}'`, proj],
    ['a second statement on a new line', `echo 'a'\nGet-Content "${db}"`, proj]
  ];
  for (const [what, script, cwd] of rows) {
    assert.ok(why(render(script), cwd), what);
    assert.equal(decide({ permission: 'auto', tool: 'Bash', kind: 'execute', command: codexScript(render(script)), internalDir: internal, cwd, projectDir: cwd }).decision, 'deny', what);
  }
});
