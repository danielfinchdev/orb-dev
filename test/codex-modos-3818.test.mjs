// 3.8.18: Codex runs in the five modes through its own approval policy, reviewer and a permissions profile, with Orb's fixed
// limits in a hook on every tool. A fake app-server stands in for Codex (test/fixtures/fake-codex-app.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fake } from './helpers.mjs';
import { createLive, modeSettings, policy } from '../src/agents/codex.mjs';
import { profileArgs, tomlString, profilePath, envArgs, deniable } from '../src/agents/codex-profile.mjs';
import { codexToolCall, nativeHookOutput, patchPaths, MARKERS } from '../src/agents/codex-gate.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cxm-'));
const lives = [];
after(() => { for (const l of lives) l.close(); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* a fake still holds it */ } });
let seq = 0;
const core = path.join(tmp, 'core (1)'); fs.mkdirSync(path.join(core, 'secretos'), { recursive: true });

function open({ permission = 'editar', env = {}, ...rest } = {}) {
  const log = path.join(tmp, `log-${++seq}.jsonl`); const events = [];
  const live = createLive({ exe: { cmd: process.execPath, pre: [fake('fake-codex-app.mjs')] }, cwd: tmp, mcpServers: {}, permission, internalDir: core, win: true, env: { FAKE_LOG: log, ...env }, onEvent: (e) => events.push(e), log: () => {}, ...rest });
  lives.push(live);
  const sent = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { live, events, sent, method: (m) => sent().filter((x) => x.method === m), statuses: () => events.filter((e) => e.kind === 'status').map((e) => e.body) };
}
// answers each card of the approvals with `answer`
const answering = (h, answer = 'allow') => { const cards = []; const t = setInterval(() => { for (const e of h.events) if (e.type === 'approval' && !cards.includes(e)) { cards.push(e); h.live.respond(e.request.id, answer); } }, 20); t.unref(); return { cards, stop: () => clearInterval(t) }; };

test('profile arguments: the three profiles, the deny list and the Windows sandbox, escaped', () => {
  const denied = ['C:\\Orb\\core (1)', 'D:\\Datos "x"\\ñandú', 'C:\\a\\b\\'];
  const args = profileArgs({ denied, win: true });
  assert.deepEqual(args.slice(0, 2), ['-c', 'windows.sandbox="mxc"']);
  const text = args.join('\n');
  assert.match(text, /permissions\.orb_auto\.extends="\:workspace"/); assert.match(text, /permissions\.orb_edit\.extends="\:workspace"/); assert.match(text, /permissions\.orb_read\.extends="\:read-only"/);
  assert.equal(args.filter((a) => /^permissions\.orb_\w+\.network\.enabled=true$/.test(a)).length, 1, 'only «Automático» has the network');
  assert.ok(text.includes('permissions.orb_auto.network.enabled=true'));
  const table = args.find((a) => a.startsWith('permissions.orb_read.filesystem='));
  assert.equal(table, 'permissions.orb_read.filesystem={"C:/Orb/core (1)"="deny","D:/Datos \\"x\\"/ñandú"="deny","C:/a/b"="deny"}');
  assert.equal(args.filter((a) => a.includes('.filesystem=')).length, 3);
  assert.deepEqual(profileArgs({ denied: [], win: false }).filter((a) => /windows|filesystem/.test(a)), []);
  assert.equal(tomlString('a\\b"c\nd\u007f'), '"a\\\\b\\"c\\nd\\u007f"');
  assert.equal(profilePath('C:\\x\\y\\'), 'C:/x/y');
  assert.deepEqual(envArgs({}), []);
  assert.deepEqual(envArgs({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_VALUE_0: '' }), ['-c', 'shell_environment_policy.set={GIT_CONFIG_COUNT="1",GIT_CONFIG_VALUE_0=""}']);
});

test('the modes: what the thread and each turn are told', () => {
  const expect = { auto: ['on-request', 'auto_review', 'orb_auto'], editar: ['on-request', 'user', 'orb_edit'], preguntar: ['on-request', 'user', 'orb_read'], plan: ['on-request', 'user', 'orb_read'] };
  for (const [mode, [approvalPolicy, approvalsReviewer, permissions]] of Object.entries(expect)) {
    const m = modeSettings(mode);
    assert.deepEqual(m.thread, { approvalPolicy, approvalsReviewer, permissions }, mode);
    assert.deepEqual(m.turn, { approvalPolicy, approvalsReviewer, permissions }, mode);
    assert.equal(m.denyEscalation, mode === 'plan');
  }
  const total = modeSettings('total');
  assert.deepEqual(total.thread, { approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access' });
  assert.deepEqual(total.turn.sandboxPolicy, { type: 'dangerFullAccess' });
  // full access is only ever asked for by «total»
  for (const p of ['auto', 'editar', 'preguntar', 'plan', 'leer', 'probar', undefined]) for (const ready of [true, false]) assert.notEqual(modeSettings(p, { ready }).thread.sandbox, 'danger-full-access', `${p} ${ready}`);
  // the sandbox is not ready: the workspace modes ask the owner, with no profile and never full access
  for (const mode of ['auto', 'editar']) {
    const m = modeSettings(mode, { ready: false });
    assert.deepEqual(m.thread, { approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write' }); assert.equal(m.fallback, true);
    assert.deepEqual(m.turn.sandboxPolicy, { type: 'workspaceWrite' });
  }
  assert.equal(modeSettings('plan', { ready: false }).thread.sandbox, 'read-only');
  // «Solo lectura»: a sandbox that is really read-only runs commands and declines escalations; otherwise the old guard
  assert.deepEqual(modeSettings('leer').thread, { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: 'orb_read' });
  assert.equal(modeSettings('leer').denyEscalation, true);
  assert.equal(modeSettings('leer', { ready: false }).kind, 'guard'); assert.equal(modeSettings('leer', { leerSandboxed: false }).kind, 'guard');
  // «Revisar y probar» is what it was
  assert.deepEqual(modeSettings('probar'), { kind: 'guard', thread: policy('probar'), turn: {} });
  assert.deepEqual(policy('probar'), { approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
});

test('start: arguments, thread parameters per mode, per-turn parameters and a resume that keeps the mode', async () => {
  for (const mode of ['auto', 'editar', 'preguntar', 'plan', 'total']) {
    const h = open({ permission: mode });
    await h.live.send({ text: 'hola' });
    const argv = h.sent()[0].argv.join('\n');
    assert.match(argv, /windows\.sandbox="mxc"/); assert.match(argv, /permissions\.orb_edit\.filesystem=\{"[^\n]*core \(1\)[^\n]*"="deny"/);
    const start = h.method('thread/start')[0].params; const turn = h.method('turn/start')[0].params;
    assert.equal(start.approvalPolicy, modeSettings(mode).thread.approvalPolicy);
    assert.equal(start.sandbox, mode === 'total' ? 'danger-full-access' : undefined);
    assert.equal(start.permissions, modeSettings(mode).thread.permissions);
    assert.equal(turn.permissions, modeSettings(mode).turn.permissions); assert.equal(turn.approvalsReviewer, modeSettings(mode).turn.approvalsReviewer);
    h.live.close();
  }
  const h = open({ permission: 'preguntar', resumeId: 'hilo-viejo' });
  await h.live.send({ text: 'hola' });
  assert.equal(h.method('thread/resume')[0].params.permissions, 'orb_read');
  h.live.close();
});

test('a mode change goes with the next turn; only a lowering from full access, a change of guard and the push barrier restart', async () => {
  const h = open({ permission: 'editar' });
  await h.live.send({ text: 'uno' });
  assert.equal(h.live.needsRestart(), false);
  h.live.setPermission('preguntar'); assert.equal(h.live.needsRestart(), false);
  await h.live.send({ text: 'dos' });
  assert.equal(h.method('turn/start')[1].params.permissions, 'orb_read');
  h.live.setPermission('probar'); assert.equal(h.live.needsRestart(), true, 'the old guard needs its own thread');
  h.live.close();
  const t = open({ permission: 'total' });
  await t.live.send({ text: 'uno' });
  assert.equal(t.live.needsRestart(), false);
  t.live.setPermission('editar'); assert.equal(t.live.needsRestart(), true, 'a process started in full access never stays above the chat');
  t.live.close();
  // the barrier: the owner's message now asks to publish
  let asked = [];
  const b = open({ permission: 'auto', userAsked: () => asked });
  await b.live.send({ text: 'uno' });
  assert.equal(b.live.needsRestart(), false);
  asked = ['publish']; assert.equal(b.live.needsRestart(), true);
  b.live.close();
});

test('a mode set while the process starts is the one the first turn carries', async () => {
  const h = open({ permission: 'total' });
  const sending = h.live.send({ text: 'uno' });
  h.live.setPermission('plan');
  await sending;
  // the thread takes the mode as it is after the last wait of the start, and every turn names its own anyway
  assert.equal(h.method('thread/start')[0].params.permissions, 'orb_read');
  assert.equal(h.method('turn/start')[0].params.permissions, 'orb_read');
  assert.equal(h.live.needsRestart(), false);
  h.live.close();
});

test('the push barrier is in the environment of Codex and said by name in its shell policy, except with full access', async () => {
  const a = open({ permission: 'auto' });
  await a.live.send({ text: 'hola' });
  assert.match(a.sent()[0].argv.join('\n'), /shell_environment_policy\.set=\{.*GIT_CONFIG_COUNT=/);
  a.live.close();
  const t = open({ permission: 'total' });
  await t.live.send({ text: 'hola' });
  assert.doesNotMatch(t.sent()[0].argv.join('\n'), /GIT_CONFIG_COUNT/);
  t.live.close();
});

test('the sandbox that is not ready: workspace modes fall back, once and in words, with a note for the agent', async () => {
  const h = open({ permission: 'auto', env: { FAKE_READINESS: 'notConfigured', FAKE_SANDBOX: '"read-only"' } });
  await h.live.send({ text: 'Create a.txt' }); await h.live.send({ text: 'and b.txt' });
  const start = h.method('thread/start')[0].params;
  assert.equal(start.permissions, undefined); assert.equal(start.sandbox, 'workspace-write'); assert.equal(start.approvalsReviewer, 'user');
  assert.equal(h.method('turn/start')[0].params.sandboxPolicy.type, 'workspaceWrite');
  assert.equal(h.statuses().filter((b) => /caja de Windows de Codex no está lista/.test(b)).length, 1);
  assert.match(h.method('turn/start')[0].params.input[0].text, /says read-only|solo lectura/);
  assert.ok(!JSON.stringify(h.sent()).includes('danger-full-access'));
  h.live.close();
  // a Codex that does not know the question has no «mxc» either
  const e = open({ permission: 'editar', env: { FAKE_READINESS: 'error' } });
  await e.live.send({ text: 'hola' });
  assert.equal(e.method('thread/start')[0].params.sandbox, 'workspace-write');
  e.live.close();
});

test('«Solo lectura»: commands run in a really read-only sandbox, and without one the old guard answers', async () => {
  const h = open({ permission: 'leer' });
  await h.live.send({ text: 'hola' });
  assert.deepEqual([h.method('thread/start')[0].params.approvalPolicy, h.method('thread/start')[0].params.permissions], ['on-request', 'orb_read']);
  h.live.close();
  const n = open({ permission: 'leer', env: { FAKE_READINESS: 'notConfigured' } });
  await n.live.send({ text: 'hola' });
  assert.deepEqual(n.method('thread/start')[0].params, { cwd: tmp, model: null, approvalPolicy: 'untrusted', sandbox: 'read-only', config: n.method('thread/start')[0].params.config });
  assert.equal(n.method('turn/start')[0].params.permissions, undefined);
  n.live.close();
  const w = open({ permission: 'leer', env: { FAKE_SANDBOX: '"workspace-write"' } });
  await w.live.send({ text: 'hola' });
  assert.deepEqual([w.method('turn/start')[0].params.approvalPolicy, w.method('turn/start')[0].params.sandboxPolicy], ['untrusted', { type: 'readOnly' }], 'the guard is told again every turn');
  assert.equal(w.live.needsRestart(), false);
  w.live.close();
});

test('«Revisar y probar» keeps its own thread: untrusted, the guard, no profile in the turns', async () => {
  const h = open({ permission: 'probar' });
  await h.live.send({ text: 'hola' });
  const start = h.method('thread/start')[0].params;
  assert.equal(start.approvalPolicy, 'untrusted'); assert.equal(start.sandbox, 'workspace-write'); assert.equal(start.permissions, undefined); assert.equal(start.approvalsReviewer, undefined);
  assert.doesNotMatch(h.sent()[0].argv.join('\n'), /permissions\.orb_|windows\.sandbox|GIT_CONFIG/);
  const turn = h.method('turn/start')[0].params;
  assert.deepEqual(Object.keys(turn).sort(), ['effort', 'input', 'threadId']);
  h.live.close();
});

// every mode × escalation Codex asks for (the fake asks for «git push origin main», or FAKE_CMD with SIEMPRE)
test('escalations: «Planificar» declines, the full access mode asks nobody, the others reach the card', async () => {
  const run = async (mode, answer, text = 'PERMISO') => {
    const h = open({ permission: mode, env: { FAKE_CMD: 'ls' } });
    const a = answering(h, answer);
    await h.live.send({ text });
    a.stop(); h.live.close();
    return { cards: a.cards, result: h.events.find((e) => e.kind === 'text' && e.role === 'assistant')?.body ?? '' };
  };
  assert.match((await run('plan')).result, /decline/); assert.equal((await run('plan')).cards.length, 0);
  assert.match((await run('total')).result, /accept/); assert.equal((await run('total')).cards.length, 0);
  for (const mode of ['preguntar', 'editar', 'auto']) {
    const yes = await run(mode, 'allow'); assert.equal(yes.cards.length, 1, mode); assert.match(yes.result, /accept/);
    assert.doesNotMatch(yes.result, /acceptForSession/);
    assert.match((await run(mode, 'deny')).result, /decline/);
  }
  // «always» is a plain yes: Codex's own policy does not change behind Orb's back
  assert.doesNotMatch((await run('editar', 'always')).result, /acceptForSession/);
  // a closed folder is declined by Orb's limits in every mode but never reaches a card
  for (const mode of ['auto', 'editar', 'preguntar', 'plan', 'total']) {
    const h = open({ permission: mode, env: { FAKE_CMD: `type "${path.join(core, 'secretos', 'x')}"` } });
    const a = answering(h);
    await h.live.send({ text: 'SIEMPRE' });
    a.stop(); h.live.close();
    assert.equal(a.cards.length, 0, mode); assert.match(h.events.find((e) => e.kind === 'text' && e.role === 'assistant').body, /decline/, mode);
  }
});

test('a command declined is stored as an error with its reason; the automatic reviewer says why in one quiet line', async () => {
  const plan = open({ permission: 'plan', env: { FAKE_CMD: 'ls' } });
  await plan.live.send({ text: 'NEGADA' });
  const result = plan.events.find((e) => e.kind === 'tool_result' && e.body.id === 'c9');
  assert.equal(result.body.error, true); assert.match(result.body.output, /solo lectura/);
  plan.live.close();
  const auto = open({ permission: 'auto', env: { FAKE_CMD: 'rm -rf build' } });
  await auto.live.send({ text: 'REVISOR' });
  const refused = auto.events.find((e) => e.kind === 'tool_result' && e.body.id === 'c9');
  assert.equal(refused.body.error, true); assert.match(refused.body.output, /riesgo de borrar/);
  const lines = auto.statuses().filter((b) => /revisor automático/.test(b));
  assert.equal(lines.length, 1); assert.match(lines[0], /rm -rf build.*riesgo de borrar/);
  auto.live.close();
  const ok = open({ permission: 'auto', env: { FAKE_CMD: 'ls' } });
  await ok.live.send({ text: 'REVISORSI' });
  assert.equal(ok.statuses().filter((b) => /revisor automático/.test(b)).length, 0, 'an approval says nothing');
  assert.equal(ok.events.find((e) => e.kind === 'tool_result' && e.body.id === 'c9').body.error, false);
  ok.live.close();
});

// the hook's answer for a call, through the pipe of a live session as Codex's own program would ask it
function hookAsk(h, event) {
  const argv = h.sent()[0].argv.find((a) => a.startsWith('hooks.PreToolUse='));
  const command = JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(argv)[1]);
  const pipe = command.split("'").at(-4);
  return new Promise((resolve, reject) => {
    const socket = net.connect(pipe); let out = '';
    socket.setEncoding('utf8'); socket.on('connect', () => socket.write(`${JSON.stringify({ nonce: crypto.randomBytes(8).toString('hex'), event })}\n`));
    socket.on('data', (c) => { out += c; }); socket.on('error', reject);
    socket.on('close', () => resolve(JSON.parse(out).output));
  });
}
const verdict = (out) => out?.hookSpecificOutput?.permissionDecision ?? null;

test('the hook judges every tool with the limits, in every mode; a publish asks, and so does a push without its barrier', async () => {
  const secret = path.join(core, 'secretos', 'k');
  for (const mode of ['auto', 'editar', 'preguntar', 'plan', 'total', 'leer']) {
    const h = open({ permission: mode });
    await h.live.send({ text: 'hola' });
    const call = (tool_name, tool_input) => hookAsk(h, { tool_name, tool_input, tool_use_id: 'x1', cwd: tmp });
    assert.equal(verdict(await call('Bash', { command: `type "${secret}"` })), 'deny', mode);
    assert.equal(verdict(await call('exec_command', { cmd: `type "${secret}"` })), 'deny', mode);
    assert.equal(verdict(await call('apply_patch', { command: `*** Begin Patch\n*** Add File: ${secret}\n+x\n*** End Patch` })), 'deny', mode);
    assert.equal(verdict(await call('view_image', { path: secret })), 'deny', mode);
    assert.equal(verdict(await call('Bash', { command: 'git status' })), 'allow', mode);
    assert.match((await call('Bash', { command: 'git status' })).hookSpecificOutput.updatedInput.command, /git status$/);
    assert.equal((await call('exec_command', { cmd: 'echo hi' })).hookSpecificOutput.updatedInput.cmd.endsWith('echo hi'), true);
    assert.equal(await call('mcp__other__tool', { a: 1 }), null, 'another program\'s tool is Codex\'s own business');
    assert.equal(await call('apply_patch', { command: '*** Begin Patch\n*** Update File: a.txt\n@@\n*** End Patch' }), null, mode);
    assert.equal(verdict(await call('Bash', { command: 42 })), 'deny', 'an unreadable call is denied');
    assert.equal(verdict(await call('apply_patch', {})), 'deny');
    h.live.close();
  }
  // a publishing command: a card (a denial when the owner says no), and «Planificar» never asks
  const h = open({ permission: 'editar' });
  const a = answering(h, 'deny');
  await h.live.send({ text: 'hola' });
  assert.equal(verdict(await hookAsk(h, { tool_name: 'Bash', tool_input: { command: 'npm publish' }, tool_use_id: 'p1', cwd: tmp })), 'deny');
  assert.equal(a.cards.length, 1);
  a.stop(); h.live.close();
  const p = open({ permission: 'plan' });
  await p.live.send({ text: 'hola' });
  assert.equal(verdict(await hookAsk(p, { tool_name: 'Bash', tool_input: { command: 'gh release create v1' }, tool_use_id: 'p2', cwd: tmp })), 'deny');
  p.live.close();
});

test('a push asks when the barrier could not be put in the environment, and the chat is told', async () => {
  const nogit = fs.mkdtempSync(path.join(tmp, 'nogit-'));
  const h = open({ permission: 'editar', env: { PATH: nogit, Path: nogit } });
  const a = answering(h, 'deny');
  await h.live.send({ text: 'hola' });
  assert.ok(h.statuses().some((b) => /freno de «git push»/.test(b)), 'the notice');
  assert.equal(h.live.needsRestart(), false, 'a barrier that failed is not tried again every turn');
  assert.equal(verdict(await hookAsk(h, { tool_name: 'Bash', tool_input: { command: 'git push origin main' }, tool_use_id: 'g1', cwd: tmp })), 'deny');
  assert.equal(a.cards.length, 1, 'the push was a question');
  a.stop(); h.live.close();
});

test('tool calls as the hook sees them: shell names, patch paths, images, other programs', () => {
  assert.deepEqual(codexToolCall({ tool_name: 'unified_exec', tool_input: { cmd: 'ls' } }), { tool: 'Bash', command: 'ls', paths: [] });
  assert.deepEqual(codexToolCall({ tool_name: 'Bash', tool_input: { command: ['git', 'status'] } }), { tool: 'Bash', command: 'git status', paths: [] });
  assert.deepEqual(patchPaths('*** Begin Patch\n*** Add File: a b.txt\n+x\n*** Update File: c/d.txt\n*** Move to: e.txt\n*** Delete File: f.txt\n*** End Patch'), ['a b.txt', 'c/d.txt', 'e.txt', 'f.txt']);
  assert.equal(codexToolCall({ tool_name: 'view_image', tool_input: {}, cwd: tmp }).unreadable, true);
  assert.equal(codexToolCall({ tool_name: 'mcp__x__y', tool_input: {} }), null);
  assert.equal(codexToolCall({ tool_name: 'web_search', tool_input: {} }), null);
});

test('the hook with a judge that says no or throws: no is a denial, and a throw is left to the gate to deny', async () => {
  const bash = { tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'c1', cwd: tmp };
  assert.equal(verdict(await nativeHookOutput(bash, { judge: async () => 'nope', win: true })), 'deny');
  assert.equal(verdict(await nativeHookOutput(bash, { judge: async () => null, win: true })), 'allow');
  assert.equal((await nativeHookOutput(bash, { judge: async () => null, win: true })).hookSpecificOutput.updatedInput.command, `${MARKERS.powershell}ls`);
  await assert.rejects(nativeHookOutput(bash, { judge: async () => { throw new Error('boom'); } }));
});

test('a denied path whose parent is missing is denied at the first missing part, so that the Windows sandbox starts', () => {
  const base = fs.mkdtempSync(path.join(tmp, 'deny-')); fs.mkdirSync(path.join(base, 'core'));
  const slash = (p) => p.replaceAll(path.sep, '/');
  assert.equal(deniable(path.join(base, 'core')), path.join(base, 'core'), 'there: as it is');
  assert.equal(deniable(path.join(base, 'core', 'datos')), path.join(base, 'core', 'datos'), 'only the last part missing: as it is');
  assert.equal(deniable(path.join(base, 'core', 'a', 'b', 'c')), path.join(base, 'core', 'a'), 'the first missing part');
  assert.equal(deniable(path.join(path.parse(base).root, 'none', 'x'), () => false), null, 'nothing exists, nothing to deny');
  const table = profileArgs({ denied: [path.join(base, 'core', 'a', 'b', 'c'), path.join(path.parse(base).root, 'none', 'x')], win: true, exists: (p) => p.startsWith(base) && fs.existsSync(p) }).find((a) => a.startsWith('permissions.orb_read.filesystem='));
  assert.equal(table, `permissions.orb_read.filesystem={"${slash(path.join(base, 'core', 'a'))}"="deny"}`);
});
