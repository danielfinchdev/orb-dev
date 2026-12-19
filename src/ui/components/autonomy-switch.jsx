// The «Modo» menu under a chat's box: ONE dropdown (combobox + listbox) that shows the chat's permission mode and lists them
// all with an icon, what the mode does in general and what it does with the agent of the chat, and a mark on the current
// one. The four modes anyone may choose come first; «Omitir permisos» sits apart, with a lock (it asks for the master
// password, on this PC only). value: the permission ('auto', 'editar', …); onChange(permission).
// more: other levels the caller offers [{ value, label }]: 'total' gets its own row, the rest go under «Más opciones» with
// the `extra` switches. agent: whose chat it is (none: the assistant's, whose level is for the tasks it creates). Same height,
// border and radius as the model and reasoning chips next to it. request: { at, focus } opens the menu with «Más opciones»
// unfolded and the focus on the switch whose key is `focus`; it changes nothing by itself.
import { useEffect, useId, useRef, useState } from 'react';
import { Zap, Pencil, ShieldQuestion, ListChecks, Lock, Eye, FlaskConical, ChevronDown, ChevronRight, Check, SlidersHorizontal } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle, Popover, PopoverTrigger, PopoverContent, Switch } from '@/components/ui/overlay.jsx';
import { cn } from '@/lib/utils.js';
import { t } from '@/lib/i18n.js';
import { AGENT, PERMISSION } from '@/lib/labels.js';
import { act, bridge, call, getState, refresh, setState, useStore } from '@/lib/store.js';
import { notify } from '@/lib/notify.js';

const ICON = { auto: Zap, editar: Pencil, preguntar: ShieldQuestion, plan: ListChecks, total: Lock, leer: Eye, probar: FlaskConical };
// The modes a chat is offered, from the one that asks least to the one that touches nothing.
export const CHAT_MODES = ['auto', 'editar', 'preguntar', 'plan'];
// The mode new chats start in (Ajustes): permissions.chatMode; a config without it has only `mode`, whose «preguntar» is «editar».
export const globalMode = (config) => (CHAT_MODES.includes(config?.permissions?.chatMode) ? config.permissions.chatMode : config?.permissions?.mode === 'preguntar' ? 'editar' : 'auto');
// The agents with a line of their own for a mode; any other agent gets the general one, and the internal levels none.
const OWN_LINE = { auto: ['claude', 'codex', 'cursor'], editar: ['claude', 'codex'], preguntar: ['claude', 'codex'], plan: ['claude', 'codex', 'cursor'], total: ['claude', 'codex', 'cursor'] };
const withAgent = (mode, agent) => (!agent || !OWN_LINE[mode] ? '' : t(`mode.l2.${mode}.${OWN_LINE[mode].includes(agent) ? agent : 'other'}`, { name: AGENT[agent] ?? agent }));
// Cursor cannot ask Orb before it acts, so the two modes that ask are not for it.
const unavailable = (mode, agent) => agent === 'cursor' && (mode === 'editar' || mode === 'preguntar');
// The phone or a window as narrow as one: where dialogs rise from the bottom edge (glass.css).
const narrow = () => Boolean(bridge.mobile) || Boolean(window.matchMedia?.('(max-width: 640px)').matches);
const TONE = { auto: 'text-success', total: 'border-warning/50 bg-warning-soft text-warning-ink border font-medium', plan: 'text-info' };

// main: the levels listed first (the four modes; the assistant's chat lists two).
// extra: switches under «Más opciones» [{ key, testid, Icon, label, tip, checked, onToggle }].
export function AutonomySwitch({ value, onChange, more = [], extra = [], main = CHAT_MODES, agent = null, disabled = false, testid = 'autonomy', request = null }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [sheet, setSheet] = useState(narrow); // decided again each time it opens
  const list = useId();
  const refs = useRef([]);
  const extras = useRef(null);
  const aim = useRef(null); // the switch the focus goes to once the menu has opened
  const first = main.map((v) => ({ value: v, label: PERMISSION[v] ?? String(v) }));
  const skip = more.find((o) => o.value === 'total') ?? null;
  const rest = more.filter((o) => o.value !== 'total' && !main.includes(o.value));
  const group = rest.length > 0 || extra.length > 0;
  // the options the arrows walk, in the order they are drawn
  const levels = [...first, ...(skip ? [skip] : []), ...(expanded ? rest : [])];
  const Current = ICON[value] ?? ShieldQuestion;
  const name = [...first, ...more].find((o) => o.value === value)?.label ?? PERMISSION[value] ?? String(value);

  // the active option starts on the current level each time the list opens, and takes the focus.
  const begin = () => {
    const inRest = rest.some((o) => o.value === value);
    setExpanded(inRest);
    setAt(Math.max(0, [...first, ...(skip ? [skip] : []), ...(inRest ? rest : [])].findIndex((o) => o.value === value)));
  };
  useEffect(() => { if (open && !aim.current) refs.current[at]?.focus(); }, [open, at]);
  // opened from outside (the «Móvil» chip): the group is unfolded and the focus goes to the switch, once its row exists
  useEffect(() => {
    if (!request || disabled) return;
    begin(); setExpanded(true); aim.current = request.focus ?? null; setOpen(true);
  }, [request?.at]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open || !aim.current) return undefined;
    let frame = 0; let tries = 0;
    const look = () => {
      const target = extra.find((x) => x.key === aim.current)?.testid;
      const el = extras.current?.querySelector(`[data-testid="${target}"]`);
      if (el) { el.focus(); aim.current = null; } else if (tries++ < 8) frame = requestAnimationFrame(look); else aim.current = null;
    };
    frame = requestAnimationFrame(look);
    return () => cancelAnimationFrame(frame);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const pick = (v) => { if (unavailable(v, agent)) return; setOpen(false); if (v !== value) onChange(v); };
  const key = (e) => {
    // arrows move between the options only (past the ones this agent cannot take); the button and the switches are reached with Tab
    if (!e.target.closest?.('[role="option"]')) return;
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    let go = { Home: 0, End: levels.length - 1 }[e.key] ?? (step ? at + step : null);
    if (go == null) return;
    const dir = e.key === 'End' || step === -1 ? -1 : 1;
    while (go >= 0 && go < levels.length && unavailable(levels[go].value, agent)) go += dir;
    e.preventDefault();
    if (go >= 0 && go < levels.length) setAt(go);
  };
  const option = (o, i) => {
    const Icon = ICON[o.value] ?? ShieldQuestion;
    const on = o.value === value; const off = unavailable(o.value, agent);
    const line = off ? t('mode.cursorWhy') : withAgent(o.value, agent);
    return (
      <button key={o.value} ref={(el) => { refs.current[i] = el; }} type="button" role="option" aria-selected={on} aria-disabled={off || undefined} data-picked={on} tabIndex={i === at ? 0 : -1}
        onClick={() => pick(o.value)} data-testid={`${testid}-${o.value}`}
        className={cn('pick flex w-full items-start gap-2 rounded-[var(--r-ctl)] px-2 py-1.5 text-left outline-none', off ? 'cursor-not-allowed opacity-55' : 'hover:bg-accent focus-visible:bg-accent cursor-pointer')}>
        <Icon className={cn('mt-0.5 size-4 shrink-0', o.value === 'total' && 'text-warning-ink')} />
        <span className="grid min-w-0 flex-1 gap-0.5">
          <span className="text-control flex flex-wrap items-center gap-x-2 font-medium">{o.label}
            {o.value === 'auto' ? <span className="bg-success-soft text-success rounded-full px-1.5 text-[11px] font-medium" data-testid={`${testid}-recommended`}>{t('mode.recommended')}</span> : null}
            {o.value === 'total' ? <span className="bg-warning-soft text-warning-ink rounded-full px-1.5 text-[11px] font-medium">{t('mode.needsPassword')}</span> : null}
          </span>
          <span className="text-muted-foreground text-xs leading-snug">{t(`mode.l1.${o.value}`)}</span>
          {line ? <span className="text-faint-foreground text-xs leading-snug" data-testid={`${testid}-${o.value}-agent`}>{line}</span> : null}
        </span>
        <Check className={cn('text-primary-text mt-0.5 size-4 shrink-0', on ? 'opacity-100' : 'opacity-0')} aria-hidden />
      </button>
    );
  };
  const rule = <hr className="border-border my-1 h-0 shrink-0 border-0 border-t" />;
  const toggle = (o) => { if (disabled) return; if (o) { setSheet(narrow()); begin(); } else aim.current = null; setOpen(o); };
  const trigger = (
    <button type="button" role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={list} aria-label={t('mode.button', { name })} title={`${t(`mode.l1.${value}`)} ${withAgent(value, agent)}`.trim()} disabled={disabled}
      data-testid={`${testid}-more`} onClick={sheet ? () => toggle(true) : undefined}
      className={cn('inline-flex h-full items-center gap-1.5 rounded-[var(--r-ctl)] px-2 text-control whitespace-nowrap transition-colors duration-200 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50',
        TONE[value] ?? 'text-muted-foreground hover:text-foreground')}>
      <Current className="size-3.5" />{t('mode.button', { name })}<ChevronDown className="size-3.5 opacity-60" />
    </button>
  );

  const body = (
          <div id={list} onKeyDown={key}>
            {sheet ? null : <div className="text-faint-foreground px-2 pt-1 pb-1.5 text-xs font-medium" aria-hidden>{t('mode.title')}</div>}
            <div role="listbox" aria-label={t('mode.title')}>
              {first.map((o, i) => option(o, i))}
              {skip ? rule : null}
              {skip ? option(skip, first.length) : null}
            </div>
            {bridge.mobile && !skip && main.length > 2 ? <p className="text-faint-foreground px-2 py-1.5 text-xs" data-testid={`${testid}-onlypc`}>{t('mode.onlyPc')}</p> : null}
            {group ? rule : null}
            {group ? (
              <button type="button" aria-expanded={expanded} aria-controls={`${list}-group`} onClick={() => setExpanded(!expanded)} data-testid={`${testid}-options`}
                className="hover:bg-accent focus-visible:bg-accent text-control flex w-full cursor-pointer items-center gap-2 rounded-[var(--r-ctl)] px-2 py-1.5 text-left outline-none">
                <SlidersHorizontal className="size-4 shrink-0" /><span className="min-w-0 flex-1">{t('session.moreOptions')}</span>
                <ChevronRight className={cn('text-muted-foreground size-4 shrink-0 transition-transform', expanded && 'rotate-90')} aria-hidden />
              </button>
            ) : null}
            {group && expanded ? <div id={`${list}-group`} className="pl-2" data-testid={`${testid}-group`}>
              {rest.length ? <div role="listbox" aria-label={t('session.moreOptions')}>{rest.map((o, i) => option(o, first.length + (skip ? 1 : 0) + i))}</div> : null}
              {rest.length && extra.length ? rule : null}
              {extra.length ? <div ref={extras} role="group" aria-label={t('session.extraAccess')}>
                {extra.map(({ key: k, testid: id, Icon, label, tip, checked, onToggle }) => (
                  <div key={k} className="flex w-full items-start gap-2 rounded-[var(--r-ctl)] px-2 py-1.5">
                    <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                    <span className="grid min-w-0 flex-1 gap-0.5"><span className="text-control font-medium">{label}</span><span id={`${list}-${k}-tip`} className="text-muted-foreground text-xs leading-snug">{tip}</span></span>
                    <Switch size="sm" checked={checked} aria-label={label} aria-describedby={`${list}-${k}-tip`} onCheckedChange={() => { if (!checked) setOpen(false); onToggle(); }} data-testid={id} />
                  </div>
                ))}
              </div> : null}
            </div> : null}
          </div>
  );

  // A narrow screen (the phone) gets the same list in a sheet from the bottom edge, like the chat's actions; the PC a
  // bubble over the button.
  return (
    <div className="inline-flex h-[var(--ctl)] shrink-0 items-center" data-testid={testid} data-mode={value}>
      {sheet ? <>
        {trigger}
        <Dialog open={open} onOpenChange={toggle}>
          <DialogContent data-sheet="bottom" showClose={false} className="gap-1" data-testid={`${testid}-sheet`}>
            <DialogTitle className="text-title px-2 font-semibold">{t('mode.title')}</DialogTitle>
            <DialogDescription className="sr-only">{t('mode.button', { name })}</DialogDescription>
            <div className="-mx-1 overflow-y-auto">{body}</div>
          </DialogContent>
        </Dialog>
      </> : (
        <Popover open={open} onOpenChange={toggle}>
          <PopoverTrigger asChild>{trigger}</PopoverTrigger>
          <PopoverContent align="start" side="top" className="max-h-[min(36rem,var(--radix-popover-content-available-height))] w-[360px] overflow-y-auto p-1">{body}</PopoverContent>
        </Popover>
      )}
    </div>
  );
}

// room for the Automatic notice: a window wider than a phone and nothing open on top (dialogs, popovers, menus, lists)
export const noticeRoom = () => window.innerWidth > 640 && !document.querySelector('[role=dialog], [role=alertdialog], [role=menu], [role=listbox]');

// the one notice that «Auto» is on (also for an install that had chats, which moved to «Auto»), once per workspace
// (orb.json › ui.autoNoticed), with «Que pregunte» (Accept edits) one click away. Not on the phone, nor before the first-run tour ends.
export function AutoNotice() {
  const ready = useStore((s) => Boolean(s.app?.config) && s.app.config.ui?.autoNoticed !== true && s.app.config.ui?.tourDone === true);
  useEffect(() => {
    if (bridge.mobile || !ready) return undefined;
    let id;
    // held while it would cover something: a dialog, menu or picture window is open, or the window is too narrow to
    // leave the message box free; it waits for room instead of hiding what the person is looking at
    const wait = (ms) => { id = setTimeout(() => (noticeRoom() ? show() : wait(2000)), ms); };
    const show = async () => {
      const config = await call('config.save', { patch: { ui: { autoNoticed: true } } }).catch(() => null);
      if (!config) return;
      setState({ app: { ...getState().app, config } });
      if (globalMode(config) !== 'auto') return; // it speaks of Automatic only
      notify({ title: t('auto.noticeTitle'), body: t('msg.auto.notice'), tone: 'info', action: { label: t('auto.noticeAsk'), onClick: () => act(call('permissions.setMode', { chatMode: 'editar' }), t('mode.changed', { name: PERMISSION.editar })).then(() => refresh()) } }, { ms: 20_000 });
    };
    wait(3000);
    return () => clearTimeout(id);
  }, [ready]);
  return null;
}
