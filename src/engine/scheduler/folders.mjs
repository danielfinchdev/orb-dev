// Work done in an isolated copy, joined back into the project folder (and the copy dropped).
// Part of the Scheduler (index.mjs adds these methods to it).
import fs from 'node:fs';
import path from 'node:path';
import { ctx, tr } from '../../platform/context.mjs';
import { gitAsync, repoRootAsync, REF_PREFIX } from '../../platform/git.mjs';
import { integrateIntoAsync } from '../../domain/tasks/checkpoints.mjs';
import { lastLaunchId, mergedByHand, partialJoin } from './run-id.mjs';
import { oneLine } from '../../shared/text.mjs';
import { stopCopy, forgetCopy, sameAsCopied } from '../copy-ready.mjs';
import { regenerable, porcelainZ } from '../chat-worktrees.mjs';
import { ATTACH_DIR } from '../sessions.mjs';

const ATTACH_RE = new RegExp(`(^|/)${ATTACH_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(/|$)`);

export class FoldersPart {
  // ---- work done alongside others, joined into the project folder
  // Whether a task's work is waiting to be joined into this project's folder (it then holds the folder like a writer).
  integrating(project) {
    // Not one a task is joining by hand (info.by): that task is the writer.
    // Only a finished one: a task sent back to work (a follow-up) is joined again when it is done.
    return this.pendingJoins().some(({ task, info }) => task?.project === project.name && task.status === 'done' && !task.pid && !info?.by);
  }
  pendingJoins() {
    return this.board.all("SELECT key, value FROM settings WHERE key >= 'integrate:' AND key < 'integrate;' AND value <> ''").map((row) => {
      let info = null; try { info = JSON.parse(row.value); } catch { /* broken: dropped below */ }
      const id = Number(row.key.slice('integrate:'.length));
      return { id, info, task: this.board.task(id) };
    });
  }
  // Joins every finished copy whose folder has no task writing in it now. Clean: the files land in the folder, with the
  // same undo as a "carpeta" task, and the copy and its branch go. Conflict: nothing is touched; a task joins it by hand.
  // Git runs off the event loop. What needs no git (closing broken or abandoned rows, a join done by hand) is done before
  // the first await; each project with copies to join is held while they are joined, one after another.
  // own: the task whose close is calling (it is still in this.finishing, but joining its own copy is part of closing it).
  async integratePending({ own = null } = {}) {
    const { board } = this;
    const groups = new Map();
    for (const { id, info, task } of this.pendingJoins()) {
      if (!task || !info || task.status === 'cancelled') { board.settingJson(`integrate:${id}`, null); continue; }
      if (info.by) { this.joinedBy(task, info); continue; }
      if (task.status !== 'done' || task.pid || this.running.has(id) || this.joining.has(id) || (this.finishing.has(id) && id !== own)) continue;
      const project = board.project(task.project); if (!project) continue;
      // A close, another join or «Deshacer» is working in that folder: the next pass will do it.
      if (this.held(project.name)) continue;
      // Nobody working in the folder: neither a writer nor one that is reading or testing it (files must not change under it).
      const busy = [...this.running.keys()].map((rid) => board.task(rid)).some((t) => t && !t.branch && t.workdir && path.resolve(t.workdir) === path.resolve(project.path));
      if (busy) continue;
      if (!groups.has(project.name)) groups.set(project.name, []);
      groups.get(project.name).push({ id, project });
    }
    const jobs = [];
    if (this.closing) return; // the app is shutting down: no new join starts
    for (const [name, items] of groups) {
      const release = this.hold(name);
      const job = (async () => {
        await null; // the entries of this.joining are set right after this starts, so they are never set after it ended
        try {
          for (const { id, project } of items) {
            // Read again: the task may have moved on while the ones before it were joined.
            const task = board.task(id); const info = board.settingJson(`integrate:${id}`);
            if (!task || !info || info.by || task.status !== 'done' || task.pid || this.running.has(id)) continue;
            try { await this.integrate(task, project, info); } catch (error) { this.log(`unir #${id}: ${error.stack}`); }
          }
        } finally { release(); }
      })();
      for (const { id } of items) this.joining.set(id, job);
      job.finally(() => { for (const { id } of items) if (this.joining.get(id) === job) this.joining.delete(id); });
      jobs.push(job);
    }
    await Promise.all(jobs);
  }
  // Why a copy must not be removed yet: work in it that is not on its branch (uncommitted, or committed elsewhere) would be
  // lost with it. '' when it holds nothing else, or when there is no copy.
  async copyAtRisk(task) {
    if (!task.branch || !task.workdir || !fs.existsSync(task.workdir)) return '';
    const g = (...args) => gitAsync(task.workdir, {}, ...args);
    const head = await g('symbolic-ref', '-q', '--short', 'HEAD');
    if (head.stdout.trim() !== task.branch) return tr('sys.scheduler.wrongBranch', { head: head.stdout.trim() || 'HEAD', branch: task.branch, dir: task.workdir });
    const status = await g('status', '--porcelain=v1', '-z', '-uall');
    if (status.status !== 0) return tr('sys.scheduler.gitStatusFailed', { error: oneLine(status.stderr, 200) });
    const left = status.stdout.split('\0').filter(Boolean).filter((e) => !ATTACH_RE.test(e.slice(3)));
    // Ignored files too (.env, a local database the agent made): removing the copy would delete them. Only what a tool
    // rebuilds, and what Orb itself copied in unchanged, is not work.
    const ig = await g('status', '--porcelain=v1', '-z', '--ignored=matching');
    if (ig.status !== 0) return tr('sys.scheduler.gitStatusFailed', { error: oneLine(ig.stderr, 200) });
    const cwd = this.board?.setting(`copycwd:${task.id}`) || task.workdir;
    const mine = (q) => Boolean(this.board) && sameAsCopied(this.board, cwd, path.relative(cwd, path.join(task.workdir, q)).split(path.sep).join('/'), path.join(task.workdir, q));
    const hidden = porcelainZ(ig.stdout).filter((e) => e.xy === '!!').map((e) => e.path).filter((q) => !regenerable(q) && !mine(q) && !ATTACH_RE.test(q)).map((q) => `${q} (ignored)`);
    const all = [...left.map((e) => e.slice(3)), ...hidden];
    return all.length ? tr('sys.scheduler.copyUnsaved', { list: oneLine(all.slice(0, 5).join(', '), 200), dir: task.workdir }) : '';
  }
  // The copy stays and the task waits for review: nothing is removed and the join row is closed.
  keepCopy(task, why) {
    const { board } = this;
    board.settingJson(`integrate:${task.id}`, null);
    board.patch(task.id, { status: 'blocked', result: oneLine(why, 1000) }, 'orb', 'integrate.kept');
    board.addChat('system', why, { task: task.id });
    board.notice(why, 'warning');
  }
  async integrate(task, project, info) {
    const { board } = this;
    const run = lastLaunchId(board, task.id); // the run being joined, read before the awaits
    const repo = await repoRootAsync(project.path);
    const tip = task.branch ? (await gitAsync(repo, {}, 'rev-parse', '--verify', '--quiet', task.branch)).stdout.trim() : '';
    // Nothing to join: this run changed no files, so the undo point kept from an earlier run is still true for the current
    // one. Marking it keeps a phone that sends the checkpointId from being told «not ready» for ever.
    const keepPoint = () => {
      const key = `checkpoint:${task.id}`; const cp = board.settingJson(key);
      if (cp?.after && cp.after.run !== run) board.settingJson(key, { ...cp, after: { ...cp.after, run } });
    };
    if (!tip) { if (!mergedByHand(board, task.id)) keepPoint(); board.settingJson(`integrate:${task.id}`, null); board.event(task.id, 'orb', 'integrate.skipped', 'no hay rama que unir'); return; }
    if (tip === info.base) {
      const risk = await this.copyAtRisk(task);
      if (risk) return this.keepCopy(task, risk);
      keepPoint(); this.dropCopy(task, project); board.settingJson(`integrate:${task.id}`, null); board.event(task.id, 'orb', 'files.changed', 'ningún archivo'); return;
    }
    // A throw while writing (a folder where a file goes, a locked file) is a failed join like any other, so the retry and
    // the hand join apply instead of the same exception on every tick.
    let out;
    try { out = await integrateIntoAsync(repo, { base: info.base, tip }); } catch (error) { out = { ok: false, error: error.message }; }
    // Read again after the awaits: a join closed meanwhile writes nothing more, unless files were already written: then
    // they are noted anyway, so «Deshacer» can give them back.
    if (!board.settingJson(`integrate:${task.id}`)) {
      this.log(`unir #${task.id}: la unión se cerró mientras se hacía${out.ok ? '; sus archivos ya estaban escritos y se anotan' : ''}`);
      if (!out.ok) return;
    }
    if (out.ok) {
      // Undo works as for a task that wrote in the folder: back to the folder as it was right before joining.
      await gitAsync(repo, {}, 'update-ref', `${REF_PREFIX}/t${task.id}-antes-de-unir`, out.before);
      await gitAsync(repo, {}, 'update-ref', `${REF_PREFIX}/t${task.id}-despues`, out.after);
      const head = (await gitAsync(repo, {}, 'rev-parse', 'HEAD')).stdout.trim();
      board.settingJson(`checkpoint:${task.id}`, { before: { kind: 'git', repo, ref: `${REF_PREFIX}/t${task.id}-antes-de-unir`, commit: out.before }, after: { kind: 'git', repo, commit: out.after, run }, head, remotes: null, joined: true });
      board.event(task.id, 'orb', 'files.changed', out.changed.length ? out.changed.slice(0, 60).map((c) => `${c.status} ${c.path}`).join(', ') + (out.changed.length > 60 ? ` … y ${out.changed.length - 60} más` : '') : 'ningún archivo');
      const risk = await this.copyAtRisk(task);
      if (risk) { this.log(`unir #${task.id}: copia conservada: ${risk}`); board.notice(risk, 'warning'); }
      else this.dropCopy(task, project); // not waited for: the removal runs off the event loop and the project is not held meanwhile
      board.settingJson(`integrate:${task.id}`, null); board.setting(`integrate_error_at:${task.id}`, '');
      board.event(task.id, 'orb', 'task.integrated', `unida a la carpeta (${out.changed.length} archivo(s))`);
      board.notice(tr('msg.scheduler.joined', { id: task.id, title: oneLine(task.title), n: out.changed.length, name: project.name }), 'success');
      return;
    }
    if (!out.conflicts?.length) {
      // git could not do it (not a conflict): tried again on the next ticks; after a couple of minutes a task joins it by
      // hand, so the project is never held for ever (its dependents wait for the join).
      const first = Number(board.setting(`integrate_error_at:${task.id}`) || 0) || Date.now();
      if (!board.setting(`integrate_error_at:${task.id}`)) board.setting(`integrate_error_at:${task.id}`, String(first));
      if (board.setting(`integrate_error:${task.id}`) !== out.error) { board.setting(`integrate_error:${task.id}`, out.error); board.event(task.id, 'orb', 'integrate.error', out.error); this.log(`unir #${task.id}: ${out.error}`); }
      if (Date.now() - first < (Number(process.env.ORB_JOIN_RETRY_MS) || 120_000)) return;
      out.conflicts = [tr('msg.scheduler.joinFailedFiles', { error: oneLine(out.error, 200) })];
    }
    // Both changed the same lines: a task (the same agent when it can) joins it by hand, in the folder, in its turn.
    const agent = task.assigned_to && board.availableAgents()?.includes(task.assigned_to) ? task.assigned_to : 'any';
    const join = board.createTask({ project: project.name, agent, mode: 'carpeta', level: 'normal', internal: true, conversation_id: board.conversationOfTask(task.id), ...(task.autonomy === 'preguntar' ? { autonomy: 'preguntar' } : {}),
      title: tr('msg.scheduler.joinTitle', { id: task.id, title: oneLine(task.title, 60) }),
      description: `La tarea #${task.id} «${oneLine(task.title)}» trabajó a la vez que otras, en una copia aislada (rama ${task.branch}, carpeta ${task.workdir}). Al unir su trabajo a la carpeta del proyecto hay conflicto en: ${out.conflicts.slice(0, 30).join(', ')}.
Lo que hizo esa tarea: ${oneLine(task.result ?? 'sin resumen', 1500)}
Une su trabajo a mano en la carpeta del proyecto (${project.path}): mira qué cambió con \`git diff ${info.base} ${task.branch}\` (o lee los archivos en ${task.workdir}) y aplica esos cambios encima de lo que ya hay en la carpeta, conservando también lo que hicieron las otras tareas. Comprueba que el proyecto sigue funcionando (compila o arranca).
No hagas commit, merge, rebase ni cambies de rama: deja los cambios en los archivos.` }, 'orb');
    board.settingJson(`integrate:${task.id}`, { ...info, by: join.id }); board.setting(`integrate_error_at:${task.id}`, '');
    board.setting(`join_task:${join.id}`, '1');
    // Kept for good (join_task is cleared when the join ends): the engine made it, so it is not one of the assistant's rounds.
    board.setting(`engine_task:${join.id}`, '1');
    board.event(task.id, 'orb', 'integrate.conflict', `conflicto en ${out.conflicts.slice(0, 20).join(', ')}: lo une la tarea #${join.id}`);
    board.notice(tr('msg.scheduler.joinConflict', { id: task.id, join: join.id, list: oneLine(out.conflicts.slice(0, 5).join(', '), 200) }), 'warning');
  }
  // A hand join that was given up (its task failed or was cancelled) may have written part of the work in the folder. This
  // puts the folder back as it was before that join task (what was changed since stays, as in any undo) and, with `retry`,
  // joins the copy again. Without the cleanup first, a retry would pile a second join over the half-done one.
  async settleJoin(taskId, { retry = false } = {}) {
    const { board } = this;
    const task = board.task(taskId); const partial = partialJoin(board, taskId);
    if (!task || !partial) throw new Error(tr('msg.scheduler.noPartialJoin'));
    if (retry && !task.branch) throw new Error(tr('msg.scheduler.noBranch'));
    const wrote = Boolean(board.settingJson(`checkpoint:${partial.by}`)?.before);
    if (wrote) await this.undo(partial.by); // refuses while something runs in the folder; nothing else changes then
    if (retry) {
      board.settingJson(`joinpartial:${taskId}`, null);
      board.settingJson(`integrate:${taskId}`, { base: partial.base });
      board.event(taskId, 'usuario', 'integrate.retry', 'unión a mano deshecha; se vuelve a intentar');
    } else board.event(taskId, 'usuario', 'integrate.cleaned', 'unión a mano deshecha; el trabajo sigue en su rama');
    board.changed('tasks');
    return { cleaned: wrote, retried: retry };
  }
  // The task that joins a conflicting copy by hand: once it is done, the copy goes and the dependents may start.
  joinedBy(task, info) {
    const by = this.board.task(info.by);
    // a join task that failed, was cancelled or is gone would leave the copy pending for ever (its
    // dependents would never start). The work stays in its branch for a «Unir» by hand; the pending join is closed.
    if (!by || ['cancelled', 'failed'].includes(by.status)) {
      this.board.settingJson(`integrate:${task.id}`, null); if (by) this.board.setting(`join_task:${by.id}`, '');
      this.board.event(task.id, 'orb', 'integrate.skipped', by ? `la tarea #${by.id} que la unía terminó en ${by.status}` : `la tarea #${info.by} que la unía ya no existe`);
      // What the join task already wrote stays in the folder, mixed with the rest: kept so it can be cleaned up or tried again.
      const wrote = Boolean(by && this.board.settingJson(`checkpoint:${by.id}`)?.before);
      this.board.settingJson(`joinpartial:${task.id}`, { by: info.by, base: info.base ?? null, run: by ? lastLaunchId(this.board, by.id) : null });
      this.board.notice(tr(wrote ? 'msg.scheduler.joinGaveUpPartial' : 'msg.scheduler.joinGaveUp', { id: task.id, join: info.by, branch: task.branch ?? '?' }), 'warning');
      return;
    }
    if (by.status !== 'done' || by.pid) return;
    const project = this.board.project(task.project);
    if (project) this.dropCopy(task, project);
    this.board.settingJson(`integrate:${task.id}`, null);
    this.board.event(task.id, 'orb', 'task.integrated', `unida a la carpeta por la tarea #${by.id}`);
  }
  // The copy (worktree) and its branch, once their work is in the folder. Only Orb's own copies under core\copias\aisladas.
  // The task is updated at once; the removal runs off the event loop and the returned promise (never rejected) says when it is
  // over, for the callers that must wait for it.
  dropCopy(task, project) {
    const { branch, workdir } = task;
    const inside = workdir && path.resolve(workdir).toLowerCase().startsWith(path.resolve(ctx.paths.worktrees).toLowerCase() + path.sep);
    const g = (...args) => gitAsync(project.path, {}, ...args);
    const removeBranch = async () => { if (branch) await g('branch', '-D', branch); };
    let removal;
    if (inside && fs.existsSync(workdir)) {
      // the agent's own process and the programs it left can still hold the copy's folder open, so git cannot
      // remove it. Close them first; then let git try; if the folder is still locked, delete it with retries, and if even
      // that fails note it as an orphan so the next startup (pruneCopies) clears it.
      try { this.sessions.closeLive(task.session_id); } catch (error) { this.log(`cerrar proceso #${task.id}: ${error.message}`); }
      const removeCopy = async () => {
        stopCopy(workdir); // a preview Orb started in the copy would hold its folder open
        const r = await g('-c', 'core.longpaths=true', 'worktree', 'remove', '--force', workdir);
        if (r.status !== 0) {
          this.log(`quitar copia #${task.id}: ${r.stderr.trim()}`);
          try { await fs.promises.rm(workdir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }); await g('worktree', 'prune'); } catch (error) {
            this.log(`borrar copia #${task.id}: ${error.message}`);
            this.board.settingJson(`orphan_copy:${task.id}`, { path: workdir, at: new Date().toISOString() });
          }
        }
        forgetCopy(this.board, workdir);
        await removeBranch(); // after the copy: git does not delete a branch a worktree still has checked out
      };
      // the programs are stopped asynchronously; the folder and its branch go once that is over.
      let stopping = this.cleaning.get(task.id) ?? null;
      if (!stopping) { try { stopping = this.stopLeftovers(task); } catch (error) { this.log(`parar restos #${task.id}: ${error.message}`); } }
      removal = (stopping ? stopping.then(removeCopy) : removeCopy()).catch((error) => this.log(`quitar copia #${task.id}: ${error.message}`));
    } else removal = removeBranch().catch((error) => this.log(`quitar rama #${task.id}: ${error.message}`));
    // Its copy is gone: a later run starts from the folder as it is then (a fresh base if it works in a copy again).
    this.board.settingJson(`isolated:${task.id}`, null);
    this.board.patch(task.id, { branch: null, workdir: project.path }, 'orb', 'task.copy_removed');
    return removal;
  }
}
