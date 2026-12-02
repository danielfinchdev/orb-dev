// Live sessions with the agents: one process per conversation that stays open between turns, instead of one
// process per message. Every agent adapter returns an object with the same shape, so sessions, tasks and the assistant
// do not care which agent is behind it:
//
//   live.send({ text, images })   → Promise<TurnResult>   one turn; resolves when the agent finishes it
//   live.steer({ text })          → boolean               adds a message to the running turn (when the agent can)
//   live.interrupt()                                      stops the running turn (the session stays open)
//   live.respond(requestId, decision)                     answers an approval request: 'allow' | 'always' | 'deny'
//   live.setModel(model) / live.setPermission(p)          for the next turns (when the agent can)
//   live.close()                                          ends the process
//   live.sessionId                                        the agent's own conversation id (to resume it later)
//   live.caps                                             { steer, approvals, fork, interrupt, context }
//
// Events go to onEvent(ev):
//   { type: 'item', role, kind, body }        what the window shows (same items as before: text, reasoning, tool…)
//   { type: 'delta', text }                   streamed text of the answer being written (not stored)
//   { type: 'session', id }                   the agent's conversation id
//   { type: 'approval', request }             { id, tool, title, input, kind } waiting for respond()
//   { type: 'approval_done', id, decision }
//   { type: 'context', used, size }           how full the context window is
//   { type: 'limit', resetAt, message }       the account hit its usage limit (resetAt: ms epoch or null)
//   { type: 'exit', code, stderr }            the process ended
// TurnResult: { final, text, isError, stopReason, usage, limit }
import { spawn } from 'node:child_process';
import { killTree, cleanEnv } from '../platform/proc.mjs';
import { tr } from '../platform/context.mjs';

const DECISIONS = ['allow', 'always', 'deny'];

// A turn that finishes once: send() returns its promise, the adapter calls finish() when the agent says it is over.
export class Turn {
  constructor() {
    this.text = ''; this.final = ''; this.isError = false; this.usage = null; this.stopReason = null; this.limit = null; this.done = false;
    this.promise = new Promise((resolve) => { this.resolve = resolve; });
  }
  addText(t) { if (t && t.trim()) this.text += (this.text ? '\n\n' : '') + t.trim(); }
  finish(patch = {}) {
    if (this.done) return; this.done = true;
    Object.assign(this, patch);
    if (!this.final) this.final = this.text;
    this.resolve({ final: this.final, text: this.text, isError: this.isError, stopReason: this.stopReason, usage: this.usage, limit: this.limit });
  }
}

// Orb's variables named like a token or a key ({"ORB_…TOKEN":"…"} or {"name":"ORB_…KEY","value":"…"}) stay out of the session logs.
const LOGGED_SECRET = /(ORB_[A-Z_]*(?:TOKEN|KEY)"(?:\s*,\s*"value")?\s*:\s*")[^"]*/g;

// what Orb hands an agent's MCP servers in their env (tickets; a connector's keys if any reach here) never gets to a
// session log, whatever the variable is called: the log hides those values themselves.
// extra: more values to hide (the agent's own API key from the vault: it is in its environment, so its stderr may echo it).
export function maskingValues(values = []) {
  const list = [...new Set((values ?? []).map(String).filter((v) => v.length >= 8))];
  const mask = list.length ? (text) => list.reduce((t, v) => t.split(v).join('***'), String(text ?? '')) : null;
  return Object.assign(mask ?? ((text) => String(text ?? '')), { active: Boolean(mask) });
}
export function hidingEnvValues(log, servers, extra = []) {
  const mask = maskingValues([...Object.values(servers ?? {}).flatMap((s) => Object.values(s?.env ?? {})), ...(extra ?? [])]);
  return mask.active ? (line) => log(mask(line)) : log;
}

// JSON-RPC 2.0 over a child's stdin/stdout, one message per line (Codex app-server and ACP agents).
export class JsonRpcPeer {
  constructor(child, { onNotification = () => {}, onRequest = async () => { throw new Error(tr('sys.agents.notSupported')); }, log = () => {} } = {}) {
    this.child = child; this.onNotification = onNotification; this.onRequest = onRequest; this.log = log;
    this.nextId = 1; this.pending = new Map(); this.buffer = ''; this.closed = false;
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      this.buffer += chunk;
      let nl;
      while ((nl = this.buffer.indexOf('\n')) >= 0) { const line = this.buffer.slice(0, nl).trim(); this.buffer = this.buffer.slice(nl + 1); if (line) { try { this.handle(line); } catch (error) { this.log(`mensaje del agente: ${error.stack}`); } } } // a handler that throws must not drop the lines after it (turn/completed among them)
      if (this.buffer.length > 16 * 1024 * 1024) this.buffer = ''; // a runaway line must not eat the memory
    });
    child.stdin.on('error', () => {});
  }
  handle(line) {
    let msg; try { msg = JSON.parse(line); } catch { this.log(`línea no JSON: ${line.slice(0, 200)}`); return; }
    this.log(line);
    if (msg.id != null && msg.method) { // a request from the agent
      Promise.resolve().then(() => this.onRequest(msg.method, msg.params ?? {}, msg.id))
        .then((result) => this.write({ jsonrpc: '2.0', id: msg.id, result: result ?? null }))
        .catch((error) => this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String(error?.message ?? error) } }));
      return;
    }
    if (msg.id != null) { // a response to one of ours
      const p = this.pending.get(msg.id); if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) { const e = new Error(msg.error.message ?? 'error'); e.code = msg.error.code; e.data = msg.error.data; p.reject(e); } else p.resolve(msg.result);
      return;
    }
    if (msg.method) this.onNotification(msg.method, msg.params ?? {});
  }
  write(obj) {
    if (this.closed) return;
    const text = JSON.stringify(obj);
    this.log(`→ ${text.replace(LOGGED_SECRET, '$1***').slice(0, 2000)}`);
    try { this.child.stdin.write(`${text}\n`); } catch { /* closed */ }
  }
  request(method, params, { timeoutMs = 0 } = {}) {
    if (this.closed) return Promise.reject(new Error(tr('sys.agents.disconnected')));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeoutMs ? setTimeout(() => { this.pending.delete(id); reject(new Error(tr('sys.agents.noReply', { method }))); }, timeoutMs) : null;
      this.pending.set(id, { resolve: (v) => { if (timer) clearTimeout(timer); resolve(v); }, reject: (e) => { if (timer) clearTimeout(timer); reject(e); } });
      this.write({ jsonrpc: '2.0', id, method, params });
    });
  }
  notify(method, params) { this.write({ jsonrpc: '2.0', method, params }); }
  close(reason = tr('sys.agents.closed')) {
    if (this.closed) return; this.closed = true;
    for (const p of this.pending.values()) p.reject(new Error(reason));
    this.pending.clear();
  }
}

// Starts an agent's process for a live session: no shell, clean environment, stderr kept for error messages.
export function spawnAgent(cmd, args, { cwd, env = {}, log = () => {} } = {}) {
  // on Linux and macOS in a process group of its own (detached), so killTree stops its children too.
  const child = spawn(cmd, args, { cwd, env: cleanEnv(env), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
  let stderr = '';
  child.stderr.setEncoding('utf8');
  // logged by whole lines: a key the program echoes may arrive split between two chunks, and the log's masking works per entry
  let partial = '';
  child.stderr.on('data', (c) => {
    stderr = (stderr + c).slice(-8000);
    partial += c;
    const cut = partial.lastIndexOf('\n');
    if (cut >= 0) { log(`stderr: ${partial.slice(0, cut + 1)}`); partial = partial.slice(cut + 1); }
    else if (partial.length > 8000) { log(`stderr: ${partial}`); partial = ''; }
  });
  child.on('close', () => { if (partial) { log(`stderr: ${partial}`); partial = ''; } });
  child.stderrText = () => stderr;
  return child;
}

// A process is over once its pipes are closed too ('close'): at 'exit' its last output (a usage-limit notice) may
// still be on the way. A grandchild that inherited the pipes can hold them open for good, so after 'exit' they only get
// a short grace and are then dropped. A program that never started has no 'exit' and is left to its 'error' handler.
export const PIPE_GRACE_MS = 2000;
export function onProcessEnd(child, done, { graceMs = PIPE_GRACE_MS } = {}) {
  let exited = false; let ended = false; let timer = null;
  const end = (code) => { if (ended) return; ended = true; clearTimeout(timer); done(code); };
  child.once('exit', (code) => {
    exited = true;
    timer = setTimeout(() => { child.stdout?.destroy?.(); child.stderr?.destroy?.(); end(code); }, graceMs);
  });
  child.once('close', (code) => { if (exited) end(code); });
}

// Pending approval requests of one live session: the adapter registers each request with how to answer it; respond()
// resolves it. Requests are cleared (denied) when the turn is interrupted or the process ends.
export class Approvals {
  constructor(onEvent) { this.onEvent = onEvent; this.waiting = new Map(); }
  // request.raw: the whole command as the agent sent it, kept in memory only (never enumerable, so never stored or sent) for
  // the engine to judge; what the card shows may be clipped or redacted.
  // request.once: one of Orb's fixed limits asked it (publishing), which asks every time, so «always» is only this once.
  ask({ raw, ...shown }) {
    const request = Object.defineProperty(shown, 'raw', { value: typeof raw === 'string' ? raw : null, enumerable: false });
    if (!request.once) delete request.once;
    // a repeated id would drop the first promise and leave its turn waiting for ever: the older request is denied
    if (this.waiting.has(request.id)) this.respond(request.id, 'deny');
    return new Promise((resolve) => {
      this.waiting.set(request.id, { resolve, once: Boolean(request.once) });
      this.onEvent({ type: 'approval', request });
    });
  }
  respond(id, decision) {
    const { resolve, once } = this.waiting.get(id) ?? {}; if (!resolve) return false;
    this.waiting.delete(id);
    const d = !DECISIONS.includes(decision) ? 'deny' : once && decision === 'always' ? 'allow' : decision;
    this.onEvent({ type: 'approval_done', id, decision: d });
    resolve(d);
    return true;
  }
  clear() { for (const id of [...this.waiting.keys()]) this.respond(id, 'deny'); }
}

export { killTree };
