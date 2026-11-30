// Where a write really lands when the command names it through a variable the guard can read: a task's own temporary
// folder (TEMP and friends, which the engine hands to the agent) and a few plain variables (`$x = 'literal'`). Both are
// CLOSED WHITELISTS: anything outside the exact shapes leaves the text as it came and the guard keeps its ordinary verdict.
// The text with the variables written out (a «variant») is read only by the rules that place a write (inside the project,
// inside the task's folder, deleting folders); every other rule still reads the command as the agent wrote it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { norm } from './roots.mjs';
import { unq, workDirs } from './shell-text.mjs';
import { DELETERS, REDIRECT, inBuildDir, rawWriteTargets, resolveTarget, targetsOf } from './project-writes.mjs';
import { risksOf } from './risks.mjs';

export const TASK_TEMP_PARENT = 'orb-tareas';
const TEMP_NAMES = ['TEMP', 'TMP', 'TMPDIR', 'ORB_TASK_TEMP'];

// The folder the engine made for one task run (<os temp>/orb-tareas/<id>-<random>), checked on disk: a real folder, one
// level under that parent, not a link, and where it really is. Anything else: null (no folder of the task is known).
export function taskTempRoot(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return null;
    const real = fs.realpathSync.native(dir);
    if (!fs.statSync(real).isDirectory()) return null;
    const base = fs.realpathSync.native(path.join(fs.realpathSync.native(os.tmpdir()), TASK_TEMP_PARENT));
    const rel = path.relative(base, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) return null;
    return { dir: real, root: norm(real) };
  } catch { return null; }
}

// The shell a tool runs: the adapter says it when it knows (null: it does not), otherwise the tool's own name.
export function shellOf(tool, shell) {
  if (shell !== undefined) return shell === 'bash' || shell === 'powershell' ? shell : null;
  const name = String(tool ?? '').replace(/^mcp__[^_]+__/, '').toLowerCase();
  return name === 'bash' ? 'bash' : name === 'powershell' ? 'powershell' : null;
}

// Whether a path word is strictly inside the task's folder (not the folder itself), read on disk: links and junctions
// followed, `..` never accepted, no UNC or device path, no variable left in it.
export function insideTaskTemp(word, dir, tt) {
  const w = unq(String(word ?? '').trim());
  if (!tt || !w || /[$%`*?[\]]/.test(w) || /^[\\/]{2}/.test(w) || /(^|[\\/])\.\.([\\/]|$)/.test(w)) return false;
  const full = resolveTarget(w, dir);
  return Boolean(full) && full.startsWith(`${tt.root}\\`);
}
// The same for a word that ends in a glob (`$TEMP/*`, `x/*.log`): its contents, never anything beside it.
function insideTaskTempGlob(word, dir, tt) {
  const w = unq(String(word ?? '').trim());
  const m = /^(.*?)[\\/]([^\\/]*[*?][^\\/]*)$/.exec(w);
  if (!m || /^\./.test(m[2]) || /[[\]]/.test(m[2]) || /[*?[\]$%`]/.test(m[1])) return insideTaskTemp(w, dir, tt);
  if (!m[1] || /(^|[\\/])\.\.([\\/]|$)/.test(m[1]) || /^[\\/]{2}/.test(m[1])) return false;
  const full = resolveTarget(m[1], dir);
  return Boolean(full) && (full === tt.root || full.startsWith(`${tt.root}\\`));
}

// Where a `$( … )` that starts at `at` (its parenthesis) ends, quotes inside it read as the shell reads them; -1 when unclear.
// What is inside is left alone: no variable there is written out.
function skipSubst(text, at, shell) {
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    const ch = text[i];
    if (ch === '(') depth++;
    else if (ch === ')') { if (--depth === 0) return i + 1; }
    else if (ch === "'") { const j = text.indexOf("'", i + 1); if (j < 0) return -1; i = j; }
    else if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === (shell === 'bash' ? '\\' : '`')) { j += 2; continue; }
        if (text[j] === '$' && text[j + 1] === '(') { j = skipSubst(text, j + 1, shell); if (j < 0) return -1; continue; }
        j++;
      }
      if (j >= text.length) return -1;
      i = j;
    } else if (ch === '`' || (ch === '#' && /[\s;&|(]/.test(text[i - 1] ?? ' '))) return -1;
  }
  return -1;
}
// ---- reading a command's quotes (just enough to know where a variable is expanded).
// → { unsafe, refs: [{ at, end, name, ctx: 'bare'|'dq'|'sq', env }], strings: [[from, to]], bodies: [[from, to]] }. Anything the
// reading cannot be sure about (backticks, comments, `$(`, here-strings, `$'`) sets `unsafe`: nothing is then written out.
function scanPowerShell(text) {
  const out = { unsafe: false, refs: [], strings: [], bodies: [] };
  const ref = (i, ctx) => {
    let m = /^\$\{([^}]+)\}/.exec(text.slice(i, i + 80));
    if (!m) m = /^\$((?:[A-Za-z_]\w*:)?[A-Za-z_]\w*|\?)/.exec(text.slice(i, i + 80));
    if (!m) return i + 1;
    const raw = m[1]; const env = /^env:/i.test(raw);
    out.refs.push({ at: i, end: i + m[0].length, name: env ? raw.slice(4) : raw, ctx, env, scoped: !env && raw.includes(':'), braced: m[0][1] === '{' });
    return i + m[0].length;
  };
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (ch === "'") {
      let j = i + 1;
      for (; j < text.length; j++) { if (text[j] === "'") { if (text[j + 1] === "'") { j++; continue; } break; } }
      if (j >= text.length) { out.unsafe = true; return out; }
      out.strings.push([i, j + 1]); out.refs.push({ at: i, end: j + 1, name: null, ctx: 'sq' }); i = j + 1; continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '`') { out.unsafe = true; return out; }
        if (text[j] === '$') { if (text[j + 1] === '(') { j = skipSubst(text, j + 1, 'powershell'); if (j < 0) { out.unsafe = true; return out; } continue; } j = ref(j, 'dq'); continue; }
        j++;
      }
      if (j >= text.length || text[j + 1] === '"') { out.unsafe = true; return out; }
      out.strings.push([i, j + 1]); i = j + 1; continue;
    }
    if (ch === '`') { out.unsafe = true; return out; }
    // a comment runs to the end of its line: nothing in it is read (an apostrophe in it opens no string)
    if (ch === '#' && (i === 0 || /[\s;({|]/.test(text[i - 1]))) { const nl = text.indexOf('\n', i); i = nl < 0 ? text.length : nl; continue; }
    if (ch === '<' && text[i + 1] === '#') { out.unsafe = true; return out; }
    if (ch === '@' && /['"]/.test(text[i + 1] ?? '')) { out.unsafe = true; return out; }
    if (ch === '$') { if (text[i + 1] === '(') { i = skipSubst(text, i + 1, 'powershell'); if (i < 0) { out.unsafe = true; return out; } continue; } i = ref(i, 'bare'); continue; }
    i++;
  }
  return out;
}
function scanBash(text) {
  const out = { unsafe: false, refs: [], strings: [], bodies: [], comments: [] };
  const pending = [];
  const ref = (i, ctx) => {
    let m = /^\$\{([A-Za-z_]\w*)\}/.exec(text.slice(i, i + 80));
    if (!m) m = /^\$([A-Za-z_]\w*)/.exec(text.slice(i, i + 80));
    if (!m) return i + 1;
    out.refs.push({ at: i, end: i + m[0].length, name: m[1], ctx, env: false, braced: m[0][1] === '{' });
    return i + m[0].length;
  };
  for (let i = 0; i < text.length;) {
    const ch = text[i];
    if (ch === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) { out.unsafe = true; return out; }
      out.strings.push([i, j + 1]); out.refs.push({ at: i, end: j + 1, name: null, ctx: 'sq' }); i = j + 1; continue;
    }
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') {
        if (text[j] === '\\') { j += 2; continue; }
        if (text[j] === '`') { out.unsafe = true; return out; }
        if (text[j] === '$') { if (text[j + 1] === '(') { j = skipSubst(text, j + 1, 'bash'); if (j < 0) { out.unsafe = true; return out; } continue; } j = ref(j, 'dq'); continue; }
        j++;
      }
      if (j >= text.length) { out.unsafe = true; return out; }
      out.strings.push([i, j + 1]); i = j + 1; continue;
    }
    if (ch === '\\') { i += 2; continue; }
    if (ch === '`') { out.unsafe = true; return out; }
    if (ch === '#' && (i === 0 || /[\s;&|(]/.test(text[i - 1]))) { const nl = text.indexOf('\n', i); out.comments.push([i, nl < 0 ? text.length : nl]); i = nl < 0 ? text.length : nl; continue; }
    if (ch === '$') {
      if (text[i + 1] === "'" || text[i + 1] === '"') { out.unsafe = true; return out; }
      if (text[i + 1] === '(') { i = skipSubst(text, i + 1, 'bash'); if (i < 0) { out.unsafe = true; return out; } continue; }
      i = ref(i, 'bare'); continue;
    }
    if (ch === '<' && text[i + 1] === '<' && text[i + 2] !== '<') {
      const m = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|([A-Za-z_]\w*))/.exec(text.slice(i));
      if (!m) { out.unsafe = true; return out; }
      pending.push({ word: m[2] ?? m[3] ?? m[4], dash: m[1] === '-' }); i += m[0].length; continue;
    }
    if (ch === '\n' && pending.length) {
      let at = i + 1;
      for (const hd of pending.splice(0)) {
        const from = at; let found = false;
        while (at <= text.length) {
          const nl = text.indexOf('\n', at); const line = text.slice(at, nl < 0 ? text.length : nl).replace(/\r$/, '');
          at = nl < 0 ? text.length + 1 : nl + 1;
          if ((hd.dash ? line.replace(/^\t+/, '') : line) === hd.word) { found = true; break; }
          if (nl < 0) break;
        }
        if (!found) { out.unsafe = true; return out; }
        out.bodies.push([from, at]);
      }
      i = Math.max(i + 1, at - (text[at - 1] === '\n' ? 1 : 0)); continue;
    }
    i++;
  }
  if (pending.length) out.unsafe = true;
  return out;
}

// The words the dynamic parts of a shell turn up: whatever evaluates text, sources a file or changes a variable by name.
const DYNAMIC = /\b(?:eval|iex|invoke-expression|invoke-command|icm|start-job|set-variable|new-variable|clear-variable|remove-variable|get-variable|sv|nv|rv|clv|gv)\b|(?:^|[;&|(\n{]\s*)(?:source|\.)\s+\S|\|\s*(?:%|\?|foreach(?:-object)?|where(?:-object)?)\b|(?:^|[\s;(|])&(?!&)\s*\S/i;
const MOVES = /(?:^|[;&|(\n{]\s*)(?:cd|chdir|pushd|popd|sl|set-location|push-location|pop-location)(?=[\s;&|)}]|$)/i;

// Whether the command could change TEMP, TMP, TMPDIR or ORB_TASK_TEMP (or run text that might): then none is trusted.
function tempTampered(text) {
  const n = TEMP_NAMES.join('|');
  return DYNAMIC.test(text)
    || new RegExp(`(?<![\\w$])(?:${n})\\+?=`, 'i').test(text)
    || new RegExp(`\\$\\{?(?:env:)?(?:${n})\\}?\\s*[-+*/%.?]*=(?!=)`, 'i').test(text)
    || new RegExp(`\\b(?:export|declare|typeset|local|readonly|unset|getopts|mapfile|readarray|let|setx|printf\\s+-v)\\b[^\\n;|&]*\\b(?:${n})\\b`, 'i').test(text)
    || new RegExp(`\\bread\\b[^\\n;|&<]*\\b(?:${n})\\b|\\bfor(?:each)?\\s*\\(?\\s*\\$?(?:env:)?(?:${n})\\b|\\b(?:set-item|si|new-item|ni|remove-item|ri|rni|rename-item)\\b[^\\n;|&]*(?<![$\\w{])env:`, 'i').test(text)
    || /SetEnvironmentVariable|\benv\s+-\S*\s*\w+=/i.test(text);
}

// ---- reading the variables
// Keys: Bash names as written; PowerShell names in lower case, and `env:name` for the environment's.
const keyOf = (shell, name, env) => (shell === 'powershell' ? (env ? `env:${name}` : name).toLowerCase() : name);
// ---- the variants
// → { lits: [text, …], same } : the command with the variables written out (one text per value of a loop over
// literals), or the command itself (same: true) when nothing could be.
export function variants(text, { shell, cwd, tt }) {
  const plain = { lits: [text], same: true };
  if (shell !== 'bash' && shell !== 'powershell') return plain;
  const scan = shell === 'bash' ? scanBash(text) : scanPowerShell(text);
  // what a heredoc body says is data, not code: blanked, so its words (an `iex` in a script that is only written here) do not count
  let code = text;
  for (const [a, b] of scan.bodies) code = code.slice(0, a) + code.slice(a, b).replace(/[^\n]/g, ' ') + code.slice(b);
  if (scan.unsafe || DYNAMIC.test(code) || text.includes('\0') || (shell === 'powershell' && MOVES.test(code))) return plain;
  const tempOk = Boolean(tt) && !tempTampered(code);
  const inBody = (pos) => scan.bodies.some(([a, b]) => pos >= a && pos < b);
  const assigns = []; const loop = null;
  if (!assigns.length && !loop && !tempOk) return plain;
  const build = (loopValue) => {
    const env = new Map();
    if (tempOk) for (const n of TEMP_NAMES) env.set(keyOf(shell, n, shell === 'powershell'), tt.dir);
    const vals = new Map();
    if (loop) env.set(loop.key, loopValue);
    for (const a of assigns) {
      const v = a.value(env);
      // a value made from the task's folder that climbs out of it (`$TEMP/../x`) is not read, as in the words themselves
      if (v != null && !(tt && v.startsWith(tt.dir) && /(^|[\\/])\.\.([\\/]|$)/.test(v.slice(tt.dir.length)))) { env.set(a.key, v); vals.set(a.key, { v, from: a.from }); }
    }
    let out = ''; let last = 0;
    for (const r of scan.refs.filter((x) => x.name != null && x.ctx !== 'sq' && !inBody(x.at)).sort((x, y) => x.at - y.at)) {
      if (r.scoped) continue;
      // `${x}` of a plain variable is a different spelling that is not read (only `$x`); the temporary folder's names may be braced
      const key = keyOf(shell, r.name, r.env);
      let value = null;
      if (shell === 'powershell' ? (r.env && TEMP_NAMES.includes(String(r.name).toUpperCase())) : (!r.env && TEMP_NAMES.includes(r.name))) value = tempOk ? tt.dir : null;
      else if (r.braced) value = null;
      else if (loop && key === loop.key && !r.env) value = r.at >= loop.from ? loopValue : null;
      else if (!r.env && vals.has(key) && r.at >= vals.get(key).from) value = vals.get(key).v;
      // a path that climbs out of the folder (`$TEMP/../x`) is not read: where it ends is not the folder's business
      if (value === tt?.dir && /(^|[\\/])\.\.([\\/]|$)/.test(text.slice(r.end).match(/^[^\s"'`;|&)<>]*/)[0])) value = null;
      if (value == null) continue;
      const next = text[r.end] ?? ''; const prev = text[r.at - 1] ?? '';
      if (r.ctx === 'dq') { if (/["`$\r\n]/.test(value) || (shell === 'powershell' && next === ':')) continue; }
      else if (/[\s;&|<>(){}`$'",*?[\]!~#]/.test(value) || (prev && !/[\s(,=]/.test(prev)) || (next && !/[\s,;)|}\\/\]]/.test(next))) continue;
      out += text.slice(last, r.at) + value; last = r.end;
    }
    return out + text.slice(last);
  };
  const lits = loop ? loop.list.map((v) => build(v)) : [build(null)];
  return lits.every((l) => l === text) ? plain : { lits, same: false };
}


// ---- what a variant says about writing and deleting
// A quoted piece glued to more text (`"$TEMP"/*/../..`): the words of such a command are cut where the quote ends, so what is
// judged is not the whole path. Only the pieces that name what is written or deleted are looked at.
const gluedAfter = (text, end) => end < text.length && !/[\s;|&)<>}\]]/.test(text[end]);
export function gluedRedirect(text) {
  for (const m of String(text).matchAll(REDIRECT)) if (gluedAfter(text, m.index + m[0].length)) return true;
  return false;
}
function gluedIn(text) {
  let q = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === q) { q = null; if (gluedAfter(text, i + 1)) return true; } continue; }
    if (ch === '"' || ch === "'") { q = ch; if (i > 0 && !/[\s;|&(<>{=,[]/.test(text[i - 1])) return true; }
  }
  return q !== null;
}
// `cat > file <<'EOF' … EOF` writes a file (the redirection is judged) from text that is data, not commands: the body does
// not count as shell. Only for `cat` and a quoted delimiter; any other heredoc leaves the text as it is.
export function withoutCatBodies(text) {
  if (!/<<-?[ \t]*['"]?\w/.test(text)) return text;
  const scan = scanBash(text);
  if (scan.unsafe || !scan.bodies.length) return text;
  let out = ''; let last = 0;
  for (const [from, to] of scan.bodies) {
    const lineAt = text.lastIndexOf('\n', from - 2) + 1;
    const line = text.slice(lineAt, from - 1);
    if (!/^[ \t]*cat[ \t]+(?:>>?[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^\s<>|&;()]+)[ \t]*<<-?[ \t]*'\w+'|<<-?[ \t]*'\w+'[ \t]*>>?[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^\s<>|&;()]+))[ \t]*$/.test(line)) return text;
    out += text.slice(last, from); last = to;
  }
  return out + text.slice(last);
}
// Whether what a command writes stays where the read-only rule lets it: every file it writes (by the shapes of
// writesProjectFile) is inside the task's folder, or in a build folder as the same words would be, and none climbs with `..`.
// Relative ones resolve in the folder the command had `cd`ed to; a count that the whole text and its parts do not share: no.
export function placedWritesAreOk(lit, litRedirect, cwd, tt) {
  if (gluedRedirect(lit) || gluedRedirect(litRedirect)) return false;
  const body = withoutCatBodies(lit); const view = withoutCatBodies(litRedirect);
  const all = rawWriteTargets(body, view);
  if (!all.length) return true;
  let seen = 0;
  for (const part of workDirs(view, cwd)) {
    if (!part.text) continue;
    for (const t of rawWriteTargets(part.text, part.text)) {
      seen++;
      // the folder itself is not a file to write; a build folder is as the same words would be, unless it climbs
      if (!(insideTaskTemp(t, part.dir, tt) || (inBuildDir(t) && !/(^|[\\/])\.\.([\\/]|$)/.test(t) && resolveTarget(t, part.dir) !== tt?.root))) return false;
    }
  }
  return seen === all.length;
}
// Whether every folder deletion the command makes is inside the task's folder, so that «elimina carpetas completas» does
// not apply: the deleting parts are set aside and the rest must carry no such risk.
const DELETE_EXE = /^(rm|rmdir|rd|del|erase|remove-item|ri|unlink)$/i;
export function deletesOnlyInTaskTemp(lit, cwd, tt) {
  if (!tt) return false;
  const aside = new Set();
  for (const part of workDirs(lit, cwd)) {
    const exe = String(part.words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
    if (!part.words.length || !DELETE_EXE.test(exe) || !DELETERS.test(exe)) continue;
    const targets = targetsOf(exe, part.words.slice(1));
    if (targets.length && !gluedIn(part.text) && targets.every((t) => insideTaskTempGlob(t, part.dir, tt))) aside.add(part.seg);
  }
  if (!aside.size) return false;
  const chunks = lit.split(/(\r?\n|[;&|(){}])/);
  for (const seg of aside) chunks[seg * 2] = ' true ';
  return !risksOf(chunks.join(''), 'es').some((r) => r.category === 'deleteFolders');
}
