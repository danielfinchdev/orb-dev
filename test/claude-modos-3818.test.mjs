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
import { wantsPushBarrier } from '../src/domain/security/native-modes.mjs';
import { setGuardedRoots, setPersonalRoots, setAppRoots, defaultPersonalRoots } from '../src/domain/security/guard.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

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
// script: the messages before the result, or 'hold' for a turn that goes on until the process is closed
function fakeSdk(script = []) {
  // gate: holds each setPermissionMode / setModel until released; failing: makes them throw
  const state = { options: null, modes: [], models: [], closed: false, interrupted: 0, gate: null, failing: false, end: null };
  const hold = async () => { if (state.gate) await state.gate; if (state.failing) throw new Error('refused'); };
  const sdkQuery = ({ prompt, options }) => {
    state.options = options;
    return {
      async *[Symbol.asyncIterator]() {
        for await (const _m of prompt) {
          if (script === 'hold') { await new Promise((r) => { state.end = r; }); return; }
          for (const m of script) yield m; yield { type: 'result', subtype: 'success', result: 'ok', session_id: 's1' };
        }
      },
      setPermissionMode: async (m) => { await hold(); state.modes.push(m); }, setModel: async (m) => { await hold(); state.models.push(m); }, interrupt: async () => { state.interrupted++; }, close() { state.closed = true; state.end?.(); }
    };
  };
  return { state, sdkQuery };
}

// The engine starts a process for one permission and one answer to «does git's push barrier go in»: the same here.
async function session({ permission = 'auto', model, asked = ['publish'], script, cwd = proj, before } = {}) {
  const sdk = fakeSdk(script); const events = [];
  const live = createLive({ exe: { cmd: 'unused' }, cwd, internalDir: internal, lang: 'es', permission, model, sdkQuery: sdk.sdkQuery, onEvent: (e) => events.push(e), userAsked: () => asked, pushBarrier: wantsPushBarrier('claude', permission, asked) });
  const sending = live.send({ text: 'hi' });
  await before?.(live, sdk.state);
  if (script === 'hold') { sending.catch(() => {}); while (!sdk.state.options) await new Promise((r) => setTimeout(r, 5)); } else await sending;
  const options = sdk.state.options;
  const hook = (tool_name, tool_input, extra = {}) => options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name, tool_input, tool_use_id: extra.id ?? `t${Math.random()}`, ...extra }, undefined, { signal: extra.signal });
  const can = (tool, input, ctx = {}) => options.canUseTool(tool, input, { toolUseID: `c${Math.random()}`, ...ctx });
  const cards = () => events.filter((e) => e.type === 'approval').map((e) => e.request);
  const status = () => events.filter((e) => e.kind === 'status').map((e) => e.body);
  // answers the next card as soon as it shows
  const answerNext = (decision) => { const n = cards().length; return new Promise((resolve) => { const t = setInterval(() => { if (cards().length > n) { clearInterval(t); live.respond(cards().at(-1).id, decision); resolve(cards().at(-1)); } }, 2); }); };
  return { live, sdk: sdk.state, options, hook, can, cards, status, events, answerNext };
}
const verdictOf = (r) => r?.hookSpecificOutput?.permissionDecision ?? null;
const coreDb = () => `cat "${path.join(internal, 'datos', 'orb.db')}"`;

test('each permission starts in Claude\'s own mode; only a total chat may bypass', async () => {
  const want = { auto: 'auto', editar: 'acceptEdits', preguntar: 'default', plan: 'plan', total: 'bypassPermissions', leer: 'default', probar: 'default' };
  for (const [permission, mode] of Object.entries(want)) {
    const s = await session({ permission });
    assert.equal(s.options.permissionMode, mode, permission);
    assert.equal(Boolean(s.options.allowDangerouslySkipPermissions), permission === 'total', permission);
    assert.equal(s.options.settings.disableAllHooks, permission !== 'total', 'the project\'s own hooks stay off (but for a total chat); the SDK\'s hook still runs');
    s.live.close();
  }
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

test('the hook: limits deny, ask or pass, for the main thread and a subagent, in every native mode', WIN_ONLY, async () => {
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
        assert.equal(card.once, true, `${label}: a fixed limit asks every time, so the card offers no «always»`);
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

test('the hook: a step that runs in a permission mode above the chat\'s is refused (a subagent with a mode of its own)', async () => {
  const s = await session({ permission: 'preguntar' });
  const ls = { command: 'ls' };
  assert.deepEqual(await s.hook('Bash', ls, { permission_mode: 'default' }), {});
  assert.deepEqual(await s.hook('Bash', ls, { permission_mode: 'plan' }), {}, 'a lower one is the mode\'s own business');
  for (const permission_mode of ['acceptEdits', 'auto', 'bypassPermissions']) {
    const r = await s.hook('Edit', { file_path: 'a.txt' }, { permission_mode });
    assert.equal(verdictOf(r), 'deny', permission_mode); assert.match(r.hookSpecificOutput.permissionDecisionReason, /por encima del de este chat/);
  }
  assert.deepEqual(await s.hook('Bash', ls, { permission_mode: 'something-new' }), {}, 'a mode this code does not know is not judged');
  s.live.close();
  const auto = await session({ permission: 'auto' });
  assert.deepEqual(await auto.hook('Bash', ls, { permission_mode: 'acceptEdits' }), {});
  assert.equal(verdictOf(await auto.hook('Bash', ls, { permission_mode: 'bypassPermissions' })), 'deny');
  auto.live.close();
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

test('canUseTool in the native modes: a card for what the mode asks, no guard verdict, total never asks', WIN_ONLY, async () => {
  for (const permission of ['auto', 'editar', 'preguntar']) {
    const s = await session({ permission });
    const asking = s.answerNext('allow'); const r = s.can('Bash', { command: 'npm install left-pad', description: 'Install a package' });
    const card = await asking; assert.equal(card.tool, 'Bash'); assert.match(card.title, /npm install/); assert.equal(card.summary, 'Install a package'); assert.ok(card.reason);
    assert.equal((await r).behavior, 'allow');
    const no = s.answerNext('deny'); const d = s.can('Write', { file_path: path.join(proj, 'a.txt'), content: 'x' });
    await no; const denied = await d; assert.equal(denied.behavior, 'deny'); assert.match(denied.message, /no lo ha permitido/);
    const sticky = s.answerNext('always'); const a = s.can('Bash', { command: 'make' }, { suggestions: [{ type: 'addRules' }] });
    await sticky; assert.deepEqual((await a).updatedPermissions, [{ type: 'addRules', destination: 'session' }]);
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

test('questions to the owner and the plan: a question changes nothing, and only the owner approves a plan', WIN_ONLY, async () => {
  // asking the owner is no action: every mode may, «Planificar» too
  for (const permission of ['auto', 'editar', 'preguntar', 'total', 'plan']) {
    const s = await session({ permission });
    assert.equal((await s.can('AskUserQuestion', { questions: [] })).behavior, 'allow', permission);
    assert.equal(s.cards().length, 0, `${permission}: no card`);
    s.live.close();
  }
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

test('while a turn runs the mode follows the chat; a process not started for «total» never bypasses', WIN_ONLY, async () => {
  const s = await session({ permission: 'editar' });
  await s.live.setPermission('preguntar'); await s.live.setPermission('plan'); await s.live.setPermission('auto');
  assert.deepEqual(s.sdk.modes, ['default', 'plan', 'auto']);
  assert.equal(s.options.allowDangerouslySkipPermissions, undefined);
  await s.live.setPermission('total');
  assert.deepEqual(s.sdk.modes, ['default', 'plan', 'auto'], 'it stays where it was: the engine starts a process for «total» on the next turn');
  assert.equal(s.live.needsRestart(), false);
  s.live.close();
  const total = await session({ permission: 'total' });
  assert.equal(total.options.allowDangerouslySkipPermissions, true);
  await total.live.setPermission('editar'); await total.live.setPermission('total'); await total.live.setPermission('auto');
  assert.deepEqual(total.sdk.modes, ['acceptEdits', 'bypassPermissions', 'auto']);
  total.live.close();
});

test('«always» keeps rules for this process only and never moves Claude to another mode', WIN_ONLY, async () => {
  const setMode = { type: 'setMode', mode: 'acceptEdits', destination: 'session' }; const rules = { type: 'addRules', rules: [{ toolName: 'Bash' }], destination: 'localSettings' };
  const kept = [{ ...rules, destination: 'session' }];
  for (const permission of ['preguntar', 'editar', 'auto']) {
    const s = await session({ permission });
    const a = s.answerNext('always'); const mixed = s.can('Bash', { command: 'make' }, { suggestions: [setMode, rules] }); await a;
    assert.deepEqual((await mixed).updatedPermissions, kept, permission);
    const b = s.answerNext('always'); const only = s.can('Bash', { command: 'make' }, { suggestions: [setMode] }); await b;
    const result = await only; assert.equal(result.behavior, 'allow'); assert.equal(result.updatedPermissions, undefined, permission);
    s.live.close();
  }
  // the old guard's «always» too
  const old = await session({ permission: 'probar' });
  const c = old.answerNext('always'); const r = old.can('Bash', { command: 'rm -rf build' }, { suggestions: [setMode, rules] }); await c;
  assert.deepEqual((await r).updatedPermissions, kept); old.live.close();
});

test('what Claude itself reports is the mode it has: above the chat\'s it is put back, below it is left', WIN_ONLY, async () => {
  const drift = await session({ permission: 'preguntar', script: [{ type: 'system', subtype: 'status', status: null, permissionMode: 'acceptEdits', session_id: 's1' }] });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(drift.sdk.modes, ['default']);
  drift.live.close();
  const same = await session({ permission: 'plan', script: [{ type: 'system', subtype: 'init', permissionMode: 'plan', session_id: 's1' }] });
  await new Promise((r) => setTimeout(r, 20)); assert.deepEqual(same.sdk.modes, []); same.live.close();
  // Claude entered a plan by itself: Orb does not pull it out
  const planning = await session({ permission: 'auto', script: [{ type: 'system', subtype: 'status', status: null, permissionMode: 'plan', session_id: 's1' }] });
  await new Promise((r) => setTimeout(r, 20)); assert.deepEqual(planning.sdk.modes, []); planning.live.close();
});

test('changes of mode and model that overlap end in what the chat has now', WIN_ONLY, async () => {
  const s = await session({ permission: 'total' });
  let release; s.sdk.gate = new Promise((r) => { release = r; });
  const down = s.live.setPermission('editar'); const up = s.live.setPermission('total');
  release(); await Promise.all([down, up]);
  assert.deepEqual(s.sdk.modes, [], 'down and back up before anything was sent: the process never left the mode');
  // a change already on its way when the next ones come: they are read when their turn comes, so the last one wins
  await s.live.setPermission('auto');
  s.sdk.gate = new Promise((r) => { release = r; });
  const a = s.live.setPermission('plan'); await new Promise((r) => setTimeout(r, 5));
  const b = s.live.setPermission('editar'); const c = s.live.setPermission('preguntar');
  release(); await Promise.all([a, b, c]);
  assert.deepEqual(s.sdk.modes, ['auto', 'plan', 'default']); assert.equal(s.live.needsRestart(), false);
  s.live.close();
  const m = await session({ permission: 'auto', model: 'claude-sonnet-4-6' });
  m.sdk.gate = new Promise((r) => { release = r; });
  const low = m.live.setModel('claude-haiku-4-5'); const high = m.live.setModel('claude-sonnet-4-6');
  release(); await Promise.all([low, high]);
  assert.equal(m.sdk.models.at(-1), 'claude-sonnet-4-6'); assert.ok(!m.sdk.modes.length || m.sdk.modes.at(-1) === 'auto', 'it ends in the mode of the model it has');
  m.live.close();
});

test('the hook waits for a change of mode that is on its way', WIN_ONLY, async () => {
  const s = await session({ permission: 'auto' });
  let release; s.sdk.gate = new Promise((r) => { release = r; });
  const lowering = s.live.setPermission('plan');
  let judged = false; const call = s.hook('Bash', { command: 'ls src' }).then((r) => { judged = true; return r; });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(judged, false, 'no call goes on while the process may still be in the old mode');
  release(); await lowering;
  assert.deepEqual(await call, {}); assert.deepEqual(s.sdk.modes, ['plan']);
  s.live.close();
});

test('a change while the process is starting is followed as soon as it runs', WIN_ONLY, async () => {
  const mode = await session({ permission: 'auto', asked: [], before: async (live) => { await live.setPermission('plan'); } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(mode.options.permissionMode, 'auto'); assert.deepEqual(mode.sdk.modes, ['plan']);
  mode.live.close();
  const total = await session({ permission: 'editar', asked: [], before: async (live) => { await live.setPermission('total'); } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(total.options.allowDangerouslySkipPermissions, undefined); assert.deepEqual(total.sdk.modes, []);
  assert.equal(total.options.env.GIT_CONFIG_COUNT, '1', 'the barrier it was started with stays');
  total.live.close();
});

test('what the process cannot follow: a lower mode stops the turn, a higher one waits for the next', WIN_ONLY, async () => {
  // the old guard's read-only takes tools away at start: a process of the modes cannot become it
  const s = await session({ permission: 'auto', script: 'hold' });
  await s.live.setPermission('leer');
  assert.equal(s.sdk.interrupted, 1); assert.equal(s.status().filter((t) => /modo más restrictivo/.test(t)).length, 1);
  s.live.close();
  // and the other way round nothing is given back in the middle of a turn
  const old = await session({ permission: 'leer', script: 'hold' });
  await old.live.setPermission('auto');
  assert.equal(old.sdk.interrupted, 0); assert.deepEqual(old.sdk.modes, []);
  assert.equal((await old.can('Write', { file_path: path.join(internal, 'datos', 'orb.db') })).behavior, 'deny', 'the guard still judges');
  old.live.close();
});

test('a lower mode that cannot be set stops the turn and the process serves no other; a refused rise changes nothing', WIN_ONLY, async () => {
  const low = await session({ permission: 'auto' });
  low.sdk.failing = true;
  await low.live.setPermission('preguntar');
  assert.equal(low.sdk.interrupted, 1); assert.equal(low.live.needsRestart(), true);
  assert.equal(verdictOf(await low.hook('Bash', { command: 'ls src' })), 'deny', 'nothing runs in a process above the chat\'s mode');
  low.live.close();
  const up = await session({ permission: 'preguntar' });
  up.sdk.failing = true;
  await up.live.setPermission('auto');
  assert.equal(up.sdk.interrupted, 0); assert.equal(up.live.needsRestart(), false);
  assert.deepEqual(await up.hook('Bash', { command: 'ls src' }), {});
  up.live.close();
});

test('an approved plan: the chat moves to «Manual» and the engine is told', WIN_ONLY, async () => {
  const plan = await session({ permission: 'plan' });
  const approved = plan.answerNext('allow'); const yes = plan.can('ExitPlanMode', { plan: 'x' }); await approved; await yes;
  assert.deepEqual(plan.events.filter((e) => e.type === 'permission').map((e) => [e.permission, e.reason]), [['preguntar', 'plan-approved']]);
  await plan.live.setPermission('preguntar'); assert.deepEqual(plan.sdk.modes, [], 'the process is already there');
  await plan.live.setPermission('plan'); assert.deepEqual(plan.sdk.modes, ['plan'], 'a new decision of the owner');
  plan.live.close();
  // a plan Claude entered by itself in another mode goes back to the chat's own mode, and the chat does not change
  const edit = await session({ permission: 'editar', script: [{ type: 'system', subtype: 'status', status: null, permissionMode: 'plan', session_id: 's1' }] });
  await new Promise((r) => setTimeout(r, 20));
  const ok = edit.answerNext('allow'); const out = edit.can('ExitPlanMode', { plan: 'x' }); const asked = await ok;
  assert.match(asked.reason, /Aceptar ediciones/, 'the card says the mode it goes on in, not «Manual»'); assert.doesNotMatch(asked.reason, /Manual/);
  assert.deepEqual((await out).updatedPermissions, [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }]);
  assert.equal(edit.events.filter((e) => e.type === 'permission').length, 0);
  edit.live.close();
});

test('in plan mode a call the owner answered in the hook is not asked again, for that call and that input only', WIN_ONLY, async () => {
  const s = await session({ permission: 'plan', asked: [] });
  const input = { command: 'gh pr create' };
  const a = s.answerNext('allow'); const first = s.hook('Bash', input, { id: 'call-1' }); await a;
  assert.deepEqual(await first, {}, 'the mode is left to decide');
  assert.equal((await s.can('Bash', input, { toolUseID: 'call-1' })).behavior, 'allow'); assert.equal(s.cards().length, 1, 'one card for one call');
  const b = s.answerNext('deny'); const second = s.can('Bash', input, { toolUseID: 'call-1' }); await b;
  assert.equal((await second).behavior, 'deny', 'the answer was used once');
  // the same call id with other input is another call
  const c = s.answerNext('allow'); const again = s.hook('Bash', input, { id: 'call-2' }); await c; await again;
  const d = s.answerNext('deny'); const other = s.can('Bash', { command: 'gh pr create --web' }, { toolUseID: 'call-2' }); await d;
  assert.equal((await other).behavior, 'deny');
  s.live.close();
  // outside plan mode the hook's «allow» is the answer: nothing is kept
  const manual = await session({ permission: 'preguntar', asked: [] });
  const e = manual.answerNext('allow'); const r = manual.hook('Bash', input, { id: 'call-3' }); await e;
  assert.equal(verdictOf(await r), 'allow');
  manual.live.close();
});

test('the hook gives up when the agent does, and before the SDK\'s own 24 hours', WIN_ONLY, async (t) => {
  const s = await session({ permission: 'preguntar', asked: [] });
  const ac = new AbortController();
  const waiting = s.hook('Bash', { command: 'gh pr create' }, { id: 'a1', signal: ac.signal });
  await new Promise((r) => setTimeout(r, 10)); assert.equal(s.cards().length, 1);
  ac.abort();
  assert.equal(verdictOf(await waiting), 'deny');
  assert.equal(s.events.filter((e) => e.type === 'approval_done').length, 1, 'the card is closed');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const slow = s.hook('Bash', { command: 'gh pr create' }, { id: 'a2' });
  await Promise.resolve(); await Promise.resolve();
  t.mock.timers.tick(23 * 3600 * 1000 + 1000);
  assert.equal(verdictOf(await slow), 'deny');
  t.mock.timers.reset();
  s.live.close();
});

test('tools whose input names a file or folder under other keys reach the limits too', WIN_ONLY, async () => {
  const s = await session({ permission: 'editar' });
  const db = path.join(internal, 'datos', 'orb.db');
  for (const input of [{ filePath: db, operation: 'hover' }, { file: db }, { directory: path.join(internal, 'datos') }, { notebook_path: db }]) {
    assert.equal(verdictOf(await s.hook('LSP', input)), 'deny', JSON.stringify(Object.keys(input)));
  }
  assert.deepEqual(await s.hook('LSP', { filePath: path.join(proj, 'src', 'a.js') }), {});
  s.live.close();
});

test('the push barrier that is not really there is not pretended: git push asks', WIN_ONLY, async () => {
  const push = { command: 'git push origin main' };
  const withBarrier = await session({ permission: 'auto', asked: [] });
  assert.deepEqual(await withBarrier.hook('Bash', push), {}, 'the environment stops it');
  withBarrier.live.close();
  // git could not make it: publishing asks (as the notice says)
  const broken = await session({ permission: 'auto', asked: [], cwd: path.join(base, 'does-not-exist') });
  assert.equal(broken.options.env.GIT_CONFIG_COUNT, undefined);
  const a = broken.answerNext('deny'); const r = broken.hook('Bash', push); const card = await a;
  assert.match(card.reason, /git push/); assert.equal(verdictOf(await r), 'deny');
  broken.live.close();
  // a chat that was total started without it: lowering the mode must not leave pushes free until the next turn
  const total = await session({ permission: 'total', asked: [] });
  await total.live.setPermission('editar');
  const b = total.answerNext('deny'); const t = total.hook('Bash', push); await b;
  assert.equal(verdictOf(await t), 'deny');
  total.live.close();
  // the owner's message asked to publish: no barrier and no question
  const asked = await session({ permission: 'auto', asked: ['publish'] });
  assert.equal(asked.options.env.GIT_CONFIG_COUNT, undefined); assert.deepEqual(await asked.hook('Bash', push), {}); assert.equal(asked.cards().length, 0);
  asked.live.close();
});

test('«Solo lectura» and «Revisar y probar» are exactly the old guard', WIN_ONLY, async () => {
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
});

test('the managed rules close core, the guarded copies and the credential folders to Claude\'s own file tools', WIN_ONLY, async () => {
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

test('a closed folder named with brackets is denied by a rule whose pattern matches it, not only by a character class', WIN_ONLY, () => {
  const odd = path.join(base, 'copias [2]'); const plain = path.join(base, 'copias-llanas');
  setGuardedRoots([odd, plain]);
  try {
    const deny = claudeDenyRules(internal);
    const raw = `//${odd[0].toLowerCase()}${odd.slice(2).replace(/\\/g, '/')}`;
    for (const tool of ['Read', 'Edit']) {
      assert.ok(deny.includes(`${tool}(${raw})`) && deny.includes(`${tool}(${raw}/**)`), 'the plain form stays');
      const wild = raw.replace(/[[\]]/g, '?');
      assert.ok(deny.includes(`${tool}(${wild})`) && deny.includes(`${tool}(${wild}/**)`), 'and one that matches the real name');
    }
    assert.equal(deny.filter((r) => r.includes('copias-llanas')).length, 4, 'a name without brackets gets no extra rule');
  } finally { setGuardedRoots([]); }
});

test('the push barrier: in the environment unless the owner asked to publish or the chat is total', WIN_ONLY, async () => {
  const s = await session({ permission: 'auto', asked: [] });
  assert.equal(s.options.env.GIT_CONFIG_KEY_0, 'url.orb-blocked://.pushInsteadOf'); assert.equal(s.options.env.GIT_CONFIG_COUNT, '1');
  assert.equal(s.status().filter((t) => /git push/.test(t)).length, 0, 'a plain folder says nothing');
  s.live.close();
  const publishes = await session({ permission: 'auto', asked: ['publish'] });
  assert.equal(publishes.options.env.GIT_CONFIG_COUNT, undefined);
  publishes.live.close();
  const total = await session({ permission: 'total', asked: [] });
  assert.equal(total.options.env.GIT_CONFIG_COUNT, undefined, 'full access');
  total.live.close();
  // a folder git cannot read: said once, the question before publishing stays
  const broken = await session({ permission: 'auto', asked: [], cwd: path.join(base, 'does-not-exist') });
  assert.equal(broken.options.env.GIT_CONFIG_COUNT, undefined);
  assert.equal(broken.status().filter((t) => /freno de «git push»/.test(t)).length, 1);
  broken.live.close();
  const old = await session({ permission: 'leer', asked: [] });
  assert.equal(old.options.env.GIT_CONFIG_COUNT, undefined, 'the old guard stops pushes itself'); old.live.close();
});

test('what Claude\'s classifier refuses is one quiet line, with nothing to approve', WIN_ONLY, async () => {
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
