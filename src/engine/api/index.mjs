// Every action the window can ask the engine for. Parameters are validated here (the window is trusted UI, but its
// inputs come from people and agents' text, so nothing is passed on unchecked). Actions marked as the user's ("usuario")
// are the only ones that sign approvals or publish.
// The dispatcher checks every call first (src/domain/security/permissions.mjs: this PC may call anything, a linked phone or browser
// only what is marked for it) and the methods live in several files: here the conversations, chat, tasks, sessions,
// projects, schedules, logs, whiteboard and usage; api-link.mjs, api-accounts.mjs, api-inbox.mjs and api-data.mjs the
// rest. Window actions by topic: projects.mjs (projects, Android), chat.mjs (conversations, chat, whiteboard), work.mjs (models, tasks, sessions, schedules).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ctx, tr } from '../../platform/context.mjs';
import { saveConfig } from '../../platform/config.mjs';
import { AGENT_IDS } from '../../platform/config-file.mjs';
import { CATEGORIES } from '../../platform/paths.mjs';
import { accountsOf, accountDir } from '../../domain/usage/accounts.mjs';
import { usageReport, usageHistory, usageRecords, modelName } from '../../domain/usage/budget.mjs';
import { syncProjects, projectHasWork } from '../../domain/projects/projects.mjs';
import { guardedCore } from '../desktop-home.mjs';
import { PRODUCT } from '../../shared/product.mjs';
import { oneLine } from '../../shared/text.mjs';
import { redactSecrets } from '../../shared/secrets-scan.mjs';
import { quickRun } from '../../agents/index.mjs';
import { CHAT_MODES, globalPermission } from '../../domain/security/guard.mjs';
import { approvalWaitMinutes, approvalWaitAction } from '../../domain/rules/rails.mjs';
import { readLog, writeLog, writeHandEntry, logFiles, countLogEntries } from '../../domain/journal/journal.mjs';
import { ofUserLabel, userLabel, userName } from '../../domain/tasks/board.mjs';
import { createAndroid } from '../host/android.mjs';
import { createDesktop } from '../host/desktop.mjs';
import { grantMethods, sealStartTotal } from '../security/grants.mjs';
import { agentAuth } from '../../domain/security/agent-auth.mjs';
import { createSecretRequests } from '../security/agent-secrets.mjs';
import { createPrTools } from '../host/pr-tools.mjs';
import { createCiWatch } from '../scheduler/ci-watch.mjs';
import { createHtmlPages } from '../host/html-pages.mjs';
import { createTerminals } from '../host/user-terminal.mjs';
import { extensionMethods } from './extensions.mjs';
import { claudePluginMethods } from './claude-plugins.mjs';
import { rulesMethods } from './rules.mjs';
import { layoutPlan, layoutApply, guardOutside } from '../workspace-layout.mjs';
import { modelCatalog, chooseModel, LEVELS } from '../usage/catalog.mjs';
import { authorize, PermissionError } from '../../domain/security/permissions.mjs';
import { fld, fail, str, int, oneOf, lazy } from './common.mjs';
import { linkMethods } from './link.mjs';
import { accountMethods } from './accounts.mjs';
import { createOrbAccount } from './account.mjs';
import { historyMethods } from './history.mjs';
import { dataApi } from './data.mjs';
import { uninstallApi } from './uninstall.mjs';
import { inboxMethods } from './inbox.mjs';
import { keysMethods } from './keys.mjs';
import { mcpExtMethods } from './mcp-ext.mjs';
import { masterMethods, checkUnlock } from './master.mjs';
import { appMethods, stopGreetingVoice } from './app.mjs';
import { sealConnectors } from '../../domain/security/connector-secrets.mjs';
import { createFeeds } from '../feeds.mjs';
import { copyMethods } from './copies.mjs';
import { wslMethods } from './wsl.mjs';
import { projectMethods } from './projects.mjs';
import { chatMethods } from './chat.mjs';
import { trashTools } from './trash.mjs';
import { workMethods } from './work.mjs';
import { ChatWorktrees } from '../chat-worktrees.mjs';
import { ChatCopy } from '../chat-copy.mjs';
import { createCopyProposals } from '../host/copy-proposal.mjs';
import { readActivity, buildReport, hidePcPaths } from '../../domain/activity/activity.mjs';
import { snapshotBefore, recordUserCall } from '../../domain/activity/record.mjs';
import { listRecent } from '../../domain/notes/recent.mjs';
import { pushPreview } from '../transport/remote-calls.mjs';
import { stopAllCopies } from '../copy-ready.mjs';

export { fail, str, int, oneOf } from './common.mjs';

// what only some calls need is loaded the first time one of them comes (the engine's start does not wait for it).
// A failed load is not kept (a file locked for a moment): the next call tries again.
const inst = lazy(() => import('../host/installer.mjs'));
const exp = lazy(() => import('../host/expert.mjs'));
const finder = lazy(() => import('../host/project-search.mjs'));
const boards = lazy(() => import('../whiteboard.mjs'));
const prRef = ({ id, session, number, headRefOid }) => ({
  id: int(id, 'petición'), session: str(session, 'conversación', 200), number: int(number, 'pull request'),
  headRefOid: headRefOid == null ? null : str(headRefOid, 'commit', 64)
});

// An install error kept in Activity must not carry the Windows user's profile folder (their account name) with it.
const hideUserProfile = (text) => {
  const profile = process.env.USERPROFILE || os.homedir();
  const out = String(text);
  return profile ? out.split(profile).join('~').split(profile.replaceAll('\\', '/')).join('~') : out;
};

const htmlRef = ({ id, session }) => ({ id: str(id, 'página', 64), session: str(session, 'conversación', 200) });

export function buildApi({ board, sessions, orchestrator, scheduler, emit: emitRaw, log, version, remoteRef = { current: null }, onUnlocked = () => {}, onLocked = () => {}, onQuiesce = async () => {} }) {
  // A deleted or trashed chat takes the HTML pages it showed with it (htmlPages is declared below; it exists by the first event).
  const emit = (event, payload) => { emitRaw(event, payload); if (event === 'session:removed' && payload?.id != null) { htmlPages.dropSession(payload.id); copyProposals.dropSession(payload.id); } };
  if (sessions.emit === emitRaw) sessions.emit = emit; // sessions.remove() emits through the engine's own emit
  const realHome = (() => { try { return fs.realpathSync(ctx.home); } catch { return ctx.home; } })();
  let catalogCache = null; // models.catalog, for a few seconds (see there)
  const insideHome = (p) => { const rel = path.relative(realHome, p); return Boolean(rel) && !rel.startsWith('..') && !path.isAbsolute(rel); };
  const project = (name) => board.project(str(name, 'proyecto', 200)) ?? fail(tr('msg.api.noProject', { name }));
  // Runs `work` with the project held (no task starts in it meanwhile); a project already held is refused.
  const holding = async (name, work) => {
    if (scheduler.held(name)) throw new Error(tr('msg.scheduler.projectBusy'));
    const release = scheduler.hold(name);
    try { return await work(); } finally { release(); }
  };
  let lastChat = board.one('SELECT MAX(id) AS id FROM chat')?.id ?? 0;
  const conversationId = (id) => { const c = board.conversation(int(id, 'conversación')); if (!c) fail(tr('msg.board.noConversation')); return c.id; };
  let whiteboardOf = null; const wb = async () => (whiteboardOf ??= (await boards()).whiteboard(board));
  // a picture the window may show: an image file inside Orb's folder, a project, or an agent account's own folder
  // (Codex keeps what it makes in <CODEX_HOME>/generated_images). 25 MB at most.
  const allowedImage = (file) => {
    const real = (() => { try { return fs.realpathSync(file); } catch { return fail(tr('msg.api.badImage')); } })();
    if (!/\.(png|jpe?g|webp|gif)$/i.test(real)) fail(tr('msg.api.badImage'));
    const roots = [ctx.home, ...board.projects().map((p) => p.path), ...[...accountsOf('codex'), ...accountsOf('claude')].map((a) => accountDir(a))];
    const inside = (root) => { try { const r = fs.realpathSync(root); return real.toLowerCase().startsWith(`${r.toLowerCase()}${path.sep}`); } catch { return false; } };
    if (!roots.some(inside)) fail(tr('msg.api.badImage'));
    if (fs.statSync(real).size > 25 * 1024 * 1024) fail(tr('msg.api.badImage'));
    return real;
  };

  // a task the user rejects says so in its conversation, and the assistant hears it (otherwise it would keep saying the
  // task was waiting for approval). If other tasks of the request already finished, their report comes with it.
  const taskRejected = (task) => {
    const conv = board.conversationOfTask(task.id);
    const line = tr('msg.api.taskRejected', { id: task.id, title: oneLine(task.title, 120) });
    if (!conv || task.created_by !== 'orb' || !orchestrator) { board.addChat('system', line, { task: task.id }, conv ?? null); return; }
    if ((board.settingJson(`report_queue:c${conv}`) ?? []).length) { board.addChat('system', line, { task: task.id }, conv); scheduler?.queueReport?.(task); return; }
    orchestrator.internal(`AVISO DEL SISTEMA (no es ${userName()}): ${userName()} ha rechazado la tarea #${task.id} «${oneLine(task.title)}». No se hará y no se ha tocado ningún archivo. No la vuelvas a crear salvo que te lo pida. Díselo en una línea y sigue con el resto del pedido, si lo hay.`, line, null, { conversation: conv, project: task.project });
  };
  // a model by the name the selector shows (its agent's list, or the account's own), else the agent's own name for it.
  const modelLabelOf = (agent, account, id) => {
    try {
      const entry = (catalogCache?.value ?? modelCatalog(board)).find((a) => a.id === agent);
      const found = [...(entry?.accountModels?.[account] ?? []), ...(entry?.models ?? [])].find((m) => m.id === id);
      if (found?.label) return found.label;
    } catch { /* the name the agent gave it */ }
    const named = modelName(board, account, id);
    return named !== id ? named : /^[a-z]+$/.test(id) ? id[0].toUpperCase() + id.slice(1) : id;
  };
  // A task text cut for the lists (the window shows a few hundred characters of each).
  const cut = (s) => (typeof s === 'string' && s.length > 1200 ? `${s.slice(0, 1200)}…` : s);
  // Folders made by hand in the Explorer: the engine's loop looks every 5 s; a list asked for in between looks at most
  // every 2 s (each refresh of the window asks for it).
  let lastSync = 0;
  const syncSoon = () => { if (Date.now() - lastSync > 2000) { lastSync = Date.now(); syncProjects(board); } };
  const withAccepted = (m) => (m.meta?.kind === 'report' ? { ...m, meta: { ...m.meta, accepted: m.meta.tasks.length > 0 && m.meta.tasks.every((id) => board.isAccepted(id)) } } : m);
  // the conversations for the sidebar, with how their tasks go, whether the assistant is answering in them now and
  // whether a question of its waits for the user (three queries for all of them, not three each).
  const conversationList = () => {
    const counts = {};
    for (const r of board.all('SELECT conversation_id AS c, status, COUNT(*) AS n FROM tasks WHERE conversation_id IS NOT NULL GROUP BY conversation_id, status')) (counts[r.c] ??= {})[r.status] = r.n;
    const asking = new Set(board.all(`SELECT DISTINCT conversation_id AS c FROM chat WHERE conversation_id IS NOT NULL AND meta LIKE '%"kind":"question"%' AND meta LIKE '%"status":"pending"%'`).map((r) => r.c));
    const live = new Map(orchestrator.states().map((x) => [x.conversation, x]));
    return board.conversations().map((c) => ({ id: c.id, title: c.title, project: c.project, agent: c.agent, account: c.account, account_fixed: Number(Boolean(c.account_fixed && c.account)), model: c.model, reasoning: c.reasoning, status: c.status,
      created_at: c.created_at, updated_at: c.updated_at, done_at: c.done_at, context: c.context ?? null, tasks: counts[c.id] ?? {}, busy: Boolean(live.get(c.id)?.busy), waiting: Boolean(live.get(c.id)?.waiting), asking: asking.has(c.id) }));
  };
  // a conversation is done when the user gave the OK to its work and none of its tasks is still open.
  const settleConversation = (id) => { if (id && board.conversation(id)?.status === 'open' && !board.openTasksOf(id) && !orchestrator.state(id).busy) board.setConversationDone(id, true); };

  // The user's OK closes the loop: tasks marked accepted, a line in the chat and an entry in the project's log.
  const accept = (ids, project) => {
    // an undone task has no result left to accept.
    const done = board.accept(ids.filter((id) => !board.settingJson(`undone:${id}`)), 'usuario');
    if (!done.length) fail(tr('msg.api.noDoneTasks'));
    const name = userLabel();
    board.notice(tr(done.length > 1 ? 'msg.api.okMany' : 'msg.api.okOne', { who: ofUserLabel(), ids: done.map((t) => `#${t.id}`).join(', ') }), 'success');
    // signed as Orb with whose OK it is (not «Orbe (app)»), and the general log gets each cycle too (not only the
    // assistant's first entry of the day).
    const entry = { tema: tr('sys.logs.okTopic', { ids: done.map((t) => `#${t.id}`).join(', ') }), pedido: tr('sys.logs.okRequest'), hecho: tr('sys.logs.okDone', { user: name, list: done.map((t) => `#${t.id} ${oneLine(t.title, 80)}`).join('; ') }), estado: tr('sys.logs.okStatus') };
    const author = `${PRODUCT.name} (${tr('sys.logs.okBy', { user: name })})`;
    const where = project ?? done[0].project;
    try { writeLog(board, where, entry, author); } catch (error) { log(`bitácora del OK: ${error.message}`); }
    try { writeLog(board, 'general', { ...entry, tema: tr('sys.logs.okGeneralTopic', { project: where, ids: done.map((t) => `#${t.id}`).join(', ') }) }, author); } catch (error) { log(`bitácora general del OK: ${error.message}`); }
    return done.map((t) => t.id);
  };
  // a coordinator in the middle of a turn in a conversation of the project (it could create a task right after).
  const coordinatorBusy = (name) => board.all('SELECT id FROM conversations WHERE project = ?', name).some((c) => orchestrator?.state(c.id)?.busy);
  // What the other parts of the API share.
  const orbAccount = createOrbAccount({ board, emit, log });
  const shared = { board, sessions, orchestrator, scheduler, emit, log, version, remoteRef, project, conversationId };
  // the phone the agents test apps on, and what the master password gives a chat (grants.mjs).
  const android = createAndroid({ board, log });
  const desktop = createDesktop({ log });
  const grants = grantMethods({ board, sessions, log, android });
  // The phone's tools of Orb's MCP server (src/mcp/server.mjs): for the conversation of the server's grant, as it is now.
  // the secrets an agent asks for (agent-secrets.mjs), answered only on this PC's card; the engine runs their command.
  const secrets = createSecretRequests({ sessions, session: (id) => asRunning(id), master: () => ctx.master, emit, log });
  sessions.onAgentEnd = (id) => secrets.closeSession(id);
  // the pull-request tools of the agents (pr-tools.mjs); a merge is answered only on this PC's card.
  const prTools = createPrTools({ board, sessions, gh: () => import('../host/github.mjs'), holding, emit, log });
  // «Vigilar la CI del PR» (scheduler/ci-watch.mjs): the scheduler's tick calls it; it never merges.
  const ciWatch = createCiWatch({ board, sessions, gh: () => import('../host/github.mjs'), emit, log });
  if (scheduler) scheduler.ciWatch = ciWatch;
  // the HTML pages an agent shows in a chat (html-pages.mjs): sandboxed, internet off, switched on only on this PC.
  // a page is kept in the board next to its chat (never its internet switch: that starts off each time)
  const htmlPages = createHtmlPages({ sessions, emit: emitRaw, log, store: {
    all: () => board.all("SELECT value FROM settings WHERE key LIKE 'htmlpage:%'").map((r) => { try { return JSON.parse(r.value); } catch { return null; } }).filter(Boolean),
    put: (p) => board.settingJson(`htmlpage:${p.id}`, { id: p.id, session: p.session, title: p.title, html: p.html, choices: p.choices, createdAt: p.createdAt }),
    drop: (id) => board.settingJson(`htmlpage:${id}`, null)
  } });
  // A lock wipes the pages from memory; they come back when Orb opens again: at a start with the secrets open and no lock
  // screen, when the secrets open (a lock without a master password) or when the lock screen goes away, whether or not the
  // secrets were closed under it.
  let screenWasUp = false; let screenKnown = false;
  const restorePages = () => { htmlPages.restore().catch((error) => log(`html: ${error.message}`)); };
  // the session as this turn runs it: a «/plan» turn is read-only for Orb's own tools too (the chat keeps its permission).
  const asRunning = (id) => {
    const s = sessions.get(id);
    const live = sessions.lives.get(id);
    const planOnly = sessions.running.get(id)?.planOnly || (live?.planOnly && live.live?.hasBackground?.());
    return s && planOnly ? { ...s, permission: 'leer' } : s;
  };
  agentAuth.onCall = async ({ session }, method, args) => {
    if (method === 'secret' && session) return secrets.request(asRunning(session), args);
    if (method === 'html' && session) return htmlPages.show(asRunning(session), args);
    if (method === 'pr' && session) return prTools.run(asRunning(session), String(args.tool ?? ''), args.args);
    if (method === 'copy' && session) return copyProposals.run(asRunning(session), args);
    if (method === 'desktop' && session) return desktop.tool(asRunning(session), String(args.tool ?? ''), args.args);
    if (method !== 'android' || !session) throw Object.assign(new Error(tr('msg.android.notAllowed')), { userFacing: true });
    return android.tool(asRunning(session), String(args.tool ?? ''), args.args);
  };
  // the user's terminal docked under a chat (user-terminal.mjs); Ctrl+J's own terminal is app.openTerminal.
  const terminals = createTerminals({ emit, log });
  // the loopback MCP server for agents outside Orb (off by default: mcp-ext.mjs)
  const mcpExt = mcpExtMethods({ board, log, version, emit, link: () => ({ scheduler, sessions, call: (name, params) => methods[name](params) }) });
  mcpExt.startup();
  const data = dataApi(shared); // backups
  // «Restablecer» / «Desinstalar»: everything of Orb stops (the agents, the terminals, the servers, the phone access) before core is deleted.
  const uninstall = uninstallApi({ board, emit, log, remoteRef, backupNow: () => data.run('manual'), quiesce: async () => { secrets.wipe('stopped'); terminals.closeAll(); stopAllCopies(); scheduler.closing = true; orchestrator.closing = true; sessions.stopAll(); orchestrator.stopAll(); orchestrator.closeLive(); await Promise.allSettled([android.stopServer(), mcpExt.stop(), onQuiesce()]); await scheduler.drain().catch(() => {}); } });
  let usageAskedAt = 0; // usage.refresh

  const trash = trashTools({ board, sessions, orchestrator, scheduler, emit, log, conversationId });
  // a deleted chat takes its worktree with it only when nothing in it would be lost; otherwise the folder stays and the user is told
  const chatTrees = new ChatWorktrees({ board, sessions, log });
  // a chat that goes to its own copy in the middle of the conversation, and back (chat-copy.mjs); a switch cut short is settled now
  const chatCopy = new ChatCopy({ board, sessions, chatTrees, hold: (name) => scheduler?.hold?.(name) ?? (() => {}), held: (name) => Boolean(scheduler?.held?.(name)), log });
  const copyProposals = createCopyProposals({ board, sessions, copy: chatCopy, emit, log });
  sessions.onTurnEnd = (id) => { chatCopy.afterTurn(id, emit).catch((error) => log(`copia aparte ${id}: ${error.message}`)); };
  chatCopy.recover().then(() => chatCopy.prune()).catch((error) => log(`copia aparte: ${error.message}`));
  sessions.onRemoved = (s) => { board.settingJson(`mcpext_chat:${s.id}`, null); for (const old of chatTrees.all().filter((r) => r.id.startsWith(`${s.id}-old`))) chatTrees.release(old.id).then((r) => { if (!r.removed) board.notice(tr('msg.chatWt.kept', { title: s.title, dir: old.path }), 'warning'); }).catch(() => {}); return chatTrees.release(s.id).then((r) => { if (r.kept === 'dirty' || r.kept === 'unverified' || r.kept === 'locked' || r.kept === 'shared' || r.branchKept) board.notice(tr('msg.chatWt.kept', { title: s.title, dir: chatTrees.info(s.id)?.path ?? '' }), 'warning'); }).catch(() => {}); };
  // a chat taken out of the trash gets back the worktree that was discarded meanwhile
  const restore = trash.methods['sessions.restore'];
  trash.methods['sessions.restore'] = async (p, ...rest) => { const r = await restore(p, ...rest); try { await chatTrees.ensure(r.id); } catch (error) { board.notice(tr('msg.chatWt.restoreFailed', { title: r.title, error: error.message }), 'warning'); } return r; };
  const hooks = { ...shared, trash, chatTrees, realHome, insideHome, holding, coordinatorBusy, syncSoon, cut, accept, allowedImage, withAccepted, settleConversation, taskRejected, modelLabelOf, wb, android, grants };
  const methods = {
    'app.state': () => ({
      version, home: ctx.home, paths: { core: ctx.paths.core, projects: ctx.paths.projects, logs: ctx.paths.logs, mcp: ctx.paths.mcp, categories: ctx.paths.categories }, categories: CATEGORIES,
      config: ctx.config, paused: board.setting('paused') === '1', activeProject: board.activeProject(),
      // a reset or «Empezar de cero» left the welcome to do from its first step (the saved folder and the projects stay)
      welcomeFresh: fs.existsSync(path.join(ctx.paths.core, 'restablecido')),
      approvals: sessions.allPendingApprovals().map((a) => ({ id: a.id, session_id: a.session_id, body: { title: a.body?.title, reason: a.body?.reason }, session: a.session })),
      counts: Object.fromEntries(board.all('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').map((r) => [r.status, r.n])),
      // what each conversation with the assistant is doing now (only the ones answering or waiting their turn).
      chats: orchestrator.states(), assistant: orchestrator.info(null),
      // the tasks («t<id>») and direct conversations («s<id>») the user put away in «Completadas» of the sidebar;
      // kept, the finished tasks the user brought back (a finished task goes to «Completadas» by itself).
      completed: board.settingJson('sidebar_completed') ?? [], kept: board.settingJson('sidebar_kept') ?? [],
      // the agents this PC can run now (installed, on, with an account): the lists of the window offer only these.
      agentsAvailable: board.availableAgents(),
      // minutes a permission waits for an answer before it is denied (0 = for ever: the rail is paused)
      approvalWaitMinutes: approvalWaitMinutes(),
      approvalWaitAction: approvalWaitAction()
    }),
    // the data-migration state (3.7 data updated, or never 3.7): engine.mjs answers these two itself while they could not be.
    'app.migrationState': () => ({ failed: false }),
    'app.migrationRetry': () => ({ failed: false }),
    // core is whole (engine.mjs › coreBlocked answers these two while it is not).
    'app.coreState': () => null,
    'app.coreRepair': () => ({ missing: false }),
    // the folders Orb 3.7 kept at the top of the workspace: what would happen to each, and the user's choice
    // (nothing moves before it; src/domain/workspace/core-folder.mjs).
    'app.layoutPlan': () => layoutPlan(),
    'app.layoutApply': ({ choices }) => layoutApply(choices, { emit, log, board }),
    'conversations.list': () => conversationList(),
    // completed by hand (or open again): a task («t<id>»), a direct conversation («s<id>») or a conversation with the
    // assistant («c<id>»).
    'sidebar.complete': ({ key, done }) => {
      const k = str(key, 'elemento', 100);
      if (!/^[tsc][\w-]{1,90}$/.test(k)) fail(tr('msg.api.missing', { name: fld('elemento') }));
      const finish = done !== false;
      const completedKey = 'sidebar_completed'; const keptKey = 'sidebar_kept';
      if (k[0] === 'c') { board.setConversationDone(conversationId(k.slice(1)), finish); return { ok: true }; }
      // A direct conversation: its own «settled» (writing in it again opens it), not the list.
      if (k[0] === 's') { sessions.update(sessions.must(k.slice(1)).id, { settled: finish }); board.settingJson(completedKey, (board.settingJson(completedKey) ?? []).filter((x) => x !== k)); board.changed('sidebar'); return { ok: true }; }
      const list = (board.settingJson(completedKey) ?? []).filter((x) => x !== k);
      if (finish) list.unshift(k);
      board.settingJson(completedKey, list.slice(0, 2000));
      if (k[0] === 't') { const kept = (board.settingJson(keptKey) ?? []).filter((x) => x !== k); if (!finish) kept.unshift(k); board.settingJson(keptKey, kept.slice(0, 500)); }
      board.changed('sidebar');
      return { ok: true };
    },
    'config.save': ({ patch, unlock }, _principal, { unlocked = false } = {}) => {
      // «Empezar los chats con acceso total» changes only through permissions.setStartTotal (the password for turning it on).
      if (patch && typeof patch === 'object' && patch.permissions && typeof patch.permissions === 'object' && Object.hasOwn(patch.permissions, 'startTotal')) fail(tr('msg.grants.startTotalOnlyHere'));
      // a connector's keys never reach orb.json: they go into the vault and orb.json keeps references. With the window
      // unlocked by the password (a change that needs it: checkUnlock; Windows Hello's token does not count), the keys are tied to the connectors' commands as they are now.
      const p = patch ?? {};
      const sealed = Array.isArray(p.mcpServers) ? sealConnectors(ctx.master, p.mcpServers, { trusted: unlocked === 'password' || unlocked === 'mobile' || Boolean(ctx.master?.checkToken(unlock)) }) : null;
      const c = saveConfig(sealed ? { ...p, mcpServers: sealed } : p); emit('config:changed', c);
      // the welcome after a reset or a fresh start is over: its mark (the restablecido file in core) goes
      if (p.setupPending === false) fs.rmSync(path.join(ctx.paths.core, 'restablecido'), { force: true });
      if (p.backup) guardOutside(); // the chosen backups' folder, kept from the agents
      return c;
    },

    // Git is needed for undo with history, isolated copies and GitHub: the Agents screen warns when it is missing.
    // versions: true is sent when the user opens «Herramientas» by hand; the page's own load only checks that the files exist
    'installer.check': async (p) => (await inst()).check({ versions: p?.versions === true }),
    // Installing or updating happens only from this PC's window (permissions.mjs: 'pc') and only for ids of the fixed catalog
    // (tool-catalog.mjs). Each step is written to Activity; a tool that is already there is never installed again.
    'installer.start': async ({ ids, update }) => {
      if (!Array.isArray(ids) || ids.some((x) => typeof x !== 'string')) fail(tr('msg.api.badList'));
      const installer = await inst();
      const upd = update === true;
      const have = upd ? null : new Set((await installer.check()).filter((i) => i.installed).map((i) => i.id));
      const onEvent = ({ label, state, detail }) => board.event(null, 'usuario', state === 'instalando' ? 'tools.install_start' : state === 'hecho' ? 'tools.install_done' : 'tools.install_error', `${label}${state === 'error' && detail ? `: ${hideUserProfile(detail).slice(0, 160)}` : ''}`);
      try { return installer.start(ids, emit, { update: upd, have, onEvent }); } catch (error) { fail(error.message); }
    },
    // What winget says is newer for the catalog's tools: asked only when the block opens or «Comprobar» is pressed, kept 30 min.
    'installer.updates': async ({ force }) => (await inst()).checkUpgrades({ force: force === true }),
    // Tools a project's files ask for and this PC lacks (the project is looked up by name; no path comes from the window).
    'installer.suggest': async ({ project: name }) => { const p = project(name); return p.path ? (await inst()).suggest(p.path) : []; },
    'installer.progress': async () => (await inst()).progress(),
    'system.check': async () => { const r = await quickRun('git', ['--version'], { timeoutMs: 8000 }); return { platform: process.platform, git: r.ok ? r.out.replace(/^git version\s*/, '') : null }; },

    ...projectMethods(hooks),
    ...copyMethods({ board, chatTrees, project, emit, log }),
    ...wslMethods({ board, project }),

    ...chatMethods(hooks),
    ...historyMethods(),
    ...trash.methods,
    // the brains to choose from (agent + model), which ones spend the quota faster and how used each account is.
    // Kept for a few seconds: the window asks again on every change of the board (while the agents work, many a second).
    // the guide of Ajustes › Tareas y usos: each agent's models by kind (light, balanced, most capable) and what Orb
    // would choose for a simple, normal and complex task with the current slider.
    'models.guide': () => modelCatalog(board).map((a) => ({
      id: a.id, label: a.label,
      tiers: Object.fromEntries(['light', 'balanced', 'heavy'].map((tier) => [tier, a.models.filter((m) => m.id && m.tier === tier).map((m) => m.label)])),
      picks: Object.fromEntries(LEVELS.map((level) => { const p = chooseModel(board, a.id, level, a.accounts[0]?.id ?? a.id, { writes: true }); return [level, { label: p.label, tier: p.tier, reasoning: p.reasoning, ...(p.saving ? { saving: p.saving } : {}) }]; })),
      // what the read-only tasks (reviews and verifications) really get: they may use the light model.
      readPicks: Object.fromEntries(LEVELS.map((level) => { const p = chooseModel(board, a.id, level, a.accounts[0]?.id ?? a.id, { writes: false }); return [level, { label: p.label, tier: p.tier, reasoning: p.reasoning }]; }))
    })),
    'models.catalog': () => {
      // with the accounts' real usage in the key: the usage bubble reads it from here and must not see an old figure.
      const rates = board.all("SELECT key, value FROM settings WHERE key LIKE 'rate:%'").map((r) => `${r.key}=${r.value.length}:${r.value.slice(0, 40)}`);
      // the accounts (their marks, states and folders) and their pauses show in the catalog too
      const pauses = board.all("SELECT key, value FROM settings WHERE key LIKE 'cooldown:%'").map((r) => r.key + '=' + r.value);
      const key = JSON.stringify([ctx.config.orchestrator, ctx.config.agentOrder, ctx.config.accounts, pauses, Object.keys(ctx.config.agents).map((a) => ctx.config.agents[a]?.enabled), board.setting('models_rev'), rates]);
      if (catalogCache && catalogCache.key === key && Date.now() - catalogCache.at < 5000) return catalogCache.value;
      const value = modelCatalog(board, { discover: true, log });
      catalogCache = { key, at: Date.now(), value };
      return value;
    },
    ...workMethods(hooks),
    // The mode of everything that has none of its own (new chats, the tasks the assistant creates). `chatMode` is one of
    // the four modes. `mode` is what the apps of 3.8.17 and older send, with the meaning it had for them: 'auto', or
    // 'preguntar' = ask before commands, which is «Aceptar ediciones» now (never «Manual»: an old phone app must not make
    // the PC stricter than it says, nor looser: with the PC already in a mode that asks, its 'preguntar' changes nothing).
    // Also from a linked phone («Omitir permisos» never comes this way).
    'permissions.setMode': ({ mode, chatMode }) => {
      const m = chatMode !== undefined ? oneOf(chatMode, CHAT_MODES, 'modo') : oneOf(mode, ['auto', 'preguntar'], 'modo') === 'auto' ? 'auto' : globalPermission() === 'auto' ? 'editar' : globalPermission();
      const c = saveConfig({ permissions: { mode: m === 'auto' ? 'auto' : 'preguntar', chatMode: m } }); emit('config:changed', c);
      return { mode: c.permissions.mode, chatMode: m };
    },

    // «Empezar los chats con acceso total» (Ajustes › Permisos y seguridad): the dispatcher asks for the master password
    // before this runs when `on` is true (permissions.mjs › needsUnlock / needsPassword); a phone or a browser never gets here ('pc').
    'permissions.setStartTotal': ({ on }) => {
      if (typeof on !== 'boolean') fail(tr('msg.api.badParams'));
      // The vault takes the sealed switch first: the setting alone (a file) never brings «total» back.
      try { sealStartTotal(on); } catch { fail(tr('msg.master.needUnlock')); }
      const c = saveConfig({ permissions: { startTotal: on } }); emit('config:changed', c);
      return { startTotal: c.permissions.startTotal === true };
    },

    // The phone read its notices: the PC's bell is a window thing (local storage), so the window is told. The phone's ids are
    // its own, not the bell's, so everything in the bell counts as seen.
    'notes.markRead': ({ ids } = {}) => {
      if (ids != null && (!Array.isArray(ids) || ids.length > 200 || ids.some((x) => typeof x !== 'string' || x.length > 100))) fail(tr('msg.api.badList'));
      emit('notes:read', { ...(ids ? { ids } : {}), at: Date.now() });
      return { ok: true };
    },
    // The notices the PC sent to the phones lately (at most 100 and 7 days), newest first: what a phone missed while away.
    // Read only; the text is the one that was delivered (the preview setting already applied).
    'notes.list': ({ since, limit } = {}) => {
      if (since != null && !Number.isFinite(Number(since))) fail(tr('msg.api.badList'));
      if (limit != null && !Number.isFinite(Number(limit))) fail(tr('msg.api.badList'));
      return { notes: listRecent(board, { since, limit, preview: pushPreview(ctx.config), hiddenText: tr('msg.remote.pushHidden'), assistantName: ctx.config.assistantName ?? 'Orb' }) };
    },
    // `dir` (where the logs live) is for the window only: the phone never gets this PC's folders
    'logs.list': (_params, principal) => logFiles(board).map(([name, file]) => { let size = 0; try { size = fs.statSync(file).size; } catch { /* empty */ } return { name, size, entries: countLogEntries(file), ...(principal?.channel === 'desktop' && name === 'general' ? { dir: path.dirname(file) } : {}) }; }),
    'logs.read': ({ project: name, whole }) => readLog(board, str(name, 'bitácora', 200), { whole: Boolean(whole), chars: 40000 }),
    // «Escribir entrada»: the user adds a signed entry at the end of a project's logbook (this PC only; append-only).
    'logs.addEntry': ({ project: name, title, body }) => { writeHandEntry(board, project(str(name, 'bitácora', 200)).name, { title, body }); board.changed('logs'); return { ok: true }; },

    // Only q/limit: the events array the window has always had. Any other filter: the paged reader of every source
    // ({ items, next }, src/domain/activity/activity.mjs).
    'activity.list': (params, principal) => {
      const { q, limit } = params;
      // before/after of a setting may be objects or lists: every string inside is swapped.
      const hideDeep = (v, depth = 0) => (typeof v === 'string' ? hidePcPaths(v) : depth < 6 && Array.isArray(v) ? v.map((x) => hideDeep(x, depth + 1))
        : depth < 6 && v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, hideDeep(x, depth + 1)])) : v);
      if (['sources', 'level', 'project', 'from', 'to', 'cursor'].some((k) => params[k] !== undefined)) {
        const page = readActivity(board, params);
        // the phone gets places, not this PC's folders (the same swap as in the report)
        if (principal?.channel === 'desktop') return page;
        const hide = hideDeep;
        return { ...page, items: page.items.map((it) => ({ ...it, text: hide(it.text), detail: hide(it.detail), title: hide(it.title), ...(it.before !== undefined ? { before: hide(it.before) } : {}), ...(it.after !== undefined ? { after: hide(it.after) } : {}) })) };
      }
      const rows = board.recentEvents(Math.min(Number(limit) || 300, 2000));
      const needle = String(q ?? '').toLowerCase().trim();
      return (needle ? rows.filter((r) => `${r.actor} ${r.kind} ${r.detail} ${r.title ?? ''}`.toLowerCase().includes(needle)) : rows).map((r) => {
        const out = { ...r, detail: redactSecrets(r.detail) };
        return principal?.channel === 'desktop' ? out : { ...out, detail: hideDeep(out.detail), title: hideDeep(out.title) };
      });
    },
    'activity.report': ({ at, lines }, principal) => buildReport(board, { at, lines, version, remote: principal?.channel !== 'desktop' }),
    // only the accounts of the agents this PC can run (not every agent Orb knows).
    'usage.get': () => { const avail = board.availableAgents(); return usageReport(board).filter((u) => !avail || avail.includes(u.agent)); },
    // the usage page: what was spent in the last 7, 30 or 90 days, by day, agent and model (names as the selector
    // shows them).
    'usage.history': ({ days }) => {
      const out = usageHistory(board, { days: oneOf(days, [1, 7, 30, 90], 'días', 30) });
      // the same ledger rows by the project of their task, agent session or chat ('' = none), for «Por proyecto»
      const byProject = board.all(`SELECT COALESCE(t.project, s.project, c.project, '') AS project, COALESCE(SUM(u.tokens_in), 0) AS tin, COALESCE(SUM(u.tokens_out), 0) AS tout, COALESCE(SUM(u.usd), 0) AS usd
        FROM usage_spend u LEFT JOIN tasks t ON t.id = u.task_id LEFT JOIN sessions s ON s.id = u.session_id LEFT JOIN conversations c ON c.id = u.conversation_id
        WHERE u.day >= ? AND u.day <= ? GROUP BY 1`, out.from, out.to);
      const projects = byProject.map((p) => ({ project: p.project, tokensIn: p.tin, tokensOut: p.tout, usd: p.usd })).filter((p) => p.tokensIn + p.tokensOut || p.usd)
        .sort((a, b) => b.usd - a.usd || (b.tokensIn + b.tokensOut) - (a.tokensIn + a.tokensOut));
      // the same rows by account, only where an agent has several (the mark says which is which)
      const byAccount = board.all('SELECT account_id AS account, COALESCE(SUM(turns), 0) AS turns, COALESCE(SUM(tokens_in), 0) AS tin, COALESCE(SUM(tokens_out), 0) AS tout, COALESCE(SUM(usd), 0) AS usd FROM usage_spend WHERE day >= ? AND day <= ? AND account_id IS NOT NULL GROUP BY 1', out.from, out.to)
        .map((r) => ({ r, acc: (ctx.config.accounts ?? []).find((a) => a.id === r.account) })).filter(({ acc }) => acc && (ctx.config.accounts ?? []).filter((a) => a.agent === acc.agent).length > 1)
        .map(({ r, acc }) => ({ account: acc.id, agent: acc.agent, label: acc.label, turns: r.turns, tokensIn: r.tin, tokensOut: r.tout, usd: r.usd })).filter((x) => x.tokensIn + x.tokensOut || x.usd)
        .sort((a, b) => b.usd - a.usd || (b.tokensIn + b.tokensOut) - (a.tokensIn + a.tokensOut));
      return { ...out, projects, byAccount, models: out.models.map(({ account, ...m }) => ({ ...m, label: m.model ? modelLabelOf(m.agent, account ?? m.agent, m.model) : null })) };
    },
    // the ledger as flat records (day, account, agent, model, project, chat or task) for the filters of the usage page,
    // up to a year back; the page adds, filters and groups them.
    'usage.records': ({ days }) => {
      const n = Math.max(1, Math.min(366, Math.floor(Number(days)) || 30));
      const out = usageRecords(board, { days: n });
      const label = new Map((ctx.config.accounts ?? []).map((a) => [a.id, a.label]));
      const names = new Map();
      const records = out.records.map((r) => {
        const k = r.model ? `${r.agent}\0${r.account}\0${r.model}` : null;
        if (k && !names.has(k)) names.set(k, modelLabelOf(r.agent, r.account || r.agent, r.model));
        return { ...r, modelLabel: k ? names.get(k) : '', accountLabel: r.account ? (label.get(r.account) ?? '') : '' };
      });
      return { ...out, records };
    },
    // the accounts working right now (the assistant's brain and the agents' running sessions), with the windows of
    // their plan the agents reported (session, weekly…), for the panel of the context ring.
    // «Recargar» in the usage panel: the open agents ask their plan now (at most every 20 s), then usage.now.
    'usage.refresh': async () => {
      if (Date.now() - usageAskedAt >= 20_000) {
        usageAskedAt = Date.now();
        const asks = [...sessions.refreshUsage(), ...orchestrator.refreshUsage()];
        await Promise.race([Promise.allSettled(asks), new Promise((r) => { setTimeout(r, 10_000).unref?.(); })]);
      }
      return methods['usage.now']();
    },
    'usage.now': () => {
      // the brain of the conversations answering now (or the one new conversations use).
      const brain = orchestrator.info(null); const answering = orchestrator.states().find((x) => x.busy);
      const brainAccount = answering ? board.conversation(answering.conversation)?.account ?? brain.account : brain.account;
      const busy = board.all("SELECT DISTINCT account, agent FROM sessions WHERE status = 'running' AND account IS NOT NULL");
      const report = usageReport(board);
      // Then the other accounts whose plan reported its usage lately (a task that just finished still counts).
      const ids = [...new Set([brainAccount, ...busy.map((s) => s.account), ...report.filter((u) => u.windows?.length).map((u) => u.account)].filter(Boolean))];
      return ids.map((id) => report.find((u) => u.account === id) ?? { account: id, agent: busy.find((s) => s.account === id)?.agent ?? brain.agent, label: id, windows: [] })
        .map((u) => ({ account: u.account, agent: u.agent, label: u.label, windows: u.windows ?? [], cooldownUntil: u.cooldownUntil ?? null, brain: u.account === brainAccount }));
    },
    // Expert mode (PC only, read-only): the project's files, git and the machine's load.
    'expert.tree': async ({ project: name, dir }) => (await exp()).tree(project(name).path, str(dir, 'carpeta', 1000, { optional: true })),
    'expert.read': async ({ project: name, path: file }) => (await exp()).readFile(project(name).path, str(file, 'archivo', 1000)),
    // The palette's Ctrl+P and Ctrl+Shift+F (PC only): a file or a text of the project (rg when this PC has it).
    'projects.findFiles': async ({ project: name, q }) => (await finder()).findFiles(project(name).path, str(q, 'búsqueda', 200, { optional: true })),
    'projects.searchText': async ({ project: name, q }) => (await finder()).searchText(project(name).path, str(q, 'búsqueda', 200, { optional: true })),
    // «Nuevo archivo» (window only): an empty file, never over an existing one, in a folder of a registered project that is
    // not core and has nothing working in it (a task's before/after snapshot would take the file as the task's own).
    'expert.createFile': async ({ project: name, dir, name: fileName }) => {
      const p = project(name);
      if (guardedCore(ctx.home, p.path)) fail(tr('msg.expert.createCore'));
      if (scheduler.held(p.name) || coordinatorBusy(p.name) || projectHasWork(board, p.name)) fail(tr('msg.expert.createBusy', { name: p.name }));
      return (await exp()).createFile(p.path, str(dir, 'carpeta', 1000, { optional: true }), str(fileName, 'nombre', 200));
    },
    'expert.status': async ({ project: name }) => (await exp()).gitStatus(project(name).path),
    'expert.diff': async ({ project: name, path: file }) => (await exp()).gitDiff(project(name).path, str(file, 'archivo', 1000, { optional: true })),
    'expert.log': async ({ project: name, limit }) => (await exp()).gitLog(project(name).path, limit),
    // God mode's git panel. Reads: local branches and the last save. Changes (window only): switching branch, a new branch and
    // undoing the last unpublished save; each refuses while anything works in the project (the same check as «Sincronizar»)
    // and runs with the project held. None of them can lose work (see host/expert.mjs).
    'expert.branches': async ({ project: name }) => (await exp()).listBranches(project(name).path),
    'expert.lastCommit': async ({ project: name }) => (await exp()).lastCommit(project(name).path),
    'expert.switchBranch': async ({ project: name, branch }) => {
      const p = project(name); const b = str(branch, 'rama', 255);
      if (scheduler.held(p.name) || coordinatorBusy(p.name) || projectHasWork(board, p.name)) fail(tr('msg.projects.syncBusy'));
      return holding(p.name, async () => (await exp()).switchBranch(p.path, b));
    },
    'expert.createBranch': async ({ project: name, name: branch, switch: to }) => {
      const p = project(name); const b = str(branch, 'rama', 255);
      if (scheduler.held(p.name) || coordinatorBusy(p.name) || projectHasWork(board, p.name)) fail(tr('msg.projects.syncBusy'));
      return holding(p.name, async () => (await exp()).createBranch(p.path, b, { switchTo: to === true }));
    },
    'expert.undoCommit': async ({ project: name, hash }) => {
      const p = project(name); const h = str(hash, 'commit', 64, { optional: true });
      if (scheduler.held(p.name) || coordinatorBusy(p.name) || projectHasWork(board, p.name)) fail(tr('msg.projects.syncBusy'));
      return holding(p.name, async () => (await exp()).undoCommit(p.path, h || undefined));
    },
    'expert.system': async () => ({ ...(await exp()).systemStats(ctx.home), running: sessions.runningCount(), byAgent: Object.fromEntries(AGENT_IDS.map((a) => [a, sessions.runningCount(a)])) }),
    'control.pause': () => { board.setting('paused', '1'); board.changed('settings'); return true; },
    'control.resume': () => { board.setting('paused', '0'); board.changed('settings'); return true; },
    ...accountMethods(shared),
    ...orbAccount.methods,
    ...linkMethods(shared),
    ...inboxMethods(shared),
    ...keysMethods(shared),
    ...mcpExt.methods,
    ...data.methods,
    ...uninstall.methods,
    // Orb locked (or a new password): the grants go, and so does whatever waits for a secret or runs with one.
    // One step failing never stops the others.
    // under the lock screen the user's terminals take nothing and show nothing (user-terminal.mjs).
    ...masterMethods({ ...shared, beforeLock: () => grants.sealBeforeLock(), onUnlocked: () => { restorePages(); orbAccount.account.unlocked(); onUnlocked(); }, onLock: (why) => { for (const step of [() => secrets.wipe(), () => prTools.wipe(), () => copyProposals.wipe(), () => htmlPages.wipe(), onLocked, orbAccount.account.cancel]) { try { step(); } catch (error) { log(`bloqueo: ${error.message}`); } } return grants.revokeAll(why); }, onScreen: (v) => { const atStart = !screenKnown; screenKnown = true; terminals.setLocked(v); if (v) screenWasUp = true; else if (screenWasUp || (atStart && ctx.master?.unlocked())) { try { if (screenWasUp) grants.restoreAfterUnlock(); else grants.verifyAtStart(); } catch (error) { log(`acceso: ${error.message}`); } screenWasUp = false; restorePages(); } } }),
    // the private card of a secret an agent asked for (this PC only; saving or using a saved one asks for
    // the master password: permissions.mjs › needsUnlock).
    'secrets.pending': () => secrets.pending(),
    'secrets.answer': ({ id, value, save, saved, unlock }) => secrets.answer({ id: int(id, 'petición'), value, save: save === true, saved: saved === true, unlock }),
    'secrets.decline': ({ id }) => secrets.decline({ id: int(id, 'petición') }),
    // a merge an agent asked for: shown and answered only on this PC's card.
    'projects.prFix': ({ session, number, kind }) => prTools.fix(str(session, 'conversación', 64), number, kind),
    'ciWatch.list': () => ciWatch.list(),
    'ciWatch.set': ({ session, number, on }) => ciWatch.set(str(session, 'conversación', 64), number, on === true),
    'prConfirm.pending': () => prTools.pending(),
    // the answer names the request by id, chat, PR number and head commit, so a stale card cannot answer another one
    'prConfirm.answer': (a) => prTools.answer(prRef(a)),
    'prConfirm.decline': (a) => prTools.decline(prRef(a)),
    // a chat in the middle of the conversation moves to its own copy and back (src/engine/chat-copy.mjs); this PC's window only
    'copy.state': ({ id }) => chatCopy.state(str(id, 'conversación', 64)),
    'copy.preview': ({ id }) => chatCopy.preview(str(id, 'conversación', 64)),
    'copy.toCopy': async ({ id, fingerprint, mixed, ack, proceed }) => {
      const sid = str(id, 'conversación', 64);
      const out = await chatCopy.toCopy(sid, { fingerprint: typeof fingerprint === 'string' ? fingerprint.slice(0, 80) : '', mixed: mixed === 'take' || mixed === 'leave' ? mixed : null, ack: ack === true });
      // the agent proposed it: it goes on now, told where it works
      // (a message queued during the turn may already have started, once the move freed the queue: then this one queues behind it)
      if (proceed === true) {
        try { sessions.send(sid, tr('sys.copy.continue'), { asked: [] }); } catch (error) {
          if (!sessions.running.has(sid)) throw error;
          sessions.enqueue(sid, tr('sys.copy.continue'), [], { external: true });
        }
      }
      return out;
    },
    'copy.wait': ({ id }) => chatCopy.wait(str(id, 'conversación', 64), false, emit),
    'copy.cancelWait': ({ id }) => { chatCopy.cancelWait(str(id, 'conversación', 64)); return true; },
    'copy.merge': ({ id }) => chatCopy.merge(str(id, 'conversación', 64)),
    'copy.undoMerge': ({ id }) => chatCopy.undoMerge(str(id, 'conversación', 64)),
    'copy.resolve': ({ id }) => chatCopy.resolve(str(id, 'conversación', 64)),
    'copy.discard': ({ id, confirm }) => chatCopy.discard(str(id, 'conversación', 64), { confirm: confirm === true }),
    'copyAsk.pending': () => copyProposals.pending(),
    'copyAsk.answer': ({ id, session }) => copyProposals.answer({ id: int(id, 'petición'), session: str(session, 'conversación', 64) }),
    'copyAsk.decline': ({ id, session }) => copyProposals.decline({ id: int(id, 'petición'), session: str(session, 'conversación', 64) }),
    // the HTML pages of the chats: listed, closed and given internet only from this PC's window.
    'htmlPages.list': () => htmlPages.list(),
    'htmlPages.setInternet': (a) => { if (typeof a?.internet !== 'boolean') fail('internet: true o false'); return htmlPages.setInternet(htmlRef(a), a.internet); },
    'htmlPages.get': (a) => htmlPages.get(htmlRef(a)),
    'htmlPages.close': (a) => htmlPages.close(htmlRef(a)),
    // a button of a page's `choices`: sent as the person's message but with asked: [], because its words were written by the agent
    // and must not count as the user asking for a publish (approval.mjs › askedByUser).
    'htmlPages.choose': (a) => {
      const ref = htmlRef(a); const text = htmlPages.choiceText(ref, a.index);
      const s = sessions.must(ref.session);
      if (s.kind !== 'chat') fail(tr('msg.html.badChoice'));
      if (chatTrees.busy.has(s.id)) fail(tr('msg.chatWt.removing'));
      if (sessions.running.has(s.id)) fail(tr('msg.sessions.stillWorking'));
      return sessions.message(s.id, text, { asked: [] });
    },
    // the user's terminal inside Orb (this PC only, never in core or a protected folder).
    'terminal.list': () => terminals.list(),
    'terminal.open': ({ dir }) => terminals.open({ dir: str(dir, 'carpeta', 1000) }),
    'terminal.write': ({ id, text }) => terminals.write({ id: int(id, 'terminal'), text: typeof text === 'string' ? text : '' }),
    'terminal.close': ({ id }) => terminals.close({ id: int(id, 'terminal') }),
    ...extensionMethods(shared),
    ...claudePluginMethods(shared), // Ajustes › Plugins de Claude (the claude CLI's plugin commands)
    ...rulesMethods(shared), // the text rules and the rails (core/normas, orb.json rails)
    ...appMethods({ home: ctx.home, version, folders: () => [...board.projects().map((p) => p.path), ...board.all('SELECT DISTINCT workdir FROM tasks WHERE workdir IS NOT NULL').map((x) => x.workdir)] }), // this PC's tools (terminal, editors, feedback…)
  };
  const feeds = createFeeds();
  return {
    // principal: who calls, built only by the entry points (engine.mjs and dev-control.mjs: this PC; remote.mjs: a
    // linked device). A call without one is refused (never this PC by default).
    async call(method, params, principal) {
      if (!principal) throw new PermissionError(method);
      // A linked device is refused before the method is looked up: the error must not tell it which methods exist.
      if (principal.channel !== 'desktop') authorize(principal, method);
      const fn = Object.hasOwn(methods, method) ? methods[method] : null;
      if (!fn) fail(tr('msg.api.unknownAction', { method }));
      if (params === null || typeof params !== 'object' || Array.isArray(params)) fail(tr('msg.api.badParams'));
      authorize(principal, method);
      // and, for what the master password guards, a fresh unlock of this PC's window (src/engine/api/master.mjs).
      // a one-use token (rails) is spent here, so the handler is told the unlock was good instead of checking it again.
      const gate = checkUnlock(method, params, { defer: true });
      const unlocked = gate.unlocked;
      let out; let snap;
      try {
        trash.guard(method, params);
        snap = snapshotBefore(method);
        out = await fn(params, principal, { unlocked });
      } catch (error) { gate.settle(false); throw error; }
      gate.settle(true); // the action ran: only now is a one-use token spent
      recordUserCall({ board, method, params, out, principal, snap });
      // the lists of every refresh, as changes since what the caller holds (src/engine/feeds.mjs).
      if (params.since !== undefined) out = feeds.reply(method, params, out, principal);
      // an agent turned on or off, checked again, or an account added or removed: the list of available agents is
      // updated at once (the next task may already be for it).
      if (/^(config\.save|agents\.(status|check)|accounts\.(add|update|remove))$/.test(method)) { try { scheduler.refreshAvailable(true); } catch { /* next tick */ } }
      return out;
    },
    // The method names (test/permisos.test.mjs checks each one has its line in src/domain/security/permissions.mjs).
    methodNames: () => Object.keys(methods),
    // New chat lines since the last call, sent to the window as 'chat:new' (corner robot, robot notices) or 'notice' (toasts).
    notifyNewChat() {
      const rows = board.all('SELECT id, role, body, meta, conversation_id FROM chat WHERE id > ? ORDER BY id LIMIT 20', lastChat);
      if (!rows.length) return;
      lastChat = rows[rows.length - 1].id;
      for (const r of rows) if (r.role === 'notice') { let m = null; try { m = JSON.parse(r.meta); } catch { /* plain */ } emit('notice', { body: oneLine(r.body, 300), tone: m?.tone ?? 'info' }); } // a passing notification, not a chat line
      else if (r.role !== 'usuario') {
        let meta = null; try { meta = r.meta ? JSON.parse(r.meta) : null; } catch { /* plain */ }
        // a plain line of no conversation (a task made by hand or by a schedule) passes by as a notification.
        if (r.role === 'system' && r.conversation_id == null && !meta?.kind) emit('notice', { body: oneLine(r.body, 300), tone: 'info' });
        else emit('chat:new', { role: r.role, body: oneLine(r.body, 240), meta, conversation: r.conversation_id ?? null });
      }
    },
    // the daily backup (03:00 in the owner's zone), looked at from the engine's loop.
    dataTick: () => { data.tick(); trash.purgeIfDue(); },
    purgeTrash: (nowMs) => trash.purge(nowMs),
    // Running tasks stay "running": the next start continues them (scheduler.finish does not close them while closing).
    // adb's server goes with Orb (no phone reachable from this PC while Orb is closed).
    // Returns what is still to be waited for: a task being closed or a copy being joined finishes writing its state first.
    shutdown() { secrets.wipe('stopped'); terminals.closeAll(); stopAllCopies(); scheduler.closing = true; orchestrator.closing = true; sessions.stopAll(); orchestrator.stopAll(); orchestrator.closeLive(); android.stopServer().catch(() => {}); stopGreetingVoice(); mcpExt.stop().catch(() => {}); log('motor detenido'); return scheduler.drain().catch(() => {}); }
  };
}

