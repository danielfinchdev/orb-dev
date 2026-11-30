// Secrets in text, file names and diffs: hiding them in what is logged or shown, and finding them before a commit.
// Pure: the caller runs git (stagedSecrets takes it).

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE|PGP[A-Z ]*)-----[\s\S]*?(?:-----END [A-Z ]*-----|$)/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{16,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxai-[A-Za-z0-9]{8,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}/g
];
export function redactSecrets(text) {
  return SECRET_PATTERNS.reduce((out, re) => out.replace(re, '[secreto oculto]'), String(text ?? ''));
}

// For a card the owner reads before allowing a command: only what is recognised is hidden, never the text around it.
// After a BEGIN marker only provable key material is hidden: runs of base64 that open with the prefix of a key format, all of
// one fixed width (the last one may be shorter, and only it ends in =), each with something besides lowercase letters, and
// none that reads like a path. The first line that is not so ends it and stays visible, as does every header, END marker
// and anything in a block that is not proven. The note says how many characters are hidden.
const PEM_BEGIN = /-----BEGIN [A-Z ]*(?:PRIVATE KEY|CERTIFICATE|PGP[A-Z ]*)-----/g;
const KEY_PREFIX = /^(?:MI|MH|MC|MF|MG|b3BlbnNzaC1rZXkt|LS0t|mQ|lQ)/;
const LINE_SEP = /^(?:\r\n|\n|\r|\\r\\n|\\n|\\r)/;
const LINE_OPEN = /^[ \t]*(?:>[ \t]*)*["']?/;
const KEY_HEADER = /^(?:Proc-Type|DEK-Info|Version|Comment|Charset|Hash|MessageID):[^\r\n\\]*/i;
const B64_RUN = /^[A-Za-z0-9+/]+={0,2}/;
const MIN_WIDTH = 32;
// a base64 run that is a path (/c/Users/me/x) or a drive path is not a key line
const looksLikePath = (s) => /^\/[a-z][a-z0-9._-]{0,30}\/[A-Za-z0-9._-]+/.test(s) || /^[A-Za-z]:[\\/]/.test(s);
export function redactSecretsForCard(text, lang = 'es') {
  const src = String(text ?? '');
  let out = '';
  let at = 0;
  PEM_BEGIN.lastIndex = 0;
  for (let begin = PEM_BEGIN.exec(src); begin; begin = PEM_BEGIN.exec(src)) {
    const from = begin.index + begin[0].length;
    if (from < at) continue;
    const runs = [];
    let p = from;
    for (let first = true; ; first = false) {
      const sep = LINE_SEP.exec(src.slice(p));
      if (!sep && !first) break;
      let q = p + (sep ? sep[0].length : 0);
      q += LINE_OPEN.exec(src.slice(q))[0].length;
      const rest = src.slice(q);
      if (!runs.length) {
        const header = KEY_HEADER.exec(rest);
        if (header) { p = q + header[0].length; continue; }
        if (!rest) break;
        if (LINE_SEP.test(rest)) { p = q; continue; } // a blank line before the body
      }
      const run = B64_RUN.exec(rest);
      if (!run) break;
      const body = run[0];
      const width = runs.length ? runs[0].text.length : body.length;
      if (runs.at(-1)?.short) break;
      if (!runs.length && (!KEY_PREFIX.test(body) || body.length < MIN_WIDTH)) break;
      if (!/[^a-z]/.test(body) || (runs.length && looksLikePath(body))) break;
      const padded = body.endsWith('=');
      const short = body.length < width;
      if (body.length > width || (short && body.length % 4 !== 0)) break;
      runs.push({ s: q, e: q + body.length, text: body, short: short || padded });
      p = q + body.length;
      // anything but a line break after it (a closing quote, a command, the END marker) ends the body there
      if (!LINE_SEP.test(src.slice(p))) break;
    }
    if (!runs.length) continue;
    const n = runs.reduce((sum, r) => sum + r.text.length, 0);
    out += `${src.slice(at, runs[0].s)}${lang === 'en' ? `[${n} characters of key hidden]` : `[${n} caracteres de la clave ocultos]`}`;
    at = runs.at(-1).e;
  }
  out += src.slice(at);
  const word = lang === 'en' ? '[secret hidden]' : '[secreto oculto]';
  return SECRET_PATTERNS.slice(1).reduce((s, re) => s.replace(re, word), out);
}

// Files that must never be committed automatically (a task may create them; the user decides what to do).
// BITACORA.md is private: it must never travel in a task branch.
const SECRET_FILES = [/(^|\/)BITACORA\.md$/i, /(^|\/)\.env(\..+)?$/i, /\.env$/i, /\.(pem|key|pfx|p12|jks|keystore|db|sqlite3?|kdbx|ppk|asc|gpg)$/i,
  /(^|\/)id_(rsa|dsa|ecdsa|ed25519)[^/]*$/i, /(^|\/)\.?(credentials|client_secrets?|service[-_]?account[^/]*|panel-token|sessions|auth|token|tokens|secrets?)\.json$/i, /(^|\/)\.claude\.json$/i, /(^|\/)clave\.bin$/i,
  /(^|\/)\.(npmrc|pypirc|netrc|git-credentials|htpasswd|dockercfg)$/i, /(^|\/)\.docker\/config\.json$/i, /(^|\/)\.(aws|ssh|gnupg|codex[^/]*|claude)\//i, /\.(token|secret)$/i];
export const isSecretPath = (file) => { const f = String(file ?? '').replace(/\\/g, '/'); return SECRET_FILES.some((re) => re.test(f)) && !/(^|\/)\.env\.example$/i.test(f); };

// Paths from "git status --porcelain -z" (NUL separated: no quoting or escaping, so names with spaces, quotes or accents are exact).
// A rename entry carries the old path in the next field, which is skipped.
export function porcelainPaths(z) {
  const parts = String(z ?? '').split('\0'); const out = [];
  for (let i = 0; i < parts.length; i++) {
    const entry = parts[i]; if (entry.length < 4) continue;
    out.push(entry.slice(3).replace(/\\/g, '/'));
    if (/^[RC]/.test(entry)) i++;
  }
  return out;
}
// secrets by content, not only by file name (a key pasted into config-prueba.env or notas.txt). The same patterns
// as redactSecrets, plus a "KEY = value" assignment whose value looks like a real key (letters and digits, 16+ characters,
// no code around it), so TOKEN_LIMIT = 123456789012 or apiKey: process.env.API_KEY do not count.
const CONTENT_PATTERNS = SECRET_PATTERNS.map((re) => new RegExp(re.source, re.flags.replace('g', '')));
const ASSIGN_RE = /\b[A-Za-z0-9_]*(?:api_?key|secret|token|password|passwd)[A-Za-z0-9_]*["']?\s*[:=]\s*["']?([A-Za-z0-9_\-+/=]{16,})/i;
const PLACEHOLDER = /^(x{4,}|your|tu_|example|changeme|placeholder|dummy|test|fake)/i;
export function looksSecretText(text) {
  const t = String(text ?? '');
  if (CONTENT_PATTERNS.some((re) => re.test(t))) return true;
  const m = ASSIGN_RE.exec(t);
  return Boolean(m && /[A-Za-z]/.test(m[1]) && /\d/.test(m[1]) && !PLACEHOLDER.test(m[1]));
}
// Files whose ADDED lines look like a secret, from a unified diff ("git diff --cached -U0" or "git log -p"). Removed
// lines do not count (taking a key out must always be possible), nor .env.example files. At most 5 MB are read.
export function secretsInDiff(diff) {
  const hits = new Set(); let file = null;
  for (const line of String(diff ?? '').slice(0, 5_000_000).split('\n')) {
    if (line.startsWith('+++ ')) {
      const name = line.slice(4).replace(/^"|"$/g, '');
      file = name === '/dev/null' ? null : name.replace(/^b\//, '');
      continue;
    }
    if (file && line.startsWith('+') && !/(^|\/)[^/]*\.env\.example$/i.test(file) && looksSecretText(line.slice(1))) hits.add(file);
  }
  return [...hits];
}
// The same with a git that answers with a promise (the engine's asynchronous one, called as git(dir, ...args)).
// An output that git cut or ran out of time on is never read as «no secrets»: it throws.
export const stagedSecretsAsync = async (dir, git) => {
  const r = await git(dir, '-c', 'core.quotePath=false', 'diff', '--cached', '-U0', '--no-color', '--no-ext-diff');
  if (r.cut || r.timedOut) throw new Error('git output incomplete');
  return secretsInDiff(r.stdout);
};

// Accepts the -z output (preferred) or plain lines (old callers and tests).
export function secretFiles(porcelain) {
  const text = String(porcelain ?? '');
  const files = text.includes('\0') ? porcelainPaths(text) : text.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).replace(/^"|"$/g, '').replace(/^.* -> /, '').replace(/\\/g, '/'));
  return files.filter(isSecretPath);
}
