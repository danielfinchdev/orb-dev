// Agents inside WSL (3.8.25): finding the distros, mapping paths between Windows and a distro, building the one argv that
// starts a program in a distro, and the pieces of the git-push barrier a Linux agent gets in its environment.
// Nothing here starts a distro: `wsl.exe -l -v` only reads the list, and Orb never installs WSL or a distro.
import { execFile } from 'node:child_process';
import { pushBarrierEnv } from './push-barrier-env.mjs';

// Distros that are not for the user's own work (Docker's), and names wsl.exe could never give.
const HIDDEN = /^docker-desktop(-data)?$/i;
const DISTRO = /^[\w][\w.\- ]{0,63}$/;

// wsl.exe writes its lists in UTF-16LE (with or without a BOM) even into a pipe, and some builds give plain bytes with NULs
// between the letters. → text, whatever came.
export function decodeWslOutput(buf) {
  if (typeof buf === 'string') return buf.replace(/\0/g, '');
  if (!buf || !buf.length) return '';
  const b = Buffer.from(buf);
  if (b.length >= 2 && b[0] === 0xff && b[1] === 0xfe) return b.subarray(2).toString('utf16le');
  const sample = b.subarray(0, Math.min(b.length, 64));
  const nuls = sample.filter((x) => x === 0).length;
  if (nuls >= sample.length / 4) return b.toString('utf16le');
  return b.toString('utf8').replace(/\0/g, '');
}

// `wsl.exe -l -v`: «  NAME   STATE   VERSION» then «* Ubuntu   Running   2». The header is translated, so lines are read by shape:
// an optional «*», a name, a state and a number. → [{ name, state, version, isDefault }] without the hidden ones.
export function parseDistros(text) {
  const out = [];
  for (const raw of String(text ?? '').replace(/\r/g, '').split('\n')) {
    const m = /^\s*(\*)?\s*(\S.*?)\s{2,}(\S+)\s+([12])\s*$/.exec(raw);
    if (!m || !DISTRO.test(m[2]) || HIDDEN.test(m[2])) continue;
    out.push({ name: m[2], state: m[3], version: Number(m[4]), isDefault: Boolean(m[1]) });
  }
  return out;
}

export const runWsl = (file, args, { timeout = 5000 } = {}) => new Promise((resolve) => {
  try {
    execFile(file === 'wsl.exe' && process.env.SystemRoot ? `${process.env.SystemRoot}\\System32\\wsl.exe` : file, args, { windowsHide: true, timeout, maxBuffer: 1 << 20, encoding: 'buffer' }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, missing: error?.code === 'ENOENT', stdout, stderr }));
  } catch { resolve({ code: 1, missing: true, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }); }
});

// → { available, reason, distros }. reason: 'ok' | 'not-installed' | 'no-distros' | 'unsupported' (not Windows). Never throws.
// `exec` is the runner (tests give a fake wsl.exe); `win` is whether this is Windows.
export async function detectWsl({ exec = runWsl, win = process.platform === 'win32' } = {}) {
  if (!win) return { available: false, reason: 'unsupported', distros: [] };
  let r; try { r = await exec('wsl.exe', ['-l', '-v']); } catch { r = { code: 1, missing: true }; }
  if (r.missing) return { available: false, reason: 'not-installed', distros: [] };
  const distros = r.code === 0 ? parseDistros(decodeWslOutput(r.stdout)) : [];
  // wsl.exe exists on every Windows 11 as a stub that says «not installed» and exits 1
  if (r.code !== 0) return { available: false, reason: 'not-installed', distros: [] };
  return distros.length ? { available: true, reason: 'ok', distros } : { available: false, reason: 'no-distros', distros: [] };
}
let cached = null;
// What the window shows (and the launch path checks): cached for a minute, so the list is not asked at every redraw.
export async function wslStatus({ force = false, ...opts } = {}) {
  if (!force && cached && Date.now() - cached.at < 60_000 && !opts.exec) return cached.value;
  const value = await detectWsl(opts);
  if (!opts.exec) cached = { at: Date.now(), value };
  return value;
}

// ---- paths

// \\wsl$\<distro>\home\x or \\wsl.localhost\<distro>\home\x → { distro, path: '/home/x' }; null for anything else.
// Refuses `..`, a stray `/` mixed in and the \\?\ forms, so a path is only ever read one way.
export function uncToLinux(p) {
  const s = String(p ?? '');
  if (/[\0/]/.test(s)) return null;
  const m = /^\\\\wsl(?:\$|\.localhost)\\([^\\]+)((?:\\[^\\]+)*)\\?$/i.exec(s);
  if (!m || !DISTRO.test(m[1])) return null;
  const parts = m[2].split('\\').filter(Boolean);
  if (parts.some((x) => x === '..' || x === '.' || /[. ]$/.test(x))) return null;
  return { distro: m[1], path: `/${parts.join('/')}` };
}
// A Linux path of a distro as the UNC path Windows opens.
export function linuxToUnc(distro, p) {
  if (!DISTRO.test(String(distro)) || typeof p !== 'string' || !p.startsWith('/') || /[\0\\]/.test(p)) return null;
  const parts = p.split('/').filter(Boolean);
  if (parts.some((x) => x === '..' || x === '.')) return null;
  return `\\\\wsl.localhost\\${distro}${parts.map((x) => `\\${x}`).join('')}`;
}
// /mnt/c/Users/x → C:\Users\x (a door from the distro to Windows); null for any other path.
export function mntToWin(p) {
  const m = /^\/mnt\/([a-z])((?:\/[^/\0\\]+)*)\/?$/.exec(String(p ?? ''));
  if (!m) return null;
  const rest = m[2].split('/').filter(Boolean);
  if (rest.some((x) => x === '..' || x === '.')) return null;
  return `${m[1].toUpperCase()}:\\${rest.join('\\')}`;
}
// C:\Users\x → /mnt/c/Users/x
export function winToMnt(p) {
  const m = /^([a-z]):((?:\\[^\\/\0]+)*)\\?$/i.exec(String(p ?? ''));
  if (!m) return null;
  const rest = m[2].split('\\').filter(Boolean);
  if (rest.some((x) => x === '..' || x === '.')) return null;
  return `/mnt/${m[1].toLowerCase()}${rest.map((x) => `/${x}`).join('')}`;
}
// Linux paths keep their letter case: /home/Dan and /home/dan are two folders (the guard's `norm` for Windows lowers it).
export const normLinux = (p) => { const out = []; for (const s of String(p).split('/')) { if (!s || s === '.') continue; if (s === '..') out.pop(); else out.push(s); } return `/${out.join('/')}`; };
// Where a Linux path of a distro lies for the guard: a door to Windows, the distro's own Orb folder, a project, or elsewhere.
export function linuxZone(p, { projects = [], orbRoot = null } = {}) {
  const at = normLinux(p);
  if (/^\/mnt\/[a-z](\/|$)/.test(at)) return 'windows';
  const within = (root) => root && (at === normLinux(root) || at.startsWith(`${normLinux(root)}/`));
  if (within(orbRoot)) return 'orb';
  if (projects.some(within)) return 'project';
  return 'outside';
}

// ---- starting a program in a distro

// The one argv for `wsl.exe` that runs `bin` with `args` in `cwd` (a Linux path) of `distro`: no shell on any side, so a
// space, a quote or a `;` in an argument stays one word. Throws for a name or folder that could mean something else.
export function wslArgv({ distro, cwd, bin, args = [], user = null }) {
  if (!DISTRO.test(String(distro))) throw new Error('bad distro name');
  if (typeof cwd !== 'string' || !cwd.startsWith('/') || /[\0\\]/.test(cwd)) throw new Error('bad folder');
  if (typeof bin !== 'string' || !bin || /[\0\s]/.test(bin) || bin.startsWith('-')) throw new Error('bad program');
  if (args.some((a) => typeof a !== 'string' || a.includes('\0'))) throw new Error('bad argument');
  if (user != null && !/^[a-z_][\w-]{0,31}$/i.test(user)) throw new Error('bad user');
  return ['-d', distro, ...(user ? ['-u', user] : []), '--cd', cwd, '--exec', bin, ...args];
}

// ---- the push barrier inside a distro

// Environment variables for a Linux agent: git reads GIT_CONFIG_* on Linux the same way, so every push fails there too.
// `remotes` are read inside the distro (git of the distro), never from the Windows side.
// wsl.exe passes a Windows variable into Linux only when it is named in WSLENV, so the result carries it too (merged with the one in `base`).
export function wslPushEnv(remotes = [], base = {}) {
  const env = pushBarrierEnv({ remotes, base });
  const names = Object.keys(env);
  const have = String(base.WSLENV ?? '').split(':').filter(Boolean);
  env.WSLENV = [...have, ...names.filter((n) => !have.some((h) => h.split('/')[0] === n))].join(':');
  return env;
}
// The `git` that goes first in the agent's PATH (~/.orb/bin/git in the distro): refuses `push` (also after global options)
// and runs the real one for the rest. Defence in depth: a path to the real binary (/usr/bin/git push) skips it, so the
// environment barrier above is what really protects.
export const GIT_WRAPPER = `#!/bin/sh
# Orb: pushing is the user's to do. Everything else goes to the real git.
real=""
for d in /usr/local/bin /usr/bin /bin; do [ -x "$d/git" ] && real="$d/git" && break; done
[ -n "$real" ] || { echo "git not found" >&2; exit 127; }
skip=0
for a in "$@"; do
  if [ "$skip" = 1 ]; then
    skip=0
    case "$a" in alias.*) echo "Orb: git aliases are not allowed for agents" >&2; exit 1 ;; esac
    continue
  fi
  case "$a" in
    -c|-C|--git-dir|--work-tree|--namespace|--exec-path) skip=1 ;;
    -calias.*|--config-env=alias.*) echo "Orb: git aliases are not allowed for agents" >&2; exit 1 ;;
    -*) ;;
    push|send-pack|http-push|receive-pack) echo "Orb: git push is blocked for agents" >&2; exit 1 ;;
    *) al=$("$real" config --get "alias.$a" 2>/dev/null)
       case "$al" in *push*|*send-pack*|*receive-pack*|!*) echo "Orb: that git alias is not allowed for agents" >&2; exit 1 ;; esac
       break ;;
  esac
done
exec "$real" "$@"
`;
