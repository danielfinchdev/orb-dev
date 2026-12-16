// Running Claude Code inside a WSL distro. The guard keeps running in Orb's engine on Windows (canUseTool and the hook judge what
// the agent asks for), so this file does three things: it checks the distro can run the agent protected (refusing otherwise), it
// builds the one `wsl.exe` command that starts it, and it shows the guard the agent's Linux paths as the Windows paths the guard knows.
import { spawn as nodeSpawn } from 'node:child_process';
import { tr } from '../platform/context.mjs';
import { detectWsl, runWsl, decodeWslOutput, uncToLinux, linuxToUnc, mntToWin, winToMnt, normLinux, wslArgv } from '../platform/wsl.mjs';
import { pushBarrierEnv } from '../platform/push-barrier-env.mjs';

const refuse = (code, vars = {}) => Object.assign(new Error(tr(`msg.wsl.refuse.${code}`, vars)), { userFacing: true, code });
const SAFE_PATH = /^\/[\w./+@-]+$/;

// Fixed scripts (no user text is ever put in them: values arrive as positional arguments or environment).
// What the distro has, read the way the agent will run: a login shell, so a node installed by nvm shows up in PATH.
const PROBE = 'printf "claude=%s\\n" "$(command -v claude)"; printf "git=%s\\n" "$(command -v git)"; printf "home=%s\\n" "$HOME"; printf "uid=%s\\n" "$(id -u)"; printf "path=%s\\n" "$PATH"; [ -e /proc/sys/fs/binfmt_misc/WSLInterop ] && echo interop=1; exit 0';
// Does this git clear an earlier pushurl (needed for the barrier)? Asked of the git itself, like git-barrier.mjs does on Windows.
const CLEARS = 'd=$(mktemp -d) || exit 2; trap \'rm -rf "$d"\' EXIT; export HOME="$d" GIT_CONFIG_NOSYSTEM=1 XDG_CONFIG_HOME="$d"; "$1" init -q "$d/r" || exit 2; cd "$d/r" || exit 2; "$1" remote add t https://example.invalid/r || exit 2; GIT_CONFIG_COUNT=3 GIT_CONFIG_KEY_0=remote.t.pushurl GIT_CONFIG_VALUE_0=https://example.invalid/first GIT_CONFIG_KEY_1=remote.t.pushurl GIT_CONFIG_VALUE_1= GIT_CONFIG_KEY_2=remote.t.pushurl GIT_CONFIG_VALUE_2=orb-blocked://blocked "$1" remote get-url --push t';

// Interop must be really off (a text gate is not a barrier: globs, copied or renamed programs and scripts get around it).
const WHOAMI = '/mnt/c/Windows/System32/whoami.exe';
// `[interop] enabled=false` in the text of /etc/wsl.conf (comments and spacing allowed)
export function interopOffInConf(conf) {
  let inSection = false;
  for (const raw of String(conf ?? '').split(/\r?\n/)) {
    const line = raw.replace(/[#;].*$/, '').trim();
    const sec = /^\[(.+)\]$/.exec(line);
    if (sec) { inSection = sec[1].trim().toLowerCase() === 'interop'; continue; }
    if (inSection && /^enabled\s*=\s*false$/i.test(line)) return true;
  }
  return false;
}
const text = (r) => decodeWslOutput(r?.stdout).replace(/\r/g, '');
const inDistro = (exec, distro, args, { cwd = null, timeout = 20_000 } = {}) => exec('wsl.exe', ['-d', distro, ...(cwd ? ['--cd', cwd] : []), '--exec', ...args], { timeout });

// The folder of a project as the distro sees it: a project inside the distro (\\wsl.localhost\<distro>\…) or on a drive (/mnt/c/…).
export function linuxCwd(cwd, distro) {
  const u = uncToLinux(cwd);
  if (u) return u.distro.toLowerCase() === String(distro).toLowerCase() ? u.path : null;
  return winToMnt(cwd);
}
// A Linux path the agent reports → the Windows path the guard judges: /mnt/<drive>/… is that drive, anything else in the distro is
// its \\wsl.localhost path (so outside the project it is judged like any folder outside it). Relative paths start from `cwd`.
// null for a path that cannot be told exactly (a NUL, `..` past the root): the caller treats it as closed.
export function toWinPath(distro, p, cwd = '/') {
  if (typeof p !== 'string' || p.includes('\0')) return null;
  if (/^[A-Za-z]:[\\/]/.test(p) || p.startsWith('\\\\')) return p; // already a Windows spelling: the guard knows it
  const abs = p.startsWith('/') ? p : `${String(cwd).replace(/\/+$/, '')}/${p}`;
  const at = normLinux(abs);
  return mntToWin(at) ?? linuxToUnc(distro, at);
}

// What the agent may run for itself: its own settings and nothing of this PC's. A name here is passed only when Orb already put
// it in the agent's environment (Orb's own variables, the agent's key the owner stored); the account's Windows folders and
// tokens stay out, and the distro keeps its own login in ~/.claude.
const FORWARD = /^(?:ORB_[A-Z0-9_]+|ANTHROPIC_(?:API_KEY|BASE_URL|MODEL|SMALL_FAST_MODEL|CUSTOM_HEADERS)|CLAUDE_CODE_(?:ENTRYPOINT|DISABLE_[A-Z_]+|EXPERIMENTAL_[A-Z_]+|MAX_OUTPUT_TOKENS)|CLAUDE_AGENT_SDK_[A-Z_]+|DISABLE_[A-Z_]+|LANG|LC_ALL|TERM)$/;
const NEVER = /^(?:GH_|GITHUB_|GITLAB_|SSH_|GIT_|OPENAI_|CODEX_|AWS_|AZURE_|GOOGLE_|NPM_|NODE_AUTH|WSL|PATH$|HOME$|USERPROFILE|APPDATA|LOCALAPPDATA)/i;
export function forwardEnv(env, extraNames = []) {
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) {
    if (typeof v !== 'string' || v.includes('\0') || NEVER.test(k)) continue;
    if (FORWARD.test(k) || (extraNames.includes(k) && /^[A-Z][A-Z0-9_]*$/.test(k))) out[k] = v;
  }
  return out;
}

// A Windows path (or a flag's value) in the agent's arguments → the path in the distro; anything else is left alone.
export function linuxArgs(args, distro) {
  const one = (v) => {
    if (/^[A-Za-z]:[\\/]/.test(v)) return winToMnt(v.replace(/\//g, '\\')) ?? v;
    const u = uncToLinux(v.replace(/\//g, '\\'));
    if (v.startsWith('\\\\') || v.startsWith('//')) { if (!u || u.distro.toLowerCase() !== String(distro).toLowerCase()) throw refuse('foreignPath'); return u.path; }
    return v;
  };
  return args.map((a) => { const m = /^(--[\w-]+=)(.*)$/s.exec(a); return m ? m[1] + one(m[2]) : one(a); });
}

// The check made before every launch (and when the setting is turned on). Resolves the plan or throws a refusal that says why:
// an agent in a distro never runs without the push barrier, so anything that cannot be guaranteed stops here.
export async function prepareWsl({ distro, cwd, exec = runWsl, win = process.platform === 'win32' }) {
  if (!win) throw refuse('windows');
  const found = await detectWsl({ exec, win });
  const d = found.distros.find((x) => x.name.toLowerCase() === String(distro).toLowerCase());
  if (!found.available || !d) throw refuse('noDistro', { distro });
  if (d.version !== 2) throw refuse('wsl1', { distro });
  const cwdLinux = linuxCwd(cwd, d.name);
  if (!cwdLinux) throw refuse('folder', { distro: d.name });
  const probe = Object.fromEntries(text(await inDistro(exec, d.name, ['sh', '-lc', PROBE])).split('\n').map((l) => { const i = l.indexOf('='); return i > 0 ? [l.slice(0, i), l.slice(i + 1)] : null; }).filter(Boolean));
  if (!probe.claude || !SAFE_PATH.test(probe.claude)) throw refuse('noClaude', { distro: d.name });
  if (!probe.git || !SAFE_PATH.test(probe.git)) throw refuse('noGit', { distro: d.name });
  if (probe.uid !== undefined && probe.uid.trim() === '0') throw refuse('root', { distro: d.name });
  if (!/^\d+$/.test(probe.uid ?? '')) throw refuse('root', { distro: d.name });
  // Interop off, by the distro's own settings and by trying: a Windows program started from inside would reach git.exe, gh and
  // PowerShell with the owner's credentials and without the push barrier. Both attempts use fixed argv (no shell).
  const conf = await inDistro(exec, d.name, ['cat', '/etc/wsl.conf']);
  if (conf.code !== 0 || !interopOffInConf(text(conf))) throw refuse('interop', { distro: d.name });
  const direct = await inDistro(exec, d.name, [WHOAMI]);
  const viaInit = await inDistro(exec, d.name, ['/init', WHOAMI]);
  // proof of failure is a non-zero exit AND no output at all: anything printed may be a Windows user name
  if ([direct, viaInit].some((r) => r.code === 0 || text(r).trim() !== '')) throw refuse('interop', { distro: d.name });
  const home = SAFE_PATH.test(probe.home ?? '') ? probe.home : null;
  if (!home) throw refuse('noHome', { distro: d.name });
  // Windows folders (/mnt/c/…, appended by interop) never lead the agent's PATH, and an odd segment is dropped rather than quoted
  const dirs = [probe.claude.slice(0, probe.claude.lastIndexOf('/')) || '/', ...String(probe.path ?? '').split(':')].filter((s, i, all) => SAFE_PATH.test(s) && !s.startsWith('/mnt/') && all.indexOf(s) === i);
  // the barrier, from the git of the distro and the remotes it reads there
  const clears = await inDistro(exec, d.name, ['sh', '-c', CLEARS, 'sh', probe.git]);
  if (clears.code !== 0 || text(clears).trim().split('\n').pop() !== 'orb-blocked://blocked') throw refuse('noBarrier', { distro: d.name });
  const remotes = await inDistro(exec, d.name, ['env', 'LC_ALL=C', probe.git, 'remote'], { cwd: cwdLinux });
  const noRepo = remotes.code !== 0 && /not a git repository/i.test(decodeWslOutput(remotes.stderr));
  if (remotes.code !== 0 && !noRepo) throw refuse('noBarrier', { distro: d.name });
  let barrier;
  try { barrier = pushBarrierEnv({ remotes: noRepo ? [] : text(remotes).split('\n').filter(Boolean) }); } catch { throw refuse('noBarrier', { distro: d.name }); }
  return { distro: d.name, bin: probe.claude, git: probe.git, home, path: dirs.join(':'), cwdLinux, barrier, interop: false };
}

// The command that starts `claude` in the distro: `wsl.exe -d D --cd <folder> --exec sh -c <fixed script> sh <KEY=value…> claude <args>`.
// The script only runs `env -i`, so the agent starts with nothing but HOME, PATH, the barrier and the names forwarded below (a
// secret travels in the environment through WSLENV, never in a command line). Nothing from the arguments is read by a shell.
export function wslSpawnPlan(plan, { args = [], env = {}, extraNames = [], windowsEnv = process.env }) {
  const pass = forwardEnv(env, extraNames);
  const names = Object.keys(pass);
  const fixed = [`HOME=${plan.home}`, `PATH=${plan.path}`, ...Object.entries(plan.barrier).map(([k, v]) => `${k}=${v}`)];
  const script = `exec env -i ${[...names.map((n) => `${n}="$${n}"`), '"$@"'].join(' ')}`;
  const argv = wslArgv({ distro: plan.distro, cwd: plan.cwdLinux, bin: 'sh', args: ['-c', script, 'sh', ...fixed, plan.bin, ...linuxArgs(args, plan.distro)] });
  // wsl.exe's own environment: what Windows needs to find the distro, and the forwarded values
  const keep = ['SystemRoot', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP'];
  const out = {};
  for (const k of keep) if (windowsEnv[k] !== undefined) out[k] = windowsEnv[k];
  Object.assign(out, pass);
  if (names.length) out.WSLENV = names.join(':');
  const root = windowsEnv.SystemRoot ?? windowsEnv.SYSTEMROOT;
  return { file: root ? `${root}\\System32\\wsl.exe` : 'wsl.exe', args: argv, env: out };
}

// The SDK's `spawnClaudeCodeProcess` hook: `command`/`args` are the Windows launch (a script for node comes first and is dropped:
// the distro's own claude runs instead). The child is the wsl.exe process; killTree on it ends the session.
export function spawnInDistro(plan, opts, { spawn = nodeSpawn, extraNames = [], windowsEnv } = {}) {
  const base = String(opts.command ?? '').replace(/^.*[\\/]/, '').toLowerCase();
  const args = /^(?:node|bun)(?:\.exe)?$/.test(base) && /\.(?:m?js|cjs)$/i.test(opts.args?.[0] ?? '') ? opts.args.slice(1) : opts.args ?? [];
  const run = wslSpawnPlan(plan, { args, env: opts.env, extraNames, ...(windowsEnv ? { windowsEnv } : {}) });
  return spawn(run.file, run.args, { env: run.env, signal: opts.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], shell: false });
}

// ---- links: resolved by the distro itself (Windows cannot follow a Linux symlink)
// → Map(path as the agent wrote it → real Linux path, or null when it could not be told: the guard then treats it as closed).
export async function resolveInDistro({ distro, cwdLinux, paths, exec = runWsl }) {
  const out = new Map();
  for (const p of new Set(paths)) {
    if (typeof p !== 'string' || !p || p.includes('\0') || /^[A-Za-z]:[\\/]|^\\\\/.test(p)) { out.set(p, null); continue; }
    const abs = p.startsWith('/') ? p : `${cwdLinux.replace(/\/+$/, '')}/${p}`;
    try {
      const r = await exec('wsl.exe', ['-d', distro, '--exec', 'realpath', '-m', '--', abs], { timeout: 10_000 });
      const line = r.code === 0 ? text(r).split('\n')[0].trim() : '';
      out.set(p, line.startsWith('/') && !line.includes('\0') ? line : null);
    } catch { out.set(p, null); }
  }
  return out;
}

// ---- what the guard sees

// Windows programs started from the distro (interop) and programs kept on a Windows drive: the push barrier, the guard's other
// rules and Orb's folders are all made for the Linux side, so these are closed.
const EXE = /(?:^|[\s;&|()<>`'"=/\\])[^\s;&|()<>`'"]*\.(?:exe|bat|cmd|ps1|msi)(?![\w.-])/i;
const MNT_START = /(?:^|[;&|(`\n]|&&|\|\|)\s*(?:[\w.-]+=\S*\s+)*["']?\/mnt\/[a-z]\//;
export function wslGate(tool, toolInput) {
  if (/^bash$/i.test(String(tool)) || typeof toolInput?.command === 'string') {
    const c = String(toolInput?.command ?? '');
    if (EXE.test(c) || MNT_START.test(c) || /\bwslpath\b[^;|&\n]*-w\b[^;|&\n]*\|[^;|&\n]*\b(?:sh|bash)\b/.test(c)) return tr('msg.wsl.exeBlocked');
  }
  return null;
}
// The input as the guard reads it: paths become Windows paths. `cwd` is the Linux folder the agent starts in.
export function guardInput(distro, cwdLinux, base, resolved = null) {
  const closed = `\\\\wsl.localhost\\${distro}\\<unresolved>`;
  // with `resolved` (the distro's realpath) a path never resolved is closed: no guess from the text alone
  const toWin = (p) => { if (!resolved) return toWinPath(distro, p, cwdLinux) ?? closed; const r = resolved.get(p); return r ? toWinPath(distro, r, '/') ?? closed : closed; };
  const paths = base.paths.map(toWin);
  const patterns = base.patterns.map((p) => (typeof p === 'string' && p.startsWith('/') ? toWinPath(distro, p, cwdLinux) ?? p : p));
  return { ...base, paths, patterns };
}
