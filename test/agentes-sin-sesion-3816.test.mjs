// A CLI agent that is not signed in ends the task with a plain reason (and the way to fix it), not a bare exit code.
import './helpers.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isAuthFailure } from '../src/agents/common.mjs';
import * as cursor from '../src/agents/cursor.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-sinsesion-'));
after(() => { try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp */ } });

function failing(name, text, code = 1) {
  const file = path.join(dir, `${name}.mjs`);
  fs.writeFileSync(file, `process.stderr.write(${JSON.stringify(text)}); process.exit(${code});`);
  return file;
}

test('isAuthFailure recognises the sign-in wording, case-insensitively, and nothing else', () => {
  assert.ok(isAuthFailure("Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable."));
  assert.ok(isAuthFailure('AUTHENTICATION REQUIRED'));
  assert.ok(isAuthFailure("please run 'cursor-agent login'"));
  assert.ok(!isAuthFailure("ActionRequiredError: You've hit your usage limit."));
  assert.ok(!isAuthFailure(''));
  assert.ok(!isAuthFailure(null));
});

test('Cursor not signed in: the task ends with the sign-in message', async () => {
  const script = failing('auth', "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.\n");
  const events = [];
  const live = cursor.createLive({ exe: { cmd: process.execPath, pre: [script] }, cwd: dir, env: {}, onEvent: (ev) => events.push(ev) });
  const result = await live.send({ text: 'hola' });
  live.close();
  assert.equal(result.isError, true);
  assert.equal(result.limit ?? null, null);
  assert.match(result.final, /Cursor no tiene la sesión iniciada en este PC/);
  assert.match(result.final, /Ajustes › Agentes y cuentas/);
  assert.ok(events.some((e) => e.role === 'error' && /no tiene la sesión iniciada/.test(e.body)));
});

test('Cursor failing for another reason keeps the generic exit message', async () => {
  const script = failing('other', 'boom\n', 2);
  const live = cursor.createLive({ exe: { cmd: process.execPath, pre: [script] }, cwd: dir, env: {}, onEvent: () => {} });
  const result = await live.send({ text: 'hola' });
  live.close();
  assert.equal(result.isError, true);
  assert.doesNotMatch(result.final, /sesión iniciada/);
  assert.match(result.final, /boom/);
});
