import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome } from './helpers.mjs';
import { ctx } from '../src/platform/context.mjs';
import { lookForUpdates } from '../src/engine/usage/auto-update.mjs';
import { loadConfig, configFrom } from '../src/platform/config-file.mjs';
import { run, branchName } from '../src/engine/host/github.mjs';

let home; test.before(() => { home = tempHome(); }); test.after(() => home.cleanup());

test('an npm agent run through node is updated even while node itself is in use', async () => {
  ctx.config.agents.gemini = { ...ctx.config.agents.gemini, enabled: true };
  const NODE = 'C:\\Program Files\\nodejs\\node.exe';
  const exe = { cmd: NODE, pre: ['C:\\Users\\Ana\\AppData\\Roaming\\npm\\node_modules\\@google\\gemini-cli\\dist\\index.js'] };
  const state = new Map(); const installed = [];
  const board = { settingJson: (k, v) => { if (v !== undefined) state.set(k, structuredClone(v)); return state.get(k) ?? null; } };
  const out = await lookForUpdates(board, {
    win: true, now: 1_000_000_000_000, using: () => true,
    list: async () => [{ id: 'gemini', version: '1.0.0', installed: true }], fresh: async () => '1.0.0', exe: () => exe,
    check: async (b) => { b.settingJson('agent_updates', { at: 1_000_000_000_000, latest: { gemini: '1.2.3' } }); return { failed: [] }; },
    install: async (a) => { installed.push(a); }
  });
  assert.deepEqual(out, ['gemini']);
});

test('a broken orb.json is set aside and Orb opens with the last good copy or the defaults', () => {
  const file = path.join(home.dir ?? ctx.home, 'core', 'orb.json');
  fs.writeFileSync(`${file}.bak`, JSON.stringify({ assistantName: 'Copia' }));
  fs.writeFileSync(file, '{"assistantName": "x",');
  const quiet = console.warn; console.warn = () => {};
  try { assert.equal(loadConfig(ctx.home).assistantName, 'Copia'); } finally { console.warn = quiet; }
  assert.ok(fs.readdirSync(path.dirname(file)).some((f) => f.startsWith('orb.json.roto-')));
});

test('a settings file with values of the wrong type does not crash the load', () => {
  for (const bad of [null, [], 5, { accounts: null }, { budget: null }, { orchestrator: null }, { agentOrder: null }, { assistantName: 5, version: 3 }]) {
    assert.doesNotThrow(() => configFrom(bad), JSON.stringify(bad));
  }
});

test('gh/git calls that time out say why, and branch names git accepts are accepted', async () => {
  const r = await run(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { timeoutMs: 300 });
  assert.equal(r.ok, false);
  assert.match(r.err, /timed out/);
  for (const ok of ['fix/#123-login', 'release@2', 'función-nueva', 'main']) assert.equal(branchName(ok), ok);
  for (const bad of ['-x', 'a..b', 'a b', 'a:b', 'x.lock', 'a@{1}', '', 'a~1']) assert.throws(() => branchName(bad), bad);
});

test('a settings file that cannot be read is not taken for a broken one', async () => {
  const fsm = await import('node:fs'); const os = await import('node:os'); const pathm = await import('node:path');
  const { loadConfig } = await import('../src/platform/config-file.mjs');
  const { paths } = await import('../src/platform/paths.mjs');
  const home = fsm.mkdtempSync(pathm.join(os.tmpdir(), 'orb-cfg-'));
  try {
    const file = paths(home).config;
    fsm.mkdirSync(pathm.dirname(file), { recursive: true });
    // a folder where the file should be: reading fails with a filesystem error (EISDIR), as a locked file would
    fsm.mkdirSync(file);
    assert.throws(() => loadConfig(home), (e) => Boolean(e.code));
    assert.ok(fsm.statSync(file).isDirectory(), 'nothing was moved aside');
  } finally { fsm.rmSync(home, { recursive: true, force: true }); }
});
