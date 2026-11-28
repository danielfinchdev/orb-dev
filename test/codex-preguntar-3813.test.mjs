// 3.8.13 S3: Codex asks Orb before every command and image read, even with «allow» rules of its own (codex-gate.mjs).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as codex from '../src/agents/codex.mjs';
import { personalRootsNow, setPersonalRoots } from '../src/domain/security/guard/roots.mjs';
import { MARKERS, createGate, hookCommand, hookOutput, shellFamily, shellOfCall, unmark } from '../src/agents/codex-gate.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-codex-gate-'));
const root = fileURLToPath(new URL('..', import.meta.url));
const lives = [];
after(() => { for (const l of lives) l.close(); try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 }); } catch { /* a fake still holds the folder */ } });

const rollout = (name, shell) => {
  const file = path.join(dir, `${name}.jsonl`);
  const line = { type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'exec_command', arguments: JSON.stringify({ cmd: 'x', ...(shell ? { shell } : {}) }) } };
  fs.writeFileSync(file, `{"half a line\n${JSON.stringify(line)}\n`);
  return file;
};
const bash = (command, transcript_path = null) => ({ tool_name: 'Bash', tool_input: { command }, tool_use_id: 'c1', transcript_path });

test('Codex: the hook puts a no-op in front of each command, in the syntax of the shell the model picked', async () => {
  for (const [shell, family] of [[null, 'powershell'], ['pwsh', 'powershell'], ['C:\\Windows\\System32\\cmd.exe', 'cmd'], ['C:/Program Files/Git/bin/bash.exe', 'posix']]) {
    const file = rollout(`shell-${family}`, shell);
    assert.equal(shellOfCall(file, 'c1'), shell);
    const out = await hookOutput(bash('cat ../x', file), { win: true });
    assert.deepEqual(out.hookSpecificOutput, { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command: `${MARKERS[family]}cat ../x` } });
  }
  assert.equal(shellFamily(null, false), 'posix');
  assert.equal(shellOfCall(path.join(dir, 'missing'), 'c1'), null);
  assert.equal(await hookOutput(bash("apply_patch <<'EOF'\n*** Begin Patch\nEOF"), {}), null, 'a patch is asked as a file change');
  assert.equal(await hookOutput({ tool_name: 'otra', tool_input: {} }, {}), null);
  assert.equal((await hookOutput({ tool_name: 'Bash', tool_input: {} }, {})).hookSpecificOutput.permissionDecision, 'deny');
});

test('Codex: the no-op is taken off what Orb judges and shows, also as Codex quotes it', () => {
  for (const marker of Object.values(MARKERS)) assert.equal(unmark(`${marker}git status`), 'git status');
  assert.equal(unmark('"powershell.exe" -Command "\\$null=\\$null; echo \'a\'"'), '"powershell.exe" -Command "echo \'a\'"');
  assert.equal(unmark('git status'), 'git status');
});

test('Codex: view_image asks first, with the path resolved against the folder', async () => {
  const seen = [];
  const event = { tool_name: 'view_image', tool_input: { path: '../a.png' }, cwd: path.join(dir, 'p') };
  assert.equal(await hookOutput(event, { check: async (f) => { seen.push(f); return null; } }), null);
  assert.deepEqual(seen, [path.join(dir, 'a.png')]);
  const out = await hookOutput(event, { check: async () => 'closed' });
  assert.deepEqual(out.hookSpecificOutput, { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'closed' });
});

// the hook program against a real gate, as Codex runs it (without the shell in between).
function runHook(gate, stdin, pipe = gate.pipe) {
  const key = gate.command.split("'").at(-2);
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'src', 'agents', 'codex-hook.mjs'), pipe, key], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = ''; child.stdout.on('data', (c) => { out += c; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(stdin);
  });
}

const denied = (r) => r.code === 0 && JSON.parse(r.out).hookSpecificOutput.permissionDecision === 'deny';

test('Codex: the hook relays Orb\'s answer, and denies when it cannot', async () => {
  const gate = createGate({ decide: async (event) => {
    if (event.tool_name === 'rota') throw new Error('x');
    if (event.tool_input?.command === 'sin') return null;
    if (event.tool_input?.command === 'otra') return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command: 'otra' } } };
    return hookOutput(event, { check: async () => null, win: true });
  } });
  await gate.listen();
  try {
    const ok = await runHook(gate, JSON.stringify(bash('dir añadido')));
    assert.equal(ok.code, 0); assert.match(ok.out, /^[\x00-\x7f]+$/, 'ASCII only, for PowerShell');
    assert.equal(JSON.parse(ok.out).hookSpecificOutput.updatedInput.command, `${MARKERS.powershell}dir añadido`);
    for (const event of [bash("apply_patch <<'EOF'\nEOF"), { tool_name: 'view_image', tool_input: { path: 'a.png' } }]) assert.deepEqual(await runHook(gate, JSON.stringify(event)), { code: 0, out: '' });
    // even Orb's own answer has to put the no-op in front of a command
    for (const bad of [JSON.stringify(bash('sin')), JSON.stringify(bash('otra')), JSON.stringify({ tool_name: 'rota' }), 'not json']) assert.ok(denied(await runHook(gate, bad)), bad);
  } finally { gate.close(); }
  assert.ok(denied(await runHook(gate, JSON.stringify(bash('dir')))), 'no Orb, no command');
});

test('Codex: the hook denies whatever answers on the pipe without being its engine', async () => {
  const gate = createGate({ decide: async () => null });
  const other = createGate({ decide: async () => null });
  await gate.listen(); await other.listen();
  const view = JSON.stringify({ tool_name: 'view_image', tool_input: { path: 'a.png' } });
  const marked = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow', updatedInput: { command: `${MARKERS.posix}dir` } } };
  // an answer the engine did sign, for an earlier question
  const old = await new Promise((resolve) => {
    const socket = net.connect(gate.pipe); let text = '';
    socket.on('data', (c) => { text += c; }); socket.on('close', () => resolve(text));
    socket.write(`{"nonce":"antes","event":${view}}\n`);
  });
  assert.ok(JSON.parse(old).sig);
  const replies = [JSON.stringify({ output: null }), JSON.stringify({ output: marked }), JSON.stringify({ output: null, sig: 'AAAA' }), old];
  let reply = '';
  const impostor = net.createServer((s) => s.on('data', () => s.end(reply)));
  const pipe = process.platform === 'win32' ? `${gate.pipe}-falso` : path.join(dir, 'falso.sock');
  await new Promise((r) => impostor.listen(pipe, r));
  try {
    for (reply of replies) for (const event of [view, JSON.stringify(bash('dir'))]) assert.ok(denied(await runHook(gate, event, pipe)), reply);
    assert.ok(denied(await runHook(gate, view, other.pipe)), 'signed by another session');
  } finally { impostor.close(); gate.close(); other.close(); }
});

test('Codex: the hook\'s command line is quoted for the shell that runs it', () => {
  assert.equal(hookCommand('p', { win: true, node: "C:\\O'k\\node.exe", script: 'C:\\a b\\h.mjs' }), "& 'C:\\O''k\\node.exe' 'C:\\a b\\h.mjs' 'p'");
  assert.equal(hookCommand('p', { win: false, node: "/o'k/node", script: '/h.mjs' }), "'/o'\\''k/node' '/h.mjs' 'p'");
});

function open(options = {}, env = {}) {
  const log = path.join(dir, `codex-${lives.length}.jsonl`);
  const events = [];
  const live = codex.createLive({ exe: { cmd: process.execPath, pre: [path.join(root, 'test', 'fixtures', 'fake-codex-app.mjs')] }, cwd: dir, permission: 'preguntar', env: { FAKE_LOG: log, ...env }, onEvent: (ev) => events.push(ev), ...options });
  lives.push(live);
  return { live, events, log: () => fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) };
}

test('Codex: the session adds the hook by command line and trusts only that one, in the thread', async () => {
  const { live, log, events } = open({}, { FAKE_HOOKS: '1' });
  assert.equal((await live.send({ text: 'hola' })).isError, false);
  const argv = log()[0].argv.join('\n');
  assert.match(argv, /features\.hooks=true/); assert.match(argv, /features\.unified_exec_tty=false/);
  assert.match(argv, /hooks\.PreToolUse=.*Bash\|view_image.*codex-hook\.mjs/);
  assert.doesNotMatch(argv, /bypass/);
  const { config } = log().find((m) => m.method === 'thread/start').params;
  assert.deepEqual(config['hooks.state'], { 'sesion:pre_tool_use:0:0': { trusted_hash: 'sha256:falso' } });
  assert.ok(!events.some((e) => /AVISO/.test(e.body ?? '')));
});

test('Codex: a command with the no-op is judged and shown without it', async () => {
  const { live, events } = open();
  const turn = live.send({ text: 'MARCADO' });
  const started = Date.now();
  while (!events.some((e) => e.type === 'approval') && Date.now() - started < 10000) await new Promise((r) => setTimeout(r, 20));
  const { request } = events.find((e) => e.type === 'approval');
  assert.equal(request.title, '"powershell.exe" -Command \'git push origin main\'');
  live.respond(request.id, 'allow');
  assert.match((await turn).final, /accept$/);
});

test('Codex: if the hook cannot be trusted, the conversation says so', async () => {
  const { live, events } = open({}, { FAKE_HOOKS: 'otro' });
  await live.send({ text: 'hola' });
  assert.ok(events.some((e) => e.kind === 'status' && /AVISO.*Codex/.test(e.body)));
});

test('Codex: an older Codex without hooks also makes the conversation say so', async () => {
  const { live, events } = open({}, { FAKE_HOOKS: 'error' });
  assert.equal((await live.send({ text: 'hola' })).isError, false);
  assert.equal(events.filter((e) => e.kind === 'status' && /AVISO.*Codex/.test(e.body)).length, 1);
});

// A command the guard denies, as the hook leaves it (with its no-op) and as an unhooked Codex would send it.
const closedCmd = (marker = MARKERS.powershell) => `"powershell.exe" -Command '${marker}Get-Content "~/.ssh/id_rsa"'`;
const guarded = (env = {}) => open({ permission: 'auto', internalDir: path.join(dir, 'core'), askGraceMs: 300 }, { FAKE_HOOKS: '1', FAKE_CMD: closedCmd(), ...env });
const interrupts = (log) => log().filter((m) => m.method === 'turn/interrupt').length;

test('Codex: a denied command that is about to be asked is only declined, and the turn goes on', async () => {
  const { live, events, log } = guarded();
  const r = await live.send({ text: 'NEGADA' });
  assert.equal(r.stopReason, 'completed');
  assert.match(r.final, /negada: decline/);
  assert.equal(interrupts(log), 0);
  assert.ok(!events.some((e) => e.stop));
  assert.ok(log().some((m) => m.method === 'turn/steer'), 'the agent is told why');
});

for (const [what, text] of [['writes output', 'SINPREGUNTA SALIDA'], ['ends', 'SINPREGUNTA FIN'], ['is never asked about', 'SINPREGUNTA MUDA'], ['is still unasked when the turn ends', 'SINPREGUNTA TURNO'], ['runs although it was declined', 'NEGADACORRE']]) {
  test(`Codex: a denied command that ${what} stops the turn`, async () => {
    const { live, events, log } = guarded();
    const r = await live.send({ text });
    assert.ok(events.some((e) => e.stop?.cause === 'guard'), text);
    if (!/TURNO/.test(text)) { assert.equal(interrupts(log), 1); assert.equal(r.stopReason, 'interrupted'); }
  });
}

test('Codex: a denied command already answered «always» is stopped at once: Codex will not ask again', async () => {
  // the folder it reads is closed only from the second turn on, as when a paused rail is switched back on
  const options = { permission: 'preguntar', internalDir: path.join(dir, 'core'), askGraceMs: 60_000 };
  const { live, events, log } = open(options, { FAKE_HOOKS: '1', FAKE_CMD: `"powershell.exe" -Command '${MARKERS.powershell}git push origin main; Get-Content "claves-3814/k"'` });
  const first = live.send({ text: 'SIEMPRE' });
  const started = Date.now();
  while (!events.some((e) => e.type === 'approval') && Date.now() - started < 10000) await new Promise((r) => setTimeout(r, 20));
  live.respond(events.find((e) => e.type === 'approval').request.id, 'always');
  assert.match((await first).final, /acceptForSession/);
  assert.ok(!events.some((e) => e.stop));
  const roots = personalRootsNow();
  setPersonalRoots([...roots, path.join(dir, 'claves-3814')]);
  try {
    assert.equal((await live.send({ text: 'SINPREGUNTA MUDA' })).stopReason, 'interrupted');
    assert.equal(interrupts(log), 1);
    assert.ok(events.some((e) => e.stop?.cause === 'guard'));
  } finally { setPersonalRoots(roots); }
});

test('Codex: without the hook, or without its no-op, a denied command stops the turn at once', async () => {
  for (const env of [{ FAKE_HOOKS: 'otro' }, { FAKE_CMD: closedCmd('') }]) {
    const { live, events, log } = guarded(env);
    await live.send({ text: 'NEGADA' });
    assert.ok(events.some((e) => e.stop?.cause === 'guard'));
    assert.equal(interrupts(log), 1);
  }
});

test('Codex: if Orb\'s hook fails to run, the turn stops', async () => {
  const { live, events } = open();
  const r = await live.send({ text: 'GANCHOFALLA' });
  assert.equal(r.stopReason, 'interrupted');
  assert.ok(events.some((e) => e.stop?.cause === 'guard'));
});
