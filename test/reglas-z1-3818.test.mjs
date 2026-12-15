// 3.8.18, quality zone Z1 (permissions and agents): the rules of the five modes checked over EVERY combination of their
// finite inputs (permission × agent × the owner asked to publish × git's push barrier × the kind of action), not samples.
// Exhaustive over the listed values only: what a command can spell is infinite and stays with the example tests.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { limits } from '../src/domain/security/limits.mjs';
import { PERMISSIONS } from '../src/domain/security/guard.mjs';
import { MODES, lowerThan, usesNative, wantsPushBarrier, claudeMode, codexMode, claudeModeAbove, asOldGuard } from '../src/domain/security/native-modes.mjs';
import { PROFILE_OF } from '../src/agents/codex-profile.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-z1-'));
after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const core = path.join(tmp, 'core'); const proj = path.join(tmp, 'proyecto');
for (const d of [path.join(core, 'datos'), path.join(core, 'secretos'), path.join(proj, 'src')]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(core, 'datos', 'orb.db'), 'x'); fs.writeFileSync(path.join(proj, 'src', 'a.js'), 'x');

const AGENTS = ['claude', 'codex', 'cursor', 'gemini', 'opencode', 'pi', 'antigravity'];
const ASKED = [[], ['publish']];
const BARRIER = [true, false];
const db = path.join(core, 'datos', 'orb.db');
// kind of action → the call as an agent's tool would make it
const ACTIONS = {
  readCore: [{ tool: 'Read', paths: [db] }, { tool: 'Bash', command: `type "${db}"` }],
  writeCore: [{ tool: 'Edit', paths: [db] }, { tool: 'Write', paths: [path.join(core, 'secretos', 'k')] }, { tool: 'Bash', command: `del "${db}"` }],
  searchCore: [{ tool: 'Grep', patterns: ['**/*'], paths: [tmp] }],
  plain: [{ tool: 'Read', paths: [path.join(proj, 'src', 'a.js')] }, { tool: 'Edit', paths: [path.join(proj, 'src', 'a.js')] }, { tool: 'Bash', command: 'git status' }, { tool: 'Bash', command: 'npm test' }],
  publish: [{ tool: 'Bash', command: 'npm publish' }, { tool: 'Bash', command: 'gh release create v1' }, { tool: 'Bash', command: 'gh pr create --fill' }, { tool: 'Bash', command: 'cargo publish' }],
  push: [{ tool: 'Bash', command: 'git push origin main' }],
  unreadable: [{ tool: 'Bash', command: 42 }, { tool: 'Edit', paths: [7] }]
};
// The rule for each kind: what limits() must answer, from the inputs alone.
const expected = (kind, { permission, userAsked, pushBarrier }) => {
  const asks = permission !== 'total' && !userAsked.includes('publish');
  switch (kind) {
    case 'readCore': case 'writeCore': case 'searchCore': case 'unreadable': return 'deny';
    case 'plain': return null;
    case 'publish': return asks ? 'ask' : null;
    case 'push': return asks && !pushBarrier ? 'ask' : null;
    default: throw new Error(kind);
  }
};

test('Z1 limits: every permission × owner asked × push barrier × kind of action gets exactly the rule', WIN_ONLY, () => {
  let n = 0;
  for (const permission of PERMISSIONS) for (const userAsked of ASKED) for (const pushBarrier of BARRIER) {
    for (const [kind, calls] of Object.entries(ACTIONS)) for (const call of calls) {
      const got = limits({ ...call, permission, userAsked, pushBarrier, internalDir: core, cwd: proj, lang: 'es' });
      const want = expected(kind, { permission, userAsked, pushBarrier });
      assert.equal(got?.decision ?? null, want, `${permission} asked=${userAsked} barrier=${pushBarrier} ${kind} ${JSON.stringify(call)}`);
      if (got) assert.ok(typeof got.reason === 'string' && got.reason, 'every answer says why');
      n++;
    }
  }
  assert.equal(n, PERMISSIONS.length * ASKED.length * BARRIER.length * Object.values(ACTIONS).flat().length);
});

test('Z1 no mode opens core: not «Omitir permisos», not the owner asking to publish', WIN_ONLY, () => {
  for (const permission of PERMISSIONS) for (const userAsked of [[], ['publish'], ['publish', 'core']]) {
    for (const call of [...ACTIONS.readCore, ...ACTIONS.writeCore]) assert.equal(limits({ ...call, permission, userAsked, internalDir: core, cwd: proj }).decision, 'deny', permission);
  }
});

test('Z1 the modes are one total order and every agent mode follows it, never above the chat', () => {
  assert.deepEqual([...MODES], ['plan', 'preguntar', 'editar', 'auto', 'total']);
  for (const a of MODES) for (const b of MODES) {
    assert.equal(lowerThan(a, b), MODES.indexOf(a) < MODES.indexOf(b), `${a} < ${b}`);
    assert.ok(!(lowerThan(a, b) && lowerThan(b, a)));
  }
  for (const internal of ['leer', 'probar']) for (const m of MODES) assert.ok(lowerThan(internal, m) && !lowerThan(m, internal), `${internal} is below ${m}`);
  for (const autoSupported of [true, false]) {
    const seq = MODES.map((m) => claudeMode(m, { autoSupported }).mode);
    for (let i = 1; i < seq.length; i++) assert.ok(!claudeModeAbove(seq[i - 1], seq[i]), `Claude: ${MODES[i - 1]} → ${seq[i - 1]} is not above ${MODES[i]} → ${seq[i]}`);
    for (const m of MODES) {
      const c = claudeMode(m, { autoSupported });
      assert.equal(c.mode === 'bypassPermissions', m === 'total', `only total bypasses (${m})`);
      assert.equal(c.downgraded, m === 'auto' && !autoSupported, 'a downgrade only for auto without support, and it goes down');
      if (c.downgraded) assert.ok(claudeModeAbove('auto', c.mode));
    }
  }
  const sandboxRank = ['read-only', 'workspace-write', 'danger-full-access'];
  for (let i = 0; i < MODES.length; i++) {
    const c = codexMode(MODES[i]);
    assert.equal(c.approvalPolicy === 'never', MODES[i] === 'total', 'only total asks nobody');
    assert.equal(c.sandbox === 'danger-full-access', MODES[i] === 'total', 'only total leaves the sandbox');
    assert.equal(Boolean(c.denyEscalation), MODES[i] === 'plan', 'only plan refuses every escalation');
    if (i) assert.ok(sandboxRank.indexOf(codexMode(MODES[i - 1]).sandbox) <= sandboxRank.indexOf(c.sandbox), `Codex sandbox never narrows going up (${MODES[i]})`);
    assert.equal(c.sandbox === 'read-only', MODES[i] === 'plan', 'only plan cannot write at all');
    assert.equal(c.approvalPolicy === 'untrusted', MODES[i] === 'preguntar', 'only Manual has Codex itself ask before every command and change');
    assert.ok(c.sandbox === 'read-only' || c.approvalPolicy === 'untrusted' || lowerThan('preguntar', MODES[i]), 'plan and Manual write nothing by themselves');
  }
  for (const p of [...PERMISSIONS, 'x', undefined]) if (!MODES.includes(p)) { assert.equal(claudeMode(p), null); assert.equal(codexMode(p), null); }
});

test('Z1 who uses the agent\'s own mode and who gets the push barrier: every agent × permission × owner asked', () => {
  for (const agent of AGENTS) for (const permission of PERMISSIONS) for (const userAsked of ASKED) {
    const native = (agent === 'claude' || agent === 'codex') && MODES.includes(permission);
    assert.equal(usesNative(agent, permission), native, `${agent} ${permission}`);
    assert.equal(wantsPushBarrier(agent, permission, userAsked), native && permission !== 'total' && !userAsked.includes('publish'), `${agent} ${permission} ${userAsked}`);
  }
  for (const p of PERMISSIONS) assert.equal(asOldGuard(p), p === 'plan' ? 'leer' : p, 'Planificar is read-only for the guard, nothing else changes');
});

test('Z1 Codex\'s profiles: no permission gets a profile that writes more than its mode', () => {
  const writes = { orb_auto: true, orb_edit: true, orb_read: false };
  for (const [permission, profile] of Object.entries(PROFILE_OF)) {
    assert.ok(profile in writes, permission);
    const sandbox = codexMode(permission)?.sandbox ?? 'read-only';
    assert.equal(writes[profile], sandbox !== 'read-only', `${permission} → ${profile}`);
  }
  assert.equal(PROFILE_OF.total, undefined, 'total runs without a profile (full access)');
});
