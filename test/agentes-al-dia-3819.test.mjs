// Orb keeps the agents' programs up to date by itself (src/engine/usage/auto-update.mjs): which ones, when, and with what.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tempHome } from './helpers.mjs';
import { ctx } from '../src/platform/context.mjs';
import { updateWith, lookForUpdates, inUse, CHECK_EVERY, ASK_AGAIN, RETRY } from '../src/engine/usage/auto-update.mjs';

const NPM = 'C:\\Users\\Ana\\AppData\\Roaming\\npm\\node_modules';
const CODEX = { cmd: `${NPM}\\@openai\\codex\\vendor\\codex.exe`, pre: [] };
const CLAUDE = { cmd: 'C:\\Users\\Ana\\.local\\bin\\claude.exe', pre: [] };
const CURSOR = { cmd: 'C:\\Users\\Ana\\AppData\\Local\\cursor-agent\\versions\\1\\node.exe', pre: ['C:\\Users\\Ana\\AppData\\Local\\cursor-agent\\versions\\1\\index.js'] };
const EXE = { codex: CODEX, claude: CLAUDE, cursor: CURSOR };

// the board's settings, as much as this needs
function world({ latest = {}, versions = {}, failed = [] } = {}) {
  const state = new Map(); const w = { installed: [], checks: 0, using: false, versions, latest, failed, now: 1_000_000_000_000 };
  const board = { settingJson: (k, v) => { if (v !== undefined) state.set(k, structuredClone(v)); return state.get(k) ?? null; } };
  w.look = (over = {}) => lookForUpdates(board, {
    win: true, now: w.now, using: () => w.using,
    list: async () => Object.entries(w.versions).map(([id, version]) => ({ id, version, installed: true })),
    fresh: async (a) => w.versions[a], exe: (a) => EXE[a],
    check: async (b, { agents }) => { w.checks++; b.settingJson('agent_updates', { at: w.now, latest: w.latest }); return { failed: agents.filter((a) => w.failed.includes(a)) }; },
    install: async (a, how) => { w.installed.push([a, how.args.at(-1)]); }, ...over
  });
  return w;
}
let home; test.before(() => { home = tempHome(); for (const a of ['claude', 'codex', 'cursor']) ctx.config.agents[a] = { ...ctx.config.agents[a], enabled: true }; }); test.after(() => home.cleanup());

test('a newer Codex is installed with the exact version the registry said, once', async () => {
  const w = world({ versions: { codex: 'codex-cli 0.166.0' }, latest: { codex: '0.177.4' } });
  assert.deepEqual(await w.look(), ['codex']);
  assert.match(w.installed[0][1], /npm install -g @openai\/codex@0\.177\.4$/);
  w.now += 600_000; assert.deepEqual(await w.look(), [], 'a version that did not go in is not tried every ten minutes');
  w.now += RETRY; assert.deepEqual(await w.look(), ['codex'], 'it is tried again a day later');
  w.versions.codex = 'codex-cli 0.177.4'; w.now += RETRY; assert.deepEqual(await w.look(), [], 'up to date');
});

test('a program in use waits for its moment; one that updated itself meanwhile is left alone', async () => {
  const w = world({ versions: { codex: '0.166.0', claude: '2.1.1' }, latest: { codex: '0.177.4', claude: '2.1.1' } });
  w.using = true; assert.deepEqual(await w.look(), []);
  w.using = false; w.now += 600_000; assert.deepEqual(await w.look({ fresh: async () => '0.177.4' }), []);
  assert.deepEqual(await w.look(), ['codex']);
  assert.equal(w.checks, 1, 'the registry is not asked at every look');
});

test('the registry is asked twice a day, and an hour later when there was no internet', async () => {
  const w = world({ versions: { codex: '1.0.0' }, latest: { codex: '1.0.0' } });
  await w.look(); w.now += ASK_AGAIN; await w.look(); assert.equal(w.checks, 1);
  w.now += CHECK_EVERY; w.failed = ['codex']; await w.look(); assert.equal(w.checks, 2);
  w.now += ASK_AGAIN; await w.look(); assert.equal(w.checks, 3);
});

test('switched off, or with the agent off, nothing is asked or installed', async () => {
  const w = world({ versions: { codex: '0.1.0', cursor: '1' }, latest: { codex: '0.2.0' } });
  ctx.config.updates = { agents: false };
  try { assert.deepEqual(await w.look(), []); assert.equal(w.checks, 0); } finally { delete ctx.config.updates; }
  ctx.config.agents.codex.enabled = false;
  try { assert.deepEqual(await w.look(), ['cursor']); assert.equal(w.checks, 0); } finally { ctx.config.agents.codex.enabled = true; }
});

test('Cursor runs its own updater, once a day', async () => {
  const w = world({ versions: { cursor: '2026.10.01' } });
  assert.deepEqual(await w.look(), ['cursor']); assert.deepEqual(w.installed, [['cursor', 'update']]);
  w.now += 600_000; assert.deepEqual(await w.look(), []); w.now += RETRY; assert.deepEqual(await w.look(), ['cursor']);
});

test('only what Orb\'s installer would replace is touched, and no text of the registry reaches a command', () => {
  assert.equal(updateWith('codex', { cmd: 'C:\\Users\\Ana\\AppData\\Local\\OpenAI\\Codex\\bin\\9\\codex.exe', pre: [] }, '1.2.3', { win: true }), null, 'the desktop app\'s own');
  assert.equal(updateWith('claude', { cmd: 'D:\\tools\\claude.exe', pre: [] }, '1.2.3', { win: true }), null);
  assert.equal(updateWith('codex', CODEX, '1.2.3; calc', { win: true }), null);
  assert.equal(updateWith('codex', { cmd: '/usr/bin/codex', pre: [] }, '1.2.3', { win: false }), null, 'the system\'s own');
  assert.match(updateWith('opencode', { cmd: `${NPM}\\opencode-ai\\bin\\opencode.exe`, pre: [] }, '1.19.7', { win: true }).args.at(-1), /install -g opencode-ai@1\.19\.7$/);
});

test('a file that runs counts as in use; one that does not, or is not there, does not', { skip: process.platform !== 'win32' }, () => {
  const free = path.join(home.base, 'free.exe'); fs.writeFileSync(free, 'x');
  assert.equal(inUse(process.execPath), true); assert.equal(inUse(free), false); assert.equal(inUse(`${free}.no`), false);
});
