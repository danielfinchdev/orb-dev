// «Compare agents»: the same request to 2-3 agents or models, each in its own isolated copy; the user picks one, an optional
// read-only judge recommends. Part of the Scheduler (index.mjs adds these methods to it).
import { ctx, tr } from '../../platform/context.mjs';
import { AGENT_IDS } from '../../platform/config-file.mjs';
import fs from 'node:fs';
import { git, gitAsync, isGitRepo, repoRoot, repoRootAsync, REF_PREFIX } from '../../platform/git.mjs';
import { statBetweenAsync, snapshotCommit } from '../../domain/tasks/checkpoints.mjs';
import { winnerOf, checkAttempts, groupKey, attemptKey, judgeKey } from '../../domain/tasks/compare.mjs';
import { oneLine } from '../../shared/text.mjs';
import { label } from './common.mjs';

const ENDED = ['done', 'failed', 'blocked', 'cancelled'];
// What closes an attempt for the group: a blocked one (its copy could not be made) may still be retried, so the group waits.
const SETTLED = ['done', 'failed', 'cancelled'];
// A group that is being chosen from or discarded (the phases take awaits) or already closed: nothing else may change it.
const SHUT = ['chosen', 'discarded', 'choosing', 'discarding'];
const STAT_FILES = 40;

export class ComparePart {
  // ---- storage: one setting per group, one per attempt and judge pointing at it
  compareGroup(id) {
    const g = this.board.settingJson(groupKey(Number(id)));
    if (!g) throw new Error(tr('msg.compare.noGroup'));
    return g;
  }
  saveCompare(g, hints = {}) {
    this.board.settingJson(groupKey(g.id), g);
    this.board.changed('compare', { group: g.id, ...hints });
    this.board.changed('tasks');
  }

  // ---- create
  // attempts: [{ agent, model?, reasoning? }]; judge: whether a read-only judge recommends a winner once all have ended.
  // external: made for an agent outside Orb (mcp-external.mjs): every attempt is signed by that client and waits for the owner.
  createCompare({ project: projectName, title, description, attempts: raw, judge = true, external = false, prefill = false }, actor = 'usuario') {
    const { board } = this;
    const project = board.project(projectName);
    if (!project) throw new Error(tr('msg.scheduler.noProject', { projectName }));
    if (!isGitRepo(project.path)) throw new Error(tr('msg.compare.noGit', { name: project.name }));
    const checked = checkAttempts(raw, AGENT_IDS);
    if (checked.error) throw new Error(tr(checked.error[0], checked.error[1]));
    // One starting point for every attempt: what the folder holds now (uncommitted work included), kept by a ref so it is not
    // collected before the last attempt has launched. Without it each copy would start from the folder as it is at its own launch.
    const repo = project.path;
    const head = git(repo, 'rev-parse', '--verify', 'HEAD');
    const snap = snapshotCommit(repoRoot(repo));
    const base = snap?.commit ?? (head.status === 0 ? head.stdout.trim() : null);
    if (!base) throw new Error(tr('msg.compare.noGit', { name: project.name }));
    const created = [];
    try {
      for (const a of checked.attempts) {
        const who = `${label(a.agent)}${a.model ? ` · ${a.model}` : ''}`;
        created.push(board.createTask({ project: project.name, title: tr('msg.compare.attemptTitle', { title: oneLine(title, 150), who }), description, agent: a.agent, model: a.model, reasoning: a.reasoning, mode: 'aislada', external, prefill }, actor));
      }
    } catch (error) {
      for (const t of created) { try { board.cancel(t.id, actor); } catch { /* already gone */ } }
      throw error;
    }
    const id = created[0].id;
    const g = { id, project: project.name, title: oneLine(title, 200), tasks: created.map((t) => t.id), judge: judge !== false && !external, judgeTask: null, winner: null, base, external: Boolean(external), status: 'running', chosen: null, stats: {}, created_at: new Date().toISOString() };
    for (const t of created) board.settingJson(attemptKey(t.id), id);
    git(repo, 'update-ref', this.compareRef(id), base);
    this.saveCompare(g);
    board.event(id, actor, 'compare.created', created.map((t) => `#${t.id}`).join(', '));
    return this.compareSummary(g);
  }

  compareRef(id) { return `${REF_PREFIX}/compare-${id}`; }
  // The starting point is not needed once the group is closed.
  dropCompareRef(g) {
    const project = this.board.project(g.project);
    if (project && fs.existsSync(project.path)) { try { git(project.path, 'update-ref', '-d', this.compareRef(g.id)); } catch { /* the ref is only an anchor */ } }
  }

  compareSummary(g) {
    return { id: g.id, project: g.project, title: g.title, status: g.status, external: Boolean(g.external), tasks: g.tasks, judge: g.judge, judgeTask: g.judgeTask, winner: g.winner, chosen: g.chosen, base: g.base ?? null, awaitingApproval: g.tasks.filter((id) => this.board.task(id)?.status === 'awaiting_approval'), created_at: g.created_at };
  }
  listCompares({ project = null } = {}) {
    return this.board.all("SELECT value FROM settings WHERE key >= 'compare:' AND key < 'compare;' AND value <> ''")
      .map((r) => { try { return JSON.parse(r.value); } catch { return null; } })
      .filter((g) => g && (!project || g.project === project))
      .sort((a, b) => b.id - a.id).map((g) => this.compareSummary(g));
  }

  // What changed in an attempt's branch, from where it started: files with their line counts. null when its branch is gone.
  async attemptStat(task, project, groupBase = null) {
    if (!task.branch) return null;
    try {
      const repo = await repoRootAsync(project.path);
      // The group's starting point (the folder as it was, the user's uncommitted work included) when it is known: against HEAD
      // the user's own work would count as the agent's.
      let base = '';
      if (groupBase && (await gitAsync(repo, {}, 'merge-base', '--is-ancestor', groupBase, task.branch)).status === 0) base = groupBase;
      if (!base) base = (await gitAsync(repo, {}, 'merge-base', task.branch, 'HEAD')).stdout.trim();
      if (!base) return null;
      const stat = await statBetweenAsync(repo, base, task.branch, { maxFiles: STAT_FILES });
      const files = stat.files ?? stat;
      return { base, branch: task.branch, files: files.map(({ status, path, added, removed, binary }) => ({ status, path, added, removed, binary })), more: stat.more ?? 0, added: files.reduce((s, f) => s + f.added, 0), removed: files.reduce((s, f) => s + f.removed, 0) };
    } catch (error) { this.log(`comparar #${task.id}: ${error.message}`); return null; }
  }

  // The group with each attempt as it stands now (state, who, what it changed, what it cost, its review) and the judge.
  async compareInfo(id) {
    const { board } = this;
    const g = this.compareGroup(id);
    const project = board.project(g.project);
    const attempts = [];
    for (const tid of g.tasks) {
      const t = board.task(tid);
      if (!t) { attempts.push({ id: tid, status: 'gone' }); continue; }
      const stat = g.stats?.[tid] ?? (project && t.status === 'done' ? await this.attemptStat(t, project, g.base) : null);
      let usage = null; try { usage = this.runUsage(t); } catch { /* no usage data */ }
      attempts.push({ id: t.id, status: t.status, agent: t.assigned_to ?? t.agent, model: t.model ?? null, reasoning: t.reasoning ?? null, branch: t.branch ?? stat?.branch ?? null, result: oneLine(t.result ?? '', 600),
        stat, usage: usage ? { minutes: Math.round(usage.minutes * 10) / 10, tokens: usage.tokens, costUsd: usage.costUsd } : null, review: board.settingJson(`review:${t.id}`) ?? null, held: Boolean(board.heldInfo(t)),
        winner: g.winner === t.id, chosen: g.chosen === t.id });
    }
    const jt = g.judgeTask ? board.task(g.judgeTask) : null;
    return { ...this.compareSummary(g), attempts, judgeInfo: jt ? { id: jt.id, status: jt.status, agent: jt.assigned_to ?? jt.agent, model: jt.model ?? null, result: oneLine(jt.result ?? '', 1500) } : null };
  }

  // A sensitive brief asks for approval once for the whole group: every attempt shares the same text, so approving (or
  // rejecting) the group decides all the attempts that wait, each signed with its own hash.
  approveCompare({ group, decision }, actor = 'usuario') {
    const { board } = this;
    const g = this.compareGroup(group);
    if (SHUT.includes(g.status)) throw new Error(tr(['chosen', 'choosing'].includes(g.status) ? 'msg.compare.alreadyChosen' : 'msg.compare.alreadyDiscarded'));
    const waiting = g.tasks.filter((id) => board.task(id)?.status === 'awaiting_approval');
    for (const id of waiting) board.approve(id, decision === 'approved' ? 'approved' : 'rejected', actor, board.previewHash(board.task(id)));
    board.changed('compare', { group: g.id });
    return { ok: true, group: g.id, approved: decision === 'approved', tasks: waiting };
  }

  // ---- end of a task: stats of an attempt, the judge when every attempt has ended, the winner when the judge ends
  async onCompareTaskFinished(task) {
    const { board } = this;
    const gid = board.settingJson(attemptKey(task.id));
    if (gid != null) return this.attemptEnded(Number(gid), task);
    const jid = board.settingJson(judgeKey(task.id));
    if (jid != null) {
      const g = board.settingJson(groupKey(jid));
      if (!g || !['done', 'failed', 'blocked'].includes(task.status) || SHUT.includes(g.status)) return;
      if (g.judgeTask !== task.id) return; // an old judge (the group was restarted): its answer is about an old result
      g.winner = task.status === 'done' ? winnerOf(task.result, g.tasks) : null;
      this.saveCompare(g);
      if (g.winner) board.event(g.id, 'orb', 'compare.winner', `#${g.winner}`);
    }
  }
  async attemptEnded(gid, task) {
    const { board } = this;
    if (!ENDED.includes(task.status)) return;
    const first = board.settingJson(groupKey(gid));
    if (!first || SHUT.includes(first.status)) return;
    const project = board.project(first.project);
    // Read before the group is read again: the group is changed with no await between that read and its write.
    const stat = task.status === 'done' && project ? await this.attemptStat(task, project, first.base) : null;
    const g = board.settingJson(groupKey(gid));
    if (!g || SHUT.includes(g.status)) return;
    if (stat) g.stats = { ...g.stats, [task.id]: stat };
    const tasks = g.tasks.map((id) => board.task(id));
    if (tasks.every((t) => !t || SETTLED.includes(t.status) || (t.status === 'blocked' && t.branch))) {
      g.status = 'ready';
      const done = tasks.filter((t) => t?.status === 'done');
      if (g.judge && !g.judgeTask && done.length >= 2) {
        try { g.judgeTask = this.createJudge(g, done).id; board.settingJson(judgeKey(g.judgeTask), g.id); } catch (error) { this.log(`juez de la comparación #${g.id}: ${error.message}`); }
      }
    }
    else g.status = 'running';
    this.saveCompare(g);
  }
  // A choice or a discard the engine was closed in the middle of: a group is never left shut for good. A choice whose
  // attempt was already joined (or is waiting to be) counts as made; anything else is open again.
  recoverCompares() {
    for (const g of this.board.all("SELECT value FROM settings WHERE key >= 'compare:' AND key < 'compare;' AND value <> ''").map((r) => { try { return JSON.parse(r.value); } catch { return null; } })) {
      if (!g || !['choosing', 'discarding'].includes(g.status)) continue;
      const joined = g.status === 'choosing' ? (g.chosen ?? g.tasks.find((id) => this.board.settingJson(`integrate:${id}`) || this.board.settingJson(`checkpoint:${id}`)?.joined)) : null;
      if (joined != null) {
        g.status = 'chosen'; g.chosen = joined;
        // the copies of the other attempts and the anchor ref were not removed when the engine closed
        this.dropAttempts(g, joined).then(() => this.dropCompareRef(g)).catch((error) => this.log(`comparar #${g.id}: ${error.message}`));
      } else g.status = 'ready';
      this.saveCompare(g);
    }
  }
  // An attempt was started again (a retry or a follow-up): the group is not ready any more and its numbers are old.
  compareRestarted(taskId) {
    const gid = this.board.settingJson(attemptKey(taskId));
    const g = gid == null ? null : this.board.settingJson(groupKey(gid));
    if (!g || SHUT.includes(g.status) || (g.status !== 'ready' && !g.stats?.[taskId])) return;
    if (g.stats?.[taskId]) delete g.stats[taskId];
    // the judge's recommendation was about the old result: a new judge is made when the group is ready again
    if (g.judgeTask) { const j = this.board.task(g.judgeTask); if (j && !ENDED.includes(j.status)) { try { this.cancel(j.id, 'usuario'); } catch { /* ended meanwhile */ } } }
    g.winner = null; g.judgeTask = null;
    g.status = 'running';
    this.saveCompare(g);
  }

  createJudge(g, done) {
    const { board } = this;
    const request = board.task(g.tasks[0]);
    const agents = done.map((t) => t.assigned_to ?? t.agent);
    const agent = this.reviewer(agents);
    if (!agent) throw new Error(tr('msg.scheduler.noReviewer'));
    // Another model than the attempts' when it has to be one of their agents: a second opinion, not the same one again.
    const used = new Set(done.map((t) => t.model).filter(Boolean));
    const model = agents.includes(agent) ? (ctx.config.agents[agent]?.models ?? []).find((m) => !used.has(m) && m !== ctx.config.agents[agent]?.defaultModel) ?? null : null;
    const lines = done.map((t) => {
      const s = g.stats?.[t.id];
      const files = s ? tr('msg.compare.judgeStat', { n: s.files.length + (s.more ?? 0), added: s.added, removed: s.removed, list: s.files.slice(0, 12).map((f) => f.path).join(', ') }) : tr('msg.compare.judgeNoStat');
      return tr('msg.compare.judgeAttempt', { id: t.id, who: `${label(t.assigned_to ?? t.agent)}${t.model ? ` (${t.model})` : ''}`, branch: s?.branch ?? t.branch ?? '?', base: s?.base ?? 'HEAD', files, result: oneLine(t.result ?? '', 400) });
    });
    const project = board.project(g.project);
    const judge = board.createTask({ project: g.project, title: tr('msg.compare.judgeTitle', { title: oneLine(g.title, 100) }), agent, model, readonly: true, mode: 'carpeta', depends_on: [],
      description: tr('msg.compare.judgeBrief', { n: done.length, project: g.project, path: project?.path ?? '', request: oneLine(request?.description ?? g.title, 1500), attempts: lines.join('\n'), ids: done.map((t) => `#${t.id}`).join(', ') }) }, 'orb');
    board.setting(`engine_task:${judge.id}`, '1');
    board.notice(tr('msg.compare.judging', { agent: label(agent), id: g.id }), 'info');
    return judge;
  }

  // ---- choose / discard
  // The open group a task is an attempt of (null for any other task, or once the group is shut).
  openGroupOfAttempt(taskId) {
    const gid = this.board.settingJson(attemptKey(taskId)); if (gid == null) return null;
    const g = this.board.settingJson(groupKey(Number(gid)));
    return g && !SHUT.includes(g.status) ? g : null;
  }
  // An attempt's branch was joined by some path other than «choose» (the engine's own «merge»): the group closes as chosen with it,
  // so a second attempt can never be joined too. The other copies go the way chooseAttempt removes them.
  async closeGroupChosen(g, id) {
    const before = g.status;
    g.status = 'choosing'; g.chosen = id; this.saveCompare(g); // the choice is on record before any await, so a close in the middle is recovered as made
    let left = [];
    try { left = await this.dropAttempts(this.compareGroup(g.id), id); } catch (error) { this.log(`comparar #${g.id}: ${error.message}`); }
    let fresh; try { fresh = this.compareGroup(g.id); } catch { return left; }
    fresh.status = 'chosen'; fresh.chosen = id;
    this.dropCompareRef(fresh); this.saveCompare(fresh);
    this.board.event(id, 'usuario', 'compare.chosen', `grupo #${g.id}: joined outside the group (was ${before})`);
    return left;
  }
  // Waits (briefly) for a cancelled attempt to be over: its copy cannot be removed while its process still holds it.
  async attemptStopped(id) {
    for (let i = 0; i < 50 && (this.running.has(id) || this.finishing.has(id)); i++) await new Promise((r) => setTimeout(r, 200));
  }
  // Removes every attempt of the group but `keep`; one that is still working is stopped first. → [{ id, branch, reason }] of the copies that could not be removed.
  async dropAttempts(g, keep = null) {
    const left = [];
    for (const id of g.tasks) {
      if (id === keep) continue;
      let t = this.board.task(id); if (!t) continue;
      if (!ENDED.includes(t.status)) { try { this.cancel(id, 'usuario'); } catch { /* ended meanwhile */ } await this.attemptStopped(id); t = this.board.task(id); }
      if (!t?.branch) continue;
      const branch = t.branch; const project = this.board.project(g.project);
      // The project's folder may be gone: nothing can be removed from it, and it is said instead of failing the whole group.
      if (!project || !fs.existsSync(project.path)) { left.push({ id, branch, reason: tr('msg.compare.folderGone') }); continue; }
      try {
        await this.discardBranch(id, { fromGroup: true });
        // dropCopy logs a failed `git branch -D` and goes on: check the branch is really gone.
        const alive = async () => (await gitAsync(project.path, {}, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`)).status === 0;
        if (await alive()) { await gitAsync(project.path, {}, 'branch', '-D', branch); if (await alive()) left.push({ id, branch, reason: tr('msg.compare.branchStays') }); }
      } catch (error) { left.push({ id, branch, reason: error.message }); this.log(`comparar: no se pudo quitar la copia de #${id}: ${error.message}`); }
    }
    if (g.judgeTask) { const j = this.board.task(g.judgeTask); if (j && !ENDED.includes(j.status)) { try { this.cancel(j.id, 'usuario'); } catch { /* ended meanwhile */ } } }
    return left;
  }

  // The user chose an attempt: its work is joined into the project's folder the way every isolated task's is (the files land
  // in the folder, no commit and no history of its own, with the same «Deshacer»; with conflicts, the usual hand-join task is
  // created) and the other copies are removed.
  // The group is shut (`choosing`, saved) before the first await: a second click, on this attempt or another, finds it shut.
  async chooseAttempt({ group, task: taskId }, actor = 'usuario') {
    const { board } = this;
    const g = this.compareGroup(group);
    if (SHUT.includes(g.status)) throw new Error(tr(['chosen', 'choosing'].includes(g.status) ? 'msg.compare.alreadyChosen' : 'msg.compare.alreadyDiscarded'));
    const id = Number(taskId);
    if (!g.tasks.includes(id)) throw new Error(tr('msg.compare.notInGroup', { id }));
    const task = board.task(id);
    if (!task || task.status !== 'done' || !task.branch) throw new Error(tr('msg.compare.notFinished', { id }));
    if (this.running.has(id) || this.finishing.has(id) || this.joining.has(id)) throw new Error(tr('msg.scheduler.projectBusy'));
    const project = board.project(g.project);
    if (!project) throw new Error(tr('msg.scheduler.noProject', { projectName: g.project }));
    if (this.held(project.name)) throw new Error(tr('msg.scheduler.projectBusy'));
    const before = g.status;
    g.status = 'choosing'; this.saveCompare(g);
    let joined = 'merged'; let joinTask = null; let left = []; let landed = false;
    try {
      // The attempt started from the group's base (the folder with the user's work then), so that is what its changes are joined from.
      let base = g.base;
      if (!base || (await gitAsync(project.path, {}, 'merge-base', '--is-ancestor', base, task.branch)).status !== 0) base = (await gitAsync(project.path, {}, 'merge-base', task.branch, 'HEAD')).stdout.trim();
      board.settingJson(`integrate:${id}`, { base, at: new Date().toISOString() });
      try { await this.integratePending({ own: id }); } catch (error) { board.settingJson(`integrate:${id}`, null); throw error; }
      const info = board.settingJson(`integrate:${id}`);
      joinTask = info?.by ?? null;
      joined = info ? (info.by ? 'conflict' : 'pending') : 'merged';
      landed = true; // from here the choice is made: a later failure never opens the group again (a second join would pile on the first)
      // Re-read: another attempt may have ended while the join was under way.
      const fresh = this.compareGroup(g.id);
      left = await this.dropAttempts(fresh, id);
    } catch (error) {
      if (!landed) { const back = this.compareGroup(g.id); back.status = before; this.saveCompare(back); throw error; }
      this.log(`comparar #${g.id}: la unión está hecha, pero no se pudieron quitar las demás copias: ${error.message}`);
    }
    let fresh; try { fresh = this.compareGroup(g.id); } catch { return { ok: true, group: g.id, chosen: id, joined, joinTask, leftover: left }; } // the project (and its groups) went meanwhile
    fresh.status = 'chosen'; fresh.chosen = id;
    this.dropCompareRef(fresh);
    this.saveCompare(fresh);
    board.event(id, actor, 'compare.chosen', `grupo #${g.id}: ${joined}`);
    return { ok: true, group: g.id, chosen: id, joined, joinTask, leftover: left };
  }

  async discardCompare({ group }, actor = 'usuario') {
    const g = this.compareGroup(group);
    if (SHUT.includes(g.status)) throw new Error(tr(['chosen', 'choosing'].includes(g.status) ? 'msg.compare.alreadyChosen' : 'msg.compare.alreadyDiscarded'));
    const before = g.status;
    g.status = 'discarding'; this.saveCompare(g);
    let left;
    try { left = await this.dropAttempts(g); } catch (error) { const back = this.compareGroup(g.id); back.status = before; this.saveCompare(back); throw error; }
    const fresh = this.compareGroup(g.id);
    fresh.status = 'discarded';
    this.dropCompareRef(fresh);
    this.saveCompare(fresh);
    this.board.event(g.id, actor, 'compare.discarded', `grupo #${g.id}`);
    return { ok: true, group: g.id, leftover: left };
  }
}
