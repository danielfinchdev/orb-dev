// The comment widgets of a diff, shared by the chat's «Cambios» (turn-changes.jsx) and a task's (task-changes.jsx):
// the box to write one (its unfinished text is kept per chat + file + line) and the card of a written one, which can be
// marked resolved (folded to one line) and reopened.
import { useState } from 'react';
import { Check, ChevronRight, GitPullRequest, MessageSquarePlus, RotateCcw, X } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { Textarea } from '@/components/ui/basic.jsx';
import { useT } from '@/lib/i18n.js';
import { call } from '@/lib/store.js';
import { notifyOk, notifyError } from '@/lib/notify.js';
import { usePr } from '@/components/pr-card.jsx';
import { addComment, removeComment, setResolved, getDraft, setDraft, clearDraft, draftLines, useComments } from '@/lib/turn-comments.js';

export function Writer({ chatId, at, onDone }) {
  const t = useT();
  const [text, setText] = useState(() => getDraft(chatId, at));
  const change = (v) => { setText(v); setDraft(chatId, at, v); };
  const cancel = () => { clearDraft(chatId, at); onDone(); };
  const add = () => { addComment(chatId, { ...at, text }); onDone(); };
  return (
    <div className="bg-card mx-2 my-1.5 grid gap-1.5 rounded-lg border p-2 whitespace-normal" data-testid="diff-comment-box">
      <Textarea autoFocus={!text} rows={2} value={text} placeholder={t('turns.commentPlaceholder')} onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && text.trim()) add(); if (e.key === 'Escape') onDone(); }} />
      <div className="flex justify-end gap-1.5">
        <Button size="sm" variant="ghost" onClick={cancel}>{t('turns.commentCancel')}</Button>
        <Button size="sm" disabled={!text.trim()} onClick={add} data-testid="diff-comment-save">{t('turns.commentAdd')}</Button>
      </div>
    </div>
  );
}

// A written comment. Resolved ones show a single folded line; opening it shows the text and «Reabrir».
export function CommentCard({ chatId, c }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (c.resolved && !open) {
    return (
      <button type="button" className="text-muted-foreground bg-accent/20 mx-2 my-1 flex w-[calc(100%-1rem)] cursor-pointer items-center gap-1.5 rounded-md border border-dashed px-2.5 py-1 text-left text-xs whitespace-normal" onClick={() => setOpen(true)} data-comment={c.key} data-resolved="" data-testid="diff-comment-folded">
        <ChevronRight className="size-3.5 shrink-0" /><Check className="size-3.5 shrink-0" /><span className="min-w-0 flex-1 truncate">{c.text}</span>
      </button>
    );
  }
  return (
    <div data-comment={c.key} data-resolved={c.resolved ? '' : undefined} className="bg-accent/40 mx-2 my-1 flex items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs whitespace-normal" data-testid="diff-comment">
      <MessageSquarePlus className="text-primary-text mt-0.5 size-3.5 shrink-0" /><span className="min-w-0 flex-1 break-words">{c.text}</span>
      <button type="button" className="text-muted-foreground cursor-pointer" aria-label={c.resolved ? t('turns.reopen') : t('turns.resolve')} title={c.resolved ? t('turns.reopen') : t('turns.resolve')} onClick={() => { setResolved(chatId, c.key, !c.resolved); setOpen(false); }} data-testid="diff-comment-resolve">{c.resolved ? <RotateCcw className="size-3.5" /> : <Check className="size-3.5" />}</button>
      <button type="button" className="text-muted-foreground cursor-pointer" aria-label={t('turns.trayRemove')} onClick={() => removeComment(chatId, c.key)}><X className="size-3.5" /></button>
    </div>
  );
}

// Lines of this file with a half-written comment (kept from before): their box opens again by itself.
export const pendingDrafts = (chatId, path) => draftLines(chatId, path).map((d) => ({ ...d, path }));

// «Traer comentarios del PR»: reads the review comments of the chat's open PR (read-only, through gh) and puts them in
// the tray anchored to file + line, so they go to the agent with the next message like the ones written here. A comment
// already brought is not added twice.
export function PrCommentsButton({ session }) {
  const t = useT();
  const pr = usePr(session);
  const have = useComments(session.id);
  const [busy, setBusy] = useState(false);
  if (!pr || !session.project) return null;
  const bring = async () => {
    setBusy(true);
    try {
      const list = await call('projects.prReviewComments', { name: session.project, number: pr.number });
      const fresh = list.filter((c) => !have.some((h) => h.from === `pr:${c.id}`));
      if (!list.length) { notifyOk(t('turns.prNone')); return; }
      for (const c of fresh) addComment(session.id, { path: c.path, line: c.line, side: c.side, from: `pr:${c.id}`, text: `[PR #${pr.number}${c.author ? ` @${c.author}` : ''}] ${c.body}` });
      notifyOk(t('turns.prImported', { n: fresh.length }));
    } catch (e) { notifyError(t('turns.prFailed', { msg: e?.message ?? String(e) })); } finally { setBusy(false); }
  };
  return <Button size="xs" variant="outline" disabled={busy} onClick={bring} data-testid="pr-comments-bring"><GitPullRequest />{t('turns.prComments')}</Button>;
}
