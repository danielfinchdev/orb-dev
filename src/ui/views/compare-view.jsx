// «Compare agents»: the same request done by 2-3 agents, each in its own separate copy. One column per attempt (stacked on a
// narrow window and on the phone), the comparing model's recommendation, «Elegir este» and «Descartar todos».
// Engine: tasks.compareInfo / compareChoose / compareDiscard / compareApprove (src/engine/scheduler/compare.mjs).
import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Columns2, FileDiff, Star, ShieldAlert, Trash2, GitMerge, TriangleAlert } from 'lucide-react';
import { PageHeader, PageBody } from '@/components/page.jsx';
import { AgentIcon } from '@/components/agent-icon.jsx';
import { ChangesFiles, ChangesMeta, useTaskDiffRaw, diffOf } from '@/components/task-changes.jsx';
import { confirm } from '@/components/dialogs.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge, Card, Empty } from '@/components/ui/basic.jsx';
import { Note, ListRow } from '@/components/ui/primitives.jsx';
import { Dialog, DialogContent, DialogHeader, DialogBody, DialogTitle, DialogDescription } from '@/components/ui/overlay.jsx';
import { Markdown } from '@/components/markdown.jsx';
import { call, act, go, bridge, fullPc } from '@/lib/store.js';
import { useT, useLocale } from '@/lib/i18n.js';
import { AGENT } from '@/lib/labels.js';
import { quiet } from '@/lib/quiet.js';
import { cn } from '@/lib/utils.js';

// The state of an attempt in words and shape, never colour alone.
const STATE = { running: 'working', queued: 'waiting', awaiting_approval: 'approval', done: 'done', failed: 'failed', blocked: 'failed', limited: 'failed', cancelled: 'stopped' };
const stateKey = (status) => `tasks.compare.state.${STATE[status] ?? 'waiting'}`;

// The group as the engine describes it, read again (after a short pause) whenever the board changes.
export function useCompare(id) {
  const [info, setInfo] = useState(null);
  const [missing, setMissing] = useState(false);
  // A failed re-read keeps a comparison already loaded on screen: «missing» is only for one that never loaded.
  const loaded = useRef(false);
  const load = useCallback(() => call('tasks.compareInfo', { group: id }).then((r) => { loaded.current = true; setInfo(r); setMissing(false); }).catch((e) => { quiet(e); if (!loaded.current) setMissing(true); }), [id]);
  useEffect(() => {
    setInfo(null); setMissing(false); loaded.current = false; load();
    let timer = null;
    const off = bridge.on('board:changed', () => { clearTimeout(timer); timer = setTimeout(load, 500); });
    return () => { clearTimeout(timer); off?.(); };
  }, [load]);
  return [info, missing, load];
}

// The groups of the board (tasks.compareList), read again after a short pause whenever it changes.
export function useCompareList() {
  const [list, setList] = useState([]);
  useEffect(() => {
    let alive = true; let timer = null;
    const load = () => call('tasks.compareList', {}).then((r) => alive && setList(Array.isArray(r) ? r : [])).catch((e) => quiet(e));
    load();
    const off = bridge.on('board:changed', () => { clearTimeout(timer); timer = setTimeout(load, 500); });
    return () => { alive = false; clearTimeout(timer); off?.(); };
  }, []);
  return list;
}

// On the detail of a task that is an attempt (or the judge) of a comparison: where it belongs and a way to the group view. On the
// phone the view only looks: choosing, discarding and approving are done from the PC window, and the note says so.
export function CompareOfTask({ task, className }) {
  const t = useT();
  const groups = useCompareList();
  const g = groups.find((x) => x.tasks?.includes(task?.id) || x.judgeTask === task?.id);
  if (!g) return null;
  return (
    <Note icon={Columns2} className={className} data-testid="task-compare-note">
      <p className="m-0">{t('tasks.compare.ofTask', { title: g.title })}{fullPc() ? '' : ` ${t('tasks.compare.pcOnlyChoose')}`}</p>
      <Button size="sm" variant="outline" className="mt-2" onClick={() => go({ view: 'tasks', compare: g.id, project: g.project })} data-testid="task-compare-open">{t('tasks.compare.listOpen')}</Button>
    </Note>
  );
}

// The row «Comparación: <título>» that stands for all the attempts of a group in the task list.
export function CompareGroupRow({ g }) {
  const t = useT();
  return (
    <ListRow onClick={() => go({ view: 'tasks', compare: g.id })} leading={<Columns2 className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />}
      title={t('tasks.compare.listLabel', { title: g.title })} meta={`${t('tasks.compare.listCount', { n: g.tasks.length })} · ${t(`tasks.compare.group.${g.status}`)} · ${g.project}`}
      trailing={<span className="sr-only">. {t('tasks.compare.listOpen')}</span>} data-testid="compare-group-row" />
  );
}

// The changes of one attempt, in a dialog (the same list and diff as a task's «Cambios» tab).
function AttemptChanges({ attempt, label, onClose }) {
  const t = useT();
  const [task, setTask] = useState(null);
  useEffect(() => { let alive = true; call('tasks.get', { id: attempt.id }).then((r) => alive && setTask(r)).catch((e) => quiet(e)); return () => { alive = false; }; }, [attempt.id]);
  const raw = useTaskDiffRaw(attempt.id, `${attempt.status}`, true);
  const diff = diffOf(raw);
  return (
    <Dialog open onOpenChange={(v) => { if (!v) onClose(); }}>
      <DialogContent className="max-w-4xl" data-testid="compare-changes-dialog">
        <DialogHeader><DialogTitle>{t('tasks.compare.viewChanges')} · {label}</DialogTitle><DialogDescription>{attempt.branch ? <code className="font-mono text-caption">{attempt.branch}</code> : null}</DialogDescription></DialogHeader>
        <DialogBody className="grid gap-3">
          {!raw ? <p className="text-muted-foreground text-control" aria-busy="true">{t('tasks.compare.loading')}</p>
            : diff ? <>
              <ChangesMeta data={diff} />
              <ChangesFiles data={diff} sessionId={task?.session_id} project={attempt.project ?? task?.project} taskId={attempt.id} workdir={task?.branch && task?.workdir ? task.workdir : undefined} />
            </> : <p className="text-muted-foreground text-control">{t('tasks.compare.noFiles')}</p>}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

const useMoney = () => { const locale = useLocale(); return (usd) => new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: 2 }).format(usd ?? 0); };

function AttemptColumn({ a, group, recommended, canChoose, busy, onChoose, onChanges }) {
  const t = useT();
  const money = useMoney();
  const agent = AGENT[a.agent] ?? a.agent;
  const label = `${agent}${a.model ? ` · ${a.model}` : ''}`;
  const files = (a.stat?.files?.length ?? 0) + (a.stat?.more ?? 0);
  const state = t(stateKey(a.status));
  const finished = a.status === 'done';
  const result = (a.result ?? '').trim();
  return (
    <section role="region" aria-label={t('tasks.compare.region', { agent: label })} className={cn('bg-card flex min-w-0 flex-col gap-2.5 rounded-xl border p-3.5', recommended && 'border-primary-text')} data-testid="compare-attempt" data-task={a.id}>
      <header className="flex flex-wrap items-center gap-2">
        <AgentIcon agent={a.agent} className="size-4" />
        <h3 className="m-0 min-w-0 flex-1 font-(family-name:--title) text-control font-semibold wrap-anywhere">{label}</h3>
        {recommended ? <Badge variant="info" data-testid="compare-recommended"><Star className="size-3" aria-hidden="true" />{t('tasks.compare.recommended')}</Badge> : null}
        {group.chosen === a.id ? <Badge variant="success"><Check className="size-3" aria-hidden="true" />{t('tasks.compare.chosenBadge')}</Badge> : null}
      </header>
      <p className="m-0 text-control font-medium" aria-live="polite" data-testid="compare-attempt-state">{state}</p>
      <div className="text-muted-foreground grid gap-1 text-caption">
        <div className="flex flex-wrap gap-x-2"><span>{files ? t(files === 1 ? 'tasks.compare.filesOne' : 'tasks.compare.filesOther', { n: files }) : t('tasks.compare.noFiles')}
          {files ? <span className="ml-2 font-mono tabular-nums"><span className="text-success">+{a.stat.added}</span> <span className="text-destructive">−{a.stat.removed}</span></span> : null}</span></div>
        <div className="flex flex-wrap gap-x-3 tabular-nums">
          <span>{t('tasks.compare.minutes', { n: Math.round((a.usage?.minutes ?? 0) * 10) / 10 })}</span>
          <span>{t('tasks.compare.spent', { cost: money(a.usage?.costUsd) })}</span>
        </div>
      </div>
      {result ? <div className="text-control max-h-40 overflow-auto rounded-ctl border bg-background/50 p-2" tabIndex={0} role="region" aria-label={t('tasks.compare.region', { agent: label })}><Markdown text={result} /></div>
        : <p className="text-muted-foreground m-0 text-caption">{t('tasks.compare.noResult')}</p>}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        <Button variant="outline" disabled={!finished && !files} onClick={() => onChanges(a, label)} data-testid="compare-view-changes"><FileDiff className="size-3.5" />{t('tasks.compare.viewChanges')}</Button>
        {canChoose ? <Button disabled={!finished || busy} onClick={() => onChoose(a, label)} data-testid="compare-choose"><Check className="size-3.5" />{t('tasks.compare.choose')}</Button> : null}
      </div>
    </section>
  );
}

// What the comparing model said: its pick and its reasons (the first line is «GANADOR: #id»).
function JudgeBox({ info }) {
  const t = useT();
  const j = info.judgeInfo;
  if (!info.judge) return null;
  const reasons = (j?.result ?? '').replace(/^\s*(GANADOR|WINNER)\s*:\s*#?\d+\s*/i, '').trim();
  return (
    <Card className="grid gap-1.5 p-3.5" data-testid="compare-judge-box">
      <h3 className="m-0 font-(family-name:--title) text-control font-semibold">{t('tasks.compare.judgeTitle')}</h3>
      {j ? <p className="text-muted-foreground m-0 text-caption">{t('tasks.compare.judgeBy', { agent: AGENT[j.agent] ?? j.agent })}</p> : null}
      {!j || ['queued', 'running'].includes(j.status) ? <p className="m-0 text-control" aria-live="polite">{t('tasks.compare.judgeWorking')}</p>
        : info.winner ? <div className="text-control"><Markdown text={reasons || ' '} /></div>
          : <p className="m-0 text-control">{t('tasks.compare.judgeNone')}</p>}
    </Card>
  );
}

export function CompareView({ id, project }) {
  const t = useT();
  const [info, missing, reload] = useCompare(id);
  const [busy, setBusy] = useState(false);
  const [changes, setChanges] = useState(null);
  const [outcome, setOutcome] = useState(null); // what choosing or discarding answered
  const back = () => go(project ? { view: 'tasks', project } : { view: 'tasks' });

  const choose = async (a, label) => {
    if (!(await confirm(t('tasks.compare.chooseTitle', { agent: label }), t('tasks.compare.chooseBody'), { ok: t('tasks.compare.chooseOk'), danger: true }))) return;
    setBusy(true);
    try { const out = await act(call('tasks.compareChoose', { group: info.id, task: a.id })); if (out) setOutcome({ kind: 'chosen', ...out }); } finally { setBusy(false); reload(); }
  };
  const discard = async () => {
    if (!(await confirm(t('tasks.compare.discardTitle'), t('tasks.compare.discardBody'), { ok: t('tasks.compare.discardOk'), danger: true }))) return;
    setBusy(true);
    try { const out = await act(call('tasks.compareDiscard', { group: info.id })); if (out) setOutcome({ kind: 'discarded', ...out }); } finally { setBusy(false); reload(); }
  };
  const decide = async (decision) => { setBusy(true); try { await act(call('tasks.compareApprove', { group: info.id, decision })); } finally { setBusy(false); reload(); } };

  const title = info ? t('tasks.compare.title', { title: info.title }) : t('tasks.compare.title', { title: '…' });
  const open = info && (info.status === 'running' || info.status === 'ready');
  const owner = fullPc(); // choosing, discarding and approving are the PC window's (the phone only looks)
  const waiting = info?.awaitingApproval?.length > 0;
  const leftover = outcome?.leftover ?? [];
  return (
    <>
      <PageHeader title={title} meta={info ? t(`tasks.compare.group.${info.status}`) : undefined}>
        <Button size="sm" variant="ghost" onClick={back} data-testid="compare-back"><ArrowLeft />{t('tasks.compare.back')}</Button>
      </PageHeader>
      <PageBody>
        {missing ? <Empty icon={FileDiff} title={t('tasks.compare.missing')} />
          : !info ? <p className="text-muted-foreground text-control" aria-busy="true">{t('tasks.compare.loading')}</p>
            : <div className="grid gap-3.5" data-testid="compare-view">
              {waiting && owner ? (
                <Note tone="warning" icon={ShieldAlert} data-testid="compare-approval">
                  <p className="m-0">{t(info.external ? 'tasks.compare.awaitingExternal' : 'tasks.compare.awaiting')}</p>
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Button size="sm" disabled={busy} onClick={() => decide('approved')} data-testid="compare-approve"><Check />{t('tasks.compare.approve')}</Button>
                    <Button size="sm" variant="outline" disabled={busy} onClick={() => decide('rejected')} data-testid="compare-reject">{t('tasks.compare.reject')}</Button>
                  </div>
                </Note>
              ) : null}
              {info.status === 'chosen' && !outcome ? <Note data-testid="compare-chosen-note">{t('tasks.compare.chosenNote', { id: info.chosen })}</Note> : null}
              {info.status === 'discarded' && !outcome ? <Note data-testid="compare-discarded-note">{t('tasks.compare.discardedNote')}</Note> : null}
              {outcome?.kind === 'chosen' ? (
                <Note tone={outcome.joined === 'conflict' ? 'warning' : 'success'} icon={outcome.joined === 'conflict' ? TriangleAlert : GitMerge} data-testid={`compare-joined-${outcome.joined}`}>
                  <p className="m-0">{t(outcome.joined === 'merged' ? 'tasks.compare.merged' : outcome.joined === 'conflict' ? 'tasks.compare.conflict' : 'tasks.compare.pending')}</p>
                  {outcome.joinTask ? <Button size="sm" variant="outline" className="mt-2" onClick={() => go({ view: 'tasks', id: outcome.joinTask })} data-testid="compare-open-join">{t('tasks.compare.openJoin')}</Button> : null}
                </Note>
              ) : null}
              {outcome?.kind === 'discarded' ? <Note data-testid="compare-discarded">{t('tasks.compare.discarded')}</Note> : null}
              {leftover.length ? <Note tone="warning" icon={TriangleAlert} data-testid="compare-leftover">{t('tasks.compare.leftover', { list: leftover.map((l) => `#${l.id}${l.branch ? ` (${l.branch})` : ''}`).join(', ') })}</Note> : null}
              <div className="@container">
                <div className={cn('grid gap-3.5 @min-[44rem]:grid-cols-2', info.attempts.length > 2 && '@min-[66rem]:grid-cols-3')} data-testid="compare-columns">
                  {info.attempts.map((a) => <AttemptColumn key={a.id} a={a} group={info} recommended={info.winner === a.id} canChoose={owner && info.status === 'ready' && !waiting} busy={busy} onChoose={choose} onChanges={(x, label) => setChanges({ a: x, label })} />)}
                </div>
              </div>
              <JudgeBox info={info} />
              {open && owner ? <div className="flex justify-end"><Button variant="outline" disabled={busy} onClick={discard} data-testid="compare-discard"><Trash2 className="size-3.5" />{t('tasks.compare.discard')}</Button></div> : null}
            </div>}
      </PageBody>
      {changes ? <AttemptChanges attempt={{ ...changes.a, project: info?.project }} label={changes.label} onClose={() => setChanges(null)} /> : null}
    </>
  );
}
