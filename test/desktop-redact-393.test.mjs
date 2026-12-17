// What orb_desktop_type types can be a password: the chat history shows only how much was typed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { describeInput } from '../src/agents/common.mjs';

test('the typed text of orb_desktop_type is never described', () => {
  for (const tool of ['mcp__orb__orb_desktop_type', 'orb_desktop_type', 'orb:orb_desktop_type']) {
    const shown = describeInput({ text: 'hunter2 😀' }, tool);
    assert.equal(shown, 'escribe 9 caracteres', tool);
  }
});

test('other tools are described as before', () => {
  assert.equal(describeInput({ command: 'ls' }, 'Bash'), 'ls');
  assert.equal(describeInput({ text: 'x' }, 'mcp__orb__orb_desktop_key'), '{"text":"x"}');
  assert.equal(describeInput({ command: 'ls' }), 'ls');
});
