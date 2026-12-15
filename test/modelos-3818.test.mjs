// The facts about a model come from what its agent declares (never from a code name alone): kind, main or older, what
// «Orb elige el modelo» picks for each kind of task and why it saves; the search of the selector and the names typed in it.
import fs from 'node:fs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { recordRate, canLaunch } from '../src/domain/usage/budget.mjs';
import { chooseModel, modelCatalog, rememberModels } from '../src/engine/usage/catalog.mjs';
import { codexModels } from '../src/agents/codex.mjs';
import { classifyModels, filterModels, typedModel, describeKey, consumptionOf, versionOf, MAIN_MAX } from '../src/shared/model-facts.mjs';
import { explainFailure } from '../src/shared/agent-errors.mjs';

const t = tempHome();
after(() => t.cleanup());

// the ten models a Codex account lists, as app-server's model/list words them
const row = (model, displayName, description, extra = {}) => ({ model, displayName, description, hidden: false, ...extra });
const CODEX = [
  row('gpt-6.2-sol', 'GPT-6.2-Sol', 'Fast, go-to model for coding and everyday work', { isDefault: true }),
  row('gpt-6.2-astra', 'GPT-6.2-Astra', 'Our most capable model for long, hard work'),
  row('gpt-6.1-terra', 'GPT-6.1-Terra', 'Efficient model with visual understanding and computer use'),
  row('gpt-6-luna', 'GPT-6-Luna', 'Fast and affordable model for simple tasks'),
  row('gpt-6.1-sol', 'GPT-6.1-Sol', 'Previous generation. Fast, go-to model for coding', { upgrade: 'gpt-6.2-sol' }),
  row('gpt-6-astra', 'GPT-6-Astra', 'Previous generation of our most capable model', { upgrade: 'gpt-6.2-astra' }),
  row('gpt-6-sol', 'GPT-6-Sol', 'Legacy model for coding', { upgrade: 'gpt-6.1-sol' }),
  row('gpt-5.6', 'GPT-5.6', 'Legacy general model', { upgrade: 'gpt-6.2-sol' }),
  row('gpt-5.6-mini', 'GPT-5.6 Mini', 'Legacy small model', { upgrade: 'gpt-6-luna' }),
  row('gpt-5.6-codex', 'GPT-5.6 Codex', 'Legacy model tuned for code', { upgrade: 'gpt-6.2-sol' })
];
const codexList = () => codexModels({ data: CODEX });

test('Codex keeps its own description and the model that replaces an older one', () => {
  const sol = codexList().find((m) => m.id === 'gpt-6.2-sol');
  assert.equal(sol.description, 'Fast, go-to model for coding and everyday work'); assert.equal(sol.default, true);
  assert.equal(codexList().find((m) => m.id === 'gpt-6.1-sol').upgrade, 'gpt-6.2-sol');
  assert.deepEqual(codexModels({ data: [{ model: 'm1', displayName: 'M-Uno' }] }), [{ id: 'm1', label: 'M-Uno' }], 'a model that says nothing gets nothing added');
});

test('the kind and the main models of Codex come from what it declares', () => {
  const by = Object.fromEntries(classifyModels('codex', codexList()).map((m) => [m.id, m]));
  assert.equal(by['gpt-6-luna'].tier, 'light'); assert.equal(by['gpt-6.2-sol'].tier, 'balanced'); assert.equal(by['gpt-6.2-astra'].tier, 'heavy'); assert.equal(by['gpt-6.1-terra'].tier, 'balanced');
  assert.deepEqual(Object.values(by).filter((m) => m.main).map((m) => m.id), ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6-luna']);
  assert.equal(by['gpt-6-astra'].tier, 'heavy', 'an older model says what it was');
  assert.equal(by['gpt-6-sol'].tier, 'balanced', 'with no words of its own it takes the kind of the one that replaces it');
  assert.equal(by['gpt-5.6-mini'].tier, 'light');
  // a model that declares nothing is balanced and main, whatever its name
  const [x] = classifyModels('codex', [{ id: 'gpt-9-nova', label: 'GPT-9 Nova' }]);
  assert.equal(x.tier, 'balanced'); assert.equal(x.main, true);
});

test('Claude: the newest of each family is the main one; an agent that lists many shows eight and the default first', () => {
  const claude = classifyModels('claude', [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-opus-4-6', label: 'Opus 4.6' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-haiku-4-5', label: 'Haiku 4.5' }, { id: 'claude-haiku-4-20250514', label: 'Haiku 4' }, { id: 'claude-fable-5-2', label: 'Fable 5.2' }], { heavyModels: ['opus'] });
  assert.deepEqual(claude.filter((m) => m.main).map((m) => m.id), ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5', 'claude-fable-5-2']);
  assert.deepEqual(claude.map((m) => m.tier), ['heavy', 'heavy', 'balanced', 'light', 'light', 'heavy']);
  const acp = classifyModels('opencode', Array.from({ length: 12 }, (_, i) => ({ id: `m${i}`, label: `M${i}`, ...(i === 5 ? { default: true } : {}) })));
  assert.equal(acp.filter((m) => m.main).length, MAIN_MAX); assert.equal(acp.find((m) => m.id === 'm5').main, true);
  assert.equal(versionOf({ label: 'GPT-6.2-Sol' }), 6002); assert.equal(versionOf({ id: 'claude-sonnet-4-20250514' }), 4000); assert.equal(versionOf({ label: 'Opus 5.10' }) > versionOf({ label: 'Opus 5.5' }), true);
});

test('search ignores case and accents, and every word must match', () => {
  const list = [{ id: 'claude-opus-5-5', label: 'Opus 5.5', description: 'El más capaz' }, { id: 'gpt-6-luna', label: 'GPT-6-Luna' }];
  assert.deepEqual(filterModels(list, 'OPUS').map((m) => m.id), ['claude-opus-5-5']);
  assert.deepEqual(filterModels(list, 'mas capaz').map((m) => m.id), ['claude-opus-5-5']);
  assert.deepEqual(filterModels(list, 'luna 6').map((m) => m.id), ['gpt-6-luna']);
  // what the menu adds to each model (the agent's name, Orb's own line about it) is searched too
  assert.deepEqual(filterModels([{ id: 'x-1', keywords: 'Códex rápido' }, { id: 'y-2', keywords: 'Claude' }], 'codex rapido').map((m) => m.id), ['x-1']);
  const menu = fs.readFileSync(new URL('../src/ui/components/brain-picker.jsx', import.meta.url), 'utf8');
  const box = fs.readFileSync(new URL('../src/ui/components/brain-search.jsx', import.meta.url), 'utf8');
  assert.match(menu, /data-brain-own=\{a\.id === value\?\.agent \? '' : undefined\}/, 'the «use this name» row of the chat\'s own agent is marked');
  assert.match(box, /list\.find\(\(r\) => r\.hasAttribute\('data-brain-own'\)\) \?\? list\[0\]/, 'and Enter takes it before any other agent\'s');
  assert.deepEqual(filterModels(list, 'luna opus'), []);
  assert.equal(filterModels(list, '  ').length, 2);
});

test('what is typed is used as a model name only when the engine would accept it', () => {
  assert.equal(typedModel('  gpt-9  '), 'gpt-9'); assert.equal(typedModel('claude-sonnet-5.5[1m]'), 'claude-sonnet-5.5[1m]');
  for (const bad of ['', '   ', 'dos palabras', '-empieza', 'a'.repeat(81), 'rm;ls', 'ñandú']) assert.equal(typedModel(bad), null, JSON.stringify(bad));
});

test('each model gets its own text key and a consumption level', () => {
  assert.equal(describeKey('claude', { id: 'claude-opus-5-5' }, false), 'model.d.opus'); assert.equal(describeKey('claude', { id: 'claude-opus-4-6' }, true), 'model.d.old.opus');
  assert.equal(describeKey('codex', { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' }, false), 'model.d.sol'); assert.equal(describeKey('codex', { id: 'gpt-5.6-mini', label: 'GPT-5.6 Mini' }, true), 'model.d.old.mini');
  assert.equal(describeKey('opencode', { id: 'deepseek-flash' }, false), null);
  assert.deepEqual(['light', 'balanced', 'heavy'].map(consumptionOf), ['low', 'mid', 'high']);
});

test('Codex: simple, usual and complex tasks get Luna (reading), Sol and Astra; heavy limits and the flame follow Astra', () => {
  const board = new Board();
  rememberModels(board, 'codex', codexList());
  const choose = (level, writes) => chooseModel(board, 'codex', level, 'codex', { writes });
  assert.equal(choose('simple', false).model, 'gpt-6-luna');
  assert.equal(choose('simple', true).model, 'gpt-6.2-sol', 'writing never gets the light one');
  assert.equal(choose('normal', true).model, 'gpt-6.2-sol');
  assert.equal(choose('complejo', true).model, 'gpt-6.2-astra');
  const entry = modelCatalog(board).find((a) => a.id === 'codex');
  assert.deepEqual(entry.models.filter((m) => m.heavy).map((m) => m.id).sort(), ['gpt-6-astra', 'gpt-6.2-astra']);
  assert.equal(entry.models.find((m) => m.id === 'gpt-6.2-sol').description, 'Fast, go-to model for coding and everyday work');
  assert.equal(entry.models.find((m) => m.id === 'gpt-6-sol').older, true);
  // the heavy cap counts Astra although its name says nothing: with no room for heavy work the plan gives it up
  assert.equal(canLaunch(board, 'codex', 'gpt-6.2-astra').ok, true);
});

test('with the weekly use high, the complex task takes the balanced model and says why; with room, the heavy one', () => {
  const board = new Board();
  board.settingJson('rate:codex', null); board.settingJson('rates:codex', null);
  rememberModels(board, 'codex', codexList());
  const set = (u) => recordRate(board, 'codex', { utilization: u, resetAt: Date.now() + 40 * 3_600_000, window: 'seven_day', status: 'allowed' });
  set(0.92);
  const saved = chooseModel(board, 'codex', 'complejo', 'codex', { writes: true });
  assert.equal(saved.model, 'gpt-6.2-sol'); assert.deepEqual({ kind: saved.saving.kind, pct: saved.saving.pct }, { kind: 'weekly', pct: 92 });
  set(0.2);
  const free = chooseModel(board, 'codex', 'complejo', 'codex', { writes: true });
  assert.equal(free.model, 'gpt-6.2-astra'); assert.equal(free.saving, undefined);
  board.settingJson('rate:codex', null); board.settingJson('rates:codex', null);
});

test('Claude keeps its picks: Sonnet to write, Haiku to read, Opus for the complex one', () => {
  const board = new Board();
  board.settingJson('models:claude', [{ id: 'claude-haiku-4-5', label: 'Haiku 4.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }, { id: 'claude-opus-5-5', label: 'Opus 5.5' }]);
  assert.equal(chooseModel(board, 'claude', 'simple', 'claude', { writes: true }).model, 'claude-sonnet-5-5');
  assert.equal(chooseModel(board, 'claude', 'simple', 'claude', { writes: false }).model, 'claude-haiku-4-5');
  assert.equal(chooseModel(board, 'claude', 'complejo', 'claude', { writes: true }).model, 'claude-opus-5-5');
});

test('a chat whose model the agent rejects says which one and that Orb did not change it', () => {
  const why = explainFailure('Codex', 'Error: invalid model gpt-9', 'es', { model: 'gpt-9' });
  assert.equal(why.kind, 'model'); assert.match(why.reason, /«gpt-9»/); assert.match(why.advice, /no ha cambiado de modelo/);
  assert.match(explainFailure('Codex', 'Error: invalid model gpt-9', 'en', { model: 'gpt-9' }).reason, /"gpt-9"/);
  assert.match(explainFailure('Codex', 'invalid model', 'es').reason, /el modelo seleccionado/, 'without a model the old text');
});
