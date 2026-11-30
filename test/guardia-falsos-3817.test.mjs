// Guard false positives (3.8.17): `=>` and `>` inside text taken as redirection, `shutdown` named as an argument of a search,
// relative paths after a `cd`, and a search pattern taken as a path. Each fix has the legitimate case that now passes and the
// look-alikes that still ask or deny.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide, writesProjectFile } from '../src/domain/security/guard.mjs';
import { redirections } from '../src/domain/security/guard/redirects.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-falsos-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(project, { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(internal, { recursive: true });

const ctx = (extra = {}) => ({ cwd: project, projectDir: project, internalDir: internal, lang: 'en', ...extra });
const run = (permission, command, { tool = 'Bash', ...extra } = {}) => decide({ permission, tool, kind: 'execute', command, ...ctx(extra) }).decision;
// one command in the levels that read it: Auto, Preguntar (editar) and the read-only «probar»
const levels = (command, extra) => ({ auto: run('auto', command, extra), editar: run('editar', command, extra), probar: run('probar', command, extra) });
const OK = { auto: 'allow', editar: 'allow', probar: 'allow' };

// ---- item 2: `>` inside text
const OUT = String.raw`C:\outside\f`;
const NIX = '/outside/f';
const LEGIT = [
  ['single quotes', String.raw`echo 'a => C:\outside\f'`],
  ['single quotes, posix', `echo 'a => ${NIX}'`],
  ['double quotes', String.raw`echo "a => C:\outside\f"`],
  ['rg pattern', `rg -n '=> ${NIX}' src`],
  ['grep pattern', String.raw`grep -n "=> C:\outside\f" src/a.rs`],
  ['git commit message', `git commit -m "feat: map a => ${NIX}"`],
  ['node -e', `node -e "const f = x => ${NIX}; console.log(f)"`],
  ['two strings', `echo 'a => ${NIX}' 'b => ${NIX}'`],
  ['PowerShell doubled quote', String.raw`Write-Output 'it''s => C:\outside\f'`],
  ['quoted heredoc to node', `node - <<'EOF'\nconst f = x => ${NIX};\nEOF`],
  ['quoted heredoc to cat piped to node', `cat <<'EOF' | node -\nconst f = x => ${NIX};\nEOF`],
  ['unquoted heredoc without substitution', `cat <<EOF\na => ${NIX}\nEOF`],
  ['<<-EOF with tabs', `cat <<-'EOF'\n\ta => ${NIX}\n\tEOF`],
  ['heredoc then a command', `node - <<'EOF'\nconst f = x => ${NIX};\nEOF\nnpm test`],
  ['assignment', `x='a => ${NIX}'; echo "$x" | node -`],
];
for (const [name, command] of LEGIT) test(`3.8.17 texto: ${name} no es una redirección`, () => assert.deepEqual(levels(command), OK, command));

const HERE_STRING = (body, close = "'@") => `$s = @'\n${body}\n${close}\n$s | node -`;
test('3.8.17 texto: here-string de PowerShell (Bash y PowerShell)', () => {
  const body = String.raw`Err(e) => tracing::warn!(%bot_id, C:\outside\f`;
  assert.deepEqual(levels(HERE_STRING(body), { tool: 'PowerShell' }), OK);
  assert.deepEqual(levels(HERE_STRING(body), { tool: 'Bash' }), OK); // no quote in the body: both readings agree
  assert.deepEqual(levels(`@'\n${body}\n'@ | node -`, { tool: 'PowerShell' }), OK);
  assert.deepEqual(levels(`@"\n${body}\n"@ | node -`, { tool: 'PowerShell' }), OK);
  // the wrapper Codex puts on every Windows command is unwrapped by the rules that write; the read-only one still sees a shell
  assert.equal(run("auto", `powershell -Command "$s = @'
${body}
'@; $s | node -"`), "allow");
  // a quote in the body: only PowerShell reads it as one text
  assert.deepEqual(levels(HERE_STRING(`it's => ${NIX}`), { tool: 'PowerShell' }), OK);
  assert.equal(run('auto', HERE_STRING(`it's => ${NIX}`), { tool: 'Bash' }), 'ask');
});

const STILL = [
  ['plain redirect', String.raw`echo x > C:\outside\f`],
  ['plain redirect, posix', `echo x > ${NIX}`],
  ['single-quoted target', String.raw`echo 'a' >'C:\outside\f'`],
  ['double-quoted target', String.raw`echo "a" > "C:\outside\f"`],
  ['append', String.raw`echo x >> C:\outside\f`],
  ['redirect after a text', String.raw`echo 'a => b' > C:\outside\f`],
  ['redirect after a text with >', String.raw`echo 'a >' > C:\outside\f`],
  ['the text target must not swallow the redirect', String.raw`echo 'a >' > C:\outside\f 'z'`],
  ['PowerShell all streams *>', String.raw`echo x *> C:\outside\f`],
  ['unquoted =>', String.raw`echo a =>C:\outside\f`],
  ['unquoted => with space', String.raw`echo a => C:\outside\f`],
  ['unbalanced single quote', String.raw`echo 'a => b > C:\outside\f`],
  ['unbalanced double quote', String.raw`echo "a => b > C:\outside\f`],
  ['quote trick', String.raw`echo 'a'\''> C:\out'`],
  ['comment with a quote', `echo hi # it's\necho 'x => ${NIX}'`],
  ['ANSI-C quoting', String.raw`echo $'a\'> C:\outside\f'`],
  ['line continuation before the heredoc body', `cat <<'EOF' \\\n> ${NIX}\nbody\nEOF`],
  ['text after the terminator is shell again', `cat <<'EOF'\nx\nEOF\necho y > ${NIX}`],
  ['indented terminator is not a terminator', `cat <<'EOF'\n x\n  EOF\n> ${NIX}\nEOF`],
  ['unterminated heredoc', `cat <<'EOF'\nx => ${NIX}`],
  ['substitution in an unquoted heredoc', `cat <<EOF\n$(echo a > ${NIX})\nEOF`],
  ['substitution in a double quote', `echo "$(echo a > ${NIX})"`],
  ['backtick in a double quote', 'echo "`echo a > ' + NIX + '`"'],
  ['smart quotes', `echo ‘a => ${NIX}’`],
  ['here-string closed away from column 0', `$s = @'\na => ${NIX}\n '@\n$s | node -`],
  ['here-string opener inside a string', `echo "@'" > ${NIX}`],
  ['bash heredoc', `bash <<'EOF'\necho a > ${NIX}\nEOF`],
  ['sh heredoc', `sh <<'EOF'\necho a > ${NIX}\nEOF`],
  ['bash -c', `bash -c 'echo a > ${NIX}'`],
  ['bash -c with =>', `bash -c "echo a => ${NIX}"`],
  ['sh -c', `sh -c "echo a > ${NIX}"`],
  ['powershell -Command', `powershell -Command "echo a => ${OUT}"`],
  ['pwsh -c', `pwsh -c 'echo a => ${OUT}'`],
  ['cmd /c', `cmd /c "echo a > ${OUT}"`],
  ['wsl', `wsl sh -c 'echo a > ${NIX}'`],
  ['ssh', `ssh host 'echo a > ${NIX}'`],
  ['piped to bash', `echo 'echo a > ${NIX}' | bash`],
  ['piped to sh through cat', `cat <<'EOF' | sh\necho a > ${NIX}\nEOF`],
  ['piped to iex', `echo 'echo a > ${OUT}' | iex`],
  ['iex', `iex 'echo a => ${OUT}'`],
  ['Invoke-Expression', `Invoke-Expression "echo a => ${OUT}"`],
  ['eval', `eval 'echo a > ${NIX}'`],
  ['source', `echo 'a > ${NIX}' > x.sh; source x.sh`],
  ['xargs sh -c', `echo a | xargs sh -c 'echo > ${NIX}'`],
  ['Start-Process -ArgumentList', `Start-Process cmd -ArgumentList '/c echo a > ${OUT}'`],
  ['find -exec sh -c', `find . -exec sh -c 'echo a > ${NIX}' \\;`],
  ['quoted shell name', `'bash' -c 'echo a > ${NIX}'`],
  ['shell name split by quotes', `ba''sh -c 'echo a > ${NIX}'`],
  ['shell in a variable', `$sh -c 'echo a > ${NIX}'`],
  ['unknown program gets the text', `./run.sh 'a => ${NIX}'`],
  ['git with an alias that runs shell', `git -c alias.x='!sh -c "echo a > ${NIX}"' x`],
  ['rg --pre', `rg --pre 'cmd => ${NIX}' x src`],
  ['node code that starts a program', `node -e "require('child_process').execSync('echo a > ${NIX}')"`],
  ['python code that starts a program', `python -c "import os; os.system('echo a > ${NIX}')"`],
];
for (const [name, command] of STILL) {
  test(`3.8.17 texto: ${name} sigue preguntando`, () => {
    for (const tool of ['Bash', 'PowerShell']) {
      assert.equal(run('auto', command, { tool }), 'ask', `${tool}: ${command}`);
      assert.equal(run('editar', command, { tool }), 'ask', `${tool}: ${command}`);
    }
  });
}
test('3.8.17 texto: en solo lectura («probar») una redirección real a un archivo del proyecto sigue pidiendo', () => {
  for (const c of ['echo x > notes.md', `echo 'a => b' > notes.md`, `cat <<'EOF' > notes.md\na => b\nEOF`, `echo a >notes.md`])
    assert.equal(run('probar', c), 'ask', c);
  assert.equal(run('probar', `echo 'a => b'`), 'allow');
  assert.equal(run('probar', `node - <<'EOF'\nconst f = x => y;\nEOF`), 'allow');
  assert.equal(run('probar', `rg -n '=> x' src | head -20`), 'allow');
});
test('3.8.17 texto: bajo «total» y «leer» el veredicto no cambia', () => {
  assert.equal(run('total', `echo 'a => ${NIX}'`), 'allow');
  assert.equal(run('leer', `echo 'a => ${NIX}'`), 'deny');
});
test('3.8.17 texto: un comando de 20 000 caracteres se juzga en menos de 300 ms', () => {
  const big = [`echo 'a => ${NIX}' `.repeat(900), `cat <<'EOF'\n${'x => y\n'.repeat(1500)}EOF`, `echo "${'a > b '.repeat(4000)}"`, `${"'".repeat(20000)}`, `@'\n${'a => b\n'.repeat(3000)}'@`];
  // the exemption itself (the other rules of the guard take their own time on such commands)
  for (const c of big) {
    const t = Date.now();
    for (const shell of [undefined, 'ps']) { redirections(c, shell); writesProjectFile(c, shell); }
    assert.ok(Date.now() - t < 300, c.slice(0, 20) + ': ' + (Date.now() - t) + ' ms');
  }
});

// ---- item 3: `shutdown` (and the rest of the system rule) named as something to search for
const SEARCHES = [
  'rg -n shutdown src',
  'rg -n "graceful_shutdown|shutdown" src',
  "rg -n 'reg add|schtasks|netsh' docs",
  'grep -rn shutdown src --include=*.mjs | head -20',
  'grep -rnE "(shutdown|setx)" src',
  'egrep -n restart-computer README.md',
  'findstr /s /i shutdown *.md',
  'Select-String -Path src/*.mjs -Pattern shutdown',
  'sls shutdown src/a.mjs',
  'git grep -n shutdown -- src',
  'git --no-pager grep -n restart-computer',
  'rg shutdown src 2>&1 | head',
  'rg -n shutdown src && npm test',
  'FOO=1 rg shutdown src',
  'C:/tools/rg.exe shutdown src',
];
for (const command of SEARCHES) test(`3.8.17 shutdown: buscarlo no es ejecutarlo (${command})`, () => assert.deepEqual(levels(command), OK, command));
const STILL_SYSTEM = [
  'shutdown /s',
  'shutdown -h now',
  'cmd /c shutdown /s',
  'rg x | shutdown',
  'rg x; shutdown -h now',
  'rg x\nshutdown -h now',
  'rg x & shutdown',
  'rg x && shutdown',
  'rg x || shutdown',
  'rg $(shutdown)',
  'rg "$(shutdown)"',
  'rg `shutdown`',
  'rg (shutdown)',
  'rg x | xargs shutdown',
  'xargs shutdown',
  'time rg x; shutdown',
  'powershell -c "shutdown"',
  'powershell -Command "rg x; shutdown"',
  'grep x && reg add HKCU/Software/x',
  'grep x ; schtasks /create',
  'rg --pre shutdown x src',
  'rg --pre=shutdown x src',
  'rg -z shutdown src',
  'rg --search-zip shutdown src',
  'git grep -O shutdown x',
  'git grep --open-files-in-pager=shutdown x',
  "rg 'a' ; setx A B",
  'rg x # shutdown\nshutdown',
  'ba\'\'sh -c "shutdown"',
  'if rg x; then shutdown; fi',
  'rg x "unclosed ; shutdown',
  'Stop-Computer',
  'restart-computer -force',
];
for (const command of STILL_SYSTEM) test(`3.8.17 shutdown: sigue preguntando (${command.replace(/\n/g, ' ⏎ ')})`, () => {
  assert.equal(run('auto', command), 'ask', command);
  assert.equal(run('editar', command), 'ask', command);
  assert.equal(run('probar', command), 'ask', command);
});
test('3.8.17 shutdown: sudo sigue denegado aunque lo ejecute un buscador', () => {
  assert.equal(run('auto', 'sudo rg shutdown src'), 'deny');
  assert.equal(run('auto', 'rg x ; sudo shutdown'), 'deny');
});

// ---- item 4a: relative paths after a plain `cd X &&` are resolved from X
const orbRoot = path.join(tmp, 'Orb');
const bots = path.join(orbRoot, 'multi', 'orb-bots');
fs.mkdirSync(path.join(bots, 'target', 'v32'), { recursive: true });
fs.mkdirSync(path.join(bots, 'sub', 'inner'), { recursive: true });
fs.mkdirSync(path.join(bots, 'core'), { recursive: true });
const copy = path.join(internal, 'copias', 'aisladas', 'macr0droid-24');
fs.mkdirSync(path.join(copy, 'app', 'src', 'main'), { recursive: true });
fs.writeFileSync(path.join(internal, 'orb.json'), '{}');
const inBots = (permission, command, extra = {}) => run(permission, command, { cwd: bots, projectDir: bots, ...extra });
const inCopy = (permission, command) => run(permission, command, { cwd: copy, projectDir: copy });
const posix = (p) => `/${p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_m, d) => d.toLowerCase())}`;

test('3.8.17 cd: tras un cd literal con && las rutas relativas parten de su destino', () => {
  for (const permission of ['auto', 'editar', 'leer', 'probar']) {
    const want = permission === 'leer' ? 'deny' : 'allow';
    for (const c of ['cd target/v32 && grep -n x ../../core/src/setup.rs', String.raw`cd target\v32 && cat ..\..\core\src\setup.rs`, 'cd target/v32 && cat ../../core/orb.json', 'cd ./target/v32 && cat ../../core/orb.json']) {
      if (permission === 'leer' && !/^cd/.test(c)) continue;
      const got = inBots(permission, c);
      if (permission !== 'leer') assert.equal(got, want, `${permission}: ${c}`);
    }
  }
  assert.equal(inBots('auto', 'cd sub && cd inner && cat ../../core/x'), 'allow'); // inner/../../core = bots/core
  assert.equal(inBots('auto', `cd ${bots} && cat ../../core/orb.json`), 'deny'); // absolute cd: bots/../../core is the real core
});
test('3.8.17 cd: sin cd, o con un cd que puede haber fallado, se juzga desde los dos sitios', () => {
  for (const c of [
    'cat ../../core/orb.json',
    'cd target/v32 ; cat ../../core/orb.json',
    'cd target/v32 || cat ../../core/orb.json',
    'cd target/v32\ncat ../../core/orb.json',
    'cd target/v32 | cat ../../core/orb.json',
    'cd target/v32 & cat ../../core/orb.json',
    '(cd target/v32) && cat ../../core/orb.json',
    'cd target/v32 && cd ../.. && cat ../../core/orb.json',
    'cd sub && cd .. && cat ../../core/orb.json',
    'cd $X && cat ../../core/orb.json',
    'cd "$X" && cat ../../core/orb.json',
    'cd target/v32 && cd - && cat ../../core/orb.json',
    'cd && cat ../../core/orb.json',
    'cd ~ && cat ../../core/orb.json',
    'cd /d target/v32 && cat ../../core/orb.json',
    'Set-Location target/v32 && cat ../../core/orb.json',
    'pushd target/v32 && cat ../../core/orb.json',
    'cd target/v32 && popd && cat ../../core/orb.json',
    'f() { cd target/v32; }; f && cat ../../core/orb.json',
    'cd target/v32 && echo "a;b" ; cat ../../core/orb.json',
    'echo "x ; cd target && " ../../core/orb.json',
    'bash -c "cd target/v32 && cat ../../core/orb.json"',
    'cd target/v32 && cat ../../../../core/orb.json',
    'cd target/v32 && cat ../../../../core/x',
    `cat ${path.join(internal, 'orb.json')}`,
    `cd target/v32 && cat ${path.join(internal, 'orb.json')}`,
    `cd target/v32 && cat ${posix(path.join(internal, 'orb.json'))}`,
    `cd ${internal} && cat orb.json`,
    `cd ${posix(internal)} && cat orb.json`,
    'cd ../../core && cat orb.json',
    String.raw`cd ..\..\core && cat orb.json`,
  ]) for (const permission of ['auto', 'editar']) assert.equal(inBots(permission, c), 'deny', `${permission}: ${c}`);
});
test('3.8.17 cd: un enlace o una carpeta que no es la que dice el texto se juzga desde los dos sitios', (t) => {
  const link = path.join(bots, 'ln');
  try { fs.symlinkSync(internal, link, 'junction'); } catch { t.skip('no junctions here'); return; }
  assert.equal(inBots('auto', 'cd ln && cat orb.json'), 'deny');
  assert.equal(inBots('auto', 'cd ln && cat ../../core/orb.json'), 'deny');
  assert.equal(inBots('auto', 'cd ln/.. && cat ../../core/orb.json'), 'deny');
});
test('3.8.17 cd: desde una copia aislada dentro de core, solo mientras la ruta siga dentro de la copia', () => {
  assert.equal(inCopy('auto', 'cd app/src/main && cat ../../build.gradle.kts'), 'allow');
  assert.equal(inCopy('editar', 'cd app/src/main && cat ../../build.gradle.kts'), 'allow');
  assert.equal(inCopy('auto', 'cd app/src/main && cat ../../../build.gradle.kts'), 'allow');
  for (const c of ['cd app/src/main && cat ../../../../../orb.json', 'cd app/src/main && cat ../../../../../../orb.json', 'cd app/src/main ; cat ../../../../../../orb.json', `cd app/src/main && cat ${path.join(internal, 'orb.json')}`, 'cat ../../../orb.json', 'cd app && cat ../../../../orb.json'])
    assert.equal(inCopy('auto', c), 'deny', c);
});

// ---- item 4b: the pattern of grep and rg is text, not a path
test('3.8.17 patrón: el patrón de grep y rg no se toma por una ruta', () => {
  for (const c of [
    String.raw`grep -rnE '^\s*(//|\*|/\*).*\b(el|la)\b' app/src --include=*.kt | head -20`,
    String.raw`grep -rn '//' app/src`,
    String.raw`grep -rn '/' app/src`,
    String.raw`rg -n '/\*' app/src`,
    String.raw`rg -n '^\s*(//|\*)' app/src --glob '*.kt'`,
    String.raw`rg -e '//' -e '\*' app/src`,
    String.raw`rg --regexp='//' app/src`,
    String.raw`grep -e '//' -r app/src`,
    String.raw`grep -rn -A2 -B 1 '//' app/src`,
    String.raw`grep -nr --include '*.kt' '//' app/src`,
    String.raw`grep -- '//' app/src/a.kt`,
    String.raw`grep -rnE "^\s*(//|\*)" app/src`,
  ]) for (const permission of ['auto', 'editar', 'probar']) assert.equal(inBots(permission, c), 'allow', `${permission}: ${c}`);
});
test('3.8.17 patrón: lo que no es el patrón sigue siendo una ruta', () => {
  const core = path.join(internal, 'orb.json');
  for (const c of [
    `grep -r x ${internal}`,
    'grep x ../../core/orb.json',
    'grep -f ../../core/orb.json x',
    'grep -f ../../core/orb.json ../../core/orb.json',
    'rg -e x ../../core',
    'grep -e a -e b ../../core',
    'rg --files ../../core',
    'grep -- x ../../core',
    'grep -rn x ../../core',
    'grep -rnE "(a|b)" ../../core',
    "rg '//' ../../core",
    "grep -r '//' ../../core",
    'rg -g "*.json" x ../../core',
    'rg --glob "*.json" x ../../core',
    `grep -n x ${core}`,
    `grep -n '//' ${core}`,
    `grep -n x ${posix(core)}`,
    "grep -r --exclude-dir '.git' x ../../core",
    "grep --unknown-option x ../../core",
    'grep x ../../core $(echo a)',
    'cat ../../core/orb.json | grep x',
    'grep x | cat ../../core/orb.json',
  ]) for (const permission of ['auto', 'editar']) assert.equal(inBots(permission, c), 'deny', `${permission}: ${c}`);
});

// ---- item 4c: the project's own certificate named through $(pwd)
const FAR = '../'.repeat(14); // up to the root of the drive, outside every project and temporary folder
test('3.8.17 pwd: un certificado propio nombrado con $(pwd) no es un secreto de otro proyecto', () => {
  for (const c of [
    'cd target/v32 && NODE_EXTRA_CA_CERTS="$(pwd -W)/home/tls/cert.pem" node s2.mjs',
    'cd target/v32 && NODE_EXTRA_CA_CERTS="$(pwd)/home/tls/cert.pem" node s2.mjs',
    'NODE_EXTRA_CA_CERTS="$PWD/home/tls/cert.pem" node s2.mjs',
    'NODE_EXTRA_CA_CERTS="${PWD}/home/tls/cert.pem" node s2.mjs',
    'cat "$(pwd -W)/home/tls/cert.pem"',
  ]) for (const permission of ['auto', 'editar']) assert.equal(inBots(permission, c), 'allow', `${permission}: ${c}`);
});
test('3.8.17 pwd: un secreto de otro proyecto sigue denegado, también si se llega con $(pwd)', () => {
  for (const c of [
    'cat /home/tls/cert.pem',
    `cat "$(pwd)/${FAR}other/key.pem"`,
    `cat $(pwd)/${FAR}other/.env`,
    `cat "$PWD/${FAR}other/id_rsa"`,
    `cat "$(pwd -W)/${FAR}other/cert.pem" ; ls`,
    'cat "$(cd / && pwd)/other/.env"',
    'cat "$X/home/tls/cert.pem"',
    String.raw`cat C:\other\project\.env`,
  ]) for (const permission of ['auto', 'editar']) assert.equal(inBots(permission, c), 'deny', `${permission}: ${c}`);
});
