// «Marcar como completado» and its «Deshacer»: the chat leaves the list and a toast at the bottom offers to put it back for a
// few seconds, so nothing is drawn over the row (the time of the chat stays where it is). Chats completed one after another
// stack up: each «Deshacer» puts back the latest one and then the toast offers the one before while it is still in time.
import { call, refreshSoon } from './store.js';
import { notify, notifyError } from './notify.js';
import { t } from './i18n.js';

export const UNDO_MS = 8000;
const recent = []; // newest last: { method, args, until }

const refOf = (item) => (item.kind === 'session'
  ? { method: 'sidebar.complete', args: { key: `s${item.id}` } }
  : { method: 'conversations.update', args: { id: item.id } });

function offer() {
  const now = Date.now();
  while (recent.length && recent[0].until <= now) recent.shift();
  if (!recent.length) return;
  const n = recent.length;
  notify({
    body: n > 1 ? t('orbchats.doneMany', { n }) : t('orbchats.doneToast'), tone: 'success',
    action: { label: t('orbchats.undoDone'), onClick: undoLast }
  }, { always: true, record: false, ms: UNDO_MS });
}

// Puts back the chat completed last. It acts on what was captured when it was completed, not on the list on screen, so it
// still works after the list drew again or the chat left the view.
export async function undoLast() {
  const entry = recent.pop();
  if (!entry || entry.until <= Date.now()) return;
  try { await call(entry.method, { ...entry.args, done: false }); } catch (error) { notifyError(error); return; }
  refreshSoon();
  offer();
}

export async function completeChat(item) {
  const ref = refOf(item);
  try { await call(ref.method, { ...ref.args, done: true }); } catch (error) { notifyError(error); return; }
  refreshSoon();
  const at = recent.findIndex((x) => x.method === ref.method && JSON.stringify(x.args) === JSON.stringify(ref.args));
  if (at >= 0) recent.splice(at, 1);
  recent.push({ ...ref, until: Date.now() + UNDO_MS });
  offer();
}

// Test seam: forgets what is waiting to be undone.
export const forgetRecentDone = () => { recent.length = 0; };
