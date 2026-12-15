// The queue never loses a message when its send refuses, copies its attachments once, and a live process that cannot take
// the next turn as it is starts again before it.
import fs from 'node:fs';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, until } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { createProject } from '../src/domain/projects/projects.mjs';
import { Sessions, ATTACH_DIR } from '../src/engine/sessions.mjs';

let t; let board; let sessions; let project;
before(() => { t = tempHome(); board = new Board(); project = createProject(board, { name: 'web' }, 'usuario'); sessions = new Sessions(board, { emit: () => {} }); });
after(() => { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } t.cleanup(); });
const chat = (agent = 'claude') => sessions.create({ agent, cwd: project.path, project: 'web', title: 'cola' });
const idle = (id) => until(() => !sessions.isRunning(id) && sessions.get(id), 'turn');
const texts = (id) => sessions.items(id).filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => (typeof i.body === 'string' ? i.body : i.body.text));

test('a refused send puts the queued message back at the front, in order', async () => {
  const s = chat();
  sessions.enqueue(s.id, 'uno'); sessions.enqueue(s.id, 'dos');
  sessions.moving.add(s.id); // send() refuses while a copy of the chat is being made
  assert.equal(sessions.sendQueued(s.id), null);
  sessions.moving.delete(s.id);
  assert.deepEqual(sessions.queue(s.id).map((q) => q.text), ['uno', 'dos'], 'nothing lost, same order');
  assert.ok(sessions.items(s.id).some((i) => i.role === 'error'), 'the chat says why');
  sessions.sendQueued(s.id); await until(() => texts(s.id).length === 2 && !sessions.isRunning(s.id), 'drained');
  assert.deepEqual(texts(s.id), ['Recibido: uno', 'Recibido: dos']);
});

test('a queued attachment is copied once, when it is queued', async () => {
  const s = chat('cursor');
  const file = path.join(t.root ?? path.dirname(project.path), 'nota-cola.txt');
  fs.writeFileSync(file, 'hola');
  sessions.send(s.id, 'LENTO primero');
  sessions.message(s.id, 'con adjunto', { images: [file], mode: 'queue' });
  const [q] = sessions.queue(s.id);
  assert.equal(q.images.length, 1);
  assert.ok(q.images[0].includes(ATTACH_DIR));
  await until(() => texts(s.id).length === 2 && !sessions.isRunning(s.id), 'queue drained');
  const stamps = fs.readdirSync(path.join(project.path, ATTACH_DIR));
  assert.equal(stamps.length, 1, 'no second copy when the queue sent it');
  const shown = sessions.items(s.id).find((i) => i.role === 'user' && i.body?.images);
  assert.equal(shown.body.images[0], q.images[0], 'the chat shows the file queued');
});

test('a live process that says it needs a restart is closed before the next turn and the chat resumes', async () => {
  const s = chat();
  sessions.send(s.id, 'hola'); await idle(s.id);
  const first = sessions.lives.get(s.id).live; const resume = sessions.get(s.id).cli_session;
  first.needsRestart = () => true;
  sessions.send(s.id, 'otra'); await idle(s.id);
  assert.notEqual(sessions.lives.get(s.id).live, first, 'a new process');
  assert.ok(first.isClosed());
  assert.equal(sessions.get(s.id).cli_session, resume, 'same stored conversation');
  assert.deepEqual(texts(s.id), ['Recibido: hola', 'Recibido: otra']);
});

test('an approval asked twice with the same id denies the older one instead of losing it', async () => {
  const { Approvals } = await import('../src/agents/live.mjs');
  const events = []; const approvals = new Approvals((e) => events.push(e));
  const first = approvals.ask({ id: 'x', title: 'one' });
  const second = approvals.ask({ id: 'x', title: 'two' });
  assert.equal(await first, 'deny');
  approvals.respond('x', 'allow');
  assert.equal(await second, 'allow');
});
