// The window's calls go through Rust first (protocol::valid_method in src-tauri/src/protocol.rs), which drops any method
// that does not match its rule before the engine sees it. The engine's own tests never cross that check, so a method
// named outside the rule works in every test and never in the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { METHODS } from '../src/domain/security/permissions.mjs';

const RULE = /^[a-z]+(\.[A-Za-z]+){1,3}$/;

test('the rule tested here is the one Rust documents', () => {
  const rust = fs.readFileSync(path.join(ROOT, 'src-tauri', 'src', 'protocol.rs'), 'utf8');
  assert.ok(rust.includes(`\`${RULE.source.replaceAll('\\.', '\\.')}\``), 'protocol.rs no longer documents this rule: update RULE to match valid_method');
});

// KNOWN GAP, waiting for the owner's decision (relax the rule in Rust, or rename): these namespaces have a capital in
// their first segment, so the desktop window cannot call them. Nothing may be added here.
const KNOWN_GAP = ['ciWatch', 'agentKeys', 'prConfirm', 'copyAsk', 'mcpExt', 'htmlPages'];
const failing = Object.keys(METHODS).filter((m) => !RULE.test(m));

test('every method of the permissions table passes the window rule of Rust', () => {
  assert.deepEqual(failing.filter((m) => !KNOWN_GAP.includes(m.split('.')[0])), []);
});

test('no method is left in the known gap', { todo: 'ciWatch, agentKeys, prConfirm, copyAsk, mcpExt and htmlPages never reach the engine from the desktop window' }, () => {
  assert.deepEqual(failing, []);
});

test('the rule refuses what Rust refuses', () => {
  for (const ok of ['app.state', 'plugins.setEnabled', 'a.b.c.d']) assert.ok(RULE.test(ok), ok);
  for (const no of ['claudePlugins.state', 'App.state', 'app', 'app.st4te', 'a.b.c.d.e', 'app..state']) assert.ok(!RULE.test(no), no);
});
