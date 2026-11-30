// Kept only until the engine stops importing it (src/engine/scheduler/task-temp.mjs); the guard does not read it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const TASK_TEMP_PARENT = 'orb-tareas';

export function taskTempRoot(dir) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return null;
  try {
    if (fs.lstatSync(dir).isSymbolicLink()) return null;
    const real = fs.realpathSync.native(dir);
    if (!fs.statSync(real).isDirectory()) return null;
    const base = fs.realpathSync.native(path.join(fs.realpathSync.native(os.tmpdir()), TASK_TEMP_PARENT));
    const rel = path.relative(base, real);
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) return null;
    return { dir: real, root: real };
  } catch { return null; }
}
