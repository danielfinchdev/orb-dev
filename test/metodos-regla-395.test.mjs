// The window's calls go through Rust first (protocol::valid_method in src-tauri/src/protocol.rs), which drops any method
// that does not match its rule before the engine sees it. The engine's own tests never cross that check, so a method
// named outside the rule works in every test and never in the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { METHODS } from '../src/domain/security/permissions.mjs';

const RULE = /^[a-z][A-Za-z]*(\.[A-Za-z]+){1,3}$/;

test('the rule tested here is the one Rust documents', () => {
  const rust = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'protocol.rs'), 'utf8');
  assert.ok(rust.includes('`' + RULE.source + '`'), 'protocol.rs no longer documents this rule: update RULE to match valid_method');
});

test('every method of the permissions table passes the window rule of Rust', () => {
  assert.deepEqual(Object.keys(METHODS).filter((m) => !RULE.test(m)), []);
});

test('the rule refuses what Rust refuses', () => {
  for (const ok of ['app.state', 'plugins.setEnabled', 'a.b.c.d', 'agentKeys.save', 'mcpExt.createToken']) assert.ok(RULE.test(ok), ok);
  for (const no of ['App.state', 'app', 'app.st4te', 'a.b.c.d.e', 'app..state', 'agent_keys.save', 'agent2Keys.save', 'agentKeys']) assert.ok(!RULE.test(no), no);
});
