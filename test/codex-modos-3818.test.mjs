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
import { profileArgs, tomlString, profilePath, envArgs, deniable, narrowsEnvironment, fitsCommandLine } from '../src/agents/codex-profile.mjs';
import { setGuardedRoots } from '../src/domain/security/guard.mjs';
import { wantsPushBarrier } from '../src/domain/security/native-modes.mjs';
import { codexToolCall, nativeHookOutput, patchPaths, MARKERS } from '../src/agents/codex-gate.mjs';
// Orb's guard reads Windows paths; Linux is not supported yet.
const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths; Linux is not supported yet" };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cxm-'));
const lives = [];
after(() => { for (const l of lives) l.close(); try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* a fake still holds it */ } });
let seq = 0;
const core = path.join(tmp, 'core (1)'); fs.mkdirSync(path.join(core, 'secretos'), { recursive: true });

// The fake lists Orb's hook, as a Codex that can run the modes does. The engine starts a process for one permission and one
// answer to «does git's push barrier go in»: the same here.
function open({ permission = 'editar', env = {}, ...rest } = {}) {
  const log = path.join(tmp, `log-${++seq}.jsonl`); const events = [];
  const live = createLive({ exe: { cmd: process.execPath, pre: [fake('fake-codex-app.mjs')] }, cwd: tmp, mcpServers: {}, permission, internalDir: core, win: true, env: { FAKE_LOG: log, FAKE_HOOKS: '1', ...env }, onEvent: (e) => events.push(e), log: () => {}, pushBarrier: wantsPushBarrier('codex', permission, rest.userAsked?.() ?? []), ...rest });
  lives.push(live);
  const sent = () => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  return { live, events, sent, method: (m) => sent().filter((x) => x.method === m), statuses: () => events.filter((e) => e.kind === 'status').map((e) => e.body) };
}
const until = async (ok, ms = 5000) => { const end = Date.now() + ms; while (!ok()) { if (Date.now() > end) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 20)); } };
// answers each card of the approvals with `answer`
const answering = (h, answer = 'allow') => { const cards = []; const t = setInterval(() => { for (const e of h.events) if (e.type === 'approval' && !cards.includes(e)) { cards.push(e); h.live.respond(e.request.id, answer); } }, 20); t.unref(); return { cards, stop: () => clearInterval(t) }; };

test('profile arguments: the three profiles, the deny list and the Windows sandbox, escaped', WIN_ONLY, () => {
  const denied = ['C:\\Orb\\core (1)', 'D:\\Datos "x"\\ñandú', 'C:\\a\\b\\'];
  const args = profileArgs({ denied, win: true, exists: () => true });
  assert.deepEqual(args.slice(0, 2), ['-c', 'windows.sandbox="mxc"']);
  const text = args.join('\n');
  assert.match(text, /permissions\.orb_auto\.extends="\:workspace"/); assert.match(text, /permissions\.orb_edit\.extends="\:workspace"/); assert.match(text, /permissions\.orb_read\.extends="\:read-only"/);
  assert.equal(args.filter((a) => /^permissions\.orb_\w+\.network\.enabled=true$/.test(a)).length, 1, 'only «Automático» has the network');
  assert.ok(text.includes('permissions.orb_auto.network.enabled=true'));
  const net = (o) => profileArgs({ win: true, ...o }).filter((a) => a.includes('.network.')).sort();
  assert.deepEqual(net({ publish: true }), ['permissions.orb_auto.network.enabled=true', 'permissions.orb_edit.network.enabled=true'], 'asked to publish: the mode that writes too, never the read-only one');
  const table = args.find((a) => a.startsWith('permissions.orb_read.filesystem='));
  assert.equal(table, 'permissions.orb_read.filesystem={"C:/Orb/core (1)"="deny","D:/Datos \\"x\\"/ñandú"="deny","C:/a/b"="deny"}');
  assert.equal(args.filter((a) => a.includes('.filesystem=')).length, 3);
  assert.deepEqual(profileArgs({ denied: [], win: false }).filter((a) => /windows|filesystem/.test(a)), []);
  assert.equal(tomlString('a\\b"c\nd\u007f'), '"a\\\\b\\"c\\nd\\u007f"');
  assert.equal(profilePath('C:\\x\\y\\'), 'C:/x/y');
  assert.deepEqual(envArgs({}), []);
  // one override per variable: the user's own table of variables stays
  assert.deepEqual(envArgs({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_VALUE_0: '' }), ['-c', 'shell_environment_policy.set.GIT_CONFIG_COUNT="1"', '-c', 'shell_environment_policy.set.GIT_CONFIG_VALUE_0=""']);
  // the repository: the two profiles that write may commit, with git's settings and hooks still closed; read-only gets nothing
  const repo = profileArgs({ denied: ['C:\\Orb\\core (1)'], git: { common: 'C:\\p\\.git', own: 'C:\\p\\.git\\worktrees\\w' }, win: true, exists: () => true });
  const edit = repo.find((a) => a.startsWith('permissions.orb_edit.filesystem='));
  assert.equal(edit, 'permissions.orb_edit.filesystem={"C:/p/.git"="write","C:/p/.git/worktrees/w"="write","C:/p/.git/config"="read","C:/p/.git/hooks"="read","C:/Orb/core (1)"="deny"}');
  assert.equal(repo.find((a) => a.startsWith('permissions.orb_auto.filesystem=')).slice('permissions.orb_auto'.length), edit.slice('permissions.orb_edit'.length));
  assert.equal(repo.find((a) => a.startsWith('permissions.orb_read.filesystem=')), 'permissions.orb_read.filesystem={"C:/Orb/core (1)"="deny"}');
  assert.ok(!profileArgs({ git: { common: 'C:\\p\\.git', own: 'C:\\p\\.git' }, win: true }).join('\n').includes('worktrees'), 'a plain repository names its folder once');
  // a user's Codex that hands its commands a list of variables only
  const files = { a: 'model = "x"\n[shell_environment_policy]\ninclude_only = ["PATH", "HOME"]\n', b: '[shell_environment_policy]\ninclude_only = []\n', c: 'shell_environment_policy.include_only = ["PATH"]\n' };
  const read = (f) => { if (!(f in files)) throw new Error('missing'); return files[f]; };
  assert.equal(narrowsEnvironment(['a'], read), true); assert.equal(narrowsEnvironment(['b', 'missing'], read), false); assert.equal(narrowsEnvironment(['missing', 'c'], read), true);
});

test('the modes: what the thread and each turn are told', () => {
  const expect = { auto: ['on-request', 'auto_review', 'orb_auto'], editar: ['on-request', 'user', 'orb_edit'], preguntar: ['untrusted', 'user', 'orb_edit'], plan: ['on-request', 'user', 'orb_read'] };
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
  assert.deepEqual(modeSettings('preguntar', { ready: false }).thread, { approvalPolicy: 'untrusted', approvalsReviewer: 'user', sandbox: 'workspace-write' }, '«Manual» goes on asking before everything');
  assert.equal(modeSettings('plan', { ready: false }).thread.sandbox, 'read-only');
  // «Solo lectura»: a sandbox that is really read-only runs commands and declines escalations; otherwise the old guard
  assert.deepEqual(modeSettings('leer').thread, { approvalPolicy: 'on-request', approvalsReviewer: 'user', permissions: 'orb_read' });
  assert.equal(modeSettings('leer').denyEscalation, true);
  assert.equal(modeSettings('leer', { ready: false }).kind, 'guard'); assert.equal(modeSettings('leer', { leerSandboxed: false }).kind, 'guard');
  // «Revisar y probar» is what it was
  assert.deepEqual(modeSettings('probar'), { kind: 'guard', thread: policy('probar'), turn: {} });
  assert.deepEqual(policy('probar'), { approvalPolicy: 'untrusted', sandbox: 'workspace-write' });
});

test('the network reaches «Aceptar ediciones» only in the process started because the owner asked to publish', async () => {
  for (const [pushBarrier, has] of [[true, false], [undefined, false], [false, true]]) {
    const h = open({ permission: 'editar', pushBarrier });
    await h.live.send({ text: 'hola' });
    assert.equal(/permissions\.orb_edit\.network\.enabled=true/.test(h.sent()[0].argv.join('\n')), has, String(pushBarrier));
    h.live.close();
  }
});

test('start: arguments, thread parameters per mode, per-turn parameters and a resume that keeps the mode', async () => {
  for (const mode of ['auto', 'editar', 'preguntar', 'plan', 'total']) {
    const h = open({ permission: mode });
    await h.live.send({ text: 'hola' });
    const argv = h.sent()[0].argv.join('\n');
    if (mode === 'total') assert.doesNotMatch(argv, /windows\.sandbox|default_permissions|permissions\.orb_/, 'full access leaves the user\'s own permissions config alone');
    else { assert.match(argv, /windows\.sandbox="mxc"/); assert.match(argv, /permissions\.orb_edit\.filesystem=\{"[^\n]*core \(1\)[^\n]*"="deny"/); }
    const start = h.method('thread/start')[0].params; const turn = h.method('turn/start')[0].params;
    assert.equal(start.approvalPolicy, modeSettings(mode).thread.approvalPolicy);
    assert.equal(start.sandbox, mode === 'total' ? 'danger-full-access' : undefined);
    assert.equal(start.permissions, modeSettings(mode).thread.permissions);
    assert.equal(turn.permissions, modeSettings(mode).turn.permissions); assert.equal(turn.approvalsReviewer, modeSettings(mode).turn.approvalsReviewer);
    h.live.close();
  }
  const h = open({ permission: 'plan', resumeId: 'hilo-viejo' });
  await h.live.send({ text: 'hola' });
  assert.equal(h.method('thread/resume')[0].params.permissions, 'orb_read');
  h.live.close();
});

test('a process is for one permission: a change stops the turn when the chat now allows less, and nothing else', async () => {
  const h = open({ permission: 'editar' });
  const working = h.live.send({ text: 'ESPERA' });
  await until(() => h.method('turn/start').length === 1);
  await h.live.setPermission('auto');
  assert.equal(h.method('turn/interrupt').length, 0, 'more than the turn has waits for the next turn, in a new process');
  await h.live.setPermission('plan');
  assert.equal(h.method('turn/interrupt').length, 1, 'a turn keeps the sandbox it started with: it cannot go on');
  assert.equal(h.statuses().filter((t) => /modo más restrictivo/.test(t)).length, 1);
  await working;
  // idle: nothing to stop, and the next turn still names the permission the process was started for
  await h.live.setPermission('plan');
  await h.live.send({ text: 'dos' });
  assert.equal(h.method('turn/start')[1].params.permissions, 'orb_edit');
  assert.equal(h.method('turn/interrupt').length, 1);
  h.live.close();
});

test('a Codex without Orb\'s hook, without the profiles or that does not apply them works the old way, and says so', async () => {
  // the hook is not listed: nothing would judge a command of «Omitir permisos», nor one a user's own rule allows
  for (const hooks of ['otro', 'error']) {
    const h = open({ permission: 'total', env: { FAKE_HOOKS: hooks } });
    await h.live.send({ text: 'hola' });
    assert.deepEqual([h.method('thread/start')[0].params.approvalPolicy, h.method('thread/start')[0].params.sandbox], ['untrusted', 'danger-full-access'], hooks);
    assert.equal(h.statuses().filter((t) => /como antes/.test(t)).length, 1, hooks);
    h.live.close();
  }
  // an older Codex that ends on the profile arguments is started again without them
  const old = open({ permission: 'auto', env: { FAKE_NO_PROFILES: '1' } });
  await old.live.send({ text: 'hola' });
  assert.equal(old.sent().filter((x) => x.argv).length, 2, 'two starts');
  assert.ok(!old.sent().filter((x) => x.argv)[1].argv.join('\n').includes('permissions.orb_'));
  assert.equal(old.method('thread/start')[0].params.approvalPolicy, 'untrusted'); assert.equal(old.method('thread/start')[0].params.permissions, undefined);
  assert.equal(old.statuses().filter((t) => /como antes/.test(t)).length, 1);
  old.live.close();
  // a deny list too long for Windows' command line: one start, no profiles, the old way (never a cut list)
  setGuardedRoots(Array.from({ length: 400 }, (_, i) => path.join(tmp, `copia-guardada-con-un-nombre-largo-${i}`)));
  try {
    const long = open({ permission: 'auto' });
    await long.live.send({ text: 'hola' });
    assert.equal(long.sent().filter((x) => x.argv).length, 1, 'one start');
    assert.ok(!long.sent().find((x) => x.argv).argv.join('\n').includes('permissions.orb_'));
    assert.equal(long.method('thread/start')[0].params.approvalPolicy, 'untrusted');
    assert.equal(long.statuses().filter((t) => /como antes/.test(t)).length, 1);
    long.live.close();
  } finally { setGuardedRoots([]); }
  assert.ok(fitsCommandLine(profileArgs({ denied: [core], win: true })) && !fitsCommandLine(['x'.repeat(15001)]));
  // the thread came up with another profile than the one asked for
  const other = open({ permission: 'editar', env: { FAKE_PROFILE: 'otro' } });
  await other.live.send({ text: 'hola' });
  assert.equal(other.method('thread/start')[0].params.permissions, 'orb_edit');
  assert.deepEqual([other.method('turn/start')[0].params.approvalPolicy, other.method('turn/start')[0].params.sandboxPolicy], ['untrusted', { type: 'workspaceWrite' }], 'each turn is told the old policy');
  assert.equal(other.statuses().filter((t) => /como antes/.test(t)).length, 1);
  other.live.close();
  // the one asked for: nothing to say
  const same = open({ permission: 'editar', env: { FAKE_PROFILE: 'orb_edit' } });
  await same.live.send({ text: 'hola' });
  assert.equal(same.method('turn/start')[0].params.permissions, 'orb_edit'); assert.equal(same.statuses().filter((t) => /como antes/.test(t)).length, 0);
  same.live.close();
});

test('the push barrier is in the environment of Codex and said by name in its shell policy, except with full access', async () => {
  const a = open({ permission: 'auto' });
  await a.live.send({ text: 'hola' });
  assert.match(a.sent()[0].argv.join('\n'), /shell_environment_policy\.set\.GIT_CONFIG_COUNT="1"/);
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
test('escalations: «Planificar» declines, the full access mode asks nobody, the others reach the card', WIN_ONLY, async () => {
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
// A publishing command as it comes the second time, once the hook has sent it back to ask to leave the sandbox.
const asked = async (h, event) => { await hookAsk(h, { ...event, tool_use_id: `${event.tool_use_id}-first` }); return hookAsk(h, event); };

test('what the hook refuses is told to the conversation; a connector\'s tool and an indented patch reach the limits too', WIN_ONLY, async () => {
  const secret = path.join(core, 'secretos', 'k');
  const h = open({ permission: 'editar' });
  await h.live.send({ text: 'hola' });
  const call = (tool_name, tool_input, id = 'x1') => hookAsk(h, { tool_name, tool_input, tool_use_id: id, cwd: tmp });
  assert.equal(verdict(await call('Bash', { command: `type "${secret}"` }, 'd1')), 'deny');
  const shown = h.events.filter((e) => e.type === 'item' && e.body?.id === 'd1');
  assert.deepEqual(shown.map((e) => e.kind), ['tool', 'tool_result'], 'the call and why it did not run');
  assert.equal(shown[1].body.error, true); assert.match(shown[1].body.output, /Orb no lo permite/);
  // a filesystem connector reads and writes in its own process, past the sandbox
  assert.equal(verdict(await call('mcp__files__read', { path: secret })), 'deny');
  assert.equal(verdict(await call('mcp__files__write', { directory: path.join(core, 'secretos') })), 'deny');
  assert.equal(await call('mcp__files__read', { path: path.join(tmp, 'a.txt') }), null, 'a path outside core goes on');
  assert.equal(await call('mcp__other__tool', { query: secret }), null, 'what names no path is Codex\'s own business');
  assert.equal(verdict(await call('apply_patch', { command: `*** Begin Patch\n  *** Add File: ${secret}\n+x\n*** End Patch` })), 'deny', 'a header with spaces before it');
  h.live.close();
});

test('one card for one command: approved in the hook or answered «always», the request to leave the sandbox does not ask again', async () => {
  // the hook asked about publishing; the same command then asks to leave the sandbox
  const h = open({ permission: 'editar', env: { FAKE_CMD: 'npm publish' } });
  const a = answering(h, 'allow');
  await h.live.send({ text: 'hola' });
  assert.equal(verdict(await asked(h, { tool_name: 'Bash', tool_input: { command: 'npm publish' }, tool_use_id: 'c9', cwd: tmp })), 'allow');
  assert.match((await h.live.send({ text: 'NEGADA' })).final, /negada: accept/);
  assert.equal(a.cards.length, 1, 'the owner already said yes to this very command');
  // without the hook's answer it asks, as any publishing does
  assert.match((await h.live.send({ text: 'NEGADA' })).final, /negada: accept/); assert.equal(a.cards.length, 2);
  a.stop(); h.live.close();
  // «always»: the same command is not asked again in this process; another one is
  const s = open({ permission: 'editar', env: { FAKE_CMD: 'npm install left-pad' } });
  const b = answering(s, 'always');
  assert.match((await s.live.send({ text: 'SIEMPRE' })).final, /siempre: accept$/, 'never «for the session» of Codex: its own rule would skip Orb\'s limits');
  assert.match((await s.live.send({ text: 'SIEMPRE' })).final, /siempre: accept$/); assert.equal(b.cards.length, 1);
  assert.match((await s.live.send({ text: 'PERMISO' })).final, /decisión: accept/); assert.equal(b.cards.length, 2, 'git push is another command');
  b.stop(); s.live.close();
});

test('«Manual»: Codex asks before every command, and only a read-only search goes on without a card', async () => {
  // The hook sees each call first, with what the model asked for it in the thread's rollout (args; none: the hook never saw it).
  const run = async (command, args = { command }) => {
    const h = open({ permission: 'preguntar', env: { FAKE_CMD: command } });
    const a = answering(h, 'allow');
    await h.live.send({ text: 'hola' });
    if (args) {
      const rollout = path.join(tmp, `manual-${++seq}.jsonl`);
      fs.writeFileSync(rollout, `${JSON.stringify({ payload: { call_id: 'c8', arguments: JSON.stringify(args) } })}\n`);
      assert.notEqual(verdict(await hookAsk(h, { tool_name: 'Bash', tool_input: { command }, tool_use_id: 'c8', cwd: tmp, transcript_path: rollout })), 'deny');
    }
    const before = a.cards.length;
    const final = (await h.live.send({ text: 'SIEMPRE' })).final;
    a.stop(); h.live.close();
    return { cards: a.cards.slice(before), final };
  };
  const made = await run('New-Item a.txt');
  assert.equal(made.cards.length, 1); assert.match(made.final, /siempre: accept$/);
  assert.match(made.cards[0].request.reason, /pide permiso para esto/, 'said plainly: in «Manual» it is not a way out of a sandbox');
  const search = await run('rg -n hola src');
  assert.equal(search.cards.length, 0, 'a search changes nothing'); assert.match(search.final, /siempre: accept$/);
  assert.equal((await run('rg -n hola src; New-Item a.txt')).cards.length, 1, 'a search with something else is not a search');
  // the same question is how a command asks to leave the sandbox, where a search reads any folder: that one is the owner's
  assert.equal((await run('rg -n hola src', { command: 'rg -n hola src', sandbox_permissions: 'require_escalated' })).cards.length, 1, 'a search that asks to leave the sandbox');
  assert.equal((await run('rg -n hola src', null)).cards.length, 1, 'a search the hook did not see');
});

test('a publishing command that did not ask to leave the sandbox is sent back with the way to ask, once and before any card', async () => {
  // the rollout of the thread, where Codex has already written the call the hook is asked about
  const rollout = path.join(tmp, `rollout-${++seq}.jsonl`);
  const wrote = (id, args) => fs.appendFileSync(rollout, `${JSON.stringify({ payload: { call_id: id, arguments: JSON.stringify(args) } })}\n`);
  const call = (h, id, command, args = { command }) => { wrote(id, args); return hookAsk(h, { tool_name: 'Bash', tool_input: { command }, tool_use_id: id, cwd: tmp, transcript_path: rollout }); };
  const sentBack = (out) => verdict(out) === 'deny' && /require_escalated/.test(out.hookSpecificOutput.permissionDecisionReason);
  // the owner asked to publish: no barrier, no card of the hook
  const h = open({ permission: 'editar', userAsked: () => ['publish'] });
  const a = answering(h, 'allow');
  await h.live.send({ text: 'hola' });
  const before = h.events.length;
  assert.ok(sentBack(await call(h, 'p1', 'git push origin main')));
  assert.equal(h.events.length, before, 'nothing ran and nothing was refused: the conversation is not told');
  assert.equal(verdict(await call(h, 'p2', 'git push origin main', { command: 'git push origin main', sandbox_permissions: 'require_escalated' })), 'allow', 'asked as told: it goes on, and Codex asks for the approval');
  assert.equal(verdict(await call(h, 'p3', 'git push origin main')), 'allow', 'a model that does not follow is not sent back for ever');
  // this process has the network, so nothing that stays inside the sandbox runs without the owner's answer
  assert.equal(a.cards.length, 1, 'the owner is asked by the hook instead');
  assert.equal(verdict(await call(h, 'p4', 'npm run release')), 'allow'); assert.equal(a.cards.length, 2, 'a script may publish: asked');
  assert.match(a.cards[1].request.reason, /internet/);
  assert.equal(verdict(await call(h, 'p4b', 'rg -n hola src')), 'allow'); assert.equal(a.cards.length, 2, 'a search is not');
  assert.ok(sentBack(await hookAsk(h, { tool_name: 'Bash', tool_input: { command: 'git push origin dev' }, tool_use_id: 'p5', cwd: tmp })), 'a call the rollout does not have is sent back too: better once too often than a push that cannot work');
  // a model that writes its calls as a script: the newest script of the turn that names the command says whether it asked
  const script = (turn, text) => fs.appendFileSync(rollout, `${JSON.stringify({ payload: { type: 'custom_tool_call', name: 'exec', call_id: 'outer', input: text, internal_chat_message_metadata_passthrough: { turn_id: turn } } })}\n`);
  const coded = (id, command, turn_id = 't2') => hookAsk(h, { tool_name: 'exec_command', tool_input: { cmd: command }, tool_use_id: id, turn_id, cwd: tmp, transcript_path: rollout });
  script('t2', 'const r = await tools.exec_command({cmd:"gh pr create --fill"}); text(r.output);');
  assert.ok(sentBack(await coded('s1', 'gh pr create --fill')));
  script('t2', 'const r = await tools.exec_command({cmd:"gh release create \\"v1\\"",sandbox_permissions:"require_escalated",justification:"publish"}); text(r.output);');
  assert.equal(verdict(await coded('s2', 'gh release create "v1"')), 'allow', 'asked in the script, with the command quoted as a script quotes it');
  assert.ok(sentBack(await coded('s3', 'gh release create "v1"', 't3')), 'what another turn\'s script asked says nothing of this call');
  assert.equal(a.cards.length, 2, 'what asks to leave gets its card from Codex, not a second one');
  // a new turn starts afresh
  await h.live.send({ text: 'otra' });
  assert.ok(sentBack(await call(h, 'p6', 'git push origin main')));
  a.stop(); const no = answering(h, 'deny');
  assert.equal(verdict(await call(h, 'p7', 'node deploy.mjs')), 'deny', 'and a no is a no');
  no.stop(); h.live.close();
  // without the request to publish there is no network, and what stays inside the sandbox runs as always
  const q = open({ permission: 'editar' }); const quiet = answering(q, 'allow');
  await q.live.send({ text: 'hola' });
  assert.equal(verdict(await call(q, 'q1', 'npm test')), 'allow'); assert.equal(quiet.cards.length, 0);
  quiet.stop(); q.live.close();
  // the owner did not ask: sent back first, and the hook's card comes with the command that can really publish
  const e = open({ permission: 'editar' });
  const b = answering(e, 'allow');
  await e.live.send({ text: 'hola' });
  assert.ok(sentBack(await call(e, 'e1', 'npm publish'))); assert.equal(b.cards.length, 0);
  assert.equal(verdict(await call(e, 'e2', 'npm publish', { command: 'npm publish', sandbox_permissions: 'require_escalated' })), 'allow'); assert.equal(b.cards.length, 1);
  assert.equal(verdict(await call(e, 'e3', 'git push origin main')), 'allow', 'with the barrier git refuses the push by itself: nothing to leave the sandbox for');
  b.stop(); e.live.close();
  // «Planificar» never leaves its sandbox, and the full access mode has none
  const p = open({ permission: 'plan' });
  await p.live.send({ text: 'hola' });
  const refused = await call(p, 'x1', 'npm publish');
  assert.equal(verdict(refused), 'deny'); assert.ok(!sentBack(refused));
  p.live.close();
  const t = open({ permission: 'total' });
  await t.live.send({ text: 'hola' });
  assert.equal(verdict(await call(t, 'x2', 'git push origin main')), 'allow');
  t.live.close();
});

test('in a native mode the old guard\'s last line of defence does not stop honest work', async () => {
  // a command that only mentions a credential file: the old guard would stop the turn; the sandbox and the hook hold the limits here
  const h = open({ permission: 'editar', env: { FAKE_CMD: 'echo "docs about ~/.ssh/id_rsa"' } });
  const r = await h.live.send({ text: 'SINPREGUNTA TURNO' });
  assert.equal(r.stopReason, 'completed'); assert.equal(h.method('turn/interrupt').length, 0); assert.ok(!h.events.some((e) => e.stop));
  h.live.close();
});

test('the hook judges every tool with the limits, in every mode; a publish asks, and so does a push without its barrier', WIN_ONLY, async () => {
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
  assert.equal(verdict(await asked(h, { tool_name: 'Bash', tool_input: { command: 'npm publish' }, tool_use_id: 'p1', cwd: tmp })), 'deny');
  assert.equal(a.cards.length, 1);
  assert.equal(a.cards[0].request.once, true, 'a fixed limit asks every time: the card offers no «always»');
  a.stop(); h.live.close();
  // «always» on such a card is this once: the next publish asks again
  const again = open({ permission: 'editar' });
  const b = answering(again, 'always');
  await again.live.send({ text: 'hola' });
  for (const id of ['q1', 'q2']) await (id === 'q1' ? asked : hookAsk)(again, { tool_name: 'Bash', tool_input: { command: 'npm publish' }, tool_use_id: id, cwd: tmp });
  assert.equal(b.cards.length, 2);
  assert.deepEqual(again.events.filter((e) => e.type === 'approval_done').map((e) => e.decision), ['allow', 'allow']);
  b.stop(); again.live.close();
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
  assert.equal(verdict(await asked(h, { tool_name: 'Bash', tool_input: { command: 'git push origin main' }, tool_use_id: 'g1', cwd: tmp })), 'deny');
  assert.equal(a.cards.length, 1, 'the push was a question');
  a.stop(); h.live.close();
});

test('tool calls as the hook sees them: shell names, patch paths, images, other programs', () => {
  assert.deepEqual(codexToolCall({ tool_name: 'unified_exec', tool_input: { cmd: 'ls' } }), { tool: 'Bash', command: 'ls', paths: [] });
  assert.deepEqual(codexToolCall({ tool_name: 'Bash', tool_input: { command: ['git', 'status'] } }), { tool: 'Bash', command: 'git status', paths: [] });
  assert.deepEqual(patchPaths('*** Begin Patch\n*** Add File: a b.txt\n+x\n*** Update File: c/d.txt\n*** Move to: e.txt\n*** Delete File: f.txt\n*** End Patch'), ['a b.txt', 'c/d.txt', 'e.txt', 'f.txt']);
  assert.equal(codexToolCall({ tool_name: 'view_image', tool_input: {}, cwd: tmp }).unreadable, true);
  assert.equal(codexToolCall({ tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** End Patch' } }).unreadable, true, 'a patch that names no file cannot be judged');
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
