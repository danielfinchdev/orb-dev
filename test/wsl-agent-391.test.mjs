// 3.9.1: Claude Code inside a WSL distro, with a fake wsl.exe and a fake SDK: the one argv that starts it (no shell on the
// Windows side), the environment that goes in, the guard reading Linux paths as Windows ones, Windows programs and git push
// refused from inside the distro, the setting refusing when the distro cannot be protected, and the child stopped with the session.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLive } from '../src/agents/claude.mjs';
import { prepareWsl, wslSpawnPlan, spawnInDistro, wslGate, toWinPath, linuxCwd, forwardEnv, linuxArgs, interopOffInConf, resolveInDistro } from '../src/agents/wsl.mjs';
import { normLinux } from '../src/platform/wsl.mjs';
import { projectRoots, insideProject } from '../src/domain/security/guard/project-writes.mjs';
import { wslMethods } from '../src/engine/api/wsl.mjs';
import { wslAgentRefusal } from '../src/engine/wsl-setting.mjs';

const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths" };
const utf16 = (t) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(t, 'utf16le')]);
const LIST = '  NAME      STATE   VERSION\r\n* Ubuntu    Running 2\r\n  Old       Stopped 1\r\n';
const CWD = '\\\\wsl.localhost\\Ubuntu\\home\\dan\\app';

// A wsl.exe that answers like a distro: `has` says what the distro lacks or does wrong.
function fakeWsl({ claude = '/home/dan/.nvm/bin/claude', git = '/usr/bin/git', clears = true, remotes = 'origin\n', repo = true, uid = '1000', conf = '[interop]\nenabled = false\n', winRuns = false, winOut = null, links = {} } = {}) {
  const calls = [];
  const exec = async (file, args) => {
    calls.push([file, ...args]);
    const out = (t, code = 0, err = '') => ({ code, stdout: Buffer.from(t), stderr: Buffer.from(err) });
    if (args[0] === '-l') return { code: 0, stdout: utf16(LIST), stderr: Buffer.alloc(0) };
    const at = args.indexOf('--exec'); const cmd = args.slice(at + 1);
    if (cmd[0] === 'sh' && cmd[1] === '-lc') return out(`${claude ? `claude=${claude}` : 'claude='}\ngit=${git ?? ''}\nhome=/home/dan\nuid=${uid}\npath=/usr/local/bin:/usr/bin:/mnt/c/Windows/System32:/home/dan/bin\ninterop=1\n`);
    if (cmd[0] === 'cat') return conf === null ? out('', 1) : out(conf);
    if (cmd[0] === '/mnt/c/Windows/System32/whoami.exe' || (cmd[0] === '/init' && cmd[1] === '/mnt/c/Windows/System32/whoami.exe')) return winOut ? out(winOut.stdout, winOut.code) : winRuns ? out('desktop\\dan\n') : out('', 1);
    if (cmd[0] === 'realpath') { let p = normLinux(cmd.at(-1)); for (const [from, to] of Object.entries(links)) if (p === from || p.startsWith(`${from}/`)) p = to + p.slice(from.length); return links.__fail ? out('', 1) : out(`${p}\n`); }
    if (cmd[0] === 'sh' && cmd[1] === '-c') return clears ? out('orb-blocked://blocked\n') : out('https://example.invalid/first\n');
    if (cmd[0] === 'env' && cmd.includes('remote')) return repo ? out(remotes) : out('', 128, 'fatal: not a git repository');
    return out('', 1);
  };
  return { exec, calls };
}

test('prepare: finds claude and git in the distro and builds the barrier from the remotes read there', async () => {
  const w = fakeWsl();
  const plan = await prepareWsl({ distro: 'Ubuntu', cwd: CWD, exec: w.exec, win: true });
  assert.equal(plan.bin, '/home/dan/.nvm/bin/claude'); assert.equal(plan.cwdLinux, '/home/dan/app'); assert.equal(plan.interop, false);
  assert.equal(plan.path.includes('/mnt/'), false, 'the Windows folders appended by interop never reach the agent PATH');
  assert.ok(plan.path.startsWith('/home/dan/.nvm/bin'));
  assert.equal(plan.barrier.GIT_CONFIG_COUNT, '3'); assert.equal(plan.barrier.GIT_CONFIG_KEY_1, 'remote.origin.pushurl');
  assert.deepEqual((await prepareWsl({ distro: 'ubuntu', cwd: 'C:\\proj', exec: w.exec, win: true })).cwdLinux, '/mnt/c/proj');
});

test('the setting refuses (nothing runs unprotected) when the distro lacks claude or git, cannot clear a pushurl, or is WSL 1', async () => {
  const why = (opts, w) => prepareWsl({ win: true, exec: w.exec, ...opts }).then(() => null, (e) => e.code);
  assert.equal(await why({ distro: 'Ubuntu', cwd: CWD }, fakeWsl({ claude: '' })), 'noClaude');
  assert.equal(await why({ distro: 'Ubuntu', cwd: CWD }, fakeWsl({ git: '' })), 'noGit');
  assert.equal(await why({ distro: 'Ubuntu', cwd: CWD }, fakeWsl({ clears: false })), 'noBarrier');
  assert.equal(await why({ distro: 'Old', cwd: CWD }, fakeWsl()), 'wsl1');
  assert.equal(await why({ distro: 'Nope', cwd: CWD }, fakeWsl()), 'noDistro');
  assert.equal(await why({ distro: 'Ubuntu', cwd: '\\\\wsl.localhost\\Debian\\home\\x' }, fakeWsl()), 'folder');
  assert.equal(await why({ distro: 'Ubuntu', cwd: CWD }, fakeWsl({ remotes: 'bad name\n' })), 'noBarrier');
  assert.equal(await why({ distro: 'Ubuntu', cwd: CWD, win: false }, fakeWsl()), 'windows');
});

test('interop must be really off, and the default user must not be root: anything else refuses', async () => {
  const why = (w) => prepareWsl({ distro: 'Ubuntu', cwd: CWD, win: true, exec: w.exec }).then(() => null, (e) => e.code);
  assert.equal(await why(fakeWsl({ conf: null })), 'interop', 'no wsl.conf: interop is on by default');
  assert.equal(await why(fakeWsl({ conf: '[interop]\nenabled=true\n' })), 'interop');
  assert.equal(await why(fakeWsl({ conf: '[automount]\nenabled=false\n' })), 'interop', 'another section');
  assert.equal(await why(fakeWsl({ winRuns: true })), 'interop', 'the conf says off but a Windows program still runs');
  assert.equal(await why(fakeWsl({ winOut: { code: 0, stdout: '' } })), 'interop', 'exit 0 without output: not proven to fail');
  assert.equal(await why(fakeWsl({ winOut: { code: 1, stdout: 'pc\\dan' } })), 'interop', 'a failing exit that still printed a user');
  assert.equal(await why(fakeWsl({ uid: '0' })), 'root');
  assert.equal(await why(fakeWsl({ uid: '' })), 'root');
  assert.equal(await why(fakeWsl()), null);
  assert.equal(interopOffInConf('# c\n[interop]\n enabled = FALSE # x\nappendWindowsPath=false'), true);
  const w = fakeWsl(); await prepareWsl({ distro: 'Ubuntu', cwd: CWD, win: true, exec: w.exec });
  assert.ok(w.calls.some((c) => c.at(-1) === '/mnt/c/Windows/System32/whoami.exe') && w.calls.some((c) => c.includes('/init')), 'both attempts are made, by fixed argv');
});

test('links are resolved by the distro; a failure closes the path; wsl.exe gets no Windows profile variables', async () => {
  const w = fakeWsl({ links: { '/home/dan/app/out': '/etc', '/home/dan/app/c': '/mnt/c/Users/d' } });
  const m = await resolveInDistro({ distro: 'Ubuntu', cwdLinux: '/home/dan/app', paths: ['out/passwd', '/home/dan/app/c/.ssh/id', 'src/a.js', 'C:\\x'], exec: w.exec });
  assert.deepEqual([...m.values()], ['/etc/passwd', '/mnt/c/Users/d/.ssh/id', '/home/dan/app/src/a.js', null]);
  assert.ok(w.calls.some((c) => c.slice(-4).join(' ') === 'realpath -m -- /home/dan/app/out/passwd'));
  assert.equal([...(await resolveInDistro({ distro: 'Ubuntu', cwdLinux: '/h', paths: ['x'], exec: fakeWsl({ links: { __fail: 1 } }).exec })).values()][0], null);
  const plan = await prepareWsl({ distro: 'Ubuntu', cwd: CWD, exec: w.exec, win: true });
  const run = wslSpawnPlan(plan, { args: [], env: {}, windowsEnv: { SystemRoot: 'C:\\Windows', USERPROFILE: 'C:\\U', APPDATA: 'a', LOCALAPPDATA: 'l' } });
  assert.deepEqual(Object.keys(run.env), ['SystemRoot']);
});

test('the folders of a distro are compared with their case: /home/dan/App is not /home/dan/app', () => {
  const roots = projectRoots({ projectDir: CWD, internalDir: 'C:\\Orb\\core' });
  assert.equal(insideProject(`${CWD}\\src\\a.js`, CWD, roots), true);
  assert.equal(insideProject('\\\\wsl.localhost\\ubuntu\\home\\dan\\app\\x', CWD, roots), true, 'the distro name is not case-sensitive');
  assert.equal(insideProject('\\\\wsl.localhost\\Ubuntu\\home\\dan\\App\\x', CWD, roots), false);
  assert.equal(insideProject('\\\\wsl.localhost\\Ubuntu\\home\\dan\\appx', CWD, roots), false);
});

test('argv: one wsl.exe call without a cmd/PowerShell layer; odd characters stay one word; only the whitelisted environment goes in', async () => {
  const plan = await prepareWsl({ distro: 'Ubuntu', cwd: CWD, exec: fakeWsl().exec, win: true });
  const env = { PATH: 'C:\\Windows', GH_TOKEN: 'ghp_x', SSH_AUTH_SOCK: 'x', OPENAI_API_KEY: 'sk-o', GITHUB_TOKEN: 't', CLAUDE_CONFIG_DIR: 'C:\\Users\\d\\.claude', ANTHROPIC_API_KEY: 'sk-ant-secret', ORB_AGENT: 'claude', MY_MCP: 'v' };
  const run = wslSpawnPlan(plan, { args: ['--print', 'a b; rm -rf / "q"', '--add-dir', 'C:\\Users\\d\\other', `--settings=${CWD}\\x`], env, extraNames: ['MY_MCP'], windowsEnv: { SystemRoot: 'C:\\Windows', LOCALAPPDATA: 'C:\\L', GH_TOKEN: 'leak' } });
  assert.equal(run.file, 'C:\\Windows\\System32\\wsl.exe');
  assert.deepEqual(run.args.slice(0, 7), ['-d', 'Ubuntu', '--cd', '/home/dan/app', '--exec', 'sh', '-c']);
  const script = run.args[7]; assert.equal(run.args[8], 'sh');
  assert.match(script, /^exec env -i ANTHROPIC_API_KEY="\$ANTHROPIC_API_KEY" ORB_AGENT="\$ORB_AGENT" MY_MCP="\$MY_MCP" "\$@"$/);
  const rest = run.args.slice(9);
  assert.ok(rest.includes('a b; rm -rf / "q"'), 'one word');
  assert.deepEqual(rest.slice(rest.indexOf('--add-dir')), ['--add-dir', '/mnt/c/Users/d/other', '--settings=/home/dan/app/x']);
  assert.ok(rest.includes('GIT_CONFIG_VALUE_1=') && rest.includes('url.orb-blocked://.pushInsteadOf'.replace(/^/, 'GIT_CONFIG_KEY_0=')), 'barrier variables present');
  assert.equal(rest[rest.indexOf('/home/dan/.nvm/bin/claude') - 0], '/home/dan/.nvm/bin/claude');
  const everything = JSON.stringify(run);
  for (const leak of ['ghp_x', 'sk-o', 'SSH_AUTH_SOCK', 'GITHUB_TOKEN', 'leak', 'CLAUDE_CONFIG_DIR']) assert.equal(everything.includes(leak), false, leak);
  assert.equal(run.env.ANTHROPIC_API_KEY, 'sk-ant-secret'); assert.equal(run.env.WSLENV, 'ANTHROPIC_API_KEY:ORB_AGENT:MY_MCP');
  assert.equal(run.args.join(' ').includes('sk-ant-secret'), false, 'a secret never goes in a command line');
  assert.deepEqual(Object.keys(forwardEnv({ GH_TOKEN: 'x', ORB_TASK_ID: '1', GIT_ASKPASS: 'x', WSLENV: 'x' })), ['ORB_TASK_ID']);
  assert.throws(() => linuxArgs(['\\\\wsl.localhost\\Debian\\x'], 'Ubuntu'), /otro equipo|another computer/i);
});

test('the SDK launch (command + script) is replaced, spawned without a shell, and the node script is dropped', async () => {
  const plan = await prepareWsl({ distro: 'Ubuntu', cwd: CWD, exec: fakeWsl().exec, win: true });
  let got; const spawn = (f, a, o) => { got = { f, a, o }; return { pid: 1 }; };
  spawnInDistro(plan, { command: 'C:\\n\\node.exe', args: ['C:\\sdk\\cli.js', '--print'], env: {}, signal: null }, { spawn, windowsEnv: { SystemRoot: 'C:\\Windows' } });
  assert.equal(got.o.shell, false); assert.equal(got.o.windowsHide, true);
  assert.equal(got.a.includes('C:\\sdk\\cli.js'), false); assert.ok(got.a.includes('--print'));
});

test('paths the agent reports: /mnt/<drive> is that drive, the distro\'s own are \\\\wsl.localhost ones, relative ones start from the folder', () => {
  assert.equal(toWinPath('Ubuntu', '/mnt/c/Users/d/.ssh/id_rsa'), 'C:\\Users\\d\\.ssh\\id_rsa');
  assert.equal(toWinPath('Ubuntu', '/etc/passwd'), '\\\\wsl.localhost\\Ubuntu\\etc\\passwd');
  assert.equal(toWinPath('Ubuntu', 'src/../x.js', '/home/dan/app'), '\\\\wsl.localhost\\Ubuntu\\home\\dan\\app\\x.js');
  assert.equal(toWinPath('Ubuntu', '../../etc/x', '/home/dan/app'), '\\\\wsl.localhost\\Ubuntu\\home\\etc\\x');
  assert.equal(linuxCwd('C:\\a b\\p', 'Ubuntu'), '/mnt/c/a b/p');
});

test('Windows programs and drive scripts are closed from inside the distro; plain Linux commands are not', () => {
  for (const c of ['cmd.exe /c dir', '/mnt/c/Program Files/Git/cmd/git.exe push', 'powershell.exe -c x', 'echo hi | explorer.exe .', 'FOO=1 /mnt/c/tools/run.sh', 'ls && /mnt/d/x/y', 'python -c "import os; os.system(\'notepad.exe\')"']) assert.ok(wslGate('Bash', { command: c }), c);
  for (const c of ['ls -la', 'curl https://example.com/a.exe.txt', 'cat /mnt/c/Users/d/notes.txt', 'git status', 'npm test']) assert.equal(wslGate('Bash', { command: c }), null, c);
});

// ---- through the adapter: the guard judges a Linux agent
function fakeSdk() {
  const state = { options: null, closed: false };
  const sdkQuery = ({ prompt, options }) => { state.options = options; return { async *[Symbol.asyncIterator]() { for await (const _m of prompt) yield { type: 'result', subtype: 'success', result: 'ok', session_id: 's1' }; }, setPermissionMode: async () => {}, interrupt: async () => {}, close() { state.closed = true; } }; };
  return { state, sdkQuery };
}
async function wslSession({ permission = 'editar', spawn, links } = {}) {
  const sdk = fakeSdk(); const events = [];
  const w = fakeWsl({ links });
  const live = createLive({ exe: { cmd: '/x/claude.exe' }, cwd: CWD, internalDir: 'C:\\Orb\\core', lang: 'es', permission, sdkQuery: sdk.sdkQuery, onEvent: (e) => events.push(e), userAsked: () => [], pushBarrier: true, wsl: { distro: 'Ubuntu', exec: w.exec, spawn } });
  const sending = live.send({ text: 'hi' }); await sending.catch(() => {});
  return { live, options: sdk.state.options, sdk: sdk.state, events, calls: w.calls };
}

test('through the adapter: Linux paths outside the project ask or are denied like Windows ones, .exe and git push are denied', WIN_ONLY, async () => {
  const s = await wslSession({ permission: 'editar' });
  assert.ok(s.options, 'it started');
  // a question to the owner is answered «no» at once and counted: «asked» tells apart a question from a silent pass
  let asked = 0; const seen = new Set();
  const t = setInterval(() => { for (const e of s.events) if (e.type === 'approval' && !seen.has(e.request.id)) { seen.add(e.request.id); asked++; s.live.respond(e.request.id, 'deny'); } }, 2);
  const can = (tool, input) => s.options.canUseTool(tool, input, { toolUseID: `t${Math.random()}` });
  const hook = (tool_name, tool_input) => s.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: `h${Math.random()}` });
  // Claude Code's own mode decides what is inside its folder (it runs in the distro); Orb's fixed limits read the Windows spelling
  const verdict = async (tool, input) => (await hook(tool, input)).hookSpecificOutput?.permissionDecision ?? 'pass';
  assert.equal(await verdict('Read', { file_path: '/mnt/c/Orb/core/datos/orb.db' }), 'deny', "Orb's core seen from the distro through /mnt/c");
  assert.equal(await verdict('Edit', { file_path: '/home/dan/app/src/a.js' }), 'pass', 'inside the project');
  let n = asked;
  for (const command of ['/mnt/c/Program Files/Git/cmd/git.exe push', 'cmd.exe /c git push']) {
    assert.equal((await can('Bash', { command })).behavior, 'deny', command);
    assert.equal((await hook('Bash', { command })).hookSpecificOutput.permissionDecision, 'deny', command);
  }
  for (const command of ['git push origin main', 'git -C . push', '/usr/bin/git push --force', 'gh pr merge 1']) {
    n = asked; const r = await hook('Bash', { command });
    assert.ok(r.hookSpecificOutput?.permissionDecision === 'deny' || asked > n, `${command} is never let through silently`);
  }
  clearInterval(t);
  s.live.close();
});

test('the old guard (read-only and test modes) reads the distro paths too', WIN_ONLY, async () => {
  const s = await wslSession({ permission: 'probar', links: { '/home/dan/app/shortcut': '/mnt/c/Orb/core' } });
  const can = (tool, input) => s.options.canUseTool(tool, input, { toolUseID: `t${Math.random()}` });
  assert.equal((await can('Write', { file_path: '/home/dan/app/a.js' })).behavior, 'deny');
  assert.equal((await can('Read', { file_path: '/mnt/c/Orb/core/datos/orb.db' })).behavior, 'deny', 'core through /mnt/c');
  assert.equal((await can('Read', { file_path: '/home/dan/app/shortcut/datos/orb.db' })).behavior, 'deny', 'a Linux link into Orb\'s core is judged by where it leads');
  assert.equal((await can('Bash', { command: 'cat /mnt/c/Orb/core/datos/orb.db' })).behavior, 'deny');
  assert.equal((await can('Read', { file_path: '/home/dan/app/a.js' })).behavior, 'allow');
  assert.equal((await can('Bash', { command: 'powershell.exe -c ls' })).behavior, 'deny');
  s.live.close();
});

test('git push is not allowed to pass quietly in the distro: the guard still asks for it as on Windows (the barrier is the second layer)', WIN_ONLY, async () => {
  const s = await wslSession({ permission: 'editar' });
  // an «ask» waits for the owner, so the hook is not awaited: it must either deny at once or raise an approval
  let h = null;
  s.options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git push origin main' }, tool_use_id: 'p1' }, undefined, { signal: AbortSignal.timeout(100) }).then((r) => { h = r; }, () => {});
  for (let i = 0; i < 100 && !h && !s.events.some((e) => e.type === 'approval'); i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(h?.hookSpecificOutput?.permissionDecision === 'deny' || s.events.some((e) => e.type === 'approval'), 'denied or asked, never silent');
  s.live.close();
});

test('the child is the wsl.exe process and it is stopped with the session; a failed check stops the start', WIN_ONLY, async () => {
  let spawned; const child = { pid: 2147483000, exitCode: null, stdin: null, stdout: null, stderr: null, kill() { this.killed = true; } };
  const s = await wslSession({ spawn: (f, a, o) => { spawned = { f, a, o }; return child; } });
  const proc = s.options.spawnClaudeCodeProcess({ command: '/x/claude.exe', args: ['--print'], cwd: CWD, env: { GH_TOKEN: 'x', ORB_AGENT: 'claude' }, signal: new AbortController().signal });
  assert.equal(proc, child); assert.equal(s.live.pid, 2147483000);
  assert.match(spawned.f, /wsl\.exe$/); assert.equal(spawned.o.shell, false);
  assert.equal(JSON.stringify(spawned).includes('GH_TOKEN'), false);
  s.live.close(); assert.equal(s.sdk.closed, true, 'the SDK query is closed and killTree is called on the child (pid known)');
  // an unprotected launch never happens: git too old → the start fails
  const events = []; const w = fakeWsl({ clears: false });
  const live = createLive({ exe: { cmd: 'x' }, cwd: CWD, internalDir: 'C:\\Orb\\core', lang: 'es', permission: 'editar', sdkQuery: fakeSdk().sdkQuery, onEvent: (e) => events.push(e), wsl: { distro: 'Ubuntu', exec: w.exec } });
  await live.send({ text: 'hi' }).catch(() => {});
  assert.ok(live.startFailed?.(), 'the start failed'); assert.match(live.startFailed().message, /git push/);
});

test('the setting: off by default, refused with the reason, saved when the distro passes, and only Claude may use it', async () => {
  const store = new Map(); const board = { settingJson: (k, v) => (v === undefined ? store.get(k) ?? null : (v === null ? store.delete(k) : store.set(k, v))) };
  const project = () => ({ name: 'App', path: CWD });
  const bad = wslMethods({ board, project, prepare: async () => { throw Object.assign(new Error('no claude'), { userFacing: true }); } });
  await assert.rejects(bad['projects.setWsl']({ name: 'App', distro: 'Ubuntu' }), /no claude/);
  assert.equal(store.size, 0);
  const calls = []; const ok = wslMethods({ board, project, prepare: async (a) => { calls.push(a); return {}; } });
  assert.equal((await ok['projects.setWsl']({ name: 'App', distro: 'Ubuntu' })).enabled, true);
  assert.deepEqual(calls, [{ distro: 'Ubuntu', cwd: CWD }]);
  assert.equal((await ok['projects.setWsl']({ name: 'App', distro: null })).enabled, false);
  assert.ok(wslAgentRefusal('codex', 'Ubuntu')); assert.match(wslAgentRefusal('codex', 'Ubuntu').message, /Claude Code/); assert.equal(wslAgentRefusal('claude', 'Ubuntu'), null);
});
