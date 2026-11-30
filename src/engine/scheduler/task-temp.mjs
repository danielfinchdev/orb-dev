// A temporary folder of its own for every task run: where the agent can write and delete freely (also in a read-only task)
// without asking, because nothing of the project or of anyone else is in it. Under the OS temp folder, outside Orb's data and
// outside every project; the guard (src/domain/security/guard/task-scope.mjs) is told its exact path by the engine and never
// by the agent. It is removed when the task ends for good; one that waits to be resumed keeps it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TASK_TEMP_PARENT, taskTempRoot } from '../../domain/security/guard/task-scope.mjs';

export const LEFTOVER_MS = 7 * 24 * 3600_000;
// where the folders are made: <real OS temp>/orb-tareas (made here when it is not there yet)
export function taskTempBase() {
  const base = path.join(fs.realpathSync.native(os.tmpdir()), TASK_TEMP_PARENT);
  fs.mkdirSync(base, { recursive: true });
  const real = fs.realpathSync.native(base);
  if (fs.lstatSync(base).isSymbolicLink() || path.relative(path.dirname(real), real) !== TASK_TEMP_PARENT) throw new Error(`${TASK_TEMP_PARENT} is not a plain folder`);
  return real;
}
// The environment an agent runs with so its own temporary files go there; and the line of its brief that says so.
export const taskTempEnv = (dir) => (dir ? { TEMP: dir, TMP: dir, TMPDIR: dir, ORB_TASK_TEMP: dir } : {});
export const taskTempBrief = (dir) => (dir ? `Carpeta temporal de esta tarea: ${dir} (en TEMP, TMP, TMPDIR y ORB_TASK_TEMP). Puedes crear, escribir y borrar dentro sin pedir permiso, también en una tarea de solo lectura; se borra al terminar la tarea.` : '');

// A new folder for a task run: <base>/<task id>-<random>, a real folder that is not a link.
export function createTaskTemp(taskId, base = taskTempBase()) {
  const dir = fs.mkdtempSync(path.join(base, `${Number(taskId) || 0}-`));
  if (!taskTempRoot(dir)) { try { fs.rmdirSync(dir); } catch { /* left to the clean-up */ } throw new Error('the task folder could not be made safely'); }
  return fs.realpathSync.native(dir);
}
// Removes a task's folder and what is in it, never following a link: a link (or junction) inside is taken away itself and
// what it points to is left alone. Refuses anything whose real path is not one level under orb-tareas. → whether it is gone.
export function removeTaskTemp(dir, base) {
  try {
    const parent = base ?? taskTempBase();
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
    if (fs.lstatSync(dir, { throwIfNoEntry: false }) == null) return true;
    if (fs.lstatSync(dir).isSymbolicLink()) return false;
    const real = fs.realpathSync.native(dir);
    const rel = path.relative(parent, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) return false;
    wipe(real);
    return !fs.existsSync(real);
  } catch { return false; }
}
function wipe(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const st = fs.lstatSync(full);
    // a link or junction is unlinked as it is: its target is never entered
    if (st.isSymbolicLink() || (process.platform === 'win32' && st.isDirectory() && isReparse(full))) { unlinkLink(full); continue; }
    if (st.isDirectory()) wipe(full); else fs.unlinkSync(full);
  }
  fs.rmdirSync(dir);
}
// a Windows junction shows as a plain directory to lstat in some Node versions: its real path differs from its own path
function isReparse(full) { try { return path.relative(fs.realpathSync.native(path.dirname(full)), fs.realpathSync.native(full)) !== path.basename(full); } catch { return false; } }
function unlinkLink(full) { try { fs.unlinkSync(full); } catch { fs.rmdirSync(full); } }

// ---- a task's folder, remembered in the board's settings so a resumed run and a restarted engine find the same one
const key = (taskId) => `task_temp:${taskId}`;
export function ensureTaskTemp(board, taskId) {
  const saved = board.settingJson(key(taskId));
  if (saved?.dir && taskTempRoot(saved.dir)) return saved.dir;
  const dir = createTaskTemp(taskId);
  board.settingJson(key(taskId), { dir, at: new Date().toISOString() });
  return dir;
}
export function currentTaskTemp(board, taskId) {
  const saved = board.settingJson(key(taskId));
  return saved?.dir && taskTempRoot(saved.dir) ? saved.dir : null;
}
// The task ended for good: its folder goes. A folder that could not be removed now stays remembered (the leftover clean-up
// takes it later).
export function dropTaskTemp(board, taskId) {
  const saved = board.settingJson(key(taskId));
  if (!saved?.dir) return false;
  const gone = removeTaskTemp(saved.dir);
  if (gone) board.settingJson(key(taskId), null);
  return gone;
}
// At start: folders of tasks that are over (or gone), older than a week, are removed; the ones of tasks that may still be
// resumed are kept whatever their age. Only direct children of orb-tareas, never entered through a link.
export function cleanLeftoverTaskTemps(board, { now = Date.now(), maxAgeMs = LEFTOVER_MS } = {}) {
  let removed = 0;
  let base;
  try { base = taskTempBase(); } catch { return 0; }
  const live = new Set();
  for (const row of board.all("SELECT key FROM settings WHERE key >= 'task_temp:' AND key < 'task_temp;' AND value <> ''")) {
    const id = Number(row.key.slice('task_temp:'.length));
    const task = board.task(id);
    const saved = board.settingJson(row.key);
    if (task && !['done', 'failed', 'cancelled'].includes(task.status) && saved?.dir) live.add(path.resolve(saved.dir).toLowerCase());
    else if (!task) board.settingJson(row.key, null);
  }
  let names = [];
  try { names = fs.readdirSync(base); } catch { return 0; }
  for (const name of names) {
    const full = path.join(base, name);
    try {
      const st = fs.lstatSync(full);
      if (live.has(full.toLowerCase())) continue;
      if (now - st.mtimeMs < maxAgeMs) continue;
      if (st.isSymbolicLink()) { unlinkLink(full); removed++; continue; }
      if (st.isDirectory() && removeTaskTemp(full, base)) removed++;
    } catch { /* busy or gone: the next start tries again */ }
  }
  return removed;
}
