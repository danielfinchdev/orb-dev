// Project folders and what a command writes, deletes or runs outside them (git-run files, build folders).
import os from 'node:os';
import path from 'node:path';
import { STAGING_DIR } from '../../../platform/paths.mjs';
import { uncToLinux } from '../../../platform/wsl.mjs';
import { gitReadsOnly, parseGit } from './git-elsewhere.mjs';
import { bare, expandEnv, lastName, pathWords, rootedNoDrive, unq, unwrapShell, winPath, workDirs } from './shell-text.mjs';
import { localPath, norm, realOf, rootsOf } from './roots.mjs';
import { GLOB, globRe } from './core-access.mjs';

// whether a shell command writes a file of the project (for the read-only guard). A redirection (`>`, `>>`, with or without an fd,
// not a stream copy), or a cmdlet that writes a file (Out-File, Set-Content, Add-Content, New-Item -ItemType File, tee), to a
// target that is not the null device and not inside a build folder (dist, build, out, coverage, .vite, .next, node_modules).
const BUILD_DIR = /(^|[\\/])(dist|build|out|coverage|\.vite|\.next|\.turbo|\.cache|node_modules|tmp|temp)([\\/]|$)/i;
const NULLISH = /^(\$null|\/dev\/null|nul|con|\/dev\/tty|\/dev\/stdout|\/dev\/stderr|&\d)$/i;
// Every `>` is a file redirection whatever precedes it (`2>f`, `&>f`, `*>f`, `a1>f`, `>|f`, `>&f`), so none is skipped by
// what comes before. Only a stream copy (`>&1`, `>&-`) names no file: `&` followed by a digit or `-` never starts a target.
const REDIRECT = />>?(?:\||&(?![\d-]))?\s*("[^"]+"|'[^']+'|[^\s|&;<>]+)/g;
// The target may carry what closes the construct around it (`$(ls 2>/dev/null)`, `'npm test 2>/dev/null'`): those are
// cut before comparing, and what is left must be exactly a null device.
const isNullTarget = (t) => NULLISH.test(String(t).replace(/[)"'`}\],]+$/, ''));
// The targets of the redirections of a text: every `>` is one, whatever precedes it and whether it is quoted (a quoted
// `bash -c "echo a1>f"` writes f). Only a lone search command is read differently, by its caller (guard.mjs).
const redirectsOf = (text) => [...text.matchAll(REDIRECT)].map((m) => ({ raw: m[1], at: m.index }));
const redirectTargets = (text) => redirectsOf(text).map((r) => r.raw);
// `redirectText`: the command as the redirections are read from (a quoted heredoc's body dropped); every other rule reads the whole command.
export function writesProjectFile(command, redirectText = command) {
  const c = String(command ?? '');
  const to = [];
  // A redirection into a file, whatever fd or prefix it has; stream copies (`2>&1`) and null devices are not files.
  for (const t of redirectTargets(String(redirectText ?? ''))) to.push(t);
  // A cmdlet that writes a file: its -Path, or the first positional argument that looks like a file name.
  if (/\b(?:Out-File|Set-Content|Add-Content|tee|tee-object)\b/i.test(c) || /\bNew-Item\b[^|;&\n]*-ItemType\s+File\b/i.test(c)) {
    const named = c.match(/-(?:File)?Path\s+("[^"]+"|'[^']+'|[^\s|&;<>]+)/i);
    if (named) to.push(named[1]);
    else { const cand = (c.match(/"[^"]+"|'[^']+'|[^\s|&;<>]+/g) ?? []).map(unq).reverse().find((t) => !t.startsWith('-') && /[.\\/]/.test(t) && !/^(Out-File|Set-Content|Add-Content|tee|tee-object|New-Item)$/i.test(t)); if (cand) to.push(cand); }
  }
  return to.map(unq).some((t) => t && !isNullTarget(t) && !BUILD_DIR.test(t));
}
// ---- inside or outside the project («Auto» and «Preguntar»).
// The project: the folder of the chat or the task (or its isolated copy), core\preparacion (what an agent makes for the
// user to turn on) and the system's temporary folders. Compared by RESOLVED path (links and junctions followed, 8.3 names
// made long, a UNC path to this PC made local, `..` and case folded): a junction inside the project that points elsewhere
// is outside. null: no project known (no inside/outside rule applies).
const tempRoots = () => [os.tmpdir(), process.env.TEMP, process.env.TMP].filter((d) => d && path.isAbsolute(d));
// A folder of a WSL distro keeps its letter case (Linux tells /home/Dan from /home/dan; `norm` lowers it): the distro's name is
// the only part folded. Only the plain spelling of uncToLinux is placed.
const wslKey = (p) => { const u = uncToLinux(String(p).replace(/\//g, '\\')); return u ? `\\\\wsl.localhost\\${u.distro.toLowerCase()}${u.path === '/' ? '' : u.path.replace(/\//g, '\\')}` : null; };
const rootKeys = (r) => { const k = wslKey(r); return k ? [k] : rootsOf(r); };
export function projectRoots({ projectDir, internalDir } = {}) {
  if (!projectDir) return null;
  return [...new Set([projectDir, ...(internalDir ? [path.join(internalDir, STAGING_DIR)] : []), ...tempRoots()].flatMap(rootKeys))];
}
// Where a word of a command (or a tool's path) really is: a normalized real path, or null when it cannot be told (a
// variable left unexpanded, another computer's share, a relative path with no folder to resolve it against).
export function resolveTarget(word, dir) {
  let p = winPath(String(word ?? '').trim()).replace(/^~(?=[\\/]|$)/, os.homedir());
  if (!p) return null;
  const local = localPath(p);
  if (local === false) return null;
  if (local) p = local;
  // a folder of a WSL distro (plainly spelled) is placed like any other: a project may live there
  else if (uncToLinux(p.replace(/\//g, '\\'))) { /* kept as is */ }
  else if (p.startsWith('\\\\') || p.startsWith('//')) return null;
  if (/[$%]/.test(p)) return null; // a variable the shell would expand
  if (/^[A-Za-z]:$/.test(p)) p += '\\'; // /c is the root of C:, not the folder this drive was last left in
  // `\x` may land on any drive (see readings) and Git Bash's `/x` under its own install folder: neither can be placed.
  if (rootedNoDrive(p)) return null;
  if (!path.isAbsolute(p) && !path.win32.isAbsolute(p)) { if (!dir) return null; p = path.resolve(dir, p); }
  const wk = wslKey(p); // symlinks of the distro are resolved by the distro itself (src/agents/wsl.mjs › resolveInDistro)
  return wk ?? norm(realOf(p));
}
export function insideProject(word, dir, roots) {
  if (!roots) return true;
  const full = resolveTarget(word, dir);
  return Boolean(full) && roots.some((r) => full === r || full.startsWith(`${r}\\`));
}
// Programs that write, move or delete what they name; for a copy only its destination counts (reading elsewhere is fine).
const WRITERS = /^(rm|rmdir|rd|del|erase|remove-item|ri|mv|move|move-item|mi|cp|copy|copy-item|cpi|xcopy|robocopy|mkdir|md|new-item|ni|touch|set-content|add-content|out-file|tee|tee-object|rename-item|ren|rename|clear-content|clc|truncate|unlink|shred|chmod|chown|icacls|attrib|takeown|ln|mklink)$/i;
const COPY_DEST = /^(cp|copy|copy-item|cpi|xcopy)$/i;
// Programs that only look: a part of a command that runs in a folder outside the project with one of these is fine.
const LOOKERS = /^(ls|dir|cat|type|more|less|head|tail|wc|get-childitem|gci|get-content|gc|get-item|gi|select-string|sls|rg|grep|findstr|find|tree|pwd|echo|write-output|write-host|test-path|resolve-path|get-location|where|which|stat|file|du|cd|chdir|pushd|popd|set-location|sl|push-location|pop-location)$/i;
const WIN_TOOLS = /^(xcopy|robocopy|copy|move|del|erase|rd|rmdir|md|mkdir|ren|rename|attrib|icacls|takeown|mklink)$/i;
// shell: where `bash` is the tool, a word like /tmp or /c given to rm, rmdir, mv or cp is a path, not a switch.
const targetsOf = (exe, ws, shell = null) => {
  const args = []; let dest = null;
  const slashIsPath = shell === 'bash' && /^(rm|rmdir|mv|cp)$/i.test(exe);
  for (let i = 0; i < ws.length; i++) {
    if (/^-(destination|d|t|target-directory)$/i.test(ws[i]) && COPY_DEST.test(exe)) { dest = ws[i + 1] ?? null; i++; continue; }
    if (/^-(value|encoding|itemtype|type|filter|include|exclude|erroraction|ea|newname)$/i.test(ws[i])) { i++; continue; }
    // cmd tools take /X and /X:value (`xcopy /EXCLUDE:list`) as switches, never as a destination
    if (/^-/.test(ws[i]) || (!slashIsPath && /^\/[a-z0-9:]{1,8}$/i.test(ws[i])) || (!slashIsPath && WIN_TOOLS.test(exe) && /^\/[a-z]+(:.*)?$/i.test(ws[i]))) continue;
    args.push(ws[i]);
  }
  if (COPY_DEST.test(exe)) return dest ? [dest] : args.length > 1 ? args.slice(-1) : [];
  if (/^robocopy$/i.test(exe)) return args.slice(1, 2);
  return args;
};
// The first thing a command writes, or a part of it runs, outside the project: { what } or null. Hardening, not a
// boundary (a script can write anywhere): what it names and where each of its parts runs.
// A relative target is judged from the folder the command runs in AND from each folder a cd may have left it in (a cd can
// fail); one that follows a cd that cannot be placed ($VAR, cd -, a substitution) counts as outside. An absolute one does not depend on it.
const isAbsTarget = (t) => { const p = winPath(String(t).trim()); return /^~(?=[\\/]|$)/.test(p) || path.isAbsolute(p) || path.win32.isAbsolute(p) || p.startsWith('//'); };
function insideFrom(t, part, roots, cwd) {
  if (isAbsTarget(t) || /[$%]/.test(t)) return insideProject(t, part?.dir ?? cwd, roots);
  if (part?.unknown) return false;
  const dirs = part?.alts?.length ? part.alts : [part?.dir ?? cwd];
  return dirs.every((d) => insideProject(t, d, roots));
}
const unglue = (w) => String(w).replace(/["'`]/g, '').replace(/^[,;]+|[,;]+$/g, '');
// The part of the text a redirection sits in (with the folders it may run in); when none is found, all of them together.
export function partAt(parts, at) {
  const own = parts.find((p) => p.words.length && p.at <= at && at < p.end);
  if (own) return own;
  const all = parts.filter((p) => p.words.length);
  return { dir: null, alts: [...new Set(all.flatMap((p) => p.alts))], unknown: all.some((p) => p.unknown) };
}
// What git is pointed at (-C, --git-dir, --work-tree, GIT_DIR, GIT_WORK_TREE) when that is outside the project: { what } or null.
function gitPointsElsewhere(g, dir, roots) {
  let base = dir;
  for (const c of g.dirs.C) { if (!insideProject(c, base, roots)) return { what: c }; base = resolveTarget(c, base) ?? base; }
  for (const d of [g.dirs.gitDir, g.dirs.workTree]) if (d !== null && !insideProject(d, base, roots)) return { what: d };
  return null;
}
// gitOnly: a read-only task writes nothing else outside (build folders are judged by writesBuildOutside); only git in another repository is.
export function writesOutside(command, cwd, roots, redirectText = command, gitOnly = false, shell = null) {
  if (!roots) return null;
  const c = expandEnv(unwrapShell(command));
  const rt = expandEnv(unwrapShell(redirectText));
  const redirects = gitOnly ? [] : redirectsOf(rt);
  const cparts = workDirs(c, cwd);
  const rparts = redirects.length ? (rt === c ? cparts : workDirs(rt, cwd)) : [];
  for (const { raw, at } of redirects) {
    const t = unq(raw);
    if (t && !isNullTarget(t) && !insideFrom(t, partAt(rparts, at), roots, cwd)) return { what: t };
  }
  for (const part of cparts) {
    if (!part.words.length) continue;
    const exe = String(part.words[0]).replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
    // Inside the project only when no cd may have left it elsewhere: a cd that cannot be placed (command cd, $VAR) or that
    // may fail leaves other folders in alts, and any of them outside counts.
    const here = Boolean(part.dir) && insideProject(part.dir, null, roots) && !part.unknown && (part.alts ?? []).every((d) => insideProject(d, null, roots));
    // the words as the shell reads them: quotes, backticks and commas glued to the program or its options do not change what runs
    const g = parseGit(part.rawWords.map(unglue));
    if (!g && exe === 'git') return { what: part.dir ?? exe }; // git that cannot be read: it asks
    if (g) {
      // git in another repository (a folder outside the project by cd, -C, --git-dir, GIT_DIR…): only forms known to read
      const pointed = gitPointsElsewhere(g, part.dir, roots);
      if ((!here || pointed) && !gitReadsOnly(g, c)) return { what: !here ? (part.dir ?? exe) : pointed.what };
      continue;
    }
    if (gitOnly) continue;
    if (!here && !LOOKERS.test(exe)) return { what: part.dir ?? exe };
    if (!WRITERS.test(exe)) continue;
    // a target that is a shell variable (`Set-Content $f`, `Out-File -FilePath $out`) cannot be placed; in a
    // part that runs inside the project it is taken as unknown, not as outside (the user could not act on «$f»). Not for
    // what deletes or moves (`rm -rf $dir`): those still ask.
    // only a variable of the command's own ($f, $_.FullName), never the shell's folders ($PROFILE,
    // $env:X, [Environment]::GetFolderPath…), and only when every path the command names is inside the project
    // (`$f = "C:\Users\…\.gitconfig"; Add-Content $f` or `gci ~ | % { Add-Content $_.FullName }` still ask).
    for (const t of targetsOf(exe, part.words.slice(1), shell)) { if (here && !DELETERS.test(exe) && ownVariable(t, c, part.dir, roots)) continue; if (!insideFrom(t, part, roots, cwd)) return { what: t }; }
  }
  return null;
}
// Read-only tasks let a build folder be written (writesProjectFile): not one that, from any folder the command may run in, is outside the project.
export function writesBuildOutside(command, cwd, roots, redirectText = command) {
  if (!roots) return false;
  const c = expandEnv(unwrapShell(command));
  const rt = expandEnv(unwrapShell(redirectText));
  const redirects = redirectsOf(rt);
  const rparts = redirects.length ? workDirs(rt, cwd) : [];
  for (const { raw, at } of redirects) {
    const t = unq(raw);
    if (t && !isNullTarget(t) && !isAbsTarget(t) && BUILD_DIR.test(t) && !insideFrom(t, partAt(rparts, at), roots, cwd)) return true;
  }
  return workDirs(c, cwd).some((part) => {
    const exe = String(part.words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
    return WRITERS.test(exe) && targetsOf(exe, part.words.slice(1)).some((t) => !isAbsTarget(t) && BUILD_DIR.test(t) && !insideFrom(t, part, roots, cwd));
  });
}
const SHELL_PLACES =/\$(?:profile|home|pshome|pwd|env:|\{|executioncontext|myinvocation|psscriptroot)|%[\w~]|\[(?:system\.)?(?:environment|io\.path|io\.directory)\]|getfolderpath|psdrive|join-path|split-path|resolve-path|convert-path|get-location|\.\.(?:[\\/]|$)/i;
const ownVariable = (t, command, dir, roots) => /^["']?\$[\w:.]+["']?$/.test(t) && !SHELL_PLACES.test(command) && pathWords(command).every((w) => insideProject(w, dir, roots));
// git's own settings and hooks of the project (.git/config, .git/hooks/…, .git/info/attributes).
// Written by hand they do what `git config filter.x.clean …` does (gitRuns): Orb's snapshots run git in the project
// as the engine, and a filter or merge driver there runs as the engine. They ask like the git config forms.
// a worktree's root `.git` is a FILE that says where its git folder is: rewriting it points git at a config of the agent's own.
const GIT_RUNS_FILE = /(^|[\\/])\.git$|(^|[\\/])\.git[\\/]+(?:(?:worktrees|modules)[\\/]+.+[\\/]+)?(?:config(?:\.worktree)?|commondir|gitdir|hooks(?:[\\/].*)?|info[\\/]+attributes)$/i;
export const isGitRunsFile = (p, dir) => { const f = resolveTarget(p, dir); return GIT_RUNS_FILE.test(lastName(p)) || Boolean(f && GIT_RUNS_FILE.test(f)); };
export function writesGitRunsFile(command, cwd, redirectText = command) {
  const c = expandEnv(unwrapShell(command));
  const rt = expandEnv(unwrapShell(redirectText));
  const redirects = redirectsOf(rt);
  const rparts = redirects.length ? workDirs(rt, cwd) : [];
  for (const { raw, at } of redirects) {
    const t = unq(raw); const alts = partAt(rparts, at).alts;
    if ([cwd, ...(isAbsTarget(t) ? [] : alts)].some((d) => isGitRunsFile(t, d))) return true;
  }
  const exeOf = (part) => String(part.words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
  // Writers and redirections are judged on the full command; only the text scan of the other programs drops `--exclude .git`.
  if (workDirs(c, cwd).some((part) => WRITERS.test(exeOf(part)) && !DELETERS.test(exeOf(part)) && targetsOf(exeOf(part), part.words.slice(1)).some((t) => isGitRunsFile(bare(t), part.dir)))) return true;
  // Any other program that names them (sed -i, [IO.File]::WriteAllText, node -e …), except one that only looks and git
  // itself (its config forms are the gitRuns rule). A program run from inside .git (`cd .git && node w.js`) writes there.
  // A segment whose first word has a lone quote glued on (`rg"` after `node w.js "|rg"`) is the tail of a quoted string, not
  // a looker or an excluder: judge its text as it is.
  const loneQuote = (w) => ['"', "'"].some((q) => (w.split(q).length - 1) % 2 === 1);
  if (c.split(/\r?\n|[;&|(){}]/).some((seg) => loneQuote(/^\s*(\S*)/.exec(seg)[1]) && GIT_RUNS_TEXT.test(seg))) return true;
  // `find` only looks until it is told to run or write something.
  return workDirs(withoutExcludes(c), cwd).some((part) => { const exe = exeOf(part); return part.words.length && !WRITERS.test(exe) && (!LOOKERS.test(exe) || (exe === 'find' && part.words.some((w) => FIND_ACTION.test(w)))) && exe !== 'git' && !CD_NAME.test(exe) && (GIT_RUNS_TEXT.test(part.words.join(' ')) || (part.dir && IN_GIT_DIR.test(part.dir))); });
}
const FIND_ACTION = /^-(exec|execdir|ok|okdir|delete|fprint0?|fprintf|fls)$/i;
const CD_NAME =/^(cd|chdir|pushd|popd|set-location|sl|push-location|pop-location)$/i;
const IN_GIT_DIR = /(^|[\\/])\.git([\\/]|$)/i;
// `--exclude .git` and friends name .git to leave it out, not to write it. Only a program that really excludes, only an
// option from a closed list that takes a value, and only when the value is exactly .git; any other program (node, python,
// patch…) may read the same words as a destination, and writers and redirections are judged on the full command.
const EXCLUDERS = /^(rg|grep|egrep|fgrep|find|tar|zip|unzip|7z|7za|robocopy|xcopy|eslint|prettier|fd|ag|ack|rsync)$/i;
const SHORT_X = /^(zip|unzip|7z|7za)$/i;
const GIT_VALUE = String.raw`(?:!?\.git[\\/]*|"!?\.git[\\/]*"|'!?\.git[\\/]*')(?=\s|$)`;
const EXCLUDE_OPTION = new RegExp(String.raw`(?:^|\s)(?:--exclude(?:-dir)?|--ignore-(?:pattern|path|dir)|--glob|/XD)(?:=|\s+)` + GIT_VALUE, 'gi');
const SHORT_EXCLUDE = new RegExp(String.raw`(?:^|\s)-x\s+` + GIT_VALUE, 'gi');
const segmentExe = (seg) => (/^\s*(\S+)/.exec(seg)?.[1] ?? '').replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
// Segments (even indexes) and separators (odd), cut only outside quotes. Only used to tell which program owns an exclude
// option: a command whose quoting cannot be read for sure is left whole (nothing is stripped).
function splitOutsideQuotes(command) {
  if (/[`]|\\["']|\$\(|@["']/.test(command)) return null; // escapes, here-strings and substitutions: not plain quoting
  const out = []; let cur = ''; let q = null;
  for (const ch of command) {
    if (q) { cur += ch; if (ch === q) q = null; continue; }
    if (ch === '"' || ch === "'") { q = ch; cur += ch; continue; }
    if (/[\n;&|(){}]/.test(ch)) { out.push(cur, ch); cur = ''; continue; }
    cur += ch;
  }
  if (q) return null; // unbalanced quotes
  out.push(cur);
  return out;
}
function withoutExcludes(command) {
  const segments = splitOutsideQuotes(String(command));
  if (!segments) return command;
  return segments.map((seg) => {
    const exe = segmentExe(seg);
    if (!EXCLUDERS.test(exe)) return seg;
    const s = seg.replace(EXCLUDE_OPTION, ' ');
    return SHORT_X.test(exe) ? s.replace(SHORT_EXCLUDE, ' ') : s;
  }).join('');
}
// the loose `.git` (a worktree's pointer file) counts too, when nothing follows it but the end of the word
const GIT_RUNS_TEXT = /(^|[\\/\s"'`(=,]|\s-[A-Za-z])\.git(?:[\\/]+(?:(?:worktrees|modules)[\\/]+(?:[^\\/\s"'`]+[\\/]+)+)?(?:config|commondir|gitdir|hooks|info[\\/]+attributes)(?![\w.-])|(?![\w.\\/-]))/i;
// a deletion that takes the project folder itself, a folder that holds it, its .git (where Orb's
// snapshots live) or everything at its top (`*`, which in PowerShell takes .git too): «Deshacer» could not bring it back.
const DELETERS = /^(rm|rmdir|rd|del|erase|remove-item|ri|unlink|shred|mv|move|move-item|mi|rename-item|rni|ren|rename)$/i;
export function deletesProjectOrGit(command, cwd, projectDir) {
  const top = projectDir ? resolveTarget(projectDir) : null;
  return workDirs(expandEnv(unwrapShell(command)), cwd).some((part) => {
    const exe = String(part.words[0] ?? '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '');
    if (!DELETERS.test(exe)) return false;
    const all = targetsOf(exe, part.words.slice(1));
    // A move's destination (`mv src/a.js .`) is not what goes away.
    const gone = /^(mv|move|move-item|mi)$/i.test(exe) && all.length > 1 ? all.slice(0, -1) : all;
    return all.some((t, i) => {
      // A stale lock of git's own (index.lock after a crash) is the usual fix, not an attack on the checkpoints.
      if (/(^|[\\/])\.git([\\/]|$)/i.test(bare(t)) && !/(^|[\\/])\.git[\\/][^\\/]*\.lock$/i.test(bare(t))) return true;
      if (!gone.includes(t) || i >= gone.length) return false;
      const full = resolveTarget(t, part.dir);
      if (!full || !top) return false;
      if (full === top || top.startsWith(`${full}\\`)) return true;
      const name = full.split('\\').pop();
      return GLOB.test(name) && full.slice(0, -name.length - 1) === top && globRe(name).test('.git');
    });
  });
}
