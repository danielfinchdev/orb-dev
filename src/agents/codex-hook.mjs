// Codex's PreToolUse hook: relays the event to the Orb engine that started this Codex (codex-gate.mjs) and prints its
// answer. Run by Codex as `node codex-hook.mjs <pipe>`. Codex goes ahead when a hook crashes or times out, so every
// failure here has to end in an explicit «deny».
import net from 'node:net';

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

const chunks = [];
process.stdin.on('data', (c) => chunks.push(c));
process.stdin.on('error', deny);
process.stdin.on('end', () => {
  const body = Buffer.concat(chunks).toString('utf8').replace(/^﻿/, '');
  let event; try { event = JSON.parse(body); } catch { return deny(); }
  const socket = net.connect(process.argv[2]);
  let reply = '';
  socket.setEncoding('utf8');
  socket.on('connect', () => socket.write(`${JSON.stringify(event)}\n`));
  socket.on('data', (c) => { reply += c; });
  socket.on('error', deny);
  socket.on('close', () => {
    let r; try { r = JSON.parse(reply); } catch { return deny(); }
    if (!r || !('output' in r)) return deny();
    return answer(r.output);
  });
});
