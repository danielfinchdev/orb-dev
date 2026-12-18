// what the chat runs on, chosen under the message box: the brain (agent + model, one list grouped by agent), the
// reasoning and, for a direct chat, the permissions. A bubble warns when the account's usage runs high.
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import * as DropdownPrimitive from '@radix-ui/react-dropdown-menu';
import { BookOpen, Check, ChevronDown, ChevronRight, Ellipsis, Flame, Lightbulb, Star, X } from 'lucide-react';
import { AgentIcon } from './agent-icon.jsx';
import { Button } from './ui/button.jsx';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuLabel, BubbleTip } from './ui/overlay.jsx';
import { ModelGuide } from './model-guide.jsx';
import { BrainSearch, Consumption, isNarrow, modelDescription } from './brain-search.jsx';
import { form } from './dialogs.jsx';
import { call, getState, useStore } from '@/lib/store.js';
import { notify } from '@/lib/notify.js';
import { prettyModel } from '@/lib/tools.js';
import { cn } from '@/lib/utils.js';
import { useT, useLocale } from '@/lib/i18n.js';
import { keepIfSame } from '@/lib/memo.js';
import { useFavoriteBrains, toggleFavoriteBrain } from '@/lib/favorite-brains.js';
import { modelFavorites } from '../../shared/favorite-brains.mjs';
import { levelsOfModel, reasoningFor, splitModels } from '../../shared/model-order.mjs';
import { markOf } from '../../shared/account-marks.mjs';
import { REASONING_LEVELS, nearestLevel } from '../../shared/reasoning-levels.mjs';
import { filterModels, typedModel } from '../../shared/model-facts.mjs';

// The installed agents with their models (engine: models.catalog), read again when the settings change. The
// same catalog stays the same object (the memoised blocks of a direct conversation compare it by reference, and the app's
// version changes several times a second while an agent works).
export function useCatalog() {
  const version = useStore((s) => s.version);
  const [catalog, setCatalog] = useState(null);
  useEffect(() => { let alive = true; call('models.catalog').then((c) => alive && setCatalog((prev) => keepIfSame(prev, c))).catch(() => alive && setCatalog((prev) => keepIfSame(prev, []))); return () => { alive = false; }; }, [version]);
  return catalog;
}

// The accounts of an agent as the selector lists them: those that can take work, then the ones that cannot (dimmed, with
// the reason). The marks show only when the agent has more than one.
export const accountsOfAgent = (a) => [...(a?.accounts ?? []), ...(a?.unusable ?? [])];
export const AUTO = 'auto';

// The account in use by a brain value: 'auto' follows the account the chat is on now (value.live).
const liveId = (value) => (value.account === AUTO || !value.account ? value.live ?? null : value.account);

// The small pill with the account's tag and colour. text replaces the tag (Auto·PGC, PGC → STA).
export function AccountTag({ acc, text, color, dim, className }) {
  if (!acc && !text) return null;
  return <span className={cn('acct-tag', className)} data-color={color ?? acc?.color} data-dim={dim || undefined} data-testid="account-tag" title={acc?.label}>{text ?? acc?.tag}</span>;
}

// The mark of the account `id` of `agent`, read from the settings (no catalog call per row): only when the agent has several
// accounts, so a single-account setup looks as it always did.
export function AccountMark({ agent, id, className }) {
  const accounts = useStore((s) => s.app?.config?.accounts);
  const list = (accounts ?? []).filter((a) => a.agent === agent);
  const i = id ? list.findIndex((a) => a.id === id) : -1;
  if (list.length < 2 || i < 0) return null;
  const m = markOf(list[i], i);
  return <AccountTag acc={{ label: list[i].label }} text={m.tag} color={m.color} className={className} />;
}

// What the message box says about the account: «PGC», «Auto·PGC» (automatic, now on PGC) or «PGC → STA» (a change waiting for
// the turn to end). null when the agent has one account only.
export function brainMark(catalog, value) {
  const all = accountsOfAgent(catalog?.find((a) => a.id === value.agent));
  if (all.length < 2) return null;
  const auto = !value.account || value.account === AUTO;
  const live = all.find((x) => x.id === liveId(value)) ?? null;
  const to = value.pending ? (value.pending.fixed ? all.find((x) => x.id === value.pending.account) : 'auto') : null;
  const from = auto ? (live ? `Auto·${live.tag}` : 'Auto') : live?.tag ?? '?';
  const text = to ? `${live?.tag ?? from} → ${to === 'auto' ? 'Auto' : to?.tag ?? '?'}` : from;
  return { acc: live, text, auto, waiting: Boolean(to) };
}

// an account with its own plan has its own models (Codex Go and Pro); the others use the agent's list.
export const modelsOf = (a, account) => (account && a?.accountModels?.[account]) || a?.models || [];
// a model's name as the selector shows it, wherever the id comes from (an alias like «sonnet», the full id the
// agent reports like «claude-sonnet-5-5» or «gpt-6-luna»); never the raw id.
export function modelLabel(catalog, agent, id) {
  if (!id) return '';
  const a = catalog?.find((x) => x.id === agent);
  const all = [...(a?.models ?? []), ...Object.values(a?.accountModels ?? {}).flat()].filter((m) => m?.id && m.label);
  const low = String(id).toLowerCase();
  const hit = all.find((m) => m.id === id) ?? all.find((m) => m.id.toLowerCase() === low)
    ?? (/^(sonnet|opus|haiku)$/.test(low) ? all.find((m) => m.id.toLowerCase().includes(low)) : null);
  return hit?.label ?? prettyModel(id);
}
// the models the account has no usage of now (Cursor's API models after «usage limit») go last, dimmed.
const usableFirst = (list) => [...list].sort((x, y) => Number(Boolean(x.limitedUntil)) - Number(Boolean(y.limitedUntil)));
const untilShort = (ms, locale) => { const d = new Date(ms); return ms - Date.now() > 20 * 3_600_000 ? d.toLocaleDateString(locale, { day: 'numeric', month: 'short' }) : d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' }); };
const modelOf = (catalog, value) => modelsOf(catalog?.find((a) => a.id === value.agent), value.account).find((m) => m.id === (value.model ?? '')) ?? null;
// The agent's own default (id ''), named after the model the agent says it uses when it says so.
const labelOf = (a, m, t) => (m.id ? m.label : m.defaultOf ? t('brain.defaultIs', { model: m.defaultOf }) : t('brain.defaultOf', { agent: a.label }));

// «Codex Pro · GPT-6 · Alto»: what a favourite says on its row (and to the screen reader).
export function favoriteLabel(catalog, f, t) {
  const agent = catalog?.find((a) => a.id === f.agent);
  const all = accountsOfAgent(agent);
  const account = all.length > 1 ? (f.account === AUTO ? t('acct.auto') : all.find((x) => x.id === f.account)?.label ?? agent.label) : agent?.label ?? f.agent;
  const model = f.model ? modelLabel(catalog, f.agent, f.model) : modelOf(catalog, f)?.defaultOf ?? '';
  return [account, model, t(`reasoning.${f.reasoning}`)].filter(Boolean).join(' · ');
}

// value: { agent, model, account, reasoning }; onChange({ agent, model, account }); a favourite also brings its reasoning.
export function BrainPicker({ catalog, value, onChange, className }) {
  const t = useT();
  const agent = catalog?.find((a) => a.id === value.agent);
  const model = modelOf(catalog, value);
  // On the button, the agent's default reads as the model it stands for (Codex · GPT-6-Luna), without «Predeterminado».
  // with no model chosen and none the agent names, just the agent («Claude»), never «predeterminado».
  const label = !value.model ? (model?.defaultOf ?? '') : model && agent ? labelOf(agent, model, t) : modelLabel(catalog, value.agent, value.model);
  // with several accounts of one agent (Codex Go and Codex Pro), the button names the account in use.
  const mark = brainMark(catalog, value);
  const who = mark ? (mark.auto ? t('acct.auto') : mark.acc?.label ?? agent.label) : agent?.label;
  const menu = useMenuState();
  return (
    <DropdownMenu {...menu.root}>
      <BubbleTip title={t('brain.title')} text={t('brain.titleText')}>
        <DropdownMenuTrigger asChild>
          <Button variant="outline" size="sm" className={cn('max-w-64 gap-1.5', className)} data-testid="brain-picker">
            <AgentIcon agent={value.agent} className="size-4" />
            {/* the account's mark stays on a phone: it is the one thing the row would otherwise not say */}
            {mark ? <AccountTag acc={mark.acc} text={mark.text} color={mark.acc?.color ?? 'blue'} /> : null}
            {/* on a phone, the model only (the icon says the agent), so the row stays on one line. */}
            <span className="truncate">{label ? <><span className="max-sm:hidden">{mark ? '' : `${who ?? value.agent} · `}</span>{label}</> : <span className="max-sm:hidden">{mark ? '' : who ?? value.agent}</span>}</span>
            <ChevronDown className="size-3.5 opacity-60" />
            {/* the visible words stay in the name (WCAG 2.5.3); this says what the button is */}
            <span className="sr-only">. {t('brain.title')}</span>
          </Button>
        </DropdownMenuTrigger>
      </BubbleTip>
      {/* closing the menu does not put the focus back on its button: that opened the bubble, which then covered
          the project picker next to it. */}
      <BrainMenuContent catalog={catalog} value={value} onChange={onChange} close={menu.close} align="start" />
    </DropdownMenu>
  );
}

// Closes the whole menu from a row that is not a plain menu item (a model row is the trigger of its own small menu, so
// Radix does not close the menu on its own when the model is chosen).
const noop = () => {};
const CloseMenu = createContext(noop);
// The open state of a model menu, kept by the chip so the rows can close it.
export function useMenuState(onClosed) {
  const [open, setOpen] = useState(false);
  return { root: { open, onOpenChange: (o) => { setOpen(o); if (!o) onClosed?.(); } }, close: () => setOpen(false) };
}

// a favourite as a chip says it: the model and its saved reasoning («GPT-6 · Alto»); the agent is its icon.
function favoriteShort(catalog, f, t) {
  const model = f.model ? modelLabel(catalog, f.agent, f.model) : modelOf(catalog, f)?.defaultOf ?? catalog?.find((a) => a.id === f.agent)?.label ?? f.agent;
  return `${model} · ${t(`reasoning.${f.reasoning}`)}`;
}

// The favourites on top, one short row of chips, only when there is one; a click picks model, reasoning and account together.
function BrainFavorites({ catalog, value, onChange }) {
  const t = useT();
  const list = useFavoriteBrains();
  if (!list.length) return null;
  return (<>
    <div role="group" aria-label={t('brain.favorites')} className="flex flex-wrap gap-1 px-1 pt-0.5 pb-1" data-testid="brain-favorites">
      {list.map((f) => {
        const label = favoriteLabel(catalog, f, t);
        const on = value.agent === f.agent && (value.model ?? '') === f.model && value.reasoning === f.reasoning && (value.account || value.agent) === f.account;
        return (
          <DropdownMenuItem key={`${f.agent}|${f.account}|${f.model}|${f.reasoning}`} onSelect={() => onChange(f)} onPointerMove={keepFocus} onPointerLeave={keepFocus} title={label} aria-label={label} data-selected={on || undefined}
            className="border-border data-[selected]:border-primary-text h-7 max-w-full gap-1 rounded-full border px-2 py-0 text-xs" data-testid="brain-favorite">
            <AgentIcon agent={f.agent} className="size-3.5" />
            <span className="min-w-0 truncate">{favoriteShort(catalog, f, t)}</span>
            {on ? <Check className="text-primary-text! size-3" /> : null}
          </DropdownMenuItem>
        );
      })}
    </div>
    <DropdownMenuSeparator />
  </>);
}

// The account a pick sends: 'auto' for the «Automática» group and for an agent with one account (the chat then follows the
// agent's accounts, never one fixed by accident); an account group sends its own.
const accountFor = (a, value, acc) => (acc === AUTO ? AUTO : acc?.id ?? (accountsOfAgent(a).length > 1 && value.agent === a.id && value.account && value.account !== AUTO ? value.account : AUTO));
// Is this brain the one in use? (acc: the account group the row is in; null outside them)
const isOn = (a, value, id, acc) => value.agent === a.id && (value.model ?? '') === id && (!acc || (acc === AUTO ? !value.account || value.account === AUTO : value.account === acc.id));
// the search box keeps the focus while the pointer crosses the rows (the menu would move it to the row under it)
const keepFocus = (e) => { if (document.activeElement?.matches?.('[data-testid=brain-search]')) e.preventDefault(); };

// The look of a row and of the small menus, the same as the shared menu items and content (the model rows are submenu
// triggers, so they cannot use DropdownMenuItem).
const ROW = "it focus:bg-accent focus:text-foreground data-[state=open]:bg-accent group/row relative flex cursor-pointer items-center gap-2 rounded-ctl px-2 py-1.5 text-control leading-[1.45] outline-hidden select-none [-webkit-touch-callout:none] [&_svg:not([class*='size-'])]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground";
const SUB = 'pop bg-popover text-popover-foreground border-border data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 motion-reduce:animate-none origin-(--radix-dropdown-menu-content-transform-origin) z-50 w-48 max-h-(--radix-dropdown-menu-content-available-height) overflow-x-hidden overflow-y-auto rounded-card border p-1 text-control shadow-(--shadow)';
const HOLD_MS = 480;

// One model of the list: its name, what it is for (two lines, never cut), how much of the plan it uses, the flame of the heavy
// ones, the star of a favourite and the tick of the one in use. A click opens its reasoning levels (the model takes
// several) or picks it. The same row has the favourites menu: right click, the context-menu key or Shift+F10, a long press
// on a touch screen and the «⋯» that shows on hover. kind: 'find' (a search result) also names the agent.
function ModelItem({ a, m, value, onChange, acc = null, kind = null }) {
  const t = useT();
  const locale = useLocale();
  const close = useContext(CloseMenu);
  const favorites = useFavoriteBrains();
  const [menu, setMenu] = useState(null); // 'levels' | 'fav' | null
  const row = useRef(null);
  const hold = useRef({ timer: 0, x: 0, y: 0, fired: false });
  const withAgent = Boolean(kind);
  const on = isOn(a, value, m.id, acc);
  const desc = modelDescription(a, m, t);
  const name = labelOf(a, m, t);
  const levels = levelsOfModel(a.id, m);
  const { ask, level } = reasoningFor(levels, value.reasoning);
  const target = { agent: a.id, model: m.id, account: accountFor(a, value, acc), ...(level ? { reasoning: level } : {}) };
  const favored = modelFavorites(favorites, target).length > 0;
  const choose = () => { onChange(target); close(); };
  const stop = () => { clearTimeout(hold.current.timer); hold.current.timer = 0; };
  const swallowed = (e) => {
    if (hold.current.fired) { hold.current.fired = false; e.preventDefault(); return true; }
    return false;
  };
  const press = {
    onPointerDown: (e) => {
      hold.current.fired = false;
      if (e.pointerType === 'mouse') return;
      hold.current.x = e.clientX; hold.current.y = e.clientY;
      stop();
      hold.current.timer = setTimeout(() => { hold.current.fired = true; setMenu('fav'); }, HOLD_MS);
    },
    onPointerUp: stop,
    onPointerCancel: stop
  };
  // a finger that slides away is scrolling, not holding
  const drift = (e) => { if (hold.current.timer && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 8) stop(); };
  useEffect(() => stop, []);
  return (
    <DropdownPrimitive.Sub open={menu !== null} onOpenChange={(o) => setMenu((cur) => (o ? cur ?? (ask ? 'levels' : null) : null))}>
      <DropdownPrimitive.SubTrigger ref={row} data-brain-row data-testid={`brain-${acc === AUTO ? `${a.id}-auto` : acc?.id ?? a.id}-${m.id || 'default'}${kind ? `-${kind}` : ''}`}
        aria-haspopup={ask ? 'menu' : undefined} aria-expanded={ask ? menu !== null : undefined}
        className={cn(ROW, 'items-start', m.limitedUntil && 'opacity-55')}
        {...press}
        onPointerMove={(e) => { drift(e); keepFocus(e); }}
        onPointerLeave={(e) => { stop(); keepFocus(e); }}
        onContextMenu={(e) => { e.preventDefault(); setMenu('fav'); }}
        onKeyDown={(e) => {
          if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); setMenu('fav'); }
          else if (!ask && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); choose(); }
        }}
        // a click that the search box's Enter makes (detail 0) picks the model as it is; a real one asks for the level
        onClick={(e) => {
          if (swallowed(e)) return;
          if (!ask || (kind === 'find' && e.detail === 0)) { e.preventDefault(); choose(); } else if (menu === 'fav') setMenu('levels');
        }}>
        {withAgent ? <AgentIcon agent={a.id} className="mt-1 ml-5 size-3.5" /> : null}
        {/* each model says what it is for and how much it uses, so no one has to know the names. */}
        <span className={cn('grid min-w-0 flex-1 gap-0.5', !withAgent && 'pl-5')}>
          <span className="flex min-w-0 items-center gap-1">
            <span className="truncate">{withAgent ? `${a.label} · ` : ''}{name}</span>
            {favored ? <Star className="text-warning! size-3 fill-current" role="img" aria-label={t('brain.favoriteMark')} data-testid="brain-model-star" /> : null}
          </span>
          {desc ? <span className="text-muted-foreground text-micro leading-snug whitespace-normal">{desc}</span> : null}
          {m.limitedUntil ? <span className="text-warning-ink text-micro leading-tight whitespace-normal">{t('brain.noUsage', { when: untilShort(m.limitedUntil, locale) })}</span> : null}
        </span>
        {m.tier ? <Consumption tier={m.tier} /> : null}
        {m.heavy ? <Flame className="text-warning! mt-0.5 size-3.5" aria-label={t('brain.heavy')} /> : null}
        {on ? <Check className="text-primary-text! mt-0.5" /> : null}
        {/* the same menu for the pointer: it shows on hover or focus (a touch screen has the long press) */}
        <button type="button" tabIndex={-1} aria-label={t('brain.modelActions', { model: name })} data-testid="brain-model-actions"
          onClick={(e) => { e.preventDefault(); e.stopPropagation(); setMenu('fav'); }}
          className="text-muted-foreground hover:bg-foreground/10 -my-0.5 grid size-6 shrink-0 cursor-pointer place-items-center rounded-ctl opacity-0 transition-opacity group-focus/row:opacity-100 group-hover/row:opacity-100 focus-visible:opacity-100 motion-reduce:transition-none [@media(pointer:coarse)]:hidden">
          <Ellipsis className="size-3.5" aria-hidden />
        </button>
        {ask ? <ChevronRight className="mt-0.5 size-3.5 opacity-60" aria-hidden /> : null}
      </DropdownPrimitive.SubTrigger>
      <DropdownPrimitive.Portal>
        <DropdownPrimitive.SubContent sideOffset={4} alignOffset={-5} collisionPadding={8} className={SUB} data-testid="brain-model-menu"
          onCloseAutoFocus={(e) => { e.preventDefault(); row.current?.focus(); }}>
          {menu === 'fav' ? (
            <DropdownMenuItem onSelect={(e) => { e.preventDefault(); toggleFavoriteBrain(target); setMenu(null); row.current?.focus(); }} aria-pressed={favored} data-testid="brain-model-favorite">
              <Star className={cn('size-3.5', favored && 'text-warning! fill-current')} aria-hidden />
              <span className="min-w-0 flex-1 truncate">{favored ? t('brain.unfavorite') : t('brain.favorite')}</span>
            </DropdownMenuItem>
          ) : <>
            <DropdownMenuLabel>{t('brain.reasoning')}</DropdownMenuLabel>
            {levels.map((l) => (
              // The bubble right next to the option: what it suits and, once, how much it uses.
              <BubbleTip key={l} title={t(`reasoning.${l}`)} text={`${t(`reasoning.tasks.${l}`)} ${t(`reasoning.use.${l}`)}.`} side="right" align="center" offset={10}>
                <DropdownMenuItem onSelect={() => onChange({ ...target, reasoning: l })} data-testid={`reasoning-${l}`} data-selected={(on && level === l) || undefined}>
                  <span className="min-w-0 flex-1">{t(`reasoning.${l}`)}</span>
                  <UsageMeter level={l} />
                  <Check className={cn('text-primary-text!', on && level === l ? null : 'invisible')} />
                </DropdownMenuItem>
              </BubbleTip>
            ))}
          </>}
        </DropdownPrimitive.SubContent>
      </DropdownPrimitive.Portal>
    </DropdownPrimitive.Sub>
  );
}

// The models of one group: the most used on top (or, with no history, the recommended ones), the one in use even if it is
// an older one (or a name the user typed), and a «Ver más modelos» row that opens the rest in place; it stays open while
// the menu is.
function ModelList({ a, models, value, onChange, acc = null, more, onMore, moreId }) {
  const t = useT();
  const here = value.agent === a.id && (!acc || (acc === AUTO ? !value.account || value.account === AUTO : value.account === acc.id));
  const { top, rest } = splitModels(models, a.used, { current: here ? value.model ?? '' : null });
  // a model typed in the search box is not in any list: it still shows, so the one in use is always in sight
  const typed = here && value.model && !models.some((m) => m.id === value.model) ? { id: value.model, label: modelLabel([a], a.id, value.model), typed: true } : null;
  return (<>
    {top.map((m) => <ModelItem key={m.id || 'default'} a={a} m={m} value={value} onChange={onChange} acc={acc} />)}
    {typed ? <ModelItem a={a} m={typed} value={value} onChange={onChange} acc={acc} /> : null}
    {rest.length ? <>
      <DropdownMenuItem onSelect={(e) => { e.preventDefault(); onMore(moreId); }} aria-expanded={Boolean(more[moreId])} className="text-muted-foreground text-xs" data-testid={`brain-more-${moreId}`}>
        <ChevronRight className={cn('ml-5 size-3.5 transition-transform motion-reduce:transition-none', more[moreId] && 'rotate-90')} />{t('brain.more')}
      </DropdownMenuItem>
      {more[moreId] ? <div className="animate-in fade-in slide-in-from-top-1 motion-reduce:animate-none">{rest.map((m) => <ModelItem key={m.id} a={a} m={m} value={value} onChange={onChange} acc={acc} />)}</div> : null}
    </> : null}
  </>);
}

// The models an agent offers for this brain, or just its default when it lists none.
const modelsFor = (a, value, t, account = value.agent === a.id && value.account !== AUTO ? value.account : null) => {
  const own = usableFirst(modelsOf(a, account));
  return own.length ? own : [{ id: '', label: t('brain.defaultOf', { agent: a.label }) }];
};

// The group that holds the brain in use, so the menu opens on it.
function groupOf(catalog, value) {
  const a = catalog.find((x) => x.id === value.agent);
  if (!a) return null;
  if (accountsOfAgent(a).length < 2) return a.id;
  return value.account && value.account !== AUTO ? value.account : `${a.id}:auto`;
}

// Only models, one group per agent that folds; one group open at a time. The group of the brain in use says which model it is.
function BrainGroups({ catalog, value, onChange }) {
  const t = useT();
  const locale = useLocale();
  const [open, setOpen] = useState(() => groupOf(catalog, value));
  const [more, setMore] = useState({});
  const onMore = (id) => setMore((s) => ({ ...s, [id]: !s[id] }));
  const header = (id, icon, label, note, sub = null) => (
    <DropdownMenuItem onSelect={(e) => { e.preventDefault(); setOpen((o) => (o === id ? null : id)); }} aria-expanded={open === id} className="text-control font-medium" data-testid={`brain-group-${id}`}>
      <ChevronRight className={cn('size-3.5 transition-transform motion-reduce:transition-none', open === id && 'rotate-90')} />{icon}
      <span className="grid min-w-0 flex-1"><span className="truncate">{label}</span>{sub ? <span className="text-muted-foreground truncate text-micro leading-tight font-normal">{sub}</span> : null}</span>
      {note ? <span className="text-muted-foreground max-w-28 truncate text-xs font-normal">{note}</span> : null}
    </DropdownMenuItem>
  );
  return (<>
    {catalog.map((a) => {
      // several accounts (Claude PGC and STAMINA, Codex Go and Pro): «Automática» first, then one group per account with its
      // mark and usage; an account that cannot take work is listed dimmed with the reason and cannot be picked.
      const all = accountsOfAgent(a);
      if (all.length > 1) {
        const autoList = modelsFor(a, value, t, null);
        const autoNow = value.agent === a.id && (!value.account || value.account === AUTO) ? autoList.find((m) => m.id === (value.model ?? '')) : null;
        return (
          <div key={a.id}>
            {header(`${a.id}:auto`, <AgentIcon agent={a.id} className="size-3.5" />, `${a.label} · ${t('acct.auto')}`, autoNow ? labelOf(a, autoNow, t) : null, t('acct.autoNote'))}
            {open === `${a.id}:auto` ? <ModelList a={a} models={autoList} value={value} onChange={onChange} acc={AUTO} more={more} onMore={onMore} moreId={`${a.id}:auto`} /> : null}
            {all.map((acc) => {
              if (acc.state !== 'ok') return (
                <DropdownMenuItem key={acc.id} disabled className="text-control font-medium opacity-55" data-testid={`brain-group-${acc.id}`} data-state={acc.state}>
                  <span className="size-3.5" /><AccountTag acc={acc} dim />
                  <span className="grid min-w-0 flex-1"><span className="truncate">{acc.label}</span><span className="text-muted-foreground truncate text-micro leading-tight font-normal">{acc.reason}</span></span>
                </DropdownMenuItem>
              );
              const models = modelsFor({ ...a, label: acc.label }, value, t, acc.id);
              const current = value.agent === a.id && value.account === acc.id ? models.find((m) => m.id === (value.model ?? '')) : null;
              const sub = acc.limitedUntil ? t('acct.limitUntil', { when: untilShort(acc.limitedUntil, locale) }) : acc.usage != null ? t('acct.used', { pct: Math.round(acc.usage * 100) }) : null;
              return (
                <div key={acc.id}>
                  {header(acc.id, <AccountTag acc={acc} />, acc.label, current ? labelOf(a, current, t) : null, sub)}
                  {open === acc.id ? <ModelList a={a} models={models} value={value} onChange={onChange} acc={acc} more={more} onMore={onMore} moreId={acc.id} /> : null}
                </div>
              );
            })}
          </div>
        );
      }
      const models = modelsFor(a, value, t);
      const current = value.agent === a.id ? models.find((m) => m.id === (value.model ?? '')) : null;
      return (
        <div key={a.id}>
          {header(a.id, <AgentIcon agent={a.id} className="size-3.5" />, a.label, current ? labelOf(a, current, t) : null)}
          {open === a.id ? <ModelList a={a} models={models} value={value} onChange={onChange} more={more} onMore={onMore} moreId={a.id} /> : null}
        </div>
      );
    })}
  </>);
}

// What the search box finds, as one flat list: every model of every agent whose name, id, description or agent matches (each
// row names its agent), and, when none does, a row per agent to use the typed text as the model's name (the agent says at the
// start if it does not have it).
function BrainResults({ catalog, value, onChange, query }) {
  const t = useT();
  const typed = typedModel(query);
  const found = catalog.flatMap((a) => filterModels(modelsFor(a, value, t).map((m) => ({ ...m, keywords: `${a.label} ${modelDescription(a, m, t) ?? ''}` })), query).map((m) => ({ a, m })));
  return (<>
    {found.map(({ a, m }) => <ModelItem key={`${a.id}|${m.id || 'default'}`} a={a} m={m} value={value} onChange={onChange} kind="find" />)}
    {found.length ? null : <>
      <div className="text-muted-foreground px-2 py-1.5 text-xs" role="status">{t('brain.noMatch')}</div>
      {typed ? catalog.map((a) => (
        <DropdownMenuItem key={a.id} onSelect={() => onChange({ agent: a.id, model: typed, account: accountFor(a, value, null) })} onPointerMove={keepFocus} onPointerLeave={keepFocus} data-brain-row data-brain-own={a.id === value?.agent ? '' : undefined} data-testid={`brain-use-${a.id}`}>
          <AgentIcon agent={a.id} className="size-3.5" />
          <span className="grid min-w-0 flex-1"><span className="truncate">{t('brain.useTyped', { text: typed, agent: a.label })}</span><span className="text-muted-foreground text-micro leading-tight whitespace-normal">{t('brain.useTypedNote')}</span></span>
        </DropdownMenuItem>
      )) : null}
    </>}
  </>);
}

// The menu of a brain: the search box on top, then the favourites and the models by agent (or, while typing, the models
// found), then whatever the caller adds (the model guide). The box has the focus when it opens, except on a phone.
// close: closes the menu the content belongs to (a model row asks for it once it is picked).
export function BrainMenuContent({ catalog, value, onChange, close, children, className, ...props }) {
  const t = useT();
  const [query, setQuery] = useState('');
  const input = useRef(null);
  const narrow = isNarrow();
  // Esc clears the box first and closes the menu the next time; ArrowUp on the first row goes back to the box.
  const escape = (e) => { if (query) { e.preventDefault(); setQuery(''); input.current?.focus(); } };
  const keys = (e) => {
    if (e.key !== 'ArrowUp' || e.target === input.current) return;
    const first = e.currentTarget.querySelector('[role=menuitem]:not([data-disabled])');
    if (first === e.target) { e.preventDefault(); input.current?.focus(); }
  };
  return (
    <DropdownMenuContent {...props} className={cn('max-h-[min(60dvh,var(--radix-dropdown-menu-content-available-height))] w-[min(22rem,calc(100vw-1.5rem))] overflow-y-auto', className)} onCloseAutoFocus={(e) => e.preventDefault()} onEscapeKeyDown={escape} onKeyDown={keys}
      onOpenAutoFocus={(e) => { if (!narrow) { e.preventDefault(); input.current?.focus(); } }}>
      <CloseMenu.Provider value={close ?? noop}>
        {!catalog?.length ? <div className="text-muted-foreground px-2 py-1.5 text-xs">{t('brain.none')}</div> : <>
          <BrainSearch inputRef={input} query={query} onQuery={setQuery} />
          {query.trim() ? <BrainResults catalog={catalog} value={value} onChange={onChange} query={query} /> : <><BrainFavorites catalog={catalog} value={value} onChange={onChange} /><BrainGroups catalog={catalog} value={value} onChange={onChange} /></>}
        </>}
        {children}
      </CloseMenu.Provider>
    </DropdownMenuContent>
  );
}

export { REASONING_LEVELS };
// The levels the model takes, as its agent reported them (the engine's levelsOf says the same).
const levelsFor = (catalog, value) => levelsOfModel(value.agent, modelOf(catalog, value));
// The level shown: the saved one, or the closest the model takes.
const levelNow = (list, level) => nearestLevel(level ?? 'medium', list);
// The model guide can be hidden (Ajustes › Agentes).
const useHideHelp = () => useStore((s) => s.app?.config?.ui?.hideModelHelp === true);

// the reasoning (DESIGN-SYSTEM §2.2) as a brain button that opens Bajo · Medio · Alto · Extra (the levels the model
// takes), the current one ticked. Each option says its relative usage under its name and, on hover, the usual tasks for
// it. value: { agent, model, account, reasoning }; levels: to give the list instead of reading it from the catalog.
export function ReasoningMenu({ catalog, value, onChange, levels, disabled }) {
  const t = useT();
  const list = levels ?? levelsFor(catalog, value);
  const current = levelNow(list, value.reasoning);
  const name = t(`reasoning.${current}`);
  if (!list.length) return null;
  return (
    <DropdownMenu>
      <BubbleTip title={t('reasoning.title', { level: name })} text={t('reasoning.titleText')} side="top">
        <DropdownMenuTrigger asChild>
          {/* a quiet chip with the chosen level («Alto») and its bars, as tall as the model picker. */}
          <Button variant="ghost" size="sm" className="text-muted-foreground shrink-0 gap-1.5 px-2 font-normal" disabled={disabled} aria-label={t('reasoning.title', { level: name })} data-testid="reasoning-picker" data-level={current}>
            <span data-testid="reasoning-level">{name}</span><UsageMeter level={current} />
          </Button>
        </DropdownMenuTrigger>
      </BubbleTip>
      <DropdownMenuContent align="start" side="top" className="w-48" onCloseAutoFocus={(e) => e.preventDefault()} data-testid="reasoning-menu">
        <DropdownMenuLabel>{t('brain.reasoning')}</DropdownMenuLabel>
        {list.map((level) => (
          // The bubble right next to the option: what it suits and, once, how much it uses.
          <BubbleTip key={level} title={t(`reasoning.${level}`)} text={`${t(`reasoning.tasks.${level}`)} ${t(`reasoning.use.${level}`)}.`} side="right" align="center" offset={10}>
            <DropdownMenuItem onSelect={() => onChange(level)} data-testid={`reasoning-${level}`} data-selected={current === level || undefined}>
              <span className="min-w-0 flex-1">{t(`reasoning.${level}`)}</span>
              <UsageMeter level={level} />
              <Check className={cn('text-primary-text!', current === level ? null : 'invisible')} />
            </DropdownMenuItem>
          </BubbleTip>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// One chip for the agent, its model and its reasoning under a conversation's box (mock-up 01-chat) and one menu with the
// models, the reasoning levels and «Guía de modelos». models: [{ value, label }] of the agent; the reasoning list is the
// one the model takes («Extra» only where the agent has it). The chip is the model picker; the level and its bars inside it
// are the reasoning picker (same test ids as when they were two buttons).
// account: the id the chat is fixed to or 'auto'; live: the account it is on now; onAccount(choice) lets the chat change it.
export function AgentChip({ catalog, agent, account, live, models, model, modelName, reasoning, onModel, onReasoning, onAccount, disabled }) {
  const t = useT();
  const all = accountsOfAgent(catalog?.find((a) => a.id === agent));
  const mark = brainMark(catalog, { agent, account, live });
  const list = levelsFor(catalog, { agent, account, model });
  const current = levelNow(list, reasoning);
  const name = t(`reasoning.${current}`);
  // the agent as the catalog knows it (without it, e.g. models named only in Ajustes, the plain list below)
  const a = catalog?.find((x) => x.id === agent) ?? null;
  const value = { agent, model, account, reasoning };
  // a model picked from its reasoning menu brings the level too; the model itself is left alone when it is the one in use
  const pick = (v) => { if ((v.model ?? '') !== (model ?? '')) onModel(v.model); if (v.reasoning && v.reasoning !== current) onReasoning(v.reasoning); };
  const [query, setQuery] = useState('');
  const [more, setMore] = useState({});
  const onMore = (id) => setMore((s) => ({ ...s, [id]: !s[id] }));
  const input = useRef(null);
  const narrow = isNarrow();
  // Esc clears the box first and closes the menu the next time, as in BrainMenuContent.
  const escape = (e) => { if (query) { e.preventDefault(); setQuery(''); input.current?.focus(); } };
  const menu = useMenuState(() => setQuery(''));
  return (
    <DropdownMenu {...menu.root}>
      <BubbleTip title={t('brain.title')} text={t('brain.titleText')} side="top">
        <DropdownMenuTrigger asChild>
          <button type="button" disabled={disabled} data-testid="session-model"
            className="text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground inline-flex h-[var(--ctl)] max-w-64 min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-[var(--r-ctl)] px-2 text-control whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50">
            <AgentIcon agent={agent} className="size-3.5 shrink-0 opacity-70" />
            {mark ? <AccountTag acc={mark.acc} text={mark.text} color={mark.acc?.color ?? 'blue'} /> : null}
            {modelName ? <span className="truncate">{modelName}</span> : null}
            {list.length ? <span className="text-faint-foreground inline-flex shrink-0 items-center gap-1.5" data-testid="reasoning-picker" data-level={current}>
              <span data-testid="reasoning-level">{name}</span><UsageMeter level={current} />
            </span> : null}
            <ChevronDown className="size-3.5 shrink-0 opacity-60" />
            <span className="sr-only">. {t('brain.title')}</span>
          </button>
        </DropdownMenuTrigger>
      </BubbleTip>
      <DropdownMenuContent align="end" side="top" className={cn('max-h-[min(70dvh,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto', a ? 'w-[min(22rem,calc(100vw-1.5rem))]' : 'w-[240px]')} onCloseAutoFocus={(e) => e.preventDefault()} onEscapeKeyDown={escape}
        onOpenAutoFocus={(e) => { if (a && !narrow) { e.preventDefault(); input.current?.focus(); } }} data-testid="reasoning-menu">
        <CloseMenu.Provider value={menu.close}>
        {mark && onAccount ? <>
          <DropdownMenuLabel>{t('acct.account')}</DropdownMenuLabel>
          <DropdownMenuItem onSelect={() => onAccount(AUTO)} data-testid="session-account-auto" data-selected={mark.auto || undefined}>
            <span className="grid min-w-0 flex-1"><span className="truncate">{t('acct.auto')}</span><span className="text-muted-foreground truncate text-micro leading-tight">{t('acct.autoNote')}</span></span>
            <Check className={cn('text-muted-foreground!', mark.auto ? null : 'invisible')} />
          </DropdownMenuItem>
          {all.map((acc) => (
            <DropdownMenuItem key={acc.id} disabled={acc.state !== 'ok'} onSelect={() => onAccount(acc.id)} className={cn(acc.state !== 'ok' && 'opacity-55')} data-testid={`session-account-${acc.id}`} data-selected={(!mark.auto && account === acc.id) || undefined}>
              <AccountTag acc={acc} dim={acc.state !== 'ok'} />
              <span className="grid min-w-0 flex-1"><span className="truncate">{acc.label}</span>{acc.state !== 'ok' ? <span className="text-muted-foreground truncate text-micro leading-tight">{acc.reason}</span> : acc.usage != null ? <span className="text-muted-foreground truncate text-micro leading-tight">{t('acct.used', { pct: Math.round(acc.usage * 100) })}</span> : null}</span>
              <Check className={cn('text-muted-foreground!', !mark.auto && account === acc.id ? null : 'invisible')} />
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
        </> : null}
        {a ? <>
          {/* the agent's own models as in every selector: a search box, the most used with «Ver más modelos», what each is for,
              the reasoning in each model's own menu and a name typed by hand; the chat keeps its agent, so only its models are listed. */}
          <DropdownMenuLabel>{t('session.model')}</DropdownMenuLabel>
          <BrainSearch inputRef={input} query={query} onQuery={setQuery} />
          {query.trim() ? <BrainResults catalog={[a]} value={value} onChange={pick} query={query} />
            : <ModelList a={a} models={modelsFor(a, value, t)} value={value} onChange={pick} more={more} onMore={onMore} moreId={a.id} />}
        </> : models.length ? <>
          <DropdownMenuLabel>{t('session.model')}</DropdownMenuLabel>
          {models.map((m) => (
            <DropdownMenuItem key={m.value} onSelect={() => onModel(m.value)} data-testid={`session-model-${m.value}`} data-selected={m.value === model || undefined}>
              <span className="min-w-0 flex-1 truncate">{m.label}</span>
              <Check className={cn('text-muted-foreground!', m.value === model ? null : 'invisible')} />
            </DropdownMenuItem>
          ))}
          <DropdownMenuSeparator />
        </> : null}
        {/* with the agent's models listed, each one carries its own levels; the plain list has no menus, so the levels stay here */}
        {a ? null : <ReasoningLevels list={list} current={current} onReasoning={onReasoning} />}
        <GuideRow separate={Boolean(a) || list.length > 0} />
        </CloseMenu.Provider>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The reasoning levels of the plain model list of AgentChip (a chat whose agent the catalog does not know).
function ReasoningLevels({ list, current, onReasoning }) {
  const t = useT();
  return (<>
    {list.length ? <DropdownMenuLabel>{t('brain.reasoning')}</DropdownMenuLabel> : null}
    {list.map((level) => (
      <BubbleTip key={level} title={t(`reasoning.${level}`)} text={`${t(`reasoning.tasks.${level}`)} ${t(`reasoning.use.${level}`)}.`} side="right" align="center" offset={10}>
        <DropdownMenuItem onSelect={() => onReasoning(level)} data-testid={`reasoning-${level}`} data-selected={current === level || undefined}>
          <span className="min-w-0 flex-1">{t(`reasoning.${level}`)}</span>
          <UsageMeter level={level} />
          <Check className={cn('text-muted-foreground!', current === level ? null : 'invisible')} />
        </DropdownMenuItem>
      </BubbleTip>
    ))}
  </>);
}

// «Guía de modelos», the end of the menu of AgentChip and BrainChip (unless the user hid it).
function GuideRow({ separate = true }) {
  const t = useT();
  const hide = useHideHelp();
  const guide = () => form(t('guide.open'), { wide: true, body: () => <ModelGuide auto={getState().app?.config?.budget?.autoModel !== false} />, ok: t('comp.dialogs.ok') });
  if (hide) return null;
  return (<>
    {separate ? <DropdownMenuSeparator /> : null}
    <DropdownMenuItem onSelect={guide} data-testid="model-guide-open"><BookOpen />{t('guide.open')}</DropdownMenuItem>
  </>);
}

// The chip of the chat with the assistant, where the agent can also be changed: the same chip as AgentChip (agent icon, model and
// reasoning with its bars) and, in its menu, the favourites and the models of every agent (BrainPicker's); the reasoning is
// chosen in each model's own menu.
// value: { agent, model, account, reasoning }; onChange({ agent, model, account, reasoning }).
export function BrainChip({ catalog, value, onChange, className }) {
  const t = useT();
  const agent = catalog?.find((a) => a.id === value.agent);
  const model = modelOf(catalog, value);
  const label = !value.model ? (model?.defaultOf ?? '') : model && agent ? labelOf(agent, model, t) : modelLabel(catalog, value.agent, value.model);
  const list = levelsFor(catalog, value);
  const current = levelNow(list, value.reasoning);
  const mark = brainMark(catalog, value);
  const menu = useMenuState();
  return (
    <DropdownMenu {...menu.root}>
      <BubbleTip title={t('brain.title')} text={t('brain.titleText')} side="top">
        <DropdownMenuTrigger asChild>
          <button type="button" data-testid="brain-picker"
            className={cn('text-muted-foreground hover:bg-accent hover:text-foreground aria-expanded:bg-accent aria-expanded:text-foreground inline-flex h-[var(--ctl)] max-w-64 min-w-0 shrink cursor-pointer items-center gap-1.5 rounded-[var(--r-ctl)] px-2 text-control whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50', className)}>
            <AgentIcon agent={value.agent} className="size-3.5 shrink-0 opacity-70" />
            {mark ? <AccountTag acc={mark.acc} text={mark.text} color={mark.acc?.color ?? 'blue'} /> : null}
            <span className="truncate">{label || (agent?.label ?? value.agent)}</span>
            {list.length ? <span className="text-faint-foreground inline-flex shrink-0 items-center gap-1.5" data-testid="reasoning-picker" data-level={current}>
              <span data-testid="reasoning-level">{t(`reasoning.${current}`)}</span><UsageMeter level={current} />
            </span> : null}
            <ChevronDown className="size-3.5 shrink-0 opacity-60" />
            <span className="sr-only">. {t('brain.title')}</span>
          </button>
        </DropdownMenuTrigger>
      </BubbleTip>
      <BrainMenuContent catalog={catalog} value={value} onChange={onChange} close={menu.close} align="end" side="top" className="max-h-[min(70dvh,var(--radix-dropdown-menu-content-available-height))]" data-testid="reasoning-menu">
        <GuideRow />
      </BrainMenuContent>
    </DropdownMenu>
  );
}

// six small bars, as many filled as the level uses (Mínimo 1 … Máximo 6); the words are in the option's bubble.
const METER = { minimal: 1, low: 2, medium: 3, high: 4, xhigh: 5, max: 6 };
function UsageMeter({ level }) {
  const n = METER[level] ?? 3;
  return (
    <span className="flex h-3 items-end gap-[2px]" aria-hidden="true" data-testid="reasoning-meter" data-bars={n}>
      {[0, 1, 2, 3, 4, 5].map((i) => <span key={i} className={cn('w-[3px] rounded-[1px]', i < n ? 'bg-primary-text' : 'bg-muted-foreground/25')} style={{ height: `${4 + i * 1.5}px` }} />)}
    </span>
  );
}

// why the account may run out soon (or null). Only from its real usage (what the agent reports): 75 % or more, or
// 50 % with a choice that spends more (a heavy model or high reasoning). Without that figure, nothing: the model alone
// is no reason to warn (the bubble came out far too often).
function usageWarning(catalog, value, t) {
  const agent = catalog?.find((a) => a.id === value.agent);
  const model = modelOf(catalog, value);
  const used = agent?.accounts.find((a) => a.id === liveId(value))?.usage ?? agent?.accounts[0]?.usage ?? null;
  if (used == null || used < 0.5) return null;
  const pct = Math.round(used * 100);
  const high = value.reasoning === 'high';
  if (high && model?.heavy) return t('brain.warnBoth', { model: model.label, pct });
  if (model?.heavy) return t('brain.warnHeavy', { model: model.label, pct });
  if (high) return t('brain.warnHigh', { pct });
  if (used >= 0.75) return t('brain.warnUsed', { pct });
  return null;
}

// The bubble above the message box, for a few seconds (or until its X).
export function UsageBubble({ text, onClose }) {
  const t = useT();
  if (!text) return null;
  return (
    <div className="animate-in fade-in slide-in-from-bottom-1 bg-card absolute bottom-full left-3 z-10 mb-3 w-max max-w-[min(24rem,calc(100%-1.5rem))] rounded-2xl border px-4 py-3 shadow-lg" role="status" data-testid="usage-bubble">
      <div className="flex items-start gap-3">
        <Lightbulb className="text-warning-ink mt-0.5 size-5 shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="text-body font-medium">{t('brain.warnTitle')}</div>
          <p className="text-muted-foreground mt-0.5 text-control leading-snug">{text}</p>
        </div>
        <button className="text-muted-foreground hover:text-foreground -mt-1 -mr-1 cursor-pointer rounded p-1" onClick={onClose} aria-label={t('brain.close')}><X className="size-3.5" /></button>
      </div>
      <span className="bg-card absolute -bottom-1.5 left-8 size-3 rotate-45 border-r border-b" aria-hidden="true" />
    </div>
  );
}

// shown for 3 seconds and, once shown, not again for that account for a while (45 min, remembered on this PC); it
// stays in the bell (lib/notify.js).
const SHOW_MS = 3000;
const QUIET_MS = 45 * 60_000;
const WARNED = 'orb.usageWarned';
let warned = {}; try { warned = JSON.parse(localStorage.getItem(WARNED) || '{}') ?? {}; } catch { /* none yet */ }
export function useUsageBubble(catalog, value) {
  const t = useT();
  const text = usageWarning(catalog, value, t);
  const who = value.account ?? value.agent;
  const [shown, setShown] = useState(null);
  useEffect(() => {
    if (!text) return undefined;
    const now = Date.now(); const at = warned[who] ?? 0;
    const left = at + SHOW_MS - now; // still within its seconds (shown again on the way back, or by another screen)
    if (left <= 0) {
      if (now - at < QUIET_MS) return undefined;
      warned = { ...warned, [who]: now };
      try { localStorage.setItem(WARNED, JSON.stringify(warned)); } catch { /* this session only */ }
      if (!notify({ title: t('brain.warnTitle'), body: text, tone: 'warning' }, { toast: false, ms: SHOW_MS }).show) return undefined;
    }
    setShown(text);
    const id = setTimeout(() => setShown(null), left > 0 ? left : SHOW_MS);
    return () => { clearTimeout(id); setShown(null); };
  }, [text, who]); // eslint-disable-line react-hooks/exhaustive-deps
  return { text: shown, close: () => setShown(null) };
}
