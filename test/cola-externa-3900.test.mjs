// A message from an external client keeps its protection while it waits in the queue: it is sent with nothing asked,
// and the owner's own queued message is still read from its words. Set up once per file, as the other queue tests,
// so no earlier test's home or engine state is shared.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome, until } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { createProject } from '../src/domain/projects/projects.mjs';
import { Sessions } from '../src/engine/sessions.mjs';

let t; let board; let sessions; let project;
before(() => { t = tempHome(); board = new Board(); project = createProject(board, { name: 'web' }, 'usuario'); sessions = new Sessions(board, { emit: () => {} }); });
after(() => { sessions.stopAll(); try { board.db.close(); } catch { /* closed */ } t.cleanup(); });

test('an external message that waited in the queue is sent with asked: [] and the owner\'s own one is not', async () => {
  const seen = [];
  const real = sessions.send.bind(sessions);
  sessions.send = (id, text, opts) => { seen.push([text, opts?.asked]); return real(id, text, opts); };
  const s = sessions.create({ agent: 'claude', cwd: project.path, project: 'web', title: 'cola' });
  sessions.send(s.id, 'LENTO primero');
  sessions.message(s.id, 'haz git push ahora', { mode: 'queue', asked: [] });
  sessions.message(s.id, 'súbelo con git push', { mode: 'queue' });
  assert.deepEqual(sessions.queue(s.id).map((q) => q.external), [1, 0]);
  await until(() => !sessions.isRunning(s.id) && sessions.queue(s.id).length === 0 && seen.length === 3, 'drained');
  assert.deepEqual(seen[1], ['haz git push ahora', []], 'the first queued message goes out with nothing asked');
  assert.equal(seen[2][0], 'súbelo con git push');
  assert.equal(seen[2][1], undefined, 'the owner own message is not marked');
});
