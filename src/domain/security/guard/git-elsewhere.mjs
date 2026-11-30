import { unescaped } from './shell-text.mjs';
// What git may do in a folder that is not the project (after a cd, with -C, --git-dir, --work-tree or GIT_DIR pointing there):
// only forms known to read. A closed list of options per subcommand; any form not on it is unknown, and unknown asks.
// Abbreviated long options (git accepts any unambiguous prefix) are never on the lists, so they ask too.
const GLOBAL_FLAGS = /^(--no-pager|-p|--paginate|-P|--bare|--no-replace-objects|--literal-pathspecs|--glob-pathspecs|--noglob-pathspecs|--icase-pathspecs|--no-optional-locks|--no-lazy-fetch)$/i;
const GLOBAL_VALUED = /^--(git-dir|work-tree|namespace)$/i;

// The words of a git command (the program's own name first) → { globals, sub, args, dirs } or null when it cannot be read.
// dirs: what points the command at another repository: { C: [..], gitDir, workTree }; env: the GIT_* it was given in front.
export function parseGit(rawWords) {
  const env = {};
  let i = 0;
  // NAME=value prefixes, also behind the wrappers that pass them on (env, command, exec, nohup, time)
  while (i < rawWords.length) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/s.exec(rawWords[i]);
    if (m) { env[m[1].toUpperCase()] = m[2]; i++; } else if (/^(env|command|exec|nohup|time)$/i.test(rawWords[i]) && i + 1 < rawWords.length) i++; else break;
  }
  if (!/^(?:.*[\\/])?git(?:\.exe)?$/i.test(rawWords[i] ?? '')) return null;
  i++;
  const dirs = { C: [], gitDir: env.GIT_DIR ?? null, workTree: env.GIT_WORK_TREE ?? null };
  let unsafe = false;
  for (; i < rawWords.length; i++) {
    const w = rawWords[i];
    if (w === '-C') { dirs.C.push(rawWords[++i] ?? ''); continue; }
    if (/^-C./.test(w)) { dirs.C.push(w.slice(2)); continue; }
    if (w === '-c' || /^-c./.test(w) || /^--config-env(=|$)/i.test(w) || /^--exec-path/i.test(w)) { unsafe = true; if (w === '-c' || /^--config-env$/i.test(w)) i++; continue; }
    const g = /^--(git-dir|work-tree)=(.*)$/i.exec(w);
    if (g) { dirs[g[1].toLowerCase() === 'git-dir' ? 'gitDir' : 'workTree'] = g[2]; continue; }
    if (GLOBAL_VALUED.test(w)) { const v = rawWords[++i] ?? ''; if (/git-dir/i.test(w)) dirs.gitDir = v; else if (/work-tree/i.test(w)) dirs.workTree = v; continue; }
    if (GLOBAL_FLAGS.test(w)) continue;
    if (w.startsWith('-')) { unsafe = true; continue; }
    break;
  }
  // GIT_CONFIG_*, GIT_EXTERNAL_DIFF, GIT_SSH… in front change what git runs; an alternate object store or index too
  if (Object.keys(env).some((k) => !/^(GIT_DIR|GIT_WORK_TREE|GIT_PAGER|GIT_TERMINAL_PROMPT|GIT_OPTIONAL_LOCKS|NO_COLOR|LC_ALL|LANG)$/.test(k))) unsafe = true;
  return { sub: (rawWords[i] ?? '').toLowerCase(), args: rawWords.slice(i + 1), dirs, unsafe, env };
}

// `--name` or any abbreviation of it (--ou, --outp, --output=x): git accepts all of them.
const abbrevOf = (arg, long) => { const m = /^--([a-z][a-z-]*)(?:=|$)/i.exec(arg); return Boolean(m) && long.startsWith(m[1].toLowerCase()); };
const LOOK_SUBS = /^(status|log|diff|show|rev-parse|ls-files|describe|blame|check-ignore|merge-base|ls-tree|for-each-ref|shortlog|rev-list)$/i;
const lookOk = (sub, args, text) => {
  // quotes and escapes glued inside a word (--"output"=f) do not change what git reads
  args = args.map((a) => unescaped(a).replace(/\\/g, ''));
  for (const a of args) {
    if (/^--/.test(a) && (abbrevOf(a, 'output') || abbrevOf(a, 'ext-diff') || abbrevOf(a, 'textconv'))) return false;
    if (/^-O/.test(a)) return false;
  }
  // gpg and shell: %G placeholders, %(signature), a variable or substitution anywhere
  // (the whole command: a parenthesis cuts a part in two, and %(signature) runs gpg)
  if (/^(for-each-ref|shortlog|rev-list)$/i.test(sub) && /%G|%\(signature|\$|`/i.test(unescaped(text).replace(/\\/g, ''))) return false;
  return true;
};

const BRANCH_SHORT = /^-[avril]+$/;
const BRANCH_LONG = /^--(list|show-current|verbose|all|remotes|ignore-case|no-column|column|no-color|color|no-abbrev|abbrev|omit-empty)(=.*)?$/i;
const BRANCH_FILTER = /^--(contains|no-contains|merged|no-merged|points-at)$/i;
function branchOk(args) {
  let list = false; const positional = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (BRANCH_FILTER.test(a)) { list = true; if (args[i + 1] && !args[i + 1].startsWith('-')) i++; continue; }
    if (/^--(contains|no-contains|merged|no-merged|points-at)=/i.test(a)) { list = true; continue; }
    if (BRANCH_SHORT.test(a)) { if (a.includes('l')) list = true; continue; }
    if (BRANCH_LONG.test(a)) { if (/^--(list|show-current)$/i.test(a)) list = true; continue; }
    if (/^--(sort|format)=/i.test(a)) continue;
    if (/^--(sort|format)$/i.test(a)) { i++; continue; }
    if (a.startsWith('-')) return false;
    positional.push(a);
  }
  // a positional word is a pattern to list (--list) and otherwise the name of a branch to create
  return positional.length === 0 || list;
}

function remoteOk(args) {
  const rest = args.filter((a) => !/^(-v|--verbose)$/.test(a));
  if (!rest.length) return true;
  return rest[0] === 'get-url' && rest.slice(1).every((a) => /^--(all|push)$/.test(a) || /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(a));
}

const CONFIG_READ = /^(--get|--get-all|--get-regexp|--get-urlmatch|--list|-l)$/;
const CONFIG_FLAG = /^(--local|--global|--system|--worktree|--show-origin|--show-scope|--name-only|-z|--null|--includes|--no-includes|--bool|--int|--bool-or-int|--path|--expiry-date|--no-type|--fixed-value)$/;
const CONFIG_VALUED = /^(--file|-f|--blob|--default|--type)$/;
function configOk(args) {
  const pos = []; let read = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (CONFIG_READ.test(a)) { read = true; continue; }
    if (CONFIG_FLAG.test(a)) continue;
    if (CONFIG_VALUED.test(a)) { i++; continue; }
    if (/^--(file|blob|default|type)=/.test(a)) continue;
    if (a.startsWith('-')) return false; // --add, --unset…, --edit, -e, --rename-section, --remove-section, --replace-all, abbreviations
    pos.push(a);
  }
  if (read) return true;
  if (pos[0] === 'get' || pos[0] === 'list') return true;
  // one word: git reads that key; a key and a value, or a subcommand that writes, is a write
  return pos.length === 1 && !/^(set|unset|edit|rename-section|remove-section)$/.test(pos[0]);
}

const FETCH_FLAG = /^(--all|--tags|-t|--no-tags|--quiet|-q|--verbose|-v|--dry-run|-n|--no-recurse-submodules|--no-progress|--progress|-4|-6|--ipv4|--ipv6)$/;
const FETCH_REMOTE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const FETCH_REF = /^[A-Za-z0-9_][A-Za-z0-9_.\/-]*$/;
function fetchOk(args) {
  const pos = [];
  for (const a of args) {
    if (FETCH_FLAG.test(a)) continue;
    if (a.startsWith('-')) return false;
    pos.push(a);
  }
  if (pos.length > 2) return false;
  if (pos[0] !== undefined && (!FETCH_REMOTE.test(pos[0]) || /^ext$/i.test(pos[0]))) return false;
  if (pos[1] !== undefined && !FETCH_REF.test(pos[1])) return false;
  return true;
}

// Whether a parsed git command is a form that only reads, wherever it runs.
export function gitReadsOnly(g, text = '') {
  if (!g || g.unsafe) return false;
  const { sub, args } = g;
  if (LOOK_SUBS.test(sub)) return lookOk(sub, args, text);
  if (sub === 'branch') return branchOk(args);
  if (sub === 'remote') return remoteOk(args);
  if (sub === 'config') return configOk(args);
  if (sub === 'fetch') return fetchOk(args);
  return false;
}
