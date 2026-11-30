// The pattern a grep or ripgrep looks for is text, not a path: `grep -rnE '^\s*(//|\*)' app/src` names no folder. Only
// where its place in the arguments is certain (known options, a closed list); anything else keeps the whole command.
import { cutStatements } from './shell-text.mjs';

const GREP = {
  shortFlags: 'abcEFGHhIiLlnoPqRrsTUuVvwxyZz', shortValues: 'efmABCdD',
  flags: new Set(['recursive', 'dereference-recursive', 'line-number', 'ignore-case', 'no-ignore-case', 'invert-match', 'word-regexp', 'line-regexp', 'count', 'files-with-matches', 'files-without-match', 'no-filename', 'with-filename', 'only-matching', 'quiet', 'silent', 'no-messages', 'extended-regexp', 'fixed-strings', 'perl-regexp', 'basic-regexp', 'null', 'text', 'initial-tab', 'null-data', 'line-buffered', 'byte-offset', 'unix-byte-offsets', 'color', 'colour', 'no-group-separator']),
  values: new Set(['include', 'exclude', 'exclude-dir', 'exclude-from', 'max-count', 'after-context', 'before-context', 'context', 'directories', 'devices', 'label', 'binary-files', 'group-separator']),
  noPattern: new Set(['help', 'version']),
};
const RG = {
  shortFlags: 'abcFHhIiLlNnoPpqSsUuvwxz0', shortValues: 'efgtTmABCjMErd',
  flags: new Set(['hidden', 'no-ignore', 'ignore-case', 'smart-case', 'case-sensitive', 'line-number', 'no-line-number', 'count', 'count-matches', 'files-with-matches', 'files-without-match', 'fixed-strings', 'word-regexp', 'line-regexp', 'invert-match', 'multiline', 'json', 'stats', 'no-heading', 'heading', 'column', 'follow', 'unrestricted', 'quiet', 'only-matching', 'no-messages', 'pcre2', 'vimgrep', 'sort-files', 'no-filename', 'with-filename', 'text', 'binary', 'null', 'trim', 'no-config', 'no-ignore-vcs', 'no-ignore-dot', 'no-ignore-parent', 'no-ignore-global', 'no-require-git', 'crlf', 'no-unicode', 'passthru']),
  values: new Set(['glob', 'iglob', 'type', 'type-not', 'type-add', 'type-clear', 'max-count', 'max-depth', 'max-filesize', 'after-context', 'before-context', 'context', 'replace', 'threads', 'encoding', 'pre', 'pre-glob', 'color', 'colors', 'sort', 'sortr', 'path-separator', 'ignore-file', 'engine', 'dfa-size-limit', 'regex-size-limit', 'max-columns', 'field-context-separator', 'context-separator']),
  noPattern: new Set(['files', 'type-list', 'help', 'version']),
};
const TABLES = { grep: GREP, egrep: GREP, fgrep: GREP, rg: RG };
const prog = (w) => String(w).replace(/^["']|["']$/g, '').replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();

// The command with each pattern of a grep or rg replaced by the word PATTERN.
export function withoutSearchPatterns(command) {
  const c = String(command ?? '');
  if (!/\b(rg|grep|egrep|fgrep)\b/i.test(c)) return c;
  const statements = cutStatements(c);
  if (!statements) return c;
  const cuts = [];
  for (const { words } of statements) {
    const k = words.findIndex((x) => !/^[A-Za-z_]\w*=/.test(x.w));
    const table = k >= 0 ? TABLES[prog(words[k].w)] : null;
    if (!table) continue;
    const found = patternsOf(words.slice(k + 1), table);
    if (found) cuts.push(...found);
  }
  if (!cuts.length) return c;
  let out = ''; let at = 0;
  for (const [from, to] of cuts.sort((a, b) => a[0] - b[0])) { out += `${c.slice(at, from)}PATTERN`; at = to; }
  return out + c.slice(at);
}

// [[from, to]] of the pattern words among the arguments of one grep/rg, or null when the arguments cannot be read for certain.
function patternsOf(args, table) {
  const cuts = []; const positional = [];
  let byOption = false; let fromFile = false; let noPattern = false; let afterDashes = false;
  for (let j = 0; j < args.length; j++) {
    const { w, start, end } = args[j];
    if (afterDashes) { positional.push(args[j]); continue; }
    if (w === '--') { afterDashes = true; continue; }
    if (w.startsWith('--')) {
      const eq = w.indexOf('=');
      const name = (eq < 0 ? w.slice(2) : w.slice(2, eq)).replace(/["']/g, '');
      if (name === 'regexp' || name === 'file') {
        if (name === 'regexp') byOption = true; else fromFile = true;
        if (eq >= 0) { if (name === 'regexp') cuts.push([start + eq + 1, end]); } else if (args[j + 1]) { if (name === 'regexp') cuts.push([args[j + 1].start, args[j + 1].end]); j++; } else return null;
      } else if (table.values.has(name)) { if (eq < 0) { if (!args[j + 1]) return null; j++; } } else if (table.flags.has(name)) { /* no value */ } else if (table.noPattern.has(name)) noPattern = true;
      else return null;
      continue;
    }
    if (w.length > 1 && w.startsWith('-') && !/^-\d+$/.test(w)) {
      for (let i = 1; i < w.length; i++) {
        const ch = w[i];
        if (/\d/.test(ch)) continue;
        if (table.shortFlags.includes(ch)) continue;
        if (!table.shortValues.includes(ch)) return null;
        if (ch === 'e') byOption = true; else if (ch === 'f') fromFile = true;
        if (i + 1 < w.length) { if (ch === 'e') cuts.push([start + i + 1, end]); } else if (args[j + 1]) { if (ch === 'e') cuts.push([args[j + 1].start, args[j + 1].end]); j++; } else return null;
        break;
      }
      continue;
    }
    positional.push(args[j]);
  }
  // with -f the patterns come from a file, with --files or -h/--help there is none: every positional is a path
  if (noPattern || fromFile) return cuts.length ? cuts : null;
  if (!byOption && positional[0]) cuts.push([positional[0].start, positional[0].end]);
  return cuts;
}
