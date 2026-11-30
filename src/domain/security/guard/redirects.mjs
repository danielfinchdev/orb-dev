// Which `>` of a command are certainly text and not a redirection (`Err(e) => x` inside a string, a here-string or a
// quoted heredoc). Exact only where the quoting can be parsed with certainty and the text goes to a program that does
// not run it as shell; anything else (unbalanced quotes, comments with quotes, line continuations, `$'…'`, command
// substitution, smart quotes, a shell or `eval` anywhere) returns no exemption, so the caller judges it as before.
import { unq } from './shell-text.mjs';

// the regex every rule uses to find `>` / `>>` and its target (not `2>` / `&>`, which redirect a stream)
export const REDIRECT = /(?<![0-9&])>>?\s*("[^"]+"|'[^']+'|[^\s|&;<>]+)/g;

const OPEN = String.fromCharCode(0xE000); const CLOSE = String.fromCharCode(0xE001); const HERE = String.fromCharCode(0xE002);
const SMART_QUOTES = new RegExp('[' + String.fromCharCode(0x2018) + '-' + String.fromCharCode(0x201f) + ']');
const PLACEHOLDER = new RegExp(`${OPEN}(\\d+)${CLOSE}`, 'g');
const MARK = (id) => `${OPEN}${id}${CLOSE}`; const HMARK = (id) => `${HERE}${id}${CLOSE}`;
// Programs that read their input as shell, or run what they are given through one. Found anywhere outside the text (or
// glued to it: ba''sh), the whole command is judged as before.
const RUNNERS = new Set(['bash', 'sh', 'zsh', 'dash', 'ash', 'ksh', 'mksh', 'csh', 'tcsh', 'fish', 'nu', 'xonsh', 'busybox', 'cmd', 'powershell', 'pwsh', 'wsl',
  'ssh', 'eval', 'iex', 'invoke-expression', 'source', 'xargs', 'start-process', 'saps', 'start', 'invoke-command', 'icm', 'start-job', 'sbc', 'scriptblock', 'su', 'sudo', 'doas', 'runas', 'psexec',
  'exec', 'wt', 'mshta', 'wscript', 'cscript', 'rundll32', 'conhost', 'osascript', 'expect', 'screen', 'tmux']);
// What may own a text: the program that gets it only prints it, writes it, searches it or reads it as its own language
// (and, for the languages, the code does not start programs). Whatever is not here keeps the old verdict.
const TEXT_ONLY = new Set(['echo', 'printf', 'write-output', 'write-host', 'write-error', 'write-warning', 'write-verbose', 'write-information', 'out-string', 'out-null', 'out-file', 'set-content',
  'add-content', 'tee', 'tee-object', 'cat', 'type', 'get-content', 'gc', 'head', 'tail', 'wc', 'sort', 'uniq', 'tr', 'cut', 'base64', 'jq', 'curl', 'rg', 'grep', 'egrep', 'fgrep', 'findstr', 'select-string', 'sls']);
const LANGUAGES = new Set(['node', 'nodejs', 'python', 'python3', 'py', 'deno', 'bun', 'tsx', 'ts-node']);
const LANGUAGE_EXEC = /\b(child_process|exec(?:File|Sync|le|lp|vp?e?)?|spawn\w*|system|popen|subprocess|os\.\w+|Deno\.(?:run|Command)|Bun\.(?:spawn|\$)|Process\.Start|ShellExecute|WScript|ActiveXObject|import\s+os|shell)\b/;
const GIT_TEXT = new Set(['commit', 'tag', 'log', 'grep', 'notes', 'show', 'diff', 'merge', 'stash', 'add', 'status', 'blame']);
const GH_TEXT = new Set(['issue', 'pr', 'release', 'gist', 'search']);
const SEARCH = new Set(['rg', 'grep', 'egrep', 'fgrep', 'findstr', 'select-string', 'sls']);

const progName = (w) => String(w ?? '').replace(/^.*[\\/]/, '').replace(/\.(exe|cmd|bat|ps1)$/i, '').toLowerCase();

// One reading of the command (bash or PowerShell): the literal texts [{ kind, from, to, at, text }] with their span
// (from, to: the exempt interior) and where they start (at), the command without them (skel), or null when it cannot
// be read with certainty.
// what can start something in the scan: the rest is copied as it is
const SPECIAL = /[\\`#'"<\n]/g;
function scan(c, mode) {
  const ps = mode === 'ps';
  const items = []; let skel = ''; const pending = [];
  const n = c.length;
  const wordStart = (i) => i === 0 || /[\s;|&(){}]/.test(c[i - 1]);
  let i = 0;
  const put = (item, close) => { items.push(item); skel += `${OPEN}${items.length - 1}${CLOSE}`; i = close; };
  while (i < n) {
    const ch = c[i];
    if (!ps && ch === '\\') { if (/[\r\n]/.test(c[i + 1] ?? '')) return null; skel += c.slice(i, i + 2); i += 2; continue; }
    if (ch === '`') {
      if (!ps || /[\r\n]/.test(c[i + 1] ?? '') || i + 1 >= n) return null;
      skel += c.slice(i, i + 2); i += 2; continue;
    }
    if (ch === '#' && wordStart(i)) {
      let e = c.indexOf('\n', i); if (e < 0) e = n;
      if (/['"`]/.test(c.slice(i, e))) return null;
      skel += c.slice(i, e); i = e; continue;
    }
    if (ps && ch === '<' && (c[i + 1] === '#' || c[i + 1] === '<')) return null;
    if (ch === "'" || ch === '"') {
      if (c[i - 1] === '$' && !ps) return null;
      const hereOpen = ps && c[i - 1] === '@' && /^["']\r?\n/.test(c.slice(i, i + 3));
      if (hereOpen) {
        if (i >= 2 && /[\w$]/.test(c[i - 2])) return null;
        const close = c.indexOf(`\n${ch}@`, i);
        if (close < 0) return null;
        const bodyFrom = c.indexOf('\n', i) + 1;
        const text = c.slice(bodyFrom, close);
        if (ch === '"' && /\$\(|`/.test(text)) return null;
        skel = skel.slice(0, -1); // the `@`
        put({ kind: 'here', from: bodyFrom, to: close, at: i - 1, text }, close + 3);
        continue;
      }
      let j = i + 1;
      if (ch === "'") {
        if (ps) { for (;;) { j = c.indexOf("'", j); if (j < 0) return null; if (c[j + 1] === "'") { j += 2; continue; } break; } }
        else { j = c.indexOf("'", j); if (j < 0) return null; }
      } else {
        for (;;) {
          if (j >= n) return null;
          const d = c[j];
          if (!ps && d === '\\') { j += 2; continue; }
          if (ps && d === '`') { if (j + 1 >= n || /[\r\n]/.test(c[j + 1])) return null; j += 2; continue; }
          if (ps && d === '"' && c[j + 1] === '"') { j += 2; continue; }
          if (d === '"') break;
          if (d === '`' || (d === '$' && c[j + 1] === '(')) return null;
          j++;
        }
      }
      put({ kind: ch === "'" ? 'sq' : 'dq', from: i + 1, to: j, at: i, text: c.slice(i + 1, j) }, j + 1);
      continue;
    }
    if (!ps && ch === '<' && c[i + 1] === '<' && c[i + 2] !== '<') {
      const m = /^<<(-?)[ \t]*(?:'([A-Za-z_]\w*)'|"([A-Za-z_]\w*)"|\\([A-Za-z_]\w*)|([A-Za-z_]\w*))(?=[\s;&|()<>]|$)/.exec(c.slice(i, i + 80));
      if (!m) return null;
      const quoted = m[2] !== undefined || m[3] !== undefined || m[4] !== undefined;
      const rec = { kind: 'heredoc', delim: m[2] ?? m[3] ?? m[4] ?? m[5], strip: m[1] === '-', quoted, at: i, text: '' };
      items.push(rec); pending.push(items.length - 1);
      skel += `${HERE}${items.length - 1}${CLOSE}`; i += m[0].length; continue;
    }
    if (ch === '\n' && pending.length) {
      skel += '\n'; let pos = i + 1;
      for (const id of pending) {
        const it = items[id]; let from = pos; let end = -1; let next = -1;
        while (from <= n) {
          let e = c.indexOf('\n', from); const last = e < 0; if (last) e = n;
          const line = c.slice(from, e);
          if (/\r/.test(line)) return null;
          const cand = it.strip ? line.replace(/^\t+/, '') : line;
          if (cand === it.delim) { end = from; next = e; break; }
          if (line.trim() === it.delim) return null; // the shell would not end it here, we would
          if (last) break;
          from = e + 1;
        }
        if (end < 0) return null;
        it.from = pos; it.to = end; it.text = c.slice(pos, end); pos = Math.min(next + 1, n);
        // an unquoted body expands: a substitution in it runs, so it stays judged
        it.exempt = it.quoted || !/\$\(|`/.test(it.text);
      }
      pending.length = 0; i = pos; continue;
    }
    SPECIAL.lastIndex = i + 1; const hit = SPECIAL.exec(c); const next = hit ? hit.index : n;
    skel += c.slice(i, next); i = next;
  }
  if (pending.length) return null;
  return { items, skel };
}

const stages = (skel) => {
  // [{ words, pipe }]: the stages of a command line split at ; & && || new lines and brackets, with the pipe group of each.
  const out = []; let cur = ''; let pipe = 0; let join = false;
  const flush = () => { out.push({ text: cur, pipe: join ? pipe : ++pipe }); cur = ''; };
  for (let i = 0; i < skel.length; i++) {
    const ch = skel[i];
    if (ch === '|' && skel[i + 1] !== '|' && skel[i - 1] !== '|') { flush(); join = true; if (skel[i + 1] === '&') i++; continue; }
    if (ch === '|' || ch === ';' || ch === '\n' || ch === '(' || ch === ')' || ch === '{' || ch === '}' || (ch === '&' && !/[<>]/.test(skel[i - 1] ?? '') && skel[i + 1] !== '>')) { flush(); join = false; if (skel[i + 1] === ch && (ch === '&' || ch === '|')) i++; continue; }
    cur += ch;
  }
  flush();
  return out;
};

// The words of a stage; a quoted text is put back in its word (so `'node'` and `ba''sh` read as the program they name).
const stageWords = (text, items) => text.split(/\s+/).filter(Boolean).map((w) => w.replace(PLACEHOLDER, (_m, id) => (items[id].kind === 'sq' || items[id].kind === 'dq' ? items[id].text : ''))).filter(Boolean);
const IS_REDIRECT = new RegExp(`^(?:\\d*[<>]|&>|\\*>)|${HERE}`);
const programOf = (words) => {
  for (let k = 0; k < words.length; k++) {
    const w = words[k];
    if (/[\r\n]/.test(w)) return null; // a text with lines is not the name of a program
    if (IS_REDIRECT.test(w) || w === '&' || w === '.') continue;
    if (/^[A-Za-z_]\w*=/.test(w)) continue; // VAR=value before the program
    if (/^\$[\w:.]+$/.test(w) && /^[+]?=/.test(words[k + 1] ?? '')) return null; // $x = … : an assignment, no program
    if (/^\$[\w:.]+[+]?=/.test(w)) return null;
    return { name: progName(w), at: k };
  }
  return null;
};
const okStage = (st, items, mine) => {
  const words = stageWords(st.text, items);
  const prog = programOf(words);
  if (!prog) return true;
  const rest = words.slice(prog.at + 1);
  const { name } = prog;
  if (/^\[(?:system\.)?io\.file\]::(?:write|append)/i.test(words[prog.at])) return true;
  if (SEARCH.has(name)) return !rest.some((w) => /^(--pre(=|$)|--search-zip$|-z$)/.test(w));
  if (TEXT_ONLY.has(name)) return true;
  if (name === 'git') {
    if (rest.some((w) => /^(-c|--config-env.*|--exec-path.*)$/.test(w))) return false;
    const sub = rest.find((w, k) => !w.startsWith('-') && !(k > 0 && /^-C$/.test(rest[k - 1])));
    if (!GIT_TEXT.has(sub)) return false;
    return !(sub === 'grep' && rest.some((w) => /^(-O|--open-files-in-pager)/.test(w)));
  }
  if (name === 'gh') return GH_TEXT.has(rest[0]);
  if (LANGUAGES.has(name)) return !mine.some((it) => LANGUAGE_EXEC.test(it.text));
  return false;
};

function exemptItems(c, mode, r = scan(c, mode)) {
  if (!r || r.items.length > 2000) return [];
  const { items, skel } = r;
  const sts = stages(skel);
  // a shell outside the texts, or a text that is itself a program name (`'bash' -c …`, ba''sh)
  for (const st of sts) for (const w of stageWords(st.text, items)) if (RUNNERS.has(progName(w))) return [];
  if (/(?:^|[\s;&|(])\.\s+[^\s|;&]/.test(skel)) return [];
  const idsOf = new RegExp(`[${OPEN}${HERE}](\\d+)${CLOSE}`, 'g');
  const byPipe = new Map();
  for (const st of sts) { const g = byPipe.get(st.pipe) ?? { stages: [], ids: [] }; g.stages.push(st); for (const m of st.text.matchAll(idsOf)) g.ids.push(Number(m[1])); byPipe.set(st.pipe, g); }
  const out = [];
  for (const g of byPipe.values()) {
    const mine = g.ids.map((id) => items[id]);
    if (!mine.length || !g.stages.every((s) => okStage(s, items, mine))) continue;
    for (const it of mine) if (!(it.kind === 'heredoc' && !it.exempt) && !((it.kind === 'dq' || it.kind === 'sq') && !it.text)) out.push(it);
  }
  return out;
}

let memo = { key: '', ranges: [] };
// The [from, to) spans of the command whose `>` are text. Unknown shell: only what both readings agree on; a heredoc
// is not PowerShell, so a command with one is read as bash alone.
export function textSpans(command, shell) {
  const c = String(command ?? '');
  if (!c.includes('>') || SMART_QUOTES.test(c) || c.length > 200_000) return [];
  const key = `${shell ?? ''}\u0000${c}`;
  if (memo.key === key) return memo.ranges;
  const span = (it) => [it.from, it.to];
  let ranges;
  if (shell === 'ps') ranges = exemptItems(c, 'ps').map(span);
  else {
    const parsed = scan(c, 'bash'); const bash = exemptItems(c, 'bash', parsed);
    if (parsed?.items.some((it) => it.kind === 'heredoc')) ranges = bash.map(span);
    else {
      const ps = exemptItems(c, 'ps').map(span);
      // the spans of each reading are disjoint: one sweep over both, sorted
      const A = bash.map(span).sort((p, q) => p[0] - q[0]); const B = ps.sort((p, q) => p[0] - q[0]);
      ranges = [];
      for (let a = 0, b = 0; a < A.length && b < B.length;) {
        const from = Math.max(A[a][0], B[b][0]); const to = Math.min(A[a][1], B[b][1]);
        if (from < to) ranges.push([from, to]);
        if (A[a][1] < B[b][1]) a++; else b++;
      }
    }
  }
  ranges.sort((p, q) => p[0] - q[0]);
  memo = { key, ranges };
  return ranges;
}

// The matches of REDIRECT that are real redirections: those whose `>` is not inside a text. A match that begins in a
// text is skipped from its first `>`, so what follows is still read (its target could swallow a real redirection).
export function redirections(command, shell) {
  const c = String(command ?? '');
  const spans = textSpans(c, shell);
  const out = [];
  const re = new RegExp(REDIRECT.source, 'g');
  for (let m = re.exec(c); m; m = re.exec(c)) {
    if (inSpan(spans, m.index)) { re.lastIndex = m.index + 1; continue; }
    out.push(m);
  }
  return out;
}
export const redirectTargets = (command, shell) => redirections(command, shell).map((m) => unq(m[1]));
// binary search over the sorted, disjoint spans
function inSpan(spans, at) {
  let lo = 0; let hi = spans.length - 1;
  while (lo <= hi) { const mid = (lo + hi) >> 1; if (at < spans[mid][0]) hi = mid - 1; else if (at >= spans[mid][1]) lo = mid + 1; else return true; }
  return false;
}
