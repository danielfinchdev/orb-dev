// With the Windows sandbox not set up, Codex reports a read-only sandbox for a thread Orb asked to be workspace-write. Orb then
// falls back to asking the owner for each write, and the first turn of the thread carries a short note saying that writing
// in the folder is allowed; it goes once per start/resume, only in that fallback and when the report differs from what Orb
// asked, and never into what Orb stores as the user's words. With a sandbox that works there is nothing to explain.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fake } from './helpers.mjs';
import { createLive } from '../src/agents/codex.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-sbx-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
let seq = 0;

// Runs two turns on a thread and returns the texts that reached turn/start and every event item Orb would show.
async function run({ permission = 'auto', sandbox, resumeId, readiness = 'notConfigured', texts = ['Create the file a.txt'] }) {
  const logFile = path.join(tmp, `log-${++seq}.jsonl`);
  // the fake lists Orb's hook, as a Codex that can run the modes does
  const env = { FAKE_LOG: logFile, FAKE_HOOKS: '1', FAKE_READINESS: readiness, ...(sandbox === undefined ? {} : { FAKE_SANDBOX: JSON.stringify(sandbox) }) };
  const items = [];
  const live = createLive({ exe: { cmd: process.execPath, pre: [fake('fake-codex-app.mjs')] }, cwd: tmp, resumeId, mcpServers: {}, permission, env, win: true, onEvent: (e) => items.push(e), log: () => {} });
  try { for (const text of texts) await live.send({ text }); } finally { live.close(); }
  const sent = fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((m) => m.method === 'turn/start').map((m) => m.params.input[0].text);
  return { sent, items };
}
const NOTE = /sandbox shown to you says read-only/;

test('a read-only report for a workspace-write thread puts the note before the first turn only', async () => {
  const { sent, items } = await run({ sandbox: 'read-only', texts: ['Create the file a.txt', 'Now b.txt'] });
  assert.match(sent[0], NOTE);
  assert.ok(sent[0].endsWith('Create the file a.txt'));
  assert.equal(sent[1], 'Now b.txt', 'not repeated every turn');
  // the fake agent repeats the first line of what it receives as its own answer; nothing may be recorded as the user's
  assert.ok(!items.some((e) => e.role === 'user'), 'the adapter emits no user item');
});

test('the object form and the camel-case word are read as read-only too, and a resume gets the note again', async () => {
  assert.match((await run({ sandbox: { type: 'readOnly' } })).sent[0], NOTE);
  assert.match((await run({ sandbox: { type: 'readOnly' }, resumeId: 'hilo-viejo', permission: 'editar' })).sent[0], NOTE);
});

test('the brief language is kept when it is Spanish', async () => {
  const { sent } = await run({ sandbox: 'read-only', texts: ['Crea el archivo a.txt para la prueba'] });
  assert.match(sent[0], /^Nota de Orb: .*solo lectura/);
});

test('no note when the effective sandbox matches, is absent, or is unknown', async () => {
  for (const sandbox of ['workspace-write', { type: 'workspaceWrite' }, undefined, 42, null]) {
    assert.doesNotMatch((await run({ sandbox })).sent[0], NOTE, JSON.stringify(sandbox));
  }
});

test('no note for read-only, test-only or unsandboxed permissions', async () => {
  for (const permission of ['leer', 'probar', 'total']) {
    assert.doesNotMatch((await run({ sandbox: 'read-only', permission })).sent[0], NOTE, permission);
  }
});

test('a sandbox that is ready needs no note, even when it reports read-only', async () => {
  assert.doesNotMatch((await run({ sandbox: 'read-only', readiness: 'ready' })).sent[0], NOTE);
});
