// The assistant's notice to the linked phone: honest answers, plain text only, a limit per hour, and Claude Code's own
// PushNotification denied (it answers «not sent» while the terminal is active).
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { Board } from '../src/domain/tasks/board.mjs';
import { notifyPhone, cleanText, NOTIFY_LIMITS } from '../src/domain/notes/assistant-notify.mjs';
import { COORDINATOR_DENIED } from '../src/agents/claude.mjs';
import { lineKind } from '../src/shared/notes.mjs';

let t; let board; let conv;
const on = { mobile: { enabled: true } };
const pair = (id = 'ph1') => board.run('INSERT INTO devices (id, name, token_hash, created_at, last_seen, public_key, kind) VALUES (?, ?, ?, ?, ?, ?, ?)', id, 'Móvil', `h:${id}`, new Date().toISOString(), new Date().toISOString(), 'pk', 'phone');
const lines = () => board.all("SELECT * FROM chat WHERE meta LIKE '%assistant-notify%'");

before(() => { t = tempHome(); board = new Board(); conv = board.createConversation({ title: 'Asistente' }).id; });
after(() => { try { board.db.close(); } catch { /* closed */ } t.cleanup(); });

test('the assistant and every agent lose Claude Code\'s PushNotification', () => {
  assert.ok(COORDINATOR_DENIED.includes('PushNotification'));
  const src = fs.readFileSync(new URL('../src/agents/claude.mjs', import.meta.url), 'utf8');
  assert.match(src, /new Set\(\['PushNotification'/, 'task agents and chats too');
});

test('no phone, phone access off: it says so and writes nothing', () => {
  assert.equal(notifyPhone(board, { text: 'hola', conversation: conv, config: { mobile: { enabled: false } } }).status, 'off');
  assert.equal(notifyPhone(board, { text: 'hola', conversation: conv, config: on }).status, 'no-phone');
  assert.equal(notifyPhone(board, { text: '   ', conversation: conv, config: on }).status, 'empty');
  assert.equal(lines().length, 0);
});

test('with a phone linked it is sent once as a plain line the phone shows as a message', () => {
  pair();
  const r = notifyPhone(board, { title: 'Listo', text: 'La tarea 12 ha terminado', conversation: conv, config: on });
  assert.equal(r.status, 'sent');
  const [row] = lines();
  assert.equal(row.role, 'orb'); assert.equal(row.body, 'Listo: La tarea 12 ha terminado');
  assert.equal(lineKind({ meta: JSON.parse(row.meta) }), 'message', 'a kind the Android app already shows');
});

test('text is cut, links and markup removed, secrets redacted', () => {
  const dirty = `<b>mira</b> https://evil.example/x?a=1 javascript:alert(1) [pulsa](intent://x) sk-ant-api03-${'A'.repeat(40)} ${'z'.repeat(400)}`;
  const out = cleanText(dirty, NOTIFY_LIMITS.text);
  assert.ok(out.length <= NOTIFY_LIMITS.text);
  assert.doesNotMatch(out, /https?:|javascript:|intent:|<|>|sk-ant/);
  assert.equal(cleanText('a‮b\u0007c', 20), 'a b c');
});

test('at most six per hour; the seventh is refused and says when to retry', () => {
  const start = Date.now();
  board.settingJson('assistant_notify_log', []);
  for (let i = 0; i < 6; i++) assert.equal(notifyPhone(board, { text: `n${i}`, conversation: conv, config: on, nowMs: start + i * 1000 }).status, 'sent');
  const r = notifyPhone(board, { text: 'n7', conversation: conv, config: on, nowMs: start + 10_000 });
  assert.equal(r.status, 'rate-limited'); assert.ok(r.retryMin >= 1);
  assert.equal(notifyPhone(board, { text: 'n8', conversation: conv, config: on, nowMs: start + 3_700_000 }).status, 'sent', 'the hour passes');
});

test('the tool is the coordinator\'s alone', () => {
  const src = fs.readFileSync(new URL('../src/mcp/server.mjs', import.meta.url), 'utf8');
  assert.match(src, /if \(BOSS\) tools\.push\(\s*\{ name: 'orb_notify_phone'/);
});

test('a permission card shows a long Claude command whole (secrets redacted), the short ones as before', async () => {
  const { approvalTitle } = await import('../src/agents/claude.mjs');
  const long = `node build.mjs ${'--flag-value '.repeat(60)}--token sk-ant-api03-${'B'.repeat(40)} && echo FINAL-PART`;
  assert.ok(long.length > 400);
  const shown = approvalTitle({ tool: 'Bash', command: long, paths: [], lang: 'en' });
  assert.match(shown, /FINAL-PART$/, 'the end of the command is there');
  assert.doesNotMatch(shown, /sk-ant-api03-B/);
  assert.equal(approvalTitle({ tool: 'Bash', command: 'git status', paths: [], lang: 'en' }), 'git status');
  assert.ok(approvalTitle({ tool: 'Bash', command: 'x'.repeat(9000), paths: [], lang: 'en' }).length < 4100, 'still bounded');
});

test('the hourly limit is read, checked and written in one transaction, and two boards cannot both take the last place', () => {
  const other = new Board();
  try {
    board.settingJson('assistant_notify_log', []);
    let used = 0;
    for (const b of [board, other]) { const tx = b.transaction.bind(b); b.transaction = (fn) => { used++; return tx(fn); }; }
    pair('ph-tx');
    const a = notifyPhone(board, { text: 'uno', conversation: conv, config: on, perHour: 1 });
    const b = notifyPhone(other, { text: 'dos', conversation: conv, config: on, perHour: 1 });
    assert.equal(a.status, 'sent');
    assert.equal(b.status, 'rate-limited');
    assert.equal(used, 2, 'each call limits inside a transaction');
  } finally { try { other.db.close(); } catch { /* closed */ } }
});
