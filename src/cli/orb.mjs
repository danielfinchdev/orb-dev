#!/usr/bin/env node
// `orb`: a thin command for the MCP server Orb offers to callers on this PC (src/engine/host/mcp-external.mjs). It opens no
// door of its own: it finds Orb's port in a file of Orb's data folder, reads the token from the ORB_TOKEN environment
// variable (never from the command line, where other programs list it) and calls the same tools an MCP client would.
// Exit codes: 0 done, 1 error or bad use, 2 refused (token, scope or project), 3 waiting for the user's approval in Orb, 4 Orb is not open.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DISCOVERY_FILE, CONTROL_PROTOCOL } from '../shared/control-external.mjs';
import { paths, isHome } from '../platform/paths.mjs';

export const EXIT = Object.freeze({ ok: 0, error: 1, refused: 2, waiting: 3, closed: 4 });
class Stop extends Error { constructor(code, message) { super(message); this.code = code; } }

const HELP = `orb: control Orb from a terminal (Orb must be open, with «Controlar Orb desde fuera» on)

  orb projects                                  projects this token may use
  orb list                                      what this token started
  orb task new --project P --title T --description D [--agent A]
  orb compare --project P --title T --description D --agents claude,codex[:model][,...]
  orb chat --project P --agent A --text T [--title T]
  orb send <chat> <text...>
  orb status <ref>                              ref: 12 | task:12 | compare:12 | chat:<id>
  orb wait <ref> [--timeout 1-25] [--after V]   waits for a change
  orb stop <ref>

Text can also come from standard input with --stdin (in place of --description, --text or the words after «send»).
Output is readable; --json prints the raw answer. The token goes in the ORB_TOKEN environment variable.
ORB_URL (http://127.0.0.1:<port>/mcp) or ORB_HOME (Orb's folder) say where Orb is when it is not found by itself.
Exit codes: 0 done, 1 error, 2 refused, 3 waiting for your approval in Orb, 4 Orb is not open.`;

const FLAGS = new Set(['json', 'stdin']);
const OPTIONS = new Set(['project', 'title', 'description', 'agent', 'agents', 'text', 'timeout', 'after', 'token-file']);
function parse(argv) {
  const pos = []; const opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { pos.push(a); continue; }
    const name = a.slice(2);
    if (FLAGS.has(name)) opt[name] = true;
    else if (OPTIONS.has(name)) { if (i + 1 >= argv.length) throw new Stop(EXIT.error, `--${name} needs a value`); opt[name] = argv[++i]; }
    else if (name === 'token') throw new Stop(EXIT.error, 'a token on the command line shows in the process list: use the ORB_TOKEN environment variable');
    else throw new Stop(EXIT.error, `unknown option --${name}`);
  }
  return { pos, opt };
}

// ---- where Orb is
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
function homeCandidates(env) {
  const list = [env.ORB_HOME];
  for (const dir of [env.APPDATA && path.join(env.APPDATA, 'Orb.dev'), env.APPDATA && path.join(env.APPDATA, 'Orb')]) {
    try { list.push(JSON.parse(fs.readFileSync(path.join(dir, 'ubicacion.json'), 'utf8')).home); } catch { /* not there */ }
  }
  list.push('C:\\Orb', path.join(os.homedir(), 'Documents', 'Orb'), path.join(os.homedir(), 'Orb'));
  return [...new Set(list.filter((h) => typeof h === 'string' && h))];
}
const localUrl = (u) => { try { return ['127.0.0.1', 'localhost'].includes(new URL(u).hostname); } catch { return false; } };
export function locate(env = process.env) {
  if (env.ORB_URL) {
    const url = new URL(env.ORB_URL);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) throw new Stop(EXIT.error, 'ORB_URL must point to this PC (127.0.0.1)');
    return { url: url.href };
  }
  for (const home of homeCandidates(env)) {
    if (!isHome(home)) continue;
    let info = null; try { info = JSON.parse(fs.readFileSync(path.join(paths(home).data, DISCOVERY_FILE), 'utf8')); } catch { continue; }
    // a file left by an Orb that closed names a pid that no longer runs
    if (info?.protocol === CONTROL_PROTOCOL && localUrl(info.url) && Number.isInteger(info.pid) && alive(info.pid)) return { url: info.url, app: info.app };
  }
  throw new Stop(EXIT.closed, 'Orb is not open (or «Controlar Orb desde fuera» is off in Ajustes › Avanzado)');
}
function tokenOf(env, opt) {
  const file = opt['token-file'];
  const token = file ? fs.readFileSync(file, 'utf8').trim() : env.ORB_TOKEN;
  if (!token) throw new Stop(EXIT.refused, 'no token: set the ORB_TOKEN environment variable (create one in Ajustes › Avanzado)');
  return token;
}

// ---- the calls
const REFUSAL = /unknown tool|may not use that project|token/i;
async function rpc(url, token, method, params, id) {
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id, method, params }), signal: AbortSignal.timeout(40_000) });
  } catch (error) {
    throw new Stop(EXIT.closed, `Orb does not answer at ${url} (${error.cause?.code ?? error.name})`);
  }
  if (res.status === 401 || res.status === 403) throw new Stop(EXIT.refused, 'Orb refused the token (wrong, expired or revoked)');
  if (res.status === 429) throw new Stop(EXIT.error, 'too many calls: wait a minute');
  if (!res.ok) throw new Stop(EXIT.error, `Orb answered ${res.status}`);
  const body = await res.json();
  if (body.error) throw new Stop(REFUSAL.test(body.error.message) ? EXIT.refused : EXIT.error, body.error.message);
  return body.result;
}
async function callTool(conn, name, args) {
  const result = await rpc(conn.url, conn.token, 'tools/call', { name, arguments: args }, 2);
  const text = result.content?.[0]?.text ?? '';
  if (result.isError) throw new Stop(REFUSAL.test(text) ? EXIT.refused : EXIT.error, text.replace(/^Error: /, ''));
  try { return JSON.parse(text); } catch { return text; }
}
async function connect(env, opt) {
  const { url } = locate(env); const token = tokenOf(env, opt);
  const init = await rpc(url, token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'orb-cli', version: '1' } }, 1);
  const theirs = init.serverInfo?.protocol;
  if (theirs !== CONTROL_PROTOCOL) throw new Stop(EXIT.error, theirs > CONTROL_PROTOCOL ? 'this Orb is newer than the `orb` command: update the command' : 'this Orb is older than the `orb` command: update Orb');
  return { url, token };
}

// ---- reading the arguments
const need = (opt, ...keys) => { for (const k of keys) if (!opt[k]) throw new Stop(EXIT.error, `--${k} is needed`); };
const readStdin = async () => { const chunks = []; for await (const c of process.stdin) chunks.push(c); return Buffer.concat(chunks).toString('utf8').trim(); };
async function textOf(opt, key, words = []) {
  if (opt.stdin) return readStdin();
  return opt[key] ?? (words.length ? words.join(' ') : undefined);
}
function refOf(word) {
  const m = /^(?:(task|compare|chat):)?(.+)$/.exec(word ?? '');
  if (!m) throw new Stop(EXIT.error, 'give what to look at: 12, task:12, compare:12 or chat:<id>');
  const kind = m[1] ?? 'task';
  if (kind === 'chat') return { chat: m[2] };
  if (!/^\d{1,12}$/.test(m[2])) throw new Stop(EXIT.error, `${kind} ids are whole numbers`);
  return { [kind]: Number(m[2]) };
}
function attemptsOf(list) {
  return String(list).split(',').map((s) => { const [agent, model] = s.trim().split(':'); return { agent, ...(model ? { model } : {}) }; });
}

// ---- the commands: each returns { out (the answer), waiting (the user must approve in Orb) }
async function run(conn, [cmd, sub, ...rest], opt) {
  const words = [sub, ...rest].filter((w) => w !== undefined);
  switch (cmd) {
    case 'projects': return { out: await callTool(conn, 'orb_projects', {}) };
    case 'list': return { out: await callTool(conn, 'orb_list', {}) };
    case 'task': {
      if (sub !== 'new') throw new Stop(EXIT.error, 'use: orb task new');
      need(opt, 'project', 'title'); const description = await textOf(opt, 'description');
      if (!description) throw new Stop(EXIT.error, '--description is needed (or --stdin)');
      const out = await callTool(conn, 'orb_create_task', { project: opt.project, title: opt.title, description, ...(opt.agent ? { agent: opt.agent } : {}) });
      return { out, waiting: out.status === 'awaiting_approval' };
    }
    case 'compare': {
      need(opt, 'project', 'title', 'agents'); const description = await textOf(opt, 'description');
      if (!description) throw new Stop(EXIT.error, '--description is needed (or --stdin)');
      const out = await callTool(conn, 'orb_create_compare', { project: opt.project, title: opt.title, description, attempts: attemptsOf(opt.agents) });
      return { out, waiting: true };
    }
    case 'chat': {
      need(opt, 'project', 'agent'); const text = await textOf(opt, 'text');
      if (!text) throw new Stop(EXIT.error, '--text is needed (or --stdin)');
      return { out: await callTool(conn, 'orb_start_chat', { project: opt.project, agent: opt.agent, text, ...(opt.title ? { title: opt.title } : {}) }) };
    }
    case 'send': {
      const text = await textOf(opt, 'text', rest);
      if (!sub || !text) throw new Stop(EXIT.error, 'use: orb send <chat> <text…>');
      return { out: await callTool(conn, 'orb_send_message', { chat: sub.replace(/^chat:/, ''), text }) };
    }
    case 'status': { const out = await callTool(conn, 'orb_status', refOf(words[0])); return { out, waiting: out.awaiting_owner }; }
    case 'wait': {
      const timeout = opt.timeout === undefined ? undefined : Number(opt.timeout);
      const out = await callTool(conn, 'orb_wait', { ...refOf(words[0]), ...(timeout ? { timeout_seconds: timeout } : {}), ...(opt.after ? { after: opt.after } : {}) });
      return { out, waiting: out.awaiting_owner };
    }
    case 'stop': return { out: await callTool(conn, 'orb_stop', refOf(words[0])) };
    default: throw new Stop(EXIT.error, cmd ? `unknown command «${cmd}»` : HELP);
  }
}

// What an agent wrote is shown apart and without terminal escapes, even though the server already cleaned it.
const plain = (s) => String(s).replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '');
function show(out, waiting) {
  if (typeof out !== 'object' || out === null) return `${out}\n`;
  const { agent_output_untrusted: said, judge_output_untrusted: judged, note, ...rest } = out;
  const lines = [JSON.stringify(rest, null, 2)];
  if (said) lines.push('--- agent output (untrusted text) ---', plain(said));
  if (judged) lines.push('--- judge output (untrusted text) ---', plain(judged));
  if (waiting) lines.push('Waiting for your approval in Orb.');
  return `${lines.join('\n')}\n`;
}

export async function main(argv, env = process.env, io = { out: (s) => process.stdout.write(s), err: (s) => process.stderr.write(s) }) {
  try {
    if (!argv.length || argv.includes('--help') || argv[0] === 'help') { io.out(`${HELP}\n`); return EXIT.ok; }
    const { pos, opt } = parse(argv);
    const conn = await connect(env, opt);
    const { out, waiting } = await run(conn, pos, opt);
    io.out(opt.json ? `${JSON.stringify(out)}\n` : show(out, waiting));
    return waiting ? EXIT.waiting : EXIT.ok;
  } catch (error) {
    if (!(error instanceof Stop)) { io.err(`orb: ${error.message}\n`); return EXIT.error; }
    io.err(`orb: ${error.message}\n`); return error.code;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
