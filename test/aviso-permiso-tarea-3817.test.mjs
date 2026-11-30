// A task's permission note acts on «Aprobar» right there only when the whole command is in the text it shows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildNote } from '../src/shared/notes.mjs';

const chat = { kind: 'orb', name: 'Orb' };
const CMD = 'git status; node evil.js --all; some-tool wipe';
const line = (body, detail) => ({ id: 1, role: 'system', body, meta: { kind: 'task-approval', session: 's1', task: 7, request: 'r1', ...(detail === undefined ? {} : { detail }) } });
const act = (note, id) => note.actions.find((a) => a.id === id);

test('3.8.17 task permission note: plain summary only, Allow opens the chat, Deny still acts', () => {
  const note = buildNote({ chat, line: line('The task needs to check the repository.', CMD) });
  assert.equal(act(note, 'allow').open, true);
  assert.ok(!act(note, 'deny').open);
});
test('3.8.17 task permission note: with the whole command in the body Allow acts', () => {
  const note = buildNote({ chat, line: line(`The task asks to run: ${CMD}`, CMD) });
  assert.ok(!act(note, 'allow').open);
});
test('3.8.17 task permission note: no command at all opens the chat for Allow', () => {
  assert.equal(act(buildNote({ chat, line: line('The task needs something.') }), 'allow').open, true);
});
