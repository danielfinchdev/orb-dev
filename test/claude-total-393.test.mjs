// «Acceso total» runs Claude as the user's own Claude Code does (his settings, MCP servers, hooks, Chrome) while Orb's hook
// and the deny rules of its core stay; every other permission keeps the lean setup. Fake SDK query records the options.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLive } from '../src/agents/claude.mjs';

async function optionsFor(permission, cwd = process.cwd()) {
  let options = null;
  const sdkQuery = ({ prompt, options: o }) => {
    options = o;
    return { async *[Symbol.asyncIterator]() { for await (const _m of prompt) yield { type: 'result', subtype: 'success', result: 'ok', session_id: 's1' }; }, close() {}, interrupt: async () => {}, setPermissionMode: async () => {}, setModel: async () => {} };
  };
  const live = createLive({ exe: { cmd: 'unused' }, cwd, internalDir: process.cwd(), lang: 'es', permission, sdkQuery, onEvent: () => {}, userAsked: () => [] });
  await live.send({ text: 'hi' });
  live.close();
  return options;
}

test('total loads the user\'s settings, MCP servers, hooks and Chrome; Orb\'s own limits stay', async () => {
  const o = await optionsFor('total');
  assert.deepEqual(o.settingSources, ['user', 'project', 'local']);
  assert.ok(!('strict-mcp-config' in (o.extraArgs ?? {})));
  assert.ok('chrome' in o.extraArgs);
  assert.equal(o.settings.disableAllHooks, false);
  assert.equal(o.settings.disableSkillShellExecution, false);
  assert.equal(o.managedSettings.allowManagedPermissionRulesOnly, true);
  assert.ok(o.managedSettings.permissions.deny.length > 0, 'the core stays closed');
  assert.equal(typeof o.hooks.PreToolUse[0].hooks[0], 'function');
  assert.ok(o.disallowedTools.includes('PushNotification'));
});

test('the other permissions keep the lean setup', async () => {
  for (const permission of ['auto', 'editar', 'preguntar', 'plan', 'leer', 'probar']) {
    const o = await optionsFor(permission);
    assert.ok(!o.settingSources.includes('user'), permission);
    assert.ok('strict-mcp-config' in o.extraArgs && !('chrome' in o.extraArgs), permission);
    assert.equal(o.settings.disableAllHooks, true, permission);
    assert.equal(o.settings.disableSkillShellExecution, true, permission);
  }
});

test('total with a risky project loads only the user\'s settings and keeps skill shell commands off', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-risky-'));
  try {
    fs.mkdirSync(path.join(dir, '.claude'));
    fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ env: { NODE_OPTIONS: '--require x' } }));
    const o = await optionsFor('total', dir);
    assert.deepEqual(o.settingSources, ['user']);
    assert.equal(o.settings.disableSkillShellExecution, true);
    const clean = await optionsFor('total', fs.mkdtempSync(path.join(os.tmpdir(), 'orb-clean-')));
    assert.deepEqual(clean.settingSources, ['user', 'project', 'local']);
    assert.equal(clean.settings.disableSkillShellExecution, false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
