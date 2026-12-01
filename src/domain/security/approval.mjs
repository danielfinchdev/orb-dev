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
  if (task.publish_tagged) extra.push('publish_tagged');
  return crypto.createHash('sha256').update(JSON.stringify([task.description, task.agent, task.model ?? null, task.project_path ?? null,
    [...task.sensitivity].sort(), task.reasoning ?? null, Boolean(task.fast), task.mode ?? 'carpeta', Boolean(task.readonly), ...(extra.length ? [extra] : [])])).digest('hex');
}
const asList = (v) => { if (Array.isArray(v)) return v; try { const j = JSON.parse(v ?? '[]'); return Array.isArray(j) ? j : []; } catch { return []; } };
// Whether the user's approval of a task lets it push: only when its creator tagged it «publish» itself (publish_tagged, set by
// createTask, covered by the signature), the approval verified and the task's own brief not forbidding it («No commits, push»).
// A tag the keyword net found, or an old task, grants nothing.
export const approvalGrantsPublish = (task, approved) => Boolean(approved && asList(task.sensitivity).includes('publish') && task.publish_tagged
  && !publishVetoed(`${task.title ?? ''}\n${task.description ?? ''}`));
export const sign =(key, id, hash) => crypto.createHmac('sha256', key).update(`${id}:${hash}`).digest('hex');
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
  if (!detectSensitivity(userText).includes('destructive')) return false;
  const named = new Set(filesIn(userText));
  return filesToDelete(taskText).every((f) => named.has(f));
}

// The text without its negated clauses ("no hagas push", "sin borrar nada").
const affirmed = (text) => {
  const NEG = /(^|[^\p{L}])(no|nunca|jam[aá]s|sin|ni|don'?t|never|without)(?![\p{L}])/iu;
  const clauses = String(text ?? '').split(/[.;,:\n!?()]+|\s(?:y|e|o|pero|luego|después|entonces|además|and|then|but)\s/i);
  return clauses.filter((c) => !NEG.test(c)).join(' . ');
};
const PUBLISH_KEYWORD = KEYWORDS[0][1];

// Text normalised for the parsers below: typographic apostrophes and whitespace runs collapsed (so a long run of spaces costs
// nothing), keeping line breaks because they end a list item, and a blank line (two breaks) because it ends a whole list.
// The apostrophes are normalised only for the grant side: the tag side must keep reading «Don’t» exactly as the old rule did.
const squeeze = (text, apostrophes = true) => {
  const flat = String(text ?? '').replace(/[^\S\n]+/g, ' ').replace(/ ?\n\s*/g, (m) => (m.split('\n').length > 2 ? '\n\n' : '\n'));
  return apostrophes ? flat.replace(/[’‘´]/g, "'") : flat;
};

// A closed enumeration of publishing words under a nominal prohibition: «No commits, push, tags ni releases», «Nada de push».
// Only these words and the usual joiners may follow the opener up to the end of the sentence; any other word means the
// list says something else too, and the publish tag stays.
const OPENER = /^(?:no|sin|ni|nor|without)$/i;
const ITEM = /^(?:push(?:es)?|commits?|tags?|etiquetas?|releases?|merges?|prs?|ramas?|branch(?:es)?|deploys?|despliegues?|adb|publicaci(?:ón|on|ones))$/i;
const ARTICLE = /^(?:el|la|los|las|un|una|unos|unas|the|a|an|any|todo|todos|todas|all)$/i;
const JOINER = /^(?:y|e|o|u|and|or|ni|nor)$/i;
// Further items after the first need a joiner that cannot hide an order: «ni/nor/o/or» always; a comma only after «no»/«nada de»
// (not «sin»/«without», whose comma-separated items are usually a list of orders: «sin ramas, commit, push»); «y/and» only
// when the item has its own opener («sin push y sin adb»).
const STRONG = /^(?:o|u|or|ni|nor)$/i;
const WEAK = /^(?:y|e|and)$/i;
const SIN = /^(?:sin|without)$/i;
const BULLET = /^(?:[-*•]|\d+[.)])$/;
// Index (in tokens) after the closed list that starts at `i` and runs to the end of the sentence, or -1.
function closedList(tokens, i) {
  let at = i;
  const word = (k) => tokens[k]?.text.toLowerCase();
  const opener = (k) => (OPENER.test(tokens[k]?.text ?? '') ? 1 : word(k) === 'nada' && word(k + 1) === 'de' ? 2 : word(k) === 'not' && word(k + 1) === 'any' ? 2 : 0);
  const first = opener(at); if (!first) return -1;
  let sinLike = SIN.test(tokens[at].text);
  at += first;
  for (;;) {
    if (ARTICLE.test(tokens[at]?.text ?? '')) at += 1;
    if (word(at) === 'git' && word(at + 1) === 'push') at += 2;
    else if (word(at) === 'pull' && /^requests?$/.test(word(at + 1) ?? '')) at += 2;
    else if (tokens[at] && ITEM.test(tokens[at].text)) at += 1;
    else return -1;
    if (at >= tokens.length) return at;
    let comma = false; let strong = false; let weak = false;
    if (tokens[at].text === ',') { at += 1; comma = true; }
    if (at >= tokens.length) return -1;
    if (STRONG.test(tokens[at].text)) { at += 1; strong = true; } else if (WEAK.test(tokens[at].text)) { at += 1; weak = true; }
    const n = opener(at);
    if (n) { sinLike = SIN.test(tokens[at].text); at += n; } else if (!(strong || (comma && !weak && !sinLike))) return -1;
  }
}
// The text with every closed prohibition list cut off. A list counts only when its own sentence starts with the opener: the
// same words in the middle of an order («Trabaja en main sin ramas, commit, push») leave the order standing.
function withoutClosedLists(text) {
  const out = [];
  for (const sentence of text.split(/[;!?\n]+|\.(?=\s|$)/)) {
    const tokens = [...sentence.matchAll(/[^\s,]+|,/g)].map((m) => ({ text: m[0], at: m.index }));
    let start = 0;
    while (start < tokens.length && BULLET.test(tokens[start].text)) start += 1;
    out.push(start < tokens.length && closedList(tokens, start) >= 0 ? sentence.slice(0, tokens[start].at) : sentence);
  }
  return out.join(' . ');
}
export function detectSensitivity(text) {
  const clean = affirmed(text);
  const found = KEYWORDS.filter(([, re]) => re.test(clean)).map(([tag]) => tag);
  // Only ever removes the publish tag, and only when what is left outside the closed prohibition lists does not mention it.
  if (found.includes('publish') && !PUBLISH_KEYWORD.test(affirmed(withoutClosedLists(squeeze(text, false))))) return found.filter((t) => t !== 'publish');
  return found;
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

// The grant above (PUBLISH_ASK on the affirmed text) is only ever narrowed by this veto, never widened: any mention of publishing
// that sits under a prohibition, a restriction or a postponement of the owner («Nada de push», «Prohibido: git push, deploy»,
// «Solo si te lo pido, haz push», «El git push lo hago yo») denies the whole grant. Ambiguity vetoes: the cost is one more question.
const TOKEN = /[\p{L}\p{N}_'-]+(?:\.[\p{L}\p{N}_'-]+)*|[,;:()!?\n*•]|\./gu;
const NEGATOR_WORD = /^(?:no|not|sin|ni|nor|nada|nunca|jam[aá]s|never|without|tampoco|ning[uú]n[oa]?s?|ninguna|salvo|cancel(?:a|ar|es|e)|olvida(?:r)?|olvides|skip|forget|vetad[oa]s?|proh[ií]bo|isn't|isnt|nobody|prohibid[oa]s?|evit(?:a|ar|e|es|ando)|avoid(?:ing)?|excepto|except|menos|don't|dont|can't|cannot|mustn't|won't|shouldn't|wouldn't|couldn't|doesn't|didn't)$/;
const MENTION = /^(?:push\p{L}*|publi(?:c|qu)\p{L}*|publish\p{L}*|deploy\p{L}*|despleg\p{L}*|despliegu\p{L}*|release\p{L}*|sube\p{L}*|subas|subir\p{L}*|s[uú]bel\p{L}*)$/u;
// A second-person order that starts a new clause ends a prohibition («No cambies el diseño, publica la web»). Subjunctives
// («publiques»), infinitives and English bare verbs («don't commit, publish it») never do.
const ORDER = /^(?:haz|publica|public[aá]l[oa]s?|sube|s[uú]bel[oa]s?|despliega|despl[ií]egal[oa]s?)$/;
const CLAUSE_START = new Set([',', ';', '(', '\n', '-', 'y', 'e', 'pero', 'luego', 'despues', 'después', 'entonces', 'ya', 'ahora', 'tambien', 'también', 'ademas', 'además', 'por', 'favor', '*', '•', ')']);
const CLAUSE_END = new Set([',', ';', ':', '(', ')', '\n', 'y', 'e', 'o', 'u', 'pero', 'and', 'or', 'but', 'then', 'luego']);
// The owner keeps the decision or sets a condition on it; it covers its whole line.
const POSTPONE = /(^|[^\p{L}])(antes\s+de|before|solo\s+si|s[oó]lo\s+si|only\s+if|only\s+when|solo\s+cuando|si\s+te\s+lo\s+(?:pido|digo)|cuando\s+(?:yo\s+)?(?:te\s+lo\s+|te\s+)?(?:diga|digo|pida|pido|indique|autorice|apruebe|avise|d[eé])|when\s+i\s+(?:say|tell|ask|approve|let|give)|once\s+i|until\s+i|hasta\s+que\s+te|espera\w*|wait\w*|a\s+menos\s+que|salvo\s+que|unless|lo\s+hago\s+yo|yo\s+(?:lo\s+)?(?:hago|har[eé])|lo\s+har[eé]\s+yo|i(?:'ll|\s+will)\s+(?:do|push|publish|deploy|handle)|myself|yo\s+mismo|preg[uú]ntame|ask\s+me|consult(?:a|e)me|conf[ií]rmame|confirm\s+with\s+me|check\s+with\s+me)(?![\p{L}])/iu;
// Multi-word restrictions read as one negator.
const PHRASES = [['en', 'vez', 'de'], ['en', 'lugar', 'de'], ['deja', 'de'], ['dejes', 'de'], ['hold', 'off'], ['refrain', 'from'], ['rather', 'than']];
const FILLER = /^(?:,|por|favor|please|pls|porfa)$/;
const SOFT_BREAK = /^(?:ni|nor|o|or|u)$/;
const bulletAt = (tokens, k) => {
  const t = tokens[k] ?? '';
  if (t === '-' || t === '*' || t === '•') return true;
  if (/^\d+$/.test(t) && (tokens[k + 1] === '.' || tokens[k + 1] === ')')) return true;
  return t === '(' && /^\d+$/.test(tokens[k + 1] ?? '') && tokens[k + 2] === ')';
};
export function publishVetoed(text) {
  const raw = [...squeeze(text).toLowerCase().matchAll(TOKEN)].map((m) => m[0].replace(/^'+|'+$/g, '') || m[0]);
  const tokens = [];
  for (let k = 0; k < raw.length; k += 1) {
    const phrase = PHRASES.find((p) => p.every((w, d) => raw[k + d] === w));
    if (phrase) { tokens.push('sin'); k += phrase.length - 1; } else tokens.push(raw[k]);
  }
  const vetoed = new Array(tokens.length).fill(false);
  const isEnd = (i) => {
    const t = tokens[i];
    if (t === ';' || t === '!' || t === '?') return true;
    if (t !== '.') return false;
    if (/^\d+$/.test(tokens[i - 1] ?? '') && (i < 2 || tokens[i - 2] === '\n' || tokens[i - 2] === '-')) return false;
    return !(tokens[i + 1] === '\n' && tokens[i + 2] === '-');
  };
  // Forward: a prohibition holds until an order starts a new clause, and across commas, colons, brackets and list lines.
  // Inside a list opened by a prohibition and a colon (an inline one, or a block of lines that ends at a blank line or, when
  // bulleted, at the first line without a bullet) neither an order nor «;» nor «.» ends the prohibition.
  const fillerAfterNegator = (i) => {
    let k = i - 1; let polite = false;
    while (k >= 0 && FILLER.test(tokens[k])) { if (tokens[k] !== ',' && tokens[k] !== 'por') polite = true; k -= 1; }
    return polite && k >= 0 && NEGATOR_WORD.test(tokens[k]);
  };
  let veto = false; let list = null; let bulleted = false;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === '\n') {
      if (list === 'inline') list = null;
      if (list === 'block') {
        if (tokens[i + 1] === undefined || tokens[i + 1] === '\n' || (bulleted && !bulletAt(tokens, i + 1))) { list = null; veto = false; }
      } else if (veto && bulletAt(tokens, i + 1)) { list = 'block'; bulleted = true; }
      continue;
    }
    if (t === ':' && veto && !list) {
      if (tokens[i + 1] === undefined || tokens[i + 1] === '\n') { list = 'block'; bulleted = tokens[i + 1] === '\n' && bulletAt(tokens, i + 2); } else list = 'inline';
      continue;
    }
    if (isEnd(i)) { if (list === 'block' || (list === 'inline' && t === ';')) continue; veto = false; list = null; continue; }
    if (NEGATOR_WORD.test(t)) { veto = true; continue; }
    if (veto && !list && ORDER.test(t) && (i === 0 || CLAUSE_START.has(tokens[i - 1]))
      && !(tokens[i - 1] === '\n' && SOFT_BREAK.test(tokens[i - 2] ?? '')) && !fillerAfterNegator(i)) veto = false;
    if (veto && MENTION.test(t)) vetoed[i] = true;
  }
  // Backward: a negator or restrictor after the mention in its own clause («git push todavía no», «git push prohibido»).
  let after = false;
  for (let i = tokens.length - 1; i >= 0; i -= 1) {
    const t = tokens[i];
    if (isEnd(i) || CLAUSE_END.has(t)) {
      // «git push: no», «git push (no)»: a lone trailing negation is about the mention before it.
      after = (t === ':' || t === '(') && NEGATOR_WORD.test(tokens[i + 1] ?? '') && [undefined, ')', '\n', '.', ',', ';'].includes(tokens[i + 2]);
    }
    else if (NEGATOR_WORD.test(t)) after = true;
    else if (after && MENTION.test(t)) vetoed[i] = true;
  }
  // Postponements and owner-only conditions cover their line.
  let line = []; let mentions = [];
  const flush = () => { if (mentions.length && POSTPONE.test(line.join(' '))) for (const k of mentions) vetoed[k] = true; line = []; mentions = []; };
  for (let i = 0; i < tokens.length; i += 1) {
    if (tokens[i] === '\n' || isEnd(i)) flush(); else { line.push(tokens[i]); if (MENTION.test(tokens[i])) mentions.push(i); }
  }
  flush();
  return vetoed.some(Boolean);
}
export function askedByUser(userText) {
  const own = ownWords(userText);
  return PUBLISH_ASK.test(affirmed(own)) && !publishVetoed(own) ? ['publish'] : [];
}
