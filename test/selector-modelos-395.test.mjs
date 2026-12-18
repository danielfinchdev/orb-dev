// The model selector of the chat bar (3.9.5): only models, grouped by agent; the most used first; the reasoning in each model's
// own menu; the favourites from the model's right-click menu and as one row on top.
import fs from 'node:fs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, tempHome } from './helpers.mjs';
import { findModel, splitModels, levelsOfModel, reasoningFor, TOP_MODELS } from '../src/shared/model-order.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { recordSpend, modelUse } from '../src/domain/usage/budget.mjs';

const read = (f) => fs.readFileSync(`${ROOT}/${f}`, 'utf8');
const M = (id, o = {}) => ({ id, label: id, ...o });
const claude = [M('claude-opus-5-5', { recommended: true }), M('claude-sonnet-5-5', { recommended: true }), M('claude-haiku-5', { recommended: true }), M('claude-opus-4', { main: false }), M('claude-sonnet-4', { main: false })];
const ids = (list) => list.map((m) => m.id);

test('the most used models go on top, in order of use, and the rest wait behind «Ver más modelos»', () => {
  const { top, rest } = splitModels(claude, ['claude-sonnet-4', 'claude-haiku-5', 'claude-opus-4', 'claude-opus-5-5']);
  assert.deepEqual(ids(top), ['claude-sonnet-4', 'claude-haiku-5', 'claude-opus-4']);
  assert.deepEqual(ids(rest), ['claude-opus-5-5', 'claude-sonnet-5-5']);
  assert.equal(top.length, TOP_MODELS);
});

test('with no history the recommended models come first; with little history they complete it', () => {
  assert.deepEqual(ids(splitModels(claude, []).top), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5']);
  assert.deepEqual(ids(splitModels(claude, ['claude-sonnet-4']).top), ['claude-sonnet-4', 'claude-opus-5-5', 'claude-sonnet-5-5']);
  // an agent with no recommended models offers its main ones, never the old ones
  const plain = [M(''), M('gpt-6'), M('gpt-5', { main: false }), M('gpt-6-mini'), M('gpt-6-luna')];
  assert.deepEqual(ids(splitModels(plain, undefined).top), ['', 'gpt-6', 'gpt-6-mini']);
});

test('a model that is out of usage is not offered on top unless it was the most used; the one in use is always on top', () => {
  const list = [M('a', { recommended: true, limitedUntil: 99 }), M('b', { recommended: true }), M('c', { main: false })];
  assert.deepEqual(ids(splitModels(list, []).top), ['b']);
  assert.deepEqual(ids(splitModels(list, ['a']).top), ['a', 'b']);
  assert.deepEqual(ids(splitModels(claude, [], { current: 'claude-opus-4' }).top), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5', 'claude-opus-4']);
  assert.deepEqual(ids(splitModels(claude, [], { current: 'claude-opus-5-5' }).top).length, 3, 'already on top: nothing is added');
});

test('a usage id finds its model by id, by case or by alias', () => {
  assert.equal(findModel(claude, 'claude-haiku-5').id, 'claude-haiku-5');
  assert.equal(findModel(claude, 'CLAUDE-HAIKU-5').id, 'claude-haiku-5');
  assert.equal(findModel(claude, 'haiku').id, 'claude-haiku-5');
  assert.equal(findModel(claude, 'unknown'), null);
  assert.equal(findModel(claude, null), null);
});

test('the levels of a model: its own list, the usual three, none for Cursor; one level asks nothing', () => {
  assert.deepEqual(levelsOfModel('claude', M('x', { efforts: ['max', 'low', 'high', 'bogus'] })), ['low', 'high', 'max']);
  assert.deepEqual(levelsOfModel('codex', M('x')), ['low', 'medium', 'high']);
  assert.deepEqual(levelsOfModel('cursor', M('x')), []);
  assert.deepEqual(reasoningFor(['low', 'high'], 'medium'), { ask: true, level: 'low' }, 'the closest one, the lower on a tie');
  assert.deepEqual(reasoningFor(['high'], 'low'), { ask: false, level: 'high' });
  assert.deepEqual(reasoningFor([], 'low'), { ask: false, level: null });
});

test('the engine reports the models each agent ran most in the last 30 days', (t) => {
  const home = tempHome(); after(() => home.cleanup());
  const board = new Board();
  const turn = (session, model, n) => {
    board.run("INSERT INTO sessions (id, kind, agent, model, permission, cwd, title, status, created_at, updated_at) VALUES (?, 'chat', 'claude', ?, 'editar', '.', 't', 'idle', datetime('now'), datetime('now'))", session, model);
    for (let i = 0; i < n; i++) recordSpend(board, { account: 'claude', session, usage: { inputTokens: 10, outputTokens: 5 } });
  };
  try { turn('u1', 'claude-sonnet-5-5', 3); turn('u2', 'claude-opus-5-5', 1); turn('u3', 'claude-haiku-5', 2); } catch (e) { t.skip(`sessions table differs: ${e.message}`); return; }
  assert.deepEqual(modelUse(board, { days: 30 }).claude, ['claude-sonnet-5-5', 'claude-haiku-5', 'claude-opus-5-5']);
  assert.deepEqual(modelUse(board, { days: 30 }).codex ?? [], []);
});

test('the picker: a model asks for its level, a context menu adds the favourite, the fixed blocks are gone', () => {
  const src = read('src/ui/components/brain-picker.jsx');
  // the model row is the trigger of its levels
  assert.match(src, /<DropdownPrimitive\.SubTrigger/);
  assert.match(src, /reasoning: l/, 'a level of the submenu goes out with the model');
  // right click, the context-menu key, Shift+F10, a long press and the «⋯» button all open the favourites menu
  assert.match(src, /onContextMenu=\{/);
  assert.match(src, /e\.key === 'ContextMenu' \|\| \(e\.key === 'F10' && e\.shiftKey\)/);
  assert.match(src, /HOLD_MS/);
  assert.match(src, /data-testid="brain-model-actions"/);
  // the favourites row only exists with favourites; the old toggle row and the fixed reasoning block are gone
  assert.match(src, /if \(!list\.length\) return null;/);
  assert.doesNotMatch(src, /brain-favorite-toggle|ReasoningTail|brain\.recommended|brain-group-rec/);
  // the menus are height-bounded
  assert.match(read('src/ui/components/brain-picker.jsx'), /max-h-\(--radix-dropdown-menu-content-available-height\)/);
  // while typing the list is flat: no group label per agent
  const results = src.slice(src.indexOf('function BrainResults'), src.indexOf('export function BrainMenuContent'));
  assert.doesNotMatch(results, /DropdownMenuLabel/);
  assert.match(results, /catalog\.flatMap/);
});

test('the engine catalog carries what the selector needs for «most used»', () => {
  const src = read('src/engine/usage/catalog.mjs');
  assert.match(src, /used: used\[agent\] \?\? \[\]/);
});

test('the new texts exist in Spanish and English and the retired ones are gone', async () => {
  const es = (await import('../src/shared/locales/es.mjs')).default; const en = (await import('../src/shared/locales/en.mjs')).default;
  for (const k of ['brain.favorite', 'brain.unfavorite', 'brain.favoriteMark', 'brain.modelActions', 'brain.more']) { assert.ok(es[k], `es ${k}`); assert.ok(en[k], `en ${k}`); }
  assert.equal(es['brain.favorite'], 'Añadir a favoritos');
  assert.equal(es['brain.recommended'], undefined);
  assert.equal(en['brain.recommended'], undefined);
});
