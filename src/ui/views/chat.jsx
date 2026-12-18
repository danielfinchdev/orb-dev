// The star view: a conversation with the assistant. DESIGN-SYSTEM §2.2: above the text, the project picker and the
// contextual action slot («Compactar» when the context is filling up, «Iniciar test» on the day's first new chat); under
// it, the brain (agent and model), the reasoning (brain button) and, for a new conversation, the orchestrator (icon and a
// small switch: on = with the assistant, who coordinates the agents; off = directly with the agent chosen).
// each conversation is its own (route.id), several at once.
import { Fragment, memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { orbTurnTails } from '@/lib/turn-cards.js';
import { onTerminalPaste } from '@/lib/terminal-paste.js';
import { TerminalPanel } from '@/components/terminal-panel.jsx';
import { WorkMark } from '@/components/work-mark.jsx';
import { SecretCards } from '@/components/secret-card.jsx';
import { HtmlPages } from '@/components/html-page.jsx';
import { sideSessionIds } from '@/lib/html-mount.js';
import { useDraft } from '@/lib/draft.js';
import { PanelRight, FolderPlus, NotebookPen, Gauge, ShieldQuestion, Square, Pause, Play, Gamepad2, Check, CheckCheck, PencilLine, ShieldAlert, X, ExternalLink, ChevronRight, Presentation, History, FlaskConical, Folder, ListChecks, Info, BellOff, MessageSquare, SquareTerminal, Smartphone, Lightbulb } from 'lucide-react';
import { Robot } from '@/components/robot.jsx';
import { Orb } from '@/components/orb.jsx';
import { Markdown, TypingMarkdown, TypedMarkdown } from '@/components/markdown.jsx';
import { ExtensionRequestCard } from './extensions.jsx';
import { ProjectPicker } from '@/components/project-actions.jsx';
import { ProjectChip } from '@/components/conversation/project-chip.jsx';
import { useLiveTasks, liveOf, ProgressBar, elapsed } from '@/components/live-tasks.jsx';
import { AgentIcon } from '@/components/agent-icon.jsx';
import { ChatBar, BackToList } from '@/components/chat-bar.jsx';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/overlay.jsx';
import { useOrbInbox, useOrbActions } from '@/views/orb/inbox.jsx';
import { NotificationBell } from '@/components/notification-center.jsx';
import { confirm } from '@/components/dialogs.jsx';
import { confirmTest } from '@/components/health-test-confirm.js';
import { ProjectIcon } from '@/components/project-icon.jsx';
import { Button } from '@/components/ui/button.jsx';
import { TaskStatus, WaitLabel, HeldCard, resumeQueue, setQueuePaused } from '@/components/task-state.jsx';
import { Badge } from '@/components/ui/basic.jsx';
import { Switch, BubbleTip } from '@/components/ui/overlay.jsx';
import { bridge, useStore, call, act, setState, getState, go, newChat, openGames, fullPc, initTestOfTheDay, dismissTest, runTest, chatOf, refresh, refreshSoon, navTicket, stillHere, openOrbInfo, closeOrbInfo, loadOrbInboxSoon, phoneLayout, plainSkin, robotSkin, addPending, movePending, dropPending, pendingShown, usePending } from '@/lib/store.js';
import { notify, notifyError, notifyWarn } from '@/lib/notify.js';
import { attachPaths } from '@/lib/attach-paths.js';
import { AttachMenu } from '@/components/conversation/attach-menu.jsx';
import { AttachIcon, AttachedFiles } from '@/components/conversation/attach-chip.jsx';
import { StoppedCard } from '@/components/conversation/stopped-card.jsx';
import { canCapture, captureFrame } from '@/lib/window-capture.js';
import { approveTask, rejectTask } from '@/components/task-approval.jsx';
import { pickGreeting, suggestionsFor, greetingFor, greetingTitle } from '@/lib/greeting.js';
import { OrbBall } from '@/components/orb-ball.jsx';
import { speak, hush, greeted, markGreeted } from '@/lib/voice.js';
import { LiveActivity, QuestionCard } from '@/components/chat-live.jsx';
import { AccountActions } from '@/components/account-notice.jsx';
import { BrainPicker, BrainChip, ReasoningMenu, UsageBubble, useCatalog, useUsageBubble, favoriteLabel, modelLabel, AUTO } from '@/components/brain-picker.jsx';
import { favoriteBrains } from '@/lib/favorite-brains.js';
import { stepFavorite } from '../../shared/favorite-brains.mjs';
import { useShortcut } from '@/lib/keys.js';
import { useAddToChat, appendToBox } from '@/lib/add-to-chat.js';
import { ContextSlot } from '@/components/context-slot.jsx';
import { WorkspacePills } from '@/components/workspace-pills.jsx';
import { baseName, cn } from '@/lib/utils.js';
import { DECISION, AGENT, PERMISSION, options } from '@/lib/labels.js';
import { unlockCore } from '@/lib/core-access.js';
import { useT, useLocale } from '@/lib/i18n.js';
import { AutonomySwitch, globalMode } from '@/components/autonomy-switch.jsx';
import { OrchestratorIcon } from '@/components/orchestrator-icon.jsx';
import { keepSame } from '@/lib/memo.js';
import { useAutoScroll, Composer } from '@/components/conversation/composer.jsx';
import { MessageBox, TurnActions } from '@/components/conversation/message-box.jsx';
import { ColdNotice } from '@/components/conversation/cold-notice.jsx';
import { BarPause, COMPACT_AT, CompactButton } from '@/components/conversation/bar.jsx';
import { ContextMeter } from '@/components/conversation/context-meter.jsx';
import { needsApproval } from '@/lib/task-approval.js';
import { quiet } from '@/lib/quiet.js';
import { MoreButton, IconButton } from '@/components/ui/primitives.jsx';
import { ConversationTrail, useTrailScroll } from '@/components/conversation/trail.jsx';


// a different greeting each time the chat opens (lib/greeting.js); the last one is remembered so it does not repeat.
// one that names the project («Seguimos con «orb-bots»») follows the project chosen for the new chat afterwards:
// it names the new one, or gives way to one without a project (picked at the same time) after «Sin proyecto».
function useGreeting(project) {
  const [g] = useState(() => {
    const { app, tasks, projects } = getState();
    let last = {}; try { last = JSON.parse(localStorage.getItem('orb.greet') || '{}'); } catch { /* none */ }
    const ask = { tasks, first: !tasks.length && !projects.length, serious: plainSkin(app.config.ui?.skin), last: last.key };
    const pick = pickGreeting({ ...ask, project: app.activeProject?.name ?? null });
    try { localStorage.setItem('orb.greet', JSON.stringify({ key: pick.key })); } catch { /* storage unavailable */ }
    return { ...pick, plain: pick.key === 'greet.project' ? pickGreeting({ ...ask, project: null }) : null };
  });
  return greetingFor(g, project);
}

// Memoised: the list (up to 120 lines) is not drawn again while the assistant streams its answer.
const Message = memo(function Message({ m, name, user, onChanges, tail, onPin }) {
  const t = useT();
  if (m.meta?.kind === 'question') return <QuestionCard m={m} />;
  // for a big request, the assistant's advice to define it on the Pizarra, with the way there.
  if (m.meta?.kind === 'board') return (
    <MessageBox name={name} at={m.at} data-testid="board-suggestion" actions={<Button size="sm" onClick={() => go('board')} data-testid="open-board"><Presentation />{t('chat.openBoard')}</Button>}>
      <Markdown>{m.body}</Markdown>
    </MessageBox>
  );
  // the person's and the assistant's saved messages can be pinned (one still on its way has no saved line yet)
  const pin = onPin && m.pinned_at !== undefined ? { pinned: Boolean(m.pinned_at), onToggle: () => onPin(m) } : undefined;
  if (m.role === 'usuario') return <MessageBox user id={`msg-${m.id}`} pin={pin} name={user || t('chat.you')} at={m.at}>{m.body}<AttachedFiles files={m.meta?.images} /></MessageBox>;
  if (m.role === 'orb') {
    const report = m.meta?.kind === 'report' && m.meta.tasks?.length ? m.meta : null;
    const actions = report ? (
      <span className="contents" data-testid="report-actions">
        {report.accepted ? <Badge variant="success"><Check />{t('chat.accepted', { ids: report.tasks.map((id) => `#${id}`).join(', ') })}</Badge> : (<>
          <Button size="xs" className="px-2.5" onClick={() => act(call('chat.accept', { id: m.id }), t('chat.acceptDone'))}><Check />OK</Button>
          <Button size="xs" className="px-2.5" variant="outline" onClick={() => onChanges(report.tasks)}><PencilLine />{t('chat.requestChanges')}</Button>
          <span className="text-muted-foreground text-xs">{t('chat.tasksList', { ids: report.tasks.map((id) => `#${id}`).join(', ') })}</span>
        </>)}
      </span>
    ) : null;
    return <MessageBox id={`msg-${m.id}`} pin={pin} name={name} at={m.at} actions={actions}><TypedMarkdown tail={tail}>{m.body}</TypedMarkdown></MessageBox>;
  }
  if (m.meta?.kind === 'approval' || m.meta?.kind === 'task-approval') return <ChatApproval m={m} />;
  // an agent made a skill or an MCP server and asks for it to be turned on.
  if (m.meta?.kind === 'extension' && m.meta.extension) return <ExtensionRequestCard m={m} />;
  if (m.meta?.kind === 'attention' && m.meta.task) return <TaskApprovalLine m={m} />;
  // the assistant's suggestion to play while the agents work, with the button that opens the games.
  if (m.meta?.kind === 'games') return (
    <div className="chat-actions bg-muted/70 text-muted-foreground mx-auto flex max-w-[88%] flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-2 text-center text-control">
      <span>{m.body}</span>
      {!fullPc() ? null : <Button size="xs" variant="soft" onClick={openGames} data-testid="chat-play"><Gamepad2 />{t('chat.playButton')}</Button>}
    </div>
  );
  // the tasks of this chat wait because the queue is paused: «Reanudar» right there (while it still is).
  if (m.meta?.kind === 'paused') return <PausedLine body={m.body} />;
  if (m.meta?.kind === 'account') return <AccountLine m={m} />;
  // Orb ended a turn itself (the guard, a time limit): the reason, and the task's own «Ver tarea» / «Deshacer».
  if (m.meta?.kind === 'turn-stopped') return <StoppedCard m={m} name={name} />;
  // a finished task says it in one line; what the agent reported (technical) unfolds on request.
  if (m.meta?.kind === 'task-end' && m.meta.result) return (
    <div className="bg-muted/70 text-muted-foreground mx-auto max-w-[88%] rounded-xl px-3.5 py-2 text-center text-control">
      <div className="whitespace-pre-wrap wrap-anywhere">{m.body}</div>
      <Details label={t('chat.seeResult')} className="text-left"><div className="mt-1.5 max-h-60 overflow-auto text-xs whitespace-pre-wrap break-words">{m.meta.result}</div></Details>
    </div>
  );
  return <div className="bg-muted/70 text-muted-foreground mx-auto max-w-[88%] rounded-xl px-3.5 py-2 text-center text-control whitespace-pre-wrap wrap-anywhere">{m.body}</div>;
});

// A fold: a small link that shows what is inside (details the user may want, not by default).
function Details({ label, className, children }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={className}>
      <button type="button" className="text-muted-foreground hover:text-foreground mt-1 inline-flex cursor-pointer items-center gap-1 text-xs underline-offset-2 hover:underline" onClick={() => setOpen(!open)} aria-expanded={open}>
        <ChevronRight className={cn('size-3 transition-transform', open && 'rotate-90')} />{label}
      </button>
      {open ? children : null}
    </div>
  );
}

// A permission request in the chat: the assistant's own (free mode) or one of a task (answered here or in the task).
function ChatApproval({ m }) {
  const t = useT();
  // how the request ended comes from the engine too (answered in the task, nobody answered, the task stopped).
  const [local, setLocal] = useState(null);
  const task = m.meta.kind === 'task-approval';
  // the assistant does not run commands itself (free mode is a direct conversation): an old request of its is over.
  const state = local ?? (task ? m.meta.status ?? 'pending' : m.meta.status === 'pending' || !m.meta.status ? 'expired' : m.meta.status);
  const answer = async (decision) => {
    const r = await act(call('sessions.approve', { id: m.meta.session, request: m.meta.request, decision }));
    if (r !== undefined) setLocal(decision === 'deny' ? 'denied' : decision === 'always' ? 'always' : 'allowed');
  };
  const done = state !== 'pending';
  const badge = DECISION[state] ?? DECISION.denied;
  return (
    <div className={cn('mx-auto w-full max-w-[88%] rounded-xl border px-3.5 py-2.5 text-control', done ? 'bg-muted/50' : 'border-warning/50 bg-warning/10')}>
      <div className="flex items-start gap-2"><ShieldAlert className={cn('mt-0.5 size-4 shrink-0', done ? 'text-muted-foreground' : 'text-warning-ink')} /><div className="min-w-0 flex-1 whitespace-pre-wrap break-words">{m.body}</div></div>
      {/* the command itself, for whoever wants to look: never in the sentence. */}
      {m.meta.detail ? <Details label={t('chat.seeDetails')} className="pl-6"><pre className="bg-muted mt-1.5 max-h-48 overflow-auto rounded-md px-2.5 py-1.5 font-mono text-micro whitespace-pre-wrap break-all">{m.meta.detail}</pre></Details> : null}
      <div className="chat-actions mt-2 flex flex-wrap items-center gap-2 pl-6">
        {done ? <Badge variant={badge[1]}>{badge[0]}</Badge> : (<>
          <Button size="xs" className="px-2.5" onClick={() => answer('allow')}><Check />{t('chat.allow')}</Button>
          {m.meta.once ? null : <Button size="xs" className="px-2.5" variant="outline" onClick={() => answer('always')} data-testid="chat-approve-always"><CheckCheck />{t('chat.always')}</Button>}
          <Button size="xs" className="px-2.5" variant="outline" onClick={() => answer('deny')}><X />{t('chat.deny')}</Button>
        </>)}
        {task ? <Button size="xs" className="px-2.5" variant="ghost" onClick={() => go({ view: 'session', id: m.meta.session })}><ExternalLink />{t('chat.viewTask')}</Button> : null}
      </div>
    </div>
  );
}

// a task that waits for the user's approval, with «Aprobar» and «Rechazar» right in the chat
// Once answered, how it ended. It is a card: «"Publicar la web" necesita tu aprobación»,
// the reason in words and Rechazar · Ver la tarea · Aprobar.
const whyOf = (body) => /\(([^()]*)\)\.?\s*$/.exec(String(body ?? ''))?.[1]?.trim() || null;
function TaskApprovalLine({ m }) {
  const t = useT();
  const task = useStore((s) => s.tasks.find((x) => x.id === m.meta.task) ?? null);
  const [busy, setBusy] = useState(false);
  const waiting = task?.status === 'awaiting_approval';
  const run = async (fn) => { setBusy(true); try { await fn(task); } finally { setBusy(false); } };
  // why it waits, in plain words from the task's own data (its sensitivity), not the short labels of the log.
  const reasons = (task?.sensitivity ?? []).map((k) => t(`orbchats.why.${k}`)).filter((x) => x && !x.startsWith('orbchats.why.'));
  const why = reasons.length ? reasons.join(t('orbchats.whyAnd')) : whyOf(m.body);
  return (
    <div className={cn('mx-auto w-full max-w-[92%] rounded-xl border px-3.5 py-3 text-control shadow-xs', waiting ? 'bg-card border-warning/45' : 'bg-muted/50')} data-testid="chat-task-approval" data-status={task?.status ?? 'gone'}>
      <div className="flex items-start gap-2">
        <ListChecks className={cn('mt-0.5 size-4 shrink-0', waiting ? 'text-warning-ink' : 'text-muted-foreground')} />
        <div className="min-w-0 flex-1">
          {task ? <div className="font-medium">{t('orbchats.cardTitle', { title: task.title })}</div> : <div className="whitespace-pre-wrap break-words">{m.body.replace(/^⚠️\s*/u, '')}</div>}
          {task && why ? <div className="text-muted-foreground mt-0.5 text-control">{t('orbchats.cardWhy', { why })}</div> : null}
        </div>
      </div>
      <div className="chat-actions mt-2.5 flex flex-wrap items-center gap-2 sm:pl-6">
        {waiting ? (<>
          <Button size="xs" className="px-2" variant="ghost" onClick={() => go({ view: 'tasks', id: m.meta.task })} data-testid="chat-task-open">{t('orbchats.taskOpen')}</Button>
          <span className="flex-1" />
          <Button size="xs" className="px-3" variant="outline" disabled={busy} onClick={() => run(rejectTask)} data-testid="chat-task-reject">{t('tasks.reject')}</Button>
          <Button size="xs" className="px-3" disabled={busy} onClick={() => run(approveTask)} data-testid="chat-task-approve"><Check />{t('tasks.approve.ok')}</Button>
        </>) : (<>
          {task ? <TaskStatus task={task} /> : null}
          <Button size="xs" className="px-2.5" variant="ghost" onClick={() => go({ view: 'tasks', id: m.meta.task })}><ExternalLink />{t('chat.viewTask')}</Button>
        </>)}
      </div>
    </div>
  );
}

// What the agents of this conversation's tasks ask or show (a private secret, an isolated HTML page), over the box as under an
// agent's own chat: they are the same cards, read from the agent's session of each task.
function TaskSideCards({ conversation }) {
  const ids = useStore((s) => sideSessionIds(s.tasks, conversation).join(','));
  if (!ids || !fullPc()) return null;
  const list = ids.split(',');
  // one list of pages for all the sessions: the internet rule (html-mount.js) must see the whole set at once
  return <>{list.map((sid) => <SecretCards key={sid} sessionId={sid} />)}<HtmlPages sessionIds={list} choices={false} capped /></>;
}

// the tasks of this conversation that are running or waiting their turn, each as one live line in the
// conversation (agent, «Tarea #3», what it is doing now, a small bar and the time); a click opens it in Tareas. The
// agent's own conversation and «Cancelar» stay a click away, as in the block they replace.
function TaskLines({ conversation }) {
  const live = useLiveTasks();
  // and the ones held for review (a mass deletion…), as a card with «Aceptar» and «Deshacer».
  const tasks = useStore((s) => (conversation == null ? [] : s.tasks.filter((x) => x.conversation_id === conversation && (x.status === 'running' || x.status === 'queued' || x.held))));
  if (!tasks.length) return null;
  return <div className="grid gap-2" data-testid="task-lines">{[...tasks].sort((a, b) => a.id - b.id).map((x) => (x.held ? <HeldCard key={x.id} task={x} link className="mx-auto w-full max-w-[92%]" /> : <TaskLine key={x.id} task={x} live={liveOf(live, x.id)} />))}</div>;
}
function TaskLine({ task, live }) {
  const t = useT();
  const running = task.status === 'running';
  const agent = live?.agent ?? task.assigned_to ?? (task.agent !== 'any' ? task.agent : null);
  const now = live?.note || live?.last || task.title;
  const cancel = async () => { if (await confirm(t('comp.live.cancelTask'), t('comp.live.cancelBody', { agent: AGENT[agent] ?? agent ?? '' }), { ok: t('comp.live.cancelTask'), cancel: t('comp.live.back'), danger: true })) act(call('tasks.cancel', { id: task.id }), t('comp.live.cancelled')); };
  return (
    <div className="group/task bg-card/85 mx-auto flex w-full max-w-[92%] items-center gap-2.5 rounded-xl border px-3 py-2 text-control" data-testid="task-line" data-status={task.status}>
      {agent ? <AgentIcon agent={agent} className={cn('size-4', running && 'animate-pulse')} /> : <ListChecks className="text-muted-foreground size-4 shrink-0" />}
      <button type="button" className="min-w-0 flex-1 cursor-pointer truncate text-left hover:underline" onClick={() => go({ view: 'tasks', id: task.id })} title={task.title}>
        <span className="font-semibold">{t('orbchats.taskN', { id: task.id })}</span>
        <span className="text-muted-foreground">{agent ? ` · ${AGENT[agent] ?? agent}` : ''} · </span>{now}
      </button>
      {running ? <ProgressBar percent={live?.percent ?? null} quiet={live?.quietMin >= 5} className="w-16 shrink-0 sm:w-24" /> : <WaitLabel task={task} />}
      {running && live?.startedAt ? <span className="text-muted-foreground shrink-0 text-xs tabular-nums">{elapsed(Date.now() - live.startedAt)}</span> : null}
      {live?.sessionId ? <BubbleTip title={t('comp.live.viewConv')}><Button size="icon-xs" variant="ghost" className="opacity-60 group-hover/task:opacity-100" aria-label={t('comp.live.viewConv')} onClick={() => go({ view: 'session', id: live.sessionId })}><MessageSquare /></Button></BubbleTip> : null}
      <BubbleTip title={t('comp.live.cancelTitle')}><Button size="icon-xs" variant="ghost" className="opacity-60 group-hover/task:opacity-100" aria-label={t('comp.live.cancelTitle')} onClick={cancel} data-testid="task-line-cancel"><Square className="size-3 fill-current" /></Button></BubbleTip>
    </div>
  );
}

// The title of a conversation in the middle of a bar, and under it, small, its project with its icon (direct
// conversations, views/session.jsx).
// The chat's account notice (the engine writes the text): «Sigue con STAMINA…» or why a fixed account cannot take the message,
// with what can be done while the message waits. The buttons live only while the wait does.
function AccountLine({ m }) {
  const id = useStore((s) => s.route?.id ?? null);
  const hold = useStore((s) => chatOf(s, id)?.hold ?? null);
  const run = (promise) => act(promise).then(() => refreshSoon());
  return (
    <div className="chat-actions bg-muted/70 text-muted-foreground mx-auto flex max-w-[88%] flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-2 text-center text-control" data-testid="chat-account-line" data-kind={m.meta.problem?.kind ?? 'switched'}>
      <div className="min-w-0 [&_p]:m-0"><Markdown>{m.body}</Markdown></div>
      <AccountActions problem={m.meta.problem} hold={hold} onWait={() => run(call('chat.holdWait', { conversation: id }))}
        onUse={(account) => run(call('chat.settings', { conversation: id, account }))} onAuto={() => run(call('chat.settings', { conversation: id, account: AUTO }))} />
    </div>
  );
}

function PausedLine({ body }) {
  const t = useT();
  const paused = useStore((s) => Boolean(s.app?.paused));
  return (
    <div className="chat-actions bg-muted/70 text-muted-foreground mx-auto flex max-w-[88%] flex-wrap items-center justify-center gap-x-3 gap-y-2 rounded-xl px-3.5 py-2 text-center text-control" data-testid="chat-paused">
      <span>{body}</span>
      {paused ? <Button size="xs" variant="soft" onClick={() => resumeQueue(t)} data-testid="chat-resume"><Play />{t('tasks.wait.resume')}</Button> : null}
    </div>
  );
}
// The orchestrator in the composer: its icon and a small switch; the tooltip explains it. A conversation keeps the way it
// started (locked): the switch shows it, and the tooltip says how to talk to an agent directly.
function OrchestratorSwitch({ on, onChange, name, cursor, locked = false }) {
  const t = useT();
  return (
    <BubbleTip title={t('chat.orchestratorTip', { name })} text={locked ? t('chat.orchestratorLocked', { name }) : cursor ? t('chat.orchestratorCursor', { name }) : on ? t('chat.orchestratorOn') : t('chat.orchestratorOff')} side="top">
      <label className={cn('flex h-[var(--ctl)] shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] px-2 text-control', locked ? 'cursor-default' : 'hover:bg-accent/60 cursor-pointer')} data-testid="orchestrator">
        <OrchestratorIcon className={cn('size-4', on ? 'text-primary-text' : 'text-muted-foreground')} />
        {/* locked is a fixed fact of the conversation, not a switched-off control: it keeps the full accent (no dimming) */}
        <Switch size="sm" className="disabled:opacity-100" checked={on} disabled={locked} onCheckedChange={(v) => onChange(v === true)} aria-label={t('chat.orchestrator')} data-testid="orchestrator-check" />
      </label>
    </BubbleTip>
  );
}

// the answer being written, the only part of the conversation that follows each streamed piece (drawn once per
// frame: lib/store.js › chatStateSoon); it is typed on screen (TypingMarkdown) and its finished blocks are not parsed
// again. The saved message that replaces it goes on typing from there (TypedMarkdown).
function LiveAnswer({ id, name }) {
  const t = useT();
  const chat = useStore((s) => chatOf(s, id)) ?? {};
  return (
    <div className="flex gap-3">
      <Robot size={32} mood={chat.partial ? 'talking' : 'thinking'} className="mt-0.5" />
      <div className="chat-glass min-w-0 flex-1">
        <div className="text-muted-foreground mb-1 text-xs">{name}</div>
        {chat.partial ? <TypingMarkdown text={chat.partial} tail={`chat:${id}`} /> : null}
        {chat.waiting ? <div className="text-muted-foreground text-control" data-testid="chat-waiting-turn">{t('chat.waitingTurn')}</div> : <LiveActivity chat={chat} />}
      </div>
    </div>
  );
}

// Orbe's own mark: the robot's head in the Orb theme (the only one with the robot), a dot in the accent of the assistant in
// the others.
function OrbeMark({ size = 16 }) {
  if (robotSkin(useStore((s) => s.app?.config?.ui?.skin))) return <Robot size={size} head still className="shrink-0" />;
  return <span className="text-info shrink-0 leading-none" style={{ fontSize: Math.round(size * 0.9) }} aria-hidden="true">●</span>;
}
const SUGGESTION_ICON = { 'chat.suggestion1': FolderPlus, 'chat.suggestion2': ListChecks, 'chat.suggestion4': NotebookPen, 'chat.suggestion5': Gauge, 'chat.suggestionStart': Lightbulb };
// «2 tareas en curso · 1 espera tu aprobación» under the greeting: what is going on, and the link to the tasks.
function HeroStatus() {
  const t = useT();
  const running = useStore((s) => s.tasks.filter((x) => x.status === 'running').length);
  const waiting = useStore((s) => s.tasks.filter(needsApproval).length);
  if (!running && !waiting) return null;
  return (
    <div className="text-muted-foreground text-control flex flex-wrap items-center justify-center gap-1.5" data-testid="chat-status">
      {running ? <span className="inline-flex items-center gap-1.5"><WorkMark seed="hero" size={14} />{t(`chat.statusRunning.${running === 1 ? 'one' : 'many'}`, { n: running })}</span> : null}
      {running && waiting ? <span className="text-faint-foreground" aria-hidden="true">·</span> : null}
      {waiting ? <span className="inline-flex items-center gap-1.5"><ShieldQuestion className="text-warning-ink size-3.5" aria-hidden="true" /><button type="button" className="text-primary-text cursor-pointer hover:underline" onClick={() => go('tasks')}>{t(`chat.statusWaiting.${waiting === 1 ? 'one' : 'many'}`, { n: waiting })}</button></span> : null}
    </div>
  );
}

// The centred home needs room beside the sidebar; narrower windows keep the box docked at the bottom.
const WIDE = '(min-width: 768px)';
const watchWide = (fn) => { const m = window.matchMedia(WIDE); m.addEventListener('change', fn); return () => m.removeEventListener('change', fn); };
const useWide = () => useSyncExternalStore(watchWide, () => window.matchMedia(WIDE).matches);

// The mark over the greeting: the painted ball, the big sibling of the project dots, in every theme but «orb», the
// animated one, which keeps its live robot head. Decorative: the greeting under it already says everything.
function HomeHead({ small, speaking }) {
  const alive = robotSkin(useStore((s) => s.app?.config?.ui?.skin));
  return <span className="home-head shrink-0" aria-hidden="true">{alive ? <Orb pose="head" size={small ? 52 : 60} live title="" /> : <OrbBall size={small ? 72 : 88} speaking={speaking} />}</span>;
}

// The title of the home: the greeting picked for this visit, as one short line.
function useHomeTitle(greeting, userName, name) {
  const t = useT();
  const locale = useLocale();
  return greetingTitle(greeting, { t, locale, userName, name });
}

// The greeting is read aloud each time Orb is opened, the first time its home shows (Settings › Appearance › Sound): in
// the PC window, with the home in view, with sounds on, the greeting voice turned on (ui.voiceKit) and the interface
// in Spanish, the only language it speaks. Leaving the home hushes it. A webview that will not speak before the person
// has touched the page gets one more try, at the first touch while the greeting is still fresh; there are never more
// than two tries, so a voice that cannot speak does not keep asking. Returns whether it is speaking; the ball follows
// the voice by itself (lib/voice.js › onVoiceBeat).
const VOICE_DELAY = 700;
const VOICE_FRESH = 20000;
const VOICE_TRIES = 2;
function useGreetingVoice(title, on) {
  const [speaking, setSpeaking] = useState(false);
  const locale = useLocale();
  // «Sonidos» off silences the voice too: it is Orb's own switch for everything it plays
  const enabled = useStore((s) => s.app?.config?.ui?.sounds !== false && Boolean(s.app?.config?.ui?.voiceKit)) && on && String(locale).startsWith('es');
  const volume = useStore((s) => s.app?.config?.ui?.volume ?? 0.5);
  const now = useRef(null); now.current = { title, locale, volume };
  useEffect(() => {
    if (!enabled || greeted()) return undefined;
    let live = true;
    let asked = false;
    let tries = 0;
    const since = Date.now();
    const start = () => {
      if (!live || asked || tries >= VOICE_TRIES || document.visibilityState !== 'visible' || greeted()) return;
      asked = true; tries += 1;
      const { title: text, locale: lang, volume: v } = now.current;
      speak(text, { locale: lang, volume: Math.min(1, v + 0.3), current: () => live && now.current.title === text, onStart: () => { markGreeted(); if (live) setSpeaking(true); }, onEnd: () => { if (live) setSpeaking(false); } })
        .then((ok) => { if (!ok) asked = false; });
    };
    const touched = () => { if (Date.now() - since < VOICE_FRESH) start(); };
    const timer = setTimeout(start, VOICE_DELAY);
    document.addEventListener('visibilitychange', start);
    window.addEventListener('pointerdown', touched, { capture: true, passive: true });
    window.addEventListener('keydown', touched, { capture: true, passive: true });
    return () => {
      // only a greeting this visit started is cut: another voice (the sample in Ajustes) is not this hook's to stop
      live = false; clearTimeout(timer); if (asked) hush(); setSpeaking(false);
      document.removeEventListener('visibilitychange', start);
      window.removeEventListener('pointerdown', touched, { capture: true });
      window.removeEventListener('keydown', touched, { capture: true });
    };
  }, [enabled]);
  return speaking;
}

function HomeGreeting({ title, small, speaking }) {
  return (
    <div className={cn('chat-glass chat-hero flex flex-col items-center justify-center', small ? 'gap-4' : 'gap-5')} data-home-greeting>
      <HomeHead small={small} speaking={speaking} />
      <h2 className="hero-title text-balance text-center text-2xl sm:text-[2.125rem] sm:leading-[1.15]" data-testid="chat-greeting">{title}</h2>
    </div>
  );
}

function HomePills({ project, empty, onPick }) {
  const t = useT();
  return (
    <div className="flex max-w-2xl flex-wrap justify-center gap-2" role="group" aria-label={t('chat.suggestions')}>{suggestionsFor(project, { empty }).map((s) => { const Icon = SUGGESTION_ICON[s]; return <Button key={s} variant="outline" size="sm" className="h-auto max-w-full shrink rounded-full py-1.5 whitespace-normal" onClick={() => onPick(t(s))}>{Icon ? <Icon /> : null}{t(s)}</Button>; })}</div>
  );
}

// onConversation / project: inside God mode, a new conversation stays there (in its project) instead of navigating.
export function ChatView({ route, onConversation, project: inProject }) {
  const t = useT();
  const app = useStore((s) => s.app);
  const version = useStore((s) => s.version);
  const id = route?.id ?? null;
  const conv = useStore((s) => (id == null ? null : s.conversations.find((c) => c.id === id) ?? null));
  const [rows, setRows] = useState([]);
  const box = useDraft();
  // what is attached to the message being written (absolute paths, at most 10), as in an agent's chat (views/session.jsx)
  const [images, setImages] = useState([]);
  const addImages = (paths) => setImages((prev) => [...new Set([...prev, ...(paths ?? []).filter(Boolean)])].slice(0, 10));
  const capture = async () => {
    try {
      const dataUrl = await captureFrame(); if (!dataUrl) return;
      const saved = await act(call('images.mark', { dataUrl })); if (saved?.path) addImages([saved.path]);
    } catch { notifyError(t('session.captureFailed')); }
  };
  // a picture pasted from the clipboard has no path: it is saved by the engine like a captured window
  const fromTransfer = (dt) => attachPaths(dt, { mobile: Boolean(bridge.mobile), pathForFile: (f) => bridge.pathForFile(f), mark: (dataUrl) => act(call('images.mark', { dataUrl })) })
    .then(({ paths, failed }) => { if (failed) notifyWarn(t('session.pasteFailed')); return paths; });
  // files attached in one conversation never travel to another one
  useEffect(() => { setImages([]); }, [id]);
  const idNow = useRef(id); idNow.current = id;
  // text sent here by the project search (Ctrl+P / Ctrl+Shift+F) or by «Añadir al chat»
  useAddToChat((text) => box.set((prev) => appendToBox(prev, text)));
  // the Android app: what was shared from another app («Compartir con Orb») is waiting in the text box to be sent.
  useEffect(() => {
    if (!bridge.takeShared) return undefined;
    const take = () => { const got = bridge.takeShared(); if (got) box.set((prev) => (prev.trim() ? `${prev.trimEnd()}\n${got}` : got)); };
    take();
    window.addEventListener('orb:shared', take);
    return () => window.removeEventListener('orb:shared', take);
  }, []);
  const name = app.config.assistantName;
  // only what this view draws from the conversation's live state (the streamed text is LiveAnswer's): a streamed
  // piece does not redraw the whole view.
  const chat = useStore((s) => { const c = chatOf(s, id); return { busy: Boolean(c?.busy), waiting: Boolean(c?.waiting), used: c?.context?.used ?? null, size: c?.context?.size ?? null, pendingAccount: c?.pending?.account ?? null, pendingFixed: Boolean(c?.pending?.fixed), pendingOn: Boolean(c?.pending), holdKind: c?.hold?.kind ?? null }; });
  // on a phone, the brain and «Orquestador» of a NEW conversation are chosen for that conversation alone (the ones
  // new conversations start with are a setting of the PC).
  const [draft, setDraft] = useState(null);
  const local = Boolean(bridge.mobile) && id == null;
  const defaults = { ...(app.assistant ?? {}), ...(local ? draft ?? {} : {}) };
  // A long conversation shows its last 160 lines; the earlier ones, on request.
  const [older, setOlder] = useState([]);
  const [more, setMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const rowsRef = useRef(rows); rowsRef.current = rows;
  const olderRef = useRef(older); olderRef.current = older;
  useEffect(() => { setRows([]); setOlder([]); setMore(false); setLoadFailed(false); }, [id]);
  // The list: at once when the chat opens; a change elsewhere (`version` moves on every board change, several times a
  // second while agents work) fetches it again a moment later, once per burst. Only the newest answer is kept.
  const seq = useRef(0);
  const fetchList = useCallback(() => {
    const my = ++seq.current;
    // the answer belongs to this conversation (the ticket drops any other), whichever route the store holds: the
    // God mode chat and the unfocused pane of the split view are not the store's route
    call('chat.list', { conversation: id }).then((r) => {
      if (my !== seq.current) return;
      setLoadFailed(false);
      if (olderRef.current.length) {
        // the newest window moved on: what slid out of it joins the older lines, so none vanishes between the two
        const first = r[0]?.id;
        const slid = first == null ? [] : rowsRef.current.filter((x) => x.id < first);
        if (slid.length) setOlder((o) => { const have = new Set(o.map((x) => x.id)); return [...o, ...slid.filter((x) => !have.has(x.id))]; });
      } else setMore(r.length >= 160);
      setRows((prev) => keepSame(prev, r));
    }).catch((e) => { if (my === seq.current && !rowsRef.current.length) setLoadFailed(true); quiet(e); });
  }, [id]);
  useEffect(() => { seq.current++; if (id != null) fetchList(); }, [id, fetchList]);
  const firstVersion = useRef(version);
  useEffect(() => {
    if (id == null || version === firstVersion.current) return undefined;
    const h = setTimeout(fetchList, 250);
    return () => clearTimeout(h);
  }, [id, version, fetchList]);
  const askChanges = useCallback((ids) => box.set(t('chat.changesFor', { ids: ids.map((x) => `#${x}`).join(', ') })), [t, box]);
  const [loading, setLoading] = useState(false);
  const loadOlder = async () => {
    const first = (older[0] ?? rows[0])?.id; if (loading || !first) return; setLoading(true);
    const r = await act(call('chat.list', { conversation: id, before: first }));
    if (r) { setOlder((o) => [...r, ...o]); setMore(r.length >= 120); }
    setLoading(false);
  };
  useEffect(() => { initTestOfTheDay(); }, []);
  // its marks in the Orb zone's list (pinned, muted, unread); what is on screen is marked read.
  useOrbInbox();
  const item = useStore((s) => (id == null ? null : (s.orbInbox?.items ?? []).find((x) => x.key === `conversation:${id}`) ?? null));
  const unread = item?.unread ?? 0;
  // A chat the user marks as unread while it is on screen stays so until a new line arrives: only the moment it opens
  // or a line that comes after the mark reads it.
  const openAt = useRef({ id: null, at: 0 });
  if (openAt.current.id !== id) openAt.current = { id, at: Date.now() };
  const keep = useRef({ rows: null });
  const settled = Date.now() - openAt.current.at > 2500;
  if (!item?.markedUnread) keep.current.rows = null;
  else if (settled && keep.current.rows == null) keep.current.rows = rows.length;
  const keptUnread = Boolean(item?.markedUnread) && settled && rows.length <= keep.current.rows;
  useEffect(() => {
    if (id == null || !unread || keptUnread) return undefined;
    const run = () => { if (document.visibilityState === 'visible') call('inbox.markRead', { kind: 'conversation', id }).then(() => loadOrbInboxSoon(0)).catch(quiet); };
    const timer = setTimeout(run, 350);
    document.addEventListener('visibilitychange', run);
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', run); };
  }, [id, unread, rows.length]);
  const showTest = useStore((s) => s.testToday) === true && id == null;
  // the line the turn just wrote, from the state that ended it (until the conversation is read again), and the
  // messages the user sent that the engine has not saved yet: no wait and no gap on screen.
  const answer = useStore((s) => (id == null ? null : s.answers?.[id] ?? null));
  const pending = usePending(id == null ? 'new' : `chat:${id}`);
  const scroll = useAutoScroll([rows.length, chat.busy, id, pending.length, answer?.id]);
  const trail = useTrailScroll(scroll);
  const catalog = useCatalog();
  const brain = conv
    ? { agent: conv.agent ?? 'claude', model: conv.model ?? '', account: conv.account_fixed && conv.account ? conv.account : AUTO, live: conv.account ?? null, reasoning: conv.reasoning ?? 'medium', pending: chat.pendingOn ? { account: chat.pendingAccount, fixed: chat.pendingFixed } : null }
    // a new chat: the account chosen for it (a phone's draft) or the one new chats start with; automatic unless it is fixed
    : { agent: defaults.agent ?? 'claude', model: defaults.model ?? '', account: local && draft && 'account' in draft ? draft.account : defaults.accountFixed ? defaults.account : AUTO, live: null, reasoning: defaults.reasoning ?? 'medium' };
  const orchestrate = conv ? true : defaults.orchestrate !== false;
  const bubble = useUsageBubble(catalog, brain);
  const userName = useStore((st) => st.app?.config?.userName?.trim() || '');
  const [sending, setSending] = useState(false);
  // the terminal under the chat (PC): in the project's folder, or in Orb's when the conversation has none
  const [terminal, setTerminal] = useState(false);
  const [termDraft, setTermDraft] = useState('');
  // only the pane the command was pasted from reacts: a split view has two chats, each with its own folder
  useEffect(() => (fullPc() && !onConversation ? onTerminalPaste((line, from) => { const pane = from?.closest?.('[data-paste-chat]'); if (from && pane?.getAttribute('data-paste-chat') !== String(id ?? 'new')) return; setTerminal(true); setTermDraft(line); }) : undefined), [id]);
  useEffect(() => { setTerminal(false); setTermDraft(''); }, [id]);
  // in God mode, a new conversation goes to the project chosen there, and the bar says that one.
  const projects = useStore((s) => s.projects);
  const workProject = inProject ? projects.find((p) => p.name === inProject) ?? { name: inProject } : app.activeProject ?? null;
  const greeting = useGreeting(workProject?.name ?? null);

  // inside God mode, the project chosen there right now (the answer to a first message may come after a change).
  const projectNow = useRef(inProject); projectNow.current = inProject;
  // a NEW direct chat works in the project's folder («Local») or in a worktree of its own (a branch to start from)
  const [where, setWhere] = useState({ mode: 'local', base: '' });
  // What the user picked in the permissions menu before the first message: a level beyond «Auto»/«Preguntar» and the phone.
  // It belongs to the direct chat the first message creates; «Acceso total» and the phone ask for the master password then.
  const [access, setAccess] = useState({ permission: null, android: false });
  // The user went elsewhere while the first message was on its way: they stay where they are, and a notice says where
  // the message is (one click away).
  const leftBehind = (target, title) => notify({ title: t('chat.startedIn', { title }), body: t('chat.startedInBody'), tone: 'info', go: target, action: { label: t('notice.open'), onClick: () => go(target) } });
  const send = async () => {
    const typed = box.message().trim(); if ((!typed && !images.length) || sending) return;
    // only files: the same line an agent's chat sends
    const msg = typed || t('session.lookAtFiles'); const sentImages = images;
    box.set(''); box.clearBlocks(); setImages([]);
    dismissTest();
    const mine = addPending(id == null ? 'new' : `chat:${id}`, msg, lastId);
    const files = sentImages.length ? { images: sentImages } : {};
    // the files go back only to the conversation they were attached in (God mode keeps this view through a change of chat)
    const giveBack = () => { if (typed) box.set((now) => (now.trim() ? now : typed)); if (idNow.current === id) setImages((now) => (now.length ? now : sentImages)); };
    if (id != null) {
      // The send failed: the message goes back to the box (unless something else was written there meanwhile).
      if ((await act(call('chat.send', { text: msg, conversation: id, ...files }))) === undefined) { dropPending(mine); giveBack(); }
      else fetchList();
      return;
    }
    setSending(true);
    const ticket = navTicket(); const startedIn = inProject;
    const moved = () => !stillHere(ticket) || (onConversation && projectNow.current !== startedIn);
    try {
      if (orchestrate) {
        // the first message makes the conversation (in the working folder): then the screen is that conversation.
        const chosen = local && draft ? Object.fromEntries(['agent', 'model', 'reasoning'].filter((k) => draft[k] !== undefined).map((k) => [k, draft[k]])) : {};
        const r = await act(call('chat.send', { text: msg, ...(inProject ? { project: inProject } : {}), ...(Object.keys(chosen).length ? { brain: chosen } : {}), ...files }));
        if (!r) { dropPending(mine); if (!moved()) giveBack(); return; }
        movePending(mine, `chat:${r.conversation}`);
        await refresh().catch(quiet);
        if (moved()) { leftBehind({ view: 'chat', id: r.conversation }, getState().conversations.find((c) => c.id === r.conversation)?.title ?? msg.slice(0, 60)); return; }
        if (onConversation) onConversation(r.conversation); else go({ view: 'chat', id: r.conversation });
      } else {
        // «Orquestador» off: the user hands out the work, and the conversation is directly with the agent chosen below
        // (in God mode, in the project chosen there).
        const project = inProject ?? app.activeProject?.name ?? null;
        // «Acceso total» is never sent at creation: it is granted below, with the master password. A level picked by hand
        // wins over «Empezar los chats con acceso total» (startTotal: false); with none picked, the engine applies the switch.
        const level = access.permission;
        const s = await act(call('sessions.create', { agent: brain.agent, account: brain.account && brain.account !== brain.agent && brain.account !== AUTO ? brain.account : undefined, model: brain.model || undefined, reasoning: brain.reasoning, project, ...(level && level !== 'total' ? { permission: level, startTotal: false } : {}), ...(project && where.mode === 'worktree' ? { workspace: 'worktree', ...(where.base ? { base: where.base } : {}) } : {}) }));
        if (!s) { dropPending(mine); if (!moved()) giveBack(); return; }
        movePending(mine, `session:${s.id}`);
        // One unlock (5 minutes) covers both grants. If a grant the user asked for is not given, the message is not sent: it
        // goes back to the box and the chat already made stays at the lower level.
        const grants = [];
        if (level === 'total' && s.permission !== 'total') grants.push(['fullAccess', 'sessions.grantTotal']);
        if (access.android && level !== 'total' && s.permission !== 'total') grants.push(['android', 'sessions.grantAndroid']);
        for (const [action, method] of grants) {
          const unlock = await unlockCore(action, method === 'sessions.grantTotal' ? { request: { method, params: { id: s.id } } } : {});
          if (!unlock || (await act(call(method, { id: s.id, unlock }))) === undefined) {
            dropPending(mine); setAccess({ permission: null, android: false });
            notify({ title: t('chat.accessNotGiven'), tone: 'warning' });
            if (!moved()) giveBack();
            await refresh().catch(quiet);
            return;
          }
        }
        setAccess({ permission: null, android: false });
        if ((await act(call('sessions.send', { id: s.id, text: msg, ...files }))) === undefined) dropPending(mine);
        await refresh().catch(quiet);
        if (!stillHere(ticket)) { leftBehind({ view: 'session', id: s.id }, s.title); return; }
        go({ view: 'session', id: s.id });
      }
    } finally { setSending(false); }
  };
  const settings = async (patch) => {
    if (local) { setDraft((d) => ({ ...(d ?? {}), ...patch })); return true; }
    const r = await act(call('chat.settings', { ...patch, ...(id != null ? { conversation: id } : {}) })); if (r) { setState((s) => ({ app: { ...s.app, ...(id == null ? { assistant: r } : {}) } })); refreshSoon(); } return r;
  };
  // the assistant cannot coordinate with Cursor as its brain (Cursor takes no tools of Orb's): turning the
  // «Orquestador» on moves the brain to Claude (or Codex) and says so, instead of doing nothing.
  const coordinator = ['claude', 'codex'].find((a) => catalog?.some((x) => x.id === a)) ?? null;
  const setGlobalMode = (p) => act(call('permissions.setMode', { chatMode: p }), t('mode.changed', { name: PERMISSION[p] })).then(() => refresh());
  const globalLevel = globalMode(app?.config);
  const newProject = inProject ?? app?.activeProject?.name ?? null;
  // «Empezar los chats con acceso total» (this PC's window only): a new direct chat starts with it unless another level is picked.
  const startsTotal = !bridge.mobile && app?.config?.permissions?.startTotal === true;
  const fullHere = access.permission === 'total' || (!orchestrate && startsTotal && !access.permission);
  // The «Modo» menu of a new chat is the one of a started chat (session.jsx). With the assistant it sets the mode of new
  // chats and of the tasks it creates (the global one); in a direct chat, the mode that chat starts in. «Omitir permisos»
  // and the phone only exist in a direct chat, so choosing one turns the «Orquestador» off.
  const newChatAccess = {
    value: orchestrate ? globalLevel : access.permission || (startsTotal ? 'total' : globalLevel),
    agent: orchestrate ? null : brain.agent,
    more: bridge.mobile ? [] : [{ value: 'total', label: PERMISSION.total }],
    extra: bridge.mobile || fullHere ? [] : [{ key: 'android', testid: 'session-android', Icon: Smartphone, label: t('session.android'), tip: access.android ? t('session.androidOn') : t('session.androidOff'), checked: access.android, onToggle: () => { setAccess((a) => ({ ...a, android: !a.android })); if (orchestrate) goDirect(); } }],
    onChange: (p) => {
      if (orchestrate && p !== 'total') { setAccess((a) => ({ ...a, permission: null })); setGlobalMode(p); return; }
      setAccess((a) => ({ ...a, permission: p })); if (orchestrate) goDirect();
    }
  };
  const goDirect = async () => { if (await settings({ orchestrate: false })) notify({ title: t('chat.accessDirect'), tone: 'info' }); else setAccess({ permission: null, android: false }); };
  const toggleOrchestrator = async (checked) => {
    if (!checked && !(await confirm(t('chat.freeMode'), t('chat.freeModeBody', { name }), { ok: t('chat.freeModeOk'), danger: true }))) return;
    if (checked && brain.agent === 'cursor') {
      if (!coordinator) { notify({ title: t('chat.orchestratorNoBrain', { name }), tone: 'warning' }); return; }
      if (await settings({ orchestrate: true, agent: coordinator, model: '' })) notify({ title: t('chat.orchestratorSwitched', { name, agent: AGENT[coordinator] }), tone: 'info' });
      return;
    }
    settings({ orchestrate: checked });
  };
  // Choosing Cursor for a new conversation with the «Orquestador» on: the conversation becomes a direct one with Cursor.
  const pickBrain = async (b) => {
    if (id == null && b.agent === 'cursor' && orchestrate) {
      if (await settings({ agent: b.agent, model: b.model, account: b.account, ...(b.reasoning ? { reasoning: b.reasoning } : {}), orchestrate: false })) notify({ title: t('chat.cursorDirect'), tone: 'info' });
      return;
    }
    // a favourite also brings its reasoning level
    settings({ agent: b.agent, model: b.model, account: b.account, ...(b.reasoning ? { reasoning: b.reasoning } : {}) });
  };
  // Alt+] / Alt+[: the next / previous favourite brain (marked with the star in the brain picker).
  const stepBrain = (step) => (e) => {
    e.preventDefault();
    const list = favoriteBrains();
    if (!list.length) { notify({ title: t('brain.favNone'), tone: 'info' }, { record: false }); return; }
    const next = stepFavorite(list, brain, step);
    if (!next) return;
    pickBrain(next);
    notify({ title: t('brain.favSwitched', { label: favoriteLabel(catalog, next, t) }), tone: 'info' }, { record: false });
  };
  useShortcut('brain.next', stepBrain(1));
  useShortcut('brain.prev', stepBrain(-1));
  // pin or unpin a message; the list is read again so the pin shows (and the panel's list follows)
  const pinLine = useCallback(async (m) => { if ((await act(call('chat.pin', { conversation: id, id: m.id, pinned: !m.pinned_at }))) !== undefined) { setOlder((o) => o.map((x) => (x.id === m.id ? { ...x, pinned_at: m.pinned_at ? null : new Date().toISOString() } : x))); fetchList(); } }, [id, fetchList]);
  const saved = [...older, ...rows];
  // The answer that ended the turn goes after the lines until a new read of the conversation brings it.
  const lastId = saved.at(-1)?.id ?? 0;
  const lines = answer && answer.id > lastId ? [...saved, answer] : saved;
  // copy and the time close each turn once, on the PC (the phone keeps them in each message's header)
  const lastLine = lines.at(-1)?.id; // the last turn's row goes after the tasks' cards
  const turnEnds = useMemo(() => (fullPc() ? orbTurnTails(lines, chat.busy || chat.waiting || sending) : new Map()), [lines, chat.busy, chat.waiting, sending]);
  const unsaved = pendingShown(pending, lines.filter((m) => m.role === 'usuario').map((m) => ({ id: m.id, text: m.body })));
  useEffect(() => { for (const p of pending) if (!unsaved.includes(p)) dropPending(p.id); }, [pending, unsaved]);
  // «Compactar» when the conversation's context is at 70 % or more (never while it answers).
  const live = useMemo(() => (chat.size ? { used: chat.used, size: chat.size } : null), [chat.used, chat.size]);
  const context = live ?? conv?.context ?? null;
  const [compacting, setCompacting] = useState(false);
  const compactable = id != null && !chat.waiting && (compacting || (!chat.busy && context?.size > 0 && context.used / context.size >= COMPACT_AT));
  const percent = context?.size > 0 ? Math.round((context.used / context.size) * 100) : null;
  const compact = async () => {
    setCompacting(true);
    try { const r = await act(call('chat.compact', { conversation: id })); if (r) refreshSoon(); }
    finally { setCompacting(false); }
  };

  const embedded = Boolean(onConversation);
  const wide = useWide();
  const noTasks = useStore((s) => s.tasks.length === 0);
  // The focus goes to the message box, so Enter sends what the suggestion wrote (once it is drawn there).
  const suggest = (text) => {
    box.set(text);
    requestAnimationFrame(() => { const el = document.querySelector('[data-testid="chat-input"]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } });
  };
  const slim = phoneLayout() && Boolean(conv);
  const infoOpen = useStore((s) => s.orbInfo?.type === 'chat') && !embedded;
  const headProject = conv ? conv.project ?? null : workProject?.name ?? null;
  const terminalDir = projects.find((p) => p.name === headProject)?.path ?? app?.home ?? '';
  // home: the empty chat. On a wide window it is one centred group (greeting, box, suggestions); elsewhere the box stays docked.
  const home = id == null && !sending;
  const centred = home && wide && !embedded && !(terminal && fullPc());
  const firstTime = noTasks && !projects.length;
  const title = useHomeTitle(greeting, userName, name);
  const speaking = useGreetingVoice(title, home && !embedded && fullPc());
  const hint = firstTime ? <p className="text-faint-foreground max-w-[520px] text-center text-xs" data-testid="chat-hint">{t('chat.heroHint', { name })}</p> : null;
  const brainName = modelLabel(catalog, brain.agent, brain.model);
  const waitingTask = useStore((s) => (id != null ? s.tasks.find((x) => x.conversation_id === id && needsApproval(x)) : undefined));
  const waitingYou = Boolean(waitingTask);
  const chatActions = useOrbActions(conv ? { kind: 'conversation', id: conv.id, title: conv.title, done: conv.status === 'done', pinned: Boolean(item?.pinned), muted: Boolean(item?.muted), unread: 0 } : null);

  return (
    <>
      {/* the bar of a messaging app: (phone: back to the list) the pill with Orbe, the title and, small, the
          project and what it is doing; a click opens the chat's info. On the right: notifications, pause and ⋯. */}
      <ChatBar back={embedded ? null : <BackToList to="chats" />} inner={embedded} testid="orb-chat-bar" className="topbar-chat" title={<>
        <h1 className="sr-only">{conv?.title ?? t('orbchats.newChatTitle')}</h1>
        <button type="button" disabled={!conv || embedded} onClick={() => (infoOpen ? closeOrbInfo() : openOrbInfo({ type: 'chat' }))}
          className={cn('press flex max-w-full min-w-0 items-center gap-2.5 rounded-xl py-1 pr-3 pl-1.5 text-left', conv && !embedded && 'cursor-pointer', infoOpen ? 'bg-accent' : conv && !embedded ? 'hover:bg-accent/60' : '')}
          aria-expanded={conv ? infoOpen : undefined} aria-label={conv ? t('chats.openInfo', { name: conv.title }) : undefined} data-testid="orb-chat-head">
          <span className="flex min-w-0 flex-col items-center text-center">
            <span className="flex max-w-full items-center justify-center gap-1.5"><span className="truncate font-(family-name:--title) text-card-title font-semibold" data-testid="bar-title-text">{conv?.title ?? t('orbchats.newChatTitle')}</span>{item?.muted ? <BellOff className="text-muted-foreground size-3.5 shrink-0" aria-label={t('chats.muted')} /> : null}</span>
            <span className={cn('flex max-w-full min-w-0 items-center justify-center gap-1 text-caption', chat.busy ? 'text-primary-text' : waitingYou ? 'text-warning-ink' : 'text-muted-foreground')} data-testid="orb-chat-status">
              {headProject ? <ProjectIcon name={headProject} size={14} /> : <Folder className="size-3 shrink-0" aria-hidden="true" />}
              <span className="truncate">{headProject ?? t('orbchats.noProject')}</span>
              <span aria-hidden="true">·</span>
              {chat.busy ? <span className="truncate">{t('chats.working')}</span> : waitingYou ? <span className="truncate"><TaskStatus task={waitingTask} plain /></span> : <>
                <OrbeMark />
                <span className="truncate" data-testid="orb-chat-brain">{name}{brainName ? ` · ${brainName}` : ''}</span>
              </>}
            </span>
          </span>
        </button>
      </>}>
        {/* The phone keeps the bar light: the bell is the system's notifications there, and «Pausar» goes into ⋯. */}
        {slim ? null : <BarPause />}
        {slim ? null : <NotificationBell />}
        {conv && !embedded && !slim ? <BubbleTip title={t('panel.button')} text={t('panel.buttonTip')}><IconButton label={t('panel.button')} active={infoOpen} onClick={() => (infoOpen ? closeOrbInfo() : openOrbInfo({ type: 'chat' }))} data-testid="orb-chat-panel"><PanelRight /></IconButton></BubbleTip> : null}
        {/* only the bell and pause stay on the bar; the chat's actions and the games go into ⋯ (also in «Nuevo chat»). */}
        {conv || fullPc() ? (
          <DropdownMenu modal={false}>
            <BubbleTip title={t('chats.more')}><DropdownMenuTrigger asChild><MoreButton label={t('chats.more')} data-testid="orb-chat-more" /></DropdownMenuTrigger></BubbleTip>
            <DropdownMenuContent align="end" className="w-56">
              {conv && !embedded ? <DropdownMenuItem onSelect={() => openOrbInfo({ type: 'chat' })} data-testid="more-info"><Info />{t('orbchats.info')}</DropdownMenuItem> : null}
              {slim ? <DropdownMenuItem onSelect={() => setQueuePaused(!app.paused, t)} data-testid={app.paused ? 'bar-resume' : 'bar-pause'}>{app.paused ? <Play /> : <Pause />}{app.paused ? t('bar.resume') : t('bar.pause')}</DropdownMenuItem> : null}
              {chatActions.filter((a) => a.id !== 'info' && !a.danger).map((a) => <DropdownMenuItem key={a.id} onSelect={a.run} data-testid={`more-${a.id}`}><a.icon />{a.label}</DropdownMenuItem>)}
              {fullPc() && !embedded ? <DropdownMenuItem onSelect={() => setTerminal(!terminal)} data-testid="session-terminal"><SquareTerminal />{terminal ? t('session.menu.terminalHide') : t('session.menu.terminalShow')}</DropdownMenuItem> : null}
              {fullPc() ? <DropdownMenuItem onSelect={openGames} data-testid="bar-games"><Gamepad2 />{t('bar.games')}</DropdownMenuItem> : null}
              {chatActions.filter((a) => a.danger).map((a) => <div key={a.id}><DropdownMenuSeparator /><DropdownMenuItem variant="destructive" onSelect={a.run} data-testid={`more-${a.id}`}><a.icon />{a.label}</DropdownMenuItem></div>)}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
      </ChatBar>
      <div className={cn('relative flex min-h-0 flex-1 flex-col', centred && 'hidden')}>
      <div ref={trail.ref} onScroll={scroll.onScroll} className="chat-fade min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]">
        {/* the column is as wide as the text box (its 20 px sides are the padding); the bar's room is taken from the right padding and from the max width, so the text, the bubbles and the box share their edges */}
        <div className="lazy-lines mx-auto flex min-h-full max-w-[calc(var(--chat-max-width)+2.5rem-var(--sb-w))] flex-col gap-5 py-6 pr-[calc(1.25rem-var(--sb-w))] pl-5" data-testid="chat-lines" data-paste-chat={String(id ?? 'new')}>
          {loadFailed ? (
            <div className="text-muted-foreground mx-auto flex items-center gap-2 text-sm" role="alert" data-testid="chat-load-failed">
              {t('app.loadFailed')}
              <Button variant="outline" size="sm" onClick={fetchList} data-testid="chat-load-retry">{t('app.retry')}</Button>
            </div>
          ) : null}
          {more ? <Button variant="ghost" size="sm" className="text-muted-foreground mx-auto" onClick={loadOlder} disabled={loading} data-testid="chat-older"><History />{t('chat.older')}</Button> : null}
          {home && !centred ? (
            <div className="flex min-h-full flex-1 flex-col items-center justify-center gap-3 py-6 text-center" data-testid="empty-chat">
              <HomeGreeting title={title} speaking={speaking} small />
              <HeroStatus />
              <HomePills project={workProject?.name} empty={firstTime} onPick={suggest} />
              {hint}
            </div>
          ) : lines.map((m) => (
            <Fragment key={m.id}>
              <Message m={m} name={name} user={userName} onChanges={askChanges} tail={`chat:${id}`} onPin={pinLine} />
              {turnEnds.has(m.id) && m.id !== lastLine ? <TurnActions at={turnEnds.get(m.id).at} text={turnEnds.get(m.id).text} /> : null}
            </Fragment>
          ))}
          {unsaved.map((p) => <Message key={p.id} m={{ id: p.id, role: 'usuario', body: p.text, at: p.at }} name={name} user={userName} onChanges={askChanges} />)}
          <TaskLines conversation={id} />
          {lastLine != null && turnEnds.has(lastLine) ? <TurnActions at={turnEnds.get(lastLine).at} text={turnEnds.get(lastLine).text} /> : null}
          {chat.busy || chat.waiting || sending ? <LiveAnswer id={id} name={name} /> : null}
        </div>
      </div>
      <ConversationTrail scrollRef={trail.node} />
      </div>
      <TaskSideCards conversation={id} />
      {terminal && fullPc() && !embedded ? <TerminalPanel dir={terminalDir} draft={termDraft} onDraftTaken={() => setTermDraft('')} onClose={() => setTerminal(false)} /> : null}
      <div className={centred ? 'home-group' : 'contents'} data-testid={centred ? 'empty-chat' : undefined}>
      {centred ? <div className="home-top"><HomeGreeting title={title} speaking={speaking} /><HeroStatus /></div> : null}
      <Composer draft={box} onSend={send} onStop={id != null ? () => act(call('chat.stop', { conversation: id })) : undefined} busy={chat.busy} disabled={sending} testid="chat-input"
        attached={images.length > 0}
        onPaste={(e) => { fromTransfer(e.clipboardData).then((f) => { if (f.length) addImages(f); }); }}
        onDrop={(e) => { fromTransfer(e.dataTransfer).then(addImages); }}
        top={images.length ? <div className="flex min-w-0 flex-wrap items-center gap-2">{images.map((p) => <Badge key={p} variant="secondary" className="gap-1.5 font-normal"><AttachIcon file={p} />{baseName(p)}<button className="cursor-pointer" onClick={() => setImages(images.filter((x) => x !== p))} aria-label={t('session.remove')}><X className="size-3" /></button></Badge>)}</div> : null}
        placeholder={chat.busy ? t('chat.placeholderBusy', { name }) : orchestrate ? t('chat.placeholder', { name }) : t('chat.placeholderDirect', { agent: AGENT[brain.agent] ?? brain.agent })}
        above={<>
          {/* the row over the box (project and «Compactar»), outside it like under an agent's chat. In God mode a new conversation takes the project chosen at the top of God mode. */}
          {inProject && id == null ? null : fullPc() ? <ProjectChip conversation={id} /> : <ProjectPicker conversation={id} />}
          {/* on the PC «Compactar · 62 %» is always on the right (disabled, with its reason, until it applies); elsewhere it only appears when the context fills up. */}
          <ContextSlot className="ml-auto" items={[
            // the context is filling up: compact it (the history stays; the assistant goes on from a summary).
            compactable && !fullPc() ? { key: 'compact', node: <CompactButton onCompact={compact} busy={compacting} percent={percent} /> } : null,
            // the test of the day (first opening of the day, until the user writes; always in Ajustes › Agentes y uso).
            showTest ? { key: 'test', node: <BubbleTip title={t('test.button')} text={t('test.tip')} side="top"><Button size="xs" variant="soft" onClick={() => runTest(t('test.prompt'), confirmTest)} data-testid="chat-test"><FlaskConical />{t('test.button')}</Button></BubbleTip> } : null
          ]} />
          {fullPc() ? <CompactButton onCompact={compact} busy={compacting} percent={percent} reason={compactable ? null : id == null ? t('compact.noChat') : chat.busy || chat.waiting ? t('msg.orch.compactBusy') : t('compact.noRoom')} /> : null}
        </>}
        notice={bubble.text ? <UsageBubble text={bubble.text} onClose={bubble.close} /> : id != null ? <ColdNotice id={id} agent={conv?.agent} used={context?.used} lastAt={saved.at(-1)?.at ?? conv?.updated_at} busy={chat.busy || chat.waiting} compacting={compacting} onCompact={compact} onFresh={() => newChat(conv?.project ?? undefined)} /> : null}
        bottom={<>
          {/* the permission and the orchestrator come first; at the far end the context meter, then the model and its
              reasoning, which stay together. Each group wraps as a whole on a narrow window. */}
          <div role="group" aria-label={t('session.permissions')} className="flex shrink-0 items-center gap-1.5" data-testid="composer-group-access">
          {/* «+»: attach a file and, on the PC, capture a window (the system's picker) as a picture, as in an agent's chat. */}
          <AttachMenu onAttach={async () => addImages(await bridge.pickAttachments())} onCapture={fullPc() && canCapture() ? capture : null} />
          {/* «Auto» / «Preguntar» for the tasks the assistant creates and the new chats (the global level, also from the phone); the other levels and the phone, under «Más opciones», go to the direct chat the first message creates. */}
          {id == null ? <AutonomySwitch {...newChatAccess} testid="chat-autonomy" /> : <AutonomySwitch value={globalLevel} testid="chat-autonomy" onChange={setGlobalMode} />}
          {/* whether a NEW conversation is with the assistant or directly with the agent chosen; a conversation keeps
              the way it started. an icon and a small switch; the tooltip explains it. */}
          <OrchestratorSwitch on={orchestrate} onChange={toggleOrchestrator} name={name} cursor={brain.agent === 'cursor'} locked={id != null} />
          </div>
          {!orchestrate && id == null ? <WorkspacePills project={inProject ?? app.activeProject?.name ?? null} value={where} onChange={setWhere} /> : null}
          <span className="ml-auto" aria-hidden="true" />
          {context ? <span className="text-muted-foreground shrink-0 text-xs"><ContextMeter context={context} /></span> : null}
          <div role="group" aria-label={t('session.model')} className="flex min-w-0 shrink items-center gap-1.5" data-testid="composer-group-brain">
            {/* the PC: one chip for the agent, its model and its reasoning, as under an agent's chat; the phone keeps the two buttons. */}
            {fullPc() ? <BrainChip catalog={catalog} value={brain} onChange={pickBrain} /> : <>
              <BrainPicker catalog={catalog} value={brain} onChange={pickBrain} className="min-w-0 shrink" />
              <ReasoningMenu catalog={catalog} value={brain} onChange={(reasoning) => settings({ reasoning })} />
            </>}
          </div>
        </>} />
      {centred ? <div className="home-bottom"><HomePills project={workProject?.name} empty={firstTime} onPick={suggest} />{hint}</div> : null}
      </div>
    </>
  );
}
