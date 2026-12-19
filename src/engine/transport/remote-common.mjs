// Constants and limits shared by the phone link and its helper modules.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAIR_KINDS, SESSION_DAYS } from '../../shared/link-devices.mjs';

const RENDERER = path.resolve(process.env.ORB_RENDERER || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'renderer'));
const PAIR_MINUTES = 5;
const UPLOAD_MAX = 10 * 1024 * 1024;
const UPLOADS_TOTAL = 300 * 1024 * 1024; // phone pictures kept at most (oldest go first), and never older than 7 days
const UPLOADS_DAYS = 7;
const STREAM_BACKLOG = 1024 * 1024; // a live-event stream that stops reading is dropped instead of filling the memory
const STREAMS_PER_DEVICE = 3;
const NETWORK_CHECK_MS = 15_000; // the entries are looked at this often (src/engine/transport/remote-watch.mjs)
// a phone declares a stream dead after 40 s of silence: a ping well inside that. Both can be shortened by tests.
const PING_MS = Number(process.env.ORB_REMOTE_PING_MS) || 15_000;
const CALL_MS = Number(process.env.ORB_REMOTE_CALL_MS) || 60_000; // a /api/call is answered within this, or with a timeout error
// Methods that legitimately await long agent work: the call is answered when it ends, not with a timeout after CALL_MS
// (compacting a big context takes minutes). Explicit and short; everything else keeps the global deadline.
const LONG_CALLS = { 'sessions.compact': 10 * 60_000, 'chat.compact': 10 * 60_000 };
const callMs = (method, base = CALL_MS) => (process.env.ORB_REMOTE_CALL_MS ? base : Math.max(base, LONG_CALLS[method] ?? 0));
const now = () => new Date().toISOString();

// What a phone or a browser may call: the methods src/domain/security/permissions.mjs marks 'remote'. Never by the kind a device
// says it is, and nothing with total access.
// what the owner may choose when making a QR (the kind of device it is for).
export { PAIR_KINDS };

const PAIR_FAILS_MAX = 20; // wrong attempts (all addresses together) that cancel the code on screen
// wrong master passwords one code allows (they do not use it up); then a new code is needed.
export const PAIR_PASSWORD_TRIES = 5;

export { CALL_MS, callMs, NETWORK_CHECK_MS, PING_MS, PAIR_FAILS_MAX, PAIR_MINUTES, RENDERER, SESSION_DAYS, STREAMS_PER_DEVICE, STREAM_BACKLOG, UPLOADS_DAYS, UPLOADS_TOTAL, UPLOAD_MAX, now };
