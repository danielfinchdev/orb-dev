// Two narrow exemptions of the guard, each a CLOSED WHITELIST: when the whole command does not match the grammar
// exactly, the function answers null and the guard keeps its ordinary verdict. Nothing else is parsed or understood.
//   heredocExempt: a quoted heredoc fed to a non-shell program. Only the BODY stops counting for the rules that read
//     `>` as a redirection (writesOutside, writesGitRunsFile, writesProjectFile); every other rule sees the full command.
//   searchExempt: a command made only of read-only search/print programs. Only the words the search programs look for
//     stop counting for the «system» risk (a pattern like `shutdown`); every other rule sees the full command.
const WORD_CH = /[A-Za-z0-9_.\/:=,@%+-]/;
const SPANISH = 'áéíóúüñÁÉÍÓÚÜÑ¿¡';
const MAX_LEN = 400000;

// Quoted text: A (heredoc grammar) keeps shell metacharacters out of quotes too; B (search grammar) only forbids what expands.
// B also keeps the other kind of quote out: PowerShell 5.1 hands a native program `x" --pre y "` as separate arguments.
// Outside Bash and PowerShell (`strict`) the characters a command interpreter reads inside quotes are out too.
const quoteOk = (mode, q, s, strict = false) => {
  for (const ch of s) {
    const c = ch.codePointAt(0);
    if (mode === 'B' && (ch === (q === '"' ? "'" : '"') || (strict && /[&|<>^]/.test(ch)))) return false;
    if (mode === 'B' && SPANISH.includes(ch)) continue;
    if (c < 0x20 || c > 0x7e || ch === q || ch === '$' || ch === '`') return false;
    if (q === '"' && ch === '\\') return false;
    if (mode === 'A' && /[\\#(){}\[\]*?!~;&|<>]/.test(ch)) return false;
  }
  return true;
};
const VAR_IN_QUOTES = /^\$([A-Z][A-Z0-9_]*)(\/[A-Za-z0-9_.\/-]*)?$/;

// Splits text into tokens; null when a character falls outside the grammar.
function lex(text, mode, strict = false) {
  const A = mode === 'A';
  const toks = [];
  let segs = null;
  let start = 0;
  const flush = (end) => { if (segs) { toks.push({ t: 'w', segs, value: segs.map((s) => s.text).join(''), raw: text.slice(start, end) }); segs = null; } };
  const add = (q, s, at) => { if (!segs) { segs = []; start = at; } const last = segs[segs.length - 1]; if (q === '' && last && last.q === '') last.text += s; else segs.push({ q, text: s }); };
  const n = text.length;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    if (ch === ' ') { flush(i); i++; continue; }
    if (ch === '\n' || ch === ';') { flush(i); toks.push({ t: 'sep', v: ch }); i++; continue; }
    if (ch === '&') { if (text[i + 1] !== '&' || text[i + 2] === '&') return null; flush(i); toks.push({ t: 'sep', v: '&&' }); i += 2; continue; }
    if (ch === '|') { if (text[i + 1] === '|') return null; flush(i); toks.push({ t: 'pipe' }); i++; continue; }
    if (ch === '>') {
      if (!A) {
        // the only redirections of B: a lone `2` before `>/dev/null`, `>$null` or `>&1`, closing its statement
        const tail = ['>/dev/null', '>$null', '>&1'].find((x) => text.startsWith(x, i));
        const lone = segs && segs.length === 1 && segs[0].q === '' && segs[0].text === '2' && (start === 0 || ' \n;'.includes(text[start - 1]));
        if (!tail || !lone || !/^ *(?:$|\n|;|&&|\|(?!\|))/.test(text.slice(i + tail.length))) return null;
        segs = null; toks.push({ t: 'null' }); i += tail.length; continue;
      }
      if (segs && segs.length === 1 && segs[0].q === '' && segs[0].text === '2' && text.startsWith('>&1', i) && (i + 3 === n || ' \n;|'.includes(text[i + 3]))) { segs = null; toks.push({ t: 'err' }); i += 3; continue; }
      if (segs || text[i - 1] !== ' ' || text[i + 1] !== ' ') return null;
      toks.push({ t: 'gt' }); i++; continue;
    }
    if (ch === '\u0001') {
      if (!A || segs || text[i - 1] !== ' ' || (i + 1 < n && text[i + 1] !== ' ' && text[i + 1] !== '\n')) return null;
      toks.push({ t: 'hd' }); i++; continue;
    }
    if (ch === '\u0002') {
      const j = text.indexOf('\u0002', i + 1);
      if (!A || segs || j < 0) return null;
      toks.push({ t: 'asg', name: text.slice(i + 1, j) }); i = j + 1;
      if (i < n && !' \n;'.includes(text[i]) && !text.startsWith('&&', i)) return null;
      continue;
    }
    if (ch === '\u0003') {
      if (A || segs) return null;
      toks.push({ t: 'ps' }); i++;
      if (i < n && !' \n;'.includes(text[i]) && !text.startsWith('&&', i)) return null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const j = text.indexOf(ch, i + 1);
      if (j < 0) return null;
      const body = text.slice(i + 1, j);
      if (A && ch === '"' && body.includes('$')) {
        // only one whole "$NAME" or "$NAME/literal" per double-quoted piece
        if (!VAR_IN_QUOTES.test(body)) return null;
        add(ch, body, i); segs[segs.length - 1].v = true; i = j + 1; continue;
      }
      if (!quoteOk(mode, ch, body, strict)) return null;
      add(ch, body, i); i = j + 1; continue;
    }
    if (WORD_CH.test(ch)) { add('', ch, i); i++; continue; }
    return null;
  }
  flush(n);
  return toks;
}
const lexA = (text) => lex(text, 'A');
const splitBy = (toks, kind) => { const out = [[]]; for (const t of toks) { if (t.t === kind) out.push([]); else out[out.length - 1].push(t); } return out; };
const bare = (t) => (t && t.t === 'w' && t.segs.length === 1 && t.segs[0].q === '' ? t.value : null);

// ---------------------------------------------------------------------------------------------- heredoc grammar
const NAME_BLOCK = /^(PATH|IFS|ENV|HOME|CDPATH|SHELL|PWD|OLDPWD|USER|TMPDIR|TEMP|TMP|(?:LD|BASH|NODE|PYTHON|GIT|PS|PROMPT|SHELLOPTS|GLOBIGNORE|MAIL|HIST)[A-Z0-9_]*)$/;
const ENV_OK = new Set(['NODE_NO_WARNINGS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS', 'PYTHONIOENCODING', 'PYTHONUTF8', 'NO_COLOR']);
const WRITE_EXT = /[^\\/]\.(?:mjs|js|cjs|ts|json|md|txt|html|css|xml|svg|kt|rs|toml|yml|yaml|py)$/i;
const NODE_EXT = /[^\\/]\.(?:mjs|js|cjs)$/i;
const PY_EXT = /[^\\/]\.py$/i;
const BAD_BODY = /child_process|execSync|execFile|spawn|exec\(|system\(|subprocess|popen|os\.system|Function\(|eval\(|shell|Bun\.\$|\$`|worker_threads|process\.binding|dlopen/i;
const bodyIsPlain = (body) => {
  if (BAD_BODY.test(body)) return false;
  for (const m of body.matchAll(/import\s*\(/g)) { if (!/^import\s*\(\s*(?:'[^'\n]*'|"[^"\n]*")\s*\)/.test(body.slice(m.index))) return false; }
  return true;
};
// a literal word: no variable, never an option
const isLit = (w, { opt = false } = {}) => w.t === 'w' && !w.segs.some((s) => s.v) && (opt || !w.value.startsWith('-')) && w.value !== '';
// a literal or "$NAME" word; the variable must have been assigned earlier in the command
const isArg = (w, assigned, { opt = true } = {}) => w.t === 'w' && w.value !== '' && w.segs.every((s) => !s.v || assigned.has(/^\$([A-Z0-9_]+)/.exec(s.text)[1])) && (opt || !w.value.startsWith('-'));
// a path into git's, the agents' or the editors' own folders, or one with a `:` (an NTFS stream) other than a drive letter
const badDir = (v) => v.split('/').some((p) => /^\.(?:git|claude|github|husky|vscode|codex|cursor)$/i.test(p)) || v.replace(/^[A-Za-z]:/, '').includes(':');

// One pipeline part of the heredoc grammar. Returns 'asg' | 'cat' | 'stdin' | 'file' | 'plain' or null.
function partA(toks, ctx, allowTail) {
  let hasErr = false;
  let w = toks;
  if (w.length && w[w.length - 1].t === 'err') { if (!allowTail) return null; hasErr = true; w = w.slice(0, -1); }
  if (!w.length) return null;
  if (w[0].t === 'asg') {
    if (w.length !== 1 || hasErr || NAME_BLOCK.test(w[0].name)) return null;
    ctx.assigned.add(w[0].name); return 'asg';
  }
  const hdAt = w.findIndex((t) => t.t === 'hd');
  if (w.some((t) => t.t !== 'w' && t.t !== 'gt' && t.t !== 'hd')) return null;
  const first = bare(w[0]);
  if (first === 'cat') {
    // cat > TARGET <<'WORD'
    if (hasErr || w.length !== 4 || w[1].t !== 'gt' || w[3].t !== 'hd' || w[2].t !== 'w') return null;
    const t = w[2];
    if (!isArg(t, ctx.assigned, { opt: false }) || !WRITE_EXT.test(t.value) || badDir(t.value)) return null;
    return 'cat';
  }
  if (w.some((t) => t.t === 'gt')) return null;
  if (hdAt >= 0 && hdAt !== w.length - 1) return null;
  const words = hdAt >= 0 ? w.slice(0, -1) : w;
  // optional VAR=word prefixes and `timeout N`
  let k = 0;
  while (k < words.length) {
    const m = /^([A-Z][A-Z0-9_]*)=([A-Za-z0-9_.\/:-]*)$/.exec(bare(words[k]) ?? '');
    if (!m) break;
    if (!ENV_OK.has(m[1])) return null;
    k++;
  }
  const hadPrefix = k > 0;
  if (bare(words[k]) === 'timeout' && /^\d{1,4}$/.test(bare(words[k + 1]) ?? '')) k += 2;
  const prog = bare(words[k]);
  if (prog === 'node' || prog === 'python' || prog === 'python3') {
    k++;
    const py = prog !== 'node';
    if (hdAt >= 0) {
      if (!py && bare(words[k]) === '--input-type=module') k++;
      if (bare(words[k]) !== '-') return null;
      k++;
      for (; k < words.length; k++) if (!isArg(words[k], ctx.assigned)) return null;
      return 'stdin';
    }
    if (!ctx.afterHd) return null;
    const f = words[k];
    if (!f || !isArg(f, ctx.assigned, { opt: false }) || !(py ? PY_EXT : NODE_EXT).test(f.value) || badDir(f.value)) return null;
    for (k++; k < words.length; k++) if (!isArg(words[k], ctx.assigned)) return null;
    return 'file';
  }
  if (hasErr || hdAt >= 0 || hadPrefix || k !== 0) return null;
  const rest = words.slice(1);
  if (first === 'cd') return rest.length === 1 && isArg(rest[0], ctx.assigned, { opt: false }) ? 'plain' : null;
  if (first === 'mkdir') return rest.length >= 2 && bare(rest[0]) === '-p' && rest.slice(1).every((x) => isArg(x, ctx.assigned, { opt: false })) ? 'plain' : null;
  if (first === 'set') return rest.length === 1 && bare(rest[0]) === '-e' ? 'plain' : null;
  if (first === 'echo') return rest.every((x) => isLit(x)) ? 'plain' : null;
  if (first === 'ls') return rest.every((x) => isLit(x) || /^-(?:[lahR1]+)$/.test(bare(x) ?? '')) ? 'plain' : null;
  return null;
}
const TAIL_PROGS = new Set(['cut', 'head', 'tail', 'wc']);
const tailOk = (toks) => {
  if (!toks.length || toks.some((t) => t.t !== 'w') || !TAIL_PROGS.has(bare(toks[0]))) return false;
  return toks.slice(1).every((x) => (bare(x) !== null ? /^-?[A-Za-z0-9,._\/-]*$/.test(x.value) : x.segs.every((s) => !s.v)) && x.value !== '');
};

// Whether the command is a Bash command made only of the closed statements around one quoted heredoc to a non-shell
// program. Returns { stripped } (the command without the heredoc body, for the redirection rules) or null.
export function heredocExempt(command, tool) {
  try {
    if (!/^bash$/i.test(String(tool ?? ''))) return null;
    const c = String(command ?? '');
    if (c.length > MAX_LEN || c.length < 8 || /[\r\0]/.test(c)) return null;
    const lines = c.split('\n');
    const o = lines.findIndex((l) => l.includes('<<'));
    if (o < 0) return null;
    const m = /^(.*?)<<'([A-Z][A-Z0-9_]*)'(.*)$/.exec(lines[o]);
    if (!m) return null;
    const word = m[2];
    const t = lines.findIndex((l, i) => i > o && l === word);
    if (t < 0) return null;
    const body = lines.slice(o + 1, t).join('\n');
    const visible = [...lines.slice(0, o), `${m[1]}\u0001${m[3]}`, ...lines.slice(t + 1)].join('\n');
    // printable ASCII and newline only (the private markers are added below)
    if (!/^[\n\x20-\x7e\u0001]*$/.test(visible)) return null;
    const text = visible.replace(/\b([A-Z][A-Z0-9_]*)=\$\(cat (\/[A-Za-z0-9_.\/-]+)\)/g, '\u0002$1\u0002');
    if (/[\\\x60#(){}\[\]*?!~<]|\$['"{]/.test(text)) return null;
    const toks = lexA(text);
    if (!toks) return null;
    const ctx = { assigned: new Set(), afterHd: false };
    let kinds = 0;
    let hdKind = null;
    for (const stmt of splitBy(toks, 'sep')) {
      if (!stmt.length) continue;
      const parts = splitBy(stmt, 'pipe');
      const kind = partA(parts[0], ctx, true);
      if (!kind) return null;
      if (parts.length > 1 && kind !== 'stdin' && kind !== 'file') return null;
      if (parts.slice(1).some((p) => !tailOk(p))) return null;
      if (parts[0].some((x) => x.t === 'hd')) { if (kind !== 'cat' && kind !== 'stdin') return null; kinds++; hdKind = kind; ctx.afterHd = true; }
    }
    if (kinds !== 1) return null;
    if (hdKind === 'stdin' && !bodyIsPlain(body)) return null;
    return { stripped: [...lines.slice(0, o + 1), ...lines.slice(t)].join('\n') };
  } catch { return null; }
}

// ---------------------------------------------------------------------------------------------- search grammar
const SEARCHERS = new Set(['rg', 'grep', 'egrep', 'fgrep', 'Select-String', 'select-string', 'sls']);
const PLAIN = new Set(['head', 'tail', 'sort', 'wc', 'cut', 'cat', 'ls', 'echo', 'cd']);
const DIGITS = /^\d{1,5}$/;
const WORDLIKE = /^[A-Za-z0-9_+-]+$/;
const GREP_SHORT = new Set([...'nirRlcwvoEFPhHsqS']);
// short options of the plain programs: [letters without a value, letters that take a value]
const PLAIN_OPTS = { head: ['', 'nc'], tail: ['', 'nc'], sort: ['rnu', ''], wc: ['lwcm', ''], cut: ['', 'dfc'], cat: ['n', ''], ls: ['lahR1', ''], echo: ['', ''], cd: ['', ''] };

// Parses the words after a program name against its option list; true when every one is allowed.
function argsOk(prog, words) {
  const ps = prog === 'Select-String' || prog === 'select-string' || prog === 'sls';
  const searcher = SEARCHERS.has(prog);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const opt = w.segs[0].q === '' && w.segs[0].text.startsWith('-');
    if (!opt) { if (w.value.startsWith('-')) return false; continue; }
    const v = w.value;
    if (ps) {
      if (v === '-Recurse' || v === '-SimpleMatch') continue;
      if (v === '-Pattern' || v === '-Path') { const nx = words[++i]; if (!nx || nx.value.startsWith('-') || nx.value === '') return false; continue; }
      return false;
    }
    if (searcher) {
      if (v === '--no-heading' || v === '--hidden') continue;
      if (/^--(?:include|glob)=[\w.*,\/!-]+$/.test(v)) continue;
      if (v === '--glob' || v === '--type') { const nx = words[++i]; if (!nx || nx.value.startsWith('-') || nx.value === '' || (v === '--type' && !WORDLIKE.test(nx.value))) return false; continue; }
      if (/^--type=[A-Za-z0-9_+-]+$/.test(v)) continue;
      if (!/^-[A-Za-z0-9]+$/.test(v)) return false;
      for (let k = 1; k < v.length; k++) {
        const ch = v[k];
        if (GREP_SHORT.has(ch)) continue;
        if ('ABCm'.includes(ch)) { const rest = v.slice(k + 1); if (rest) { if (!DIGITS.test(rest)) return false; } else { const nx = words[++i]; if (!nx || !DIGITS.test(nx.value)) return false; } break; }
        if (ch === 'g' || ch === 't') { const rest = v.slice(k + 1); if (rest) { if (ch === 't' && !WORDLIKE.test(rest)) return false; } else { const nx = words[++i]; if (!nx || nx.value.startsWith('-') || nx.value === '' || (ch === 't' && !WORDLIKE.test(nx.value))) return false; } break; }
        return false;
      }
      continue;
    }
    const [flags, valued] = PLAIN_OPTS[prog];
    if ((prog === 'head' || prog === 'tail') && /^-\d{1,5}$/.test(v)) continue;
    if (!/^-[A-Za-z0-9,._-]+$/.test(v)) return false;
    for (let k = 1; k < v.length; k++) {
      const ch = v[k];
      if (flags.includes(ch)) continue;
      if (valued.includes(ch)) { const rest = v.slice(k + 1); if (!rest) { const nx = words[++i]; if (!nx || nx.value.startsWith('-') || nx.value === '') return false; } break; }
      return false;
    }
  }
  return true;
}

// A search command that is one statement of rg or grep, with no pipe, separator, substitution or interpreter: its grammar
// admits no file redirection, so a `>` in a quoted pattern (`rg '<h1>/' src`) is text, not a write.
export const loneSearch = (command) => /^ *(?:rg|grep|egrep|fgrep) /.test(command) && !/[|;\n`$]|&&/.test(command);

// Whether the whole command is read-only search/print statements. Returns { masked } (the command with the arguments of
// the search programs replaced, to judge the «system» risk on) or null.
export function searchExempt(command, tool) {
  try {
    if (process.env.RIPGREP_CONFIG_PATH !== undefined || process.env.GREP_OPTIONS !== undefined) return null;
    const c = String(command ?? '');
    if (c.length > MAX_LEN || c.length < 3) return null;
    if (!new RegExp(`^[\\n\\x20-\\x7e${SPANISH}]*$`).test(c)) return null;
    // the Codex PowerShell wrapper's own settings, as whole statements of plain literals
    const text = c.replace(/(^|[;\n]|&&)( *)(\$null=\$null|\$env:(?:CARGO_HOME|RUSTUP_HOME|CARGO_BUILD_JOBS)='[A-Za-z0-9_.\/\\:-]*')(?= *(?:;|\n|&&|$))/g, '$1$2\u0003');
    const toks = lex(text, 'B', !/^(?:bash|powershell)$/i.test(String(tool ?? '')));
    if (!toks) return null;
    const out = [];
    let searches = 0;
    for (const stmt of splitBy(toks, 'sep')) {
      if (!stmt.length) continue;
      if (stmt.length === 1 && stmt[0].t === 'ps') { out.push('x'); continue; }
      for (let part of splitBy(stmt, 'pipe')) {
        if (part.length && part[part.length - 1].t === 'null') part = part.slice(0, -1);
        if (!part.length || part.some((t) => t.t !== 'w')) return null;
        const prog = bare(part[0]);
        if (prog === null || !(SEARCHERS.has(prog) || PLAIN.has(prog))) return null;
        const args = part.slice(1);
        if (!argsOk(prog, args)) return null;
        if (SEARCHERS.has(prog)) { searches++; out.push(`${prog} x`); } else out.push(part.map((x) => x.raw).join(' '));
      }
    }
    return searches ? { masked: out.join(' ; ') } : null;
  } catch { return null; }
}
