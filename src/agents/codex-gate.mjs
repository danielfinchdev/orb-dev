// Makes Codex ask Orb before every command, whatever the user's own Codex rules say. An «allow» rule in
// $CODEX_HOME/rules (Codex adds one each time the user answers «always» in its own apps) runs a command without any
// approval request and outside the sandbox, and view_image reads any file without asking. Orb cannot switch those
// rules off without touching the user's Codex folder, so each conversation adds a PreToolUse hook through the command
// line (nothing is written to disk) which:
//   - puts a no-op in front of each command: no rule matches it any more, so Codex asks Orb as «untrusted» says;
//   - asks Orb's guard before view_image.
// The hook (codex-hook.mjs) talks to this process through a local pipe of its own. The pipe's name is visible in
// Codex's command line and another program of the same user can answer on it, so each answer is signed: the command line
// carries the public key only, there is no secret to read.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN } from '../platform/proc.mjs';
import { pathValues } from './common.mjs';

const SCRIPT = fileURLToPath(new URL('./codex-hook.mjs', import.meta.url));
export const HOOK_WAIT_SEC = 24 * 3600; // the hook waits for the user's answer to a card

// Each one is a statement that does nothing and keeps the command's exit status, in a form that makes Codex treat the
// whole script as one opaque command (a variable in PowerShell, a redirection in a POSIX shell).
export const MARKERS = { powershell: '$null=$null; ', cmd: 'ver>nul & ', posix: 'true </dev/null; ' };
// Codex quotes the command it reports, and inside double quotes it writes «\$».
const MARKED = [/\\?\$null=\\?\$null; /, /ver>nul & /, /true <\/dev\/null; /];
export function unmark(command) {
  const text = String(command ?? '');
  const hit = MARKED.map((re) => re.exec(text)).filter(Boolean).sort((a, b) => a.index - b.index)[0];
  return hit ? text.slice(0, hit.index) + text.slice(hit.index + hit[0].length) : text;
}

export function shellFamily(shell, win = IS_WIN) {
  const name = String(shell ?? '').split(/[\\/]/).pop().toLowerCase().replace(/\.exe$/, '');
  if (!name) return win ? 'powershell' : 'posix';
  if (name === 'cmd') return 'cmd';
  if (name === 'pwsh' || name === 'powershell') return 'powershell';
  return 'posix';
}

// The hook is told the command but not the shell the model picked for it; Codex has already written the whole call to
// the thread's rollout file by then. Not found: the platform's default shell.
export const shellOfCall = (file, callId) => argsOfCall(file, callId)?.shell ?? null;
// The last lines of a rollout, newest first, each as its payload (a cut or foreign line is skipped).
function* rolloutPayloads(file, has) {
  let fd = null; let text = '';
  try {
    fd = fs.openSync(file, 'r');
    const { size } = fs.fstatSync(fd);
    const buffer = Buffer.alloc(Math.min(size, 4 * 1024 * 1024));
    fs.readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    text = buffer.toString('utf8');
  } catch { /* no rollout */ } finally { if (fd != null) fs.closeSync(fd); }
  for (const line of text.split('\n').reverse()) {
    if (!has(line)) continue;
    try { const p = JSON.parse(line).payload; if (p && typeof p === 'object') yield p; } catch { /* a cut or foreign line */ }
  }
}
// The arguments the model gave a tool call, or null when the rollout does not have them.
function argsOfCall(file, callId) {
  const wanted = JSON.stringify(String(callId));
  for (const p of rolloutPayloads(file, (line) => line.includes(wanted))) {
    if (p.call_id !== callId || typeof p.arguments !== 'string') continue;
    try { const args = JSON.parse(p.arguments); if (args && typeof args === 'object') return args; } catch { /* not JSON */ }
  }
  return null;
}
// Whether the model asked for a command to run outside the sandbox: true, false, or null when the rollout does not say.
// The hook is told the command alone. A call has its arguments in the rollout; a model that writes its calls as a
// script («code mode») leaves only that script, so the newest one that names the command is read for the request.
export function askedToLeave(file, callId, command, turnId) {
  const args = argsOfCall(file, callId);
  if (args) return args.sandbox_permissions === 'require_escalated';
  const text = String(command ?? ''); const quoted = JSON.stringify(text).slice(1, -1);
  if (!text) return null;
  for (const p of rolloutPayloads(file, (line) => line.includes('custom_tool_call'))) {
    if (p.type !== 'custom_tool_call' || typeof p.input !== 'string' || !(p.input.includes(text) || p.input.includes(quoted))) continue;
    // a script of an earlier turn says nothing about this call
    const turn = p.internal_chat_message_metadata_passthrough?.turn_id;
    if (turnId && turn && turn !== turnId) return null;
    return /\brequire_escalated\b/.test(p.input);
  }
  return null;
}

// Codex takes a patch sent through the shell as a file change (asked on its own) only when it comes first.
export const APPLY_PATCH = /^\s*apply_?patch\s*<</;

const preToolUse = (decision) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...decision } });
const denyOutput = (reason) => preToolUse({ permissionDecision: 'deny', permissionDecisionReason: reason || 'Orb: not allowed.' });

// The shell tools of Codex (the name depends on the version), and what a tool call of the hook names.
export const isShellTool = (name) => /^(bash|exec_command|unified_exec|shell|shell_command|local_shell)$/i.test(String(name ?? ''));
const PATCH_FILE = /^\s*\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$|^\s*\*\*\* Move to: (.+?)\s*$/gm;
export const patchPaths = (patch) => [...String(patch ?? '').matchAll(PATCH_FILE)].map((m) => (m[1] ?? m[2]).trim());
// → { tool, command, paths } in the words limits() uses (Bash, Edit, Read; any other tool under its own name with the
// paths its input names), or null for a tool that names none. Anything it cannot read is { unreadable: true }.
export function codexToolCall(event) {
  const name = String(event?.tool_name ?? ''); const input = event?.tool_input ?? {};
  if (isShellTool(name)) {
    const command = input.command ?? input.cmd;
    return typeof command === 'string' || Array.isArray(command) ? { tool: 'Bash', command: Array.isArray(command) ? command.join(' ') : command, paths: [] } : { unreadable: true };
  }
  if (name === 'apply_patch') {
    const text = [input.command, input.patch, input.input].find((x) => typeof x === 'string');
    // a patch that names no file cannot be judged
    const paths = text == null ? [] : patchPaths(text);
    return paths.length ? { tool: 'Edit', command: '', paths } : { unreadable: true };
  }
  if (name === 'view_image') return typeof input.path === 'string' && input.path ? { tool: 'Read', command: '', paths: [path.resolve(event.cwd || '.', input.path)] } : { unreadable: true };
  // a connector's tool (a filesystem server, say) reads and writes in its own process, past the sandbox
  const paths = pathValues(input);
  return paths.length ? { tool: name, command: '', paths } : null;
}

// A command goes on with the no-op in front (under the name its tool gives the command), or as it is when it is a patch.
function marked(event, win) {
  const input = event.tool_input ?? {};
  const key = typeof input.command === 'string' ? 'command' : typeof input.cmd === 'string' ? 'cmd' : null;
  if (!key || APPLY_PATCH.test(input[key])) return null;
  const marker = MARKERS[shellFamily(shellOfCall(event.transcript_path, event.tool_use_id), win)];
  return preToolUse({ permissionDecision: 'allow', updatedInput: { ...input, [key]: `${marker}${input[key]}` } });
}

// The hook of a native mode: judge(call) → null to go on, or the reason it may not (a question to the owner is asked inside
// it). A command goes on with the no-op in front, so that a rule of the user's own «allow» (which would run it outside the
// sandbox) no longer matches it; a patch sent through the shell and every other tool go on as they are.
export async function nativeHookOutput(event, { judge, win = IS_WIN }) {
  const call = codexToolCall(event);
  if (!call) return null;
  if (call.unreadable) return denyOutput('Orb: unreadable call.');
  const why = await judge(call, event);
  if (why != null) return denyOutput(why);
  return call.tool === 'Bash' ? marked(event, win) : null;
}

// What the hook answers for one event. check(file) → null to let view_image read it, or the reason it may not.
export async function hookOutput(event, { check, cwd, win = IS_WIN }) {
  const input = event?.tool_input ?? {};
  if (event?.tool_name === 'view_image') {
    const file = typeof input.path === 'string' && input.path ? path.resolve(event.cwd || cwd || '.', input.path) : null;
    const why = file ? await check(file) : 'view_image: no path';
    return why == null ? null : denyOutput(why);
  }
  if (!isShellTool(event?.tool_name)) return null;
  return typeof (input.command ?? input.cmd) === 'string' ? marked(event, win) : denyOutput('Orb: unreadable command.');
}

// Quoted for the shell Codex runs hooks with: PowerShell on Windows, a POSIX shell elsewhere.
export function hookCommand(pipe, { key, win = IS_WIN, node = process.execPath, script = SCRIPT } = {}) {
  const q = win ? (s) => `'${String(s).replaceAll("'", "''")}'` : (s) => `'${String(s).replaceAll("'", `'\\''`)}'`;
  return `${win ? '& ' : ''}${q(node)} ${q(script)} ${q(pipe)}${key ? ` ${q(key)}` : ''}`;
}

// One per live session. decide(event) → the hook's output (null: no objection); anything it throws is a «deny».
export function createGate({ decide, log = () => {} }) {
  const tag = `orb-codex-${crypto.randomBytes(12).toString('hex')}`;
  const pipe = IS_WIN ? `\\\\.\\pipe\\${tag}` : path.join(os.tmpdir(), `${tag}.sock`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const command = hookCommand(pipe, { key: publicKey.export({ type: 'spki', format: 'der' }).toString('base64url') });
  const sockets = new Set();
  const server = net.createServer((socket) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {});
    let text = ''; let got = false;
    socket.setEncoding('utf8');
    socket.on('data', async (chunk) => {
      if (got) return;
      text += chunk;
      if (text.length > 8_000_000) return socket.destroy();
      const end = text.indexOf('\n'); if (end < 0) return;
      got = true;
      const request = text.slice(0, end);
      let output;
      try { output = await decide(JSON.parse(request).event); } catch (error) { log(`codex hook: ${error?.message ?? error}`); output = denyOutput('Orb could not check this action.'); }
      // Signed together with the request (its nonce included): the answer holds for this one question only.
      const body = JSON.stringify(output ?? null);
      const sig = crypto.sign(null, Buffer.from(`${request}\n${body}`), privateKey).toString('base64url');
      if (!socket.destroyed) socket.end(`{"output":${body},"sig":"${sig}"}`);
    });
  });
  server.on('error', (error) => log(`codex hook: ${error.message}`));
  return {
    pipe, command,
    // app-server's options: hooks are switched on even if the user's config turns them off. No terminal sessions: what
    // is typed into a running one (write_stdin) reaches neither the hook nor an approval; without a TTY stdin is closed.
    args: ['-c', 'features.hooks=true', '-c', 'features.unified_exec_tty=false', '-c',`hooks.PreToolUse=[{matcher=".*",hooks=[{type="command",command=${JSON.stringify(command)},timeout=${HOOK_WAIT_SEC}}]}]`],
    listen: () => new Promise((resolve, reject) => { server.once('error', reject); server.listen(pipe, () => { server.unref(); resolve(); }); }),
    // Codex ignores a hook nobody has reviewed. Only Orb's own is marked as trusted (by the hash Codex gives for it),
    // in the thread's config: never «bypass_hook_trust», which would also run a project's unreviewed hooks.
    // → the thread's config, or null if Codex does not list the hook.
    async trust(peer, cwd) {
      const r = await peer.request('hooks/list', { cwds: [cwd] }, { timeoutMs: 15000 });
      const mine = (r?.data ?? []).flatMap((d) => d.hooks ?? []).find((h) => h.source === 'sessionFlags' && h.command === command);
      return mine?.key && mine.currentHash ? { 'hooks.state': { [mine.key]: { trusted_hash: mine.currentHash } } } : null;
    },
    close() { for (const s of sockets) s.destroy(); try { server.close(); } catch { /* never listened */ } },
  };
}
