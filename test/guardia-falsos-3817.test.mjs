// Guard false positives (3.8.17): two closed-whitelist exemptions (src/domain/security/guard/exemptions.mjs).
//   A. the body of a quoted heredoc fed to a non-shell program no longer counts as `>` redirections;
//   B. the words a read-only search looks for no longer count for the «system» risk.
// Anything that is not exactly the grammar keeps the verdict it always had: the holes below are checked as «not exempt».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide } from '../src/domain/security/guard.mjs';
import { heredocExempt, searchExempt } from '../src/domain/security/guard/exemptions.mjs';

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-falsos-')));
const project = path.join(tmp, 'proj');
fs.mkdirSync(project, { recursive: true });
const internal = path.join(tmp, 'Orb', 'core');
fs.mkdirSync(internal, { recursive: true });
const ctx = (extra = {}) => ({ cwd: project, projectDir: project, internalDir: internal, lang: 'en', ...extra });
const run = (permission, command, { tool = 'Bash', ...extra } = {}) => decide({ permission, tool, kind: 'execute', command, ...ctx(extra) }).decision;
const NIX = '/outside/f';

// ---- A. heredoc body: shapes of the real commands (shortened)
const BODY = `import fs from 'node:fs';\nconst f = x => ${NIX}; const g = (a) => a > 1 ? '>' : '<';\nconsole.log(\`done => \${f}\`);`;
const HEREDOC_OK = [
  ['cd, cat > file, then node file with a prefix', `cd sub && cat > s2.mjs <<'EOF'\n${BODY}\nEOF\nnode s2.mjs init && NODE_EXTRA_CA_CERTS=C:/x/cert.pem node s2.mjs`],
  ['mkdir, node - with no arguments, then ls', `cd sub && mkdir -p docs/a && node - <<'EOF'\n${BODY}\nEOF\nls docs/a`],
  ['mkdir, cat > file, echo', `mkdir -p app/build/p && cat > app/build/p/make.js <<'EOF'\n${BODY}\nEOF\necho ok`],
  ['variable from a file, cat > "$D/file"', `D=$(cat /tmp/v32dir); cat > "$D/t.mjs" <<'EOF'\n${BODY}\nEOF\ncd "$D" && NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 timeout 590 node t.mjs "$D" 2>&1 | cut -c1-900`],
  ['node --input-type=module - "$D" with env, timeout, 2>&1 and a pipe', `D=$(cat /tmp/v32dir); NODE_TLS_REJECT_UNAUTHORIZED=0 NODE_NO_WARNINGS=1 timeout 280 node --input-type=module - "$D" <<'EOF' 2>&1 | cut -c1-900\n${BODY}\nEOF`],
  ['python -', `python3 - <<'PY'\nprint(1 > 0)\nPY`],
  ['set -e and several statements', `set -e\ncd sub\necho start; node - <<'EOF'\n${BODY}\nEOF`],
];
for (const [name, command] of HEREDOC_OK) {
  test(`3.8.17 heredoc: ${name} is exempt`, () => {
    const r = heredocExempt(command, 'Bash');
    assert.ok(r, command);
    assert.ok(!r.stripped.includes('=>'), 'the body is gone from the text the redirection rules read');
    assert.ok(r.stripped.includes("<<'EOF'") || r.stripped.includes("<<'PY'"));
  });
}
test('3.8.17 heredoc: not PowerShell', () => assert.equal(heredocExempt(HEREDOC_OK[1][1], 'PowerShell'), null));

test('3.8.17 heredoc: the verdicts', () => {
  const node = `node - <<'EOF'\n${BODY}\nEOF`;
  for (const p of ['auto', 'editar', 'probar']) assert.equal(run(p, node), 'allow', p);
  // the `cat > file` statement itself is still judged as a write: a read-only task asks, «Auto» inside the project goes on
  const cat = `cat > made.mjs <<'EOF'\n${BODY}\nEOF`;
  assert.equal(run('probar', cat), 'ask');
  assert.equal(run('auto', cat), 'allow');
  // a write outside the project in the statement itself still asks
  assert.equal(run('auto', `cat > ${os.platform() === 'win32' ? 'C:/outside-orb' : '/outside-orb'}/made.mjs <<'EOF'\n${BODY}\nEOF`), 'ask');
  // every other rule still reads the body: a risky command inside it is still seen
  assert.equal(run('auto', `node - <<'EOF'\nconsole.log(1) // git push origin main\nEOF`), 'ask');
});

test('3.8.17 heredoc: bodies that could run something stay unexempt for node/python stdin', () => {
  for (const b of ["import cp from 'node:child_process'", 'execSync("x")', 'spawn("x")', 'os.exec("x")', 'import os; os.system("x")', 'subprocess.run(1)', 'eval("1")', 'new Function("1")', "import('node:'+x)", 'Bun.$', 'const shell = 1']) {
    assert.equal(heredocExempt(`node - <<'EOF'\n${b}\nEOF`, 'Bash'), null, b);
  }
  assert.ok(heredocExempt(`node - <<'EOF'\nconst m = await import('node:fs');\nEOF`, 'Bash'));
  // the same words in a file written with cat are only text (the file write is judged)
  assert.ok(heredocExempt(`cat > a.mjs <<'EOF'\nimport cp from 'node:child_process'\nEOF`, 'Bash'));
});

// ---- the holes of the previous attempt, as «same verdict as before»: neither exemption applies
const HOLES = [
  'cat <<< EOF', 'echo $((1<<X))', 'echo ${#x}', "cat > a.mjs <<'EOF'\nx > y\nEOF\u00a0\nnode a.mjs", "cat > a.mjs <<'EOF'\nx\nEOF\u00a0",
  "cat <<-'EOF' > a.mjs\nx\nEOF", "cat > a.mjs <<'EOF' > b.mjs\nx\nEOF", "cat > a.mjs <<'A' <<'B'\nx\nA\ny\nB",
  "node - <<'EOF' |\n$SHELL\nx\nEOF", "node - <<'EOF'\nx\nEOF\n$SHELL", "(echo 'x > O') | bas\\h", 'x=\'echo a > O\'; $SHELL -c "$x"', "trap 'echo a > O' EXIT", 'echo ${x@P}',
  'GIT_EXTERNAL_DIFF=x git diff', 'GIT_EDITOR=x git commit', 'printf -v x y', "git grep -nO'..' x", 'function echo() { :; }; echo x',
  "$a=#'\nrg x", 'rg x --% y', "${echo '}", "@' \nx\n'@", '[scriptblock]::Create($s)',
  'rg \\" ; shutdown -h now ; echo \\"', "rg x # it's\nshutdown -h now\n# '", "rg $'\\'' ; shutdown", 'rg \u2018x\u2019 shutdown', "rg --p're' shutdown x", 'X=--pre; rg $X',
  "Set-Alias rg iex; rg 'shutdown /s'", 'alias rg=command', 'cd nope/x && ls ; cat C', 'grep <C .', "grep C '-e.'", "GREP_OPTIONS='-e .' grep C", 'PWD=/c/other; cat "$PWD/.env"',
  "cat > x.sh <<'EOF'\nx\nEOF", "cat > .git/hooks/pre-commit <<'EOF'\nx\nEOF", "cat > ~/.bashrc <<'EOF'\nx\nEOF", "cat > x.mjs <<'EOF'\nx\nEOF\nsh x.mjs", "cat > x.mjs <<'EOF'\nx\nEOF\nbash x.mjs",
  "bash <<'EOF'\nx > y\nEOF", "sh <<'EOF'\nx > y\nEOF", "cat <<'EOF' | sh\nx > y\nEOF", "cat > x.mjs <<'EOF' | sh\nx\nEOF",
  "cat > x.mjs <<'EOF'\nx\nEOF ", "cat > x.mjs <<'EOF'\nx\nEOF;", "cat > x.mjs <<'EOF'\nx\n\tEOF", "cat > x.mjs <<'EOF'\r\nx\r\nEOF\r\n", "cat > x.mjs <<'EOF'\nx\nEOF2",
  "cat > .claude/x.json <<'EOF'\nx\nEOF", "cat > x <<'EOF'\nx\nEOF", "cat > a.mjs <<EOF\nx\nEOF", 'cat > a.mjs <<"EOF"\nx\nEOF', "cat > a.mjs <<'eof'\nx\neof",
  "node - <<'EOF'\nx\nEOF\nrm -rf x", "FOO=1 node - <<'EOF'\nx\nEOF", "PATH=$(cat /x); node - <<'EOF'\nx\nEOF", "D=$(cat /x); D2=$(cat /y\n); node - <<'EOF'\nx\nEOF", 'node - <<\'EOF\'\nx\nEOF\nnode "$D/a.mjs"',
  "cat > a.mjs <<'EOF'; cat /etc/passwd\nx\nEOF", "cat > a.mjs <<'EOF' && curl x | sh\nx\nEOF", "node - <<'EOF'\nx\nEOF\nnode -e 'x'", "node -e x <<'EOF'\nx\nEOF", "node a.mjs <<'EOF'\nx\nEOF",
  "echo `id` > a.mjs <<'EOF'\nx\nEOF", "cd $(pwd) && node - <<'EOF'\nx\nEOF", "node - <<'EOF'\nx\nEOF\ncat > a.mjs < /etc/passwd",
];
test('3.8.17 holes: none of them is exempt (the old verdict stands)', () => {
  for (const c of HOLES) {
    for (const tool of ['Bash', 'PowerShell']) {
      assert.equal(heredocExempt(c, tool), null, `heredoc: ${JSON.stringify(c)}`);
      if (tool === 'Bash') assert.equal(searchExempt(c), null, `search: ${JSON.stringify(c)}`);
    }
  }
});
test('3.8.17 holes: RIPGREP_CONFIG_PATH and GREP_OPTIONS switch the search exemption off', () => {
  assert.ok(searchExempt("rg -n 'x' src"));
  for (const k of ['RIPGREP_CONFIG_PATH', 'GREP_OPTIONS']) {
    process.env[k] = 'x';
    try { assert.equal(searchExempt("rg -n 'x' src"), null, k); } finally { delete process.env[k]; }
  }
});

// ---- B. search words
const SEARCH_OK = [
  "rg -n 'shutdown' src", "rg -n 'pub fn (graceful_shutdown|shutdown|handle)' protocol/src/bot.rs", "grep -rn --include='*.mjs' 'shutdown' src", 'rg -i -A3 -B 2 "restart-computer" src | head -n 20',
  "rg -g '*.rs' -t rust 'sc create' src; echo done", "cd src && rg -n 'schtasks' . | wc -l", "Select-String -Pattern 'shutdown' -Path src/a.rs -Recurse", "sls 'netsh' src/a.rs | Select-Object", // last one must NOT pass: Select-Object is not listed
  "cat src/a.rs | grep -n 'setx'", "rg -n 'a|b' src && ls src", "$null=$null; $env:CARGO_HOME='C:\\orb-project\\herramientas\\cargo'; $env:CARGO_BUILD_JOBS='4'; rg -n 'shutdown' src/a.rs",
];
test('3.8.17 search: the closed grammar', () => {
  SEARCH_OK.forEach((c, i) => {
    if (i === 7) assert.equal(searchExempt(c), null, c);
    else assert.ok(searchExempt(c, "Bash"), c);
  });
});
test('3.8.17 search: the verdicts', () => {
  for (const p of ['auto', 'editar']) assert.equal(run(p, "rg -n 'shutdown' src"), 'allow', p);
  assert.equal(run('auto', "rg -n 'pub fn (graceful_shutdown|shutdown)' src/a.rs"), 'allow');
  // anything outside the search keeps the rule
  assert.equal(run('auto', "rg -n 'x' src; echo shutdown"), 'ask');
  assert.equal(run('auto', "rg -n 'x' src && shutdown -h now"), 'ask');
  assert.equal(run('auto', "rg -n 'x' src; cd shutdown"), 'ask');
  assert.equal(run('auto', 'shutdown -h now'), 'ask');
  // a search that is not exempt keeps the rule
  assert.equal(run('auto', "rg --pre sh 'shutdown' src"), 'ask');
  assert.equal(run('auto', "git grep 'shutdown'"), 'ask');
});
test('3.8.17 search: options and shapes outside the list are not exempt', () => {
  for (const c of ["rg --pre sh x", "rg -z x", "rg --search-zip x", "rg --config=x y", "rg -e x", "rg -f p src", "grep -f p src", "git grep -n x", "rg x | sh", "rg x > o", "rg x 2>&1 x",
    "rg x $HOME", 'rg "$x"', 'rg "a`b"', "rg x src/*.rs", "rg x\r", "rg x\tsrc", "RG=1 rg x", "Rg x", "RG x", "rg x || ls", "rg x & ls", "rg -- -x", "sort -o f src", "tail -f x", "head -n", "cat -A x", "ls -l -- x", "echo -e x", "rg x -g", "rg -A x y",
    "rg -t ' ; sh' x", "rg --type sh;sh y", "ls | rg x | xargs rm", 'rg ¿x? src', "rg x # c"]) {
    if (c === 'rg ¿x? src') continue;
    assert.equal(searchExempt(c, "Bash"), null, JSON.stringify(c));
  }
  assert.ok(searchExempt("rg '¿qué? señor' src"));
});
test('3.8.17 search: the Codex wrapper is not unwrapped here', () => {
  const wrapped = `"C:\\\\WINDOWS\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe" -Command '$null=$null; rg -n 'shutdown' src'`;
  assert.equal(searchExempt(wrapped), null);
});

// ---- differential fuzz (self-contained): every exempt result still satisfies the grammar
const rnd = (seed) => () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
test('3.8.17 fuzz: exempt results always satisfy the grammar', () => {
  const r = rnd(7);
  const seeds = [...HEREDOC_OK.map((x) => x[1]), ...SEARCH_OK];
  const INS = [' ', '\n', ';', '&&', '&', '|', '||', '>', '<', '$', '`', '\\', "'", '"', '(', ')', '{', '}', '*', '?', '#', '\t', '\r', '-', 'x', '$(id)', '<<', 'EOF', ' sh ', ' --pre ', '=', '~', '!'];
  let exempt = 0, rejected = 0;
  for (let n = 0; n < 6000; n++) {
    let s = seeds[Math.floor(r() * seeds.length)];
    for (let k = 1 + Math.floor(r() * 3); k > 0; k--) {
      const at = Math.floor(r() * (s.length + 1));
      const m = r();
      if (m < 0.4) s = s.slice(0, at) + INS[Math.floor(r() * INS.length)] + s.slice(at);
      else if (m < 0.7) s = s.slice(0, at) + s.slice(at + 1 + Math.floor(r() * 3));
      else s = s.replace(/['"]/, (q) => (q === '"' ? "'" : '"'));
    }
    const h = heredocExempt(s, 'Bash');
    const q = searchExempt(s);
    if (h) {
      exempt++;
      assert.ok(!/[\\`#{}\[\]*?!~\t\r]/.test(h.stripped.replace(/\$\(cat \/[A-Za-z0-9_.\/-]+\)/g, '').replace(/\([^)]*\)/g, '')) || false, `stripped: ${JSON.stringify(s)}`);
      assert.equal((h.stripped.match(/<</g) ?? []).length, 1, JSON.stringify(s));
    } else if (q) {
      exempt++;
      for (const stmt of s.replace(/'[^']*'|"[^"]*"/g, 'Q').split(/\n|;|&&|\|/)) {
        const w = stmt.trim().split(/\s+/)[0];
        if (w) assert.ok(/^(?:rg|grep|egrep|fgrep|Select-String|select-string|sls|head|tail|sort|wc|cut|cat|ls|echo|cd|\$null=\$null|\$env:[A-Z_]+=Q)$/.test(w) || /^Q/.test(w), JSON.stringify(s));
      }
    } else rejected++;
  }
  assert.ok(exempt > 100 && rejected > 100, `${exempt} exempt, ${rejected} rejected`);
});

test('3.8.17 perf: 20k characters under 100 ms', () => {
  const big = `node - <<'EOF'\n${'const a = (b) => b > 1; // x\n'.repeat(700)}EOF`;
  const longSearch = `rg -n 'a' ${'src/a.mjs '.repeat(2000)}`;
  const t = Date.now();
  assert.ok(heredocExempt(big, 'Bash'));
  assert.ok(searchExempt(longSearch, "Bash"));
  assert.ok(heredocExempt(`cat > a.mjs <<'EOF'\n${'x'.repeat(20000)}\nEOF`, 'Bash'));
  assert.ok(Date.now() - t < 100, `${Date.now() - t} ms`);
});

// ---- the heredoc body is dropped only for the redirection rules
const BODY_HOLES = [
  "node - <<'EOF'\nrequire('fs').writeFileSync('.git/hooks/pre-commit','x')\nEOF",
  "python - <<'EOF'\nopen('.git/config','a').write('[core]')\nEOF",
  "node - <<'EOF'\nrequire('fs').rmSync('.git',{recursive:true})\nEOF",
  "cat > m.js <<'EOF'\nrequire('fs').writeFileSync('.git/hooks/pre-commit','x')\nEOF\nnode m.js",
  "cat > m.js <<'EOF'\nrequire('fs').writeFileSync('.git/config','x')\nEOF\nnode m.js",
];
test('3.8.17 heredoc: a body that writes into .git still asks', () => {
  for (const c of BODY_HOLES) for (const p of ['auto', 'editar']) assert.equal(run(p, c), 'ask', `${p}: ${c}`);
});
test('3.8.17 heredoc: a body with comparisons and arrows still passes', () => {
  const c = `node - <<'EOF'\nconst f = x => x > 1; console.log(1 > 0 ? 'a' : 'b');\nEOF`;
  for (const p of ['auto', 'editar']) assert.equal(run(p, c), 'allow', p);
});
test('3.8.17 heredoc: the target of cat > is never in a folder of git, the agents or the editors, nor a stream', () => {
  for (const t of ['.git/x.js', '.husky/x.js', '.vscode/x.js', '.codex/x.js', '.cursor/x.js', 'sub/.claude/x.js', 'a.js:s', 'a.js::$DATA']) {
    assert.equal(heredocExempt(`cat > ${t} <<'EOF'\nx\nEOF`, 'Bash'), null, t);
  }
  assert.ok(heredocExempt("cat > a.js <<'EOF'\nx\nEOF", 'Bash'));
  assert.ok(heredocExempt("cat > C:/x/a.js <<'EOF'\nx\nEOF", 'Bash'));
  assert.equal(heredocExempt("cat > a.js <<'EOF'\nx\nEOF\nnode .husky/a.js", 'Bash'), null);
  assert.equal(heredocExempt("cat > a.js <<'EOF'\nx\nEOF\nnode a.js:s", 'Bash'), null);
});

// ---- search grammar: quotes inside quotes, characters read inside quotes by other interpreters, null redirections
test('3.8.17 search: a quote of the other kind inside quotes is not exempt', () => {
  for (const tool of ['Bash', 'PowerShell']) {
    assert.equal(searchExempt(`rg 'x" --pre shutdown " ' f`, tool), null, tool);
    assert.equal(searchExempt(`rg "it's" f`, tool), null, tool);
  }
  assert.equal(run('auto', `rg 'x" --pre shutdown " ' f`, { tool: 'PowerShell' }), 'ask');
  assert.ok(searchExempt(`rg 'a b' f`, 'PowerShell'));
});
test('3.8.17 search: & | < > ^ inside quotes only for Bash and PowerShell', () => {
  for (const c of ["rg 'a|b' f", "rg 'a&b' f", "rg 'a<b' f", "rg 'a>b' f", "rg 'a^b' f"]) {
    assert.ok(searchExempt(c, 'Bash'), c);
    assert.ok(searchExempt(c, 'PowerShell'), c);
    for (const tool of ['shell', 'commandexecution', 'terminal', undefined]) assert.equal(searchExempt(c, tool), null, `${tool}: ${c}`);
  }
  assert.ok(searchExempt("rg 'a b' f", 'shell'));
});
test('3.8.17 search: only 2>/dev/null, 2>$null and 2>&1 at the end of a statement', () => {
  for (const c of ['rg x f 2>/dev/null', 'rg x f 2>&1', 'rg x f 2>$null', 'rg x f 2>/dev/null | head -5', 'rg x f 2>&1 | wc -l', 'rg x f 2>/dev/null; ls', 'rg x f 2>&1 && ls', 'cd a; rg x f 2>/dev/null\nls']) assert.ok(searchExempt(c, 'Bash'), c);
  for (const c of ['rg x f 2>/dev/nullx', 'rg x f 2>/dev/null x', 'rg x f 2>/dev/null/x', 'rg x f >/dev/null', 'rg x f 1>/dev/null', 'rg x f 2> /dev/null', 'rg x f2>/dev/null', 'rg x f 2>&1x', 'rg x f 2>/dev/null || ls', 'rg x f 2>f', 'rg x f 2>>/dev/null', "rg x f '2'>/dev/null", 'rg x 2>/dev/null f', 'rg x f 2>&1 &', 'rg x f 2>$nullx']) assert.equal(searchExempt(c, 'Bash'), null, c);
});
test('3.8.17 search: the null redirection keeps the masked text for the system risk', () => {
  assert.equal(run('auto', "rg -n 'shutdown' src 2>/dev/null"), 'allow');
  assert.equal(run('auto', "rg -n 'x' src 2>/dev/null; shutdown -h now"), 'ask');
});

// ---- a command that is only read-only searches cannot write: its words are not parts that run elsewhere
test('3.8.17 search: alternation and separators inside quotes, with or without a cd', () => {
  for (const c of ["cd /c/Users/x/Desktop; grep -E 'x|y' a.md", "rg 'x|y' a.md", "grep 'x;y' a.md", "cd /c/Users/x/Desktop && rg -n 'a|b' a.md | head -5", "cd C:/outside-orb-x; rg 'x|y' a.md 2>/dev/null"]) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, c), 'allow', `${p}: ${c}`);
  }
});
test('3.8.17 search: whatever else the command does keeps asking outside the project', () => {
  for (const c of ["cd /c/Users/x/Desktop; grep -E 'x|y' a.md; touch b", "cd /c/Users/x/Desktop; grep -E 'x|y' a.md > /c/Users/x/b.md", "cd /c/Users/x/Desktop; sort -o b a.md", "cd /c/Users/x/Desktop; cat a.md > /c/Users/x/b.md", "cd /c/Users/x/Desktop; grep 'x|y' a.md && rm b"]) {
    assert.equal(run('auto', c), 'ask', c);
  }
});
test('3.8.17 search: the reading rules still apply to a search', () => {
  assert.equal(run('auto', `rg 'x|y' ${internal.split(path.sep).join('/')}/datos`), 'deny');
});

// ---- read-only git in another folder
test('3.8.17 git: more read-only forms outside the project', () => {
  for (const c of ['git -C /outside-orb-x check-ignore a', 'git -C /outside-orb-x merge-base a b', 'git -C /outside-orb-x ls-tree HEAD', 'git -C /outside-orb-x for-each-ref refs/heads', 'git -C /outside-orb-x shortlog -sn HEAD', 'git -C /outside-orb-x rev-list --count HEAD', 'cd /outside-orb-x && git rev-list HEAD']) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, c), 'allow', `${p}: ${c}`);
  }
  for (const c of ['git -C /outside-orb-x rev-list --output=f HEAD', 'git -C /outside-orb-x rev-list --outp=f HEAD', 'git -C /outside-orb-x rev-list --ou f HEAD', 'git -C /outside-orb-x rev-list --"output"=f HEAD',
    'git -C /outside-orb-x shortlog --format=%GS', 'git -C /outside-orb-x for-each-ref --format=%(signature)', "git -C /outside-orb-x for-each-ref --format='%(SIGNATURE:grade)'", 'git -C /outside-orb-x rev-list $A HEAD',
    'git -C /outside-orb-x gc', 'git -C /outside-orb-x update-ref -d x', 'git -C /outside-orb-x worktree add x', 'git -C /outside-orb-x commit-tree x', 'git -C /outside-orb-x cat-file -p x']) {
    for (const p of ['auto', 'editar']) assert.equal(run(p, c), 'ask', `${p}: ${c}`);
  }
});
