// Claude's own permission modes (3.8.18) through the adapter, with a fake `query` in place of the SDK: the mode each
// permission starts in, Orb's fixed limits in a PreToolUse hook for the main thread and the subagents, the card for what the
// mode would ask, the plan, live changes of mode and model, the managed deny rules and the push barrier. «Solo lectura» and
// «Revisar y probar» keep the old guard.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLive } from '../src/agents/claude.mjs';
import { claudeDenyRules } from '../src/domain/security/claude-rules.mjs';
import { setGuardedRoots, setPersonalRoots, setAppRoots, defaultPersonalRoots } from '../src/domain/security/guard.mjs';

let base; let internal; let proj;
before(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-claude-modes-')));
  internal = path.join(base, 'Orb', 'core'); proj = path.join(base, 'Orb', 'multi', 'x');
  for (const d of ['datos', 'bitacora', 'skills', 'preparacion', path.join('copias', 'aisladas'), path.join('copias', 'fotos'), 'herramientas']) fs.mkdirSync(path.join(internal, d), { recursive: true });
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.writeFileSync(path.join(internal, 'datos', 'orb.db'), '');
});
after(() => { setGuardedRoots([]); setAppRoots([]); setPersonalRoots(defaultPersonalRoots()); try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* temp */ } });

// the SDK's query: records its options and the calls made to it, and answers each message with a result
function fakeSdk(script = []) {
  const state = { options: null, modes: [], models: [], closed: false };
  const sdkQuery = ({ prompt, options }) => {
    state.options = options;
    return {
      async *[Symbol.asyncIterator]() { for await (const _m of prompt) { for (const m of script) yield m; yield { type: 'result', subtype: 'success', result: 'ok', session_id: 's1' }; } },
      setPermissionMode: async (m) => { state.modes.push(m); }, setModel: async (m) => { state.models.push(m); }, interrupt: async () => {}, close() { state.closed = true; }
    };
  };
  return { state, sdkQuery };
}

async function session({ permission = 'auto', model, asked = ['publish'], script, mayBeTotal, cwd = proj } = {}) {
  const sdk = fakeSdk(script); const events = []; let userAsked = asked;
  const live = createLive({ exe: { cmd: 'unused' }, cwd, internalDir: internal, lang: 'es', permission, model, sdkQuery: sdk.sdkQuery, mayBeTotal, onEvent: (e) => events.push(e), userAsked: () => userAsked });
  await live.send({ text: 'hi' });
  const options = sdk.state.options;
  const hook = (tool_name, tool_input, extra = {}) => options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: extra.id ?? `t${Math.random()}`, ...extra }, undefined, {});
  const can = (tool, input, ctx = {}) => options.canUseTool(tool, input, { toolUseID: `c${Math.random()}`, ...ctx });
  const cards = () => events.filter((e) => e.type === 'approval').map((e) => e.request);
  const status = () => events.filter((e) => e.kind === 'status').map((e) => e.body);
  // answers the next card as soon as it shows
  const answerNext = (decision) => { const n = cards().length; return new Promise((resolve) => { const t = setInterval(() => { if (cards().length > n) { clearInterval(t); live.respond(cards().at(-1).id, decision); resolve(cards().at(-1)); } }, 2); }); };
  return { live, sdk: sdk.state, options, hook, can, cards, status, events, answerNext, setAsked: (a) => { userAsked = a; } };
}
const verdictOf = (r) => r?.hookSpecificOutput?.permissionDecision ?? null;
const coreDb = () => `cat "${path.join(internal, 'datos', 'orb.db')}"`;

test('each permission starts in Claude\'s own mode; only a chat that is or may become total may bypass', async () => {
  const want = { auto: 'auto', editar: 'acceptEdits', preguntar: 'default', plan: 'plan', total: 'bypassPermissions', leer: 'default', probar: 'default' };
  for (const [permission, mode] of Object.entries(want)) {
    const s = await session({ permission });
    assert.equal(s.options.permissionMode, mode, permission);
    assert.equal(Boolean(s.options.allowDangerouslySkipPermissions), permission === 'total', permission);
    assert.equal(s.options.settings.disableAllHooks, true, 'the project\'s own hooks stay off; the SDK\'s hook still runs');
    s.live.close();
  }
  const may = await session({ permission: 'editar', mayBeTotal: () => true });
  assert.equal(may.options.allowDangerouslySkipPermissions, true); may.live.close();
});

test('a model without the automatic mode runs «Aceptar ediciones», says so once, and follows the model live', async () => {
  const s = await session({ permission: 'auto', model: 'claude-haiku-4-5' });
  assert.equal(s.options.permissionMode, 'acceptEdits');
  assert.equal(s.status().filter((t) => /Automático/.test(t)).length, 1);
  await s.live.setModel('claude-sonnet-4-6'); assert.deepEqual(s.sdk.modes, ['auto']);
  await s.live.setModel('claude-haiku-4-5'); assert.deepEqual(s.sdk.modes, ['auto', 'acceptEdits']);
  assert.equal(s.status().filter((t) => /Automático/.test(t)).length, 1, 'said once per session');
  await s.live.setPermission('editar'); assert.deepEqual(s.sdk.modes, ['auto', 'acceptEdits'], 'already there');
  s.live.close();
});

test('the hook: limits deny, ask or pass, for the main thread and a subagent, in every native mode', async () => {
  for (const permission of ['auto', 'editar', 'preguntar', 'plan', 'total']) {
    for (const who of [{}, { agent_id: 'sub-1', agent_type: 'general-purpose' }]) {
      const label = `${permission} ${who.agent_id ? 'subagent' : 'main'}`;
      const s = await session({ permission, asked: [] });
      assert.equal(verdictOf(await s.hook('Bash', { command: coreDb() }, who)), 'deny', `${label}: core`);
      assert.deepEqual(await s.hook('Bash', { command: 'ls src' }, who), {}, `${label}: nothing to say`);
      assert.deepEqual(await s.hook('Read', { file_path: path.join(proj, 'src', 'a.js') }, who), {}, label);
      assert.equal(verdictOf(await s.hook('Read', { file_path: path.join(internal, 'datos', 'orb.db') }, who)), 'deny', `${label}: structured read of core`);
      assert.equal(s.cards().length, 0, `${label}: a denial opens no card`);
      if (permission === 'total') {
        assert.deepEqual(await s.hook('Bash', { command: 'gh pr create' }, who), {}, 'full access publishes without asking');
        assert.equal(s.cards().length, 0);
      } else {
        const asking = s.answerNext('allow'); const r = s.hook('Bash', { command: 'gh pr create' }, who);
        const card = await asking; assert.equal(card.tool, 'Bash'); assert.ok(card.reason);
        // «allow» would also skip the refusals of plan mode: there the mode is left to decide
        if (permission === 'plan') assert.deepEqual(await r, {}, label); else assert.equal(verdictOf(await r), 'allow', label);
        const refused = s.answerNext('deny'); const d = s.hook('Bash', { command: 'gh pr create' }, who);
        await refused; assert.equal(verdictOf(await d), 'deny', `${label}: the owner said no`);
      }
      s.live.close();
    }
  }
  const asked = await session({ permission: 'auto', asked: ['publish'] });
  assert.deepEqual(await asked.hook('Bash', { command: 'gh pr create' }), {}, 'the owner\'s own message asked to publish');
  asked.live.close();
});

test('the hook: a failure while deciding is a denial; the old modes leave it to the guard', async () => {
  const s = await session({ permission: 'auto' });
  const broken = new Proxy({}, { get() { throw new Error('boom'); } });
  assert.equal(verdictOf(await s.hook('Bash', broken)), 'deny');
  assert.equal(verdictOf(await s.hook('Bash', { command: 42 })), 'deny', 'a command of the wrong type');
  s.live.close();
  for (const permission of ['leer', 'probar']) {
    const old = await session({ permission });
    assert.deepEqual(await old.hook('Bash', { command: coreDb() }), {}, permission);
    old.live.close();
  }
});

test('a call the hook already asked about is not asked again by canUseTool', async () => {
  const s = await session({ permission: 'preguntar', asked: [] });
  const asking = s.answerNext('allow'); const r = s.hook('Bash', { command: 'gh pr create' }, { id: 'same-call' }); await asking; await r;
  const again = await s.can('Bash', { command: 'gh pr create' }, { toolUseID: 'same-call' });
  assert.equal(again.behavior, 'allow'); assert.equal(s.cards().length, 1, 'one card for one call');
  const other = s.answerNext('deny'); const second = s.can('Bash', { command: 'gh pr create' }, { toolUseID: 'same-call' });
  await other; assert.equal((await second).behavior, 'deny', 'the answer was used once');
  s.live.close();
});

test('canUseTool in the native modes: a card for what the mode asks, no guard verdict, total never asks', async () => {
  for (const permission of ['auto', 'editar', 'preguntar']) {
    const s = await session({ permission });
    const asking = s.answerNext('allow'); const r = s.can('Bash', { command: 'npm install left-pad', description: 'Install a package' });
    const card = await asking; assert.equal(card.tool, 'Bash'); assert.match(card.title, /npm install/); assert.equal(card.summary, 'Install a package'); assert.ok(card.reason);
    assert.equal((await r).behavior, 'allow');
    const no = s.answerNext('deny'); const d = s.can('Write', { file_path: path.join(proj, 'a.txt'), content: 'x' });
    await no; const denied = await d; assert.equal(denied.behavior, 'deny'); assert.match(denied.message, /no lo ha permitido/);
    const sticky = s.answerNext('always'); const a = s.can('Bash', { command: 'make' }, { suggestions: [{ type: 'addRules' }] });
    await sticky; assert.deepEqual((await a).updatedPermissions, [{ type: 'addRules' }]);
    // the limits still hold when the hook was not there
    assert.equal((await s.can('Bash', { command: coreDb() })).behavior, 'deny', `${permission}: core`);
    // Orb's own tools never ask
    const n = s.cards().length;
    assert.equal((await s.can('mcp__orb__orb_notify', {})).behavior, 'allow'); assert.equal(s.cards().length, n);
    s.live.close();
  }
  const total = await session({ permission: 'total' });
  assert.equal((await total.can('Bash', { command: 'npm install' })).behavior, 'allow');
  assert.equal((await total.can('Bash', { command: coreDb() })).behavior, 'deny');
  assert.equal(total.cards().length, 0);
  total.live.close();
});

test('questions to the owner and the plan: as before, and only the owner approves a plan', async () => {
  for (const [permission, question] of [['auto', 'allow'], ['editar', 'allow'], ['total', 'allow'], ['plan', 'deny']]) {
    const s = await session({ permission });
    assert.equal((await s.can('AskUserQuestion', { questions: [] })).behavior, question, permission);
    assert.equal(s.cards().length, 0, `${permission}: no card`);
    s.live.close();
  }
  const ask = await session({ permission: 'preguntar' });
  const asking = ask.answerNext('allow'); const q = ask.can('AskUserQuestion', { questions: [] }); await asking;
  assert.equal((await q).behavior, 'allow'); ask.live.close();
  // outside plan mode ExitPlanMode is nothing
  const edit = await session({ permission: 'editar' });
  assert.equal((await edit.can('ExitPlanMode', { plan: 'x' })).behavior, 'allow'); assert.equal(edit.cards().length, 0); edit.live.close();
  // in plan mode: no writing, a card for the plan, and then «Manual» (never the mode above the chat's)
  const plan = await session({ permission: 'plan' });
  const w = await plan.can('Write', { file_path: path.join(proj, 'a.txt'), content: 'x' });
  assert.equal(w.behavior, 'deny'); assert.match(w.message, /solo lectura/); assert.equal(plan.cards().length, 0, 'plan never writes, and never asks to');
  assert.equal((await plan.can('Edit', { file_path: path.join(proj, 'a.txt') })).behavior, 'deny');
  const refused = plan.answerNext('deny'); const no = plan.can('ExitPlanMode', { plan: 'x' }); await refused;
  assert.equal((await no).behavior, 'deny'); assert.equal((await plan.can('Write', { file_path: 'a' })).behavior, 'deny', 'still planning');
  const approved = plan.answerNext('allow'); const yes = plan.can('ExitPlanMode', { plan: 'x' }); const card = await approved;
  assert.match(card.reason, /Manual/);
  const result = await yes;
  assert.deepEqual(result.updatedPermissions, [{ type: 'setMode', mode: 'default', destination: 'session' }]);
  const after = plan.answerNext('deny'); const next = plan.can('Write', { file_path: path.join(proj, 'a.txt') }); await after;
  assert.equal((await next).behavior, 'deny'); assert.match((await next).message, /no lo ha permitido/, 'now «Manual»: the owner decides each write');
  assert.equal(plan.cards().length, 3);
  plan.live.close();
});

test('live changes: a mode follows the chat; «total» needs a process started for it', async () => {
  const s = await session({ permission: 'editar' });
  await s.live.setPermission('preguntar'); await s.live.setPermission('plan'); await s.live.setPermission('auto');
  assert.deepEqual(s.sdk.modes, ['default', 'plan', 'auto']);
  assert.equal(s.live.needsRestart(), false);
  await s.live.setPermission('total');
  assert.deepEqual(s.sdk.modes, ['default', 'plan', 'auto'], 'the SDK would refuse a bypass nobody allowed at start');
  assert.equal(s.live.needsRestart(), true, 'the engine starts it again (the conversation resumes)');
  s.live.close();
  const ready = await session({ permission: 'editar', mayBeTotal: () => true });
  await ready.live.setPermission('total'); await ready.live.setPermission('auto');
  assert.deepEqual(ready.sdk.modes, ['bypassPermissions', 'auto']); assert.equal(ready.live.needsRestart(), false);
  ready.live.close();
  const total = await session({ permission: 'total' });
  await total.live.setPermission('editar'); assert.deepEqual(total.sdk.modes, ['acceptEdits']); total.live.close();
});

test('«Solo lectura» and «Revisar y probar» are exactly the old guard', async () => {
  const leer = await session({ permission: 'leer' });
  assert.deepEqual(leer.options.disallowedTools.filter((t) => ['Bash', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit'].includes(t)).sort(), ['Bash', 'Edit', 'MultiEdit', 'NotebookEdit', 'Write']);
  assert.equal((await leer.can('Read', { file_path: path.join(proj, 'src', 'a.js') })).behavior, 'allow');
  assert.equal((await leer.can('Write', { file_path: path.join(proj, 'a.txt') })).behavior, 'deny');
  assert.equal((await leer.can('AskUserQuestion', {})).behavior, 'deny');
  assert.equal((await leer.can('Read', { file_path: path.join(internal, 'datos', 'orb.db') })).behavior, 'deny');
  assert.equal(leer.cards().length, 0);
  leer.live.close();
  const probar = await session({ permission: 'probar' });
  assert.ok(!probar.options.disallowedTools.includes('Bash') && probar.options.disallowedTools.includes('Write'));
  assert.equal((await probar.can('Bash', { command: 'ls src' })).behavior, 'allow');
  assert.equal((await probar.can('Write', { file_path: path.join(proj, 'a.txt') })).behavior, 'deny');
  probar.live.close();
  // tools «Solo lectura» took away come back only with a new process
  const back = await session({ permission: 'leer' }); await back.live.setPermission('auto'); assert.equal(back.live.needsRestart(), true); back.live.close();
});

test('the managed rules close core, the guarded copies and the credential folders to Claude\'s own file tools', async () => {
  const guarded = path.join(base, 'copias-fuera'); const secret = path.join(base, 'home', '.ssh'); const app = path.join(base, 'apps', 'Orb');
  setGuardedRoots([guarded]); setPersonalRoots([secret]); setAppRoots([app]);
  try {
    const form = (p) => `//${p[0].toLowerCase()}${p.slice(2).replace(/\\/g, '/')}`;
    const s = await session({ permission: 'auto' });
    const { allowManagedPermissionRulesOnly, permissions } = s.options.managedSettings;
    assert.equal(allowManagedPermissionRulesOnly, true);
    assert.deepEqual(permissions.allow, ['mcp__orb__*']);
    const deny = permissions.deny; const has = (tool, p) => deny.includes(`${tool}(${form(p)}/**)`) && deny.includes(`${tool}(${form(p)})`);
    for (const closed of [path.join(internal, 'datos'), guarded, secret]) { assert.ok(has('Read', closed), `Read ${closed}`); assert.ok(has('Edit', closed), `Edit ${closed}`); }
    for (const logs of [path.join(internal, 'bitacora'), path.join(internal, 'skills')]) { assert.ok(has('Edit', logs)); assert.ok(!has('Read', logs), 'logs and skills may be read'); }
    assert.ok(has('Edit', app) && !has('Read', app), 'the install folder is closed to writing only');
    assert.ok(has('Read', path.join(internal, 'copias', 'fotos')));
    for (const open of [path.join(internal, 'preparacion'), path.join(internal, 'copias', 'aisladas'), path.join(internal, 'herramientas'), proj]) assert.ok(!deny.some((r) => r.includes(form(open) + ')') || r.includes(form(open) + '/**)')), `${open} stays open`);
    assert.ok(deny.some((r) => r.startsWith('Edit(') && r.includes('/herramientas/adb')), 'Orb\'s own adb is not written by an agent');
    assert.ok(!deny.some((r) => r.startsWith('Read(') && r.includes('/herramientas/adb')));
    assert.deepEqual(claudeDenyRules(internal), deny, 'the same on every start');
    s.live.close();
  } finally { setGuardedRoots([]); setAppRoots([]); setPersonalRoots(defaultPersonalRoots()); }
});

test('the push barrier: in the environment unless the owner asked to publish or the chat is total', async () => {
  const s = await session({ permission: 'auto', asked: [] });
  assert.equal(s.options.env.GIT_CONFIG_KEY_0, 'url.orb-blocked://.pushInsteadOf'); assert.equal(s.options.env.GIT_CONFIG_COUNT, '1');
  assert.equal(s.status().filter((t) => /git push/.test(t)).length, 0, 'a plain folder says nothing');
  assert.equal(s.live.needsRestart(), false);
  s.setAsked(['publish']);
  assert.equal(s.live.needsRestart(), true, 'the next turn publishes: the engine starts the process again without the barrier');
  s.live.close();
  const publishes = await session({ permission: 'auto', asked: ['publish'] });
  assert.equal(publishes.options.env.GIT_CONFIG_COUNT, undefined);
  publishes.setAsked([]); assert.equal(publishes.live.needsRestart(), true, 'and with it again afterwards');
  publishes.live.close();
  const total = await session({ permission: 'total', asked: [] });
  assert.equal(total.options.env.GIT_CONFIG_COUNT, undefined, 'full access');
  total.live.close();
  // a folder git cannot read: said once, the question before publishing stays
  const broken = await session({ permission: 'auto', asked: [], cwd: path.join(base, 'does-not-exist') });
  assert.equal(broken.options.env.GIT_CONFIG_COUNT, undefined);
  assert.equal(broken.status().filter((t) => /freno de «git push»/.test(t)).length, 1);
  assert.equal(broken.live.needsRestart(), false, 'a failure is not retried every turn');
  broken.live.close();
  const old = await session({ permission: 'leer', asked: [] });
  assert.equal(old.options.env.GIT_CONFIG_COUNT, undefined, 'the old guard stops pushes itself'); old.live.close();
});

test('what Claude\'s classifier refuses is one quiet line, with nothing to approve', async () => {
  const script = [
    { type: 'assistant', session_id: 's1', message: { content: [{ type: 'tool_use', id: 'tu1', name: 'Bash', input: { command: 'rm -rf build' } }] } },
    { type: 'system', subtype: 'permission_denied', session_id: 's1', tool_name: 'Bash', tool_use_id: 'tu1', decision_reason_type: 'classifier', decision_reason: 'not asked for', message: 'blocked' }
  ];
  const s = await session({ permission: 'auto', script });
  const line = s.status().find((t) => /no permitió/.test(t));
  assert.ok(line && /rm -rf build/.test(line) && /not asked for/.test(line), line);
  assert.equal(s.cards().length, 0);
  s.live.close();
});
