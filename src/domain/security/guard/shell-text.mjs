// Text helpers shared by the guard rules: quote stripping, word splitting, shell unwrapping, statement
// splitting, environment expansion and the folders a compound command works in.
import fs from 'node:fs';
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
export const bare = (w) => String(w ?? '').replace(/^["'`]+|["'`,;]+$/g, '').replace(/^\d*[<>]+&?/, '').replace(/^[^=\\/]*=(?=.)/, '');
export function workDirs(command, cwd, read = words) {
  const out = [];
  let dir = cwd ? path.resolve(cwd) : null; let prev = dir; const stack = [];
  const resolveDir = (target) => {
    const t = winPath(bare(target));
    if (!t) return dir;
    if (t === '-') return prev;
    if (t === '~') return os.homedir();
    if (path.isAbsolute(t) || path.win32.isAbsolute(t)) return path.resolve(t);
    return dir ? path.resolve(dir, t) : null;
  };
  // `sure`: the folder a part runs in is known for certain. It holds from the start folder through plain literal `cd X`
  // joined by `&&` (the next part runs only if the cd worked); anything else that could leave the shell somewhere
  // else (`;`, `||`, a pipe, a subshell, a variable, a link) ends it, and the folder is then one of several.
  const quoted = quoteMap(String(command ?? ''));
  let sure = quoted !== null && Boolean(dir) && !process.env.CDPATH && !SURE_BLOCKERS.test(String(command ?? '')) && realFolder(dir);
  let afterCd = false; let sep = ''; let sepQuoted = false; let offset = 0;
  const pieces = String(command ?? '').split(/(\r?\n|[;&|(){}])/);
  for (let pi = 0; pi < pieces.length; pi++) {
    const part = pieces[pi];
    if (pi % 2 === 1) { sep += part; if (quoted?.[offset]) sepQuoted = true; offset += part.length; continue; }
    offset += part.length;
    let w = read(part).map(bare).filter(Boolean);
    // A shell inside the command: what it runs is read as part of this one.
    let wrapped = false;
    for (let i = 0; i < 4 && w.length && SHELL_CMD.test(w[0].replace(/^.*[\\/]/, '').replace(/\.exe$/i, '')); i++) {
      const at = w.findIndex((x, j) => j > 0 && RUN_FLAG.test(x));
      w = at > 0 ? w.slice(at + 1) : w.slice(1).filter((x) => !x.startsWith('-'));
      wrapped = true;
    }
    if (!w.length) continue;
    if (sure && (sepQuoted || (afterCd ? sep !== '&&' : !SURE_SEPARATORS.has(sep)))) sure = false;
    sep = ''; sepQuoted = false;
    if (wrapped) sure = false;
    out.push({ dir, words: w, moved: dir !== (cwd ? path.resolve(cwd) : null), text: part, sure });
    afterCd = false;
    const first = w[0].replace(/^@/, '');
    const glued = /^(cd|chdir)([\\/.].*)$/i.exec(first); // cmd: cd.. and cd\folder
    const cmd = glued ? glued[1] : first;
    if (CD_CMD.test(cmd)) {
      const args = glued ? [glued[2]] : w.slice(1);
      let target = null;
      for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (/^-(path|literalpath)$/i.test(a)) { target = args[i + 1] ?? null; break; }
        if (/^(\/d|-[a-z]+|--)$/i.test(a)) continue;
        target = a; break;
      }
      // cd alone: bash and PowerShell go to the home folder, so later relative paths must resolve there.
      if (target === null) target = '~';
      const next = resolveDir(target);
      if (/^(pushd|push-location)$/i.test(cmd)) stack.push(dir);
      // the plain form only: `cd X` with one literal folder that is where it says (no link, no 8.3 name, same drive)
      if (sure && !glued && /^(cd|chdir)$/i.test(cmd) && args.length === 1 && args[0] === target && literalFolder(target) && next && sameDrive(dir, next) && realFolder(next)) afterCd = true;
      else sure = false;
      prev = dir; dir = next;
      out.push({ dir, words: [], moved: true, text: '', sure });
    } else if (POP_CMD.test(cmd)) { sure = false; prev = dir; dir = stack.length ? stack.pop() : dir; out.push({ dir, words: [], moved: true, text: '', sure }); }
  }
  return out;
}
const SURE_SEPARATORS = new Set(['', '&&', ';', '\n', '\r\n', '||']);
// anything that can send a `cd` or the paths after it somewhere the text does not say
const SURE_BLOCKERS = /[`(){}]|\$[({]|CDPATH|\b(?:function|alias|trap|pushd|popd|push-location|pop-location|set-location|eval|source)\b|(?:^|[\s;&|])sl\s/i;
// a folder written out in full: no variable, glob, `~`, `-` or switch, and `..` only at the start (after a link, `..` is not
// the parent of the text)
const literalFolder = (t) => {
  if (!/^[^$%`*?~<>|!^]+$/.test(t) || /^(-|\/d)$/i.test(t)) return false;
  let normal = false;
  for (const seg of t.split(/[\\/]+/).filter(Boolean)) {
    if (seg === '..' && normal) return false;
    if (seg !== '..' && seg !== '.') normal = true;
  }
  return true;
};
const sameDrive = (a, b) => path.parse(a).root.toLowerCase() === path.parse(b).root.toLowerCase();
// a folder that is where its path says: no link, junction or 8.3 name up to the nearest folder that exists
const realFolder = (p) => {
  let at = path.resolve(p);
  for (let i = 0; i < 64; i++) {
    try { return at.replace(/\\+$/, '').toLowerCase() === fs.realpathSync.native(at).replace(/\\+$/, '').toLowerCase(); } catch { /* not there: its parent */ }
    try { if (fs.lstatSync(at).isSymbolicLink()) return false; } catch { /* not a link */ }
    const up = path.dirname(at); if (up === at) return false;
    at = up;
  }
  return false;
};
// which characters of the command are inside quotes; null when the quoting is not plain (unbalanced, escaped quotes)
function quoteMap(text) {
  if (/`|\\["']/.test(text)) return null;
  const map = new Uint8Array(text.length); let q = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { map[i] = 1; if (ch === q) q = null; } else if (ch === '"' || ch === "'") { q = ch; map[i] = 1; }
  }
  return q ? null : map;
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
// The statements of a line cut at ; | & and new lines outside quotes, each with its words and their offsets
// [{ from, to, words: [{ w, start, end }] }]. Exact only where bash and PowerShell read the line the same way: balanced
// quotes, no backtick or escaped quote, no bracket or `$(` outside single quotes. null otherwise.
export function cutStatements(command) {
  const c = String(command ?? '');
  if (/`|\["']/.test(c)) return null;
  const cuts = []; let q = null; let start = 0;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (q === "'") { if (ch === "'") q = null; continue; }
    if (q === '"') { if (ch === '"') q = null; else if (ch === '$' && c[i + 1] === '(') return null; continue; }
    if (ch === '"' || ch === "'") { q = ch; continue; }
    if ((ch === '$' && c[i + 1] === '(') || ch === '(' || ch === ')' || ch === '{' || ch === '}') return null;
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r' || (ch === '&' && !/[<>]/.test(c[i - 1] ?? '') && c[i + 1] !== '>')) { cuts.push([start, i]); start = i + 1; }
  }
  if (q) return null;
  cuts.push([start, c.length]);
  return cuts.map(([from, to]) => ({ from, to, words: [...c.slice(from, to).matchAll(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g)].map((m) => ({ w: m[0], start: from + m.index, end: from + m.index + m[0].length })) }));
}
