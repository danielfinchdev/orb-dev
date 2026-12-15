// Whether a folder under core\copias\aisladas that Orb's own records do not know can go. The records alone cannot say:
// with a new or restored database every copy looks abandoned, so the copy and its repository are asked instead. Whatever
// cannot be established counts as «keep»: a folder left behind costs disk space, a deleted one may be somebody's work.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gitAsyncWith } from '../../platform/git.mjs';
import { regenerable } from '../chat-worktrees.mjs';

const gone = (error) => error?.code === 'ENOENT' || error?.code === 'ENOTDIR';
// true, false, or null when the disk does not say (locked, no permission…).
const exists = (file) => { try { fs.statSync(file); return true; } catch (error) { return gone(error) ? false : null; } };
const TIMEOUT = 20_000; // per copy; whatever takes longer is kept

// → { orphan, reason }: the reason is for the engine's log. Reading a big copy takes seconds, so git runs off the event loop.
export async function inspectCopy(dir) {
  const keep = (reason) => ({ orphan: false, reason });
  const dot = path.join(dir, '.git');
  let text;
  try {
    if (!fs.lstatSync(dot).isFile()) return keep('tiene su propio repositorio');
    text = fs.readFileSync(dot, 'utf8');
  } catch (error) {
    // git takes the pointer away when it removes a worktree whose folder was locked: what is left is debris.
    return gone(error) ? { orphan: true, reason: 'sin repositorio' } : keep(`no se puede leer su .git: ${error.message}`);
  }
  const target = /^gitdir:\s*(.+?)\s*$/m.exec(text)?.[1];
  if (!target) return keep('su .git no se entiende');
  const admin = path.resolve(dir, target); // <repository>\.git\worktrees\<name>
  const registered = exists(admin);
  if (registered === null) return keep('no se puede consultar su repositorio');
  if (registered) return keep('su repositorio la tiene registrada');
  const list = path.dirname(admin); const common = path.dirname(list);
  if (path.basename(list).toLowerCase() !== 'worktrees' || `${common}${path.sep}`.toLowerCase().startsWith(`${path.resolve(dir)}${path.sep}`.toLowerCase())) return keep('su .git no es el de una copia');
  // A repository that is not there may have been moved or be on a drive that is not plugged in.
  if (!exists(path.join(common, 'HEAD')) || !exists(path.join(common, 'objects'))) return keep('no se encuentra su repositorio');
  return await allCommitted(dir, common) ? { orphan: true, reason: 'su repositorio ya no la registra' } : keep('puede tener cambios sin guardar en commits');
}

// git forgot this worktree, and with it the commit it was on, so «git status» cannot answer here. The copy is safe to
// remove only when its files are exactly those of a branch or tag: the same paths with the same content, so a deletion or
// a rename counts as work too. An ignored file (.env, a local database) is in no commit and counts as work unless a tool
// rebuilds it, as in the chats' worktrees. Orb's own snapshots (refs/orb) do not count: they expire. Read only.
async function allCommitted(dir, common) {
  const until = Date.now() + TIMEOUT; // for all the calls together
  // An index that does not exist is an empty one: every file is listed, whatever the main folder's index holds.
  const env = { GIT_INDEX_FILE: path.join(os.tmpdir(), `orb-no-index-${process.pid}-${Date.now()}`) };
  // → the output, or null when git failed, ran out of time or could not read something (it only warns then, and exits 0).
  const ask = async (args, { input, quiet = true } = {}) => {
    const timeout = until - Date.now(); if (timeout <= 0) return null;
    const r = await gitAsyncWith(dir, { env, input, timeout }, '-c', 'core.longpaths=true', `--git-dir=${common}`, `--work-tree=${dir}`, ...args);
    return r.status === 0 && !(quiet && r.stderr.trim()) ? r.stdout : null;
  };
  const others = async (...flags) => (await ask(['ls-files', '-z', '--others', '--exclude-standard', ...flags]))?.split('\0').filter(Boolean) ?? null;
  const ignored = await others('--ignored', '--directory');
  if (!ignored || ignored.some((n) => !regenerable(n))) return false;
  const names = await others();
  if (!names) return false;
  if (!names.length) return true;
  if (names.some((n) => /[\r\n]/.test(n))) return false; // the names are handed over one per line
  // (hash-object may warn about line endings: not a reason to keep)
  const ids = (await ask(['hash-object', '--stdin-paths'], { input: `${names.join('\n')}\n`, quiet: false }))?.split('\n').filter(Boolean);
  if (ids?.length !== names.length) return false;
  const here = new Map(names.map((n, i) => [n, ids[i]]));
  const tips = await ask(['for-each-ref', '--format=%(objectname)', 'refs/heads', 'refs/tags', 'refs/remotes']);
  for (const tip of new Set(tips?.split('\n').filter(Boolean) ?? [])) {
    const tree = await ask(['ls-tree', '-r', '-z', '--full-tree', tip]);
    if (tree === null) return false;
    // «mode type id<TAB>path»
    const files = tree.split('\0').filter(Boolean).map((l) => { const tab = l.indexOf('\t'); return [l.slice(tab + 1), l.slice(0, tab).split(' ')[2]]; });
    if (files.length === here.size && files.every(([name, id]) => here.get(name) === id)) return true;
  }
  return false;
}
