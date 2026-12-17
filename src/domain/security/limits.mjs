// The one fixed limit Orb keeps when an agent's own permission mode decides the rest (native-modes.mjs): Orb's core folder
// (internalDir, the vault inside) with the open folders isOrbData knows, plus a question before publishing. It judges what a
// tool or command NAMES. Threat model: accidents and plain references by an honest agent whose own classifier judges each
// action; encoded or built-up names, unknown variables and run-time paths are out of scope on purpose.
// limits({ permission, tool, kind, command, paths, patterns, internalDir, cwd, lang, userAsked, pushBarrier }) → { decision, reason } | null.
// pushBarrier: whether git's push barrier is really in the agent's environment; without it `git push` asks like any publishing.
// An error while judging is a denial.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { translate } from '../../shared/i18n.mjs';
import { expandEnv, winPath } from './guard/shell-text.mjs';
import { appRoots, guardedRoots, isOrbData, norm, personalRoots, realOf, rootsOf, withFsCache, withPersonalFor } from './guard/roots.mjs';
export const limits = (action) => {
  try { return withFsCache(() => limitsNow(action ?? {})); } catch {
    return { decision: 'deny', reason: action?.lang === 'en' ? 'the guard could not judge it' : 'la guardia no pudo evaluarlo' };
  }
};
// MAX_CANDIDATES counts only the distinct names that need the disk to be judged (see plainName), never plain text.
const MAX_TEXT = 1024 * 1024; const MAX_CANDIDATES = 300;
const SEP = /[\s"',:=@(){}[\]<>|&;?#*`]+/;
const NAME_END = /^(?:$|[\\\s"',:=@(){}[\]<>|&;?#*`]|\.+(?:$|[\\\s"',:=@(){}[\]<>|&;?#*`]))/;
const list = (x) => { if (x == null) return []; const a = Array.isArray(x) ? x : [x]; if (a.some((v) => typeof v !== 'string')) throw new Error('bad list'); return a; };
// The command as texts to look in: as typed, without quotes, ^ and backticks, and without escapes between name characters;
// each with the environment, the working folder, URLs and \\?\ \\.\ UNC-to-this-PC and Git Bash, WSL and Cygwin drives
// written as C:\, one kind of slash, lower case. \\?\Volume{..}, a GLOBALROOT or a share of this PC that is no drive
// cannot be placed: it becomes the core folder itself.
function texts(command, cwd, core) {
  const host = ['localhost', String.raw`127(?:\.\d+){3}`, String.raw`\[::1\]`, os.hostname().toLowerCase().replace(/[^a-z0-9-]/g, '')].join('|');
  // `http://localhost/api` is a URL, not the share of this PC; any other word before the colon (`-src:\\localhost\c$`) is not a scheme
  const noScheme = String.raw`(?<!\b(?:https?|ftps?|sftp|ssh|wss?|git|svn|smb|nfs|ldaps?|redis|rediss|amqps?|mqtts?|mongodb|postgres(?:ql)?|mysql|mariadb|telnet|rsync):)`;
  const bare = command.replace(/['"`^]/g, '');
  const gitBash = /(^|[^\w.\\~-])\\(?:proc\\)?(?:cygdrive\\|mnt\\)?([a-z])(?=\\|$|\W)/g;
  // After a lone `x:` the `\a` may be a folder (`d:\a\_temp`) or a Git Bash drive in a colon list (`CDPATH=x:/c/...`):
  // text cannot tell them apart, so both readings are kept.
  const afterColon = /(^|[^\w.\\~-])(?<!(?<![\w.~-])[a-z]:)\\(?:proc\\)?(?:cygdrive\\|mnt\\)?([a-z])(?=\\|$|\W)/g;
  return [...new Set([command, bare, bare.replace(/(?<=[\w.-])\\(?=[\w.-])/g, '')].map((v) => expandEnv(v)
    .replace(/\$\{?pwd\}?|%cd%|\$\(pwd\)/gi, () => cwd ?? '').replace(/file:\/\/(?:localhost)?\//gi, '/').replace(/\//g, '\\')
    .replace(/\\\\[?.]\\(?=[a-z]:)/gi, '').replace(new RegExp(String.raw`${noScheme}\\\\(?:[?.]\\unc\\)?(?:${host})\\([a-z])\$`, 'gi'), '$1:')
    .replace(new RegExp(String.raw`\\\\[?.]\\(?:volume\{|globalroot)|${noScheme}\\\\(?:${host})\\(?=[^\s"'\\])(?![a-z]\$)`, 'gi'), () => `${core}\\`)
    .replace(/\\{2,}/g, '\\').toLowerCase())
    .flatMap((v) => [gitBash, afterColon].map((re) => v.replace(re, '$1$2:').replace(/\\\.(?=\\|$)/g, ''))))];
}
// Where a path may start: every drive path (up to a separator, so `C,src` and `C*` name C), every quoted string whole and
// the drive paths inside it, each fragment with `..` (from each `..`), and every other fragment, bare words included.
function candidates(t) {
  const out = new Set();
  for (const m of t.matchAll(/(?<![a-z0-9_])[a-z]:\\[^\s"',=@(){}[\]<>|&;?#*`]*/g)) out.add(m[0]);
  for (const m of t.matchAll(/"([^"]*)"|'([^']*)'/g)) {
    const s = m[1] ?? m[2]; out.add(s);
    for (const d of s.matchAll(/(?<![a-z0-9_])[a-z]:\\/g)) out.add(s.slice(d.index));
  }
  for (const f of t.split(SEP)) {
    if (!f) continue;
    out.add(f);
    if (f.includes('..')) for (let i = f.indexOf('..'); i >= 0; i = f.indexOf('..', i + 1)) out.add(f.slice(i));
  }
  return out;
}
// A name that goes down from a folder through nothing but plain files and folders (no link, junction, 8.3 name, home
// shortcut or stream) can reach core only by how it is spelled, which the roots test below already sees: the disk
// would only repeat it. One folder listing serves every name under that folder, so a long script costs a few
// listings, not a call per word. What the listing cannot vouch for (a link, a folder it cannot read) needs the disk.
function plainName(c, { cwd, roots, internalDir, folders, starts }) {
  // where the name starts from: a drive, the root of the working folder's drive, or the working folder itself
  const drive = c.charCodeAt(1) === 58 && /^[a-z]:(?:\\|$)/.test(c);
  const key = drive ? `${c[0]}:\\` : c.charCodeAt(0) === 92 ? '\\' : '';
  const rel = drive ? c.slice(3) : key ? c.slice(1) : c;
  if (!starts.has(key)) {
    const dir = drive ? key : key ? path.parse(path.resolve(cwd ?? '')).root : cwd ? path.resolve(cwd) : null;
    const n = dir && norm(dir);
    // it may itself be another name of core (a drive made by subst, a share), and its spelling may lead into a root
    starts.set(key, dir && !isOrbData(dir, internalDir, cwd, { coreOnly: true }) ? { dir, n, near: roots.some((r) => r === n || r.startsWith(`${n}\\`) || n.startsWith(`${r}\\`)) } : { dir, n });
  }
  const from = starts.get(key);
  if (!from.dir) return true;
  if (from.near === undefined) return false;
  const listing = (at) => {
    if (!folders.has(at)) {
      let names = null;
      try { names = new Map(fs.readdirSync(at, { withFileTypes: true }).map((e) => [e.name.toLowerCase(), e.isFile() || e.isDirectory()])); } catch { /* not a folder, or not readable */ }
      folders.set(at, names);
    }
    return folders.get(at);
  };
  // the usual case, first: a first name that is not in the folder it starts from leads nowhere
  if (!from.near && !c.includes('..')) {
    const cut = rel.indexOf('\\');
    const first = cut < 0 ? rel : rel.slice(0, cut);
    const names = first && !/[: ~]|\.$/.test(first) ? listing(from.dir) : null;
    if (names && !names.has(first)) return true;
  }
  const parts = [];
  for (const part of rel.split('\\')) {
    if (!part || part === '.') continue;
    // Windows reads `name:stream` as that name and ignores trailing dots and spaces
    const name = part === '..' || !/[: ]|\.$/.test(part) ? part : part.replace(/:.*$/, '').replace(/[. ]+$/, '');
    if (!name || name.includes('~')) return false;
    parts.push(name);
  }
  // `..` folds over what comes before it; without one the spelling is just the pieces joined
  if (parts.includes('..')) {
    const full = norm(path.resolve(from.dir, parts.join('\\')));
    if (roots.some((r) => full === r || full.startsWith(`${r}\\`))) return false;
  } else if (from.near) {
    const full = [from.n, ...parts].join('\\');
    if (roots.some((r) => full === r || full.startsWith(`${r}\\`))) return false;
  }
  let at = from.dir;
  for (const name of parts) {
    if (name === '..') { at = path.dirname(at); continue; }
    const names = listing(at);
    if (!names) return false;
    const plain = names.get(name);
    if (plain === undefined) return true;
    if (!plain) return false;
    at = path.join(at, name);
  }
  return true;
}
// Does the command name core? 0 no, 1 only its logs or skills (a reader may), 2 yes, 3 too many names to judge: the
// agent is told to split the command (never let through unjudged).
function naming(command, internalDir, cwd) {
  const roots = [...rootsOf(internalDir), ...guardedRoots]; const all = texts(command, cwd, roots[0]);
  const byText = () => all.some((t) => roots.some((r) => { for (let i = t.indexOf(r); i >= 0; i = t.indexOf(r, i + 1)) if (!/[a-z0-9_.-]/.test(t[i - 1] ?? '') && NAME_END.test(t.slice(i + r.length))) return true; return false; }));
  if (command.length > MAX_TEXT) return byText() ? 2 : 3;
  let worst = 0; let heavy = 0; const seen = new Set(); const plainCtx = { cwd, roots, internalDir, folders: new Map(), starts: new Map() };
  // Going up after core (`core\..`) still names it, so each prefix cut at a `\..` is tried once; `seen` keeps equal
  // prefixes of many candidates (`..\..\..`) from being judged again.
  const test = (c) => {
    if (seen.has(c)) return; seen.add(c);
    if (plainName(c, plainCtx)) return;
    heavy++;
    if (isOrbData(c, internalDir, cwd, { coreOnly: true })) worst = Math.max(worst, isOrbData(c, internalDir, cwd, { read: ['bitacora', 'skills'], coreOnly: true }) ? 2 : 1);
  };
  const check = (c) => {
    if (!c || c.length > 520) return;
    for (let j = c.indexOf('\\..', 1); j > 0; j = c.indexOf('\\..', j + 1)) test(c.slice(0, j));
    test(c);
  };
  for (const t of all) for (const c of candidates(t)) { check(c); if (heavy > MAX_CANDIDATES) return worst === 2 || byText() ? 2 : 3; }
  return worst;
}
const words = (command) => command.trim().match(/"[^"]*"|'[^']*'|\S+/g) ?? [];
// Orb's own data and programs (app data, voice kit, Handy) and, for anything that is not a read, its install folder: closed
// in every mode, «total» too, whatever the agent's own rules say (the personal credential folders are not judged here).
// The names are searched as text, the same way core's are.
function namesOwn(command, cwd, internalDir, read) {
  return withPersonalFor('total', () => {
    const roots = [...personalRoots, ...(read ? [] : appRoots)];
    return texts(command, cwd, rootsOf(internalDir)[0]).some((t) => roots.some((r) => { for (let i = t.indexOf(r); i >= 0; i = t.indexOf(r, i + 1)) if (!/[a-z0-9_.-]/.test(t[i - 1] ?? '') && NAME_END.test(t.slice(i + r.length))) return true; return false; }));
  });
}
// The only shell use of core's logs and skills: one plain reader, its few options, one literal path, no metacharacter.
function oneReader(command) {
  if (/[;&|<>(){}`$%^*?!\r\n]/.test(command)) return false;
  const w = words(command);
  if (!/^(cat|type|gc|get-content|head|tail|more)$/i.test(w[0] ?? '')) return false;
  let paths = 0;
  for (let i = 1; i < w.length; i++) {
    const a = w[i].toLowerCase();
    if (/^-(n|c|tail|totalcount|encoding)$/.test(a)) { if (!/^[\w.-]+$/.test(w[++i] ?? '')) return false; } else if (/^-(\d+|n\d+|raw)$/.test(a)) continue;
    else if (/^-(path|literalpath)$/.test(a)) { if (!w[++i]) return false; paths++; } else if (a.startsWith('-')) return false;
    else paths++;
  }
  return paths === 1;
}
// The only shell use of a skill's script: a bare interpreter, the script as its first argument (after -File and the
// harmless PowerShell options), a real file inside core\skills, and plain arguments that name core only inside that skill.
function runsSkill(command, internalDir, cwd) {
  if (/[(){}`$<>|&;\r\n]/.test(command)) return false;
  const w = words(command).map((x) => x.replace(/^(["'])(.*)\1$/, '$2'));
  if (!/^(node|python|python3|py|bash|sh|pwsh|powershell)(\.exe)?$/i.test(w[0] ?? '')) return false;
  let i = 1;
  if (/^(pwsh|powershell)/i.test(w[0])) {
    for (; /^-(noprofile|executionpolicy)$/i.test(w[i] ?? ''); i++) if (/^-executionpolicy$/i.test(w[i]) && !/^(bypass|remotesigned)$/i.test(w[++i] ?? '')) return false;
    if (!/^-file$/i.test(w[i++] ?? '')) return false;
  }
  const script = w[i++];
  if (!script || script.startsWith('-') || /[*?[\]]/.test(script)) return false;
  const file = path.resolve(cwd ?? '', winPath(script)); const real = norm(realOf(file));
  const skills = rootsOf(path.join(internalDir, 'skills')).find((s) => real.startsWith(`${s}\\`));
  try { if (!skills || !fs.statSync(file).isFile()) return false; } catch { return false; }
  const own = `${skills}\\${real.slice(skills.length + 1).split('\\')[0]}`;
  return w.slice(i).every((a) => { const n = naming(a, internalDir, cwd); return n === 0 || (n === 1 && /^[^=]*$/.test(a) && norm(realOf(path.resolve(cwd ?? '', winPath(a)))).startsWith(`${own}\\`)); });
}
// Publishing, by program name at the start of a command (or after ; | & a new line, a wrapper or a shell's quote), so a commit
// message or a grep that mentions it does not ask. `git push` asks only when the push barrier is not in the agent's
// environment (with it, git fails every push by itself).
const OPT = String.raw`(?:\s+-\S+(?:\s+[^-\s]\S*)?)*\s+`;
// What may stand before the program: a variable, a wrapper, a shell keyword, or a launcher that runs the program named after
// it (`npx vercel`, `pnpm dlx`, `python -m twine`, `dotnet nuget`), each with its own options.
const LAUNCHERS = String.raw`env|time|nohup|exec|command|call|start|nice|setsid|stdbuf|timeout|sudo|doas|npx(?:\.cmd)?|bunx|bun\s+x|(?:npm|pnpm|yarn)(?:\.cmd)?\s+(?:exec|dlx|x)|(?:python3?|py)(?:\.exe)?\s+-m|dotnet(?:\.exe)?`;
const START = String.raw`(?:^|[;|&\n(\x60{]|\$\(|\b(?:sh|bash|zsh|dash|cmd|powershell|pwsh|wsl|eval)(?:\.exe)?(?:\s+[-/]\S+)*\s+["']?)\s*(?:(?:\w+=\S*|!|(?:if|then|do|else|elif|while|until)\b|(?:${LAUNCHERS})(?:\s+-\S+(?:\s+[^-\s]\S*)?)*)\s+)*["']?(?:[^\s"';|&]*[\\/])?`;
const programRe = (programs) => new RegExp(`${START}(?:${programs.join('|')})`, 'i');
const GITHUB = programRe([`gh(?:\\.exe)?${OPT}(?:repo|pr|release|api|gist|secret|workflow|issue)\\b`]);
const PUSH = programRe([`git(?:\\.exe)?${OPT}push\\b`]);
const PUBLISH = new RegExp(`${START}(?:${[
  `(?:npm|pnpm|yarn|bun|poetry|uv|vsce|ovsx)(?:\\.cmd)?${OPT}(?:workspace\\s+\\S+\\s+)?publish\\b`, `cargo(?:\\s+\\+\\S+)?${OPT}publish\\b`, 'gem\\s+push\\b', 'twine\\s+upload\\b', 'nuget(?:\\.exe)?\\s+push\\b',
  `(?:docker|podman)(?:\\.exe)?${OPT}(?:(?:compose|image|manifest|buildx|builder)\\s+)*push\\b`, '(?:docker|podman)(?:\\.exe)?\\b[^;|&\\n]*\\sbuild\\b[^;|&\\n]*\\s--push\\b',
  'yarn(?:\\.cmd)?\\s+npm\\s+publish\\b', 'semantic-release\\b', '(?:vercel|netlify|firebase|wrangler|flyctl|fly)(?:\\.cmd)?\\b[^;|&\\n]*(?:\\b(?:deploy|publish)\\b|\\s--prod(?:uction)?\\b)',
  // `vercel` alone, or with options only, deploys
  'vercel(?:\\.cmd)?(?!\\s+(?:-v|--version|-h|--help)\\b)(?:\\s+-\\S+)*\\s*(?:$|[;|&\\n)])', 'gh-pages\\b'].join('|')})`, 'i');
// The push barrier lives in the environment of this PC's git: a push run inside WSL does not see it.
const WSL_PUSH = new RegExp(`\\bwsl(?:\\.exe)?\\b[^;|&\\n]*\\bgit(?:\\.exe)?${OPT}push\\b`, 'i');
// a separator inside quotes is no program position, except in what a shell is told to run
// → which question fits (its text is msg.guard.<name>) or null
const publishes = (c, barrier) => {
  const plain = c.replace(/"[^"]*"|'[^']*'/g, (q, at) => (/\b(?:sh|bash|zsh|dash|cmd|powershell|pwsh|wsl|eval)(?:\.exe)?(?:\s+[-/]\S+)*\s+$/i.test(c.slice(Math.max(0, at - 60), at)) ? q : q.replace(/[;|&\n(`{]/g, '_')));
  return GITHUB.test(plain) ? 'github' : PUBLISH.test(plain) ? 'publish' : (!barrier && PUSH.test(plain)) || WSL_PUSH.test(plain) ? 'push' : null;
};
// Whether a command publishes, as limits() reads it (barrier: git's push barrier is in the agent's environment).
export const publishing = (command, barrier = false) => typeof command === 'string' && command.length <= MAX_TEXT && Boolean(publishes(command, barrier));
// A search whose root holds core (its parent, or core itself) reads core too.
const holdsCore = (p, roots) => { const full = norm(realOf(p)); return roots.some((r) => r === full || r.startsWith(`${full}\\`)); };
const patternRoot = (pat) => { const keep = []; for (const s of pat.split(/([\\/]+)/)) { if (/[*?[{]/.test(s)) break; keep.push(s); } return keep.join('').replace(/[\\/]+$/, ''); };
function limitsNow({ permission = 'editar', tool, kind, command, paths, patterns, internalDir, cwd, lang = 'es', userAsked = [], pushBarrier = true }) {
  const T = (k) => translate(lang, `msg.guard.${k}`);
  const deny = (reason) => ({ decision: 'deny', reason });
  const isOrb = /^mcp__orb__|^orb[:_]/.test(String(tool));
  const name = String(tool ?? '').replace(/^mcp__[^_]+__/, '');
  const read = /^(read|search|think|fetch)$/i.test(String(kind ?? '')) || /^(read|glob|grep|ls|search|find|view|notebookread)$/i.test(name);
  const cmd = Array.isArray(command) ? list(command).join(' ') : typeof command === 'string' ? command : command == null ? '' : (() => { throw new Error('bad command'); })();
  const targets = list(paths); const pats = list(patterns);
  const base = targets[0] ? path.resolve(cwd ?? '', targets[0]) : cwd; // a pattern is relative to the folder searched
  for (const [p, from] of [...targets.map((x) => [x, cwd]), ...pats.map((x) => [x, base])]) {
    if (!isOrbData(p, internalDir, from, { read, coreOnly: true })) continue;
    return deny(T(!read && !isOrbData(p, internalDir, from, { read: ['bitacora'], coreOnly: true }) ? 'internalLogs' : !read && !isOrbData(p, internalDir, from, { read: ['skills'], coreOnly: true }) ? 'internalSkills' : 'internal'));
  }
  if (internalDir) {
    for (const [p, from] of [...targets.map((x) => [x, cwd]), ...pats.map((x) => [x, base])]) {
      if (withPersonalFor('total', () => isOrbData(p, internalDir, from, { read }))) return deny(T('internal'));
    }
  }
  // WebSearch, WebFetch and ToolSearch search no folder, whatever kind the agent files them under
  if (read && internalDir && !/^(websearch|webfetch|toolsearch)$/i.test(name) && (/^(grep|search|glob)$/i.test(name) || String(kind).toLowerCase() === 'search')) {
    const starts = [...targets.map((p) => path.resolve(cwd ?? '', p)), ...pats.map(patternRoot).filter(Boolean).map((p) => path.resolve(base ?? '', p))];
    if ((starts.length ? starts : [cwd && path.resolve(cwd)]).some((p) => p && holdsCore(p, [...rootsOf(internalDir), ...guardedRoots]))) return deny(T('searchParent'));
  }
  if (!cmd || isOrb) return null;
  const named = internalDir ? naming(cmd, internalDir, cwd) : 0;
  if (named === 3) return deny(lang === 'en' ? 'the command names too many paths to check: split it into smaller commands' : 'la orden nombra demasiadas rutas para comprobarlas: divídela en órdenes más pequeñas');
  if (named === 2 || (named === 1 && !oneReader(cmd) && !(!['plan', 'leer'].includes(permission) && runsSkill(cmd, internalDir, cwd)))) return deny(T(named === 2 ? 'internal' : 'internalLogs'));
  if (internalDir && namesOwn(cmd, cwd, internalDir, read)) return deny(T('internal'));
  const publishing = permission !== 'total' && !userAsked.includes('publish') ? publishes(cmd, pushBarrier) : null;
  if (publishing) return { decision: 'ask', reason: T(publishing) };
  return null;
}
