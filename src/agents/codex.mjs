// Codex adapter: a live session through "codex app-server" (JSON-RPC over stdio, the protocol of Codex's own
// apps): one process per conversation, a thread that stays open, streamed answers, steer, interrupt,
// approval requests answered by the guard, native fork, context and the account's real usage limits.
// It uses the user's own login (CODEX_HOME, ~/.codex by default): ChatGPT or API key, the app never reads auth.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IS_WIN, firstFile, inPath, npmPrefixes, appDataDirs, userHome, discoverDir, cleanEnv } from '../platform/proc.mjs';
import { clip, describeInput, TYPES_TEXT } from './common.mjs';
import { Turn, Approvals, JsonRpcPeer, spawnAgent, killTree, hidingEnvValues, onProcessEnd } from './live.mjs';
import { decide } from '../domain/security/guard.mjs';
import { asOldGuard, usesNative, codexMode, lowerThan, MODES } from '../domain/security/native-modes.mjs';
import { limits, publishing } from '../domain/security/limits.mjs';
import { isOrbData } from '../domain/security/guard.mjs';
import { searchExempt } from '../domain/security/guard/exemptions.mjs';
import { closedFolders } from '../domain/security/claude-rules.mjs';
import { gitPushBarrier, gitFolders } from '../domain/security/git-barrier.mjs';
import { translate } from '../shared/i18n.mjs';
import { identityFromCodex } from './identity.mjs';
import { askedToLeave, createGate, hookOutput, nativeHookOutput, unmark } from './codex-gate.mjs';
import { PROFILE_OF, profileArgs, profilePath, envArgs, narrowsEnvironment, fitsCommandLine } from './codex-profile.mjs';
import { tr } from '../platform/context.mjs';

// Who connects to the app-server (def. 11: the product's version, read from Orb's own package.json).
const CLIENT = { name: 'orb_dev', title: 'Orb', version: (() => { try { return JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version; } catch { return '0.0.0'; } })() };

export const id = 'codex';
export const label = 'Codex';
export const kind = 'app-server';
export const caps = { images: true, steer: true, fork: true, approvals: true, models: true, context: true, compact: true };

export function detect(cfg = {}) {
  const vendor = (dir) => ['x86_64-pc-windows-msvc', 'aarch64-pc-windows-msvc'].flatMap((triple) => ['codex-win32-x64', 'codex-win32-arm64'].map((p) =>
    path.join(dir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', p, 'vendor', triple, 'bin', 'codex.exe')));
  // The Codex app also leaves its CLI in <Local>\OpenAI\Codex\bin\<build>\codex.exe (the newest build wins).
  const appBuilds = (local) => { const base = path.join(local, 'OpenAI', 'Codex', 'bin'); try { return fs.readdirSync(base).map((b) => path.join(base, b, 'codex.exe')).filter((f) => firstFile([f])).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs); } catch { return []; } };
  // on Linux and macOS Orb installs it for the user only (npm --prefix ~/.local): its bin folder may not be in PATH.
  const candidates = [cfg.path, ...inPath('codex'), ...(IS_WIN ? [...npmPrefixes('codex').flatMap(vendor), ...appDataDirs().flatMap((d) => appBuilds(d.local))] : [path.join(userHome(), '.local', 'bin', 'codex')])];
  const cmd = firstFile(candidates);
  return cmd ? { cmd, pre: [] } : null;
}

export const codexHome = () => process.env.CODEX_HOME || path.join(userHome(), '.codex');
export function loginState() { return firstFile([path.join(codexHome(), 'auth.json')]) ? 'si' : 'no'; }
export const loginCommand = (exe) => ({ cmd: exe.cmd, args: [...exe.pre, 'login'] });
// signs in without a console (src/agents/login.mjs: account/login/start over app-server).
export const windowlessLogin = true;

// whose account a session folder holds, asked to Codex itself (account/read; auth.json is never opened): the plan
// and a short fingerprint of the account, so «Buscar y añadir» does not offer the same subscription twice. The e-mail
// never leaves this function. null if Codex does not answer.
export async function accountInfo(exe, dir, { timeoutMs = 20000 } = {}) {
  let child; let peer;
  try {
    child = spawnAgent(exe.cmd, [...exe.pre, 'app-server'], { cwd: os.tmpdir(), env: { CODEX_HOME: dir }, log: () => {} });
    peer = new JsonRpcPeer(child, { onNotification: () => {}, onRequest: async () => ({}), log: () => {} });
    child.on('error', () => peer.close()); // a program that cannot start fails the requests instead of crashing the engine
    await peer.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } }, { timeoutMs });
    peer.notify('initialized', {});
    const r = await peer.request('account/read', { refreshToken: false }, { timeoutMs });
    // an answer without an account (signed out) is not «no answer»: it holds no login
    if (!r || typeof r !== 'object') return null;
    return identityFromCodex(r.account ?? {});
  } catch { return null; } finally {
    try { peer?.close(); } catch { /* gone */ }
    try { killTree(child); } catch { /* gone */ }
  }
}
// The same, for the account's folder (the shape claude.mjs's accountIdentity answers).
export const accountIdentity = (exe, _env, { dir } = {}) => accountInfo(exe, dir || codexHome());

const toml = (value) => JSON.stringify(value); // JSON strings and arrays are valid TOML values

// no value of an MCP server's env goes on the command line, which any process of the user can read: each one rides
// in Codex's own environment under a name of its own (ORB_MCP_<server>_<name>, so two connectors' API_KEY never clash) and
// the server gets it by that name (env_vars); the config names only what is plainly not secret (PLAIN). Orb's servers
// read their ticket from the variable their --ticket-env names; connectors start through launch.mjs, which gets their
// real keys from the engine. Codex's own commands never see any of it (shell_environment_policy, see start()).
const PLAIN = new Set(['ORB_AUTH_PIPE']);
const envName = (server, key) => `ORB_MCP_${server}_${key}`.replace(/[^A-Za-z0-9_]/g, '_');
export function mcpSecrets(servers) {
  return Object.fromEntries(Object.entries(servers ?? {}).flatMap(([name, s]) => Object.entries(s.env ?? {}).filter(([k]) => !PLAIN.has(k)).map(([k, v]) => [envName(name, k), String(v)])));
}

// MCP servers through -c overrides (no config file is written in the user's Codex folder).
export function mcpArgs(servers) {
  const args = [];
  for (const [name, s] of Object.entries(servers ?? {})) {
    const secret = Object.keys(s.env ?? {}).filter((k) => !PLAIN.has(k));
    // The secret's own name in the server's env is the renamed one: the ticket's --ticket-env follows it.
    const rename = (a) => { const m = /^--ticket-env=(.+)$/.exec(a); return m && secret.includes(m[1]) ? `--ticket-env=${envName(name, m[1])}` : a; };
    args.push('-c', `mcp_servers.${name}.command=${toml(s.command)}`, '-c', `mcp_servers.${name}.args=${toml((s.args ?? []).map(rename))}`);
    const env = Object.entries(s.env ?? {}).filter(([k]) => PLAIN.has(k));
    if (env.length) args.push('-c', `mcp_servers.${name}.env={${env.map(([k, v]) => `${k}=${toml(String(v))}`).join(', ')}}`);
    if (secret.length) args.push('-c', `mcp_servers.${name}.env_vars=${toml(secret.map((k) => envName(name, k)))}`);
    if (name === 'orb') args.push('-c', `mcp_servers.${name}.default_tools_approval_mode="approve"`, '-c', `mcp_servers.${name}.tool_timeout_sec=960`);
  }
  // Orb's variables (tickets, the pipe) stay out of the commands Codex runs.
  if (Object.keys(servers ?? {}).length) args.push('-c', 'shell_environment_policy.exclude=["ORB_*"]');
  return args;
}

// The old way, for «Revisar y probar» and for a read-only chat whose sandbox cannot be trusted: Orb's guard decides every
// action, so Codex asks for anything that is not plainly safe ("untrusted"); the sandbox keeps writes inside the folder.
// The five modes of native-modes.mjs do not use it: Codex's own approval policy and a permissions profile carry them.
export function policy(requested) {
  const permission = asOldGuard(requested);
  // read-only also asks Orb's guard (which denies anything that changes something) instead of trusting only the
  // sandbox: this is how a Codex brain coordinates.
  if (permission === 'leer') return { approvalPolicy: 'untrusted', sandbox: 'read-only' };
  // «total» keeps asking Orb's guard (it allows all but the protected set); it only drops the sandbox.
  if (permission === 'total') return { approvalPolicy: 'untrusted', sandbox: 'danger-full-access' };
  return { approvalPolicy: 'untrusted', sandbox: 'workspace-write' };
}
// The sandbox the app-server reports for a thread, as a lower-case word without separators ("readonly"), or null when it says
// nothing. It answers with a string or with an object ({ type: "readOnly" }) depending on the version.
function effectiveSandbox(res) {
  const raw = res?.sandbox ?? res?.sandboxPolicy ?? res?.sandbox_policy ?? res?.thread?.sandbox;
  const word = typeof raw === 'string' ? raw : (raw && typeof raw === 'object' ? raw.type ?? raw.mode : null);
  return typeof word === 'string' && word ? word.toLowerCase().replace(/[^a-z]/g, '') : null;
}
// A Windows sandbox that is not set up makes Codex report a read-only sandbox for a thread that was asked to be
// workspace-write; an agent that believes it then gives up or probes with writes. Only when Orb fell back to asking the
// owner for each write (`fallback`), this note put before the first turn of the thread says what really holds. It is part of
// the turn's input, never of the text Orb stores as the user's.
function sandboxNote(permission, res, brief = '', { fallback = false } = {}) {
  if (!fallback || policy(permission).sandbox !== 'workspace-write' || permission === 'probar') return null;
  if (effectiveSandbox(res) !== 'readonly') return null;
  if (/[áéíóúñ¿¡]|\b(el|los|las|para|una|que|con|del)\b/i.test(brief)) {
    return 'Nota de Orb: el sandbox que ves indica solo lectura, pero escribir en la carpeta de trabajo está permitido; Orb revisa cada acción y pregunta cuando hace falta. Continúa con normalidad con apply_patch y comandos, no hagas pruebas de escritura y no te detengas como bloqueado por este motivo.';
  }
  return 'Orb note: the sandbox shown to you says read-only, but writing in the working folder is allowed; Orb checks every action and asks when needed. Go ahead normally with apply_patch and commands, do not run write probes, and do not stop as blocked for that reason.';
}
// What the hook answers a publishing command that did not ask to leave the sandbox (read by the model, in its tool's words).
const LEAVE_TO_PUBLISH = 'Orb: publishing cannot work inside the sandbox, so this command was not run. Run the very same command again with `sandbox_permissions` set to `require_escalated` and a short `justification`: the owner is then asked to approve it.';
// The words of a POSIX shlex rendering, or null for anything such a rendering never writes (so nothing is guessed).
function shlexWords(text) {
  const out = []; let word = null;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === ' ' || ch === '\t') { if (word !== null) out.push(word); word = null; continue; }
    word ??= '';
    if (ch === "'") {
      const end = text.indexOf("'", i + 1); if (end < 0) return null;
      word += text.slice(i + 1, end); i = end;
    } else if (ch === '"') {
      for (i++; i < text.length && text[i] !== '"'; i++) {
        if (text[i] === '$' || text[i] === '`') return null;
        if (text[i] === '\\' && !'\\"$`'.includes(text[++i] ?? ' ')) return null;
        word += text[i];
      }
      if (i >= text.length) return null;
    } else if (/[\w+\-./:@\]=,%]/.test(ch)) word += ch;
    else return null;
  }
  if (word !== null) out.push(word);
  return out;
}
const POWERSHELL_EXE = /^(?:(?:powershell|pwsh)(?:\.exe)?|[a-z]:[\\/](?:windows[\\/](?:system32|syswow64)[\\/]windowspowershell[\\/]v1\.0|program files(?: \(x86\))?[\\/](?:powershell[\\/][\w.-]+|windowsapps[\\/]microsoft\.powershell_[\w.-]+))[\\/](?:powershell|pwsh)\.exe)$/i;
// Codex's «command» is its argv joined with shlex quoting, which the guard's shell rules cannot read. → the script
// PowerShell receives, only when the whole line is «<system PowerShell> [harmless flags] -Command <one argument>»;
// null otherwise, and the line is then judged as it came.
export function codexScript(command) {
  const w = shlexWords(String(command ?? '').trim());
  if (!w || w.length < 3 || !POWERSHELL_EXE.test(w[0]) || !/^-(command|c)$/i.test(w.at(-2))) return null;
  return w.slice(1, -2).every((flag) => /^-(noprofile|nologo|noninteractive)$/i.test(flag)) ? w.at(-1) : null;
}
// why the guard would deny a command Codex started on its own, in any mode (what is always
// closed: core, the owner's keys, another project's secrets…; not what the chat's level alone refuses). null: it would not.
export function deniedRun(command, o = {}) {
  const c = unmark(Array.isArray(command) ? command.join(' ') : codexScript(command) ?? command);
  if (!c.trim()) return null;
  // judged as «Preguntar» (never denies for the chat's level), or as «total» when the chat has it
  const verdict = decide({ permission: o.permission === 'total' ? 'total' : 'preguntar', tool: 'Bash', kind: 'execute', command: c, internalDir: o.internalDir, cwd: o.cwd, lang: o.lang, android: Boolean(o.android?.()), projectDir: o.projectDir });
  return verdict.decision === 'deny' ? verdict.reason : null;
}
// Whether a Codex permissions request asks for the network and nothing else (no folder, no other grant).
export function onlyNetwork(perms) {
  if (!perms || typeof perms !== 'object') return false;
  const keys = Object.keys(perms).filter((k) => perms[k] != null && !(Array.isArray(perms[k]) && !perms[k].length));
  return keys.length > 0 && keys.every((k) => /^network/i.test(k));
}
// Orb only offers the levels each model's model/list says it takes; «max» is Claude's, so here it runs as «xhigh».
export const effort = (r) => (r === 'max' ? 'xhigh' : r || 'medium');

const ITEM_TOOL = (item) => {
  if (item.type === 'commandExecution') return { name: tr('sys.agents.tool.execute'), input: clip(unmark(item.command), 300) };
  if (item.type === 'mcpToolCall') return { name: `${item.server}:${item.tool}`, input: TYPES_TEXT.test(String(item.tool)) ? describeInput(item.arguments ?? {}, item.tool) : clip(item.arguments ?? '', 300) };
  if (item.type === 'webSearch') return { name: tr('sys.agents.tool.webSearch'), input: clip(item.query ?? item.action?.query ?? '', 300) };
  if (item.type === 'dynamicToolCall') return { name: item.tool, input: clip(item.arguments ?? '', 300) };
  if (item.type === 'collabAgentToolCall') return { name: tr('sys.agents.tool.subagent', { tool: item.tool }), input: clip(item.prompt ?? '', 300), ...collabAgent(item) };
  if (item.type === 'imageGeneration') return { name: tr('sys.agents.tool.imageGen'), input: '' };
  return null;
};

// a subagent Codex starts (collabAgentToolCall spawnAgent): its model and threads, so the conversation shows it as
// one row; the state of its threads comes with each collab call's end (agentsStates: pendingInit, running, completed…).
export function collabAgent(item) {
  if (item?.type !== 'collabAgentToolCall' || item.tool !== 'spawnAgent') return {};
  return { agent: { name: null, description: item.prompt ? clip(item.prompt, 200) : null, model: item.model ?? null, threads: Array.isArray(item.receiverThreadIds) ? item.receiverThreadIds.slice(0, 20) : [] } };
}
export function collabResult(item) {
  const states = Object.fromEntries(Object.entries(item?.agentsStates ?? {}).slice(0, 20).map(([id, st]) => [id, String(st?.status ?? '')]));
  const output = Object.values(item?.agentsStates ?? {}).map((st) => st?.message).filter((m) => typeof m === 'string' && m.trim()).join('\n\n');
  return { id: item.id, output: clip(output, 3000), error: item.status === 'failed', states };
}

// the answer of app-server's model/list as the brain selector wants it: the models Codex shows (hidden ones are left
// out), with their own names and words (its description and, for an older one, the model that replaces it), and which
// one Codex uses when none is chosen.
export function codexModels(r) {
  const rows = Array.isArray(r?.data) ? r.data : Array.isArray(r?.models) ? r.models : [];
  // the reasoning levels each model takes (supportedReasoningEfforts: strings or { reasoningEffort }).
  const effortsOf = (m) => { const list = (Array.isArray(m.supportedReasoningEfforts) ? m.supportedReasoningEfforts : []).map((e) => (typeof e === 'string' ? e : e?.reasoningEffort)).filter((e) => ['minimal', 'low', 'medium', 'high', 'xhigh'].includes(e)); return list.length ? { efforts: [...new Set(list)] } : {}; };
  return rows.filter((m) => m && !m.hidden).map((m) => ({ id: m.model ?? m.id, label: m.displayName || m.model || m.id, ...(m.isDefault ? { default: true } : {}), ...(typeof m.description === 'string' && m.description ? { description: m.description } : {}), ...(typeof m.upgrade === 'string' && m.upgrade ? { upgrade: m.upgrade } : {}), ...effortsOf(m) })).filter((m) => m.id);
}

// the models of this Codex before any conversation: a short app-server (no thread, no prompt, nothing is spent) asked
// for model/list, page by page, and closed.
export async function discoverModels(exe, cfg = {}, env = {}) {
  const child = spawnAgent(exe.cmd, [...exe.pre, 'app-server'], { cwd: discoverDir(), env });
  const peer = new JsonRpcPeer(child, { onRequest: async () => { throw new Error('no'); } });
  child.on('error', () => peer.close());
  onProcessEnd(child, () => peer.close());
  try {
    await peer.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } }, { timeoutMs: 30000 });
    peer.notify('initialized', {});
    const list = []; let cursor = null;
    for (let page = 0; page < 5; page++) {
      const r = await peer.request('model/list', cursor ? { cursor } : {}, { timeoutMs: 20000 });
      list.push(...codexModels(r));
      cursor = r?.nextCursor; if (!cursor) break;
    }
    return list;
  } catch { return null; } finally { peer.close(); killTree(child); }
}

// what one turn spent, from Codex's token reports. Its totals are the whole thread's (they grow turn after turn) and
// its input includes the cached part: counted as they came, a small task looked like 280 k new tokens when most of them
// were the same context read again. Per turn: the total now minus the total before the turn's first request (that one's
// own figure, «last», tells where it started); cached input apart (cacheReadTokens), as Claude reports it.
const TOKEN_KEYS = ['inputTokens', 'cachedInputTokens', 'outputTokens'];
export function turnUsage(u, turn) {
  const total = u.total ?? {};
  turn.tokenBase ??= Object.fromEntries(TOKEN_KEYS.map((k) => [k, Math.max(0, (total[k] ?? 0) - (u.last?.[k] ?? total[k] ?? 0))]));
  const spent = (k) => Math.max(0, (total[k] ?? 0) - turn.tokenBase[k]);
  const cached = Math.min(spent('cachedInputTokens'), spent('inputTokens'));
  return { inputTokens: total.inputTokens == null ? null : spent('inputTokens') - cached, outputTokens: total.outputTokens == null ? null : spent('outputTokens'), cacheReadTokens: total.cachedInputTokens == null ? null : cached };
}

// A process younger than this may still be setting its sandbox up (see live.close).
const YOUNG_MS = 8000;
const SANDBOX_POLICY = { 'read-only': { type: 'readOnly' }, 'workspace-write': { type: 'workspaceWrite' }, 'danger-full-access': { type: 'dangerFullAccess' } };
// What a permission means for the thread and for each turn (a turn may change both, so a mode switch needs no restart).
// kind: 'native' (the five modes: approval policy, reviewer and a permissions profile), 'leer' (read-only chat whose commands
// run inside a sandbox that really is read-only; every escalation is declined) or 'guard' (the old way: Orb's guard
// answers each request; «Revisar y probar», and «Solo lectura» without a trustworthy sandbox). `ready` says whether the
// sandbox works: if not, the workspace modes fall back to asking the owner for each write, with no profile.
// `supported`: this Codex takes Orb's profiles and runs Orb's hook before every tool. Without either nothing would hold the
// limits, so every permission goes the old way.
export function modeSettings(permission, { ready = true, leerSandboxed = true, supported = true } = {}) {
  const native = usesNative('codex', permission);
  if (!supported || (!native && !(permission === 'leer' && ready && leerSandboxed))) return { kind: 'guard', thread: policy(permission), turn: {} };
  const m = native ? codexMode(permission) : { approvalPolicy: 'on-request', sandbox: 'read-only', approvalsReviewer: 'user', denyEscalation: true };
  const fallback = !ready && m.sandbox === 'workspace-write';
  const base = { approvalPolicy: m.approvalPolicy, approvalsReviewer: fallback ? 'user' : m.approvalsReviewer };
  const profile = ready && m.sandbox !== 'danger-full-access' ? PROFILE_OF[permission] : null;
  return {
    kind: native ? 'native' : 'leer', denyEscalation: Boolean(m.denyEscalation), fallback, total: permission === 'total',
    thread: { ...base, ...(profile ? { permissions: profile } : { sandbox: m.sandbox }) },
    turn: { ...base, ...(profile ? { permissions: profile } : { sandboxPolicy: SANDBOX_POLICY[m.sandbox] }) }
  };
}

// options: exe, cwd, model, reasoning, permission, resumeId, forkSession, mcpServers, env, internalDir, log, onEvent, skills
// Codex loads the skills of core by itself (an extra root); agents without this get them in their brief.
export const nativeSkills = true;
// When Codex says the usage limit will be over: «try again at 12:10 PM», «try again at Dec 20th, 2026 12:10 AM» or
// «try again in 4 days 3 hours 2 minutes». Epoch ms, or null when the text does not say.
export function resetFromLimitText(text, now = Date.now()) {
  const s = String(text ?? '');
  const inn = s.match(/try again in\s+((?:\d+\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m)\b[\s,and]*)+)/i);
  if (inn) {
    let ms = 0;
    for (const m of inn[1].matchAll(/(\d+)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m)\b/gi)) ms += Number(m[1]) * (/^d/i.test(m[2]) ? 86_400_000 : /^h/i.test(m[2]) ? 3_600_000 : 60_000);
    if (ms > 0) return now + ms;
  }
  const at = s.match(/try again at\s+(?:([A-Za-z]{3,9})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s*(?:(\d{4}),?\s*)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i);
  if (!at) return null;
  let hour = Number(at[4]); const minute = Number(at[5] ?? 0); const ampm = at[6]?.toLowerCase();
  if (ampm === 'pm' && hour < 12) hour += 12;
  if (ampm === 'am' && hour === 12) hour = 0;
  if (hour > 23 || minute > 59) return null;
  const d = new Date(now);
  if (at[1]) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(at[1].slice(0, 3).toLowerCase());
    if (month < 0) return null;
    d.setFullYear(at[3] ? Number(at[3]) : d.getFullYear(), month, Number(at[2])); d.setHours(hour, minute, 0, 0);
    if (!at[3] && d.getTime() <= now) d.setFullYear(d.getFullYear() + 1);
    if (d.getTime() <= now) return null; // a full date already past says nothing about when it ends
  } else { d.setHours(hour, minute, 0, 0); if (d.getTime() <= now) d.setDate(d.getDate() + 1); }
  return d.getTime() - now <= 62 * 86_400_000 ? d.getTime() : null;
}

export function createLive(o) {
  const onEvent = o.onEvent ?? (() => {});
  const log = hidingEnvValues(o.log ?? (() => {}), o.mcpServers);
  const approvals = new Approvals(onEvent);
  // The permission the process is started for and keeps for its life: the engine starts another process for any other
  // (sessions.mjs › liveKey), so nothing here follows a change. setPermission only stops a turn the chat no longer allows.
  const permission = o.permission ?? 'editar';
  let model = o.model || null;
  // How the thread runs (modeSettings), settled once at start from what this Codex really offers: its sandbox, Orb's
  // profiles and Orb's hook. demoted: the thread was started for a sandboxed mode and went back to the guard.
  let mode = modeSettings(permission); let demoted = false; let barrierOn = false; let hookTrusted = false; let bornAt = 0;
  const settings = () => mode;
  const publishNetwork = permission === 'editar' && o.pushBarrier === false; // codex-profile.mjs › profileArgs, `publish`
  const guardPermission = () => asOldGuard(permission);
  const said = new Set();
  const say = (key, vars = {}) => { if (!said.has(key)) { said.add(key); onEvent({ type: 'item', role: 'system', kind: 'status', body: tr(key, { name: label, ...vars }) }); } };
  const declined = new Map(); // item id → why it did not run, for the conversation (a declined command is an error with its reason)
  const decline = (ids, why) => { for (const id of [ids].flat()) if (id) declined.set(id, why); return why; }; // → why
  const answeredInHook = new Set(); // tool calls the owner approved in the hook: their request to leave the sandbox is not asked again
  let child = null; let peer = null; let threadId = null; let turn = null; let turnId = null; let turnStart = null; let started = null; let closed = false; let closing = false; let compacting = null; let pendingNote = null;
  const live = { sessionId: o.resumeId ?? null, caps, pid: null, get busy() { return Boolean(turn && !turn.done); } };
  const inSandbox = new Set(); // «Manual»: commands the hook saw staying in the sandbox (their routine question may be skipped for a search)
  const sentBack = new Set(); // publishing commands of this turn already told how to ask to leave the sandbox
  const gate = createGate({ log, decide: (event) => (settings().kind === 'guard' ? hookOutput(event, { check: mayView, cwd: o.cwd }) : nativeHookOutput(event, { judge: nativeJudge })) });
  // Commands the guard denies that Codex announced and still has to ask about (itemId → { why, asked, timer }).
  const held = new Map();
  // Codex classifies a command with PowerShell before it asks, which takes seconds on a slow PC.
  const askGraceMs = o.askGraceMs ?? 15_000;
  const forSession = new Set(); // commands answered «always»: Codex runs them again without asking
  const release = (id) => { clearTimeout(held.get(id)?.timer); held.delete(id); };
  const releaseAll = () => { for (const id of [...held.keys()]) release(id); };
  // `stop` only tells why the turn ended; the interrupt is what ends it.
  const tellStopped = (why) => onEvent({ type: 'item', role: 'system', kind: 'status', body: tr('msg.sessions.autoStopped', { why }), stop: { cause: 'guard', why } });
  const stopTurn = (why) => { releaseAll(); tellStopped(why); live.interrupt?.(); };

  // judged: what the guard reads, when it is not the text shown (codexScript).
  const guardAsk = (request) => (settings().kind === 'guard' ? guardAskNow(request) : nativeAsk(request)).catch(() => 'deny');
  const refusal = (reason) => `Orb no lo permite: ${reason}.`;
  const limitsOf = ({ tool, command, paths, cwd }) => limits({ permission, tool, command, paths, internalDir: o.internalDir, cwd: cwd || o.cwd, lang: o.lang, userAsked: o.userAsked?.() ?? [], pushBarrier: barrierOn });
  const hint = (title, why) => live.steer?.({ text: tr('sys.agents.deniedHint', { title: clip(title, 200), reason: why ? `: ${why}` : '' }) });
  // A request of Codex in a native mode (it asks only for what the profile does not give): Orb's limits first, then the mode:
  // «Planificar» (and a read-only chat) declines every one, the full access mode asks no one, the rest reach the owner's card
  // (once: a command answered «always», or already approved in the hook, is not asked again).
  // `item` is the id the conversation knows the command by.
  const nativeAsk = async ({ itemId, item = itemId, command, judged = command, paths = [], tool }) => {
    const title = command || paths.join(', ') || tool;
    const no = (why) => { decline([itemId, item], why); hint(title, why); return 'deny'; };
    if (settings().denyEscalation) return no(tr('sys.agents.planReadOnly'));
    const verdict = limitsOf({ tool, command: judged, paths });
    if (verdict?.decision === 'deny') return no(refusal(verdict.reason));
    if (tool !== 'Bash' && paths.some((x) => isOrbData(x, o.internalDir, o.cwd, { read: false }))) return no(refusal(translate(o.lang ?? 'es', 'msg.guard.internal')));
    if (settings().total || answeredInHook.delete(item) || (tool === 'Bash' && !verdict && forSession.has(command))) return 'allow';
    // «Manual» has Codex ask before every command; one that is only read-only searches changes nothing and goes on. Only
    // inside the sandbox: the same question is how a command asks to leave it, where a search reads any folder of the PC.
    const inside = inSandbox.delete(item);
    if (permission === 'preguntar' && tool === 'Bash' && !verdict && inside && searchExempt(judged)) return 'allow';
    const d = await approvals.ask({ id: itemId, tool, title, raw: judged, reason: verdict?.reason ?? tr(permission === 'preguntar' ? 'sys.agents.claudeAsks' : 'sys.agents.codexAsks', { name: label }), input: clip(title, 400), once: verdict?.decision === 'ask' });
    return d === 'deny' ? no(tr('sys.agents.declinedByUser')) : d;
  };
  // The hook of a native mode (codex-gate.mjs): Orb's limits for every tool, a question for what publishes. → null, or why
  // not. What it refuses never becomes an item of Codex's, so the conversation is told here: the call and why it did not run.
  const nativeJudge = async (call, event) => {
    const cwd = event?.cwd || o.cwd; const id = event?.tool_use_id ?? `hook-${crypto.randomUUID()}`;
    const title = clip(unmark(call.command || call.paths.join(', ') || call.tool), 400);
    const no = (why) => {
      onEvent({ type: 'item', role: 'tool', kind: 'tool', body: { id, name: call.tool, input: title } });
      onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id, output: why, error: true } });
      return why;
    };
    const verdict = limitsOf({ ...call, cwd });
    if (verdict?.decision === 'deny') return no(refusal(verdict.reason));
    // Codex's own file tools read and write in its own process, past the profile: the closed folders are closed to them here
    if (call.tool !== 'Bash' && call.paths.some((x) => isOrbData(x, o.internalDir, cwd, { read: call.tool === 'Read' }))) return no(refusal(translate(o.lang ?? 'es', 'msg.guard.internal')));
    // Publishing cannot work inside the sandbox (the owner's credentials are closed to it, and most often the network), and Codex
    // leaves it only when the model asks to. A model that did not ask would see the command fail and give up, with no
    // question for the owner: the command is sent back with the way to ask, once a turn and before any card (said to
    // the model alone, since nothing ran). When the rollout does not say whether it asked, it is sent back all the same.
    if (call.tool === 'Bash' && !settings().total && !settings().denyEscalation && publishing(call.command, barrierOn) && !sentBack.has(call.command)) {
      const asked = askedToLeave(event?.transcript_path, event?.tool_use_id, call.command, event?.turn_id);
      if (!asked) { sentBack.add(call.command); log(`codex: publishing command sent back to ask to leave the sandbox (${asked === null ? 'call not found' : 'not asked'})`); return LEAVE_TO_PUBLISH; }
    }
    if (call.tool === 'Bash' && permission === 'preguntar' && !settings().fallback && askedToLeave(event?.transcript_path, event?.tool_use_id, call.command, event?.turn_id) === false) inSandbox.add(id);
    // A process started to publish has the network in «Aceptar ediciones» too, so staying inside the sandbox no longer holds
    // anything back: a script could publish with no question. There every command is the owner's to approve, but for plain
    // searches and those Codex asks about by itself (the ones that ask to leave).
    const command = unmark(call.command);
    if (call.tool === 'Bash' && publishNetwork && settings().kind === 'native' && !settings().fallback && verdict?.decision !== 'ask'
      && !forSession.has(command) && !searchExempt(call.command) && askedToLeave(event?.transcript_path, event?.tool_use_id, call.command, event?.turn_id) !== true) {
      const d = await approvals.ask({ id, tool: call.tool, title, raw: call.command, reason: tr('sys.agents.codexPublishNetwork'), input: title });
      if (d === 'deny') return no(tr('sys.agents.deniedHint', { title: clip(title, 200), reason: '' }));
      if (d === 'always') forSession.add(command);
      answeredInHook.add(id);
      return null;
    }
    if (verdict?.decision !== 'ask') return null;
    if (settings().denyEscalation) return no(refusal(tr('sys.agents.planReadOnly')));
    const d = await approvals.ask({ id, tool: call.tool, title, raw: call.command, reason: verdict.reason, input: title, once: true });
    if (d === 'deny') return no(tr('sys.agents.deniedHint', { title: clip(title, 200), reason: '' }));
    answeredInHook.add(id);
    return null;
  };
  const guardAskNow = async ({ itemId, command, judged = command, paths = [], tool, kind }) => {
    const verdict = decide({ permission: guardPermission(), tool, kind, command: judged, paths, internalDir: o.internalDir, cwd: o.cwd, lang: o.lang, android: Boolean(o.android?.()), projectDir: o.projectDir, userAsked: o.userAsked?.() ?? [] });
    if (verdict.auto) onEvent({ type: 'auto', title: command || paths.join(', ') || tool, reason: verdict.reason });
    const d = verdict.decision !== 'ask' ? verdict.decision : await approvals.ask({ id: itemId, tool, title: command || paths.join(', ') || tool, raw: judged, reason: verdict.reason, input: clip(command || paths.join(', '), 400) });
    // Codex's protocol carries no reason with a decline; Claude gets one in canUseTool. Said here as a steer,
    // so the agent does not try the same thing in another spelling (the denied reason is the guard's, a user's has none).
    if (d === 'deny') live.steer?.({ text: tr('sys.agents.deniedHint', { title: clip(command || paths.join(', ') || tool, 200), reason: verdict.decision === 'deny' ? `: ${verdict.reason}` : '' }) });
    return d;
  };

  // view_image never asks for approval, so the hook asks here (codex-gate.mjs). Orb's guard rules, as for any read.
  const mayView = async (file) => {
    const verdict = decide({ permission: guardPermission(), tool: 'Read', kind: 'read', paths: [file], internalDir: o.internalDir, cwd: o.cwd, lang: o.lang, projectDir: o.projectDir });
    if (verdict.decision === 'allow') return null;
    if (verdict.decision === 'deny') return verdict.reason;
    const d = await approvals.ask({ id: `view-${crypto.randomUUID()}`, tool: 'Read', title: file, reason: verdict.reason, input: clip(file, 400) });
    return d === 'deny' ? tr('sys.agents.deniedHint', { title: clip(file, 200), reason: '' }) : null;
  };
  let hookWarned = false;
  const hookOff = () => { if (hookWarned) return; hookWarned = true; onEvent({ type: 'item', role: 'system', kind: 'status', body: tr('sys.agents.codexHookOff') }); };

  const onRequest = async (method, p) => {
    if (method === 'item/commandExecution/requestApproval') {
      // A sub-command's approval (its own id) is not an answer about the item.
      const waiting = !p.approvalId || p.approvalId === p.itemId ? held.get(p.itemId) : undefined;
      if (waiting) { waiting.asked = true; clearTimeout(waiting.timer); }
      const script = codexScript(p.command);
      const d = await guardAsk({ itemId: p.approvalId || p.itemId, item: p.itemId, command: unmark(p.command), ...(script == null ? {} : { judged: unmark(script) }), tool: 'Bash', kind: 'execute' });
      if (waiting && d !== 'deny') release(p.itemId);
      if (d === 'always') forSession.add(unmark(p.command));
      return { decision: d === 'deny' ? 'decline' : d === 'always' && settings().kind === 'guard' ? 'acceptForSession' : 'accept' };
    }
    if (method === 'item/fileChange/requestApproval') {
      const d = await guardAsk({ itemId: p.itemId, paths: p.grantRoot ? [p.grantRoot] : [], tool: 'Edit', kind: 'edit' });
      return { decision: d === 'deny' ? 'decline' : d === 'always' && settings().kind === 'guard' ? 'acceptForSession' : 'accept' };
    }
    if (method === 'execCommandApproval') { // older servers
      const d = await guardAsk({ itemId: p.callId, command: unmark((p.command ?? []).join(' ')), tool: 'Bash', kind: 'execute' });
      return { decision: d === 'deny' ? { denied: { rejection: 'El usuario no lo ha permitido.' } } : d === 'always' ? 'approved_for_session' : 'approved' };
    }
    if (method === 'applyPatchApproval') {
      const d = await guardAsk({ itemId: p.callId, paths: Object.keys(p.fileChanges ?? {}), tool: 'Edit', kind: 'edit' });
      return { decision: d === 'deny' ? { denied: { rejection: 'El usuario no lo ha permitido.' } } : 'approved' };
    }
    if (method === 'item/permissions/requestApproval') {
      // «Planificar» never widens what it may do; the full access mode already has everything.
      if (settings().denyEscalation) return { permissions: {}, scope: 'turn' };
      if (settings().total) return { permissions: p.permissions, scope: 'turn' };
      // in «Auto», asking only for the network (the profile of «Auto» has it; an older Codex may still ask): granted.
      const native = settings().kind !== 'guard';
      // A grant never names a closed folder, and in a native mode it lasts one turn: the profile is what the chat has.
      if (native && o.internalDir && closedFolders(o.internalDir, { read: true }).some((d) => JSON.stringify(p.permissions ?? {}).replace(/\\+/g, '/').toLowerCase().includes(profilePath(d).toLowerCase()))) return { permissions: {}, scope: 'turn' };
      if (permission === 'auto' && onlyNetwork(p.permissions)) return { permissions: p.permissions, scope: 'session' };
      // Asking for more than the sandbox gives (another folder, network…): the user decides.
      const d = await approvals.ask({ id: p.itemId, tool: tr('sys.agents.permissions'), title: p.reason || tr('sys.agents.morePermissions', { name: 'Codex' }), reason: tr('sys.agents.morePermissionsWhy'), input: clip(p.permissions, 400) });
      return { permissions: d === 'deny' ? {} : p.permissions, scope: d === 'always' && !native ? 'session' : 'turn' };
    }
    if (method === 'item/tool/requestUserInput') return { answers: {} }; // questions are answered in the conversation instead
    if (method === 'mcpServer/elicitation/request') return { action: 'decline' };
    throw new Error(tr('sys.agents.requestNotSupported', { method }));
  };

  // The windows of the plan Codex reported last, and the usage limit told as an error (not as a rate update): the account
  // goes into cooldown until the reset the error states, else until the window that ran out resets.
  let lastWindows = [];
  const limitHit = (text) => {
    if (turn?.limit?.resetAt) return;
    const full = lastWindows.filter((w) => w.usedPercent >= 100 && w.resetsAt).sort((a, b) => b.resetsAt - a.resetsAt)[0]; // every full window must be over
    const fromText = resetFromLimitText(text);
    const resetAt = fromText ?? (full ? full.resetsAt * 1000 : null);
    const window = full?.windowDurationMins ? `${full.windowDurationMins}min` : null;
    if (resetAt) onEvent({ type: 'rate', status: 'rejected', resetAt, utilization: 1, window: window ?? 'limit' });
    if (!turn?.limit) onEvent({ type: 'limit', resetAt, message: tr('sys.agents.limit', { name: 'Codex' }) });
    if (turn) turn.limit = { resetAt };
  };
  const onNotification = (method, p) => {
    // Codex goes ahead when a hook fails to run: if it is Orb's, the turn stops. Checked before the thread filter, so a
    // subagent's thread counts too.
    if (method === 'hook/completed' && p.run?.source === 'sessionFlags' && p.run.status === 'failed' && turn && !turn.done) {
      stopTurn(tr('sys.agents.codexHookFailed'));
      return;
    }
    if (p.threadId && threadId && p.threadId !== threadId) return; // a subagent's own thread: its steps arrive as items of ours
    // The automatic reviewer of «Automático» refused something: one quiet line with its reason (an approval says nothing).
    if (method === 'item/autoApprovalReview/completed') {
      if (!p.review || ['approved', 'inProgress'].includes(p.review.status)) return;
      const a = p.action ?? {};
      const what = a.type === 'command' ? unmark(a.command) : a.type === 'applyPatch' ? (a.files ?? []).join(', ') : a.target ?? a.program ?? a.type ?? '';
      const why = String(p.review.rationale ?? '').trim();
      decline(p.targetItemId, why || tr('sys.agents.declinedByReviewer'));
      onEvent({ type: 'item', role: 'system', kind: 'status', body: tr('sys.agents.codexReviewDenied', { name: label, what: clip(what, 200), why: clip(why, 600) }) });
      return;
    }
    if (method === 'item/agentMessage/delta') { onEvent({ type: 'delta', text: p.delta }); return; }
    if (method === 'item/started') {
      const tool = ITEM_TOOL(p.item); if (tool) onEvent({ type: 'item', role: 'tool', kind: 'tool', body: { id: p.item.id, ...tool } });
      // Last line of defence, should a command ever run without asking (codex-gate.mjs not in place). One the guard would deny (reading core, the owner's keys, another project's .env) stops the
      // turn at once, before a next step can send what it read out (in «Auto» Codex has the network).
      // (the old guard's rule: in a native mode the sandbox and Orb's hook hold the limits, and this would stop honest work)
      const why = settings().kind === 'guard' && p.item?.type === 'commandExecution' ? deniedRun(p.item.command, { ...o, permission }) : null;
      if (!why) return;
      // With Orb's hook trusted and its no-op in the command, Codex is about to ask: declining that request is enough.
      // The turn still stops if the command shows any sign of running unasked, or the question does not come.
      const bare = unmark(p.item.command);
      if (hookTrusted && bare !== p.item.command && !forSession.has(bare)) {
        const timer = setTimeout(() => stopTurn(why), askGraceMs); timer.unref?.();
        held.set(p.item.id, { why, asked: false, timer });
      } else stopTurn(why);
      return;
    }
    if (method === 'item/commandExecution/outputDelta' && held.has(p.itemId)) { stopTurn(held.get(p.itemId).why); return; }
    if (method === 'item/completed' && held.has(p.item?.id)) {
      const { why } = held.get(p.item.id); release(p.item.id);
      if (p.item.status !== 'declined') stopTurn(why);
    }
    // the end of a compaction (thread/compact/start): the item of the summary or the thread's own notice. The
    // compaction runs as a turn of its own; when the server says so (turn/started), it ends with that turn's
    // turn/completed, which could otherwise arrive after the next turn/start and end that turn empty.
    if (method === 'turn/started' && compacting && !compacting.done && !compacting.turnId) { compacting.turnId = p.turn?.id ?? null; return; }
    if ((method === 'thread/compacted' || (method === 'item/completed' && p.item?.type === 'contextCompaction')) && compacting && !compacting.done) {
      if (!compacting.compacted) onEvent({ type: 'compacted', before: null, after: null });
      compacting.compacted = true;
      if (!compacting.turnId) compacting.finish({});
      return;
    }
    if (method === 'turn/completed' && compacting && !compacting.done && compacting.turnId && p.turn?.id === compacting.turnId) {
      const failed = p.turn.status === 'failed' && !compacting.compacted;
      compacting.finish(failed ? { isError: true, final: p.turn.error?.message ?? 'thread/compact/start' } : {});
      return;
    }
    if (method === 'item/completed') {
      const item = p.item;
      if (item.type === 'agentMessage' && item.text?.trim()) { onEvent({ type: 'item', role: 'assistant', kind: 'text', body: item.text }); turn?.addText(item.text); }
      if (item.type === 'reasoning') { const t = [...(item.summary ?? []), ...(item.content ?? [])].join('\n').trim(); if (t) onEvent({ type: 'item', role: 'assistant', kind: 'reasoning', body: clip(t, 4000) }); }
      // A refused command is an error that says why, not an empty success.
      const refused = item.status === 'declined';
      if (item.type === 'commandExecution') {
        const output = refused ? (declined.get(item.id) ?? tr('sys.agents.declinedByUser')) : clip(item.aggregatedOutput ?? '', 3000);
        onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: item.id, output, error: refused || (item.exitCode != null && item.exitCode !== 0) } });
      }
      declined.delete(item.id); answeredInHook.delete(item.id); inSandbox.delete(item.id);
      if (item.type === 'fileChange' && !refused) for (const c of item.changes ?? []) onEvent({ type: 'item', role: 'tool', kind: 'file', body: { path: c.path, change: typeof c.kind === 'string' ? c.kind : c.kind?.type ?? 'update' } });
      if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: item.id, output: clip(item.result ?? item.error ?? item.contentItems ?? '', 3000), error: Boolean(item.error) || item.success === false } });
      if (item.type === 'webSearch') onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: item.id, output: '', error: false } });
      if (item.type === 'collabAgentToolCall') onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: collabResult(item) });
      if (item.type === 'plan' && item.text?.trim()) onEvent({ type: 'item', role: 'assistant', kind: 'reasoning', body: clip(item.text, 4000) });
      // a picture Codex made (image_gen): kept as a file (Codex's own savedPath, or written next to Orb's runs when
      // it only came inline), never as base64 in the conversation.
      if (item.type === 'imageGeneration') {
        let file = item.savedPath ?? null;
        if (!file && item.result && o.internalDir) {
          try { const dir = path.join(o.internalDir, 'imagenes'); fs.mkdirSync(dir, { recursive: true }); file = path.join(dir, `${String(item.id).replace(/[^\w-]/g, '')}.png`); fs.writeFileSync(file, Buffer.from(item.result, 'base64')); } catch { file = null; }
        }
        if (item.status === 'failed' && item.failure?.resetsAt) onEvent({ type: 'limit', resetAt: item.failure.resetsAt * 1000, message: tr('sys.agents.limit', { name: 'Codex' }) });
        onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: item.id, output: item.revisedPrompt ? clip(item.revisedPrompt, 400) : '', error: item.status === 'failed' } });
        if (file && item.status !== 'failed') onEvent({ type: 'item', role: 'assistant', kind: 'image', body: { path: file, prompt: item.revisedPrompt ? clip(item.revisedPrompt, 600) : null, transparent: Boolean(item.transparentBackground) } });
      }
      return;
    }
    if (method === 'thread/tokenUsage/updated') {
      const u = p.tokenUsage;
      if (u?.modelContextWindow) onEvent({ type: 'context', used: u.last?.inputTokens ?? u.total?.inputTokens ?? 0, size: u.modelContextWindow });
      if (turn && u?.total) turn.usage = turnUsage(u, turn);
      return;
    }
    if (method === 'account/rateLimits/updated') {
      // Both windows of the plan (5 h and weekly), each as its own report: the usage panel shows them all.
      const r = p.rateLimits ?? {};
      lastWindows = [r.primary, r.secondary].filter(Boolean);
      // The limit reached (if any) is the one whose window ran out: the weekly one only when Codex says so.
      const weekly = /second|week/i.test(String(r.rateLimitReachedType ?? ''));
      for (const w of [r.primary, r.secondary].filter(Boolean)) {
        const resetAt = w.resetsAt ? w.resetsAt * 1000 : null;
        const reached = Boolean(r.rateLimitReachedType) && (w === r.secondary ? weekly || !r.primary : !weekly);
        onEvent({ type: 'rate', status: reached ? 'rejected' : 'allowed', resetAt, utilization: w.usedPercent != null ? w.usedPercent / 100 : null, window: w.windowDurationMins ? `${w.windowDurationMins}min` : null });
      }
      // The cooldown lasts until the window that ran out resets.
      const out = (weekly ? r.secondary : r.primary) ?? r.primary ?? r.secondary;
      const resetAt = out?.resetsAt ? out.resetsAt * 1000 : null;
      // (a read asked by Orb only reports the windows: it never ends the running turn as limited)
      if (r.rateLimitReachedType && !p.fromRead) { onEvent({ type: 'limit', resetAt, message: tr('sys.agents.limit', { name: 'Codex' }) }); if (turn) turn.limit = { resetAt }; }
      return;
    }
    if (method === 'error') {
      const e = p.error ?? {};
      if (!p.willRetry) onEvent({ type: 'item', role: 'error', kind: 'text', body: clip(e.message ?? 'error', 3000) });
      if (/usageLimitExceeded|rateLimitExceeded/.test(JSON.stringify(e.codexErrorInfo ?? '')) || /usage limit/i.test(e.message ?? '')) limitHit(e.message);
      return;
    }
    if (method === 'turn/completed') {
      const t = p.turn ?? {};
      if (t.id && turnId && t.id !== turnId) return;
      const isError = t.status === 'failed';
      const errInfo = JSON.stringify(t.error?.codexErrorInfo ?? '');
      if (/usageLimitExceeded|rateLimitExceeded/.test(errInfo) || (isError && /usage limit/i.test(t.error?.message ?? ''))) limitHit(t.error?.message);
      // the turn ended and a denied command was never asked about: told as a stop, so it does not pass as finished.
      const unasked = [...held.values()].find((h) => !h.asked);
      releaseAll(); declined.clear(); answeredInHook.clear(); inSandbox.clear(); sentBack.clear();
      if (unasked) tellStopped(unasked.why);
      if (turn?.usage) onEvent({ type: 'item', role: 'system', kind: 'usage', body: turn.usage });
      turn?.finish({ isError, stopReason: t.status, final: isError ? (t.error?.message ?? turn.text) : turn.text });
      turnId = null;
    }
  };

  // Starts the app-server and says hello. The handlers of a process that was replaced (boot ran again) do nothing.
  const boot = async (args, env) => {
    const mine = spawnAgent(o.exe.cmd, [...o.exe.pre, 'app-server', ...mcpArgs(o.mcpServers), ...gate.args, ...args], { cwd: o.cwd, env, log });
    child = mine; bornAt = Date.now(); live.pid = mine.pid;
    const link = new JsonRpcPeer(mine, { onNotification, onRequest, log }); peer = link;
    mine.on('exit', () => { if (child === mine) closed = true; }); // nothing more can be sent, though its last lines may still arrive
    onProcessEnd(mine, (code) => {
      link.close();
      if (child !== mine) return;
      closed = true; releaseAll(); approvals.clear(); gate.close();
      onEvent({ type: 'exit', code, stderr: mine.stderrText() });
      if (turn && !turn.done) turn.finish({ isError: true, final: turn.text || tr('sys.agents.exitedCode', { name: 'Codex', code, detail: mine.stderrText().trim().split('\n').slice(-2).join(' ') }).trim() });
    });
    mine.on('error', (error) => { if (child !== mine) return; closed = true; if (turn && !turn.done) turn.finish({ isError: true, final: tr('sys.agents.startFailed', { name: 'Codex', error: error.message }) }); });
    await link.request('initialize', { clientInfo: CLIENT, capabilities: { experimentalApi: true, requestAttestation: false } }, { timeoutMs: 30000 });
    link.notify('initialized', {});
  };

  const start = async () => {
    await gate.listen();
    const native = usesNative('codex', permission); const win = o.win ?? IS_WIN;
    let env = { ...(o.env ?? {}), ...mcpSecrets(o.mcpServers) };
    // The push barrier, when the engine asks for it: every push fails in what Codex runs, also in the commands it escalates.
    // Without it (not asked for, git could not make it, or the user's Codex narrows the environment of its commands)
    // limits.mjs asks the owner about each `git push` instead.
    const barrierArgs = [];
    if (native && o.pushBarrier) {
      const home = env.CODEX_HOME || process.env.CODEX_HOME || path.join(userHome(), '.codex');
      const barrier = narrowsEnvironment([path.join(home, 'config.toml'), path.join(o.cwd ?? '.', '.codex', 'config.toml')]) ? { env: null, existing: [], reason: 'shell_environment_policy.include_only' } : await gitPushBarrier(o.cwd ?? '.', { base: cleanEnv(env) });
      // with the owner's own pushInsteadOf rules the barrier may not cover every push: git keeps it, and each `git push` asks too
      barrierOn = Boolean(barrier.env) && !barrier.existing.length;
      if (barrier.env) { env = { ...env, ...barrier.env }; barrierArgs.push(...envArgs(barrier.env)); if (barrier.existing.length) say('sys.agents.pushBarrierUserRules', { rules: barrier.existing.join(', ') }); } else say('sys.agents.pushBarrierFailed', { reason: barrier.reason });
    }
    // The profiles are told at start (the same for every mode; the thread and each turn name the one they use). A Codex that
    // does not know them ends before it says hello: it is started again without them and works the old way.
    let profiles = native || permission === 'leer';
    if (profiles) {
      // Full access has no sandbox to describe: the user's own default_permissions and profiles in config.toml stay as they are.
      const args = permission === 'total' ? [] : profileArgs({ denied: o.internalDir ? closedFolders(o.internalDir, { read: true }) : [], git: await gitFolders(o.cwd ?? '.'), publish: o.pushBarrier === false, win });
      if (!fitsCommandLine([...args, ...barrierArgs])) { log('codex sin perfiles de permisos: la lista de carpetas cerradas no cabe en la línea de órdenes'); profiles = false; await boot(barrierArgs, env); }
      else try { await boot([...args, ...barrierArgs], env); } catch (error) {
        if (closing) throw error;
        log(`codex sin perfiles de permisos: ${error?.message ?? error}`);
        const old = child; child = null; peer?.close(); killTree(old);
        profiles = false; closed = false; await boot(barrierArgs, env);
      }
    } else await boot(barrierArgs, env);
    // the skills of core that are on (src/domain/extensions/extensions.mjs › exposeSkills), one more root where Codex looks for
    // skills, before the thread starts (checked with the real app-server: skills/list shows them). Older versions: none.
    if (o.skills?.list?.length) await peer.request('skills/extraRoots/set', { extraRoots: [o.skills.root] }, { timeoutMs: 15000 }).catch((error) => log(`skills: ${error?.message ?? error}`));
    // An older Codex without hooks answers an error: it works as before, with only the last line of defence above.
    const trusted = await gate.trust(peer, o.cwd).then((config) => { if (!config) hookOff(); return config; }, (error) => { log(`codex hook: ${error?.message ?? error}`); hookOff(); return null; });
    hookTrusted = Boolean(trusted);
    // Whether the sandbox of Windows works now (with «mxc» it needs nothing installed). If not, the modes that write ask the owner.
    let ready = true;
    if (profiles && win) ready = await peer.request('windowsSandbox/readiness', undefined, { timeoutMs: 15000 }).then((r) => r?.status === 'ready', (error) => { log(`sandbox: ${error?.message ?? error}`); return false; });
    mode = modeSettings(permission, { ready, supported: profiles && hookTrusted });
    if (native && mode.kind === 'guard') say('sys.agents.codexOldWay'); else if (mode.fallback) say('sys.agents.codexSandboxFallback');
    const common = { cwd: o.cwd, model, ...mode.thread, config: { model_reasoning_effort: effort(o.reasoning), service_tier: 'default', ...(trusted ?? {}) } };
    let res;
    if (o.resumeId && o.forkSession) res = await peer.request('thread/fork', { threadId: o.resumeId, ...common }, { timeoutMs: 60000 });
    else if (o.resumeId) res = await peer.request('thread/resume', { threadId: o.resumeId, ...common }, { timeoutMs: 60000 });
    else res = await peer.request('thread/start', common, { timeoutMs: 60000 });
    threadId = res.thread?.id;
    // What the thread really got. A workspace or read-only mode that came up with no sandbox at all does not run. A profile
    // Codex did not apply, or a read-only chat whose sandbox is not read-only, goes back to Orb's guard.
    const reported = effectiveSandbox(res); const profile = mode.thread.permissions; const applied = res.activePermissionProfile?.id;
    if (mode.kind !== 'guard' && !mode.total && reported === 'dangerfullaccess') throw new Error(tr('sys.agents.codexNoSandbox'));
    if ((profile && applied !== undefined && applied !== profile) || (mode.kind === 'leer' && reported && reported !== 'readonly')) {
      log(`codex: perfil ${profile ?? '-'} no aplicado (${applied ?? reported})`);
      mode = modeSettings(permission, { supported: false }); demoted = true;
      if (native) say('sys.agents.codexOldWay');
    }
    pendingNote = { res };
    if (threadId && threadId !== live.sessionId) { live.sessionId = threadId; onEvent({ type: 'session', id: threadId }); }
    onEvent({ type: 'item', role: 'system', kind: 'status', body: `Codex · ${res.model ?? model ?? ''}`.trim() });
    // the models this Codex offers, for the brain selector (older versions without model/list: nothing).
    peer.request('model/list', {}, { timeoutMs: 15000 }).then((r) => {
      const list = codexModels(r);
      if (list.length) onEvent({ type: 'models', list });
    }).catch(() => {});
  };

  // What turn/start says about the mode. A thread that went back to the guard after it was started for a sandboxed mode needs
  // the old policy told on each turn; one that started with the guard keeps what it started with.
  const turnSettings = () => {
    if (mode.kind !== 'guard') return mode.turn;
    if (!demoted) return {};
    const t = policy(permission);
    return { approvalPolicy: t.approvalPolicy, sandboxPolicy: SANDBOX_POLICY[t.sandbox] };
  };
  const input = (text, images = []) => [{ type: 'text', text, text_elements: [] }, ...images.map((p) => ({ type: 'localImage', path: p }))];

  // The error of a start that failed (e.g. thread/resume of a thread that no longer exists), kept so the first send()
  // reports it instead of "session closed": that error is what makes the caller drop the old id and start afresh.
  let startError = null;
  let rateRead = false;
  const startOnce = () => (started ??= start().catch((error) => { startError = error; live.close(); throw error; }));
  const startFailedFinal = (error) => (/malformed|resume|not found/i.test(error.message) ? tr('sys.agents.resumeFailed', { name: 'Codex', error: error.message }) : `Codex: ${error.message}`);
  live.startFailed = () => startError;
  live.send = async ({ text, images = [] }) => {
    if (startError && (!turn || turn.done)) { turn = new Turn(); turn.finish({ isError: true, final: startFailedFinal(startError) }); return turn.promise; }
    if (closed) throw new Error(tr('sys.agents.sessionClosed', { name: 'Codex' }));
    if (turn && !turn.done) throw new Error(tr('sys.agents.busy'));
    turn = new Turn();
    const current = turn;
    try {
      // A start that fails (no reply, thread not found) closes this live: the next message gets a fresh process.
      await startOnce();
      // The plan's windows as they are now (usage spent in the Codex app or CLI too): a read, no turn, nothing spent.
      if (!rateRead) { rateRead = true; live.refreshUsage?.().catch?.(() => {}); }
      // The answer is only the acknowledgement of the turn; a server that never gives it would leave the turn open for ever.
      const firstNote = pendingNote; pendingNote = null;
      const note = firstNote ? sandboxNote(permission, firstNote.res, text, { fallback: settings().fallback }) : null;
      const sent = note ? `${note}\n\n${text}` : text;
      turnStart = peer.request('turn/start', { threadId, input: input(sent, images), ...(model ? { model } : {}), effort: effort(o.reasoning), ...turnSettings() }, { timeoutMs: 120_000 });
      const res = await turnStart;
      // a turn that ended at once (its turn/completed read in the same piece of output as this answer, before this
      // line runs) keeps no id: a stale one made the next turn's turn/completed look like another turn's, and that turn
      // never ended (the Ubuntu CI hang).
      if (!current.done) turnId = res?.turn?.id ?? null;
    } catch (error) {
      current.finish({ isError: true, final: startFailedFinal(error) });
    }
    return current.promise;
  };
  // the answer of turn/steer arrives later; when it fails (the turn had just ended), onFail gets the message so the
  // caller sends it as the next turn instead of losing it.
  live.steer = ({ text, onFail }) => {
    if (closed || !turn || turn.done || !turnId) return false;
    peer.request('turn/steer', { threadId, input: input(text), expectedTurnId: turnId }).catch((error) => { log(`steer: ${error.message}`); try { onFail?.(error); } catch { /* caller gone */ } });
    return true;
  };
  // Codex's own compaction of the thread (app-server thread/compact/start): the history is summarised and the
  // thread goes on from the summary. An older Codex without the method answers an error, which is passed on. → { ok, error }
  live.compact = async () => {
    if (closed) throw new Error(tr('sys.agents.sessionClosed', { name: 'Codex' }));
    if (turn && !turn.done) throw new Error(tr('sys.agents.busy'));
    turn = new Turn(); compacting = turn;
    const current = turn;
    const timer = setTimeout(() => current.finish({ isError: true, final: tr('sys.agents.noReply', { method: 'thread/compact/start' }) }), 10 * 60_000);
    try {
      await startOnce();
      await peer.request('thread/compact/start', { threadId }, { timeoutMs: 60000 });
    } catch (error) { current.finish({ isError: true, final: error.message }); }
    const r = await current.promise;
    clearTimeout(timer); compacting = null;
    return { ok: !r.isError, error: r.isError ? r.final : null };
  };
  // The turn's id comes in the answer to turn/start, and its first steps can be read before that answer is: a stop asked for
  // then waits for the id instead of finding none and doing nothing.
  live.interrupt = async () => { approvals.clear(); try { await turnStart; } catch { /* the turn never started */ } if (threadId && turnId) { try { await peer.request('turn/interrupt', { threadId, turnId }, { timeoutMs: 8000 }); } catch { /* finishing anyway */ } } };
  live.respond = (requestId, decision) => approvals.respond(requestId, decision);
  live.setModel = (m) => { model = m || null; }; // applied on the next turn/start
  // The chat's permission changed while this process has a turn. A turn of Codex keeps the sandbox and the approvals it
  // started with, so when the chat now allows less the turn stops; the engine starts a process for the new permission on
  // the next message.
  // The internal values have no place in that order: any change to one, or from one to a mode that asks, stops it too.
  live.setPermission = async (p) => {
    const lowered = lowerThan(p, permission) || (p !== permission && (!MODES.includes(p) || (!MODES.includes(permission) && ['plan', 'preguntar'].includes(p))));
    if (live.busy && lowered) { say('sys.agents.modeStopsTurn'); await live.interrupt(); }
  };
  // A process stopped within seconds of starting leaves Codex's sandbox helper behind (a child the tree kill misses): it is
  // given a moment to end by itself first, its input closed.
  live.close = () => {
    releaseAll(); gate.close(); if (closed && !child) return;
    closing = true; closed = true; approvals.clear();
    const mine = child; const link = peer;
    if (!mine || Date.now() - bornAt > YOUNG_MS) { link?.close(); killTree(mine); return; }
    try { mine.stdin?.end(); } catch { /* gone */ }
    const timer = setTimeout(() => { link?.close(); killTree(mine); }, 2000);
    mine.once('exit', () => { clearTimeout(timer); link?.close(); });
  };
  // the plan's windows now (the usage panel's «Recargar»), handled as if Codex had sent them.
  live.refreshUsage = async () => {
    if (closed || !peer) return false;
    try { const r = await peer.request('account/rateLimits/read', {}, { timeoutMs: 8000 }); if (!r?.rateLimits) return false; onNotification('account/rateLimits/updated', { rateLimits: r.rateLimits, fromRead: true }); return true; } catch { return false; }
  };
  // Who this process is signed in as (account/read never refreshes the token and is no turn): the fingerprint and the hint, or
  // null when Codex does not say. The start runs first so a mismatch is found before the first message goes.
  live.whoami = async () => {
    if (closed) return null;
    try {
      await startOnce();
      const r = await peer.request('account/read', { refreshToken: false }, { timeoutMs: 10_000 });
      if (!r || typeof r !== 'object') return null;
      return identityFromCodex(r.account ?? {});
    } catch { return null; }
  };
  live.isClosed = () => closed;
  return live;
}

