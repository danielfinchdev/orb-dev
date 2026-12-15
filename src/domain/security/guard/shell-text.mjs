// Text helpers shared by the guard rules: quote stripping, word splitting, shell unwrapping, statement
// splitting, environment expansion and the folders a compound command works in.
import os from 'node:os';
import path from 'node:path';

export const words = (s) => (s.match(/"(?:[^"\\]|\\.)*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])([\s\S]*)\1$/, '$2'));
// The same words as PowerShell reads double quotes: «\» escapes nothing, so «"C:\dir\"» ends at its quote.
export const psWords = (s) => (s.match(/"(?:[^"\x60]|\x60[\s\S])*"|'[^']*'|\S+/g) ?? []).map((w) => w.replace(/^(["'])([\s\S]*)\1$/, '$2'));
// The words of a command that may be paths (a=b and --opt=b give b), without quotes.
// the folders a command may name through the environment (%APPDATA%, $env:APPDATA, $APPDATA, ${env:APPDATA}, ~ and the
// like): written out, so the checks below see the real path (the copies of Orb's secrets live under %APPDATA%).
// HOMEDRIVE and HOMEPATH too (%HOMEDRIVE%%HOMEPATH% is the user's folder), and ANDROID_USER_HOME.
const ENV_DIRS = ['APPDATA', 'LOCALAPPDATA', 'USERPROFILE', 'HOME', 'HOMEDRIVE', 'HOMEPATH', 'ANDROID_USER_HOME', 'PROGRAMDATA', 'TEMP', 'TMP'];
export function expandEnv(command) {
  let t = String(command ?? '');
  for (const name of ENV_DIRS) {
    const value = process.env[name] ?? (name === 'HOME' || name === 'USERPROFILE' ? os.homedir() : null);
    if (!value) continue;
    t = t.replace(new RegExp(`%${name}%|\\$\\{env:${name}\\}|\\$env:${name}\\b|\\$\\{${name}\\}|\\$${name}\\b`, 'gi'), () => value);
  }
  return t.replace(/(^|[\s"'=(])~(?=[\\/])/g, (_m, pre) => `${pre}${os.homedir()}`);
}
export const pathWords = (command) => String(command ?? '').split(/[\s|&;<>()`]+/).map((w) => w.replace(/^["']+|["',]+$/g, '').replace(/^[^=]*=(?=.*[\\/~.])/, '')).filter((w) => /[\\/]|^~|^\.\.?$/.test(w));
// the folder each part of a command runs in. `cd`, `chdir`, `pushd`, `popd`, `Set-Location`, `sl`,
// `Push-Location` and `Pop-Location` (bash, cmd and PowerShell; also `cd..`, `cd\x` and `cd /d`) are followed from the
// agent's folder through ; && || & | new lines and brackets, and inside `cmd /c`, `bash -c` or `powershell -Command`.
// Quotes do not stop the split (a stray split only makes the check stricter). → [{ dir, words, moved }] (dir: null when
// it cannot be told; moved: a `cd` changed it).
const CD_CMD = /^(cd|chdir|pushd|set-location|sl|push-location)$/i;
const POP_CMD = /^(popd|pop-location)$/i;
const SHELL_CMD = /^(cmd|bash|sh|zsh|dash|powershell|pwsh|wsl)$/i;
const RUN_FLAG = /^(\/c|\/k|-c|-command|-commandwithargs)$/i;
// A Git Bash, Cygwin or WSL path of a Windows drive (/c/Users…, /cygdrive/c/…, /mnt/c/…) as Windows writes it.
export const winPath = (p) => (process.platform === 'win32' ? String(p).replace(/^\/(?:cygdrive\/|mnt\/)?([a-z])(?=\/|$)/i, (_m, d) => `${d.toUpperCase()}:`) : String(p));
// A path rooted with no drive (`\Orb`) lands on whatever drive the shell is on at that point: the folder the command
// started in, the drive Orb runs from, or one a bare `C:` switched to. It cannot be placed from the text, so every
// drive it may land on is a reading: the folder's, Orb's own and those of the folders being guarded (extra).
// Only Windows has drives: on Linux and macOS `/x` is simply absolute.
export const rootedNoDrive = (p) => process.platform === 'win32' && /^[\\/](?![\\/])/.test(String(p));
export const readings = (dir, p, extra = []) => {
  if (!rootedNoDrive(p)) return [p];
  const drives = [dir, process.cwd(), ...extra].map((d) => /^[a-z]:/i.exec(String(d ?? ''))?.[0]?.toUpperCase()).filter(Boolean);
  return drives.length ? [...new Set(drives)].map((d) => d + p) : [p];
};
export const bare =(w) => String(w ?? '').replace(/^["'`]+|["'`,;]+$/g, '').replace(/^\d*[<>]+&?/, '').replace(/^[^=\\/]*=(?=.)/, '');
// Besides the folder a part runs in when every cd worked (dir), each part says every folder it may really run in (alts: the
// start folder always, then each one a cd may have left it in, since a cd can fail and a ; goes on after it, while one
// after && only runs when it worked) and whether a cd it follows cannot be placed (unknown: $VAR, cd -, a substitution,
// command cd). rawWords: the words as typed, with options and NAME=value prefixes still in place; at/end: where the part
// sits in the command text.
const MAX_ALTS = 8;
const UNPLACED = /[$\x60%]|^-$/;
export function workDirs(command, cwd, read = words) {
  const out = [];
  const start = cwd ? path.resolve(cwd) : null;
  let dir = start; let prev = dir; const stack = [];
  // The same walk as if every `command cd` / `builtin cd` had not moved (it may fail and leave the shell where it was).
  let stay = start; let stayPrev = stay;
  let S = { dirs: start ? [start] : [], unknown: false };
  const resolveFrom = (base, target, back = prev) => {
    const t = winPath(bare(target));
    if (!t) return base;
    if (t === '-') return back;
    if (t === '~') return os.homedir();
    if (path.isAbsolute(t) || path.win32.isAbsolute(t)) return path.resolve(readings(base, t)[0]);
    return base ? path.resolve(base, t) : null;
  };
  const isAbs = (target) => { const t = winPath(bare(target)); return t === '~' || path.isAbsolute(t) || path.win32.isAbsolute(t); };
  const join = (a, b) => { const dirs = [...new Set([...a, ...b])]; return dirs.length > MAX_ALTS ? { dirs: dirs.slice(0, MAX_ALTS), over: true } : { dirs }; };
  const pieces = String(command ?? '').split(/(\r?\n|&&|\|\||[;&|(){}])/);
  let pos = 0;
  for (let k = 0; k < pieces.length; k += 2) {
    const part = pieces[k]; const sep = pieces[k + 1] ?? '';
    const partAt = pos; pos += part.length + sep.length;
    let toks = read(part).map((r) => ({ r, b: bare(r) })).filter((t) => t.b);
    // A shell inside the command: what it runs is read as part of this one.
    for (let i = 0; i < 4 && toks.length && SHELL_CMD.test(toks[0].b.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')); i++) {
      const at = toks.findIndex((x, j) => j > 0 && RUN_FLAG.test(x.b));
      toks = at > 0 ? toks.slice(at + 1) : toks.slice(1).filter((x) => !x.b.startsWith('-'));
    }
    if (!toks.length) continue;
    let w = toks.map((t) => t.b);
    const rawWords = toks.map((t) => t.r);
    const alts = [...new Set([...(start ? [start] : []), ...S.dirs])];
    out.push({ dir, stay, words: w, moved: dir !== start, alts, unknown: S.unknown, rawWords, at: partAt, end: partAt + part.length });
    // command cd / builtin cd: the same move, but where it goes cannot be read here
    let hidden = false;
    if (/^(command|builtin)$/i.test(w[0]) && w[1] && (CD_CMD.test(w[1]) || POP_CMD.test(w[1]))) { hidden = true; w = w.slice(1); }
    const first = w[0].replace(/^@/, '');
    const glued = /^(cd|chdir)([\\/.].*)$/i.exec(first); // cmd: cd.. and cd\folder
    // A bare `C:` (cmd) or `C:` / `C:;` (PowerShell) moves to that drive, to a folder the text cannot say: its root is
    // taken, and the move is unplaced.
    const drive = w.length === 1 && /^[a-z]:$/i.test(first) ? `${first}\\` : null;
    const cmd = drive ? 'cd' : glued ? glued[1] : first;
    if (CD_CMD.test(cmd)) {
      const args = drive ? [drive] : glued ? [glued[2]] : w.slice(1);
      let target = null;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (/^-(path|literalpath)$/i.test(a)) { target = args[i + 1] ?? null; break; }
        if (/^(\/d|-[a-z]+|--)$/i.test(a)) continue;
        target = a; break;
      }
      // cd alone: bash and PowerShell go to the home folder, so later relative paths must resolve there.
      if (target === null) target = '~';
      const next = resolveFrom(dir, target);
      // Git Bash's `/x` is under its own install folder, not on a drive the text names.
      const unplaced = hidden || Boolean(drive) || UNPLACED.test(bare(target)) || /[$`]/.test(part) || (process.platform === 'win32' && /^\/(?!\/)/.test(winPath(bare(target))));
      if (/^(pushd|push-location)$/i.test(cmd)) stack.push({ dir, S, stay });
      prev = dir; dir = next;
      if (!hidden) { const to = resolveFrom(stay, target, stayPrev); stayPrev = stay; stay = to; }
      // where it may leave the shell: a cd that cannot be placed leaves the folders as they are and marks them unknown
      const moved = unplaced ? S.dirs : S.dirs.map((d) => resolveFrom(d, target)).filter(Boolean);
      const unk = unplaced || (!isAbs(target) && S.unknown);
      if (sep === '&&') S = { dirs: moved.slice(0, MAX_ALTS), unknown: unk || moved.length > MAX_ALTS };
      else { const j = join(S.dirs, moved); S = { dirs: j.dirs, unknown: S.unknown || unk || Boolean(j.over) }; }
      out.push({ dir, stay, words: [], moved: true });
    } else if (POP_CMD.test(cmd)) {
      const back = stack.pop();
      prev = dir; dir = back ? back.dir : dir;
      if (!hidden) { stayPrev = stay; stay = back ? back.stay : stay; }
      const j = join(S.dirs, back ? back.S.dirs : []);
      S = { dirs: j.dirs, unknown: S.unknown || Boolean(back?.S.unknown) || hidden || Boolean(j.over) };
      out.push({ dir, stay, words: [], moved: true });
    }
  }
  return out;
}
// the same command with its quotes and escapes taken out
// (`pers''onal`, "pers"onal, PowerShell's `, cmd's ^, bash's \x between letters) is checked too: any of them that names
// a closed folder refuses it.
export const unquoted = (c) => String(c ?? '').replace(/['"`^]/g, '');
export const unescaped = (c) => unquoted(c).replace(/(?<=[A-Za-z0-9_.-])\\(?=[A-Za-z0-9_.-])/g, '');
// The same command with the separators inside quotes hidden, so a quoted pattern («a|b», «(x)») does not cut a
// command off from the folders it names. Used next to the plain split, never instead of it.
export const maskQuoted = (c) => String(c ?? '').replace(/"(?:[^"\x60]|\x60[\s\S])*"|'[^']*'/g, (q) => q.replace(/[;&|(){}\r\n]/g, '_'));
// In a single-quoted PowerShell string «\"» is literal text, a quote for the program's pattern. Cut at a bracket or a
// pipe, one standing alone was read as the path «\», the drive root. Only touched when the quoting is plain to read (no
// comments, backticks, here-strings, typographic or unpaired quotes) and only where it is a whole word of the split.
export function literalQuoteEscapes(command) {
  const c = String(command ?? ''); const strings = /"[^"]*"|'[^']*'/g;
  if (/[#\x60\u2018-\u201f]|@["']/.test(c) || /["']/.test(c.replace(strings, ''))) return c;
  return c.replace(strings, (q) => (q[0] === "'" ? q.replace(/(?<=[\s;&|(){}'])\\"(?=[\s;&|(){}'])/g, '"') : q));
}
export const unq = (w) => String(w ?? '').replace(/^(["'])([\s\S]*)\1$/, '$2');
// the last name as Windows opens it (`.env.`, `.env `, `.env::$DATA` and `id_rsa:x` are the file).
export const lastName = (p) => String(p ?? '').replace(/["']/g, '').replace(/[\\/]+$/, '')
  .replace(/(^|[\\/])([^\\/:]*):[^\\/]*$/, (m, sep, name) => (!sep && /^[a-z]$/i.test(name) ? m : `${sep}${name}`)).replace(/(?<=[^\\/.])[. ]+$/, '');
// The command inside a "powershell -Command '…'" wrapper (how Codex runs every command on Windows), or the command itself.
export function unwrapShell(command) {
  const c = String(command ?? '').trim();
  const m = c.match(/^(?:"[^"]*[\\/]|[^\s"]*[\\/])?(?:powershell|pwsh)(?:\.exe)?"?\s+(?:[-/]\w+\s+)*?(?:-command|-c)\s+(['"])([\s\S]*)\1\s*$/i);
  if (!m) return c;
  return m[1] === "'" ? m[2].replace(/''/g, "'") : m[2];
}
// The statements of a command line (split at ; && || and new lines, outside quotes, braces and brackets).
export function statements(command) {
  const s = String(command ?? ''); const out = []; let cur = ''; let quote = null; let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) { cur += ch; if (ch === quote) quote = null; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '{' || ch === '(') depth++;
    if ((ch === '}' || ch === ')') && depth > 0) depth--;
    if (!depth && (ch === ';' || ch === '\n' || ch === '\r' || ((ch === '&' || ch === '|') && s[i + 1] === ch))) { if (cur.trim()) out.push(cur.trim()); cur = ''; if (ch !== ';' && ch !== '\n' && ch !== '\r') i++; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}
// The folders the closed-folder rules judge a part from: the one it gets when every cd worked, and the one it has if the
// hidden `command cd`s before it moved nothing. Not the folders of a plain cd that may have failed: `cd src && grep x ..`
// would then read the project's parent, which may hold Orb's data, and be denied.
export const partDirs = (part) => [...new Set([part.dir, part.stay])];
