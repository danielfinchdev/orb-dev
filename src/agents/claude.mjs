// Claude Code adapter: a live session through the official Claude Agent SDK, driving the
// Claude Code the user installed (pathToClaudeCodeExecutable): its login, its subscription, nothing is copied. One process
// per conversation stays open between turns; answers stream as they are written; every action that needs permission goes
// through the guard (src/domain/security/guard.mjs) and, when it must ask, to an approval card in the app.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { IS_WIN, firstFile, inPath, npmPrefixes, userHome, cleanEnv, within, discoverDir, killTree } from '../platform/proc.mjs';
import { clip, clipCounted, describeInput, mcpEnvByRef, pathValues } from './common.mjs';
import { Turn, Approvals } from './live.mjs';
import { decide, describeAction } from '../domain/security/guard.mjs';
import { claudeMode, claudeAutoSupported, claudeModeAbove, usesNative, lowerThan } from '../domain/security/native-modes.mjs';
import { limits } from '../domain/security/limits.mjs';
import { gitPushBarrier } from '../domain/security/git-barrier.mjs';
import { claudeDenyRules, MANAGED_ALLOW } from '../domain/security/claude-rules.mjs';
import { tr } from '../platform/context.mjs';
import { redactSecretsForCard } from '../shared/secrets-scan.mjs';
import { identityFromClaude } from './identity.mjs';
import { prepareWsl, spawnInDistro, wslGate, guardInput, linuxCwd, resolveInDistro } from './wsl.mjs';
import { logJson } from '../platform/log.mjs';

// Claude Code takes low, medium, high, xhigh and max; «minimal» is Codex's, so it runs as the closest one, «low».
export const claudeEffort = (r) => (r === 'minimal' ? 'low' : r || 'medium');

export const id = 'claude';
export const label = 'Claude Code';
export const kind = 'sdk';
// What this agent can do live: pictures in the message, steer the running turn, native fork, approval requests, models.
export const caps = { images: true, steer: true, fork: true, approvals: true, models: true, context: true, compact: true };

// The assistant's coordinator process never runs commands or edits (that is the agents' work).
// a subagent (Claude Code's Agent tool, «Task» in older versions): its type, what it was asked and its model, so
// the conversation shows it as one row; the steps it takes name it as their parent (parent_tool_use_id).
export function subagentOf(name, input) {
  if (!['Agent', 'Task'].includes(name) || !input || typeof input !== 'object') return {};
  const text = (v, n) => (typeof v === 'string' && v.trim() ? clip(v.trim(), n) : null);
  return { agent: { name: text(input.subagent_type, 60) ?? 'general-purpose', description: text(input.description, 200), model: text(input.model, 60) } };
}
// The task messages of the subagents of a turn: a start remembers its task id (what stopTask asks for); the end of one that was
// stopped, failed or let go in the background becomes its call's result (the call's own result only said "running in the background").
export function subagentTask(m, tasks, background) {
  if (m?.type !== 'system' || !m.tool_use_id) return null;
  if (m.subtype === 'task_started' && (!m.task_type || m.task_type === 'local_agent')) { tasks.set(m.tool_use_id, m.task_id); return null; }
  if (m.subtype !== 'task_notification' || !tasks.has(m.tool_use_id)) return null;
  tasks.delete(m.tool_use_id);
  const bg = background.delete(m.tool_use_id);
  if (!bg && m.status === 'completed') return null;
  return { type: 'item', role: 'tool', kind: 'tool_result', body: { id: m.tool_use_id, output: clip(m.summary ?? '', 3000), error: m.status === 'failed', status: m.status, done: true } };
}
const stepOf = (m) => (m.parent_tool_use_id ? { parent: m.parent_tool_use_id } : {});
// The card's line: describeAction cuts a command at 400 characters, and the owner must be able to read all of what they allow.
// A longer command is kept up to 4000 in all, with its secrets redacted (the card is stored in the database as it is shown) and, when
// it is cut, an ending that says how many characters are missing: the owner must know there is more than they read.
const APPROVAL_COMMAND_MAX = 4000;
export const approvalTitle = ({ tool, command, paths, lang }) => (typeof command === 'string' && command.length > 400
  ? clipCounted(redactSecretsForCard(command, lang), APPROVAL_COMMAND_MAX, lang) : describeAction({ tool, command, paths, lang }));
export const COORDINATOR_DENIED = ['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit', 'WebFetch', 'WebSearch', 'Task', 'Skill', 'PushNotification'];
// Lighter processes: only the project's own settings, and only the MCP servers Orb passes (strict-mcp-config).
const LEAN_SOURCES = ['project', 'local'];
export const FULL_SOURCES = ['user', 'project', 'local'];

// what in a project's .claude/settings*.json would let one agent change the next ones (a task can write that
// folder; the next agent may be another conversation's): programs Claude runs by itself (apiKeyHelper ran from a trusted
// project's settings in a real run, even with an API key set; the other *Helper, aws*/gcp* refresh, processWrapper,
// fileSuggestion, status lines), the environment of its commands and MCP servers (env: NODE_OPTIONS, PATH) and plugins.
// hooks are off anyway (disableAllHooks) and permission rules do not count (allowManagedPermissionRulesOnly). A file
// Orb cannot read as JSON counts too. → ["settings.json: env", …]
const RISKY_KEY = /^env$|helper|authrefresh|credential|wrapper|suggestion|statusline|plugin|marketplace|shell/i;
export function projectSettingsRisk(cwd) {
  const found = [];
  for (const name of ['settings.json', 'settings.local.json']) {
    const file = path.join(cwd, '.claude', name);
    if (!fs.existsSync(file)) continue;
    let json; try { json = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { found.push(name); continue; }
    if (!json || typeof json !== 'object' || Array.isArray(json)) { found.push(name); continue; }
    for (const key of Object.keys(json)) if (RISKY_KEY.test(key)) found.push(`${name}: ${key}`);
  }
  return found;
}
// The project's CLAUDE.md files, for a Claude started without the project's settings (which also stops it reading them).
export function projectNotes(cwd) {
  const parts = [];
  for (const name of ['CLAUDE.md', path.join('.claude', 'CLAUDE.md'), 'CLAUDE.local.md']) {
    try { const text = fs.readFileSync(path.join(cwd, name), 'utf8').trim(); if (text) parts.push(`# ${name.replace(/\\/g, '/')}\n${text.slice(0, 40000)}`); } catch { /* none */ }
  }
  return parts.length ? `Instrucciones del proyecto (sus archivos CLAUDE.md):\n\n${parts.join('\n\n')}` : '';
}

export function detect(cfg = {}) {
  const home = userHome();
  const pkg = (dir) => path.join(dir, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', IS_WIN ? 'claude.exe' : 'claude');
  const candidates = [cfg.path, ...inPath('claude'), path.join(home, '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude'), ...npmPrefixes('claude').map(pkg)];
  const cmd = firstFile(candidates);
  return cmd ? { cmd, pre: [] } : null;
}

export function loginState() {
  const dir = process.env.CLAUDE_CONFIG_DIR || path.join(userHome(), '.claude');
  if (firstFile([path.join(dir, '.credentials.json')])) return 'si';
  // On some systems the credentials live in the OS keychain: the file is not proof of a missing login.
  return fs.existsSync(dir) ? 'desconocido' : 'no';
}

export const loginCommand = (exe) => ({ cmd: exe.cmd, args: [...exe.pre] });
// signs in without a console (src/agents/login.mjs: `claude auth login`, hidden).
export const windowlessLogin = true;

const textOf = (content) => Array.isArray(content) ? content.map((c) => c.text ?? (c.type === 'image' ? '[imagen]' : '')).join('\n') : String(content ?? '');
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };

// An endless input stream for the SDK (streaming input mode): send() pushes messages, close() ends it.
function inputQueue() {
  const items = []; let wake = null; let closed = false;
  return {
    push(msg) { items.push(msg); wake?.(); },
    close() { closed = true; wake?.(); },
    async *[Symbol.asyncIterator]() {
      while (true) {
        while (items.length) yield items.shift();
        if (closed) return;
        await new Promise((r) => { wake = r; });
        wake = null;
      }
    }
  };
}

function userMessage(text, images = []) {
  const content = [{ type: 'text', text }];
  for (const file of images) {
    const type = IMAGE_TYPES[path.extname(file).toLowerCase()];
    if (!type) continue;
    try { content.push({ type: 'image', source: { type: 'base64', media_type: type, data: fs.readFileSync(file).toString('base64') } }); } catch { /* unreadable: the path is in the text too */ }
  }
  return { type: 'user', message: { role: 'user', content }, parent_tool_use_id: null, origin: { kind: 'human' } };
}

// the models this Claude Code offers (the SDK's supportedModels: what /model shows), before any conversation. The
// process starts with an input that never sends a message, so nothing is spent; it is closed once it has answered.
// The "default" row is not a model of its own: it marks which one Claude uses by default (resolvedModel).
export async function discoverModels(exe, cfg = {}, env = {}) {
  const { query: sdkQuery } = await import('@anthropic-ai/claude-agent-sdk');
  const abort = new AbortController();
  let release = null;
  const silent = { async *[Symbol.asyncIterator]() { await new Promise((r) => { release = r; }); } };
  let q = null;
  try {
    q = sdkQuery({ prompt: silent, options: { cwd: discoverDir(), pathToClaudeCodeExecutable: exe.cmd, env: cleanEnv(env), settingSources: [], extraArgs: { 'strict-mcp-config': null }, mcpServers: {}, abortController: abort, stderr: () => {} } });
    const rows = await within(q.supportedModels(), 40000);
    if (!Array.isArray(rows)) return null;
    const usual = rows.find((m) => m.value === 'default')?.resolvedModel ?? null;
    let marked = false;
    return rows.filter((m) => m?.value && m.value !== 'default').map((m) => {
      const isDefault = !marked && usual && (m.resolvedModel ?? m.value) === usual;
      if (isDefault) marked = true;
      // the reasoning levels the model takes (low, medium, high and, when the model has them, xhigh and max).
      const efforts = Array.isArray(m.supportedEffortLevels) ? m.supportedEffortLevels.filter((e) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(e)) : null;
      return { id: m.value, label: m.displayName || m.value, ...(m.resolvedModel && m.resolvedModel !== m.value ? { resolved: m.resolvedModel } : {}), ...(isDefault ? { default: true } : {}), ...(efforts?.length ? { efforts } : {}) };
    });
  } catch { return null; } finally { release?.(); try { q?.close(); } catch { /* gone */ } try { abort.abort(); } catch { /* gone */ } }
}

// Who is signed in to a folder (CLAUDE_CONFIG_DIR), asked like discoverModels asks: a process whose input never sends a
// message, so nothing is spent. → { who, hint, viaKey, external, plan } or null when it does not answer in time.
export async function accountIdentity(exe, env = {}, { timeoutMs = 15000 } = {}) {
  const { query: sdkQuery } = await import('@anthropic-ai/claude-agent-sdk');
  const abort = new AbortController();
  let release = null;
  const silent = { async *[Symbol.asyncIterator]() { await new Promise((r) => { release = r; }); } };
  let q = null;
  try {
    q = sdkQuery({ prompt: silent, options: { cwd: discoverDir(), pathToClaudeCodeExecutable: exe.cmd, env: cleanEnv(env), settingSources: [], extraArgs: { 'strict-mcp-config': null }, mcpServers: {}, abortController: abort, stderr: () => {} } });
    return identityFromClaude(await within(q.accountInfo(), timeoutMs));
  } catch { return null; } finally { release?.(); try { q?.close(); } catch { /* gone */ } try { abort.abort(); } catch { /* gone */ } }
}

// The SDK's error kinds, in plain words.
const RESULT_KEY = { error_during_execution: 'sys.agents.result.duringExecution', error_max_turns: 'sys.agents.result.maxTurns', error_max_budget_usd: 'sys.agents.result.maxBudget', error_max_structured_output_retries: 'sys.agents.result.structuredOutput' };

// whether a result answers a message of Orb's (sent with origin «human»), not a notice Claude handles by itself.
export const answersOrb = (m) => !(m?.origin?.kind && m.origin.kind !== 'human');

// Claude loads the skills of core by itself (a plugin); agents without this get them in their brief.
export const nativeSkills = true;

// Glob and Grep patterns are checked too (where they reach): Glob's pattern and Grep's glob (its pattern is a regular
// expression, not a path). Relative patterns are resolved from the folder the tool searches (its path), not the agent's.
export function toolPatterns(toolName, toolInput) {
  const base = typeof toolInput?.path === 'string' && toolInput.path ? toolInput.path : null;
  const at = (p) => (base && !path.isAbsolute(p) && !path.win32.isAbsolute(p) && !/^~[\\/]/.test(p) ? path.join(base, p) : p);
  return (toolName === 'Grep' ? [toolInput?.glob] : [toolInput?.pattern, toolInput?.glob]).filter((x) => typeof x === 'string' && x).map(at);
}

// Claude Code's own mode for a permission, and whether it had to go down (a model without the automatic mode). «Solo
// lectura» and «Revisar y probar» keep the old guard: Claude asks for everything in «default» and decide() answers.
export const sdkModeOf = (permission, model) => claudeMode(permission, { autoSupported: claudeAutoSupported(model) }) ?? { mode: 'default', downgraded: false };
// Claude edits files natively in plan mode too, so its writers are what «Planificar» must keep refusing.
const PLAN_WRITERS = /^(edit|write|multiedit|notebookedit)$/i;
// How long a PreToolUse hook may wait for the owner's answer to a card (seconds), and when Orb itself denies the card:
// before that, because a hook that runs out of time counts as «no objection».
const HOOK_WAIT = 86400;
const HOOK_GIVE_UP_MS = 23 * 3600_000;

// Orb's own tools always in the prompt (Claude Code's alwaysLoad), never behind its tool search: Orbe reported
// spending three steps fetching orb_* tools before each use. The other servers (the user's connectors) stay deferrable.
export const orbAlwaysLoaded = (servers) => (servers?.orb ? { ...servers, orb: { ...servers.orb, alwaysLoad: true } } : servers);

// options: exe, cwd, model, reasoning, permission, resumeId, newSessionId, forkSession, mcpServers, env, systemPrompt
// (appended to Claude Code's own), tools ({ allowed, disallowed }), addDirs, budgetUsd, internalDir, log, onEvent, skills
// ({ plugin, root, list }, the skills of core that are on)
export function createLive(o) {
  const onEvent = o.onEvent ?? (() => {});
  const log = o.log ?? (() => {});
  const approvals = new Approvals(onEvent);
  const input = inputQueue();
  const abort = new AbortController();
  let permission = o.permission ?? 'editar';
  const background = new Set(); // the subagents the user let go on without the turn
  const subTasks = new Map(); // a subagent's tool call id -> its task id (what stopTask asks for)
  const calls = new Map(); // the tool calls in flight: id -> { name, input }, to say what the classifier refused
  let startError = null; let turn = null; let query = null; let closed = false; let started = null; let child = null; let compactResult = null;
  // What the process is started for and keeps for its life (the engine starts another one for anything else, sessions.mjs
  // › liveKey): the modes of Claude Code or the old guard with its tools taken away, the right to bypass permissions, and
  // the push barrier (barrierOn: whether git's settings really are in its environment).
  const born = permission; const native = usesNative('claude', born); const bypass = born === 'total'; let barrierOn = false;
  // Claude Code's own mode as the process last reported it or Orb last set it. `permission` follows the chat while a turn
  // runs; every change of mode goes through followMode, one at a time. broken: a lower mode could not be set.
  let liveMode = null; let modeWork = Promise.resolve(); let broken = false;
  const said = new Set();
  const say = (key, vars = {}) => { if (!said.has(key)) { said.add(key); onEvent({ type: 'item', role: 'system', kind: 'status', body: tr(key, { name: label, ...vars }) }); } };
  // The highest mode the chat had in the turn under way: what a step may run in at most (a mode lowered a moment ago may
  // still show in a call already on its way).
  let turnTop = null;
  const raiseTop = () => { const { mode } = sdkModeOf(permission, o.model); if (turnTop === null || claudeModeAbove(mode, turnTop)) turnTop = mode; };
  const approved = new Map(); // plan mode only: tool call id → its input, for calls the owner already answered in the hook
  const live = {
    sessionId: o.resumeId ?? o.newSessionId ?? null,
    caps: { steer: true, approvals: true, fork: true, interrupt: true, context: true, models: true, compact: true },
    pid: null,
    get busy() { return Boolean(turn && !turn.done); }
  };

  // An agent in a WSL distro reports Linux paths: the guard (which runs here, on Windows) reads them as the Windows paths they are.
  const wslCwd = o.wsl ? linuxCwd(o.cwd ?? '', o.wsl.distro) ?? '/' : null;
  const inputOf = (toolName, toolInput) => {
    const base = { tool: toolName, command: toolInput?.command ?? '', paths: pathValues(toolInput), patterns: toolPatterns(toolName, toolInput) };
    return o.wsl ? guardInput(o.wsl.distro, wslCwd, base, wslReal.get(toolInput) ?? new Map()) : base;
  };
  // the distro's own realpath of the paths of a call (links are Linux's to follow); asked before the call is judged
  const wslReal = new WeakMap();
  const wslResolve = async (toolInput) => { if (o.wsl && toolInput && typeof toolInput === 'object') wslReal.set(toolInput, await resolveInDistro({ distro: o.wsl.distro, cwdLinux: wslCwd, paths: pathValues(toolInput), exec: o.wsl.exec })); };
  // once: Orb's fixed limits asked (live.mjs › Approvals).
  const ask = (id, toolName, toolInput, reason, { once = false } = {}) => {
    const { command, paths } = inputOf(toolName, toolInput);
    // summary: what the agent itself says the command is for (Claude's Bash tool asks it for a description).
    return approvals.ask({ id: id ?? `${toolName}-${Date.now()}`, tool: toolName, title: approvalTitle({ tool: toolName, command, paths, lang: o.lang }), raw: typeof command === 'string' ? command : null, reason, input: describeInput(toolInput, toolName), summary: typeof toolInput?.description === 'string' ? toolInput.description.slice(0, 200) : undefined, once });
  };
  // «Siempre» keeps the rules Claude Code proposes for this process only. Never a change of mode: that is Orb's to make.
  const sticky = (ctx) => { const rules = (ctx.suggestions ?? []).filter((s) => s?.type === 'addRules').map((s) => ({ ...s, destination: 'session' })); return rules.length ? { updatedPermissions: rules } : {}; };
  // Orb's fixed limits (core, publishing) on top of the mode, for every call of the main thread and of its subagents.
  const limitsOf = (toolName, toolInput) => limits({ ...inputOf(toolName, toolInput), permission, internalDir: o.internalDir, cwd: o.cwd, lang: o.lang, userAsked: o.userAsked?.() ?? [], pushBarrier: o.wsl ? false : barrierOn });
  const refusal = (reason) => `Orb no lo permite: ${reason}.`;
  const DECLINED = 'El usuario no lo ha permitido. Busca otra forma o explica qué necesitas.';

  // Claude Code's mode follows the chat's permission and the model (one without the automatic mode runs «Aceptar
  // ediciones»; the chat says it once). One change at a time, each reading what is wanted when its turn comes, so two quick
  // changes can never cross. A process that was not started to bypass permissions cannot be told to: the next turn starts
  // one that can. A lower mode that cannot be set stops the turn, and the engine starts the process again.
  const followMode = () => {
    modeWork = modeWork.then(async () => {
      if (!native || !query || closed) return;
      const { mode, downgraded } = sdkModeOf(permission, o.model);
      if (downgraded) say('sys.agents.autoDowngraded');
      if (mode === liveMode || (mode === 'bypassPermissions' && !bypass)) return;
      try { await query.setPermissionMode(mode); liveMode = mode; } catch (error) {
        log(`modo ${mode}: ${error?.message ?? error}`);
        if (claudeModeAbove(liveMode, mode)) { broken = true; say('sys.agents.modeNotLowered'); live.interrupt(); }
      }
    });
    return modeWork;
  };
  // What the process says its mode is (at the start of each turn and when it changes). Above the chat's, it is put back.
  const noteMode = (reported) => {
    if (!native || reported === liveMode) return;
    liveMode = reported;
    if (claudeModeAbove(reported, sdkModeOf(permission, o.model).mode)) { log(`modo de Claude por encima del chat: ${reported}`); followMode(); }
  };

  // The hook runs before the mode decides, on every call: a denial is final, a question goes to the owner's card, and what
  // passes is left to the mode (nothing is said). A change of mode on its way lands first. Whatever fails is a denial.
  const preToolUse = async (input, toolUseID, { signal } = {}) => {
    const reply = (decision, reason) => ({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: decision, permissionDecisionReason: reason } });
    try {
      if (o.wsl) { const g = wslGate(input.tool_name, input.tool_input); if (g) return reply('deny', refusal(g)); await wslResolve(input.tool_input); }
      if (!native) return {};
      await modeWork;
      if (broken) return reply('deny', tr('sys.agents.modeNotLowered', { name: label }));
      // A subagent may carry a permission mode of its own (the project's agent files): never one above the chat's.
      raiseTop();
      if (claudeModeAbove(input.permission_mode, turnTop)) return reply('deny', refusal(tr('sys.agents.modeAboveChat')));
      const verdict = limitsOf(input.tool_name, input.tool_input);
      if (!verdict) return {};
      if (verdict.decision === 'deny') return reply('deny', refusal(verdict.reason));
      const id = input.tool_use_id ?? toolUseID ?? `hook-${Date.now()}`;
      // Claude Code takes a hook that ran out of time as «no objection»: the card is denied before that, and when Claude
      // itself gives the call up
      const deny = () => approvals.respond(id, 'deny');
      const giveUp = setTimeout(deny, HOOK_GIVE_UP_MS); giveUp.unref?.();
      signal?.addEventListener?.('abort', deny, { once: true });
      const answer = await ask(id, input.tool_name, input.tool_input, verdict.reason, { once: true }).finally(() => { clearTimeout(giveUp); signal?.removeEventListener?.('abort', deny); });
      if (answer === 'deny') return reply('deny', DECLINED);
      // In plan mode a hook's «allow» would also skip the mode's own refusals: the mode decides, and canUseTool does not ask
      // again about this same call.
      if (liveMode !== 'plan') return reply('allow', 'El usuario lo ha permitido.');
      approved.set(id, JSON.stringify(input.tool_input ?? null));
      return {};
    } catch { return reply('deny', 'Orb no pudo evaluarlo.'); }
  };

  const canUseTool = async (toolName, toolInput, ctx) => {
    const g = o.wsl ? wslGate(toolName, toolInput) : null;
    if (g) return { behavior: 'deny', message: refusal(g) };
    await wslResolve(toolInput).catch(() => {});
    return (native ? judgeNative : judge)(toolName, toolInput, ctx).catch(() => ({ behavior: 'deny', message: 'Orb no pudo evaluarlo.' }));
  };
  // «Solo lectura» and «Revisar y probar»: the old guard decides every call.
  const judge = async (toolName, toolInput, ctx = {}) => {
    const { command, paths, patterns } = inputOf(toolName, toolInput);
    const verdict = decide({ permission, tool: toolName, command, paths, patterns, internalDir: o.internalDir, cwd: o.cwd, lang: o.lang, android: Boolean(o.android?.()), projectDir: o.projectDir, userAsked: o.userAsked?.() ?? [] });
    // what «Auto» lets through that «Preguntar» would have asked is said in the chat (one quiet line).
    if (verdict.auto) onEvent({ type: 'auto', title: typeof toolInput?.description === 'string' && toolInput.description.trim() ? toolInput.description : describeAction({ tool: toolName, command, paths, lang: o.lang }), reason: verdict.reason });
    if (verdict.decision === 'allow') return { behavior: 'allow', updatedInput: toolInput };
    if (verdict.decision === 'deny') return { behavior: 'deny', message: refusal(verdict.reason) };
    const answer = await ask(ctx.toolUseID, toolName, toolInput, verdict.reason);
    if (answer === 'deny') return { behavior: 'deny', message: DECLINED };
    return { behavior: 'allow', updatedInput: toolInput, ...(answer === 'always' ? sticky(ctx) : {}) };
  };
  // The modes of Claude Code: what its mode would ask reaches the owner's card, and nothing else does.
  const judgeNative = async (toolName, toolInput, ctx = {}) => {
    const allow = (extra = {}) => ({ behavior: 'allow', updatedInput: toolInput, ...extra });
    const refuse = (message) => ({ behavior: 'deny', message });
    const answered = approved.get(ctx.toolUseID); approved.delete(ctx.toolUseID);
    if (answered !== undefined && answered === JSON.stringify(toolInput ?? null)) return allow();
    const verdict = limitsOf(toolName, toolInput);
    if (verdict?.decision === 'deny') return refuse(refusal(verdict.reason));
    // Claude Code words its own reason in English only, so it is shown to an owner who reads Orb in English.
    const reason = verdict?.reason ?? (o.lang === 'en' && typeof ctx.decisionReason === 'string' && ctx.decisionReason ? ctx.decisionReason : tr('sys.agents.claudeAsks', { name: label }));
    // A plan is approved only by the owner. Claude then goes on in the chat's own mode, never above it; a chat in
    // «Planificar» goes on in «Manual», and the engine is told so that the chat shows and keeps it.
    if (toolName === 'ExitPlanMode' && liveMode === 'plan') {
      const wasPlan = permission === 'plan';
      if (await ask(ctx.toolUseID, toolName, toolInput, tr(wasPlan ? 'sys.agents.planApproval' : 'sys.agents.planApprovalBack', { name: label, mode: tr(`permission.${permission}`) })) === 'deny') return refuse(DECLINED);
      if (wasPlan) permission = 'preguntar';
      const { mode } = sdkModeOf(permission, o.model); const target = mode === 'bypassPermissions' && !bypass ? 'default' : mode;
      liveMode = target;
      if (wasPlan) onEvent({ type: 'permission', permission: 'preguntar', reason: 'plan-approved' });
      return allow({ updatedPermissions: [{ type: 'setMode', mode: target, destination: 'session' }] });
    }
    // leaving a plan Claude entered by itself and asking the owner a question change nothing
    if (toolName === 'ExitPlanMode' || toolName === 'AskUserQuestion') return allow();
    if (PLAN_WRITERS.test(toolName) && liveMode === 'plan') return refuse(refusal(tr('sys.agents.planReadOnly')));
    if (/^mcp__orb__/.test(toolName) || permission === 'total') return allow();
    const answer = await ask(ctx.toolUseID, toolName, toolInput, reason, { once: verdict?.decision === 'ask' });
    return answer === 'deny' ? refuse(DECLINED) : allow(answer === 'always' ? sticky(ctx) : {});
  };

  const handle = (m) => {
    if (m.session_id && m.session_id !== live.sessionId) { live.sessionId = m.session_id; onEvent({ type: 'session', id: m.session_id }); }
    if (m.type === 'system' && m.subtype === 'init') onEvent({ type: 'item', role: 'system', kind: 'status', body: `${label} · ${m.model ?? ''}`.trim() });
    // the subagents of this turn: their task ids (to stop one) and how a backgrounded or stopped one ended (its call's own
    // result only says «running in the background»)
    const ended = subagentTask(m, subTasks, background);
    if (ended) onEvent(ended);
    // how a compaction went (/compact): the status line says whether it worked, the boundary how much was left.
    if (m.type === 'system' && m.subtype === 'status' && m.compact_result) compactResult = { ok: m.compact_result === 'success', error: m.compact_error ?? null };
    if (m.type === 'system' && m.subtype === 'compact_boundary') { compactResult ??= { ok: true, error: null }; onEvent({ type: 'compacted', before: m.compact_metadata?.pre_tokens ?? null, after: m.compact_metadata?.post_tokens ?? null }); }
    if (m.type === 'system' && (m.subtype === 'init' || m.subtype === 'status') && typeof m.permissionMode === 'string') noteMode(m.permissionMode);
    // what Claude's classifier refused (nothing to approve): one quiet line
    if (m.type === 'system' && m.subtype === 'permission_denied') {
      const call = calls.get(m.tool_use_id); const { command, paths } = inputOf(m.tool_name, call?.input);
      onEvent({ type: 'item', role: 'system', kind: 'status', body: tr('sys.agents.classifierDenied', { name: label, what: describeAction({ tool: m.tool_name, command, paths, lang: o.lang }), why: m.decision_reason ?? m.message ?? '' }).trim() });
    }
    if (m.type === 'stream_event' && !m.parent_tool_use_id) {
      const e = m.event;
      if (e?.type === 'content_block_delta' && e.delta?.type === 'text_delta') onEvent({ type: 'delta', text: e.delta.text });
    }
    if (m.type === 'assistant') {
      const sub = Boolean(m.parent_tool_use_id); // a subagent's step: shown, but not part of the final answer
      for (const part of m.message?.content ?? []) {
        if (part.type === 'text' && part.text?.trim()) { onEvent({ type: 'item', role: 'assistant', kind: 'text', body: part.text, sub }); if (!sub) turn?.addText(part.text); }
        if (part.type === 'thinking' && part.thinking?.trim()) onEvent({ type: 'item', role: 'assistant', kind: 'reasoning', body: clip(part.thinking, 4000) });
        if (part.type === 'tool_use') calls.set(part.id, { name: part.name, input: part.input });
        if (part.type === 'tool_use') onEvent({ type: 'item', role: 'tool', kind: 'tool', body: { id: part.id, name: String(part.name ?? '').replace(/^mcp__orb__/, 'orb:'), input: describeInput(part.input, part.name), sub, ...stepOf(m), ...subagentOf(part.name, part.input) } });
      }
    }
    if (m.type === 'user') {
      for (const part of Array.isArray(m.message?.content) ? m.message.content : []) {
        if (part.type === 'tool_result') calls.delete(part.tool_use_id);
        if (part.type === 'tool_result') onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: part.tool_use_id, output: clip(textOf(part.content), 3000), error: Boolean(part.is_error), ...stepOf(m) } });
      }
    }
    if (m.type === 'rate_limit_event') {
      const r = m.rate_limit_info ?? {};
      const resetAt = r.resetsAt ? r.resetsAt * 1000 : null;
      onEvent({ type: 'rate', status: r.status, resetAt, utilization: r.utilization ?? null, window: r.rateLimitType ?? null });
      if (r.status === 'rejected') { onEvent({ type: 'limit', resetAt, message: tr('sys.agents.limit', { name: 'Claude' }) }); if (turn) turn.limit = { resetAt }; }
    }
    // a result that does not answer Orb's message (origin «task-notification»: Claude first handles a notice left by
    // the conversation it resumes, such as a background command of the previous session) does not end Orb's turn. Taking
    // it as the answer, a task resumed after a close passed as done in seconds while Claude was still working.
    if (m.type === 'result' && !answersOrb(m)) { log(`resultado de ${m.origin.kind}: no es la respuesta al mensaje de Orb`); return; }
    if (m.type === 'result') {
      calls.clear(); approved.clear();
      const usage = { costUsd: m.total_cost_usd ?? null, inputTokens: m.usage?.input_tokens ?? null, outputTokens: m.usage?.output_tokens ?? null, cacheReadTokens: m.usage?.cache_read_input_tokens ?? null, cacheWriteTokens: m.usage?.cache_creation_input_tokens ?? null, turns: m.num_turns ?? null, costCumulative: true, costScope: m.session_id ?? null };
      onEvent({ type: 'item', role: 'system', kind: 'usage', body: usage });
      const isError = Boolean(m.is_error) || Boolean(m.subtype && m.subtype !== 'success');
      const final = typeof m.result === 'string' && m.result ? m.result : turn?.text ?? '';
      if (isError) onEvent({ type: 'item', role: 'error', kind: 'text', body: clip(final || (RESULT_KEY[m.subtype] && tr(RESULT_KEY[m.subtype])) || m.subtype || 'error', 3000) });
      if (isError && /usage limit|rate limit|limit reached|resets? (at|in)/i.test(final) && turn && !turn.limit) turn.limit = { resetAt: null };
      turn?.finish({ final, isError, usage, stopReason: m.subtype ?? null });
      // How full the context is, for the meter in the window (best effort; older CLIs do not answer).
      query?.getContextUsage?.().then((c) => onEvent({ type: 'context', used: c.totalTokens, size: c.maxTokens || c.rawMaxTokens })).catch(() => {});
      planUsage();
    }
  };
  // the plan's windows (session, weekly, weekly of a model) as /usage shows them: Claude only sends them by itself
  // near a limit, so they are asked after a turn, at most every 90 s (experimental SDK call: best effort, any version).
  let usageAt = 0;
  // force (the usage panel's «Recargar») asks now, whatever the 90 s; the engine limits how often (usage.refresh).
  const planUsage = ({ force = false } = {}) => {
    const ask = query?.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET;
    if (typeof ask !== 'function' || (!force && Date.now() - usageAt < 90_000)) return Promise.resolve(false);
    usageAt = Date.now();
    return Promise.resolve(ask.call(query, { skipBehaviors: true })).then((u) => {
      const r = u?.rate_limits;
      if (!r) return false;
      const send = (window, w) => { if (w?.utilization == null) return; onEvent({ type: 'rate', status: 'allowed', resetAt: w.resets_at ? Date.parse(w.resets_at) || null : null, utilization: w.utilization / 100, window }); };
      for (const k of ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet']) send(k, r[k]);
      for (const m of r.model_scoped ?? []) if (m?.display_name) send(`seven_day_${String(m.display_name).toLowerCase().replace(/[^a-z0-9]+/g, '_')}`, m);
      return true;
    }).catch(() => false);
  };

  const start = async () => {
    const sdkQuery = o.sdkQuery ?? (await import('@anthropic-ai/claude-agent-sdk')).query;
    // The SDK hands mcpServers to Claude Code as --mcp-config <json>: the values go in Claude Code's environment and the
    // config only names them (Claude Code expands ${VAR} in --mcp-config, as in .mcp.json).
    const mcp = mcpEnvByRef(o.mcpServers, (name) => `\${${name}}`);
    // a project whose settings would run programs or change the environment is started without its settings
    // files; its CLAUDE.md still reaches Claude, through the system prompt.
    const risky = o.cwd ? projectSettingsRisk(o.cwd) : [];
    const notes = risky.length ? projectNotes(o.cwd) : '';
    if (risky.length) {
      log(`ajustes del proyecto sin cargar: ${risky.join(', ')}`);
      onEvent({ type: 'item', role: 'system', kind: 'status', body: tr('sys.agents.projectSettingsSkipped', { keys: risky.join(', ') }) });
    }
    // Every push fails inside the agent's environment (and its scripts) when the engine asks for the barrier. Without it
    // (not asked for, or git could not make it) limits.mjs asks the owner about each `git push` instead. A folder without a
    // repository has the base barrier alone.
    let env = cleanEnv({ ...(o.env ?? {}), ...mcp.env });
    // In a distro the barrier is made by the git of the distro (prepareWsl) and the agent never starts without it.
    let wslPlan = null;
    if (o.wsl) wslPlan = await prepareWsl({ distro: o.wsl.distro, cwd: o.cwd, exec: o.wsl.exec });
    if (native && o.pushBarrier && !o.wsl) {
      const barrier = await gitPushBarrier(o.cwd ?? '.', { base: env });
      // with the owner's own pushInsteadOf rules the barrier may not cover every push: git keeps it, and each `git push` asks too
      barrierOn = Boolean(barrier.env) && !barrier.existing.length;
      if (barrier.env) { env = { ...env, ...barrier.env }; if (barrier.existing.length) say('sys.agents.pushBarrierUserRules', { rules: barrier.existing.join(', ') }); } else say('sys.agents.pushBarrierFailed', { reason: barrier.reason });
    }
    // The mode the process is started for. A change of the chat's that came while starting is followed once it runs.
    const { mode, downgraded } = sdkModeOf(born, o.model);
    if (downgraded) say('sys.agents.autoDowngraded');
    liveMode = mode;
    const options = {
      cwd: o.cwd,
      pathToClaudeCodeExecutable: o.exe.cmd,
      env,
      model: o.model || undefined,
      effort: claudeEffort(o.reasoning),
      includePartialMessages: true,
      // Full access runs as Claude Code does for the user: his user/project/local settings, CLAUDE.md, memory, plugins, skills,
      // MCP servers and hooks, plus Claude in Chrome. Orb's own hook and its core's deny rules still apply (managedSettings).
      // A project whose settings could run programs or change the environment (risky) still loses its own files: only the
      // user's settings load, and the project's CLAUDE.md reaches Claude through the system prompt.
      settingSources: bypass ? (risky.length ? ['user'] : FULL_SOURCES) : risky.length ? [] : LEAN_SOURCES,
      extraArgs: bypass ? { chrome: null } : { 'strict-mcp-config': null },
      // a stdio server is a Windows program: it cannot run in the distro (and must not be started through interop)
      mcpServers: orbAlwaysLoaded(o.wsl ? Object.fromEntries(Object.entries(mcp.servers ?? {}).filter(([, v]) => v?.url)) : mcp.servers),
      additionalDirectories: o.addDirs ?? [],
      abortController: abort,
      canUseTool,
      hooks: { PreToolUse: [{ hooks: [preToolUse], timeout: HOOK_WAIT }] },
      permissionMode: mode,
      ...(bypass ? { allowDangerouslySkipPermissions: true } : {}),
      stderr: (d) => log(`stderr: ${d}`),
      // no hooks of the project's .claude/settings*.json: a task could leave one there that later agents in the same
      // folder (other conversations) would run with their environment. (Managed policy hooks still apply.)
      // nor the commands a skill or a slash command runs when it loads (!`…` in its text): checked with the real
      // Claude Code, they ran without asking canUseTool. (A skill's allowed-tools skipped it too: the skills of core reach
      // Claude without it, src/domain/extensions/extensions.mjs › exposeSkills.)
      settings: { fastMode: false, disableAllHooks: !bypass, disableSkillShellExecution: !bypass || risky.length > 0 },
      // nor its permission rules: an allow rule there (Bash, Edit…) would let Claude act without asking Orb's
      // guard (canUseTool), past «leer», «probar» and «Cosas que nadie toca». Only policy rules count (checked with the
      // real Claude Code: a trusted project's "allow": ["Bash"] does not skip the guard, and CLAUDE.md still loads).
      // Orb's own tools never ask, and its core and credential folders are closed to Claude's own file tools in every mode.
      managedSettings: { allowManagedPermissionRulesOnly: true, permissions: { allow: [...MANAGED_ALLOW], deny: o.internalDir ? claudeDenyRules(o.internalDir, born) : [] } },
      // spawn Claude Code ourselves so Orb knows its process (live.pid) and can stop its whole tree when the task
      // ends — otherwise its background shells (bash.exe) can outlive the turn, holding an isolated copy's folder open and
      // leaving test servers behind. The signal is forwarded by the SDK after its own graceful stdin-close window.
      spawnClaudeCodeProcess: (opts) => {
        child = wslPlan ? spawnInDistro(wslPlan, opts, { spawn: o.wsl.spawn ?? spawn, extraNames: Object.keys(mcp.env ?? {}) })
          : spawn(opts.command, opts.args, { cwd: opts.cwd, env: opts.env, signal: opts.signal, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: !IS_WIN }); // own process group on Linux (killTree)
        live.pid = child.pid ?? null;
        try { child.stderr?.setEncoding('utf8'); child.stderr?.on('data', (d) => log(`stderr: ${d}`)); child.stderr?.on('error', () => {}); } catch { /* best effort */ }
        return child;
      }
    };
    if (o.resumeId) options.resume = o.resumeId; else if (o.newSessionId) options.sessionId = o.newSessionId;
    if (o.forkSession) options.forkSession = true;
    const append = [o.systemPrompt, notes].filter(Boolean).join('\n\n');
    if (append) options.systemPrompt = { type: 'preset', preset: 'claude_code', append };
    if (o.tools?.allowed?.length) options.allowedTools = o.tools.allowed;
    // PushNotification is Claude Code's own push to the user's phone (it answers «not sent» while the terminal is active): the
    // owner is told through Orb's notices, and the assistant has orb_notify_phone for it. No agent uses it.
    const disallowed = [...new Set(['PushNotification', ...(o.tools?.disallowed ?? []), ...(born === 'leer' ? ['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit', 'MultiEdit'] : born === 'probar' ? ['Edit', 'Write', 'NotebookEdit', 'MultiEdit'] : [])])];
    if (disallowed.length) options.disallowedTools = disallowed;
    // Claude in Chrome (it drives the user's own browser) only under «Acceso total» (--chrome above); every other agent's
    // browser is Orb's (orb_browser_*), with Orb's browser rules.
    if (o.budgetUsd) options.maxBudgetUsd = o.budgetUsd;
    // the skills of core that are on, as a plugin Orb makes (src/domain/extensions/extensions.mjs › exposeSkills): Claude lists
    // them («orb-skills:<name>») and loads one when it fits. Checked with the real Claude Code (supportedCommands).
    if (o.skills?.list?.length) options.plugins = [{ type: 'local', path: o.skills.plugin }];
    query = sdkQuery({ prompt: input, options });
    if (permission !== born) { const now = permission; permission = born; live.setPermission(now); }
    (async () => {
      // the streamed pieces of each answer are not written to the run log one by one (a disk write per token); the
      // whole message that follows them is.
      try { for await (const m of query) { if (m?.type !== 'stream_event') log(logJson(m)); handle(m); } }
      catch (error) {
        log(`fin con error: ${error?.stack ?? error}`);
        if (turn && !turn.done) turn.finish({ isError: true, final: closed ? tr('sys.agents.stopped') : tr('sys.agents.exitedWith', { name: label, error: error?.message ?? error }) });
      } finally {
        closed = true; approvals.clear(); background.clear();
        onEvent({ type: 'exit', code: 0, stderr: '' });
        if (turn && !turn.done) turn.finish({ isError: !turn.text, final: turn.text || tr('sys.agents.exitedEarly', { name: label }) });
      }
    })();
  };

  live.send = async ({ text, images = [] }) => {
    if (closed) throw new Error(tr('sys.agents.sessionClosed', { name: label }));
    if (turn && !turn.done) throw new Error(tr('sys.agents.busy'));
    turn = new Turn(); turnTop = null; raiseTop();
    const current = turn;
    started ??= start().catch((error) => { closed = true; startError = error; });
    await started;
    if (startError) current.finish({ isError: true, final: tr('sys.agents.startFailed', { name: label, error: startError.message }) });
    if (!closed) input.push(userMessage(text, images));
    return current.promise;
  };
  // A message for the running turn: Claude reads it at its next step (between tool calls) and it stays the same turn
  // ('now' would interrupt the turn instead).
  live.steer = ({ text }) => { if (closed || !turn || turn.done) return false; input.push({ ...userMessage(text), priority: 'next' }); return true; };
  // Claude Code's own compaction (/compact): the conversation is summarised and goes on from the summary, with the
  // same session id. → { ok, error }
  live.compact = async ({ instructions = '' } = {}) => {
    if (closed) throw new Error(tr('sys.agents.sessionClosed', { name: label }));
    if (turn && !turn.done) throw new Error(tr('sys.agents.busy'));
    turn = new Turn(); compactResult = null;
    const current = turn;
    started ??= start().catch((error) => { closed = true; startError = error; });
    await started;
    if (startError) current.finish({ isError: true, final: tr('sys.agents.startFailed', { name: label, error: startError.message }) });
    if (!closed) input.push(userMessage(instructions ? `/compact ${instructions}` : '/compact'));
    const r = await current.promise;
    const ok = !r.isError && compactResult?.ok !== false;
    return { ok, error: ok ? null : compactResult?.error || r.final || null };
  };
  live.interrupt = async () => { approvals.clear(); try { await query?.interrupt(); } catch { /* not running */ } };
  // one subagent only: stopped, or let go on in the background (the turn stops waiting for it). → whether one was found
  live.stopSubagent = async (toolId) => { const task = subTasks.get(toolId); if (!task || !query) return false; await query.stopTask(task); return true; };
  live.backgroundSubagent = async (toolId) => {
    if (!subTasks.has(toolId) || !query || !(await query.backgroundTasks(toolId))) return false;
    background.add(toolId); onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: toolId, output: '', background: true } });
    return true;
  };
  // subagents let go in the background that have not ended yet: they outlive the turn that started them
  live.hasBackground = () => background.size > 0;
  live.respond = (requestId, decision) => approvals.respond(requestId, decision);
  live.setModel = async (model) => { o.model = model; try { await query?.setModel(model || undefined); } catch { /* next start */ } await followMode(); };
  // The chat's permission changed while this process has a turn (the engine starts another process for the next one).
  // Between the modes of Claude Code the process follows at once. What it cannot follow (the old guard's tools were taken
  // away or given at start) stops the turn when the chat now allows less; when it allows more, that waits for the next turn.
  live.setPermission = async (p) => {
    const before = permission; permission = p;
    if (!query || closed) return;
    if (native && usesNative('claude', p)) return followMode();
    if (native && live.busy && lowerThan(p, before)) { say('sys.agents.modeStopsTurn'); await live.interrupt(); }
  };
  // Whether the process must not serve another turn: a lower mode could not be set in it.
  live.needsRestart = () => broken;
  live.close = () => { if (closed && !query) return; closed = true; approvals.clear(); input.close(); try { query?.close(); } catch { /* gone */ } try { abort.abort(); } catch { /* gone */ } try { killTree(child); } catch { /* gone */ } };
  // Who this process is signed in as. The SDK's input is held back until the first send(), so asking now is no turn and
  // spends nothing; the answer is null when Claude Code does not say within 10 s (an old version without accountInfo).
  live.startFailed = () => startError;
  live.whoami = async () => {
    if (closed) return null;
    try {
      started ??= start().catch((error) => { closed = true; startError = error; });
      await started;
      if (startError) return null;
      return identityFromClaude(await within(query.accountInfo(), 10_000));
    } catch { return null; }
  };
  live.refreshUsage = () => (closed ? Promise.resolve(false) : planUsage({ force: true }));
  live.isClosed = () => closed;
  return live;
}
