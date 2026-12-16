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

test('shutdown and quiesce stop the ready-to-use copies', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/engine/api/index.mjs', import.meta.url), 'utf8');
  assert.match(src, /shutdown\(\) \{[^\n]*stopAllCopies\(\)/);
  assert.match(src, /quiesce: async \(\) => \{[^\n]*stopAllCopies\(\)/);
});
