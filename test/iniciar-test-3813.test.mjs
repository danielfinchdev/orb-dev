// 3.8.13: «Iniciar test» asks before it spends anything and leaves the user's assistant settings as they were.
import { tempHome, until, startEngine } from './helpers.mjs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { healthTest } from '../src/ui/lib/health-test.js';

let t; let engine;
afterEach(async () => { await engine?.stop(); engine = null; t?.cleanup(); });
const tr = (key, vars = {}) => `${key} ${Object.values(vars).join(' ')}`;

test('cancelling does nothing at all', async () => {
  const calls = []; let started = 0;
  const out = await healthTest({ confirm: async () => false, onStart: () => started++, call: async (...a) => calls.push(a), t: tr, prompt: 'web' });
  assert.equal(out, null); assert.equal(started, 0); assert.deepEqual(calls, []);
});

for (const agent of ['claude', 'cursor']) {
  test(`accepted with the assistant on ${agent} and «Orquestador» off: one new chat, the same settings`, async () => {
    t = tempHome({ orchestrator: { agent, orchestrate: false } });
    engine = await startEngine(t.home);
    const { call } = engine;
    const brain = async () => (await call('app.state')).config.orchestrator;
    const before = await brain();
    assert.equal(before.agent, agent); assert.equal(before.orchestrate, false);
    const r = await healthTest({ confirm: async () => true, call, t: tr, prompt: 'web', projects: [{ name: 'prueba-orb-20260101' }], agent, day: '20260101' });
    assert.deepEqual(await brain(), before);
    const conv = (await call('conversations.list')).find((c) => c.id === r.conversation);
    assert.equal(conv.agent, 'claude');
    assert.equal(conv.project, 'prueba-orb-20260101-2');
    await until(async () => (await call('chat.list', { conversation: r.conversation })).some((m) => m.role === 'orb'), 'respuesta del asistente');
    assert.deepEqual(await brain(), before);
  });
}

test('if creating the project fails, the settings are untouched and nothing is sent', async () => {
  const calls = [];
  await assert.rejects(healthTest({ confirm: async () => true, call: async (m) => { calls.push(m); throw new Error('no'); }, t: tr, prompt: 'web', agent: 'cursor' }), /no/);
  assert.deepEqual(calls, ['projects.create']);
});

test('both places that offer it ask first', () => {
  for (const file of ['views/chat.jsx', 'views/settings/general.jsx']) {
    const src = fs.readFileSync(new URL(`../src/ui/${file}`, import.meta.url), 'utf8');
    for (const line of src.split('\n').filter((l) => /runTest\(t\(/.test(l))) assert.match(line, /confirmTest/, file);
  }
});
