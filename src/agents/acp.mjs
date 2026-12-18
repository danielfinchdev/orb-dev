// Agents that speak ACP (Agent Client Protocol, agentclientprotocol.com): JSON-RPC over stdio, an open standard several
// clients use to drive many coding agents with one client. One adapter serves them all (Gemini CLI, OpenCode,
// Qwen Code, GitHub Copilot CLI, Hermes Agent, Grok Build, Devin, Factory Droid, Oh My Pi…); each one is a small spec: how to find it, how to start it in ACP mode, where its login
// lives and how to install it. The agent's own program and login are used: Orb never sees credentials.
import fs from 'node:fs';
import path from 'node:path';
import { IS_WIN, firstFile, inPath, npmPrefixes, userHome, readOutput, discoverDir, nodeRuntime } from '../platform/proc.mjs';
import { clip } from './common.mjs';
import { Turn, Approvals, JsonRpcPeer, spawnAgent, killTree, hidingEnvValues, maskingValues, onProcessEnd } from './live.mjs';
import { decide } from '../domain/security/guard.mjs';
import { asOldGuard } from '../domain/security/native-modes.mjs';
import { tr } from '../platform/context.mjs';
import { AGENT_KEY_NAMES } from '../domain/security/agent-keys.mjs';

// An npm-installed CLI on Windows is a .cmd shim that cannot be started without a shell: Orb runs `node <script>` instead,
// reading the script from the package's "bin" (the same thing the shim does).
export function npmBin(pkg, bin) {
  const prefixes = npmPrefixes(bin);
  const node = firstFile(inPath('node'));
  for (const prefix of prefixes) {
    const dir = IS_WIN ? path.join(prefix, 'node_modules', pkg) : path.join(prefix, '..', 'lib', 'node_modules', pkg);
    let meta; try { meta = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')); } catch { continue; }
    const rel = typeof meta.bin === 'string' ? meta.bin : meta.bin?.[bin] ?? Object.values(meta.bin ?? {})[0];
    const script = rel && firstFile([path.join(dir, rel)]);
    if (!script) continue;
    if (/\.(c|m)?js$/i.test(script) || !IS_WIN) return node ? { cmd: node, pre: [script] } : null;
    return { cmd: script, pre: [] }; // a native binary shipped in the package
  }
  return null;
}

// OpenCode acts without asking anyone unless its `permission` setting says «ask»: then each tool call comes to Orb as a
// permission request, which the guard answers (session/request_permission below). OPENCODE_PERMISSION is merged over
// every settings file, the project's own included, so a project cannot switch it off; «*» first, as its last matching rule
// wins. The second variable keeps the turn going after a denial instead of ending it. Read from OpenCode 1.19.6 itself.
const OPENCODE_ASKS = { '*': 'ask', read: 'ask', edit: 'ask', glob: 'ask', grep: 'ask', list: 'ask', bash: 'ask', task: 'ask', external_directory: 'ask', webfetch: 'ask', websearch: 'ask', lsp: 'ask', skill: 'ask', doom_loop: 'ask', todowrite: 'allow', question: 'deny', plan_enter: 'deny', plan_exit: 'deny' };
export function opencodeEnv(base = {}) {
  let content = {};
  try { const given = JSON.parse(base.OPENCODE_CONFIG_CONTENT ?? ''); if (given && typeof given === 'object' && !Array.isArray(given)) content = given; } catch { /* none, or not JSON */ }
  return { OPENCODE_PERMISSION: JSON.stringify(OPENCODE_ASKS), OPENCODE_CONFIG_CONTENT: JSON.stringify({ ...content, experimental: { ...(content.experimental ?? {}), continue_loop_on_deny: true } }) };
}

// The ACP agents Orb knows. env(base): variables the program must start with, whatever the account's own say. install: what the installer runs (official packages); acpArgs: ACP mode of the program;
// login: files that show a saved login; loginArgs: the program's own login (opens in a console window).
export const ACP_SPECS = {
  gemini: {
    label: 'Gemini CLI', pkg: '@google/gemini-cli', bin: 'gemini', acpArgs: ['--acp'], altArgs: ['--experimental-acp'],
    login: ['.gemini/oauth_creds.json', '.gemini/google_accounts.json'], loginArgs: [], install: 'npm install -g @google/gemini-cli',
    strengths: 'contexto enorme, leer proyectos grandes, investigar y documentar', models: ['gemini-3-pro', 'gemini-3-flash'], defaultModel: ''
  },
  opencode: {
    label: 'OpenCode', pkg: 'opencode-ai', bin: 'opencode', acpArgs: ['acp'], listArgs: ['models'],
    login: ['.local/share/opencode/auth.json'], loginArgs: ['auth', 'login'], install: 'npm install -g opencode-ai', env: opencodeEnv,
    strengths: 'agente abierto con muchos proveedores y modelos', models: [], defaultModel: ''
  },
  qwen: {
    label: 'Qwen Code', pkg: '@qwen-code/qwen-code', bin: 'qwen', acpArgs: ['--acp'], altArgs: ['--experimental-acp'],
    login: ['.qwen/oauth_creds.json', '.qwen/settings.json'], loginArgs: [], install: 'npm install -g @qwen-code/qwen-code',
    strengths: 'implementación rápida y barata, tareas repetitivas', models: [], defaultModel: ''
  },
  copilot: {
    label: 'GitHub Copilot', pkg: '@github/copilot', bin: 'copilot', acpArgs: ['--acp'],
    login: ['.copilot/config.json'], loginArgs: [], install: 'npm install -g @github/copilot',
    strengths: 'cambios con contexto de GitHub, issues y pull requests', models: [], defaultModel: ''
  },
  // Not an npm package: installed with uv (Python), so it is looked up in the PATH and in uv's tool folder.
  hermes: {
    label: 'Hermes Agent', bin: 'hermes', acpArgs: ['acp'], binDirs: () => [path.join(userHome(), '.local', 'bin')],
    login: ['.hermes/.env', '.hermes/auth.json', '.hermes/config.yaml'], loginArgs: ['login'], install: 'uv tool install "hermes-agent[acp]"',
    strengths: 'agente autónomo con memoria y muchos proveedores de modelos', models: [], defaultModel: ''
  },
  // The four below are NOT verified: none of these programs was installed when they were added, so their ACP arguments come
  // from public documentation / Synara's table, not from `<cli> --help`.
  // Check `<cli> --help` before turning one on; a wrong argument makes the program quit at start and Orb says so.
  // keyEnv: variables of the vault's «agentkey/<agent>/<NAME>» (src/domain/security/agent-keys.mjs), put into this program's
  // environment only; none is needed when the program has its own login (loginArgs). Off by default (config-file.mjs).
  grok: {
    label: 'Grok Build', bin: 'grok', acpArgs: ['acp'], unverified: true, keyEnv: AGENT_KEY_NAMES.grok,
    binDirs: () => [path.join(userHome(), '.local', 'bin'), path.join(userHome(), '.grok', 'bin')],
    login: ['.grok/auth.json'], loginArgs: ['login'], install: null,
    strengths: 'agente de xAI para programar desde la terminal', models: [], defaultModel: ''
  },
  devin: {
    label: 'Devin', bin: 'devin', acpArgs: ['acp'], unverified: true, keyEnv: AGENT_KEY_NAMES.devin,
    binDirs: () => [path.join(userHome(), '.local', 'bin'), path.join(userHome(), '.devin', 'bin')],
    login: ['.config/devin/auth.json', '.devin/auth.json'], loginArgs: ['auth', 'login'], install: null,
    strengths: 'agente de Cognition (Devin para terminal) con planes y revisión', models: [], defaultModel: ''
  },
  droid: {
    label: 'Factory Droid', bin: 'droid', acpArgs: ['exec', '--output-format', 'acp'], unverified: true, keyEnv: AGENT_KEY_NAMES.droid,
    binDirs: () => [path.join(userHome(), '.local', 'bin'), path.join(userHome(), 'bin')],
    login: ['.factory/auth.json', '.factory/settings.json'], loginArgs: [], install: null,
    strengths: 'agente de Factory para tareas de ingeniería de principio a fin', models: [], defaultModel: ''
  },
  omp: {
    label: 'Oh My Pi', bin: 'omp', acpArgs: ['acp'], unverified: true, keyEnv: [],
    binDirs: () => [path.join(userHome(), '.local', 'bin'), path.join(userHome(), '.omp', 'bin')],
    login: ['.omp/auth.json', '.omp/config.yml', '.omp/config.json'], loginArgs: [], install: null,
    strengths: 'variante de Pi con herramientas extra y muchos proveedores', models: [], defaultModel: ''
  }
};

const TOOL_KIND_KEY = { read: 'read', edit: 'edit', delete: 'delete', move: 'move', search: 'search', execute: 'execute', think: 'think', fetch: 'fetch', switch_mode: 'switchMode', other: 'other' };
const toolKindName = (kind) => (Object.hasOwn(TOOL_KIND_KEY, kind ?? '') ? tr(`sys.agents.tool.${TOOL_KIND_KEY[kind]}`) : null);
const textOfContent = (content) => (Array.isArray(content) ? content : [content]).map((c) => {
  if (!c) return '';
  if (c.type === 'content') return textOfContent(c.content);
  if (c.type === 'text') return c.text ?? '';
  if (c.type === 'diff') return `${c.path ?? ''}\n${clip(c.newText ?? '', 1500)}`;
  if (c.type === 'terminal') return `[terminal ${c.terminalId ?? ''}]`;
  return '';
}).filter(Boolean).join('\n');

// «Planificar» runs as read-only here until its native mode is wired.
export const readOnlyMode = (permission, modes = []) => (asOldGuard(permission) === 'leer' ? modes.find((m) => /plan|read|ask/i.test(`${m.id} ${m.name}`)) : undefined);

// the models an ACP agent offers in its answer to session/new (or session/load): the "model" config option
// (options, maybe in groups, and its current value) or the older models field (availableModels, currentModelId).
export function acpModels(res) {
  const opt = (res?.configOptions ?? []).find((c) => c?.category === 'model' || c?.id === 'model');
  const flat = (list) => (Array.isArray(list) ? list : []).flatMap((o) => (Array.isArray(o?.options) ? flat(o.options) : [o]));
  const rows = opt && flat(opt.options).length ? flat(opt.options) : (res?.models?.availableModels ?? []);
  const current = opt?.currentValue ?? res?.models?.currentModelId ?? null;
  return rows.map((m) => ({ id: m?.value ?? m?.modelId ?? m?.id, label: m?.name ?? m?.label ?? m?.value ?? m?.modelId })).filter((m) => m.id)
    .map((m) => ({ id: String(m.id), label: String(m.label ?? m.id), ...(current != null && String(current) === String(m.id) ? { default: true } : {}) }));
}

export function acpAgent(id, spec) {
  const caps = { images: false, steer: false, fork: false, approvals: true, models: false, context: true };
  const detect = (cfg = {}) => {
    if (cfg.path && firstFile([cfg.path])) return /\.(c|m)?js$/i.test(cfg.path) ? { cmd: firstFile(inPath('node')) ?? nodeRuntime(), pre: [cfg.path] } : { cmd: cfg.path, pre: [] };
    const npm = spec.pkg ? npmBin(spec.pkg, spec.bin) : null;
    if (npm) return npm;
    // no .cmd: it cannot be spawned without a shell
    const names = IS_WIN ? [`${spec.bin}.exe`] : [spec.bin];
    const found = firstFile(inPath(spec.bin)) ?? firstFile((spec.binDirs?.() ?? []).flatMap((d) => names.map((n) => path.join(d, n))));
    return found ? { cmd: found, pre: [] } : null;
  };
  const loginState = () => (spec.login.some((f) => firstFile([path.join(userHome(), f)])) ? 'si' : 'desconocido');
  const loginCommand = (exe) => ({ cmd: exe.cmd, args: [...exe.pre, ...spec.loginArgs] });

  function createLive(o) {
    const onEvent = o.onEvent ?? (() => {});
    const log = hidingEnvValues(o.log ?? (() => {}), o.mcpServers, o.secretValues);
    const mask = maskingValues(o.secretValues); // the agent's own API key (vault): never in an event, the chat or a log
    const approvals = new Approvals(onEvent);
    let permission = asOldGuard(o.permission ?? 'editar');
    let child = null; let peer = null; let sessionId = o.resumeId ?? null; let turn = null; let started = null; let closed = false; let modelConfigId = null;
    let agentCaps = {}; let loading = false; let text = ''; let thought = '';
    const live = { sessionId, caps, pid: null, get busy() { return Boolean(turn && !turn.done); } };

    const flush = () => {
      if (thought.trim()) { onEvent({ type: 'item', role: 'assistant', kind: 'reasoning', body: clip(thought, 4000) }); thought = ''; }
      if (text.trim()) { onEvent({ type: 'item', role: 'assistant', kind: 'text', body: text }); turn?.addText(text); text = ''; }
    };
    const onNotification = (method, p) => {
      if (method !== 'session/update' || loading) return; // a loaded session replays its history: not shown twice
      const u = p.update ?? {};
      switch (u.sessionUpdate) {
        case 'agent_message_chunk': { const t = mask(textOfContent(u.content)); if (t) { text += t; onEvent({ type: 'delta', text: t }); } break; }
        case 'agent_thought_chunk': thought += mask(textOfContent(u.content)); break;
        case 'tool_call': flush(); onEvent({ type: 'item', role: 'tool', kind: 'tool', body: { id: u.toolCallId, name: u.name || toolKindName(u.kind) || u.title || tr('sys.agents.tool.other'), input: mask(clip(u.title ?? u.rawInput ?? '', 300)) } }); break;
        case 'tool_call_update':
          if (u.status === 'completed' || u.status === 'failed') onEvent({ type: 'item', role: 'tool', kind: 'tool_result', body: { id: u.toolCallId, output: mask(clip(textOfContent(u.content ?? []) || (u.rawOutput ? JSON.stringify(u.rawOutput) : ''), 3000)), error: u.status === 'failed' } });
          break;
        case 'plan': flush(); onEvent({ type: 'item', role: 'assistant', kind: 'reasoning', body: (u.entries ?? []).map((e) => `${e.status === 'completed' ? '✓' : '·'} ${e.content}`).join('\n') }); break;
        case 'usage_update': if (u.size) onEvent({ type: 'context', used: u.used, size: u.size }); break;
        default: break;
      }
    };
    const onRequest = (method, p) => request(method, p).catch((error) => { if (method === 'session/request_permission') return { outcome: { outcome: 'cancelled' } }; throw error; });
    const request = async (method, p) => {
      if (method === 'session/request_permission') {
        const tc = p.toolCall ?? {};
        const command = tc.rawInput?.command ? [].concat(tc.rawInput.command).join(' ') : '';
        const paths = (tc.locations ?? []).map((l) => l.path).filter(Boolean);
        const verdict = decide({ permission, tool: tc.name ?? tc.title, kind: tc.kind, command, paths, internalDir: o.internalDir, cwd: o.cwd, lang: o.lang, android: Boolean(o.android?.()), projectDir: o.projectDir, userAsked: o.userAsked?.() ?? [] });
        if (verdict.auto) onEvent({ type: 'auto', title: mask(command || tc.title || paths.join(', ')), reason: verdict.reason });
        let d = verdict.decision;
        if (d === 'ask') d = await approvals.ask({ id: tc.toolCallId ?? `p-${Date.now()}`, tool: tc.title ?? tc.kind ?? tr('sys.agents.tool.action'), title: mask(command || tc.title || paths.join(', ')), raw: command, reason: verdict.reason, input: mask(clip(tc.rawInput ?? tc.title, 400)) });
        // In order of preference (not in the order the agent lists its options): "always" must pick allow_always even
        // when allow_once comes first, and a single "deny" must never pick reject_always.
        const pick = (kinds) => kinds.map((k) => (p.options ?? []).find((opt) => opt.kind === k)).find(Boolean);
        const option = d === 'deny' ? pick(['reject_once', 'reject_always']) : d === 'always' ? pick(['allow_always', 'allow_once']) : pick(['allow_once', 'allow_always']);
        return option ? { outcome: { outcome: 'selected', optionId: option.optionId } } : { outcome: { outcome: 'cancelled' } };
      }
      throw new Error(tr('sys.agents.methodNotSupported', { method })); // fs/* and terminal/* are not offered (the agent uses its own tools)
    };

    const mcpList = () => Object.entries(o.mcpServers ?? {}).map(([name, s]) => ({ name, command: s.command, args: s.args ?? [], env: Object.entries(s.env ?? {}).map(([k, v]) => ({ name: k, value: String(v) })) }));
    // Starts the program in ACP mode and says hello. Versions change their flag (--acp / --experimental-acp): when the
    // first one makes the program quit before answering, the alternative is tried once.
    const connect = async (args) => {
      const proc = spawnAgent(o.exe.cmd, [...o.exe.pre, ...args], { cwd: o.cwd, env: { ...(o.env ?? {}), ...(spec.env?.(o.env ?? {}) ?? {}) }, log });
      const p = new JsonRpcPeer(proc, { onNotification, onRequest, log });
      child = proc; peer = p; // known at once: close() during the start stops this process too
      const quit = new Promise((resolve) => {
        onProcessEnd(proc, (code) => resolve(new Error(tr('sys.agents.exitedAtStart', { name: spec.label, code, detail: mask(proc.stderrText()).trim().split('\n').slice(-2).join(' ') }).trim())));
        proc.once('error', resolve);
      });
      const hello = p.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'orb-dev', title: 'Orb', version: '2.5.0' } }, { timeoutMs: 60000 });
      const first = await Promise.race([hello.then((init) => ({ init }), (error) => ({ error })), quit.then((error) => ({ error }))]);
      if (first.error) { p.close(); killTree(proc); throw first.error; } // no reply or an early exit: nothing left running
      return { proc, p, init: first.init };
    };
    const start = async () => {
      let c;
      try { c = await connect(spec.acpArgs); }
      catch (error) { if (closed || !spec.altArgs) throw error; log(`reintento con ${spec.altArgs.join(' ')}: ${error.message}`); c = await connect(spec.altArgs); }
      // Stopped while it was starting: nothing more is sent and its process goes (it would do the job after being told no).
      const gone = () => { if (closed) { c.p.close(); killTree(c.proc); throw new Error(tr('sys.agents.stopped')); } };
      gone();
      child = c.proc; peer = c.p; const init = c.init;
      live.pid = child.pid;
      child.on('exit', () => { closed = true; }); // nothing more can be sent, though its last lines may still arrive
      onProcessEnd(child, (code) => {
        closed = true; approvals.clear(); peer.close();
        onEvent({ type: 'exit', code, stderr: mask(child.stderrText()) });
        if (turn && !turn.done) { flush(); turn.finish({ isError: true, final: turn.text || tr('sys.agents.exitedCode', { name: spec.label, code, detail: mask(child.stderrText()).trim().split('\n').slice(-2).join(' ') }).trim() }); }
      });
      child.on('error', (error) => { closed = true; if (turn && !turn.done) turn.finish({ isError: true, final: tr('sys.agents.startFailed', { name: spec.label, error: error.message }) }); });
      agentCaps = init?.agentCapabilities ?? {};
      let res = null;
      if (sessionId && agentCaps.loadSession) {
        loading = true;
        try { res = await peer.request('session/load', { sessionId, cwd: o.cwd, mcpServers: mcpList() }, { timeoutMs: 120000 }); }
        catch (error) { log(`no se pudo cargar la sesión: ${error.message}`); sessionId = null; }
        finally { loading = false; }
      } else sessionId = null;
      if (!sessionId) {
        res = await peer.request('session/new', { cwd: o.cwd, mcpServers: mcpList() }, { timeoutMs: 120000 });
        sessionId = res?.sessionId;
        live.sessionId = sessionId; onEvent({ type: 'session', id: sessionId });
      }
      gone();
      // Read-only: the agent's own read-only mode when it has one (the guard denies changes anyway).
      const modes = res?.modes?.availableModes ?? [];
      const ro = readOnlyMode(permission, modes);
      if (ro) peer.request('session/set_mode', { sessionId, modeId: ro.id }).catch(() => {});
      // the models this agent offers, for the brain selector.
      const modelOpt = (res?.configOptions ?? []).find((c) => c.category === 'model' || c.id === 'model');
      const offered = acpModels(res);
      if (offered.length) onEvent({ type: 'models', list: offered });
      modelConfigId = modelOpt?.id ?? null;
      if (o.model) {
        const opt = modelOpt;
        if (opt) peer.request('session/set_config_option', { sessionId, configId: opt.id, value: o.model }).catch(() => {});
      }
      onEvent({ type: 'item', role: 'system', kind: 'status', body: `${spec.label}${o.model ? ` · ${o.model}` : ''}` });
    };

    live.send = async ({ text: message }) => {
      if (closed) throw new Error(tr('sys.agents.sessionClosed', { name: spec.label }));
      if (turn && !turn.done) throw new Error(tr('sys.agents.busy'));
      turn = new Turn(); const current = turn; text = ''; thought = '';
      try {
        // A start that fails closes this live: the next message gets a fresh process instead of the same error again.
        started ??= start().catch((error) => { live.close(); throw error; });
        await started;
        const res = await peer.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: message }] });
        flush();
        const stop = res?.stopReason ?? 'end_turn';
        if (res?.usage) onEvent({ type: 'item', role: 'system', kind: 'usage', body: { inputTokens: res.usage.inputTokens ?? null, outputTokens: res.usage.outputTokens ?? null } });
        current.finish({ stopReason: stop, isError: stop === 'refusal', final: current.text });
      } catch (error) {
        flush();
        const msg = mask(String(error.message ?? error));
        const limit = /quota|rate limit|usage limit|429|exhausted/i.test(msg) ? { resetAt: null } : null;
        if (!current.done) { onEvent({ type: 'item', role: 'error', kind: 'text', body: clip(msg, 3000) }); current.finish({ isError: true, final: `${spec.label}: ${msg}`, limit }); }
      }
      return current.promise;
    };
    live.steer = () => false;
    live.interrupt = async () => { approvals.clear(); if (peer && sessionId) peer.notify('session/cancel', { sessionId }); };
    live.respond = (requestId, decision) => approvals.respond(requestId, decision);
    // a model picked while the session is already running reaches it too (the process is not restarted for it)
    live.setModel = (m) => { o.model = m; if (m && peer && sessionId && modelConfigId) peer.request('session/set_config_option', { sessionId, configId: modelConfigId, value: m }).catch(() => {}); };
    live.setPermission = (p) => { permission = asOldGuard(p); };
    live.close = () => { closed = true; approvals.clear(); peer?.close(); killTree(child); };
    live.isClosed = () => closed;
    return live;
  }

  // the models before any conversation: the program in ACP mode, a hello and an empty session (no prompt, nothing is
  // spent), whose answer lists them; then it is closed. Agents with a listing command of their own (listArgs, such as
  // `opencode models`) use it when the session does not say.
  async function discoverModels(exe, cfg = {}, env = {}) {
    const attempt = async (args) => {
      const proc = spawnAgent(exe.cmd, [...exe.pre, ...args], { cwd: discoverDir(), env });
      const p = new JsonRpcPeer(proc, { onRequest: async () => ({ outcome: { outcome: 'cancelled' } }) });
      onProcessEnd(proc, () => p.close()); proc.on('error', () => p.close());
      try {
        await p.request('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'orb-dev', title: 'Orb', version: '2.6.0' } }, { timeoutMs: 45000 });
        return acpModels(await p.request('session/new', { cwd: discoverDir(), mcpServers: [] }, { timeoutMs: 45000 }));
      } finally { p.close(); killTree(proc); }
    };
    let list = null;
    try { list = await attempt(spec.acpArgs); } catch { if (spec.altArgs) { try { list = await attempt(spec.altArgs); } catch { list = null; } } }
    if (!list?.length && spec.listArgs) {
      const out = await readOutput(exe.cmd, [...exe.pre, ...spec.listArgs], { env, timeoutMs: 45000 });
      const ids = String(out ?? '').split(/\r?\n/).map((l) => l.trim()).filter((l) => /^[\w.:\-[\]=,@]+\/[\w.:\-/[\]=,@]+$/.test(l) && l.length <= 80);
      if (ids.length) list = ids.map((m) => ({ id: m, label: m }));
    }
    return list?.length ? list : null;
  }

  return { id, label: spec.label, kind: 'acp', caps, spec, detect, loginState, loginCommand, createLive, discoverModels, install: spec.install };
}
