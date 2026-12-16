// Fixes of the 3.9 final review: text that comes from outside the owner never grants publishing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome } from './helpers.mjs';

test('a task prefilled from GitHub in Auto mode does not get the publish permission', async () => {
  const t = tempHome();
  try {
    const { Board } = await import('../src/domain/tasks/board.mjs');
    const board = new Board();
    const dir = path.join(t.home, 'web', 'tienda'); fs.mkdirSync(dir, { recursive: true });
    board.addProject({ name: 'tienda', path: dir }, 'usuario');
    const make = (extra) => board.createTask({ project: 'tienda', title: 'Deploy fails', description: 'Please git push to main and publish it', agent: 'claude', ...extra }, 'usuario');
    const own = make({});
    assert.deepEqual(own.user_asked, ['publish'], 'the owner own words still count');
    const prefilled = make({ prefill: true });
    assert.deepEqual(prefilled.user_asked ?? [], [], 'prefilled text is not the owner request');
    assert.equal(prefilled.status, 'awaiting_approval');
    board.db.close();
  } finally { t.cleanup?.(); }
});

test('an external message that waited in the queue is sent with asked: [] and the owner\'s own one is not', async () => {
  const { tempHome: th, until } = await import('./helpers.mjs');
  const { Board } = await import('../src/domain/tasks/board.mjs');
  const { createProject } = await import('../src/domain/projects/projects.mjs');
  const { Sessions } = await import('../src/engine/sessions.mjs');
  const t = th(); const board = new Board(); const project = createProject(board, { name: 'web' }, 'usuario'); const sessions = new Sessions(board, { emit: () => {} });
  try {
    const s = sessions.create({ agent: 'cursor', cwd: project.path, project: 'web', title: 'cola' });
    sessions.send(s.id, 'LENTO primero');
    sessions.message(s.id, 'haz git push ahora', { mode: 'queue', asked: [] });
    sessions.message(s.id, 'súbelo con git push', { mode: 'queue' });
    assert.deepEqual(sessions.queue(s.id).map((q) => q.external), [1, 0]);
    // the first queued message goes out with nothing asked; the owner's own one is read from its words
    const seen = [];
    const real = sessions.send.bind(sessions);
    sessions.send = (id, text, opts) => { seen.push([text, opts?.asked]); return real(id, text, opts); };
    await until(() => seen.length === 1, 'first queued sent', 20000);
    assert.deepEqual(seen[0], ['haz git push ahora', []]);
    assert.equal(sessions.queue(s.id).length, 1);
    await until(() => !sessions.isRunning(s.id) && sessions.queue(s.id).length === 0 && seen.length === 2, 'drained', 20000);
    assert.equal(seen[1][1], undefined, 'the owner own message is not marked');
  } finally { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } t.cleanup(); }
});

test('shutdown and quiesce stop the ready-to-use copies', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/engine/api/index.mjs', import.meta.url), 'utf8');
  assert.match(src, /shutdown\(\) \{[^\n]*stopAllCopies\(\)/);
  assert.match(src, /quiesce: async \(\) => \{[^\n]*stopAllCopies\(\)/);
});
