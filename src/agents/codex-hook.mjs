// Codex's PreToolUse hook: relays the event to the Orb engine that started this Codex (codex-gate.mjs) and prints its
// answer. Run by Codex as `node codex-hook.mjs <pipe> <key>`. Codex goes ahead when a hook crashes or times out, so
// every failure here has to end in an explicit «deny». Whoever answers on the pipe has to prove it is that engine
// (a signature checked with <key>), and a command only goes on with the no-op in front or as a patch.
import crypto from 'node:crypto';
import net from 'node:net';
import { APPLY_PATCH, MARKERS, isShellTool } from './codex-gate.mjs';

// Shorter than the hook's own timeout (codex-gate.mjs), which Codex would treat as «no objection».
const GIVE_UP_MS = 23 * 3600_000;

let done = false;
// ASCII only: on Windows Codex runs hooks through PowerShell, which re-encodes what the program prints.
const ascii = (value) => JSON.stringify(value).replace(/[\u007f-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
function answer(output) {
  if (done) return; done = true;
  if (!output) process.exit(0);
  process.stdout.write(ascii(output), () => process.exit(0));
}
const deny = () => answer({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'Orb could not check this action, so it is not allowed.' } });
process.on('uncaughtException', deny);
setTimeout(deny, GIVE_UP_MS);

// Whether a signed answer is one this event can have.
function acceptable(event, output) {
  if (output?.hookSpecificOutput?.permissionDecision === 'deny') return true;
  if (!isShellTool(event?.tool_name)) return output === null;
  const command = event.tool_input?.command ?? event.tool_input?.cmd;
  if (typeof command !== 'string') return false;
  if (output === null) return APPLY_PATCH.test(command);
  const { permissionDecision, updatedInput } = output?.hookSpecificOutput ?? {};
  return permissionDecision === 'allow' && Object.values(MARKERS).some((m) => updatedInput?.command === `${m}${command}` || updatedInput?.cmd === `${m}${command}`);
}

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', deny);
process.stdin.on('end', () => {
  const body = Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '');
  let event; try { event = JSON.parse(body); } catch { return deny(); }
  let key; try { key = crypto.createPublicKey({ key: Buffer.from(process.argv[3], 'base64url'), format: 'der', type: 'spki' }); } catch { return deny(); }
  const request = JSON.stringify({ nonce: crypto.randomBytes(16).toString('base64url'), event });
  const socket = net.connect(process.argv[2]);
  let reply = '';
  socket.setEncoding('utf8');
  socket.on('connect', () => socket.write(`${request}\n`));
  socket.on('data', (c) => { reply += c; });
  socket.on('error', deny);
  socket.on('close', () => {
    let r; try { r = JSON.parse(reply); } catch { return deny(); }
    if (!r || !('output' in r) || typeof r.sig !== 'string') return deny();
    const signed = Buffer.from(`${request}\n${JSON.stringify(r.output)}`);
    if (!crypto.verify(null, signed, key, Buffer.from(r.sig, 'base64url')) || !acceptable(event, r.output)) return deny();
    return answer(r.output);
  });
});
