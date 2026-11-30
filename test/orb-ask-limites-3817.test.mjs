// orb_ask never clips what the owner decides on: over a limit it refuses (field, length, limit), more than 4 options or a
// 4th pending question are refused, and a cut notification has no buttons that answer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { tempHome, ROOT } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { createProject } from '../src/domain/projects/projects.mjs';
import { mcpServersFor } from '../src/engine/sessions.mjs';
import { createSchedule } from '../src/domain/schedules/schedules.mjs';
import { buildNote } from '../src/shared/notes.mjs';

let t; let board; let conv; let boss;
function client(server) {
  const child = spawn(server.command, server.args, { env: { ...process.env, ORB_HOME: t.home, ...server.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  const replies = new Map(); let n = 0;
  readline.createInterface({ input: child.stdout }).on('line', (l) => { const m = JSON.parse(l); replies.get(m.id)?.(m); });
  const rpc = (method, params) => new Promise((r) => { const id = ++n; replies.set(id, r); child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`); });
  return { rpc, call: async (name, args) => { const r = (await rpc('tools/call', { name, arguments: args })).result; return { error: Boolean(r.isError), text: r.content[0].text }; }, close: () => child.stdin.end() };
}
const opts = (n = 2, extra = {}) => Array.from({ length: n }, (_, i) => ({ label: `Opción ${i + 1}`, description: `Qué implica ${i + 1}`, ...extra }));
const pending = () => board.settingJson(`pending_questions:${conv}`) ?? [];

before(async () => {
  t = tempHome(); board = new Board();
  createProject(board, { name: 'web' }, 'usuario');
  conv = board.createConversation({ title: 'Coordinador', project: 'web' }).id;
  boss = client(mcpServersFor('claude', { orchestrator: true, browser: false, session: `asistente-${conv}`, conversation: conv }).orb);
  await boss.rpc('initialize', {});
});
after(() => { boss.close(); try { board.db.close(); } catch { /* closed */ } t.cleanup(); });

test('the question at its limit is kept whole and with its line breaks; one more character is refused', async () => {
  const q = `${'a'.repeat(599)}\n${'b'.repeat(600)}`;
  assert.equal(q.length, 1200);
  const ok = await boss.call('orb_ask', { question: q, options: opts() });
  assert.equal(ok.error, false, ok.text);
  assert.equal(pending().at(-1).question, q);
  const over = await boss.call('orb_ask', { question: `${q}c`, options: opts() });
  assert.equal(over.error, true);
  assert.match(over.text, /question/); assert.match(over.text, /1201/); assert.match(over.text, /1200/);
  assert.equal(pending().length, 1, 'the refused one is not stored');
  board.settingJson(`pending_questions:${conv}`, []);
});

test('description (500) and label (80): the limit passes, one more is refused naming the field', async () => {
  const fine = await boss.call('orb_ask', { question: '¿Cuál?', options: [{ label: 'x'.repeat(80), description: 'd'.repeat(500) }, ...opts(1)] });
  assert.equal(fine.error, false, fine.text);
  assert.equal(pending()[0].options[0].description.length, 500);
  assert.equal(pending()[0].options[0].label.length, 80);
  board.settingJson(`pending_questions:${conv}`, []);
  const longDesc = await boss.call('orb_ask', { question: '¿Cuál?', options: [{ label: 'a', description: 'd'.repeat(501) }, ...opts(1)] });
  assert.equal(longDesc.error, true); assert.match(longDesc.text, /options\[0\]\.description/); assert.match(longDesc.text, /501/); assert.match(longDesc.text, /500/);
  const longLabel = await boss.call('orb_ask', { question: '¿Cuál?', options: [...opts(1), { label: 'x'.repeat(81) }] });
  assert.equal(longLabel.error, true); assert.match(longLabel.text, /options\[1\]\.label/);
  assert.equal(pending().length, 0);
});

test('five options are refused, not trimmed to four; the header is only a title and may be cut', async () => {
  const five = await boss.call('orb_ask', { question: '¿Cuál?', options: opts(5) });
  assert.equal(five.error, true); assert.match(five.text, /5 opciones/);
  assert.equal(pending().length, 0);
  const four = await boss.call('orb_ask', { question: '¿Cuál?', header: 'Una cabecera larguísima', options: opts(4) });
  assert.equal(four.error, false, four.text);
  assert.equal(pending()[0].header.length, 14);
  board.settingJson(`pending_questions:${conv}`, []);
});

test('a fourth question in the same turn is refused: the oldest one is never dropped', async () => {
  for (let i = 1; i <= 3; i++) assert.equal((await boss.call('orb_ask', { question: `¿P${i}?`, options: opts() })).error, false);
  const fourth = await boss.call('orb_ask', { question: '¿P4?', options: opts() });
  assert.equal(fourth.error, true); assert.match(fourth.text, /3 preguntas/);
  assert.deepEqual(pending().map((q) => q.question), ['¿P1?', '¿P2?', '¿P3?']);
  board.settingJson(`pending_questions:${conv}`, []);
});

const noteOf = (line) => buildNote({ chat: { kind: 'chat', id: 5, name: 'Asistente' }, line, preview: 'chat' });
test('a question cut in the notification opens the chat and offers no reply; a short one keeps its reply', () => {
  const long = noteOf({ id: 1, role: 'orb', body: `¿${'x'.repeat(300)}?`, meta: { kind: 'question' } });
  assert.match(long.body, /…$/);
  assert.equal(long.actions.length, 1); assert.equal(long.actions[0].open, true); assert.ok(!long.actions[0].input);
  const short = noteOf({ id: 2, role: 'orb', body: '¿Seguimos?', meta: { kind: 'question' } });
  assert.equal(short.actions[0].input, true);
});

test('a permission note with a cut text has no Allow/Deny buttons that act by themselves', () => {
  const meta = { kind: 'approval', session: 's1', request: 'r1', status: 'pending' };
  const cut = noteOf({ id: 3, role: 'system', body: `Ejecutar ${'y'.repeat(300)}`, meta });
  assert.ok(cut.actions.every((a) => a.open === true));
  const whole = noteOf({ id: 4, role: 'system', body: 'Ejecutar ls', meta });
  assert.ok(whole.actions.every((a) => !a.open));
});

test('a schedule description over its limit is refused, never stored cut', () => {
  const base = { project: 'web', title: 'Noche', agent: 'claude', every: 'every_hours', hours: 1 };
  const whole = 'd'.repeat(8000);
  assert.equal(createSchedule(board, { ...base, description: whole }, 'usuario').description?.length ?? 8000, 8000);
  assert.throws(() => createSchedule(board, { ...base, description: `${whole}d` }, 'usuario'), /8000/);
});
