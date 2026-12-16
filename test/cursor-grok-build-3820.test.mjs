// Cursor's CLI after its rename to Grok Build: found in ~/.grok/bin, login read from ~/.grok/auth.json, updated and recognised.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loginState, detect } from '../src/agents/cursor.mjs';
import { isAuthFailure } from '../src/agents/common.mjs';
import { userHome } from '../src/platform/proc.mjs';
import { updateWith } from '../src/engine/usage/auto-update.mjs';

function withHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-grok-'));
  const saved = { USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME, LOCALAPPDATA: process.env.LOCALAPPDATA, PATH: process.env.PATH };
  process.env.USERPROFILE = home; process.env.HOME = home; process.env.LOCALAPPDATA = path.join(home, 'AppData', 'Local'); process.env.PATH = '';
  try { return fn(home); } finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } fs.rmSync(home, { recursive: true, force: true }); }
}

test('~/.grok/auth.json means logged in even when cli-config.json has no account', () => withHome((home) => {
  fs.mkdirSync(path.join(home, '.cursor'), { recursive: true }); fs.writeFileSync(path.join(home, '.cursor', 'cli-config.json'), '{}');
  assert.equal(loginState(), 'desconocido');
  fs.mkdirSync(path.join(home, '.grok', 'bin'), { recursive: true }); fs.writeFileSync(path.join(home, '.grok', 'auth.json'), '{}');
  assert.equal(loginState(), 'desconocido', 'an auth.json with no Grok Build install is not a login');
  fs.writeFileSync(path.join(home, '.grok', 'bin', process.platform === 'win32' ? 'grok.exe' : 'grok'), '');
  assert.equal(loginState(), 'si');
}));

test('the unified install in ~/.grok/bin is found', () => withHome((home) => {
  assert.equal(detect({}), null);
  const bin = path.join(home, '.grok', 'bin'); fs.mkdirSync(bin, { recursive: true });
  const exe = path.join(bin, process.platform === 'win32' ? 'grok.exe' : 'grok'); fs.writeFileSync(exe, '');
  assert.equal(detect({})?.cmd, exe);
}));

test('«grok login» counts as an authentication failure', () => {
  assert.equal(isAuthFailure("Not signed in, run grok login"), true);
  assert.equal(isAuthFailure('all good'), false);
});

test('a ~/.grok install is updated by its own update command', () => {
  const exe = { cmd: path.join(userHome(), '.grok', 'bin', 'grok.exe'), pre: [] };
  assert.deepEqual(updateWith('cursor', exe, null, { win: true }), { cmd: exe.cmd, args: ['update'] });
  assert.equal(updateWith('cursor', { cmd: 'D:\\tools\\.grok\\grok.exe', pre: [] }, null, { win: true }), null);
});
