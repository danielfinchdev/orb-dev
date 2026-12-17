// Starting and stopping programs, the same way everywhere: where a program lives, a clean environment, stopping a whole
// process tree and reading what a short command prints.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const IS_WIN = process.platform === 'win32';

// First existing file of a list (null if none).
export const firstFile = (list) => list.find((f) => { try { return f && fs.statSync(f).isFile(); } catch { return false; } }) ?? null;

// Executables named `name` in PATH. On Windows only real .exe files are returned: .cmd/.bat shims would need a shell,
// and a shell would re-interpret the prompt and paths (Node refuses them without shell:true since CVE-2024-27980).
export function inPath(name, env = process.env) {
  const dirs = String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const names = IS_WIN ? [`${name}.exe`] : [name];
  const found = [];
  for (const dir of dirs) for (const n of names) { const f = path.join(dir, n); if (firstFile([f])) found.push(f); }
  return found;
}
// Folders in PATH that hold an npm shim (name.cmd): the real binary lives under <dir>/node_modules/<package>.
const shimDirs = (name, env = process.env) => String(env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean)
  .filter((dir) => firstFile([path.join(dir, `${name}.cmd`), path.join(dir, name)]));

export const userHome = () => process.env.USERPROFILE || os.homedir();

// Every AppData that can hold the agents: this user's, and copies moved to another drive to free space on C: (an
// <drive>:\AppData, <drive>:\<folder>\AppData or <drive>:\<folder>\<folder>\AppData with Roaming or Local inside, such as
// D:\ComputerApps\AppData), where PATH may still point to the old place. Found once per process (a spun-down disk or a
// network drive froze the engine for seconds every minute); forgetAppData() asks again (Ajustes › Agentes).
const SKIP_DIRS = /^(\$.*|\..*|windows|program files.*|programdata|users|system volume information|recovery|perflogs|node_modules|msocache|intel|amd|nvidia|wpsystem|windowsapps|xboxgames)$/i;
let appDataCache = null;
export const forgetAppData = () => { appDataCache = null; };
export function appDataDirs() {
  if (appDataCache) return appDataCache.list;
  const home = userHome();
  const list = [{ roaming: process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming'), local: process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local') }];
  if (IS_WIN) {
    const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
    const subdirs = (p) => { try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP_DIRS.test(e.name)).map((e) => path.join(p, e.name)); } catch { return []; } };
    const roots = 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((l) => `${l}:\\`).filter(isDir);
    const levels = roots.flatMap((root) => { const first = subdirs(root); return [root, ...first, ...first.flatMap(subdirs)]; });
    for (const dir of levels) {
      const appData = path.join(dir, 'AppData');
      if (!isDir(path.join(appData, 'Roaming')) && !isDir(path.join(appData, 'Local'))) continue;
      const entry = { roaming: path.join(appData, 'Roaming'), local: path.join(appData, 'Local') };
      if (!list.some((d) => d.roaming.toLowerCase() === entry.roaming.toLowerCase())) list.push(entry);
    }
  }
  appDataCache = { at: Date.now(), list };
  return list;
}
// npm's global folders (where `npm install -g` leaves the CLIs) in every AppData, plus those found through PATH.
export const npmPrefixes = (bin) => [...new Set([...appDataDirs().map((d) => path.join(d.roaming, 'npm')), ...shimDirs(bin)])];

// Environment of every agent process: only what Windows, git and the CLIs need. Secrets of the app's environment are not passed on.
const ENV_ALLOWED = /^(path|pathext|systemroot|systemdrive|windir|comspec|userprofile|homedrive|homepath|home|appdata|localappdata|programdata|temp|tmp|tmpdir|programfiles.*|programw6432|commonprogramfiles.*|commonprogramw6432|allusersprofile|public|username|userdomain|computername|os|processor_architecture|number_of_processors|psmodulepath|lang|language|lc_.*|tz|term|shell|user|logname|xdg_.*|http_proxy|https_proxy|no_proxy|node_extra_ca_certs|ssl_cert_file|claude_code_git_bash_path)$/i; // CODEX_HOME / CLAUDE_CONFIG_DIR are set per account, never inherited
// PATH with `dir` in front, under the variable's own spelling (Windows' «Path»): a second «PATH» key would be a different
// variable in the object the child's environment is made from.
export function pathWith(dir, env = process.env) {
  const key = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? (IS_WIN ? 'Path' : 'PATH');
  return { [key]: env[key] ? `${dir}${path.delimiter}${env[key]}` : dir };
}

export function cleanEnv(extra = {}) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) if (ENV_ALLOWED.test(key)) env[key] = value;
  return { ...env, ...extra };
}

// Stops a process and its children. Never throws (a failed kill must not take the engine down).
export function killTree(child) {
  if (!child?.pid || child.exitCode !== null) return;
  try {
    if (IS_WIN) { const k = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); k.on('error', () => {}); }
    else {
      // the agents start as leaders of their own process group (spawnAgent), so the whole group
      // goes, as taskkill /T does on Windows; a process that is not a leader (the SDK's own) only by itself. If the group
      // ignores the request, it is killed a few seconds later.
      const pid = child.pid;
      let group = true; try { process.kill(-pid, 'SIGTERM'); } catch { group = false; child.kill('SIGTERM'); }
      if (group) setTimeout(() => { try { process.kill(-pid, 'SIGKILL'); } catch { /* gone */ } }, 4000).unref?.();
    }
  } catch { /* already gone */ }
}

// what a short command prints (an agent listing its models): stdout only, clean environment, never throws. Resolves
// with null when the program fails or takes longer than timeoutMs (it is stopped then).
// The folder where the agents are asked for their models: an empty one of this process only (no project settings, no
// files planted by anyone else in the shared temp folder are picked up).
let emptyDir = null;
export function discoverDir() {
  if (emptyDir && fs.existsSync(emptyDir)) return emptyDir;
  try { emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-modelos-')); } catch { emptyDir = os.tmpdir(); }
  return emptyDir;
}

export function readOutput(cmd, args, { env = {}, cwd = discoverDir(), timeoutMs = 30000, max = 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    let out = ''; let done = false; let child;
    const finish = (value) => { if (done) return; done = true; clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { killTree(child); finish(null); }, timeoutMs);
    try { child = spawn(cmd, args, { cwd, env: cleanEnv(env), windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); } catch { finish(null); return; }
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (c) => { if (out.length < max) out += c; });
    child.on('error', () => finish(null));
    // 'close', not 'exit': by then everything the program printed has been read.
    child.on('close', (code) => finish(code === 0 ? out : null));
  });
}

// A promise that gives up after ms (with null), for the steps of a discovery that may hang.
export const within = (promise, ms) => Promise.race([promise, new Promise((resolve) => { setTimeout(() => resolve(null), ms).unref?.(); })]);

// The Node that runs Orb's own scripts for the agents: ORB_NODE when the app names one (the bundled node.exe), otherwise
// the engine's own runtime (the same Node).
export const nodeRuntime = () => process.env.ORB_NODE || process.execPath;
