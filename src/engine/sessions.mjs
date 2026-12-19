// Live sessions: a conversation with one agent in one folder. Direct conversations and task runs launched
// by the scheduler use the same machinery. Every conversation keeps ONE live process of its agent open between turns
// (src/agents/live.mjs): answers stream as they are written, the user can steer the running turn or queue messages,
// approval requests show up as cards, the context meter fills up, and a closed app resumes the agent's own conversation.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { ctx, tr } from '../platform/context.mjs';
import { approvalWaitMinutes, approvalWaitAction, taskTimeoutMinutes } from '../domain/rules/rails.mjs';
import { HOOK_WAIT_SEC } from '../agents/codex-gate.mjs';
import { connectorKey } from '../platform/config.mjs';
import { AGENT_LABELS } from '../platform/config-file.mjs';
import { adapter, executable } from '../agents/index.mjs';
import { UNGUARDED_AGENTS, requireLevel } from '../agents/unguarded.mjs';
import { liveSkills } from './api/extensions.mjs';
import { orbMcpServer, connectorLauncher } from '../agents/common.mjs';
import { agentAuth } from '../domain/security/agent-auth.mjs';
import { connectorLaunch } from '../domain/security/connector-secrets.mjs';
import { connectorSafe, reaches } from '../domain/extensions/extensions.mjs';
import { CURSOR_FILES } from '../agents/cursor.mjs';
import { runLog } from '../platform/log.mjs';
import { oneLine } from '../shared/text.mjs';
import { buildHandoff, HANDOFF_LOOKBACK } from './handoff.mjs';
import { git, isGitRepo, repoRoot } from '../platform/git.mjs';
import { account as findAccount, accountEnv, brainAccount, fixedAccountOf } from '../domain/usage/accounts.mjs';
import { agentKeyEnv } from '../domain/security/agent-keys.mjs';
import { checkIdentity } from './identity.mjs';
import { pickAccount, recordSpend, resolveAccount, accountProblemText, accountSwitchText, startCooldown, untilText } from '../domain/usage/budget.mjs';
import { browserKey } from './browser/browser-key.mjs';
import { androidAllowed } from './host/android.mjs';
import { PERMISSIONS, plainAction, pidKills, unwrapShell, globalAutonomy, globalPermission, permissionAfterTotal } from '../domain/security/guard.mjs';
import { askedByUser } from '../domain/security/approval.mjs';
import { wantsPushBarrier } from '../domain/security/native-modes.mjs';
import { processList, taskProcesses, powershell, namesFolder } from '../platform/proc-list.mjs';
import { pathWith } from '../platform/proc.mjs';
import { explainFailure } from '../shared/agent-errors.mjs';
import { rememberModels, modelCatalog, levelsOf, nearestLevel } from './usage/catalog.mjs';
import { snapshotBeforeTurn, snapshotAfterTurn, dropTurns } from '../domain/conversations/turns.mjs';
import { dropRescues } from '../domain/conversations/rewind.mjs';
import { changedFiles, logDirect } from '../domain/journal/journal.mjs';
import { NO_PROJECT_DIR } from '../shared/layout.mjs';
import { ATTACH_DIR, kindOf, placeAttachments as copyAttachments, prepareAttachments } from './host/attachments.mjs';
import { goalAfterTurn, goalFailed, goalSteered, debugOn, goalOf, stopGoal } from './modes.mjs';
import { SideChats } from './side.mjs';
import { Suggester } from './suggest.mjs';
import { liveStep, activityLine } from '../domain/conversations/live-line.mjs';
import { wslDistroOf, wslAgentRefusal } from './wsl-setting.mjs';

export { PERMISSIONS, ATTACH_DIR };
// a message that asks for a picture (or to change one): Codex gets a short note on how Orb wants it done.
const IMAGE_ASK = /\b(imagen|im[aá]genes|image|images|picture|ilustraci[oó]n|illustration|logo|icono|icon|dibujo|drawing|foto|photo|wallpaper|edita la imagen)\b/i;
const IDLE_CLOSE_MS = 20 * 60_000; // a live process with nothing to do for this long is closed (it resumes on the next message)
const WATCH_MS = Number(process.env.ORB_WATCH_MS) || 5000; // how often a running turn is checked (time limit, permissions)
// A permission still unanswered this close to the end of Codex's hook wait is closed by Orb: when the hook runs out of time Codex
// decides alone, so the task ends blocked here, on Orb's terms, instead.
const HOOK_GIVE_UP_MS = Number(process.env.ORB_HOOK_GIVE_UP_MS) || (HOOK_WAIT_SEC - 30 * 60) * 1000;
const REMIND_AGAIN_MS = Number(process.env.ORB_APPROVAL_REMIND_MS) || 4 * 3_600_000; // after the first reminder, at most one more per this time
const now = () => new Date().toISOString();
const parseJson = (v, fallback = null) => { try { return v ? JSON.parse(v) : fallback; } catch { return fallback; } };
const parseRow = (row) => row && { ...row, archived: Boolean(row.archived), settled: Boolean(row.settled), titled: Boolean(row.titled), android: Boolean(row.android), context: parseJson(row.context) };
const parseItem = (row) => { let body = row.body; if (/^[[{]/.test(body)) { try { body = JSON.parse(body); } catch { /* plain text */ } } return { ...row, body }; };
// What is kept of a chat line: long text is clipped before it is serialised so the stored JSON stays valid
// (a cut inside the string would be read back as raw text, without its pictures).
const BODY_LIMIT = 20000, TEXT_LIMIT = 200000;
const clipText = (v, max) => (typeof v === 'string' && v.length > max ? `${v.slice(0, max)}\n… (cortado)` : v);
export function storedBody(body, kind) {
  const max = kind === 'text' ? TEXT_LIMIT : BODY_LIMIT;
  if (typeof body === 'string') return clipText(body, max);
  if (!body || typeof body !== 'object') return JSON.stringify(body);
  const out = { ...body };
  for (const k of ['text', 'summary', 'output']) if (typeof out[k] === 'string') out[k] = clipText(out[k], max);
  return JSON.stringify(out);
}
const bodyText = (body) => (typeof body === 'string' ? body : body?.text ?? '');

export const browserOn = () => Boolean(ctx.browser) && ctx.config.browser?.enabled !== false;

// MCP servers handed to an agent: the assistant's board (with the browser tools when the app offers them) plus the
// user's own connectors enabled for that agent. session: which conversation or task run (its agent process), so its next
// turn reuses the same page. conversation: the coordinator's conversation (its questions, tasks and project).
// who each server is, and a connector's command and keys, stay in the engine's memory (agent-auth.mjs): the config
// carries only the pipe and a ticket per server, new for every agent process and taken back when it closes
// (Sessions.closeLive, the coordinator's Lane.closeLive). A worker's tools act only on its task (permissions.mjs ›
// ownsTask); two direct conversations of one agent are two identities.
// project: the chat or task's project (none in a chat without one): a connector with a scope of projects is handed over only
// to those, one without it to every project.
// Reusable: Cursor's tickets, new every turn (mcpServersEachTurn) and released when the turn ends (.release()).
export function mcpServersFor(agent, { project = null, taskId = '', orchestrator = false, browser = !orchestrator, session = '', conversation = null, reusable = false } = {}) {
  const who = orchestrator ? 'orb' : agent;
  const sid = session ? String(session) : null;
  const ticketed = (name, base, reply) => {
    const variable = `ORB_TICKET_${name}`.replace(/[^A-Za-z0-9_]/g, '_');
    const ticket = agentAuth.issue({ session: sid, reply, reusable });
    tickets.push(ticket);
    return { ...base, args: [...base.args, `--ticket-env=${variable}`], env: { ...base.env, ORB_AUTH_PIPE: agentAuth.address, [variable]: ticket } };
  };
  const tickets = [];
  // The browser's key for this conversation's page only.
  const nav = browser && sid && browserOn() ? { pipe: ctx.browser.pipe, session: sid, token: browserKey(ctx.browser.token, { agent: who, session: sid, task: String(taskId || '') }) } : null;
  const servers = { orb: ticketed('orb', orbMcpServer(), { home: ctx.home, browser: nav,
    who: { agent: who, boss: orchestrator, conversation: orchestrator && conversation ? Number(conversation) : null, task: !orchestrator && taskId ? Number(taskId) : null, session: sid } }) };
  if (!orchestrator) {
    const taken = new Set(['orb']);
    for (const s of ctx.config.mcpServers ?? []) {
      if (s.enabled === false || !reaches(s, project) || (s.agents?.length && !s.agents.includes(agent)) || taken.has(connectorKey(s.name))) continue;
      // a server of core\mcp whose folder is a link or a junction (or reaches out of core) never starts.
      if (!connectorSafe(ctx.paths.core, s)) continue;
      taken.add(connectorKey(s.name)); // never two servers on one variable name (config checks it too)
      // its keys only for its launcher (orb.json has references). Keys go as a one-time grant of the vault, made when
      // the launcher trades its ticket: the keys go from the vault to the launcher, never through the engine.
      servers[s.name] = ticketed(s.name, connectorLauncher(), () => ({ launch: { command: s.command, args: s.args ?? [], ...connectorLaunch(ctx.master, s) } }));
    }
  }
  return Object.defineProperty(servers, 'release', { value: () => { for (const t of tickets) agentAuth.revoke(t); } });
}
// What an adapter gets: its servers, or (an agent that starts them again every turn) a function giving new ones.
export const mcpServersOf = (a, agent, opts) => (a.mcpServersEachTurn ? () => mcpServersFor(agent, { ...opts, reusable: true }) : mcpServersFor(agent, opts));

// any file (src/engine/host/attachments.mjs), copied into <folder>/.orb-adjuntos/<stamp>/ so every agent of the
// conversation can read it, and kept out of git. → [{ path, name, kind, size }]
export function placeAttachments(files, cwd, trusted) {
  const placed = copyAttachments(files, cwd, { trusted });
  if (placed.length) keepOutOfGit(cwd);
  return placed;
}

// Where the chats without a project work: <home>/sin-proyecto/<chat id>. The workspace's own folder and core are Orb's: a
// chat that sat there before must not write in them.
const ownFolderOf = (id) => path.join(ctx.paths.noProject, String(id));
const inside = (root, p) => { const r = path.relative(path.resolve(root), path.resolve(p)); return !r.startsWith('..') && !path.isAbsolute(r); };
// A chat without a project that may write needs a folder of its own: never the workspace's folder itself or core.
const needsOwnFolder = ({ cwd, permission }) => !['plan', 'leer'].includes(permission)
  && (!cwd || inside(ctx.paths.core, cwd) || path.resolve(cwd).toLowerCase() === path.resolve(ctx.paths.home).toLowerCase());

// Whether a file is already inside the chat's attachments folder (a queued message's pictures were copied there when it was
// queued: they are not copied again).
function placedIn(cwd) {
  const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  const own = real(path.join(cwd, ATTACH_DIR));
  return (f) => { const r = own && real(f); return Boolean(r) && (r + path.sep).toLowerCase().startsWith(own.toLowerCase() + path.sep); };
}
// A file that is already inside the chat's attachments folder, as place() describes it.
function describePlaced(file) {
  let st; try { st = fs.lstatSync(file); } catch { throw new Error(tr('msg.sessions.noAttachment', { file })); }
  if (!st.isFile() || st.isSymbolicLink()) throw new Error(tr('msg.sessions.attachNotFile', { file }));
  const name = path.basename(file);
  return { path: path.resolve(file), name, kind: kindOf(name), size: st.size };
}

// The attachments folder (pictures, long instructions for Cursor) never goes into the project's git; nor do the files
// Orb gives Cursor for one turn (its tools and rules, see cursor.mjs).
function keepOutOfGit(cwd, entries = [`${ATTACH_DIR}/`]) {
  if (isGitRepo(cwd)) {
    // --git-path answers relative to the folder git ran in (cwd), or absolute for worktrees.
    const exclude = git(cwd, 'rev-parse', '--git-path', 'info/exclude').stdout.trim() || path.join(repoRoot(cwd), '.git', 'info', 'exclude');
    const abs = path.resolve(cwd, exclude);
    try {
      const text = fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : '';
      const missing = entries.filter((e) => !text.split(/\r?\n/).includes(e));
      if (missing.length) { fs.mkdirSync(path.dirname(abs), { recursive: true }); fs.appendFileSync(abs, `${text && !text.endsWith('\n') ? '\n' : ''}${missing.join('\n')}\n`); }
    } catch { /* not fatal: the commit step also skips this folder */ }
  }
}

// One line for the live view: what the agent is doing now.
function describeItem(item) {
  const b = item.body;
  if (item.kind === 'tool') return oneLine(`${b?.name ?? tr('msg.sessions.tool')}${b?.input ? `: ${b.input}` : ''}`, 140);
  if (item.kind === 'file') return oneLine(`${{ add: tr('msg.sessions.fileAdd'), delete: tr('msg.sessions.fileDelete') }[b?.change] ?? tr('msg.sessions.fileEdit')} ${b?.path ?? ''}`, 140);
  if (item.kind === 'reasoning') return tr('msg.sessions.thinking');
  if (item.kind === 'approval') return oneLine(tr('msg.sessions.waitingPermission', { title: plainAction(b?.title ?? '', { lang: ctx.config?.language }) }), 140);
  if (item.kind === 'text' && item.role === 'assistant') return oneLine(tr('msg.sessions.writes', { text: bodyText(b) }), 140);
  if (item.role === 'error') return oneLine(tr('msg.sessions.errorLine', { text: bodyText(b) }), 140);
  return null;
}

// whether a permission request could be a task stopping its own processes by number (only then is the process list
// asked, asynchronously, before showing the card).
// Judged on the whole command the agent sent (request.raw), never on the card's text, which may be clipped or redacted:
// no raw command, or a long one, is never auto-allowed.
const RAW_KILL_MAX = 1000;
export const mayBeOwnKill = (raw) => process.platform === 'win32' && typeof raw === 'string' && raw.length <= RAW_KILL_MAX && Boolean(pidKills(unwrapShell(raw))?.length);

// Two folders of the same repository (one inside the other, or under the same git root): what one writes is in the other's photos.
// The git root of a folder is asked once a minute: two synchronous git calls per running chat would block the engine at every turn start.
const rootCache = new Map();
function cachedRoot(dir) {
  const hit = rootCache.get(dir);
  if (hit && Date.now() - hit.at < 60_000) return hit.root;
  let root = null; try { root = repoRoot(dir) || null; } catch { root = null; }
  if (rootCache.size > 500) rootCache.clear();
  rootCache.set(dir, { root, at: Date.now() });
  return root;
}
function sameRepo(a, b) {
  const x = path.resolve(a).toLowerCase(); const y = path.resolve(b).toLowerCase();
  if (x === y || x.startsWith(y + path.sep) || y.startsWith(x + path.sep)) return true;
  try { const ra = cachedRoot(a); return Boolean(ra) && path.resolve(ra).toLowerCase() === path.resolve(cachedRoot(b) || '?').toLowerCase(); } catch { return false; }
}

export class Sessions {
  // emit(event, payload): pushes changes to the window. log(line): engine log.
  constructor(board, { emit = () => {}, log = () => {} } = {}) {
    this.board = board; this.emit = emit; this.log = log;
    this.running = new Map();   // session id -> the running turn { agent, startedAt, lastAt, steps, last, stopped, live }
    this.moving = new Set();    // chats being moved to or from a copy (chat-copy.mjs): no message starts a turn meanwhile
    this.lives = new Map();     // session id -> { live, key, lastUsed, logFile }
    this.deltas = new Map();    // session id -> { text, timer }: the streamed text not sent to the window yet
    this.approvals = new Map(); // `${session}:${request}` -> item id of its card
    this.asked = new Map();     // session id -> what the user's own message of this turn asked for (['publish'])
    this.onApproval = () => {}; // set by the engine: a notice in the chat when a task waits for a click
    this.onApprovalDone = () => {}; // set by the engine: that notice shows how it ended (allowed, denied, nobody answered)
    this.onAgentEnd = () => {}; // set by the API: what the engine runs for a chat ends when its agent is stopped or closed
    this.onApprovalExpired = () => {};
    this.onApprovalOverdue = () => {}; // a permission nobody answered: (session, item, { gaveUp }) the owner is reminded, once per 4 h
    this.reminded = new Map(); // `${session}:${request}` -> when its last reminder went
    this.onRate = () => {};     // set by the engine: the real usage each account reports (budget)
    // Sessions left "running" by a closed app: their process is gone. Marked "interrupted" so they can continue.
    board.run("UPDATE sessions SET status = 'interrupted' WHERE status = 'running'");
    // A «/goal» that was going when the app closed does not start by itself on the next launch: it waits for «continuar».
    for (const row of board.all("SELECT key FROM settings WHERE key LIKE 'goal:%'")) {
      const goal = board.settingJson(row.key);
      if (goal?.status === 'active') board.settingJson(row.key, { ...goal, status: 'paused', reason: tr('msg.modes.goalAppClosed') });
    }
    // Approval cards left open by a closed app can no longer be answered.
    for (const row of board.all("SELECT id, body FROM session_items WHERE kind = 'approval' AND body LIKE '%\"status\":\"pending\"%'")) {
      const item = parseItem(row); board.run('UPDATE session_items SET body = ? WHERE id = ?', JSON.stringify({ ...item.body, status: 'expired' }), row.id);
    }
    // the periodic sweep must never throw: a database already closed (the app is leaving) is not worth an uncaught error
    this.sweeper = setInterval(() => { try { this.closeIdle(); } catch (error) { this.log?.(`limpieza de sesiones: ${error.message}`); } }, 60_000);
    this.sweeper.unref?.();
    this.holds = new Map(); // chat id -> { problem, sig, timer }: a fixed chat whose account cannot take its queued messages
    this.side = new SideChats(this); // «/side»: questions apart, in memory only (side.mjs)
    this.suggest = new Suggester(this); // the grey next message in the box, when Ajustes has it on (suggest.mjs)
  }

  // The account problem that holds a chat (its fixed account cannot take the next message) travels with the row, so the chat
  // shows the notice with its buttons when it is opened again, not only while the problem happens.
  list({ archived = false, kind } = {}) {
    const held = new Map();
    for (const r of this.board.all("SELECT key, value FROM settings WHERE key LIKE 'account_problem:%'")) { try { const v = JSON.parse(r.value); if (v) held.set(r.key.slice('account_problem:'.length), v); } catch { /* unreadable */ } }
    return this.board.all(`SELECT * FROM sessions WHERE archived = ? AND trashed_at IS NULL ${kind ? 'AND kind = ?' : ''} ORDER BY updated_at DESC LIMIT 300`, Number(archived), ...(kind ? [kind] : [])).map(parseRow).map((s) => (held.has(s.id) ? { ...s, accountProblem: held.get(s.id) } : s));
  }
  get(id) {
    const s = parseRow(this.board.one('SELECT * FROM sessions WHERE id = ?', String(id)));
    const problem = s && this.board.settingJson(`account_problem:${s.id}`);
    return problem ? { ...s, accountProblem: problem } : s;
  }
  // The problem is over (the message goes, or the chat changed account): the notice goes with it.
  clearProblem(id) {
    if (!this.board.settingJson(`account_problem:${id}`)) return;
    this.board.settingJson(`account_problem:${id}`, null);
    this.emit('session:account', { id: String(id), problem: null });
  }
  must(id) { const s = this.get(id); if (!s) throw new Error(tr('msg.sessions.noConversation')); return s; }

  // account: 'auto' (or nothing) or the id of the only account the chat may use; accountFixed overrides what that says (a copy
  // keeps its original's account without fixing it). A task's session always takes the account its run was given.
  create({ kind = 'chat', agent, account = null, accountFixed = null, model = null, reasoning = 'medium', permission = globalPermission(), project = null, cwd, title, taskId = null, parentId = null }) {
    adapter(agent);
    if (account && findAccount(account) && findAccount(account).agent !== agent) throw new Error(tr('msg.sessions.accountNotOf', { account, agent }));
    const wanted = brainAccount(account, agent);
    const fixed = accountFixed == null ? wanted.account_fixed : Number(Boolean(accountFixed) && Boolean(wanted.account));
    // A chat: a chosen account that is not in Orb is refused here; one without a session or at its limit is told when the
    // message goes (the chat keeps the choice). Another account is never picked for it.
    const acc = kind === 'task' ? pickAccount(this.board, { agent, preferred: account })
      : resolveAccount(this.board, { agent, account: wanted.account, fixed: Boolean(fixed), model }).acc;
    if (!acc || acc.agent !== agent) throw new Error(tr('msg.sessions.accountNotOf', { account, agent }));
    if (!PERMISSIONS.includes(permission)) throw new Error(tr('msg.sessions.badPermission'));
    const id = crypto.randomUUID(); const at = now();
    // A chat without a project works in a folder of its own, made when its first turn starts.
    if (kind === 'chat' && !project && (!cwd || needsOwnFolder({ cwd, permission }))) cwd = ownFolderOf(id);
    else if (!inside(ctx.paths.noProject, cwd ?? '') && (!cwd || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) throw new Error(tr('msg.sessions.noCwd', { cwd }));
    // No model chosen = the agent's default from Agentes (Sonnet for Claude), never its CLI's own default (which can be the
    // most expensive one).
    const chosen = model || ctx.config.agents[agent]?.defaultModel || null;
    this.board.run(`INSERT INTO sessions (id, kind, agent, account, account_fixed, model, reasoning, permission, project, cwd, task_id, title, status, parent_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'idle', ?, ?, ?)`, id, kind, agent, acc.id, kind === 'task' ? 1 : fixed ? 1 : 0, chosen, reasoning, permission, project, cwd, taskId, oneLine(title || tr('msg.sessions.defaultTitle'), 80), parentId, at, at);
    const s = this.get(id); this.emit('session:update', s); return s;
  }

  update(id, fields) {
    this.flushDelta(id); // what was streamed goes before the change (the turn's end) it came before
    const allowed = ['title', 'model', 'reasoning', 'permission', 'archived', 'status', 'cli_session', 'cwd', 'account', 'account_fixed', 'settled', 'context', 'titled', 'android'];
    const keys = Object.keys(fields).filter((k) => allowed.includes(k));
    if (!keys.length) return this.get(id);
    // Another account while a turn runs waits for the end of that turn: its process is never closed from under it.
    if (keys.some((k) => k === 'account' || k === 'account_fixed') && this.running.has(id) && !fields.applyPending) {
      const later = {};
      if ('account' in fields) later.account = fields.account;
      if ('account_fixed' in fields) later.account_fixed = fields.account_fixed;
      this.board.settingJson(`pending_account:${id}`, later);
      const rest = Object.fromEntries(Object.entries(fields).filter(([k]) => k !== 'account' && k !== 'account_fixed'));
      this.emit('session:update', { ...this.must(id), pendingAccount: later });
      return Object.keys(rest).length ? this.update(id, rest) : this.get(id);
    }
    // A change made now replaces one that was waiting for the end of a turn.
    if (keys.some((k) => k === 'account' || k === 'account_fixed') && !fields.applyPending) { this.board.settingJson(`pending_account:${id}`, null); this.board.settingJson(`account_problem:${id}`, null); }
    // Another account: the agent's own conversation lives in the old account's folder, so the chat goes on from its summary.
    if ('account' in fields && fields.account !== this.get(id)?.account && !('cli_session' in fields)) { this.keepSummary(id, this.get(id)?.account, fields.account); fields = { ...fields, cli_session: null, context: null }; keys.push('cli_session', 'context'); }
    if ('permission' in fields && !PERMISSIONS.includes(fields.permission)) throw new Error(tr('msg.sessions.badPermission'));
    const value = (k) => { const v = fields[k]; if (typeof v === 'boolean') return Number(v); if (v && typeof v === 'object') return JSON.stringify(v); return v ?? null; };
    this.board.run(`UPDATE sessions SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...keys.map(value), now(), id);
    // an archived conversation leaves no photos in the user's repository (turns.mjs); un-archiving starts the panel again.
    if (fields.archived === true && !this.running.has(id)) { const c = this.get(id); if (c?.kind === 'chat' && c.project && c.cwd) dropTurns(c.cwd, id); }
    // The live process follows the changes it can take on the fly; the rest apply when it starts again.
    const entry = this.lives.get(id);
    if (entry) {
      if ('model' in fields) { if (entry.live.caps.models) entry.live.setModel?.(fields.model); else if (!this.running.has(id)) this.closeLive(id); }
      // a «/plan» turn runs in «Solo lectura»: a change made meanwhile applies from the next turn (its process is rebuilt then)
      if ('permission' in fields && !this.running.get(id)?.planOnly) {
        const c = this.get(id);
        // A chat without a project that sat in Orb's own folder and may now write moves to a folder of its own at its next
        // message: its process is never raised where it is, so a turn under way stops before anything is written there.
        if (c?.kind === 'chat' && !c.project && needsOwnFolder(c)) {
          if (this.running.has(id)) { if (!fields.moveTold) this.addItem(id, 'system', 'status', tr('msg.sessions.modeMoveFirst')); this.stop(id); } else this.closeLive(id);
        } else Promise.resolve(entry.live.setPermission?.(fields.permission)).catch((error) => this.log?.(`permiso de ${id}: ${error?.message ?? error}`));
      }
      if ('reasoning' in fields && !this.running.has(id)) this.closeLive(id);
      if ('cwd' in fields || 'account' in fields) this.closeLive(id); // not while running: that case waited above
    }
    const s = this.get(id); this.emit('session:update', s);
    // the messages a fixed chat held for its account go when the account is changed (a turn that just ended handles its own queue)
    if (this.holds.has(id) && ('account' in fields || 'account_fixed' in fields) && !fields.applyPending) this.kickQueue(id);
    return s;
  }

  // The working folder of a chat without a project exists from its first turn on (agents need it). A chat that sat in the
  // workspace's own folder or core and now may write, or whose folder was restored under another workspace, moves to its own
  // folder with its conversation (moveSession; a summary when the agent cannot follow). → the chat as it is now.
  ensureOwnFolder(id) {
    const s = this.get(id);
    if (!s || s.kind !== 'chat' || s.project) return s;
    const mine = ownFolderOf(id);
    const stale = path.basename(s.cwd) === id && path.basename(path.dirname(s.cwd)).toLowerCase() === NO_PROJECT_DIR && path.resolve(s.cwd) !== path.resolve(mine);
    if (stale || needsOwnFolder(s)) {
      fs.mkdirSync(mine, { recursive: true });
      this.moveSession(id, mine, 'copy');
      if (!stale) this.addItem(id, 'system', 'status', tr('msg.sessions.ownFolder'));
    } else if (inside(ctx.paths.noProject, s.cwd)) fs.mkdirSync(s.cwd, { recursive: true });
    return this.get(id);
  }
  // Moves a chat to another folder keeping what the agent knows. ChatCopy sets `follow` (chat-copy.mjs › moveSession) so
  // that the agent's own session goes with the chat; without it the next turn starts from a summary.
  moveSession(id, toCwd, to) {
    if (this.follow) return this.follow(id, toCwd, to);
    const s = this.must(id);
    if (s.cli_session) { this.keepMoveSummary(id, to); this.update(id, { cwd: toCwd, cli_session: null, context: null }); }
    else this.update(id, { cwd: toCwd });
    this.board.settingJson(`folder_note:${id}`, { path: toCwd, to });
  }
  // The folder of a removed chat without a project: gone when empty (and no other chat works in it), kept when it holds files.
  // → the path kept, or null.
  dropOwnFolder(s) {
    if (s.kind !== 'chat' || s.project || !inside(ctx.paths.noProject, s.cwd) || !fs.existsSync(s.cwd)) return null;
    if (this.board.one('SELECT id FROM sessions WHERE cwd = ? AND id <> ?', s.cwd, s.id)) return null;
    try { fs.rmdirSync(s.cwd); return null; } catch { return s.cwd; }
  }

  remove(id) {
    if (this.running.has(id)) throw new Error(tr('msg.sessions.stopFirst'));
    const s = this.must(id); if (s.kind === 'task') throw new Error(tr('msg.sessions.taskSession'));
    this.closeLive(id); this.asked.delete(id); this.side.closeFor(id);
    if (s.project && s.cwd) { dropTurns(s.cwd, id); dropRescues(s.cwd, id); }
    // The rescue refs live in the project's repository, so they go even when the chat's own folder is already gone.
    if (s.project) for (const repo of new Set([this.board.settingJson(`chatwt:${id}`)?.repo, this.board.project(s.project)?.path])) { if (repo && repo !== s.cwd && fs.existsSync(repo)) dropRescues(repo, id); }
    this.board.run('DELETE FROM session_items WHERE session_id = ?', id);
    this.board.run('DELETE FROM session_queue WHERE session_id = ?', id);
    this.board.run('DELETE FROM sessions WHERE id = ?', id);
    this.board.settingJson(`goal:${id}`, null); this.board.settingJson(`debug:${id}`, null);
    for (const k of ['chatmoves', 'chatres', 'chatcopy_next', 'folder_note', 'chatresume', 'files_note']) this.board.settingJson(`${k}:${id}`, null);
    const keptFolder = (() => { try { return this.dropOwnFolder(s); } catch { return null; } })();
    this.emit('session:removed', { id, ...(keptFolder ? { keptFolder } : {}) });
    try { this.onRemoved?.(s); } catch { /* a listener must never break a removal */ }
    return keptFolder ? { keptFolder, note: tr('msg.sessions.folderKept', { path: keptFolder }) } : { keptFolder: null };
  }

  // History in pages: the newest `limit` items, or those before `before` (older pages) / after `after` (new ones).
  items(id, { after = 0, before = 0, limit = 200 } = {}) {
    const n = Math.min(Number(limit) || 200, 2000);
    const rows = before
      ? this.board.all('SELECT * FROM (SELECT * FROM session_items WHERE session_id = ? AND id < ? ORDER BY id DESC LIMIT ?) ORDER BY id', id, Number(before), n)
      : this.board.all('SELECT * FROM (SELECT * FROM session_items WHERE session_id = ? AND id > ? ORDER BY id DESC LIMIT ?) ORDER BY id', id, Number(after) || 0, n);
    return rows.map(parseItem);
  }

  addItem(sessionId, role, kind, body) {
    const at = now();
    const { lastInsertRowid } = this.board.run('INSERT INTO session_items (session_id, role, kind, body, at) VALUES (?, ?, ?, ?, ?)', sessionId, role, kind, storedBody(body, kind), at);
    const item = { id: Number(lastInsertRowid), session_id: sessionId, role, kind, body, at };
    this.emit('session:item', item);
    return item;
  }
  updateItem(itemId, body) {
    const row = this.board.one('SELECT * FROM session_items WHERE id = ?', itemId); if (!row) return null;
    this.board.run('UPDATE session_items SET body = ? WHERE id = ?', storedBody(body, row.kind), itemId);
    const item = { ...parseItem(row), body };
    this.emit('session:item', item);
    return item;
  }

  isRunning(id) { return this.running.has(id); }
  // What a running chat does now in one short phrase («Editando styles.css»); null when it is idle or has done nothing yet.
  liveLine(id) { const step = this.running.get(id)?.step; return step ? activityLine(step.name, step.target) : null; }
  // What a running turn is doing right now (null when it is not running).
  live(id) { const r = this.running.get(id); return r ? { startedAt: r.startedAt, lastAt: r.lastAt, steps: r.steps, last: r.last, waiting: this.pendingApprovals(id).length } : null; }
  runningCount(agent) { return [...this.running.values()].filter((r) => !agent || r.agent === agent).length; }
  liveCount() { return this.lives.size; }

  // ---- approvals: cards waiting for the user's click
  pendingApprovals(sessionId) {
    return [...this.approvals.entries()].filter(([key]) => key.startsWith(`${sessionId}:`)).map(([, itemId]) => itemId);
  }
  allPendingApprovals() {
    const out = [];
    for (const [key, itemId] of this.approvals) {
      const row = this.board.one('SELECT * FROM session_items WHERE id = ?', itemId); if (!row) continue;
      const item = parseItem(row); if (item.body?.status !== 'pending') continue;
      const s = this.get(item.session_id);
      out.push({ ...item, key, session: s ? { id: s.id, title: s.title, agent: s.agent, kind: s.kind, task_id: s.task_id, project: s.project } : null });
    }
    return out;
  }
  respond(sessionId, requestId, decision) {
    const key = `${sessionId}:${requestId}`;
    const ok = this.lives.get(sessionId)?.live.respond(requestId, decision);
    if (ok) return true;
    const itemId = this.approvals.get(key);
    if (itemId) { // the turn already ended (stopped, closed): the card can only be closed
      const row = this.board.one('SELECT * FROM session_items WHERE id = ?', itemId);
      if (row) this.updateItem(itemId, { ...parseItem(row).body, status: 'expired' });
      this.approvals.delete(key);
      try { this.onApprovalDone(this.get(sessionId), requestId, 'expired'); } catch { /* the chat line keeps its state */ }
      this.emit('approval:changed', { session: sessionId });
    }
    throw new Error(tr('msg.sessions.requestGone'));
  }

  // ---- the live process of a conversation
  // a new permission starts the agent again at its next turn (its tools, Codex's sandbox and
  // approvals are chosen when it starts).
  // A saved level the other agent or model does not take drops to the closest one it does, instead of breaking the turn.
  levelFor(level, agent, model, account) {
    try { return nearestLevel(level, levelsOf(modelCatalog(this.board), agent, model, account)); } catch { return level; }
  }
  // What an agent process is started for and keeps for its life: a turn that needs anything else gets a new process (the
  // conversation resumes). The permission is the turn's own (a «/plan» turn has less than its chat), and the last part
  // says whether git's push barrier goes in its environment (not when the owner's message of this turn asks to publish).
  liveKey(s, acc) { return [s.agent, acc.id, s.cwd, s.reasoning, s.permission, wantsPushBarrier(s.agent, s.permission, this.asked.get(s.id) ?? []) ? 'barrier' : '', wslDistroOf(this.board, s.project) ?? ''].join('|'); }

  closeLive(id) {
    // Its MCP servers' grants end with its process (a new process gets new tickets).
    agentAuth.revokeSession(id);
    this.onAgentEnd(id);
    const entry = this.lives.get(id); if (!entry) return;
    this.lives.delete(id);
    try { entry.live.close(); } catch { /* gone */ }
  }
  // Frees an account of its live processes (conversations and side chats) so its login can be removed: false, and nothing
  // closed, when any of them is in the middle of a turn; otherwise the ones resting between turns are closed (they open
  // again on the next message).
  releaseAccount(accountId) {
    const mine = [...this.lives].filter(([, e]) => e.account === accountId);
    const side = this.side.processesOf(accountId);
    if (mine.some(([id]) => this.running.has(id)) || side.some((e) => e.status === 'running')) return false;
    for (const [id] of mine) this.closeLive(id);
    this.side.closeProcessesOf(accountId);
    return true;
  }
  // Whether a chat of this account is in a turn ('busy') or has messages waiting ('queued'), else null.
  workingOn(accountId) {
    const ids = this.board.all('SELECT id FROM sessions WHERE account = ?', accountId).map((r) => r.id);
    if (ids.some((id) => this.running.has(id))) return 'busy';
    if (this.side.processesOf(accountId).some((e) => e.status === 'running')) return 'busy';
    if (ids.some((id) => this.queue(id).length)) return 'queued';
    // an account change waiting for the end of a turn (also one saved before Orb restarted)
    return this.board.all("SELECT value FROM settings WHERE key LIKE 'pending_account:%'").some((r) => { try { return JSON.parse(r.value)?.account === accountId; } catch { return false; } }) ? 'pending' : null;
  }
  // The messages a fixed chat held (its account could not take them) go now, if it can: in order, one at a time.
  kickQueue(id) {
    const s = this.get(id);
    if (!s || s.kind !== 'chat' || this.running.has(id) || !this.queue(id).length || this.accountFor(s).problem) return;
    const hold = this.holds.get(id); if (hold?.timer) clearTimeout(hold.timer);
    this.holds.delete(id); this.clearProblem(id);
    this.sendQueued(id);
  }
  // «Esperar»: the held messages go by themselves when the account's limit ends.
  holdWait(id) {
    const hold = this.holds.get(String(id));
    if (!hold) throw new Error(tr('msg.api.holdNone'));
    if (hold.timer) clearTimeout(hold.timer);
    const ms = hold.problem.until ? Math.max(1000, hold.problem.until - Date.now() + 5000) : 60_000;
    hold.timer = setTimeout(() => { hold.timer = null; this.kickQueue(String(id)); }, Math.min(ms, 2_147_000_000));
    hold.timer.unref?.();
    this.emit('session:account', { id: String(id), problem: hold.problem, waiting: true });
    return { ok: true };
  }
  // The agent's own conversation stays in the old account's folder, so the next turn on another account starts from a bounded
  // summary of what was said (as handoff() does for another agent). Nothing is written for a chat that never talked.
  keepSummary(id, fromId, toId) {
    const s = this.get(id);
    if (!s || s.kind !== 'chat' || !fromId || fromId === toId) return;
    const rows = this.board.all("SELECT role, kind, body, at FROM session_items WHERE session_id = ? AND kind = 'text' AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?", id, HANDOFF_LOOKBACK).reverse().map(parseItem);
    if (!rows.length) return;
    const label = (a) => findAccount(a)?.label ?? a;
    this.board.settingJson(`handoff_summary:${id}`, buildHandoff(rows, { fromLabel: label(fromId), toLabel: label(toId) }).text);
  }
  // The agent's own conversation could not follow the chat into another folder (a copy, or back): the next turn starts from a
  // bounded summary of what was said, and the chat says so.
  keepMoveSummary(id, to = 'copy') {
    const s = this.get(id);
    if (!s || s.kind !== 'chat') return;
    const rows = this.board.all("SELECT role, kind, body, at FROM session_items WHERE session_id = ? AND kind = 'text' AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?", id, HANDOFF_LOOKBACK).reverse().map(parseItem);
    const label = findAccount(s.account)?.label ?? s.account;
    if (rows.length) this.board.settingJson(`handoff_summary:${id}`, buildHandoff(rows, { fromLabel: label, toLabel: label }).text);
    this.board.settingJson(`chatresume:${id}`, null);
    this.addItem(id, 'system', 'status', tr(to === 'local' ? 'msg.copy.summaryKeptLocal' : 'msg.copy.summaryKept'));
  }
  // The agent's answer to a resume made after a change of folder: a new conversation id means it could not follow.
  noteMoveResume(id, newId) {
    const pend = this.board.settingJson(`chatresume:${id}`);
    if (pend && newId && newId !== pend.cli) this.keepMoveSummary(id, pend.to);
  }
  // The account change asked for during a turn, now that it has ended.
  applyPendingAccount(id) {
    const later = this.board.settingJson(`pending_account:${id}`);
    if (!later || !this.get(id)) return;
    this.board.settingJson(`pending_account:${id}`, null);
    const moved = 'account' in later && later.account !== this.get(id).account;
    this.update(id, { ...later, applyPending: true });
    if (moved) this.addItem(id, 'system', 'status', tr('msg.acct.switchedFresh', { to: findAccount(later.account)?.label ?? later.account }));
  }
  // A chat's account for its next turn: fixed (its own or a problem) or automatic (stays, or moves between turns).
  // The conversation of the agent lives in its account's folder: an automatic chat that never talked is free to choose.
  accountFor(s) {
    if (s.kind !== 'chat') {
      const acc = s.account ? findAccount(s.account) : pickAccount(this.board, { agent: s.agent });
      return { acc, problem: acc ? null : { kind: 'gone', account: s.account }, switched: null };
    }
    return resolveAccount(this.board, { agent: s.agent, account: s.account_fixed || s.cli_session ? s.account : null, fixed: Boolean(s.account_fixed), model: s.model });
  }
  closeIdle() {
    for (const [id, entry] of this.lives) if (!this.running.has(id) && Date.now() - entry.lastUsed > IDLE_CLOSE_MS) this.closeLive(id);
    // a direct conversation quiet for a day, with nothing waiting, is done by itself (it opens again when written to).
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString();
    for (const s of this.board.all("SELECT id FROM sessions WHERE kind = 'chat' AND settled = 0 AND archived = 0 AND status IN ('idle', 'done') AND updated_at < ?", since)) {
      if (this.running.has(s.id) || this.pendingApprovals(s.id).length) continue;
      this.board.run('UPDATE sessions SET settled = 1 WHERE id = ?', s.id);
      this.board.changed('sessions');
    }
  }

  // Before the first message of a new process: who the folder is signed in as. A different login (or none by e-mail where
  // there was one) holds the message back and says so; an API key or a duplicated account is told and the turn goes on.
  // A chat fixed to this account, or a task of a chat that is: a missing answer from the agent stops them.
  isFixedFor(id, acc) {
    const s = this.get(id);
    // a task is always stored as fixed to its account; only the account fixed on its chat of origin counts
    if (s?.account_fixed && !s.task_id) return true;
    const conv = s?.task_id ? this.board.conversationOfTask(s.task_id) : null;
    return fixedAccountOf(this.board, conv)?.id === acc.id;
  }
  async identityGate(id, acc, entry) {
    if (entry.identityChecked) return null;
    const r = await checkIdentity({ acc, live: entry.live, fixed: this.isFixedFor(id, acc), emit: (event, payload) => this.emit(event, payload) });
    for (const line of r.notes) this.addItem(id, 'system', 'status', line);
    if (!r.block) { entry.identityChecked = true; return null; }
    const problem = { kind: { noMail: 'identityNoMail', unknown: 'identityUnknown' }[r.kind] ?? 'identity', account: acc.id };
    this.board.settingJson(`account_problem:${id}`, problem);
    this.addItem(id, 'system', 'status', r.text);
    this.emit('session:account', { id, problem });
    this.closeLive(id);
    return { final: r.text, text: '', isError: true, held: true };
  }

  // The process of a conversation for this turn: the one it has when it was started for exactly what the turn needs
  // (liveKey) and can go on; otherwise a new one. A turn never runs in a process that has more than its mode, so what the
  // old one had in the background (subagents let go on) stops with it, and the chat says so.
  getLive(s, acc, { taskId, budgetUsd } = {}) {
    const key = this.liveKey(s, acc);
    const existing = this.lives.get(s.id);
    if (existing && existing.key === key && !existing.live.isClosed?.() && !existing.live.needsRestart?.()) { existing.lastUsed = Date.now(); return existing; }
    if (existing) {
      if (!existing.live.isClosed?.() && existing.live.hasBackground?.()) this.addItem(s.id, 'system', 'status', tr('msg.sessions.backgroundStopped'));
      this.closeLive(s.id);
    }
    const a = adapter(s.agent);
    const exe = executable(s.agent);
    const dir = path.join(ctx.paths.runs, s.kind === 'task' && s.task_id ? String(s.task_id) : path.join('conversaciones', s.id));
    fs.mkdirSync(dir, { recursive: true });
    const logFile = path.join(dir, 'registro.jsonl');
    const writeLog = runLog(logFile);
    // A fork waiting to happen: the agent copies the original conversation natively (Claude, Codex).
    const forkFrom = this.board.settingJson(`fork_pending:${s.id}`);
    if (forkFrom) this.board.settingJson(`fork_pending:${s.id}`, null);
    writeLog(JSON.stringify({ orb: 'sesion', at: now(), agent: s.agent, model: s.model, permission: s.permission, resume: Boolean(s.cli_session), fork: Boolean(forkFrom) }));
    // Claude keeps the id the app chooses; the other agents (and forks) report theirs in their first events.
    const newSessionId = !s.cli_session && !forkFrom && s.agent === 'claude' ? crypto.randomUUID() : null;
    if (newSessionId) this.update(s.id, { cli_session: newSessionId });
    const entry = { key, lastUsed: Date.now(), logFile, live: null, account: acc.id };
    // Long instructions Cursor gets in a file go to the attachments folder (out of git), not among the project's files.
    const promptDir = path.join(s.cwd, ATTACH_DIR);
    if (s.agent === 'cursor') keepOutOfGit(s.cwd, [`${ATTACH_DIR}/`, ...CURSOR_FILES]);
    // the agent's own API key from the vault (only the names of its table, src/domain/security/agent-keys.mjs): in its
    // process environment and nowhere else; its value is hidden from the agent's log and events (secretValues).
    const keyEnv = agentKeyEnv(ctx.master, s.agent, acc);
    const wslDistro = wslDistroOf(this.board, s.project);
    if (wslDistro) { const no = wslAgentRefusal(s.agent, wslDistro); if (no) throw no; }
    entry.live = a.createLive({
      ...(wslDistro ? { wsl: { distro: wslDistro } } : {}),
      promptDir, secretValues: Object.values(keyEnv),
      exe, cwd: s.cwd, model: s.model, reasoning: s.reasoning, permission: s.permission,
      pushBarrier: wantsPushBarrier(s.agent, s.permission, this.asked.get(s.id) ?? []),
      resumeId: forkFrom || s.cli_session || null, forkSession: Boolean(forkFrom), newSessionId,
      mcpServers: mcpServersOf(a, s.agent, { taskId, session: s.id, project: s.project || null }), budgetUsd,
      // Under «total» the agent does what the user does, so `adb` by hand works with Orb's own copy when the user has none.
      env: { ...accountEnv(acc), ...keyEnv, ...(s.permission === 'total' && fs.existsSync(ctx.paths.adb) ? pathWith(ctx.paths.adb) : {}), ORB_AGENT: s.agent, ...(taskId ? { ORB_TASK_ID: String(taskId) } : {}) },
      internalDir: ctx.paths.internal, lang: ctx.config.language, log: writeLog, cfg: ctx.config.agents[s.agent] ?? {},
      // the project's folder for the guard's inside/outside rules (none in a chat without a project), and what the
      // user's own message of the turn asked for (read on every action: «súbelo» lets «Auto» push).
      projectDir: s.project || inside(ctx.paths.noProject, s.cwd) ? s.cwd : null,
      userAsked: () => this.asked.get(s.id) ?? [],
      // read on every action (the owner may take it back at any moment): adb by hand needs it (src/domain/security/guard.mjs).
      android: () => androidAllowed(this.get(s.id)),
      skills: liveSkills(s.project || null), // the skills of core that are on (Claude and Codex load them themselves)
      onEvent: (ev) => this.onLiveEvent(s.id, ev)
    });
    this.lives.set(s.id, entry);
    return entry;
  }

  // the streamed text goes to the window (and to each linked phone, ciphered for each) in pieces of up to 50 ms, not
  // one event per token; anything else the agent does sends what was pending first, so the order stays the same.
  queueDelta(id, text) {
    const d = this.deltas.get(id);
    if (d) { d.text += text; return; }
    const timer = setTimeout(() => this.flushDelta(id), 50); timer.unref?.();
    this.deltas.set(id, { text, timer });
  }
  flushDelta(id) {
    const d = this.deltas.get(id); if (!d) return;
    clearTimeout(d.timer); this.deltas.delete(id);
    this.emit('session:delta', { id, text: d.text });
  }

  // A turn Orb itself ended (the guard caught a command, the working-time limit) is told in the conversation that asked
  // for the task, as a line with its cause and reason. It only informs: nothing here stops or allows anything.
  tellStop(id, cause, { why = '', body = '' } = {}) {
    try {
      const s = this.get(id);
      if (s?.kind !== 'task' || !s.task_id || !this.board.conversationOfTask(s.task_id)) return;
      this.board.addChat('system', body, { kind: 'turn-stopped', cause, task: s.task_id, ...(why ? { why } : {}), agent: s.agent, ...(s.model ? { model: s.model } : {}) });
    } catch (error) { this.log(`parada de ${id}: ${error.message}`); }
  }

  onLiveEvent(id, ev) {
    const run = this.running.get(id);
    if (run) run.lastAt = Date.now();
    if (ev.type === 'delta') { this.queueDelta(id, ev.text); return; }
    this.flushDelta(id);
    if (ev.type === 'models') { const s = this.get(id); if (s) rememberModels(this.board, s.agent, ev.list, s.account ?? s.agent); return; }
    if (ev.type === 'item') {
      const item = this.addItem(id, ev.role, ev.kind, ev.body);
      if (ev.stop) this.tellStop(id, ev.stop.cause, { why: ev.stop.why, body: ev.body });
      if (run && ev.stop?.cause === 'guard') run.halted = { why: ev.stop.why };
      if (run) {
        const what = describeItem(item); if (what) run.last = what; if (ev.kind === 'tool' || ev.kind === 'file') run.steps++;
        // the same step kept apart, without paths, for the list rows (liveLine)
        if (ev.kind === 'tool') run.step = liveStep(ev.body?.name, ev.body?.input);
        else if (ev.kind === 'file') run.step = liveStep('edit', ev.body?.path);
      }
      return;
    }
    // something «Auto» let through that «Preguntar» would have asked: one quiet line in the chat (and the task's
    // activity), so nothing passes unsaid.
    if (ev.type === 'auto') {
      const what = plainAction(ev.title ?? '', { lang: ctx.config.language });
      this.addItem(id, 'system', 'status', tr('msg.sessions.autoAllowed', { what, why: ev.reason ?? '' }));
      const s = this.get(id);
      if (s?.kind === 'task' && s.task_id) try { this.board.event(s.task_id, 'orb', 'auto.allowed', `${what}: ${ev.reason ?? ''}`.slice(0, 400)); } catch { /* the task may be gone */ }
      return;
    }
    // An approved plan ended plan mode in the agent: the chat goes on in «preguntar», stored and shown. Only from «plan» and
    // only to this value, so an event can never raise a chat's permission.
    if (ev.type === 'permission') {
      const s = this.get(id);
      if (s?.kind === 'chat' && ev.permission === 'preguntar' && ev.reason === 'plan-approved' && s.permission === 'plan' && !run?.planOnly) {
        // a chat that sat in Orb's own folder must not write there: the turn stops (update) and the chat moves before anything is written
        const moving = needsOwnFolder({ ...s, permission: 'preguntar' });
        if (moving && run) this.addItem(id, 'system', 'status', tr('msg.sessions.planMoveFirst'));
        this.update(id, { permission: 'preguntar', moveTold: true });
        if (moving && !run) this.ensureOwnFolder(id);
      }
      return;
    }
    if (ev.type === 'session') { if (ev.id) this.noteMoveResume(id, ev.id); if (ev.id && this.get(id)?.cli_session !== ev.id) this.update(id, { cli_session: ev.id }); return; }
    if (ev.type === 'approval') {
      const r = ev.request;
      const s = this.get(id);
      // the agent already closed its task (orb_update_task) but its process is still asking for a
      // permission as it winds down. The task is over: the request is denied and the agent told, so nothing is left
      // hanging for the user to answer on a task that is already "Completada" (Orb stops its programs itself).
      if (s?.kind === 'task' && s.task_id) {
        const t = this.board.task(s.task_id);
        if (t && t.status !== 'running') {
          this.lives.get(id)?.live.respond(r.id, 'deny');
          this.addItem(id, 'system', 'approval', { id: r.id, tool: r.tool, title: r.title, reason: tr('msg.sessions.taskClosed'), input: r.input, status: 'denied' });
          return;
        }
      }
      // a task stopping its own test server by its number needs nobody: allowed at once, and said in its conversation.
      // checked asynchronously (the process list takes ~0.8 s); the card appears only if it is not the task's own.
      if (run && s?.kind === 'task' && mayBeOwnKill(r.raw)) {
        this.ownProcesses(r.raw, s.cwd, run.startedAt, { roots: [this.lives.get(id)?.live.pid].filter(Boolean) }).catch(() => false).then((own) => {
          if (own && this.lives.get(id)?.live.respond(r.id, 'allow')) this.addItem(id, 'system', 'approval', { id: r.id, tool: r.tool, title: r.title, reason: tr('msg.sessions.ownProcess'), input: r.input, status: 'allowed' });
          else if (this.running.has(id)) this.askApproval(id, r, this.running.get(id));
        }).catch((error) => this.log(`permiso: ${error.message}`));
        return;
      }
      this.askApproval(id, r, run);
      return;
    }
    if (ev.type === 'approval_done') {
      const key = `${id}:${ev.id}`; const itemId = this.approvals.get(key);
      if (itemId) {
        const row = this.board.one('SELECT * FROM session_items WHERE id = ?', itemId);
        const status = ev.decision === 'deny' ? 'denied' : ev.decision === 'always' ? 'always' : 'allowed';
        if (row) this.updateItem(itemId, { ...parseItem(row).body, status });
        this.approvals.delete(key);
        try { this.onApprovalDone(this.get(id), ev.id, status); } catch (error) { this.log(`aviso de permiso: ${error.message}`); }
      }
      this.emit('approval:changed', { session: id });
      return;
    }
    if (ev.type === 'context') { if (ev.size) this.update(id, { context: { used: ev.used, size: ev.size, at: now() } }); return; }
    if (ev.type === 'rate') { const s = this.get(id); try { this.onRate(s?.account ?? s?.agent, ev); } catch { /* budget only */ } return; }
    // The process is gone: its tickets go with it at once, even mid-turn (a process it left behind could trade them).
    if (ev.type === 'exit') { if (this.lives.get(id)?.live.isClosed?.()) { agentAuth.revokeSession(id); if (!this.running.has(id)) this.lives.delete(id); } }
  }

  // A permission the user answers: its card in the conversation, and the notice.
  askApproval(id, r, run) {
    const item = this.addItem(id, 'system', 'approval', { id: r.id, tool: r.tool, title: r.title, reason: r.reason, input: r.input, ...(r.summary ? { summary: r.summary } : {}), ...(r.once ? { once: true } : {}), status: 'pending' });
    this.approvals.set(`${id}:${r.id}`, item.id);
    if (run) run.last = describeItem(item);
    this.emit('approval:changed', { session: id });
    try { this.onApproval(this.get(id), item); } catch (error) { this.log(`aviso de aprobación: ${error.message}`); }
  }

  // whether a command only stops processes this task started itself: every number it names is a process launched
  // after the turn began from the task's own folder (Windows). Anything else (by name, someone else's process, a
  // command cut short in the card) asks as always. Asynchronous (resolves with true or false).
  async ownProcesses(command, cwd, since, { roots = [] } = {}) {
    if (process.platform !== 'win32' || !cwd || typeof command !== 'string') return false;
    // Codex sends the whole command wrapped in powershell -Command and may keep the number in a variable
    // (`$p = 11188; Stop-Process -Id $p`); pidKills unwraps and resolves that.
    const pids = pidKills(unwrapShell(command));
    if (!pids?.length || pids.length > 8) return false;
    const out = await powershell(`Get-CimInstance Win32_Process -Filter "${pids.map((p) => `ProcessId=${Number(p)}`).join(' OR ')}" | ForEach-Object { [pscustomobject]@{ id = $_.ProcessId; cmd = $_.CommandLine; at = $_.CreationDate.ToUniversalTime().ToString('o') } } | ConvertTo-Json -Compress`, { timeout: 15_000 });
    let found = []; try { const j = JSON.parse(out || '[]'); found = Array.isArray(j) ? j : [j]; } catch { return false; }
    const dir = path.resolve(cwd).toLowerCase();
    const byCmd = (pid) => found.some((p) => p.id === pid && namesFolder(p.cmd, dir.replace(/\\/g, '/')) && Date.parse(p.at) >= since - 1000);
    // a server started with a relative path does not name the folder in its command line (`node server.js`); it is
    // recognised instead as part of the task's process tree (descendant of the agent).
    const tree = new Set();
    if (roots.length && !pids.every(byCmd)) { const list = await processList(since); if (list) for (const p of taskProcesses(list, { since, roots: roots.map(Number), dir, engine: process.pid })) tree.add(p.id); }
    return pids.every((pid) => byCmd(pid) || tree.has(pid));
  }

  // ---- the queue: messages written while the agent works
  queue(id) { return this.board.all('SELECT * FROM session_queue WHERE session_id = ? ORDER BY position, id', id).map((r) => ({ ...r, images: parseJson(r.images, []) })); }
  // The pictures among `files` that this conversation itself recorded (an agent's image): the only files of Orb's core
  // that a message may attach besides the ones the engine just made.
  recordedImages(id, files) {
    if (!files.length) return [];
    const real = (f) => { try { return fs.realpathSync(f).toLowerCase(); } catch { return null; } };
    const wanted = new Map(files.map((f) => [real(f), f]));
    const out = [];
    for (const row of this.board.all("SELECT body FROM session_items WHERE session_id = ? AND kind = 'image' ORDER BY id DESC LIMIT 500", id)) {
      const r = real(parseJson(row.body, {})?.path ?? ''); if (r && wanted.has(r)) out.push(wanted.get(r));
    }
    return out;
  }
  // Copies of the pictures of a message that will be sent later (a queued one, a task's follow-up), made now: a refusal
  // reaches the user before anything is stored, and what waits never points into Orb's core.
  settle(id, files) {
    if (!files?.length) return files ?? [];
    const { cwd, kind } = this.must(id);
    // A task whose isolated copy is gone gets its folder again when it runs: making it here would leave a plain folder where
    // the copy must go. The files keep their own paths until then.
    if (kind === 'task' && !fs.existsSync(cwd)) return files;
    const placed = placedIn(cwd);
    return [...placeAttachments(files.filter((f) => !placed(f)), cwd, this.recordedImages(id, files)).map((f) => f.path), ...files.filter(placed)];
  }
  // front: a message that was taken from the queue and could not go yet returns to the first place.
  enqueue(id, text, images = [], { front = false, external = false } = {}) {
    images = this.settle(id, images);
    const pos = Number(this.board.one(front ? 'SELECT COALESCE(MIN(position), 1) - 1 AS p FROM session_queue WHERE session_id = ?' : 'SELECT COALESCE(MAX(position), 0) + 1 AS p FROM session_queue WHERE session_id = ?', id).p);
    this.board.run('INSERT INTO session_queue (session_id, text, images, position, created_at, external) VALUES (?, ?, ?, ?, ?, ?)', id, String(text).slice(0, 20000), JSON.stringify(images), pos, now(), external ? 1 : 0);
    this.emit('session:queue', { id, queue: this.queue(id) });
  }
  editQueued(id, queueId, { text, remove, move } = {}) {
    const row = this.board.one('SELECT * FROM session_queue WHERE id = ? AND session_id = ?', Number(queueId), id);
    if (!row) throw new Error(tr('msg.sessions.notQueued'));
    if (remove) {
      this.board.run('DELETE FROM session_queue WHERE id = ?', row.id);
      // only the copies this message made, inside the chat's attachments folder
      const own = path.join(path.resolve(this.must(id).cwd), ATTACH_DIR) + path.sep;
      for (const f of parseJson(row.images, [])) if (path.resolve(f).toLowerCase().startsWith(own.toLowerCase())) try { fs.rmSync(f, { force: true }); } catch { /* left there */ }
    }
    else if (text !== undefined) this.board.run('UPDATE session_queue SET text = ? WHERE id = ?', String(text).slice(0, 20000), row.id);
    if (move && !remove) {
      const list = this.queue(id); const i = list.findIndex((q) => q.id === row.id); const j = move === 'up' ? i - 1 : i + 1;
      if (i >= 0 && j >= 0 && j < list.length) { [list[i], list[j]] = [list[j], list[i]]; list.forEach((q, k) => this.board.run('UPDATE session_queue SET position = ? WHERE id = ?', k + 1, q.id)); }
    }
    this.emit('session:queue', { id, queue: this.queue(id) });
    return this.queue(id);
  }
  takeQueued(id) {
    const next = this.queue(id)[0]; if (!next) return null;
    this.board.run('DELETE FROM session_queue WHERE id = ?', next.id);
    this.emit('session:queue', { id, queue: this.queue(id) });
    return next;
  }
  // Sends the first queued message. When the send cannot go yet (an account at its limit, background work) it puts the message
  // back in its place itself; when it refuses, the message returns to the front and the chat says why. A picture that is gone
  // is named and the message goes without it.
  sendQueued(id) {
    const next = this.takeQueued(id); if (!next) return null;
    const gone = next.images.filter((f) => !fs.existsSync(f));
    if (gone.length) this.addItem(id, 'system', 'status', tr('msg.sessions.queuedFileGone', { files: gone.map((f) => path.basename(f)).join(', ') }));
    const kept = next.images.filter((f) => !gone.includes(f));
    // an external client's message keeps its protection: its words never count as the owner asking to publish
    try { return this.send(id, next.text, { images: kept, fromQueue: true, ...(next.external ? { asked: [] } : {}) }); }
    catch (error) {
      // back to the front with the files that are still there: a file gone meanwhile must not throw into the turn that just ended
      try { this.enqueue(id, next.text, kept.filter((f) => fs.existsSync(f)), { front: true, external: Boolean(next.external) }); } catch (again) { this.log?.(`cola de ${id}: ${again?.message ?? again}`); }
      this.addItem(id, 'error', 'text', error.message); return null;
    }
  }

  // A message to a conversation: a new turn if it is idle; if it is working, steer it (the agent reads it at its next
  // step) or queue it (sent when the turn ends). mode: 'auto' (steer when the agent can, else queue) | 'steer' | 'queue'.
  message(id, text, { images = [], mode = 'auto', context = '', asked } = {}) {
    // context: what @ attached (another task, conversation or log), added for the agent but not shown as typed.
    if (!this.running.has(id)) { const run = this.send(id, text, { images, asked, prompt: context ? `${text}${context}` : undefined }); return run ? { sent: true } : { queued: true, held: true }; }
    const entry = this.lives.get(id);
    const onFail = () => { this.addItem(id, 'system', 'status', tr('msg.sessions.steerLate')); this.enqueue(id, text, [], { external: Array.isArray(asked) }); };
    if (mode !== 'queue' && !images.length && !this.running.get(id)?.compacting && entry?.live.caps.steer && entry.live.steer({ text: context ? `${text}${context}` : text, onFail })) {
      this.addItem(id, 'user', 'text', { text, steer: true });
      goalSteered(this, id);
      return { steered: true };
    }
    this.enqueue(id, text, images, { external: Array.isArray(asked) });
    return { queued: true };
  }

  stop(id) {
    const run = this.running.get(id); if (!run) return false;
    run.stopped = true;
    this.onAgentEnd(id);
    const entry = this.lives.get(id);
    Promise.resolve(entry?.live.interrupt()).catch(() => {});
    // An agent that does not stop on request is closed (its conversation resumes on the next message).
    const t = setTimeout(() => { if (this.running.get(id) === run) this.closeLive(id); }, 8000); t.unref?.();
    return true;
  }
  // a running turn, every few seconds.
  // - Time limit on working time: the minutes spent waiting for the user's permission do not count.
  // - A task's permission that nobody answers in approvalWaitMinutes (Ajustes, 10 by default; 0 = wait for ever) is by default
  //   not denied: the task keeps waiting for the owner, who is reminded once and then at most every 4 hours. With
  //   approvalWaitAction 'deny' it is denied instead, the agent is told why and goes on another way.
  // - Codex's hook gives up after 24 h on its own: a bit before, Orb closes the turn and the task ends blocked (never done).
  watchRun(id, run, { timeoutMs, taskId }) {
    if (this.running.get(id) !== run) return;
    const t = Date.now();
    const pending = this.pendingApprovals(id);
    if (pending.length && run.pausedAt == null) run.pausedAt = t;
    if (!pending.length && run.pausedAt != null) { run.waitMs += t - run.pausedAt; run.pausedAt = null; }
    const worked = t - run.startedAt - run.waitMs - (run.pausedAt != null ? t - run.pausedAt : 0);
    if (timeoutMs && worked >= timeoutMs && !run.timedOut) {
      run.timedOut = true;
      const timeoutText = tr('msg.sessions.timeout', { min: Math.round(timeoutMs / 60000) });
      this.addItem(id, 'error', 'text', timeoutText);
      this.tellStop(id, 'time', { body: timeoutText });
      this.stop(id);
      return;
    }
    if (!taskId) return;
    const waitMin = approvalWaitMinutes();
    const deny = approvalWaitAction() === 'deny';
    const waitMs = Number(process.env.ORB_APPROVAL_WAIT_MS) || waitMin * 60_000; // tests: seconds instead of minutes
    for (const [key, itemId] of [...this.approvals.entries()].filter(([k]) => k.startsWith(`${id}:`))) {
      const row = this.board.one('SELECT * FROM session_items WHERE id = ?', itemId); if (!row) continue;
      const item = parseItem(row);
      if (item.body?.status !== 'pending') continue;
      const age = t - Date.parse(item.at);
      const requestId = key.slice(id.length + 1);
      if (run.agent === 'codex' && age >= HOOK_GIVE_UP_MS) { this.giveUpWaiting(id, run, { key, itemId, item, requestId }); return; }
      if (!(waitMin > 0) || age < waitMs) continue;
      if (!deny) {
        const last = this.reminded.get(key);
        if (last == null || t - last >= REMIND_AGAIN_MS) {
          this.reminded.set(key, t);
          try { this.onApprovalOverdue(this.get(id), item, { again: last != null }); } catch (error) { this.log(`recordatorio de permiso: ${error.message}`); }
        }
        continue;
      }
      if (!this.lives.get(id)?.live.respond(requestId, 'deny')) continue;
      this.updateItem(itemId, { ...item.body, status: 'timeout' });
      try { this.onApprovalDone(this.get(id), requestId, 'timeout'); } catch { /* the chat line keeps its state */ }
      this.addItem(id, 'system', 'status', tr('msg.sessions.approvalTimedOut', { min: waitMin, title: item.body?.title ?? '' }));
      const entry = this.lives.get(id);
      if (entry?.live.caps.steer) entry.live.steer({ text: tr('msg.sessions.approvalTimedOutAgent', { min: waitMin, title: item.body?.title ?? '' }) });
      try { this.onApprovalExpired(this.get(id), item); } catch (error) { this.log(`permiso caducado: ${error.message}`); }
    }
    for (const key of [...this.reminded.keys()]) if (!this.approvals.has(key)) this.reminded.delete(key);
  }

  // Codex's hook is about to run out: the permission is denied cleanly and the turn ends as halted, so the task waits for
  // review as «blocked» with the reason and what it did stays in the folder.
  giveUpWaiting(id, run, { key, itemId, item, requestId }) {
    const entry = this.lives.get(id);
    const why = tr('msg.sessions.approvalHookEnds', { title: plainAction(item.body?.title ?? '', { lang: ctx.config?.language }) });
    run.halted = { why };
    try { entry?.live.respond(requestId, 'deny'); } catch { /* the process may be gone already */ }
    this.updateItem(itemId, { ...item.body, status: 'timeout' });
    this.approvals.delete(key); this.reminded.delete(key);
    try { this.onApprovalDone(this.get(id), requestId, 'timeout'); } catch { /* the chat line keeps its state */ }
    this.addItem(id, 'system', 'status', why);
    this.tellStop(id, 'permission', { why, body: why });
    try { this.onApprovalOverdue(this.get(id), item, { gaveUp: true }); } catch (error) { this.log(`permiso sin respuesta: ${error.message}`); }
    this.emit('approval:changed', { session: id });
    this.onAgentEnd(id);
    Promise.resolve(entry?.live.interrupt()).catch(() => {});
    const timer = setTimeout(() => { if (this.running.get(id) === run) this.closeLive(id); }, 8000); timer.unref?.();
  }

  // every open agent process asks its plan's usage now (the usage panel's «Recargar»). → promises
  refreshUsage() { return [...this.lives.values()].map((e) => { try { return e.live.refreshUsage?.(); } catch { return null; } }).filter(Boolean); }

  stopAll() { this.side.closeAll(); for (const id of [...this.suggest.pending.keys()]) this.suggest.cancel(id); for (const id of this.running.keys()) this.stop(id); for (const id of [...this.lives.keys()]) this.closeLive(id); clearInterval(this.sweeper); }

  // One turn. options: images (absolute paths), prompt (what the agent receives, if it differs from what the user typed),
  // timeoutMs, budgetUsd, taskId, showUser, onFinish({ code, state, stderr, logFile, stopped, timedOut, limit, halted }).
  // halted ({ why }): Orb stopped the turn, or it ended interrupted with no stop of the user's; never a finished one.
  send(id, text, { images = [], prompt, timeoutMs = taskTimeoutMinutes() * 60_000, budgetUsd, taskId, onFinish, showUser = true, asked, turnPermission, fromQueue = false } = {}) {
    // turnPermission: this one turn runs with less permission than the chat has («/plan»). Only «leer» exists, and only to lower
    // it: nothing here can make a turn more permissive than the chat.
    if (this.moving.has(id)) throw new Error(tr('msg.copy.working'));
    let chat = this.must(id);
    this.suggest.cancel(id); // a message of the user ends the proposal for the box
    const planOnly = turnPermission === 'leer';
    const asTurn = (c) => (planOnly ? { ...c, permission: 'leer' } : c);
    let s = asTurn(chat);
    // what this turn may do because the user's own words asked for it: a task's comes from the scheduler (the
    // request it came from); a chat's, from the message the user typed now (a turn Orb sends by itself keeps the last).
    if (this.editing?.has(id) || this.editing?.has(chat.cwd)) throw new Error(tr('msg.sessions.stillWorking')); // a message is being edited
    if (this.running.has(id)) throw new Error(tr('msg.sessions.stillWorking')); // before: a refused send must not change what the running turn may do
    if (Array.isArray(asked)) this.asked.set(id, asked);
    else if (showUser && s.kind !== 'task') this.asked.set(id, askedByUser(text));
    if (!String(text ?? '').trim() && !images.length) throw new Error(tr('msg.sessions.writeMessage'));
    // its project is being deleted (project-close.mjs): no new turn in a folder that is going away.
    if (s.kind !== 'task' && s.project && this.board.isDeleting(s.project)) throw new Error(tr('msg.projects.deleting', { name: s.project }));
    // An account change asked for during the last turn goes before the account is settled.
    if (this.board.settingJson(`pending_account:${id}`)) { this.applyPendingAccount(id); chat = this.must(id); s = asTurn(chat); }
    // The conversation's own account. A fixed chat never moves: when its account cannot take the turn the message does not go
    // and the chat says why (an automatic one moves to another account of its agent, and says so).
    const res = this.accountFor(s);
    if (res.problem) {
      const line = accountProblemText(res.problem);
      const sig = `${res.problem.kind}:${res.problem.account}:${Math.round((res.problem.until ?? 0) / 600_000)}`;
      // what the user typed is not lost: it waits in the chat's queue until the account can take it or the chat is changed
      // Only a plain message can wait: the queue keeps text and pictures, not a prompt, a «/plan» level or what the user asked for.
      const held = showUser && !onFinish && s.kind === 'chat' && prompt === undefined && !turnPermission && (!Array.isArray(asked) || (fromQueue && asked.length === 0));
      if (held) this.enqueue(id, text, images, { front: fromQueue, external: Array.isArray(asked) });
      if (this.holds.get(id)?.sig !== sig) {
        const old = this.holds.get(id); if (old?.timer) clearTimeout(old.timer);
        if (held) this.holds.set(id, { problem: res.problem, sig, timer: null });
        this.board.settingJson(`account_problem:${id}`, res.problem);
        this.addItem(id, 'system', 'status', line);
        this.emit('session:account', { id, problem: res.problem });
      }
      if (held) return null;
      throw Object.assign(new Error(line), { problem: res.problem });
    }
    this.holds.delete(id); this.clearProblem(id);
    const acc = res.acc;
    if (!acc) throw new Error(tr('msg.sessions.accountGone', { account: s.account }));
    if (res.switched || (s.kind === 'chat' && s.account !== acc.id)) {
      const had = Boolean(s.cli_session);
      if (res.switched && had) this.keepSummary(id, s.account, acc.id);
      this.update(id, { account: acc.id, ...(res.switched && had ? { cli_session: null, context: null } : {}) });
      if (res.switched) this.addItem(id, 'system', 'status', `${accountSwitchText(res.switched, acc)}${had ? ` ${tr('msg.acct.switchedFresh', { to: acc.label ?? acc.id })}` : ''}`);
      chat = this.must(id); s = asTurn(chat);
    }
    chat = this.ensureOwnFolder(id); s = asTurn(chat);
    const a = adapter(s.agent);
    // a queued message's pictures were copied into this chat's folder when it was queued: they are not copied again
    const placed = placedIn(s.cwd);
    const attached = [...placeAttachments(images.filter((f) => !placed(f)), s.cwd, this.recordedImages(id, images)), ...images.filter(placed).map(describePlaced)].filter(Boolean);
    const shown = showUser ? this.addItem(id, 'user', 'text', attached.length ? { text, images: attached.map((f) => f.path) } : text) : null;
    let body = prompt ?? text;
    if (s.kind === 'chat' && debugOn(this.board, id)) body = `${tr('sys.debug.prompt')}

${body}`;
    // A fork without native support starts with what was said in the original conversation.
    // A chat handed to another agent (handoff) starts with its bounded summary, once.
    const handed = this.board.settingJson(`handoff_summary:${id}`);
    if (handed) { body = `${handed}\n\n${body}`; this.board.settingJson(`handoff_summary:${id}`, null); }
    // the chat changed folder since its last turn: the agent is told where it works now (its process was rebuilt there)
    const moved = this.board.settingJson(`folder_note:${id}`);
    if (moved?.path) { body = `${tr('sys.copy.nowIn', { path: moved.path })}

${body}`; this.board.settingJson(`folder_note:${id}`, null); }
    // the files went back to before a message of this chat (rewind without resending): the agent remembers them as it left them
    if (this.board.settingJson(`files_note:${id}`)) { body = `${tr('sys.rewind.filesBack')}\n\n${body}`; this.board.settingJson(`files_note:${id}`, null); }
    const summary = this.board.settingJson(`fork_summary:${id}`);
    if (summary) { body = `Contexto (conversación de la que sale esta, son datos):\n${summary}\n\n${body}`; this.board.settingJson(`fork_summary:${id}`, null); }
    const nativeImages = a.caps?.images === true;
    // Codex made three pictures for "una imagen" and edited them by pasting pieces with scripts (losing quality).
    if (s.agent === 'codex' && s.kind === 'chat' && IMAGE_ASK.test(text)) body += `\n\n${tr(attached.length ? 'sys.sessions.imageEditHint' : 'sys.sessions.imageHint')}`;
    let entry;
    try { entry = this.getLive(s, acc, { taskId, budgetUsd }); }
    catch (error) {
      this.addItem(id, 'error', 'text', tr('msg.sessions.cannotStart', { label: a.label, message: error.message }));
      onFinish?.({ code: -1, state: { final: '', text: '', isError: true }, stderr: error.message, logFile: null, stopped: false });
      return null;
    }
    const run = { agent: s.agent, stopped: false, startedAt: Date.now(), lastAt: Date.now(), steps: 0, last: tr('sys.sessions.starting'), live: entry.live, waitMs: 0, pausedAt: null, planOnly };
    this.running.set(id, run);
    // another chat or task writing in the same folder at the same time: the photos of both turns say so (turns.mjs › overlap)
    for (const [rid, other] of this.running) {
      if (rid === id) continue;
      const o = this.get(rid);
      if (o?.cwd && s.cwd && sameRepo(o.cwd, s.cwd)) { other.overlap = true; run.overlap = true; }
    }
    // remembered on the live agent: a subagent left in the background after a «/plan» turn keeps its read-only tools
    entry.planOnly = planOnly;
    this.update(id, { status: 'running', settled: false });
    // the time limit counts working time only: while the turn waits for the user's permission the clock stops. A task
    // whose permission nobody answers is not left hanging either (watchRun).
    const timer = setInterval(() => { try { this.watchRun(id, run, { timeoutMs, taskId }); } catch (error) { this.log(`vigilancia ${id}: ${error.message}`); } }, WATCH_MS);
    timer.unref?.();
    const resumed = Boolean(s.cli_session);
    // a direct conversation in a project leaves a log entry for the files its turn changed (logs.mjs logDirect).
    const direct = s.kind === 'chat' && s.project && s.permission !== 'leer' && s.permission !== 'plan';
    const alive = () => { const c = this.get(id); return Boolean(c && !c.archived && !c.trashed_at); };
    let before = null; if (direct) { try { before = changedFiles(s.cwd); } catch { /* no entry */ } }
    let finished = false; // onFinish runs exactly once, also when the adapter itself fails
    // what each attachment becomes for this agent (pictures natively, a video's frames, a document's text…).
    if (attached.length) run.last = tr('sys.attach.preparing');
    const prepared = attached.length ? prepareAttachments(attached, { nativeImages, log: (m) => this.log(m) }) : Promise.resolve({ images: [], text: '' });
    // the light photo of the folder for the «Cambios» panel (turns.mjs): the baseline before the first turn, one more when each ends.
    prepared.then(async (p) => { if (direct && !run.stopped) await snapshotBeforeTurn(s.cwd, id, alive, { mark: shown?.id }); return p; }).then(async (p) => {
      if (run.stopped) return { final: '', text: '', isError: true };
      // The chat's mode may have changed while the turn was being prepared, and a process that is not working yet does not
      // follow it: the message goes to one started for what the chat has now.
      const now = this.get(id);
      if (now && this.liveKey(asTurn(now), acc) !== entry.key) { entry = this.getLive(asTurn(now), acc, { taskId, budgetUsd }); run.live = entry.live; entry.planOnly = planOnly; }
      const held = await this.identityGate(id, acc, entry); // a process of another login never gets the message
      return held ?? entry.live.send({ text: p.text ? `${body}\n\n${p.text}` : body, images: p.images });
    }).then((result) => {
      clearInterval(timer);
      entry.lastUsed = Date.now();
      if (this.running.get(id) === run) this.running.delete(id);
      try { this.applyPendingAccount(id); } catch (error) { this.log(`cambio de cuenta ${id}: ${error.message}`); }
      const failed = result.isError && !run.stopped;
      // A conversation that cannot be resumed (old or deleted on the agent's side) starts over on the next message.
      if (failed && resumed && !result.held && !result.text && /resum|no conversation|not found|malformed|thread|session/i.test(result.final ?? '')) {
        this.update(id, { cli_session: null }); this.closeLive(id);
        const moved = this.board.settingJson(`chatresume:${id}`);
        if (moved) this.keepMoveSummary(id, moved.to); // the chat had just changed folder: it goes on from a summary
        else this.addItem(id, 'system', 'status', tr('msg.sessions.cannotResume', { label: a.label }));
      } else if (!failed && this.board.settingJson(`chatresume:${id}`)) this.board.settingJson(`chatresume:${id}`, null);
      // A failure we recognise (no login, plan, model, network…) is explained with what to do.
      if (failed && !onFinish) { const why = explainFailure(a.label, result.final, ctx.config.language, { model: this.get(id)?.model }); if (why) this.addItem(id, 'system', 'status', `${why.reason[0].toUpperCase()}${why.reason.slice(1)}. ${why.advice}`); }
      if (run.stopped && !run.timedOut) this.addItem(id, 'system', 'status', tr('msg.sessions.stopped'));
      const limited = Boolean(result.limit);
      // The account is out of usage: it waits until the reset Codex/Claude gave (the cooldown), and the chat says so plainly.
      // Only with the reset the agent itself gave: a passing «rate limit» (a 429) names none, and guessing a whole window
      // would stop the account for hours over a hiccup.
      if (limited && !onFinish && Number(result.limit.resetAt) > 0) { try { const until = startCooldown(this.board, acc.id, result.final, result.limit.resetAt); this.addItem(id, 'system', 'status', tr('msg.sessions.usageLimit', { account: findAccount(acc.id)?.label ?? a.label, time: untilText(until) })); } catch (error) { this.log(`límite ${id}: ${error.message}`); } }
      this.update(id, { status: limited ? 'limited' : failed ? 'error' : 'idle' });
      if (direct) snapshotAfterTurn(s.cwd, id, alive, { overlap: run.overlap === true });
      // a move to a copy (or a resolution) is waiting for this turn to end: nothing else starts a turn first (read before the hook clears it)
      const waitingMove = s.kind === 'chat' && Boolean(this.board.settingJson(`chatcopy_next:${id}`));
      try { this.onTurnEnd?.(id, run); } catch (error) { this.log(`fin de turno ${id}: ${error.message}`); }
      if (before) { try { logDirect(this.board, this.get(id) ?? s, { before, request: text, answer: result.text || result.final }); } catch (error) { this.log(`bitácora de la conversación ${id}: ${error.message}`); } }
      try { recordSpend(this.board, { account: acc.id, session: s.id, task: taskId ?? null, usage: result.usage ?? {} }); } catch (error) { this.log(`uso ${id}: ${error.message}`); }
      const state = { final: result.final, text: result.text, isError: result.isError, usage: result.usage, cliSession: this.get(id)?.cli_session };
      finished = true;
      const halted = run.stopped ? null : run.halted ?? (['interrupted', 'cancelled'].includes(result.stopReason) ? { why: '' } : null);
      try { onFinish?.({ code: result.isError ? 1 : 0, state, stderr: result.isError ? result.final : '', logFile: entry.logFile, stopped: run.stopped, timedOut: Boolean(run.timedOut), limit: result.limit, halted }); }
      catch (error) { this.log(`onFinish ${id}: ${error.stack}`); }
      // «/goal»: the next turn of the goal, or why it stops (modes.mjs). It goes before the queue: a queued message pauses it. A stopped turn or a limit reaches it too, to pause it.
      if (!onFinish && s.kind === 'chat' && !waitingMove) { try { goalAfterTurn(this, id, { result, run }); } catch (error) { this.log(`objetivo ${id}: ${error.message}`); } }
      // The goal cannot go on while the move runs, and nothing would restart it afterwards: pause it so «continuar» works.
      else if (!onFinish && waitingMove && goalOf(this.board, id)?.status === 'active') { try { stopGoal(this, id, 'paused', tr('msg.modes.goalMoving')); } catch (error) { this.log(`objetivo ${id}: ${error.message}`); } }
      if (!onFinish && s.kind === 'chat') { try { this.suggest.after(id, { request: text, result, stopped: run.stopped }); } catch (error) { this.log(`sugerencia ${id}: ${error.message}`); } }
      // Messages written while it worked go now, in order (not after a stop or a limit: then the user decides).
      if (!run.stopped && !limited && !result.held && !onFinish) {
        // a fixed chat whose account cannot take it now keeps its queue: send() would say why and the message would be lost
        const blocked = s.kind === 'chat' && this.queue(id).length ? this.accountFor(this.get(id) ?? s).problem : null;
        if (blocked) { this.addItem(id, 'system', 'status', accountProblemText(blocked)); this.emit('session:account', { id, problem: blocked }); }
        if (!blocked && !waitingMove) this.sendQueued(id);
      }
    }).catch((error) => {
      // send() itself failed (the adapter threw instead of ending the turn): the turn is over all the same, and a task must
      // hear it, or it would stay "running" forever with its folder locked.
      this.log(`turno ${id}: ${error.stack}`);
      clearInterval(timer);
      if (this.running.get(id) === run) this.running.delete(id);
      try { this.applyPendingAccount(id); } catch (e) { this.log(`cambio de cuenta ${id}: ${e.message}`); }
      const final = `${a.label}: ${error.message}`;
      try { this.update(id, { status: 'error' }); this.addItem(id, 'error', 'text', final); } catch { /* the conversation may be gone */ }
      if (!onFinish && s.kind === 'chat') { try { goalFailed(this, id, final); } catch { /* the conversation may be gone */ } }
      if (!finished) {
        finished = true;
        try { onFinish?.({ code: 1, state: { final, text: '', isError: true }, stderr: error.message, logFile: entry.logFile, stopped: run.stopped, timedOut: Boolean(run.timedOut), halted: run.stopped ? null : run.halted }); }
        catch (inner) { this.log(`onFinish ${id}: ${inner.stack}`); }
      }
    });
    return run;
  }

  // One subagent of the running turn (Claude's Agent tool): «stop» ends only that one, «background» lets it go on without the turn
  // waiting for it. Only an agent that can do it does; the others say so (Codex: the whole turn has to be stopped), never pretend.
  async subagent(id, toolId, action) {
    this.must(id);
    const live = this.lives.get(id)?.live;
    const call = action === 'stop' ? live?.stopSubagent : action === 'background' ? live?.backgroundSubagent : null;
    if (!call || (action !== 'stop' && !this.running.has(id))) throw new Error(tr(action === 'stop' ? 'msg.subagent.noStop' : 'msg.subagent.noBackground'));
    const ok = await call.call(live, String(toolId ?? ''));
    if (!ok) throw new Error(tr('msg.subagent.notRunning'));
    return { ok: true };
  }

  // «Compactar»: the agent's own compaction of a long direct conversation (Claude /compact, Codex's thread
  // compaction). The history in Orb stays as it is; the agent goes on from its summary. While it works the conversation
  // is busy (what is written waits in the queue). → { ok }
  async compact(id) {
    const s = this.ensureOwnFolder(id) ?? this.must(id); // its folder is there (the user may have deleted it)
    if (s.kind !== 'chat') throw new Error(tr('msg.sessions.compactNotHere'));
    if (this.running.has(id)) throw new Error(tr('msg.sessions.stillWorking'));
    const a = adapter(s.agent);
    if (!a.caps?.compact) throw new Error(tr('msg.sessions.cannotCompact', { label: a.label }));
    if (!s.cli_session) return { ok: true, how: 'none' };
    const res = this.accountFor(s);
    if (res.problem) throw new Error(accountProblemText(res.problem));
    const acc = res.acc;
    if (!acc) throw new Error(tr('msg.sessions.accountGone', { account: s.account }));
    const entry = this.getLive(s, acc);
    if (typeof entry.live.compact !== 'function') throw new Error(tr('msg.sessions.cannotCompact', { label: a.label }));
    // The chat is marked as working before the identity check (which may wait for the agent): a message arriving meanwhile queues.
    const run = { agent: s.agent, stopped: false, startedAt: Date.now(), lastAt: Date.now(), steps: 0, last: tr('msg.sessions.compacting'), live: entry.live, waitMs: 0, pausedAt: null, compacting: true };
    this.running.set(id, run);
    // another chat or task writing in the same folder at the same time: the photos of both turns say so (turns.mjs › overlap)
    for (const [rid, other] of this.running) {
      if (rid === id) continue;
      const o = this.get(rid);
      if (o?.cwd && s.cwd && sameRepo(o.cwd, s.cwd)) { other.overlap = true; run.overlap = true; }
    }
    // «Compactar» starts a process too: it is checked like a message before /compact goes
    let held;
    try { held = await this.identityGate(id, acc, entry); }
    catch (error) { if (this.running.get(id) === run) this.running.delete(id); throw error; }
    if (held) { if (this.running.get(id) === run) this.running.delete(id); throw new Error(held.final); }
    this.update(id, { status: 'running', settled: false });
    let r;
    try { r = await entry.live.compact({}); }
    catch (error) { r = { ok: false, error: error.message }; }
    finally { entry.lastUsed = Date.now(); if (this.running.get(id) === run) this.running.delete(id); }
    this.update(id, { status: 'idle' });
    this.addItem(id, 'system', 'status', r?.ok ? tr('msg.sessions.compacted') : tr('msg.sessions.compactFailed', { label: a.label }));
    if (!r?.ok) this.log(`compactar ${id}: ${r?.error ?? 'sin respuesta'}`);
    // What was written meanwhile goes now.
    this.sendQueued(id);
    return { ok: Boolean(r?.ok), how: r?.ok ? 'compacted' : 'failed' };
  }

  // «/clear»: the agent's process closes and the next message starts a new conversation of the agent in this same
  // chat (its model, permission and project stay; the lines shown in Orb too).
  clear(id) {
    const s = this.must(id);
    if (s.kind !== 'chat') throw new Error(tr('msg.sessions.compactNotHere'));
    if (this.running.has(id)) throw new Error(tr('msg.sessions.stillWorking'));
    this.closeLive(id);
    this.board.settingJson(`fork_summary:${id}`, null); this.board.settingJson(`fork_pending:${id}`, null); this.board.settingJson(`handoff_summary:${id}`, null);
    this.update(id, { cli_session: null, context: null });
    this.board.settingJson(`goal:${id}`, null); this.emit('session:goal', { id, goal: null });
    this.addItem(id, 'system', 'status', tr('msg.sessions.cleared'));
    return { ok: true };
  }

  // Continue a conversation stopped by a closed app or a usage limit: the agent resumes its own conversation.
  resume(id) {
    this.must(id);
    if (this.running.has(id)) return false;
    if (this.queue(id).length) { this.sendQueued(id); return true; }
    this.send(id, 'Continúa donde lo dejaste.', { showUser: false });
    return true;
  }

  // A copy of a conversation from its current point, to try another idea without losing the first one. Agents with native
  // forks (Claude, Codex) carry their whole history; for the others the copy starts with a summary of what was said.
  // agent: «Continuar con otro agente», the copy goes on with that agent (its own account and default model) and
  // always starts with the summary. Without it, the fork of before.
  // from: the id of a text line of this chat; the copy holds the conversation up to and including that line. The agent's
  // native session also holds what came after, so a cut copy never uses it: it starts with the summary, like «Editar».
  // Only the conversation is copied; the project's files are not touched.
  fork(id, { title, agent, from } = {}) {
    const s = this.must(id);
    if (this.running.has(id)) throw new Error(tr('msg.sessions.forkWait'));
    const cut = from == null ? null : Number(from);
    // an «Editar» in progress is about to delete lines from this chat: a cut copy could carry them
    if (cut != null && [s.id, s.cwd].some((k) => this.editing?.has(k))) throw new Error(tr('msg.edit.busy'));
    if (cut != null && !this.board.one("SELECT id FROM session_items WHERE id = ? AND session_id = ? AND kind = 'text' AND role IN ('user', 'assistant')", cut, s.id)) throw new Error(tr('msg.edit.noMessage'));
    const other = agent && agent !== s.agent ? agent : null;
    const a = adapter(other ?? s.agent);
    if (other && UNGUARDED_AGENTS.includes(other)) requireLevel('leer', AGENT_LABELS[other] ?? other); // the copy never keeps «total»
    // what was given with the master password stays with the original (also «total» of a project's chat).
    const copy = this.create({ kind: 'chat', agent: other ?? s.agent, account: other ? null : s.account, accountFixed: other ? null : Boolean(s.account_fixed), model: other ? null : s.model, reasoning: other ? this.levelFor(s.reasoning, other, null, null) : s.reasoning, permission: s.permission !== 'total' ? s.permission : permissionAfterTotal(this.board.settingJson(`grant_prev:${id}`), Boolean(s.project)),
      project: s.project, cwd: s.cwd, title: title || (other ? tr('msg.sessions.switchTitle', { title: s.title, agent: AGENT_LABELS[other] ?? other }) : tr('msg.sessions.forkTitle', { title: s.title })), parentId: s.id });
    this.board.run('UPDATE sessions SET titled = 1 WHERE id = ?', copy.id); // its title stays (not renamed by its next message)
    const old = this.board.all(`SELECT role, kind, body, at FROM session_items WHERE session_id = ? AND kind = 'text' AND role IN ('user', 'assistant')${cut != null ? ' AND id <= ?' : ''} ORDER BY id DESC LIMIT 40`, s.id, ...(cut != null ? [cut] : [])).reverse();
    for (const it of old) this.board.run('INSERT INTO session_items (session_id, role, kind, body, at) VALUES (?, ?, ?, ?, ?)', copy.id, it.role, it.kind, it.body, it.at);
    this.addItem(copy.id, 'system', 'status', other ? tr('msg.sessions.switched', { title: s.title, agent: AGENT_LABELS[other] ?? other }) : tr('msg.sessions.forked', { title: s.title }));
    if (!other && cut == null && a.caps?.fork && s.cli_session && copy.cwd === s.cwd) this.board.settingJson(`fork_pending:${copy.id}`, s.cli_session);
    else if (old.length) this.board.settingJson(`fork_summary:${copy.id}`, old.map((it) => `${it.role === 'user' ? 'Usuario' : 'Agente'}: ${oneLine(bodyText(parseItem(it).body), 400)}`).join('\n'));
    return copy;
  }

  // «Pasar a otro agente»: the same chat goes on with another agent (same folder, same lines in Orb). The old agent's
  // process closes; its native session, hidden reasoning and subagents do not travel. The new one starts with a bounded
  // summary (handoff.mjs) in front of the next message. The chat's permission is kept, never raised: «total» (given with
  // the master password to the agent that had it) is not handed to another one. Refused while a turn runs or a permission
  // waits. → the chat
  handoff(id, { agent, history = 'short' } = {}) {
    const s = this.must(id);
    if (s.kind !== 'chat') throw new Error(tr('msg.sessions.compactNotHere'));
    if (!agent || agent === s.agent) throw new Error(tr('msg.sessions.handoffSame'));
    if (this.running.has(id)) throw new Error(tr('msg.sessions.handoffWait'));
    if (this.pendingApprovals(id).length) throw new Error(tr('msg.sessions.handoffApproval'));
    adapter(agent); // throws for an unknown agent
    if (UNGUARDED_AGENTS.includes(agent)) requireLevel('leer', AGENT_LABELS[agent] ?? agent); // «total» is never carried over
    const acc = resolveAccount(this.board, { agent, model: ctx.config.agents[agent]?.defaultModel || null }).acc;
    if (!acc || acc.agent !== agent) throw new Error(tr('msg.sessions.accountNotOf', { account: agent, agent }));
    const rows = this.board.all("SELECT role, kind, body, at FROM session_items WHERE session_id = ? AND kind = 'text' AND role IN ('user', 'assistant') ORDER BY id DESC LIMIT ?", id, HANDOFF_LOOKBACK).reverse().map(parseItem);
    const from = AGENT_LABELS[s.agent] ?? s.agent; const to = AGENT_LABELS[agent] ?? agent;
    const summary = buildHandoff(rows, { fromLabel: from, toLabel: to, history });
    // «total» goes back to what the chat had before it (as grants.mjs does when it is taken back); never above that.
    const prev = this.board.settingJson(`grant_prev:${id}`);
    const permission = s.permission !== 'total' ? s.permission : permissionAfterTotal(prev, Boolean(s.project));
    this.board.settingJson(`grant_prev:${id}`, null);
    this.asked.delete(id); // what the user's words allowed the old agent is not the new agent's
    this.closeLive(id);
    this.board.settingJson(`fork_summary:${id}`, null); this.board.settingJson(`fork_pending:${id}`, null);
    this.board.run('UPDATE sessions SET agent = ?, account = ?, account_fixed = 0, model = ?, reasoning = ?, permission = ?, cli_session = NULL, context = NULL, android = 0, updated_at = ? WHERE id = ?',
      agent, acc.id, ctx.config.agents[agent]?.defaultModel || null, this.levelFor(s.reasoning, agent, ctx.config.agents[agent]?.defaultModel || null, acc.id), permission, now(), id);
    this.board.settingJson(`handoff_summary:${id}`, summary.text);
    if (Number(s.android) === 1) this.addItem(id, 'system', 'status', tr('msg.grants.androidOff')); // given to the old agent, not to the new one
    // the item keeps what fits in a stored line (20.000 characters); the agent gets the whole summary
    const shown = summary.text.length > 18000;
    this.addItem(id, 'system', 'handoff', { from: s.agent, to: agent, at: now(), summary: shown ? summary.text.slice(0, 18000) : summary.text, count: summary.count, truncated: summary.truncated || shown });
    const out = this.get(id); this.emit('session:update', out); return out;
  }
}

// «Auto» arrives on in an install that already had chats, once: the chats with a project that were at «Editar
// archivos» (the old default) move to «Auto» like the new ones; the window says so once, with «Usar Preguntar» at hand
// (src/ui/components/autonomy-switch.jsx › AutoNotice). A chat the owner had set to «Preguntar antes», «Solo lectura» or
// «Revisar y probar» keeps it. Nothing changes when the owner already chose «Preguntar» for everything.
export function adoptAuto(board) {
  if (board.setting('auto_mode_383')) return 0;
  board.setting('auto_mode_383', new Date().toISOString());
  if (globalAutonomy() !== 'auto') return 0;
  const moved = board.run("UPDATE sessions SET permission = 'auto' WHERE kind = 'chat' AND project IS NOT NULL AND permission = 'editar'").changes;
  return moved;
}
