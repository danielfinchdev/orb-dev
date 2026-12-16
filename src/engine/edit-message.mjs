// «Editar» a message of a direct chat: the conversation goes on from the edited message, optionally with the project's
// files put back as they were before it (domain/conversations/rewind.mjs). What came after stays in a copy of the chat
// called «(versión anterior)», so nothing the user saw is lost. Takes the Sessions instance like modes.mjs does.
import fs from 'node:fs';
import { tr } from '../platform/context.mjs';
import { AGENT_LABELS } from '../platform/config-file.mjs';
import { permissionAfterTotal } from '../domain/security/guard.mjs';
import { photoBefore, photoMoved } from '../domain/conversations/turns.mjs';
import { rewindFiles, undoRewindFiles, previewRewind } from '../domain/conversations/rewind.mjs';
import { accountProblemText } from '../domain/usage/budget.mjs';
import { buildHandoff, HANDOFF_LOOKBACK } from './handoff.mjs';
import { isGitRepoAsync, repoRootAsync } from '../platform/git.mjs';

const parse = (row) => { let body = row.body; if (/^[[{]/.test(body)) { try { body = JSON.parse(body); } catch { /* plain text */ } } return { ...row, body }; };
const isFile = (f) => { try { const st = fs.lstatSync(f); return st.isFile() && !st.isSymbolicLink(); } catch { return false; } };
const fail = (key, vars) => { throw new Error(tr(key, vars)); };

// What is being edited or rewound right now: the chat id, its folder and (once known) its repository, all added
// synchronously so two clicks or two windows cannot overlap. Sessions.send refuses a message for a locked chat or folder.
const keysOf = (s) => [s.id, s.cwd];
const locked = (sessions, s) => keysOf(s).some((k) => sessions.editing?.has(k));
function lock(sessions, s) {
  if (locked(sessions, s)) fail('msg.edit.busy');
  sessions.editing ??= new Set();
  const held = keysOf(s);
  for (const k of held) sessions.editing.add(k);
  return {
    // the repository root is only known after an await: checked and taken with no await in between
    async root() {
      const root = `root:${await repoRootAsync(s.cwd)}`;
      if (sessions.editing.has(root)) fail('msg.edit.busy');
      sessions.editing.add(root); held.push(root);
    },
    release(keys = held) { for (const k of keys.splice(0)) sessions.editing.delete(k); },
    releaseChat() { for (const k of keysOf(s)) { sessions.editing.delete(k); const i = held.indexOf(k); if (i >= 0) held.splice(i, 1); } },
    takeChat() { for (const k of keysOf(s)) if (!held.includes(k)) { sessions.editing.add(k); held.push(k); } },
  };
}

// another chat or task working in the same repository: a rewind would pull files from under it
async function otherRunning(sessions, s) {
  const mine = await repoRootAsync(s.cwd); const roots = new Map();
  for (const k of sessions.running.keys()) {
    if (k === s.id) continue;
    const cwd = sessions.get(k)?.cwd; if (!cwd) continue;
    if (!roots.has(cwd)) roots.set(cwd, await repoRootAsync(cwd));
    if (cwd === s.cwd || roots.get(cwd) === mine) return true;
  }
  return false;
}

function userItem(sessions, s, itemId) {
  const row = sessions.board.one('SELECT * FROM session_items WHERE id = ? AND session_id = ?', Number(itemId), s.id);
  const item = row && parse(row);
  return item && item.role === 'user' && item.kind === 'text' ? item : null;
}

// What the dialog may offer for this message. → { canEdit, editWhy, canRewind, rewindWhy } (a «why» is text for the user)
// canFork / forkWhy: «Bifurcar desde aquí» (sessions.fork with `from`) copies only the conversation up to a text line,
// so it needs no photo, git or project: just a chat that is not working.
export async function rewindInfo(sessions, id, itemId) {
  const s = sessions.must(id);
  const fork = forkInfo(sessions, s, itemId);
  if (locked(sessions, s)) return { canEdit: false, editWhy: tr('msg.edit.busy'), canRewind: false, rewindWhy: tr('msg.edit.busy'), ...fork };
  return { ...(await inspect(sessions, s, itemId)), ...fork };
}

function forkInfo(sessions, s, itemId) {
  const why = s.kind !== 'chat' ? tr('msg.edit.notChat')
    : !sessions.board.one("SELECT id FROM session_items WHERE id = ? AND session_id = ? AND kind = 'text' AND role IN ('user', 'assistant')", Number(itemId), s.id) ? tr('msg.edit.noMessage')
      : s.trashed_at ? tr('msg.trash.inTrash')
        : sessions.running.has(s.id) || sessions.pendingApprovals(s.id).length || locked(sessions, s) ? tr('msg.edit.busy') : '';
  return { canFork: !why, forkWhy: why };
}

async function inspect(sessions, s, itemId) {
  const id = s.id;
  const info = { canEdit: false, editWhy: '', canRewind: false, rewindWhy: '' };
  if (s.kind !== 'chat') { info.editWhy = tr('msg.edit.notChat'); return info; }
  if (!userItem(sessions, s, itemId)) { info.editWhy = tr('msg.edit.noMessage'); return info; }
  if (sessions.running.has(id) || sessions.pendingApprovals(id).length) { info.editWhy = tr('msg.edit.busy'); return info; }
  info.canEdit = true;
  if (!s.project) { info.rewindWhy = tr('msg.edit.noProject'); return info; }
  if (await otherRunning(sessions, s)) { info.rewindWhy = tr('msg.edit.otherRunning'); return info; }
  if (!(await isGitRepoAsync(s.cwd))) { info.rewindWhy = tr('msg.edit.noGit'); return info; }
  if ((sessions.board.settingJson(`chatmoves:${s.id}`) ?? []).some((m) => Number(m.item) >= Number(itemId))) { info.rewindWhy = tr('msg.copy.rewindMoved'); return info; }
  if (!(await photoBefore(s.cwd, s.id, itemId))) { info.rewindWhy = (await photoMoved(s.cwd, s.id, itemId)) ? tr('msg.copy.rewindMoved') : tr('msg.edit.noPhoto'); return info; }
  info.canRewind = true;
  return info;
}

// What sessions.send would refuse is asked before anything moves: a refused message must not cost a rewind or a copy.
function assertCanSend(sessions, s) {
  if (sessions.moving.has(s.id)) fail('msg.edit.notSent', { message: tr('msg.copy.working') });
  if (s.project && sessions.board.isDeleting(s.project)) fail('msg.edit.notSent', { message: tr('msg.projects.deleting', { name: s.project }) });
  // as send() will see the chat: a waiting account change applied, and without the agent's conversation the edit drops
  const res = sessions.accountFor({ ...s, ...(sessions.board.settingJson(`pending_account:${s.id}`) ?? {}), cli_session: null });
  if (res.problem) fail('msg.edit.notSent', { message: accountProblemText(res.problem) });
  if (!res.acc) fail('msg.edit.notSent', { message: tr('msg.sessions.accountGone', { account: s.account }) });
}

// Everything the move and a failed send() can change in the chat. → a function that puts it all back.
const CHAT_SETTINGS = ['fork_summary', 'fork_pending', 'goal', 'handoff_summary', 'folder_note', 'files_note', 'pending_account', 'account_problem'];
function remember(sessions, id, mark) {
  const board = sessions.board;
  const insert = (table, row) => board.run(`INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row));
  const items = board.all('SELECT * FROM session_items WHERE session_id = ? AND id >= ? ORDER BY id', id, mark);
  const row = board.one('SELECT * FROM sessions WHERE id = ?', id);
  const settings = CHAT_SETTINGS.map((k) => [`${k}:${id}`, board.setting(`${k}:${id}`)]);
  const queued = Number(board.one('SELECT COALESCE(MAX(id), 0) AS n FROM session_queue').n);
  const memory = [sessions.asked, sessions.holds].map((map) => ({ map, had: map.has(id), value: map.get(id) }));
  return (copy) => {
    // all or nothing: if any of it fails, the copy (which holds the whole conversation) stays
    board.transaction(() => {
      // the copy goes first: nothing may be lost between the two, and both are in this transaction
      if (copy) { board.run('DELETE FROM session_items WHERE session_id = ?', copy.id); board.run('DELETE FROM sessions WHERE id = ?', copy.id); }
      board.run('DELETE FROM session_items WHERE session_id = ? AND id >= ?', id, mark);
      // with their own ids: the folder photos of each message are named after them
      for (const it of items) insert('session_items', it);
      const columns = Object.keys(row).filter((k) => k !== 'id');
      board.run(`UPDATE sessions SET ${columns.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...columns.map((k) => row[k]), id);
      for (const [key, value] of settings) { if (value === undefined) board.settingJson(key, null); else board.setting(key, value); }
      board.run('DELETE FROM session_queue WHERE session_id = ? AND id > ?', id, queued);
    });
    for (const { map, had, value } of memory) { if (had) map.set(id, value); else map.delete(id); }
    if (copy) sessions.emit('session:removed', { id: copy.id });
    sessions.emit('session:update', sessions.get(id));
    sessions.emit('session:goal', { id, goal: board.settingJson(`goal:${id}`) });
    sessions.emit('session:queue', { id, queue: sessions.queue(id) });
  };
}

export async function editMessage(sessions, id, itemId, text, { rewind = false } = {}) {
  const s = sessions.must(id);
  const lk = lock(sessions, s);
  try {
    await lk.root();
    const info = await inspect(sessions, s, itemId);
    if (!info.canEdit) throw new Error(info.editWhy);
    const clean = String(text ?? '').trim();
    if (!clean) fail('msg.sessions.writeMessage');
    if (rewind && !info.canRewind) throw new Error(info.rewindWhy);
    assertCanSend(sessions, s);
    const mark = Number(itemId);
    // the pictures of the message go again with the edited text (only those still on disk: a missing one must not fail the edit)
    const keptImages = [].concat(userItem(sessions, s, mark)?.body?.images ?? []).filter((f) => typeof f === 'string' && isFile(f));

    // the files go first: if they cannot be put back, nothing else changes
    let rewound = null;
    if (rewind) {
      try { rewound = await rewindFiles(s.cwd, s.id, mark, { messageAt: Date.parse(userItem(sessions, s, mark)?.at), moves: sessions.board.settingJson(`chatmoves:${s.id}`) ?? [] }); }
      catch (error) { fail('msg.edit.rewindFailed', { message: error.message }); }
    }
    // From here the files are already back: whatever fails below, the line that undoes the rewind must exist.
    let noted = false;
    const note = () => {
      if (!rewound || noted) return; noted = true;
      sessions.addItem(id, 'system', 'rewind', { rescue: rewound.rescue, target: rewound.target, ref: rewound.ref, restored: rewound.restored, removed: rewound.removed,
        skipped: rewound.skipped, kept: rewound.kept, files: rewound.files, undone: false, at: new Date().toISOString() });
    };
    let copy = null; let moved = false; let putBack = null;
    try {
      const board = sessions.board;
      const label = AGENT_LABELS[s.agent] ?? s.agent;
      const rows = board.all("SELECT role, kind, body, at FROM session_items WHERE session_id = ? AND kind = 'text' AND role IN ('user', 'assistant') AND id < ? ORDER BY id DESC LIMIT ?", s.id, mark, HANDOFF_LOOKBACK).reverse().map(parse);
      const summary = buildHandoff(rows, { fromLabel: label, toLabel: label });

      // The copy holds the whole conversation as it was. It gets fresh ids in order, so its list reads top to bottom;
      // the originals from the edited message on leave this chat.
      copy = sessions.create({ kind: 'chat', agent: s.agent, account: s.account, accountFixed: Boolean(s.account_fixed), model: s.model, reasoning: s.reasoning,
        permission: s.permission !== 'total' ? s.permission : permissionAfterTotal(board.settingJson(`grant_prev:${s.id}`), Boolean(s.project)),
        project: s.project, cwd: s.cwd, title: tr('msg.edit.copyTitle', { title: s.title }), parentId: s.id });
      // parseRow turned context into an object; the raw column is what goes into the copy
      const raw = board.one('SELECT cli_session, context FROM sessions WHERE id = ?', s.id);
      const undo = remember(sessions, s.id, mark);
      board.transaction(() => {
        board.run('UPDATE sessions SET titled = 1 WHERE id = ?', copy.id);
        const all = board.all('SELECT role, kind, body, at, id FROM session_items WHERE session_id = ? ORDER BY id', s.id);
        for (const it of all) {
          const waiting = it.kind === 'approval' && parse(it).body?.status === 'pending';
          if (!waiting) board.run('INSERT INTO session_items (session_id, role, kind, body, at) VALUES (?, ?, ?, ?, ?)', copy.id, it.role, it.kind, it.body, it.at);
        }
        board.run('DELETE FROM session_items WHERE session_id = ? AND id >= ?', s.id, mark);
        // the native conversation holds everything that was said, so the copy can be continued from there
        // a copy that works in another folder cannot use the id of a conversation bound to this one: it goes on from a summary
        if (copy.cwd === s.cwd) board.run('UPDATE sessions SET cli_session = ?, context = ? WHERE id = ?', raw?.cli_session ?? null, raw?.context ?? null, copy.id);
        else sessions.keepMoveSummary(copy.id, 'copy');
      });
      moved = true; putBack = undo;
      sessions.addItem(copy.id, 'system', 'status', tr('msg.edit.copyNote', { title: s.title }));

      sessions.asked.delete(id);
      sessions.closeLive(id);
      board.settingJson(`fork_summary:${id}`, null); board.settingJson(`fork_pending:${id}`, null);
      if (board.settingJson(`goal:${id}`)) { board.settingJson(`goal:${id}`, null); sessions.emit('session:goal', { id, goal: null }); }
      board.run('UPDATE sessions SET cli_session = NULL, context = NULL WHERE id = ?', id);
      board.settingJson(`handoff_summary:${id}`, summary.text);
      note(); // after the DELETE above, so it stays
      sessions.emit('session:update', sessions.get(copy.id)); sessions.emit('session:update', sessions.get(id));
      sessions.emit('session:reset', { id }); // the window reloads this chat's list: items left it

      lk.releaseChat(); // the files are done; the edited message itself must be allowed through
      // send() also fails without throwing (the agent cannot start, or the message is left waiting): no turn, no edit
      if (!sessions.send(id, clean, { images: keptImages })) {
        const said = board.one("SELECT body FROM session_items WHERE session_id = ? AND id >= ? AND (role = 'error' OR kind = 'status') ORDER BY id DESC LIMIT 1", id, mark);
        throw new Error(said?.body ?? tr('msg.sessions.stillWorking'));
      }
      return { ok: true, copy: copy.id, rewound: Boolean(rewound) };
    } catch (error) {
      let failure = error;
      // The turn never started: the chat goes back to how it was, and the files with it. A turn already running keeps the edit.
      if (putBack && !sessions.running.has(id)) {
        try {
          putBack(copy); moved = false; copy = null; noted = false;
          lk.takeChat(); // no message may land while the files go back
          failure = new Error(tr('msg.edit.notSent', { message: error.message }));
        } catch (undoError) { sessions.log(`editar ${id}: no se pudo recolocar el chat: ${undoError.message}`); }
      }
      if (copy && !moved) {
        // the copy never got the conversation: take it away again
        try { sessions.board.run('DELETE FROM session_items WHERE session_id = ?', copy.id); sessions.board.run('DELETE FROM sessions WHERE id = ?', copy.id); sessions.emit('session:removed', { id: copy.id }); } catch { /* best effort */ }
      }
      if (!moved && rewound) {
        // nothing moved, so the chat is as it was: put the files back too instead of leaving a half-done edit
        try { const back = await undoRewindFiles(s.cwd, rewound); if (back.skipped === 0) rewound = null; } catch { /* the undo line below lets the user do it */ }
      }
      try { note(); sessions.emit('session:reset', { id }); } catch { /* the original error is the one to report */ }
      throw failure;
    }
  } finally { lk.release(); }
}

// «Volver a antes de este mensaje» without resending anything: the files go back to the photo taken before the message and
// the conversation stays as it is. Both functions below refuse in the same cases as the edit's rewind (inspect) and only
// differ in what they do next: the preview writes nothing; the rewind takes a rescue copy first, may carry the preview's
// `hash` (then it writes nothing if the plan changed) and leaves a line that undoes it (the same one «Editar» leaves).
async function assertRewindable(sessions, s, itemId) {
  if (s.kind !== 'chat') fail('msg.edit.notChat');
  if (locked(sessions, s)) fail('msg.edit.busy');
  assertQuiet(sessions, s);
  const info = await inspect(sessions, s, itemId);
  if (!info.canEdit) throw new Error(info.editWhy);
  if (!info.canRewind) throw new Error(info.rewindWhy);
}
// not while the chat moves to a copy (the folder it would write is leaving) nor while its project is being deleted
function assertQuiet(sessions, s) {
  if (sessions.moving.has(s.id)) fail('msg.edit.notSent', { message: tr('msg.copy.working') });
  if (s.project && sessions.board.isDeleting(s.project)) fail('msg.edit.notSent', { message: tr('msg.projects.deleting', { name: s.project }) });
}
const rewindArgs = (sessions, s, itemId) => ({ messageAt: Date.parse(userItem(sessions, s, itemId)?.at), moves: sessions.board.settingJson(`chatmoves:${s.id}`) ?? [] });

export async function rewindPreview(sessions, id, itemId) {
  const s = sessions.must(id);
  await assertRewindable(sessions, s, itemId);
  try { return await previewRewind(s.cwd, s.id, Number(itemId), rewindArgs(sessions, s, itemId)); }
  catch (error) { fail('msg.edit.rewindPreviewFailed', { message: error.message }); }
}

export async function rewindOnly(sessions, id, itemId, { hash } = {}) {
  const s = sessions.must(id);
  if (s.kind !== 'chat') fail('msg.edit.notChat');
  const lk = lock(sessions, s);
  try {
    await lk.root();
    assertQuiet(sessions, s);
    const info = await inspect(sessions, s, itemId);
    if (!info.canEdit) throw new Error(info.editWhy);
    if (!info.canRewind) throw new Error(info.rewindWhy);
    let rewound;
    try { rewound = await rewindFiles(s.cwd, s.id, Number(itemId), { ...rewindArgs(sessions, s, itemId), onlyTurns: true, ...(hash === undefined ? {} : { hash }) }); }
    catch (error) { fail('msg.edit.rewindFailed', { message: error.message }); }
    // the files are back: the line that undoes it must exist whatever happens next
    sessions.addItem(id, 'system', 'rewind', { rescue: rewound.rescue, target: rewound.target, ref: rewound.ref, restored: rewound.restored, removed: rewound.removed,
      skipped: rewound.skipped, kept: rewound.kept, files: rewound.files, undone: false, only: true, at: new Date().toISOString() });
    sessions.addItem(id, 'system', 'status', tr('msg.edit.rewindOnlyNote'));
    // the agent still remembers the files as it left them: its next message says they went back
    sessions.board.settingJson(`files_note:${id}`, { at: Date.now() });
    return { ok: true, restored: rewound.restored, removed: rewound.removed, skipped: rewound.skipped, kept: rewound.kept };
  } finally { lk.release(); }
}

// «Deshacer el rebobinado»: what the rewind changed goes back, only in files still as it left them.
export async function undoRewind(sessions, id, itemId) {
  const s = sessions.must(id);
  if (s.kind !== 'chat') fail('msg.edit.notChat');
  const lk = lock(sessions, s);
  try {
    await lk.root();
    const row = sessions.board.one('SELECT * FROM session_items WHERE id = ? AND session_id = ? AND kind = ?', Number(itemId), s.id, 'rewind');
    const item = row && parse(row);
    if (!item || typeof item.body !== 'object') fail('msg.edit.noRewind');
    if (item.body.undone) fail('msg.edit.alreadyUndone');
    // the rescue copy holds the folder the chat left: putting it back here would write another folder's files
    if ((sessions.board.settingJson(`chatmoves:${s.id}`) ?? []).some((m) => Number(m.item) >= item.id)) fail('msg.copy.rewindMoved');
    if (sessions.running.has(id) || sessions.pendingApprovals(id).length) fail('msg.edit.busy');
    if (await otherRunning(sessions, s)) fail('msg.edit.otherRunning');
    let out;
    try { out = await undoRewindFiles(s.cwd, item.body); }
    catch (error) { fail('msg.edit.undoFailed', { message: error.message }); }
    if (item.body.only) sessions.board.settingJson(`files_note:${id}`, null); // the agent's pending «files went back» no longer holds
    sessions.updateItem(item.id, { ...item.body, undone: true, undoneAt: new Date().toISOString(), result: { restored: out.restored, removed: out.removed, skipped: out.skipped, skippedFiles: out.files.skipped } });
    return { ok: true, ...out };
  } finally { lk.release(); }
}
