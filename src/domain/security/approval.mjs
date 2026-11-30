// Approvals of sensitive tasks: only the app (a click by the user) signs them; the scheduler verifies them.
// The signature is an HMAC with a key made from this PC's secret. In the app the secret stays sealed by Windows in Rust
// (src-tauri/vault/src/machine.rs) and the engine holds only this key in memory, so an agent that reads files cannot
// forge an approval. Without the app (tests, or a system without that sealing) it comes from <home>/core/datos/clave.bin.
// The MCP server never gets the secret: it cannot sign, and it treats unverifiable approvals as missing (safe side).
import crypto from 'node:crypto';
import { ctx } from '../../platform/context.mjs';
import { machineKeys } from '../../platform/keys.mjs';

let cached = null;
export function defaultApprovalKey() {
  if (ctx.keys) return ctx.keys.approval;
  if (!cached || cached.home !== ctx.home) cached = { home: ctx.home, key: machineKeys().approval };
  return cached.key;
}

// What the user approves: changing any of this invalidates the approval.
// and the task's permission level when it is «Preguntar», and what the user's own message asked for (a task that
// may push because the user said «súbelo»): added only when set, so the approvals signed before keep matching.
export function contentHash(task) {
  const extra = [];
  if (task.autonomy === 'preguntar') extra.push('preguntar');
  const asked = asList(task.user_asked);
  if (asked.length) extra.push([...asked].sort());
  return crypto.createHash('sha256').update(JSON.stringify([task.description, task.agent, task.model ?? null, task.project_path ?? null,
    [...task.sensitivity].sort(), task.reasoning ?? null, Boolean(task.fast), task.mode ?? 'carpeta', Boolean(task.readonly), ...(extra.length ? [extra] : [])])).digest('hex');
}
const asList = (v) => { if (Array.isArray(v)) return v; try { const j = JSON.parse(v ?? '[]'); return Array.isArray(j) ? j : []; } catch { return []; } };
// user_asked marker: the creator itself tagged the task «publish» (as opposed to the keyword net), so its approval may grant a push.
export const PUBLISH_TAGGED = 'publish_tagged';
// Whether the user's approval of a task lets it push: only when the task carries the explicit publish tag and the approval verified.
export const approvalGrantsPublish = (task, approved) => Boolean(approved && asList(task.sensitivity).includes('publish') && asList(task.user_asked).includes(PUBLISH_TAGGED));
export const sign = (key, id, hash) => crypto.createHmac('sha256', key).update(`${id}:${hash}`).digest('hex');
export function verify(key, task) {
  if (!key || !task.approval_sig || !task.approval_hash || task.approval_hash !== contentHash(task)) return false;
  const a = Buffer.from(sign(key, task.id, task.approval_hash)); const b = Buffer.from(String(task.approval_sig));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Safety net: words that suggest a sensitive action when whoever created the task did not mark it.
// Negated clauses ("no hagas push", "sin borrar nada") are ignored so the usual limits text does not trigger it. A negation
// only covers its own clause: "No cambies el diseño, publica la web y borra lo viejo" still finds publish and destructive.
const KEYWORDS = [
  ['publish', /\b(push|publica\w*|publish\w*|deploy\w*|despliega\w*)\b/i],
  ['destructive', /(rm\s+-rf|\b(borra\w*|elimina\w*|delete\w*|drop\s+table|formatea\w*)\b)/i],
  ['credential_access', /\b(token\w*|contrase[ñn]a\w*|password\w*|credencial\w*|api[\s_-]?key|secret\w*|\.env)\b/i],
  ['financial', /\b(pago\w*|pagar|compra\w*|comprar|transferencia\w*|payment\w*)\b/i],
  ['external_write', /\b(env[ií]a\w*\s+(un\s+|el\s+)?(correo|email|mensaje)|send\s+(an?\s+)?(email|message)|tweet\w*)\b/i]
];
// the one rule for deletions the user asked for (the same whether the assistant marked the task as destructive or
// the keyword net found it): no separate approval when the user's current request asks to delete (a clause that is not
// negated) and names every file the task's deleting sentences name. A task that names no file (an app "where notes can be
// deleted") only needs the request to ask for it. Anything else waits for the click.
const FILE_RE = /(?:^|[\s«"'`(\[/\\])((?:[\w-][\w.-]*[\\/])*[\w-][\w.-]*\.[A-Za-z][A-Za-z0-9]{0,7})(?=$|[\s»"'`),;:!?\]]|\.(?:\s|$))/g;
const DELETE_RE = /(rm\s+-rf|\b(borra\w*|borr[eé]\w*|elimina\w*|elimin[eé]\w*|delete\w*|remove\s+(the\s+)?files?|drop\s+table|formatea\w*)\b)/i;
const filesIn = (text) => [...String(text ?? '').matchAll(FILE_RE)].map((m) => m[1].replace(/\\/g, '/').split('/').pop().toLowerCase());
export function filesToDelete(taskText) {
  const sentences = String(taskText ?? '').split(/(?<=[.!?;])\s+|\n+/);
  return [...new Set(sentences.filter((s) => DELETE_RE.test(s)).flatMap(filesIn))];
}
export function deletionAskedByUser(userText, taskText) {
  if (!detectSensitivity(userText, { strict: true }).includes('destructive')) return false;
  const named = new Set(filesIn(userText));
  return filesToDelete(taskText).every((f) => named.has(f));
}

// The text without what a negation covers ("no hagas push", "sin borrar nada", "Nada de push, tags ni releases").
// A negation covers the rest of its segment and the whole enumeration it opens (segments split by commas and y/o/and/or/ni/nor
// that are bare nouns). It stops at a sentence end or at a segment that starts a new clause: one that begins with an imperative
// verb or with «pero/but/luego…». A segment that is neither clearly an item nor clearly an order is ambiguous: `ambiguousNegated`
// says which side is safe for the caller (false: the words stay visible, so a sensitivity is still flagged; true: they are
// dropped, so nothing is granted from them).
const NEGATOR = /(^|[^\p{L}])(no|nada\s+de|nunca|jam[aá]s|sin|ni|nor|not|don'?t|never|without|prohibido)(?![\p{L}])/iu;
const CONJ = /\s+(?=(?:y|e|o|u|and|or|nor|ni|pero|but|then|luego|despu[eé]s|entonces|adem[aá]s|tambi[eé]n)\s)/iu;
const BREAKER = /^(?:pero|but|then|luego|despu[eé]s|entonces|adem[aá]s|tambi[eé]n)(?![\p{L}])/iu;
const LEAD_CONJ = /^(?:y|e|o|u|and|or|nor)\s+/iu;
const VERB = /^(?:haz|hagas?|hacer|sube\w*|s[uú]bel\w*|publ[ií]ca\w*|publish|despl[ií]ega\w*|deploy|borra\w*|elimina\w*|cambia\w*|toca\w*|modifica\w*|arregla\w*|a[ñn]ade\w*|agrega\w*|crea\w*|ejecuta\w*|usa\w*|escribe\w*|lee|abre\w*|cierra\w*|revisa\w*|prueba\w*|corre|lanza\w*|mueve\w*|renombra\w*|instala\w*|actualiza\w*|limpia\w*|formatea\w*|env[ií]a\w*|manda\w*|pasa\w*|deja\w*|pon\w*|quita\w*|guarda\w*|edita\w*|implementa\w*|refactoriza\w*|do|make|run|fix|add|update|create|remove|delete|drop|write|read|open|close|change|edit|modify|touch|use|send|move|rename|install|please|just|also|let|ensure|check|test|build|merge|release)(?![\p{L}])/iu;
const BARE_NOUN_VERBS = /^(?:publish|deploy|release|build|test|merge|push)$/i;
function segmentKind(seg, joined) {
  const body = seg.trim().replace(LEAD_CONJ, '');
  if (BREAKER.test(body)) return 'clause';
  const words = body.split(/\s+/).filter(Boolean);
  if (!words.length) return 'item';
  const verb = VERB.test(body) && !(words.length === 1 && BARE_NOUN_VERBS.test(words[0]));
  // «don't push or publish it»: a verb joined by a bare y/o/and/or may belong to the negation.
  if (verb) return joined && LEAD_CONJ.test(seg.trim()) ? 'ambiguous' : 'clause';
  return words.length <= 2 || (words.length === 3 && /^(?:el|la|los|las|un|una|the|a|an|git|any|all|todo|todos|todas)$/i.test(words[0])) ? 'item' : 'ambiguous';
}
function affirmed(text, ambiguousNegated = false) {
  const kept = [];
  for (const sentence of String(text ?? '').split(/[;:\n!?()]+|\.(?=\s|$)/)) {
    let negated = false;
    for (const [seg, joined] of sentence.split(',').flatMap((part) => part.split(CONJ).map((s, i) => [s, i > 0]))) {
      if (negated) {
        const kind = segmentKind(seg, joined);
        if (kind === 'clause' || (kind === 'ambiguous' && !ambiguousNegated)) negated = false;
      }
      if (negated) continue;
      const m = NEGATOR.exec(seg);
      if (m) { negated = true; kept.push(seg.slice(0, m.index + m[1].length)); } else kept.push(seg);
    }
  }
  return kept.join(' . ');
}
export function detectSensitivity(text, { strict = false } = {}) {
  const clean = affirmed(text, strict);
  return KEYWORDS.filter(([, re]) => re.test(clean)).map(([tag]) => tag);
}

// «Auto»: what the user's OWN message asks for in so many words, which «Auto» then does without another click:
// ['publish'] for «súbelo», «haz push», «publica», «despliega»… (not negated). Only ever called with the user's text (a
// chat turn the user typed, or board.currentRequest), never with an agent's: an agent cannot grant itself a push.
// Only orders to the agent (imperatives and «git push»), so «añade notificaciones push» or «un botón para publicar» do not
// count.
const PUBLISH_ASK = /(^|[^\p{L}])(git\s+push|(?:haz|hacer|hagas|haga)\s+(?:el\s+|un\s+)?push|push(?:[eé][aá]\w*|ear)|push\s+(?:a|al|to|it|the|los|el)|publ[ií]ca(?:lo|la|los|las)?|publish(?:\s+it)?|deploy(?:\s+it)?|despl[ií]ega(?:lo|la)?|s[uú]bel[oa]s?|sube(?:lo|los)?\s+(?:los\s+cambios|el\s+c[oó]digo|a\s+(?:github|gitlab|git|origin|remoto|main|master)|al\s+(?:repo\w*|remoto)))(?![\p{L}])/iu;
// Quotes (`> …`, added by the reply-to-selection action) and fenced code are pasted text, not the user's own order.
function ownWords(text) {
  // A fence closes only with the same character, at least as long, and nothing after it (a longer outer fence may hold shorter ones).
  let fence = null;
  return String(text ?? '').split(/\r?\n/).filter((line) => {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)?.[1];
      if (close && close[0] === fence[0] && close.length >= fence.length) fence = null;
      return false;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (open) { fence = open; return false; }
    return !/^\s*>/.test(line) && !/^(?: {4}|\t)/.test(line);
  }).join('\n');
}
export function askedByUser(userText) {
  return PUBLISH_ASK.test(affirmed(ownWords(userText), true)) ? ['publish'] : [];
}
