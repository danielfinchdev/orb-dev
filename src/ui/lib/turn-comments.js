// The comments written on lines of a turn's diff wait here (per conversation) until the next message goes: the view
// sends them with it (sessions.send › comments) and empties the tray. Kept outside React so the panel and the
// conversation share it.
// A comment can be marked resolved (folded, never sent) and reopened. Comments and unfinished drafts are mirrored in
// localStorage per conversation, so closing the panel or reloading does not lose what was typed; sending clears them.
import { useSyncExternalStore } from 'react';

const byChat = new Map(); const listeners = new Set(); const EMPTY = Object.freeze([]);
const loaded = new Set();
const emit = () => { for (const fn of listeners) fn(); };
const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };

const COMMENTS_KEY = (id) => `orb.diffComments:${id}`;
const DRAFT_PREFIX = (id) => `orb.diffDraft:${id}:`;
const store = () => { try { return globalThis.localStorage ?? null; } catch { return null; } }; // storage can be blocked
const newKey = () => `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

function save(id) {
  const s = store(); if (!s) return;
  try { const list = byChat.get(id); if (list?.length) s.setItem(COMMENTS_KEY(id), JSON.stringify(list)); else s.removeItem(COMMENTS_KEY(id)); } catch { /* quota */ }
}
function load(id) {
  if (loaded.has(id)) return; loaded.add(id);
  const s = store(); if (!s || byChat.has(id)) return;
  try {
    const raw = JSON.parse(s.getItem(COMMENTS_KEY(id)) ?? 'null');
    if (Array.isArray(raw)) {
      const list = raw.filter((c) => c && typeof c.path === 'string' && typeof c.text === 'string').map((c) => ({ key: String(c.key ?? newKey()), path: c.path, line: Number(c.line) || 0, side: c.side === 'old' ? 'old' : 'new', text: c.text, resolved: c.resolved === true, ...(typeof c.from === 'string' ? { from: c.from } : {}) }));
      if (list.length) byChat.set(id, list);
    }
  } catch { /* corrupt entry: start empty */ }
}

const commentsOf = (id) => { load(id); return byChat.get(id) ?? EMPTY; };
const put = (id, list) => { if (list.length) byChat.set(id, list); else byChat.delete(id); save(id); emit(); };

export function addComment(id, c) {
  const text = String(c.text ?? '').trim(); if (!text) return;
  put(id, [...commentsOf(id), { key: newKey(), path: c.path, line: c.line, side: c.side === 'old' ? 'old' : 'new', text, resolved: false, ...(c.from ? { from: String(c.from) } : {}) }]);
  clearDraft(id, c);
}
export function removeComment(id, key) { put(id, commentsOf(id).filter((c) => c.key !== key)); }
export function setResolved(id, key, resolved) { put(id, commentsOf(id).map((c) => (c.key === key ? { ...c, resolved: Boolean(resolved) } : c))); }
// What goes with the next message: the open comments. Resolved ones stay in the tray (folded) and are not sent.
export function takeComments(id) {
  const list = commentsOf(id); const open = list.filter((c) => !c.resolved);
  put(id, list.filter((c) => c.resolved));
  clearDrafts(id); // «sent»: whatever was left half-written is not carried into the next round
  return open.map(({ path, line, side, text }) => ({ path, line, side, text }));
}
export function putBackComments(id, list) { if (list.length) put(id, [...list.map((c) => ({ ...c, resolved: false, key: newKey() })), ...commentsOf(id)]); }
export const unresolvedCount = (list) => list.reduce((n, c) => n + (c.resolved ? 0 : 1), 0);
export const useComments = (id) => useSyncExternalStore(subscribe, () => commentsOf(id), () => EMPTY);

// Drafts: the text of a comment box that was not added yet, one per chat + file + line (+ side).
const draftKey = (id, c) => `${DRAFT_PREFIX(id)}${c.path}\u0000${c.side === 'old' ? 'old' : 'new'}\u0000${c.line}`;
export function getDraft(id, c) { try { return store()?.getItem(draftKey(id, c)) ?? ''; } catch { return ''; } }
export function setDraft(id, c, text) {
  const s = store(); if (!s) return;
  try { if (String(text ?? '').trim()) s.setItem(draftKey(id, c), String(text)); else s.removeItem(draftKey(id, c)); } catch { /* quota */ }
}
export const clearDraft = (id, c) => setDraft(id, c, '');
function draftKeys(id) {
  const s = store(); const out = []; if (!s) return out;
  try { for (let i = 0; i < s.length; i++) { const k = s.key(i); if (k?.startsWith(DRAFT_PREFIX(id))) out.push(k); } } catch { /* ignore */ }
  return out;
}
export function clearDrafts(id) { const s = store(); if (!s) return; for (const k of draftKeys(id)) { try { s.removeItem(k); } catch { /* ignore */ } } emit(); }
// The lines of one file that have a draft waiting: [{ line, side }]
export function draftLines(id, path) {
  const out = [];
  for (const k of draftKeys(id)) {
    const [p, side, line] = k.slice(DRAFT_PREFIX(id).length).split('\u0000');
    if (p === path && getItem(k).trim()) out.push({ line: Number(line), side });
  }
  return out;
}
const getItem = (k) => { try { return store()?.getItem(k) ?? ''; } catch { return ''; } };
export const draftCount = (id) => draftKeys(id).filter((k) => getItem(k).trim()).length;

// Test seam: forget what was loaded so a fake storage can be read again.
export function resetForTests() { byChat.clear(); loaded.clear(); }
