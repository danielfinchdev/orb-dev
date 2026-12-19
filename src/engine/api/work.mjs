// Window actions of models, tasks, direct sessions and schedules.
import fs from 'node:fs';
import path from 'node:path';
import { ctx, tr } from '../../platform/context.mjs';
import { AGENT_IDS } from '../../platform/config-file.mjs';
import { accountsOf, accountLabel, requireBrainAccount } from '../../domain/usage/accounts.mjs';
import { slashCommand, modeCommand } from '../../shared/slash.mjs';
import { startGoal, stopGoal, resumeGoal, clearGoal, planTurn, debugMode, goalOf, debugOn } from '../modes.mjs';
import { listSchedules, createSchedule, updateSchedule, removeSchedule, runSchedule, getSchedule, scheduleHash, describe as describeSchedule, EVERY } from '../../domain/schedules/schedules.mjs';
import { oneLine } from '../../shared/text.mjs';
import { globalPermission, CHAT_MODES, AUTONOMY } from '../../domain/security/guard.mjs';
import { checkDevTools } from '../../platform/dev-tools.mjs';
import { expandMentions, mentionOptions } from '../mentions.mjs';
import { modelCatalog, REASONING_LEVELS, levelsOf, nearestLevel } from '../usage/catalog.mjs';
import { titleFrom } from '../../shared/titles.mjs';
import { autoTitle } from '../titles.mjs';
import { diffBetween, fileBetween, statBetweenAsync } from '../../domain/tasks/checkpoints.mjs';
import { listTurns, turnDiff, commentsBlock } from '../../domain/conversations/turns.mjs';
import { editMessage, undoRewind, rewindInfo, rewindPreview, rewindOnly } from '../edit-message.mjs';
import { HISTORY_MODES } from '../handoff.mjs';
import { fail, str, int, oneOf, images, DECISION } from './common.mjs';
import { createDedupe, conversationKey } from './dedupe.mjs';
import { abandonSettled, joinAbandoned, partialJoin, joinedByHand, lastLaunchId, runIdentifier, runOfAfter } from '../scheduler/run-id.mjs';
import { cachedBranch, cachedPr, liveBranch } from '../host/pr-cache.mjs';
import { isTotalSession } from '../transport/remote-calls.mjs';

// Folders compared as the engine writes them: either separator, any case, no trailing separator.
const folderKey = (p) => path.resolve(String(p)).replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase();
const sameFolder = (a, b) => folderKey(a) === folderKey(b);
// true when the folder is outside the assistant's folder: there a phone sees only its last name, so two folders look alike.
function outsideHome(folder) {
  if (!folder || !ctx.home) return false;
  const rel = path.relative(folderKey(ctx.home), folderKey(folder)).replace(/\\/g, '/');
  return rel === '..' || rel.startsWith('../') || path.isAbsolute(rel);
}
// Which run a task has now, so a stale «Deshacer»/«Aceptar» can be refused (run-id.mjs). It changes exactly once per run
// and never when held files are rechecked.
function checkpointIdOf(board, taskId) {
  return runIdentifier(board.settingJson(`checkpoint:${taskId}`)?.before, lastLaunchId(board, taskId));
}
// A phone that sends the checkpointId is refused while the stored end photo still belongs to an earlier run (a task
// re-run in an isolated copy keeps the previous undo point until its work is joined). A point whose run cannot be known
// (an old one) only blocks what touches files: accepting just marks the task, so it passes with { files: false }.
// Whether the undo point has the photo of the end of the task. Without it an undo takes the folder as it is now as «after»
// and rolls back later work too. null: there is no undo point at all.
function finalPhotoOf(board, taskId) {
  const cp = board.settingJson(`checkpoint:${taskId}`);
  if (!cp?.before) return null;
  return Boolean(cp.before.kind === 'git' ? cp.after?.commit : cp.after);
}
function assertPointCurrent(board, taskId, { files = true } = {}) {
  const cp = board.settingJson(`checkpoint:${taskId}`);
  const run = cp?.after?.run;
  const current = lastLaunchId(board, taskId);
  if (Number.isInteger(run)) { if (run !== current && !abandonSettled(board, taskId)) fail(tr('msg.undo.runNotReady')); return; }
  if (!cp?.after || !current || !files) return;
  if (runOfAfter(board, taskId, cp, current) == null) fail(tr('msg.undo.runUnknown'));
}
// Where a join of this task's copy stands, for the phone and the window: 'byhand' (a task joins it in the folder now),
// 'partial' (that task failed or was cancelled; joinWrote says whether it left files in the folder).
// What a save returns carries the fingerprint of what it stored, so a caller can keep it for a later run or approval.
const withHash = (s) => ({ ...s, previewHash: scheduleHash(s) });
function guardJoinUndo(board, taskId, checkpoint = null) {
  const partial = partialJoin(board, taskId) ?? fail(tr('msg.scheduler.noPartialJoin'));
  if (checkpoint != null && checkpoint !== checkpointIdOf(board, taskId)) fail(tr('msg.accept.rerunSinceSeen'));
  if (!board.settingJson(`checkpoint:${partial.by}`)?.before) return;
  if (finalPhotoOf(board, partial.by) === false) fail(tr('msg.undo.noFinalState'));
  assertPointCurrent(board, partial.by);
}
function joinStateOf(board, taskId) {
  if (joinAbandoned(board, taskId)) {
    const partial = partialJoin(board, taskId);
    const stored = board.settingJson(`joinpartial:${taskId}`);
    return { joinState: 'partial', joinTask: stored?.by ?? null, joinWrote: Boolean(partial && board.settingJson(`checkpoint:${partial.by}`)?.before), joinSettleable: Boolean(partial) };
  }
  return board.settingJson(`integrate:${taskId}`)?.by ? { joinState: 'byhand', joinTask: board.settingJson(`integrate:${taskId}`).by } : { joinState: null };
}
export function workMethods({ trash, project, cut, accept, taskRejected, modelLabelOf, grants, board, sessions, scheduler, chatTrees, log }) {
  const runMode = (s, { name, args }) => {
    if (name === 'plan') return planTurn(sessions, s.id, args);
    if (name === 'debug') return debugMode(sessions, s.id, args);
    // a question apart (side.mjs): it answers in the side panel, never in this chat
    if (name === 'side') return { ok: true, side: sessions.side.ask(s.id, args) };
    if (name === 'review') {
      const review = scheduler.reviewChat(s, { actor: 'usuario', focus: str(args, 'foco', 500, { optional: true }) });
      sessions.addItem(s.id, 'system', 'status', tr('msg.modes.reviewStarted', { review: review.id }));
      return { ok: true, review: review.id };
    }
    // goal
    if (/^(parar|stop|detener|cancelar)$/i.test(args)) { stopGoal(sessions, s.id, 'stopped', tr('msg.modes.goalStopped')); if (sessions.isRunning?.(s.id) ?? sessions.running.has(s.id)) sessions.stop(s.id); return { ok: true, goal: goalOf(board, s.id) }; }
    if (/^(continuar|reanudar|resume)$/i.test(args)) return resumeGoal(sessions, s.id);
    if (/^(quitar|borrar|limpiar)$/i.test(args)) return clearGoal(sessions, s.id);
    if (!args) { const g = goalOf(board, s.id); sessions.addItem(s.id, 'system', 'status', g ? tr('msg.modes.goalStatus', { text: g.text, status: tr(`msg.modes.status.${g.status}`), turns: g.turns, max: g.max }) : tr('msg.modes.goalNone')); return { ok: true, goal: g }; }
    return startGoal(sessions, s.id, args);
  };
  const methods = {

    // the list of every view, sent on each refresh: long texts cut (the whole task is tasks.get) and no approval
    // signatures (only the detail needs them).
    // Flutter, the Android SDK and a JDK as they really are on this PC (Ajustes › Android; engine/dev-tools.mjs).
    'devtools.check': () => checkDevTools(),
    'tasks.list': ({ limit }) => {
      // a range of the settings' key (its index), not LIKE (which would read every setting: one per accepted task, …).
      const undone = new Set(board.all("SELECT key FROM settings WHERE key >= 'undone:' AND key < 'undone;' AND value <> '' AND value <> 'null'").map((r) => Number(r.key.slice('undone:'.length))));
      // the tasks whose result the user already accepted (the same index range), so a row can offer «Aceptar resultado» only once.
      const accepted = new Set(board.all("SELECT key FROM settings WHERE key >= 'accepted:' AND key < 'accepted;' AND value = '1'").map((r) => Number(r.key.slice('accepted:'.length))));
      // the rows are new objects: changed in place (copying each task twice would cost more than reading it).
      const paused = board.setting('paused') === '1';
      return board.panelTasks(Math.min(Number(limit) || 150, 500)).map((task) => {
        delete task.approval_hash; delete task.approval_sig;
        // why a queued one waits and what a held one did (src/ui/components/task-state.jsx).
        const waiting = board.waitReason(task, paused); if (waiting) task.waiting = waiting;
        const held = board.heldInfo(task); if (held) task.held = held;
        task.description = cut(task.description); task.result = cut(task.result);
        if (undone.has(task.id)) task.undone = true;
        if (accepted.has(task.id)) task.accepted = true;
        return task;
      });
    },
    'tasks.live': () => scheduler.live(),
    'tasks.get': ({ id }) => {
      const d = board.taskDetail(int(id, 'tarea'));
      const children = board.all('SELECT id, title, status, agent, assigned_to, model FROM tasks WHERE parent_id = ? OR review_of = ? ORDER BY id', d.id, d.id);
      // «Deshecha» (undone: the files are as before the task), the model by its name («Haiku 4.5», not «haiku») and the
      // account that ran it by the name the user gave it («Codex Pro»).
      // folderNow: the folder previewHash covers; it differs from project_path when the project moved after the task was created.
      const who = d.assigned_to ?? d.agent; const acc = d.run_account ?? d.account ?? null;
      const now = board.projectPathNow(d) ?? null;
      const folderMoved = Boolean(now) && Boolean(d.project_path) && sameFolder(now, d.project_path) === false;
      return { ...d, compareOf: board.settingJson(`compareOf:${d.id}`) ?? null, folderMoved, folderOutside: outsideHome(now), checkpointId: checkpointIdOf(board, d.id), ...joinStateOf(board, d.id), finalPhoto: finalPhotoOf(board, d.id), waiting: board.waitReason(d), held: board.heldInfo(d), accepted: board.isAccepted(d.id), previewHash: board.previewHash(d), folderNow: board.projectPathNow(d) ?? null, approval: board.approvalInfo(d), hasCheckpoint: Boolean(board.settingJson(`checkpoint:${d.id}`)?.before), review: board.settingJson(`review:${d.id}`), children,
        undone: board.settingJson(`undone:${d.id}`), modelLabel: d.model ? modelLabelOf(who, acc ?? who, d.model) : null, accountLabel: acc && accountsOf(who).length > 1 ? accountLabel(acc) : null };
    },
    'tasks.create': (p) => board.createTask({
      project: project(p.project).name, title: str(p.title, 'título', 200), description: str(p.description, 'descripción', 12000),
      agent: oneOf(p.agent, [...AGENT_IDS, 'any'], 'agente', 'any'), model: str(p.model, 'modelo', 80, { optional: true }) || null,
      reasoning: oneOf(p.reasoning, ['low', 'medium', 'high'], 'razonamiento', 'medium'), mode: oneOf(p.mode, ['carpeta', 'aislada'], 'modo', 'carpeta'),
      readonly: Boolean(p.readonly), account: str(p.account, 'cuenta', 40, { optional: true }) || null, level: oneOf(p.level, ['simple', 'normal', 'complejo'], 'nivel', null), depends_on: Array.isArray(p.depends_on) ? p.depends_on.map((d) => int(d, 'dependencia')) : [],
      origin_session: p.origin_session == null ? null : str(p.origin_session, 'sesión', 64), prefill: p.prefill === true
    }, 'usuario'),
    'tasks.approve': ({ id, decision, hash }) => {
      const out = board.approve(int(id, 'tarea'), decision === 'approved' ? 'approved' : 'rejected', 'usuario', str(hash, 'huella', 100));
      if (out?.status === 'cancelled') { try { taskRejected(out); } catch (error) { log?.(`rechazo #${out.id}: ${error.message}`); } }
      return out;
    },
    'tasks.retry': ({ id }) => board.retry(int(id, 'tarea'), 'usuario'),
    'tasks.cancel': ({ id }) => scheduler.cancel(int(id, 'tarea'), 'usuario'),
    'tasks.reassign': ({ id, agent, model, reasoning }) => board.reassign(int(id, 'tarea'), { agent: oneOf(agent, [...AGENT_IDS, 'any'], 'agente'), model: str(model, 'modelo', 80, { optional: true }) || null, reasoning: oneOf(reasoning, ['low', 'medium', 'high'], 'razonamiento') }, 'usuario'),
    'tasks.followup': ({ id, text, images: files }) => { const sid = board.task(int(id, 'tarea'))?.session_id; return scheduler.followup(int(id, 'tarea'), str(text, 'mensaje', 20000), sid ? sessions.settle(sid, images(files)) : images(files)); },
    // checkpoint (optional): the checkpointId tasks.get showed. If the task ran again meanwhile it no longer matches and nothing is undone.
    // hash (optional): the fingerprint of the preview the PC's window showed (tasks.undoPreview); if the plan changed, nothing is undone.
    'tasks.undo': ({ id, checkpoint, hash }, principal) => {
      const tid = int(id, 'tarea');
      if (checkpoint != null && checkpoint !== checkpointIdOf(board, tid)) fail(tr('msg.undo.rerunSinceUndo'));
      // Every caller but the PC's window gets the guards, with or without the checkpointId: the web UI opened on a phone or in
      // a browser sends none. Only an explicit desktop principal skips them: a call without principal is not known to be the
      // window, so it is guarded like a remote one.
      if (checkpoint != null || principal?.channel !== 'desktop') {
        if (joinedByHand(board, tid)) fail(tr('msg.undo.joinedByHand'));
        if (joinAbandoned(board, tid)) fail(tr('msg.undo.joinUnfinished'));
        if (finalPhotoOf(board, tid) === false) fail(tr('msg.undo.noFinalState'));
        assertPointCurrent(board, tid);
      }
      return scheduler.undo(tid, hash === undefined ? {} : { hash: str(hash, 'huella', 64) });
    },
    // What «Deshacer» would do, read only, for the PC's window: every file's final state and the diff of those it changes.
    // Its `hash` goes back with tasks.undo, which recomputes the same plan before writing anything.
    'tasks.undoPreview': async ({ id }, principal) => {
      if (principal && principal.channel !== 'desktop') fail(tr('msg.remote.pcOnly'));
      return scheduler.undoPreview(int(id, 'tarea'));
    },
    // what a finished task changed, with each file's diff (read only, against its undo checkpoint: «Deshacer» works
    // the same). Nothing to show while it runs, after it was undone, or without git (a copy checkpoint).
    // stat: true → only the line counts per file, no patch, and nothing else is done (read only, no recheck of held files).
    // file: one file of that diff whole, before and after (checkpoints.mjs › fileBetween), asked when it is opened in that view.
    'tasks.diff': async ({ id, stat, file }, principal) => {
      // a whole file is read only by the PC's window (the phone of 3.8.7 never asks for it)
      if (file != null && principal && principal.channel !== 'desktop') fail(tr('msg.remote.pcOnly'));
      const task = board.task(int(id, 'tarea')) ?? fail(tr('msg.api.noTaskThat'));
      // a held task's diff is read from every file again (safety.mjs › recheckHeld): what accepting it keeps. A whole-file
      // view is read only and was already rechecked when the tab opened, so it does not repeat it.
      if (stat !== true && file == null && board.heldInfo(task)) await scheduler.recheckHeld(task);
      const cp = board.settingJson(`checkpoint:${task.id}`);
      // the reasons only a phone is told (the PC's window keeps what it always got): the stored diff no longer describes the
      // folder (joined by hand), or a finished task whose end photo failed (the undo still works from the point before)
      const phone = Boolean(principal) && principal.channel !== 'desktop';
      if (phone && cp?.before && joinedByHand(board, task.id)) return { available: false, reason: 'joinedbyhand', files: [], more: 0 };
      if (phone && cp?.before && joinAbandoned(board, task.id)) return { available: false, reason: 'resolveonpc', files: [], more: 0 };
      // the checkpointId of the run this diff belongs to (null when that cannot be known): the phone compares it with tasks.get's
      const diffId = () => {
        const current = lastLaunchId(board, task.id);
        const run = runOfAfter(board, task.id, cp, current);
        return run == null ? null : runIdentifier(cp?.before, run);
      };
      // reason (why there is no diff): nophoto (no checkpoint), nogit (a copy checkpoint, no git), notdone (no photo after
      // the work yet), nophotoafter (phone only: finished without one), joinedbyhand, resolveonpc, unknownrun (phone only), gone (the repository is not there any more).
      if (cp?.before?.kind !== 'git' || !cp.after?.commit || !cp.before.repo || !fs.existsSync(cp.before.repo)) {
        const finished = !['queued', 'awaiting_approval', 'waiting', 'running'].includes(task.status);
        const reason = !cp?.before ? 'nophoto' : cp.before.kind !== 'git' ? (phone && finished && !cp.after ? 'nophotoafter' : 'nogit') : !cp.after?.commit ? (phone && finished && !cp.after ? 'nophotoafter' : 'notdone') : 'gone';
        return { available: false, reason, files: [], more: 0 };
      }
      // a diff of an unknown run is not shown to the phone: it could not tell which run it belongs to (a task never launched has no runs to tell apart)
      const checkpointId = diffId();
      if (phone && checkpointId == null && lastLaunchId(board, task.id)) return { available: false, reason: 'unknownrun', files: [], more: 0 };
      if (typeof file === 'string') return { available: true, ...fileBetween(cp.before.repo, cp.before.commit, cp.after.commit, file), checkpointId };
      if (stat === true) return { available: true, ...(await statBetweenAsync(cp.before.repo, cp.before.commit, cp.after.commit)), checkpointId };
      return { available: true, ...diffBetween(cp.before.repo, cp.before.commit, cp.after.commit), checkpointId };
    },
    // «Iniciar de todos modos» starts that task now, over the usage limit and also with the queue paused (only that
    // one: scheduler.tick), a manual task included (start_now: one start, then it is used up). Nothing else is skipped:
    // approval, dependencies, the project, the per-agent and parallel limits and the folder still apply.
    // Three answers: it started { outcome: 'started', paused }; it waits and goes by itself { outcome: 'waiting', paused,
    // reason: { code, text, willStart } }; or it cannot (an error with the reason, stable `code` on the Error).
    'tasks.launchAnyway': ({ id }) => {
      const t = board.task(int(id, 'tarea')) ?? fail(tr('msg.api.noTaskThat'));
      const refuse = (code, message) => { const e = new Error(message); e.userFacing = true; e.code = code; throw e; };
      if (t.status === 'awaiting_approval') refuse('needsApproval', tr('msg.api.needsApproval'));
      if (t.status !== 'queued') refuse('notQueued', tr('msg.api.onlyQueued'));
      if (!board.project(t.project) || board.isDeleting(t.project)) refuse('projectGone', tr('msg.projects.deleting', { name: t.project }));
      if (!board.approvalOk(t)) refuse('notApproved', tr('msg.api.notApproved'));
      const why = board.waitReason(t);
      const failedCheck = why?.kind === 'deps' ? why.on.filter((d) => d.verdict) : [];
      if (failedCheck.length) refuse('verdict', tr('msg.api.waitsForVerdict', { ids: failedCheck.map((d) => `#${d.id}`).join(', ') }));
      if (why?.kind === 'deps') refuse('deps', tr('msg.api.waitsForDeps', { ids: why.on.map((d) => `#${d.id}`).join(', ') }));
      const paused = why?.kind === 'paused' || why?.kind === 'manual';
      board.setting(`budget_ok:${t.id}`, '1');
      if (t.launch === 'manual') board.setting(`start_now:${t.id}`, '1');
      board.event(t.id, 'usuario', 'budget.authorised', 'lanzar ahora (aunque supere el límite de uso o la cola esté en pausa)');
      board.changed('tasks');
      if (!scheduler) return { outcome: 'started', paused };
      try { scheduler.tick(); } catch (error) { log(`iniciar de todos modos: ${error.message}`); }
      const now = board.task(t.id);
      if (now?.status !== 'queued') return { outcome: 'started', paused };
      // still in the queue after the tick: the scheduler (or the folder) said why, and it goes by itself when that ends
      const wait = board.waitReason(now);
      const reason = wait?.kind === 'folder' ? { code: 'folderBusy', text: tr('msg.api.startFolder', { by: wait.by }) }
        : wait?.kind === 'notice' ? { code: wait.code ?? 'notice', text: wait.text }
        : { code: 'soon', text: tr('msg.api.startSoon') };
      return { outcome: 'waiting', paused, reason: { ...reason, willStart: true } };
    },
    // a task held for review is accepted as it is (its result stays; the tasks waiting for it go on), as the OK
    // to its report does.
    // unheld: true (the phone, which may hold stale data) refuses a task the guard holds or that is no longer awaiting
    // acceptance, so a re-run that Orb held meanwhile is never accepted blind. Without it the PC's window accepts after showing the diff.
    // checkpoint (optional): the checkpointId the phone saw; if the task ran again since, nothing is accepted.
    // Only an explicit desktop principal may accept without the guards: the web UI of a linked browser and a stolen phone
    // session send none, so for them a held task is refused whatever the client sent, as «tasks.undo» does.
    'tasks.accept': ({ id, unheld, checkpoint }, principal) => {
      const tid = int(id, 'tarea');
      const remote = principal?.channel !== 'desktop';
      if (checkpoint != null && checkpoint !== checkpointIdOf(board, tid)) fail(tr('msg.accept.rerunSinceSeen'));
      if ((checkpoint != null || remote) && joinAbandoned(board, tid)) fail(tr('msg.undo.joinUnfinished'));
      // Also without a checkpointId: a web page or an older phone sends none and must not accept a point of an earlier run.
      if ((checkpoint != null || remote) && !joinedByHand(board, tid)) assertPointCurrent(board, tid, { files: false });
      if (remote && checkpoint == null && board.heldInfo(board.task(tid))) fail(tr('msg.accept.held'));
      if (unheld === true) {
        const t = board.task(tid) ?? fail(tr('msg.api.noTaskThat'));
        if (board.heldInfo(t)) fail(tr('msg.accept.held'));
        if (t.status !== 'done') fail(tr('msg.accept.statusChanged'));
      }
      if (board.heldInfo(board.task(tid))) board.patch(tid, { status: 'done' }, 'usuario', 'task.review_accepted');
      return accept([tid]);
    },
    'tasks.discardBranch': ({ id }) => scheduler.discardBranch(int(id, 'tarea')),
    // «Compare agents»: the same request to 2-3 agents or models, each in its own isolated copy (src/engine/scheduler/compare.mjs).
    // compare: { project, title, description, attempts: [{ agent, model?, reasoning? }], judge? } → the group { id, status, tasks, … }.
    'tasks.compare': (p) => scheduler.createCompare({ project: project(p.project).name, title: str(p.title, 'título', 200), description: str(p.description, 'descripción', 12000),
      attempts: Array.isArray(p.attempts) ? p.attempts.map((a) => ({ agent: str(a?.agent, 'agente', 40), model: str(a?.model, 'modelo', 80, { optional: true }) || null, reasoning: a?.reasoning })) : null, judge: p.judge !== false, prefill: p.prefill === true }, 'usuario'),
    'tasks.compareInfo': ({ group }) => scheduler.compareInfo(int(group, 'comparación')),
    'tasks.compareList': ({ project: name } = {}) => scheduler.listCompares({ project: name ? project(name).name : null }),
    'tasks.compareChoose': ({ group, task }) => scheduler.chooseAttempt({ group: int(group, 'comparación'), task: int(task, 'tarea') }, 'usuario'),
    'tasks.compareApprove': ({ group, decision }) => scheduler.approveCompare({ group: int(group, 'comparación'), decision: decision === 'approved' ? 'approved' : 'rejected' }, 'usuario'),
    'tasks.compareDiscard': ({ group }) => scheduler.discardCompare({ group: int(group, 'comparación') }, 'usuario'),
    // A hand join left half-done (tasks.get › joinState 'partial'): put the folder back as it was before it, and optionally try again.
    // They undo the join task's own writes, so they get the guards of a remote «tasks.undo» on that task.
    // An optional `checkpoint` (the checkpointId the caller saw) is refused when the task has run again since, as in tasks.accept;
    // without it they behave as before. It only adds a check: every guard of guardJoinUndo still applies.
    'tasks.undoJoin': ({ id, checkpoint }) => { const tid = int(id, 'tarea'); guardJoinUndo(board, tid, checkpoint); return scheduler.settleJoin(tid); },
    'tasks.retryJoin': ({ id, checkpoint }) => { const tid = int(id, 'tarea'); guardJoinUndo(board, tid, checkpoint); return scheduler.settleJoin(tid, { retry: true }); },

    // «/goal», «/plan», «/review» and «/debug» (modes.mjs): none of them changes the chat's permission.
    'sessions.modes': ({ id }) => { const sid = str(id, 'conversación', 64); sessions.must(sid); return { goal: goalOf(board, sid), debug: debugOn(board, sid) }; },
    'sessions.goal': ({ id, action, text }) => {
      const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s);
      const act = oneOf(action, ['start', 'stop', 'resume', 'clear'], 'acción');
      return runMode(s, { name: 'goal', args: act === 'start' ? str(text, 'objetivo', 1500) : { stop: 'parar', resume: 'continuar', clear: 'quitar' }[act] });
    },
    // `branch` and `prNumber` are optional and only read from what the engine already holds (the chats' worktree records, and
    // the branch and open PRs that projects.info / projects.prs last read): this list never runs git or gh.
    'sessions.list': ({ archived }) => {
      // HEAD read first (cheap, 5 s per folder); the older read of projects.info only when HEAD could not be read.
      const currentBranch = (dir) => { const live = liveBranch(dir); return live === undefined ? cachedBranch(dir) : live; };
      const list = sessions.list({ archived: Boolean(archived) });
      let trees = null;
      // `activity`: the short line of what a running chat does now (file names only); absent when it is not working and for «Acceso total» chats, which the phone may not read.
      const withLine = (s) => { const activity = s.kind === 'chat' && s.permission !== 'total' ? sessions.liveLine?.(s.id) : null; return activity ? { ...s, activity } : s; };
      return list.map((s0) => {
        const s = withLine(s0);
        if (s.kind !== 'chat' || !s.project) return s;
        trees ??= new Map(chatTrees.all().filter((r) => !r.removed).map((r) => [r.id, r]));
        const tree = trees.get(s.id);
        // the project's branch is today's: a settled or archived chat did not work on it
        const branch = tree?.branch || (s.archived || s.settled ? null : currentBranch(s.cwd));
        if (!branch) return s;
        const pr = cachedPr(tree?.repo || s.cwd, branch);
        return { ...s, branch, ...(pr ? { prNumber: pr } : {}) };
      });
    },
    'sessions.create': (p, principal) => {
      const proj = p.project ? project(p.project) : null;
      const cwd = proj ? proj.path : null; // a chat without a project gets its own folder (sessions.create)
      // «Acceso total» only through sessions.grantTotal (the master password), never at creation.
      if (p.permission === 'total') fail(tr('msg.grants.totalNeedsPassword'));
      // «Local» (the project's folder) or «Worktree» (its own git worktree and branch, made below); it changes where the chat works, never what it may do.
      const where = oneOf(p.workspace, ['local', 'worktree'], 'espacio', 'local');
      if (where === 'worktree' && !proj) fail(tr('msg.chatWt.needsProject'));
      const agent = oneOf(p.agent, AGENT_IDS, 'agente');
      // 'auto' (or none): the chat follows the agent's accounts; an id: only that one (it must exist and be signed in).
      const pick = requireBrainAccount(str(p.account, 'cuenta', 40, { optional: true }) || 'auto', agent);
      const created = sessions.create({ kind: 'chat', agent, account: pick.account, model: str(p.model, 'modelo', 80, { optional: true }) || null,
        reasoning: oneOf(p.reasoning, REASONING_LEVELS, 'razonamiento', 'medium'), permission: oneOf(p.permission === 'leer' ? 'plan' : p.permission, [...CHAT_MODES, 'probar'], 'permiso', globalPermission()),
        project: proj?.name ?? null, cwd, title: str(p.title, 'título', 80, { optional: true }) || tr('msg.api.chatWith', { agent: p.agent }) });
      if (where === 'worktree') {
        try { const made = chatTrees.create({ id: created.id, project: proj, base: str(p.base, 'rama', 200, { optional: true }) || undefined }); sessions.update(created.id, { cwd: made.cwd }); } catch (error) { sessions.remove(created.id); throw error; }
      }
      // «Empezar los chats con acceso total»: only a chat made in this PC's window (a phone, a browser link, an agent through
      // the MCP bridge, a task or the scheduler pass no desktop principal). A level the user picked by hand for this chat
      // («Solo lectura», say) wins over the switch: the window then sends startTotal: false.
      if (principal?.channel === 'desktop' && p.startTotal !== false) grants.startTotal(created.id);
      // a title given here stays; without one, Orb names it from its first message.
      return p.title ? sessions.update(created.id, { titled: true }) : sessions.get(created.id);
    },
    'sessions.items': ({ id, after, before, limit }) => sessions.items(str(id, 'conversación', 64), { after: Number(after) || 0, before: Number(before) || 0, limit: Number(limit) || 200 }),
    // A message to a conversation: a new turn, or (while it works) steer the running turn or wait in its queue.
    // mode: 'auto' (steer when the agent can, else queue), 'steer' or 'queue'.
    'sessions.send': ({ id, text, images: files, mode, comments }, principal) => {
      if (chatTrees.busy.has(String(id))) fail(tr('msg.chatWt.removing'));
      const s = sessions.must(str(id, 'conversación', 64));
      trash.assertSessionNotTrashed(s);
      if (s.kind === 'task') {
        // A running task: the message reaches its agent at once when it can (steer); otherwise after its turn.
        if (sessions.isRunning(s.id) && oneOf(mode, ['auto', 'steer', 'queue'], 'modo', 'auto') !== 'queue' && !(files ?? []).length) {
          const out = sessions.message(s.id, str(text, 'mensaje', 20000), { mode: 'steer' });
          if (out.steered) return out;
        }
        scheduler.followup(s.task_id, str(text, 'mensaje', 20000), sessions.settle(s.id, images(files)));
        return { queued: true };
      }
      // comments written on diff lines go with this message as one block (turns.mjs › commentsBlock)
      const t = str(text, 'mensaje', 20000); const block = commentsBlock(comments);
      const modeCmd = s.kind === 'chat' && !(files ?? []).length ? modeCommand(t) : null;
      // the answer of «/side» is drawn in the PC's side panel only; from a phone it would spend plan and show nothing
      if (modeCmd?.name === 'side' && principal?.device) fail(tr('msg.remote.pcOnly'));
      if (modeCmd) return runMode(s, modeCmd);
      const command = s.kind === 'chat' && !(files ?? []).length ? slashCommand(t) : null;
      if (command) return command === 'compact' ? sessions.compact(s.id) : sessions.clear(s.id);
      // a new direct conversation is named by Orb from its first message (at once a quick title, then a better one).
      if (s.kind === 'chat' && !s.titled) {
        const quick = titleFrom(t) || s.title;
        sessions.update(s.id, { title: quick, titled: true });
        autoTitle(board, { agent: s.agent, account: s.account, text: t }).then((better) => { if (better && sessions.get(s.id)?.title === quick) sessions.update(s.id, { title: better }); }).catch(() => {});
      }
      // the block goes as context, not as typed text: what the user's words ask for (security/approval.mjs › askedByUser) is read from `t` alone,
      // since the paths in the comments come from file names an agent may have chosen.
      return sessions.message(s.id, t, { images: images(files), mode: oneOf(mode, ['auto', 'steer', 'queue'], 'modo', 'auto'), context: `${expandMentions(board, sessions, t) ?? ''}${block ? `

${block}` : ''}` });
    },
    // «Cambios» of a direct chat, turn by turn (turns.mjs): read only, from Orb's light photos of the folder.
    'sessions.turns': async ({ id }) => { const s = sessions.must(str(id, 'conversación', 64)); return s.kind === 'chat' && s.project ? listTurns(s.cwd, s.id) : { available: false, turns: [] }; },
    'sessions.turnDiff': async ({ id, scope, n, stat }) => { const s = sessions.must(str(id, 'conversación', 64)); return s.kind === 'chat' && s.project ? turnDiff(s.cwd, s.id, { scope: oneOf(scope, ['last', 'all', 'turn', 'head'], 'ámbito', 'last'), n, stat: stat === true }) : { available: false, files: [], more: 0 }; },
    'sessions.queue': ({ id }) => sessions.queue(str(id, 'conversación', 64)),
    'sessions.editQueued': ({ id, queueId, text, remove, move }) => sessions.editQueued(str(id, 'conversación', 64), int(queueId, 'mensaje'), { text: text === undefined ? undefined : str(text, 'mensaje', 20000), remove: Boolean(remove), move: oneOf(move, ['up', 'down'], 'mover', undefined) }),
    'sessions.approve': ({ id, request, decision }) => sessions.respond(str(id, 'conversación', 64), str(request, 'petición', 200), oneOf(decision, DECISION, 'decisión')),
    'sessions.resume': ({ id }) => { trash.assertSessionNotTrashed(sessions.must(str(id, 'conversación', 64))); return sessions.resume(str(id, 'conversación', 64)); },
    // agent: go on with another agent (the copy gets a summary of the conversation; the original stays).
    // from: a message of the chat; the copy is cut there (conversation only, never the files).
    'sessions.fork': ({ id, title, agent, from }) => {
      const other = oneOf(agent, AGENT_IDS, 'agente', undefined);
      if (other && !(board.availableAgents() ?? AGENT_IDS).includes(other)) fail(tr('msg.api.agentUnavailable', { agent: other }));
      return sessions.fork(str(id, 'conversación', 64), { title: str(title, 'título', 80, { optional: true }) || undefined, agent: other, from: from === undefined || from === null ? undefined : int(from, 'mensaje') });
    },
    // the same chat goes on with another agent (a bounded summary travels; the chat's permission is kept, never raised).
    'sessions.handoff': ({ id, agent, history }) => {
      const other = oneOf(agent, AGENT_IDS, 'agente');
      if (!(board.availableAgents() ?? AGENT_IDS).includes(other)) fail(tr('msg.api.agentUnavailable', { agent: other }));
      const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s);
      return sessions.handoff(s.id, { agent: other, history: oneOf(history, HISTORY_MODES, 'historial', 'short') });
    },
    // «Editar» a message of a chat: the conversation goes on from it; editRewind also puts the project's files back (only from the PC).
    'sessions.edit': ({ id, item, text }) => { const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s); return editMessage(sessions, s.id, int(item, 'mensaje'), str(text, 'mensaje', 20000)); },
    'sessions.editRewind': ({ id, item, text }) => { const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s); return editMessage(sessions, s.id, int(item, 'mensaje'), str(text, 'mensaje', 20000), { rewind: true }); },
    'sessions.rewindUndo': ({ id, item }) => { const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s); return undoRewind(sessions, s.id, int(item, 'mensaje')); },
    // «Volver a antes de este mensaje» (the conversation stays): the preview writes nothing; the rewind may carry its hash.
    'sessions.rewindPreview': ({ id, item }) => { const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s); return rewindPreview(sessions, s.id, int(item, 'mensaje')); },
    'sessions.rewindOnly': ({ id, item, hash }) => { const s = sessions.must(str(id, 'conversación', 64)); trash.assertSessionNotTrashed(s); return rewindOnly(sessions, s.id, int(item, 'mensaje'), hash === undefined ? {} : { hash: str(hash, 'huella', 64) }); },
    'sessions.rewindInfo': ({ id, item }) => rewindInfo(sessions, sessions.must(str(id, 'conversación', 64)).id, int(item, 'mensaje')),
    'sessions.settle': ({ id, settled }) => sessions.update(sessions.must(str(id, 'conversación', 64)).id, { settled: settled !== false }),
    // full-access chats are the PC's alone: their commands are not listed to a phone or a browser (only an explicit desktop principal sees them)
    'approvals.list': (_params, principal) => sessions.allPendingApprovals().filter((a) => principal?.channel === 'desktop' || !isTotalSession(board, a.session_id)),
    'mentions.options': () => mentionOptions(board, sessions),
    'schedules.list': () => listSchedules(board).map((s) => ({ ...s, when: describeSchedule({ ...s, hours: s.at_time }), previewHash: scheduleHash(s) })),
    // only this PC's window may loosen the permission level of a schedule (src/domain/schedules/schedules.mjs, clampAutonomy)
    'schedules.create': (p, principal) => withHash(createSchedule(board, { project: project(p.project).name, title: str(p.title, 'título', 120), description: str(p.description, 'descripción', 8000), agent: oneOf(p.agent, [...AGENT_IDS, 'any'], 'agente', 'any'), model: str(p.model, 'modelo', 80, { optional: true }) || null,
      readonly: Boolean(p.readonly), every: oneOf(p.every, EVERY, 'frecuencia'), at_time: str(p.at_time, 'hora', 16, { optional: true }) || '09:00', weekdays: Array.isArray(p.weekdays) ? p.weekdays.map(Number) : [], hours: Number(p.hours) || 6, same_chat: p.same_chat === true,
      month_day: p.month_day == null ? undefined : Number(p.month_day), tz: str(p.tz, 'zona horaria', 64, { optional: true }) || null, autonomy: oneOf(p.autonomy, AUTONOMY, 'permiso', undefined), notify_mobile: p.notify_mobile !== false, publish: p.publish === true }, 'usuario', { desktop: principal?.channel === 'desktop' })),
    // every field create takes may change, checked the same way; absent = unchanged
    'schedules.update': (p, principal) => withHash(updateSchedule(board, int(p.id, 'programada'), {
      enabled: p.enabled, approved: p.approve === true, hash: p.hash, title: p.title, description: p.description,
      ...(p.project != null ? { project: project(p.project).name } : {}), ...(p.agent != null ? { agent: oneOf(p.agent, [...AGENT_IDS, 'any'], 'agente') } : {}), ...(p.model !== undefined ? { model: str(p.model, 'modelo', 80, { optional: true }) || null } : {}),
      ...(p.readonly !== undefined ? { readonly: p.readonly === true } : {}), ...(p.every != null ? { every: oneOf(p.every, EVERY, 'frecuencia') } : {}), ...(p.at_time != null ? { at_time: str(p.at_time, 'hora', 16) } : {}),
      ...(p.hours != null ? { hours: Number(p.hours) || 6 } : {}), ...(Array.isArray(p.weekdays) ? { weekdays: p.weekdays.map(Number) } : {}), ...(p.month_day != null ? { month_day: Number(p.month_day) } : {}),
      ...(p.tz !== undefined ? { tz: str(p.tz, 'zona horaria', 64, { optional: true }) || null } : {}), ...(p.same_chat !== undefined ? { same_chat: p.same_chat === true } : {}), ...(p.notify_mobile !== undefined ? { notify_mobile: p.notify_mobile === true } : {}),
      ...(p.autonomy !== undefined ? { autonomy: oneOf(p.autonomy, AUTONOMY, 'permiso', null) } : {}), ...(p.publish !== undefined ? { publish: p.publish === true } : {})
    }, { desktop: principal?.channel === 'desktop' })),
    'schedules.remove': ({ id }) => removeSchedule(board, int(id, 'programada')),
    // An unapproved schedule runs only with the fingerprint of what was seen, as approving it does.
    'schedules.run': ({ id, hash }) => {
      const s = getSchedule(board, int(id, 'programada')) ?? fail(tr('msg.api.noScheduled'));
      if (!s.approved) {
        if (typeof hash !== 'string' || !hash) fail(tr('msg.schedules.needsHash'));
        if (hash !== scheduleHash(s)) fail(tr('msg.schedules.changedSince'));
      }
      return runSchedule(board, s, 'usuario');
    },
    'tasks.review': ({ id, agent, focus }) => scheduler.createReview(board.task(int(id, 'tarea')) ?? fail(tr('msg.api.noTaskThat')), { actor: 'usuario', agent: oneOf(agent, AGENT_IDS, 'agente', null), focus: str(focus, 'foco', 500, { optional: true }) }),
    'projects.review': ({ name, agent, focus }) => scheduler.reviewProject(project(name).name, { actor: 'usuario', agent: oneOf(agent, AGENT_IDS, 'agente', null), focus: str(focus, 'foco', 500, { optional: true }) }),
    'projects.securityReview': ({ name, agent }) => scheduler.securityReview(project(name).name, { actor: 'usuario', agent: oneOf(agent, AGENT_IDS, 'agente', null) }),
    // «Compactar» in a direct conversation: the agent's own compaction (Claude /compact, Codex thread/compact/start).
    'sessions.compact': ({ id }) => sessions.compact(sessions.must(str(id, 'conversación', 64)).id),
    // one subagent of the running turn: «stop» or «background» (sessions.subagent says when the agent cannot)
    'sessions.subagent': ({ id, tool, action }) => sessions.subagent(str(id, 'conversación', 64), str(tool, 'subagente', 200), oneOf(action, ['stop', 'background'], 'acción')),
    // «/side» chats of a conversation: ask (a new one, or the next question of `side`), list, close
    'sessions.sideAsk': ({ id, text, side }) => sessions.side.ask(str(id, 'conversación', 64), str(text, 'pregunta', 4000), side === undefined || side === null ? null : str(side, 'lateral', 64)),
    // the user began to type: the proposed next message is no longer wanted (suggest.mjs)
    'sessions.suggestCancel': ({ id }) => ({ ok: sessions.suggest.cancel(str(id, 'conversación', 64)) }),
    'sessions.sides': ({ id }) => sessions.side.list(str(id, 'conversación', 64)),
    'sessions.sideClose': ({ side }) => sessions.side.close(str(side, 'lateral', 64)),
    'sessions.stop': ({ id }) => { const s = sessions.must(str(id, 'conversación', 64)); if (s.kind === 'task') return scheduler.cancel(s.task_id, 'usuario'); return sessions.stop(s.id); },
    'sessions.update': async ({ id, title, model, reasoning, permission, archived, account }) => {
      const s = sessions.must(str(id, 'conversación', 64));
      // a chat taken out of the archive gets back the worktree that was removed when it was archived
      // (if it cannot be brought back the chat still comes out, and the user is told)
      if (archived === false && s.archived) { try { await chatTrees.ensure(s.id); } catch (error) { board.notice(tr('msg.chatWt.restoreFailed', { title: s.title, error: error.message }), 'warning'); } }
      if (s.kind === 'task' && (model !== undefined || permission !== undefined || reasoning !== undefined)) fail(tr('msg.api.taskModelFromTask'));
      const fields = {};
      if (title !== undefined) fields.title = oneLine(str(title, 'título', 80), 80);
      if (model !== undefined) fields.model = str(model, 'modelo', 80, { optional: true }) || null;
      if (reasoning !== undefined) fields.reasoning = oneOf(reasoning, REASONING_LEVELS, 'razonamiento');
      // Only a level the model takes (the conversation's, or the one chosen now): one asked for now that it lacks is
      // refused; a saved one the new model lacks drops to the closest it takes.
      if (reasoning !== undefined || model !== undefined) {
        const takes = levelsOf(modelCatalog(board), s.agent, fields.model !== undefined ? fields.model : s.model, s.account);
        const now = fields.reasoning ?? s.reasoning;
        if (takes.length && !takes.includes(now)) {
          if (reasoning !== undefined) fail(tr('msg.api.reasoningUnavailable'));
          fields.reasoning = nearestLevel(now, takes);
        }
      }
      // into or out of «total» only through grants.mjs (password, audit log, lock).
      if (permission !== undefined && (permission === 'total' || s.permission === 'total') && permission !== s.permission) fail(tr('msg.grants.totalNeedsPassword'));
      if (permission !== undefined) fields.permission = oneOf(permission === 'leer' ? 'plan' : permission, [...CHAT_MODES, 'probar', 'total'], 'permiso');
      if (archived !== undefined) fields.archived = Boolean(archived);
      // The account of a chat (also from a phone): 'auto' leaves the one in use and lets it move between turns; an id fixes it.
      // With a turn running it waits for the end of that turn.
      if (account !== undefined) {
        if (s.kind === 'task') fail(tr('msg.api.taskModelFromTask'));
        const pick = requireBrainAccount(str(account, 'cuenta', 40, { optional: true }) || 'auto', s.agent);
        fields.account_fixed = pick.account_fixed;
        if (pick.account) fields.account = pick.account;
      }
      return sessions.update(s.id, fields);
    },
    // «Esperar» on a chat whose fixed account is at its limit: what it held goes when the limit ends.
    'sessions.holdWait': ({ id }) => sessions.holdWait(str(id, 'conversación', 64)),
    'sessions.remove': ({ id }) => sessions.remove(str(id, 'conversación', 64)),
    // the worktrees of direct chats (src/engine/chat-worktrees.mjs)
    'worktrees.branches': ({ project: name }) => chatTrees.branches(project(name).path),
    'worktrees.status': ({ id }) => chatTrees.status(str(id, 'conversación', 64)),
    // Every record, with what is left of its chat: Settings lists the copies of chats that are gone or archived.
    'worktrees.list': () => chatTrees.all().map((r) => { const s = sessions.get(r.id); return { ...r, gone: !fs.existsSync(r.path), chat: s ? { title: s.title, archived: Boolean(s.archived) } : null }; }),
    // Never loses work unasked: a folder with changes not committed stays unless force (the user confirmed it).
    'worktrees.discard': async ({ id, force, branch, fingerprint }) => {
      const sid = str(id, 'conversación', 64);
      const r = await chatTrees.release(sid, { force: force === true, branch: oneOf(branch, ['auto', 'keep', 'delete'], 'rama', 'auto'), fingerprint: typeof fingerprint === 'string' ? fingerprint.slice(0, 80) : null });
      if (r.none) fail(tr('msg.chatWt.none'));
      if (r.removed) board.changed('sessions');
      return r;
    },
  };
  // clientId: a retry of the same message gets the first result instead of a second message.
  const sent = createDedupe();
  const send = methods['sessions.send'];
  methods['sessions.send'] = (params, principal) => (params == null ? send(params, principal) : sent.once(`session:${principal?.device ?? 'desktop'}:${conversationKey(params.id)}`, params.clientId, () => send(params, principal)));
  return methods;
}
