// why a task waits, and the card of a task Orb held for review, the same wherever a task shows (the chat's task
// lines, the task list and its detail; PC and phone). The engine says why (tasks.list › waiting / held,
// src/domain/tasks/board.mjs › waitReason / heldInfo):
//   waiting.kind  paused  the whole queue is paused: «En pausa» with «Reanudar» at hand
//                 manual  Ajustes › «Iniciar las tareas automáticamente» is off: «Inicio manual»
//                 deps    it waits for other tasks: «Espera a #3», and which of them needs the user
//                 notice  the scheduler said why (usage limit, no agent available…)
//   held          { reasons, folder }: what it did that needs a look («ha eliminado 2714 archivos») and where, with
//                 «Aceptar» (the result stays) and «Deshacer» (the folder goes back to before the task).
import { ShieldAlert, Play, Undo2, Check, ExternalLink } from 'lucide-react';
import { Button } from './ui/button.jsx';
import { Badge } from './ui/basic.jsx';
import { STATUS } from '@/lib/labels.js';
import { needsApproval } from '@/lib/task-approval.js';
import { confirm, form } from './dialogs.jsx';
import { UndoPreview } from './undo-preview.jsx';
import { call, act, go, setState } from '@/lib/store.js';
import { cn, shortPath } from '@/lib/utils.js';
import { useT, currentLocale } from '@/lib/i18n.js';
import { Note } from './ui/primitives.jsx';

export { needsApproval };

// The state of a task, drawn the same everywhere (list, detail, chat, sidebar, search): «Deshecha» when undone, «Por
// aprobar» when held for review, why it waits when queued, else the status. `plain`: just the text, no badge.
// `board`: the words and tones of the Tareas screen (Trabajando, Fallo, Por aprobar), the same in its list and its panel.
const BOARD = { running: ['tasks.state.running', 'info'], failed: ['tasks.state.failed', 'destructive'], awaiting_approval: ['tasks.held.badge', 'warning'], queued: ['status.queued', 'secondary'] };
export function TaskStatus({ task, status, undone, plain = false, className, board = false }) {
  const t = useT();
  const st = task?.status ?? status;
  const label = (variant, text, extra) => (plain ? <span className={className} {...extra}>{text}</span> : <Badge variant={variant} className={className} {...extra}>{text}</Badge>);
  if (undone ?? task?.undone) return plain ? <span className={className} data-testid="task-undone">{t('tasks.undone')}</span> : <Badge variant="secondary" className={className} data-testid="task-undone"><Undo2 />{t('tasks.undone')}</Badge>;
  if (task?.held) return label('warning', t('tasks.held.badge'), { 'data-testid': 'task-held-badge' });
  if (st === 'queued' && task?.waiting) return label(task.waiting.kind === 'paused' ? 'warning' : board ? BOARD.queued[1] : STATUS.queued[1], waitText(t, task), { title: task.waiting.text });
  if (board && BOARD[st]) return label(BOARD[st][1], t(BOARD[st][0]));
  return label(STATUS[st]?.[1] ?? 'secondary', STATUS[st]?.[0] ?? st);
}

// The short text of why a queued task waits («En pausa», «Espera a #3», «En cola»).
export function waitText(t, task) {
  const w = task?.waiting;
  if (w?.kind === 'paused') return t('tasks.wait.paused');
  if (w?.kind === 'manual') return t('tasks.wait.manual');
  if (w?.kind === 'deps' && w.on?.length) {
    const ids = w.on.map((d) => `#${d.id}`).join(', ');
    const held = w.on.find((d) => d.held); const stuck = w.on.find((d) => ['failed', 'blocked', 'cancelled'].includes(d.status));
    const verdict = w.on.find((d) => d.verdict);
    if (verdict && !held && !stuck) return t(verdict.verdict === 'failed' ? 'tasks.wait.depsVerdictFailed' : 'tasks.wait.depsVerdictNone', { id: verdict.id });
    return held ? t('tasks.wait.depsHeld', { ids, id: held.id }) : stuck ? t('tasks.wait.depsStuck', { ids, id: stuck.id }) : t('tasks.wait.deps', { ids });
  }
  if (w?.kind === 'notice' && w.text) return t('tasks.wait.notice');
  return t('orbchats.taskQueued');
}

// pausing or resuming the queue shows at once when the engine says yes (it took ~270 ms: the refresh after the
// engine's notice); the next refresh brings the same value.
export async function setQueuePaused(paused, t) {
  const ok = await act(call(paused ? 'control.pause' : 'control.resume'), t(paused ? 'chat.paused' : 'chat.resumed'));
  if (ok) setState((s) => ({ app: { ...s.app, paused } }));
  return ok;
}
export const resumeQueue = (t) => setQueuePaused(false, t);

// A queued task's state, small: the reason and, when the queue is paused, «Reanudar».
export function WaitLabel({ task, className }) {
  const t = useT();
  const w = task?.waiting;
  return (
    <span className={cn('text-muted-foreground inline-flex shrink-0 items-center gap-1.5 text-xs', className)} title={w?.kind === 'notice' ? w.text : undefined} data-testid="task-wait" data-wait={w?.kind ?? 'turn'}>
      {waitText(t, task)}
      {w?.kind === 'paused' ? <Button size="xs" variant="soft" onClick={(e) => { e.stopPropagation(); resumeQueue(t); }} data-testid="task-wait-resume"><Play />{t('tasks.wait.resume')}</Button> : null}
    </span>
  );
}

// The queue is paused: one line that says so, with «Reanudar» (the task's detail).
export function PausedNote({ className }) {
  const t = useT();
  return (
    <Note tone="warning" className={className} data-testid="queue-paused">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1">{t('tasks.wait.pausedNote')}</span>
        <Button size="sm" variant="soft" onClick={() => resumeQueue(t)}><Play />{t('tasks.wait.resume')}</Button>
      </div>
    </Note>
  );
}

// Accepting a held task keeps what the guard stopped: it asks first, showing the reason it was held, then makes the same call as ever.
export async function acceptHeld(t, task) {
  const h = task.held;
  const why = h?.folder ? `${h.reasons} (${h.folder})` : (h?.reasons ?? '');
  if (!(await confirm(t('tasks.held.acceptTitle', { id: task.id }), t('tasks.held.acceptBody', { title: task.title, why }), { ok: t('tasks.held.accept'), warn: true }))) return undefined;
  return act(call('tasks.accept', { id: task.id }), t('tasks.held.accepted'));
}
// What «Deshacer» says it will do: the task and, when the task's events are at hand, the time of the snapshot it goes back to.
// `finalPhoto === false` (tasks.get): no photo of the end of the task, so the whole folder goes back, later changes included.
export function undoBody(t, task) {
  if (task.finalPhoto === false) return t('tasks.undo.bodyNoFinal', { id: task.id });
  const at = task.events?.find((e) => e.kind === 'checkpoint')?.at;
  return at ? t('tasks.undo.bodyPhoto', { id: task.id, time: new Date(at).toLocaleTimeString(currentLocale(), { hour: '2-digit', minute: '2-digit' }) }) : t('tasks.undo.body', { id: task.id });
}
// The confirmation focuses Cancel (danger) but its accept button is the neutral main one, as in the mock-up. The buttons behind
// are not locked while it is open, so one undo per task at a time is enforced here: a second click shares the open dialog's
// answer and must not undo twice.
const undoing = new Set();
// `during`: how the caller locks its other buttons while the engine undoes (after the answer, so nothing looks disabled
// behind the open dialog).
export async function undoTask(t, task, during = (fn) => fn()) {
  if (undoing.has(task.id)) return undefined;
  undoing.add(task.id);
  try {
    // a row of a list does not carry whether the end photo exists: ask the detail, and fall back to the plain text if it fails
    if (task.finalPhoto === undefined) { try { task = { ...task, finalPhoto: (await call('tasks.get', { id: task.id }))?.finalPhoto }; } catch { /* the dialog keeps its usual text */ } }
    // The dialog shows how every file will end up (tasks.undoPreview) and the undo carries that preview's fingerprint; an error
    // (a changed plan, a guard) stays in the dialog. Without a preview the undo goes ahead as before, on the text alone.
    const done = await form(t('tasks.undo.title'), {
      description: undoBody(t, task), wide: true, ok: t('tasks.undo.ok'), initial: { loading: true, hash: undefined },
      body: (_values, set) => <UndoPreview taskId={task.id} set={set} />,
      okDisabled: (v) => v.loading,
      onOk: (v) => during(() => call('tasks.undo', { id: task.id, ...(v.hash ? { hash: v.hash } : {}) }))
    });
    return done ? done : undefined;
  } finally { undoing.delete(task.id); }
}
export const undoHeld = undoTask;

// A task Orb held for review: what it did, where, and the two ways out. `link`: a button to its detail (the chat).
export function HeldCard({ task, link = false, className }) {
  const t = useT();
  const h = task?.held;
  if (!h) return null;
  return (
    <div className={cn('bg-warning/10 border-warning/40 grid gap-2 rounded-xl border px-3.5 py-2.5 text-control', className)} data-testid="task-held">
      <div className="flex items-start gap-2">
        <ShieldAlert className="text-warning-ink mt-0.5 size-4 shrink-0" />
        <div className="min-w-0 flex-1">
          {link ? <div className="font-semibold">{t('orbchats.taskN', { id: task.id })} · <span className="font-normal">{task.title}</span></div> : null}
          <div className="[overflow-wrap:anywhere]" title={h.folder || undefined}>{h.folder ? t('tasks.held.line', { reasons: h.reasons, folder: shortPath(h.folder) }) : t('tasks.held.lineNoFolder', { reasons: h.reasons })}</div>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 pl-6">
        <Button size="sm" onClick={() => acceptHeld(t, task)} data-testid="task-held-accept"><Check />{t('tasks.held.accept')}</Button>
        <Button size="sm" variant="outline" onClick={() => undoHeld(t, task)} data-testid="task-held-undo"><Undo2 />{t('tasks.undo.btn')}</Button>
        {link ? <Button size="sm" variant="ghost" onClick={() => go({ view: 'tasks', id: task.id })}><ExternalLink />{t('tasks.held.see')}</Button> : null}
      </div>
    </div>
  );
}
