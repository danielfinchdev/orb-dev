// Isolated copies live under deep folders (Android projects): git needs core.longpaths for every worktree add/remove
// Orb makes there, or Windows reports «Filename too long».
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { ROOT } from './helpers.mjs';
import path from 'node:path';

const src = (f) => fs.readFileSync(path.join(ROOT, 'src', f), 'utf8');
const calls = (text) => text.split('\n').flatMap((l) => l.match(/(?:git|gitAsync|g)\([^;]*?'worktree', '(?:add|remove)'/g) ?? []);

test('every worktree add and remove on an isolated copy passes -c core.longpaths=true before the subcommand', () => {
  for (const f of ['engine/scheduler/folders.mjs', 'engine/chat-worktrees.mjs', 'domain/tasks/checkpoints.mjs']) {
    const found = calls(src(f));
    assert.ok(found.length > 0, f);
    for (const c of found) assert.match(c, /'-c', 'core\.longpaths=true', 'worktree'/, `${f}: ${c}`);
  }
});
