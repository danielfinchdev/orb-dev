// The assistant's own notice to the owner's linked phone («orb_notify_phone»). The MCP process cannot reach the phone link
// itself (it lives in the engine), so the notice is written as a line of the assistant's chat with its own kind; the engine
// already turns every new chat line into the phone's notification (a message from the assistant, with the chat's name), and
// that is also what an old Android app shows. Nothing here can be clicked or run on the phone: plain text only.
import { redactSecrets } from '../../shared/secrets-scan.mjs';
import { oneLine } from '../../shared/text.mjs';
import { isMuted } from '../conversations/inbox.mjs';
import { PAIR_KINDS, SESSION_DAYS } from '../../shared/link-devices.mjs';

export const NOTIFY_LIMITS = Object.freeze({ title: 60, text: 160, perHour: 6 });
const LOG_KEY = 'assistant_notify_log';

// Links, markup and control characters never reach a phone: a notice is short plain words.
const LINKS = /(?:\b[a-z][a-z0-9+.-]{1,15}:\/\/|\b(?:javascript|data|intent|mailto|tel|sms|file|market):|\bwww\.)\S*/gi;
export function cleanText(value, max) {
  const plain = redactSecrets(String(value ?? ''))
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, ' ')
    .replace(LINKS, '…')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/[<>`]/g, '');
  // a summary that does not fit says so: it never ends as if it were whole
  const line = oneLine(plain, 1e6);
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

// A phone the link would serve (same rule as the link's own: used in the last 30 days, a phone or a browser, no person).
function linkedPhones(board, nowMs) {
  let rows = []; try { rows = board.all('SELECT * FROM devices WHERE public_key IS NOT NULL'); } catch { return 0; }
  return rows.filter((d) => (!d.kind || PAIR_KINDS.includes(d.kind)) && nowMs - Date.parse(d.last_seen ?? d.created_at) <= SESSION_DAYS * 86_400_000 && d.person_id == null).length;
}

// → { status: 'sent' | 'empty' | 'no-phone' | 'off' | 'muted' | 'rate-limited', ... }. 'sent' only means the notice was handed
// to the phone link: whether the phone shows it is not known here, and the answer says so.
export function notifyPhone(board, { title, text, conversation, config, nowMs = Date.now(), perHour = NOTIFY_LIMITS.perHour } = {}) {
  const head = cleanText(title, NOTIFY_LIMITS.title);
  const body = cleanText(text, NOTIFY_LIMITS.text);
  if (!body) return { status: 'empty' };
  if (config?.mobile?.enabled !== true) return { status: 'off' };
  if (!linkedPhones(board, nowMs)) return { status: 'no-phone' };
  if (conversation != null) { let muted = false; try { muted = isMuted(board, conversation); } catch { /* no marks yet */ } if (muted) return { status: 'muted' }; }
  // read, check and write in one transaction: two notices at the same moment cannot both take the last place of the hour
  const limited = board.transaction(() => {
    const recent = (board.settingJson(LOG_KEY) ?? []).filter((t) => Number.isFinite(t) && nowMs - t < 3_600_000);
    if (recent.length >= perHour) return { status: 'rate-limited', retryMin: Math.max(1, Math.ceil((recent[0] + 3_600_000 - nowMs) / 60_000)) };
    board.settingJson(LOG_KEY, [...recent, nowMs]);
    return null;
  });
  if (limited) return limited;
  board.addChat('orb', head ? `${head}: ${body}` : body, { kind: 'assistant-notify', ...(head ? { title: head } : {}) }, conversation);
  return { status: 'sent' };
}
