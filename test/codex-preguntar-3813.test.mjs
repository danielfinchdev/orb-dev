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
function runHook(pipe, stdin) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(root, 'src', 'agents', 'codex-hook.mjs'), pipe], { stdio: ['pipe', 'pipe', 'inherit'] });
    let out = ''; child.stdout.on('data', (c) => { out += c; });
    child.on('close', (code) => resolve({ code, out }));
    child.stdin.end(stdin);
  });
}

test('Codex: the hook relays Orb\'s answer, and denies when it cannot', async () => {
  const gate = createGate({ decide: async (event) => (event.tool_name === 'Bash' ? { eco: event.tool_input.command } : event.tool_name === 'rota' ? Promise.reject(new Error('x')) : null) });
  await gate.listen();
  try {
    const ok = await runHook(gate.pipe, JSON.stringify(bash('dir añadido')));
    assert.equal(ok.code, 0); assert.match(ok.out, /^[\x00-\x7f]+$/, 'ASCII only, for PowerShell');
    assert.deepEqual(JSON.parse(ok.out), { eco: 'dir añadido' });
    assert.deepEqual(await runHook(gate.pipe, JSON.stringify({ tool_name: 'nada' })), { code: 0, out: '' });
    for (const bad of [JSON.stringify({ tool_name: 'rota' }), 'not json']) assert.equal(JSON.parse((await runHook(gate.pipe, bad)).out).hookSpecificOutput.permissionDecision, 'deny');
  } finally { gate.close(); }
  const gone = await runHook(gate.pipe, JSON.stringify(bash('dir')));
  assert.equal(gone.code, 0); assert.equal(JSON.parse(gone.out).hookSpecificOutput.permissionDecision, 'deny', 'no Orb, no command');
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

test('Codex: if Orb\'s hook fails to run, the turn stops', async () => {
  const { live, events } = open();
  const r = await live.send({ text: 'GANCHOFALLA' });
  assert.equal(r.stopReason, 'interrupted');
  assert.ok(events.some((e) => e.stop?.cause === 'guard'));
});
