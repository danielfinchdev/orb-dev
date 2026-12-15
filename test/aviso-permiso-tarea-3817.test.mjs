// A task's permission note acts on «Aprobar» right there only when the whole command is in the text it shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNote } from '../src/shared/notes.mjs';

const chat = { kind: 'orb', name: 'Orb' };
const CMD = 'git status; node evil.js --all; some-tool wipe';
const line = (body, detail) => ({ id: 1, role: 'system', body, meta: { kind: 'task-approval', session: 's1', task: 7, request: 'r1', ...(detail === undefined ? {} : { detail }) } });
const act = (note, id) => note.actions.find((a) => a.id === id);

test('3.8.18 the Orbe chat line of a task\'s permission carries once from the card, so its windows offer no «always»', async () => {
  const src = (await import('node:fs')).readFileSync(new URL('../src/engine/engine.mjs', import.meta.url), 'utf8');
  assert.match(src, /kind: 'task-approval',[^\n]*\.\.\.\(item\.body\?\.once \? \{ once: true \} : \{\}\)/);
});

test('3.8.17 task permission note: plain summary only, Allow opens the chat, Deny still acts', () => {
  const note = buildNote({ chat, line: line('The task needs to check the repository.', CMD) });
  assert.equal(act(note, 'allow').open, true);
  assert.ok(!act(note, 'deny').open);
});
test('3.8.17 task permission note: with the whole command in the body Allow acts', () => {
  const note = buildNote({ chat, line: line(`The task asks to run «${CMD}»`, CMD) });
  assert.ok(!act(note, 'allow').open);
});
test('3.8.17 task permission note: no command at all opens the chat for Allow', () => {
  assert.equal(act(buildNote({ chat, line: line('The task needs something.') }), 'allow').open, true);
});
test('3.8.17 task permission note: the command as a bare substring does not enable Allow', () => {
  const note = buildNote({ chat, line: line(`The task asks to run ${CMD} and more`, CMD) });
  assert.equal(act(note, 'allow').open, true);
});
test('3.8.17 task permission note: a command with a line break never enables Allow', () => {
  const multi = 'git status\nnode evil.js';
  assert.equal(act(buildNote({ chat, line: line(`The task asks to run «${multi}»`, multi) }), 'allow').open, true);
  assert.equal(act(buildNote({ chat, line: line(`The task asks to run «git status node evil.js»`, multi) }), 'allow').open, true);
});
test('3.8.17 task permission note: a cut tail does not matter while the whole command is in the shown part', () => {
  const tail = ' Why it asks and how long it waits. '.repeat(8);
  const near = buildNote({ chat, line: line(`The task asks to run «git push origin main».${tail}`, 'git push origin main') });
  assert.ok(!act(near, 'allow').open);
  assert.ok(!act(near, 'deny').open);
  const far = buildNote({ chat, line: line(`${'x '.repeat(110)}«git push origin main»`, 'git push origin main') });
  assert.equal(act(far, 'allow').open, true);
});
test('3.8.17 task permission note: a command with bidi or zero-width characters is never shown inline and never enables Allow', async () => {
  const { inlineCommand } = await import('../src/shared/notes.mjs');
  assert.equal(inlineCommand('git status'), ' «git status»');
  for (const hidden of ['‮', '​', '⁦', '‏', '﻿', '⁠']) {
    const cmd = `git push${hidden} origin`;
    assert.equal(inlineCommand(cmd), '', JSON.stringify(cmd));
    assert.equal(act(buildNote({ chat, line: line(`The task asks to run «${cmd}»`, cmd) }), 'allow').open, true, JSON.stringify(cmd));
  }
});
