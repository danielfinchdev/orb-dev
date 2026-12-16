// «Volver los archivos a como estaban antes de este mensaje». The folder goes back to the photo taken right before that
// message (turns.mjs › photoBefore). Before anything is written a rescue copy of the folder as it is now is kept, so the
// rewind itself can be undone. Only files change: HEAD, the index, branches and the stash are never touched, and
// ignored or secret-looking files are not in either photo, so they are never read or written. Commits an agent made
// since then stay in the history; their files are what goes back.
import crypto from 'node:crypto';
import { git, gitAsync, REF_PREFIX } from '../../platform/git.mjs';
import { fullSnapshot, undoCheckpoint, undoCheckpointAsync, undoPreviewFiles } from '../tasks/checkpoints.mjs';
import { photoBefore, photoMoved, lastTurnEnd, PHOTO_AT } from './turns.mjs';
import { tr } from '../../platform/context.mjs';

const RESCUE = `${REF_PREFIX}/rescate`;
const KEEP = 10; // rescue copies kept per chat; the oldest go first
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const HASH = /^[0-9a-f]{40,64}$/;
// the item that shows the result is one stored line (20.000 characters): a few paths per list, each clipped
const MAX_PATHS = 20;
const rescueDir = (sid) => { if (!ID.test(String(sid))) throw new Error('conversación no válida'); return `${RESCUE}/${sid}`; };
const cut = (list) => list.slice(0, MAX_PATHS).map((p) => (p.length > 150 ? `…${p.slice(-149)}` : p));

async function prune(repo, sid) {
  const r = await gitAsync(repo, {}, 'for-each-ref', '--format=%(refname)', `${rescueDir(sid)}/`);
  if (r.status !== 0) return;
  const names = r.stdout.split('\n').filter(Boolean).sort((a, b) => Number(a.split('/').pop()) - Number(b.split('/').pop()));
  for (const name of names.slice(0, Math.max(0, names.length - KEEP))) await gitAsync(repo, {}, 'update-ref', '-d', name);
}

// kept: files that already existed when the message was sent, so they stay (not a failure, unlike `skipped`).
// → { rescue, target, ref, restored, removed, skipped, kept } (paths capped; the counts are whole). Throws when no rescue copy can be made.
// messageAt: when the user sent the message (ms). A reused photo is older than the message, and a file that existed when the
// message was sent is kept even if the photo does not hold it.
// The fingerprint of what a rewind would do: the photo it goes back to and each changing file with the blob it has now (read
// from the full snapshot `now`, never from disk). The preview and the rewind that carries its hash must compute the same one.
export async function rewindPlanHash(repo, target, plan, now, end = '') {
  const changing = plan.filter((p) => ['restore', 'remove', 'recreate'].includes(p.action));
  const blobs = new Map();
  if (changing.length && now) {
    const want = new Set(changing.map((p) => p.path));
    const r = await gitAsync(repo, {}, 'ls-tree', '-r', '-z', now);
    for (const row of r.stdout.split('\0')) { const tab = row.indexOf('\t'); if (tab > 0 && want.has(row.slice(tab + 1))) blobs.set(row.slice(tab + 1), row.slice(0, tab).split(' ')[2]); }
  }
  const rows = [...plan].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map((p) => [p.action, p.path, changing.includes(p) ? (blobs.get(p.path) ?? 'absent') : ''].join('\t'));
  return crypto.createHash('sha256').update(JSON.stringify([target, end, rows])).digest('hex').slice(0, 32);
}

// The cutoff for «made after the photo»: see rewindFiles.
async function madeAfterOf(repo, target, messageAt) {
  const msg = (await gitAsync(repo, {}, 'show', '-s', '--format=%ct%n%B', target)).stdout;
  const lines = msg.split(/\r?\n/);
  const exact = Number(lines.find((l) => l.startsWith(PHOTO_AT))?.slice(PHOTO_AT.length));
  const taken = Number(lines[0]);
  const photoAt = exact > 0 ? exact : taken > 0 ? taken * 1000 + 2000 : Infinity;
  return Math.max(photoAt, Number.isFinite(messageAt) ? messageAt : 0);
}

// What «Volver a antes de este mensaje» would do, read only: the plan of every file and the diff of those it changes. The
// folder is read again in full (a photo of it, as an object only: no ref, nothing of the repository's own moves).
// → { hash, files, counts }. Pass `hash` to rewindFiles: it refuses when the plan it would carry out is no longer this one.
export async function previewRewind(cwd, sid, itemId, { messageAt = 0, moves = [] } = {}) {
  if (moves.some((m) => Number(m.item) >= Number(itemId))) throw new Error(tr('msg.copy.rewindMoved'));
  const photo = await photoBefore(cwd, sid, itemId);
  if (!photo) throw new Error((await photoMoved(cwd, sid, itemId)) ? tr('msg.copy.rewindMoved') : 'no photo');
  const { repo, commit: target } = photo;
  const now = await fullSnapshot(repo, { message: `orb: foto para la vista previa de volver atrás ${sid}` });
  if (!now?.commit) throw new Error(tr('msg.scheduler.cannotReadFolder'));
  const before = { kind: 'git', repo, commit: target, raw: true };
  // between the photo and the last finished turn's end: what the user changed after that answer is not in the plan
  // Without that photo the end is the folder as it is: its commit differs at rewind time, so the fingerprint uses '' for both.
  const turnEnd = (await lastTurnEnd(cwd, sid))?.commit;
  const end = turnEnd ?? now.commit;
  const out = await undoCheckpointAsync(before, { commit: end }, { safe: true, madeAfter: await madeAfterOf(repo, target, messageAt), dry: true });
  const files = await undoPreviewFiles(before, out.plan);
  const counts = {}; for (const p of out.plan) counts[p.action] = (counts[p.action] ?? 0) + 1;
  return { hash: await rewindPlanHash(repo, target, out.plan, now.commit, turnEnd ?? ''), files, counts, noDiff: files.filter((x) => x.noDiff).length };
}

// onlyTurns: go back only over what the chat's turns did, up to its last finished turn (the rewind without resending); the
// edit's rewind takes the folder as it is now.
export async function rewindFiles(cwd, sid, itemId, { messageAt = 0, moves = [], hash, onlyTurns = false } = {}) {
  // the chat changed folder at or after this message (the engine's record of its moves): its photo shows another folder
  if (moves.some((m) => Number(m.item) >= Number(itemId))) throw new Error(tr('msg.copy.rewindMoved'));
  const photo = await photoBefore(cwd, sid, itemId);
  if (!photo) throw new Error((await photoMoved(cwd, sid, itemId)) ? tr('msg.copy.rewindMoved') : 'no photo');
  const { repo, commit: target } = photo;
  const rescue = await fullSnapshot(repo, { message: `orb: rescate antes de rebobinar ${sid}` });
  if (!rescue?.commit) throw new Error('no rescue');
  const ref = `${rescueDir(sid)}/${Date.now()}`;
  if ((await gitAsync(repo, {}, 'update-ref', ref, rescue.commit)).status !== 0) throw new Error('no rescue ref');
  // Files in the rescue copy but not in the photo count as created after it, unless they are older than the photo
  // (they were ignored then and stopped being so). Photos without the exact time fall back to the commit's whole
  // seconds plus a margin that leans toward keeping files.
  const madeAfter = await madeAfterOf(repo, target, messageAt);
  const before = { kind: 'git', repo, commit: target, raw: true };
  const turnEnd = onlyTurns ? (await lastTurnEnd(cwd, sid))?.commit : undefined;
  const end = turnEnd ?? rescue.commit;
  // With the fingerprint of a preview the plan is worked out again against the rescue copy (the folder as it is now) and
  // nothing is written if it changed: what the dialog showed is what happens. The rescue copy is dropped again then.
  if (hash !== undefined) {
    const again = await undoCheckpointAsync(before, { commit: end }, { safe: true, madeAfter, dry: true });
    if (await rewindPlanHash(repo, target, again.plan, rescue.commit, onlyTurns ? (turnEnd ?? '') : rescue.commit) !== hash) {
      await gitAsync(repo, {}, 'update-ref', '-d', ref);
      throw new Error(tr('msg.undo.previewStale'));
    }
  }
  await prune(repo, sid); // after the fingerprint check: a refused attempt must not cost an older rescue copy
  const out = await undoCheckpointAsync(before, { commit: end }, { safe: true, madeAfter });
  return { rescue: rescue.commit, target, ref, restored: out.restored.length, removed: out.removed.length, skipped: out.skipped.length, kept: out.kept.length,
    files: { restored: cut(out.restored), removed: cut(out.removed), skipped: cut(out.skipped), kept: cut(out.kept) } };
}

// Puts back what the rewind removed or replaced, only in files still as the rewind left them (the rest come back as
// `skipped`). The rescue ref must still exist and point at the copy this rewind made.
export async function undoRewindFiles(cwd, body) {
  const rescue = String(body?.rescue ?? ''); const target = String(body?.target ?? ''); const ref = String(body?.ref ?? '');
  if (!HASH.test(rescue) || !HASH.test(target) || !ref.startsWith(`${RESCUE}/`)) throw new Error('bad rewind');
  const repo = (await gitAsync(cwd, {}, 'rev-parse', '--show-toplevel')).stdout.trim();
  if (!repo) throw new Error('no repo');
  const now = await gitAsync(repo, {}, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  if (now.stdout.trim() !== rescue) throw new Error('rescue gone');
  const out = await undoCheckpointAsync({ kind: 'git', repo, commit: rescue, raw: true }, { commit: target }, { safe: true });
  return { restored: out.restored.length, removed: out.removed.length, skipped: out.skipped.length,
    files: { restored: cut(out.restored), removed: cut(out.removed), skipped: cut(out.skipped) } };
}

// A conversation deleted for good takes its rescue copies with it (an archived one keeps them: its rewind can still be undone).
// Sync on purpose, like dropTurns: it runs where the conversation is removed.
export function dropRescues(cwd, sid) {
  try {
    const refs = git(cwd, 'for-each-ref', '--format=%(refname)', `${rescueDir(sid)}/`);
    if (refs.status !== 0) return 0;
    const names = refs.stdout.split(/\r?\n/).filter(Boolean);
    for (const name of names) git(cwd, 'update-ref', '-d', name);
    return names.length;
  } catch { return 0; }
}
