// Ajustes › Plugins de Claude: the plugins of Claude Code installed with one click (RPC plugins.*, engine side).
// «Instalados» lists what is on this PC and lets it be turned off, updated or removed; «Explorar» searches the
// marketplaces. Changes reach only the chats opened afterwards. PC only.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, ExternalLink, FolderOpen, RefreshCw, Trash2 } from 'lucide-react';
import { confirm } from '@/components/dialogs.jsx';
import { Button } from '@/components/ui/button.jsx';
import { Badge, Spinner } from '@/components/ui/basic.jsx';
import { Switch, BubbleTip, DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, Tabs, TabsList, TabsTrigger } from '@/components/ui/overlay.jsx';
import { SearchInput, MoreButton, ListRow } from '@/components/ui/primitives.jsx';
import { call, act, bridge, openSettings } from '@/lib/store.js';
import { t, useT, useLocale } from '@/lib/i18n.js';
import { Block, Panel, Stack, Hint } from './settings/rows.jsx';

const PAGE = 50;
const OFFICIAL = { 'claude-plugins-official': 'plugins.market.official', 'anthropic-plugin-directory': 'plugins.market.directory' };
const marketLabel = (name) => (OFFICIAL[name] ? t(OFFICIAL[name]) : name);

function useDebounced(value, ms) {
  const [v, setV] = useState(value);
  useEffect(() => { const id = setTimeout(() => setV(value), ms); return () => clearTimeout(id); }, [value, ms]);
  return v;
}

export function ClaudePluginsPanel() {
  const t = useT();
  const locale = useLocale();
  const [state, setState] = useState(null);
  const [failed, setFailed] = useState(false);
  const [tab, setTab] = useState('installed');
  const [query, setQuery] = useState('');
  const [market, setMarket] = useState('all');
  const [refreshing, setRefreshing] = useState(false);
  const q = useDebounced(query.trim(), 200);

  const apply = (s) => { if (s && Array.isArray(s.installed)) { setState(s); setFailed(false); } };
  useEffect(() => { call('plugins.state').then(apply).catch(() => setFailed(true)); }, []);
  // a failed reload keeps the list on screen: only an empty panel turns into the error
  const reload = useCallback(() => call('plugins.state').then(apply).catch(() => setFailed(true)), []);
  const refresh = async () => {
    setRefreshing(true);
    try { apply(await call('plugins.refresh')); } catch { setFailed(true); } finally { setRefreshing(false); }
  };

  if (failed && !state) {
    return (
      <div data-testid="claude-plugins-failed"><Panel><Stack className="items-start gap-3">
        <Hint role="alert">{t('plugins.loadFailed')}</Hint>
        <Button size="sm" variant="outline" onClick={refresh} disabled={refreshing} data-testid="plugins-retry">{refreshing ? <Spinner /> : null}{t('plugins.retry')}</Button>
      </Stack></Panel></div>
    );
  }
  if (!state) return <div data-testid="claude-plugins" className="flex items-center gap-2 py-6" role="status"><Spinner /><span className="text-muted-foreground text-control">{t('plugins.loading')}</span></div>;
  if (!state.available) {
    return (
      <div data-testid="claude-plugins-empty"><Panel><Stack className="items-start gap-3">
        <b className="text-body font-medium">{t('plugins.noClaude')}</b>
        <Hint>{t('plugins.noClaudeHint')}</Hint>
        <Button size="sm" variant="outline" onClick={() => openSettings('agentes')} data-testid="plugins-go-agents">{t('plugins.goAgents')}</Button>
      </Stack></Panel></div>
    );
  }
  if (state.error) {
    return (
      <div data-testid="claude-plugins-error"><Panel><Stack className="items-start gap-3">
        <Hint role="alert">{state.error}</Hint>
        <Button size="sm" variant="outline" onClick={refresh} disabled={refreshing} data-testid="plugins-retry">{t('plugins.refresh')}</Button>
      </Stack></Panel></div>
    );
  }
  const installedIds = new Set(state.installed.map((p) => p.id));
  const needle = q.toLowerCase();
  const shown = state.installed.filter((p) => !needle || `${p.name} ${p.marketplace}`.toLowerCase().includes(needle));
  const counts = state.counts ?? { installed: state.installed.length, available: 0 };
  return (
    <div className="grid gap-4 [&>*]:min-w-0" data-testid="claude-plugins">
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput value={query} onChange={setQuery} placeholder={t('plugins.search')} className="w-72" data-testid="plugins-search" />
        <BubbleTip title={t('plugins.refresh')}>
          <Button size="icon-sm" variant="ghost" onClick={refresh} disabled={refreshing} aria-label={t('plugins.refresh')} data-testid="plugins-refresh"><RefreshCw className={refreshing ? 'animate-spin motion-reduce:animate-none' : undefined} /></Button>
        </BubbleTip>
      </div>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList variant="line" aria-label={t('settings.section.plugins')}>
          <TabsTrigger value="installed" data-testid="plugins-tab-installed">{t('plugins.tab.installed', { n: counts.installed })}</TabsTrigger>
          <TabsTrigger value="explore" data-testid="plugins-tab-explore">{t('plugins.tab.explore', { n: new Intl.NumberFormat(locale).format(counts.available) })}</TabsTrigger>
        </TabsList>
      </Tabs>
      {tab === 'installed'
        ? <InstalledList items={shown} state={state} reload={reload} filtered={Boolean(needle)} />
        : <Explore q={q} market={market} setMarket={setMarket} markets={state.marketplaces ?? []} installedIds={installedIds} reload={reload} locale={locale} />}
      {tab === 'installed' ? <SkillsGroup skills={state.skills ?? []} /> : null}
      <Hint data-testid="plugins-note">{t('plugins.note')}</Hint>
    </div>
  );
}

// An install or update that needs the user's word first (the plugin runs a command): shows it and asks again with its hash.
async function withConfirm(method, id) {
  let r = await call(method, { id });
  if (r?.ok === false && r.needsConfirm) {
    const ok = await confirm(t('plugins.confirm.title'), (
      <span className="grid gap-2">
        <span>{t('plugins.confirm.body')}</span>
        <code className="bg-muted block max-h-40 overflow-auto rounded-ctl p-2 font-mono text-caption break-all whitespace-pre-wrap" data-testid="plugins-command">{r.needsConfirm.command}</code>
      </span>
    ), { ok: t('plugins.confirm.ok'), danger: true });
    if (!ok) return { ok: false, cancelled: true };
    r = await call(method, { id, acceptCommand: r.needsConfirm.sha256 });
  }
  return r;
}
const errorText = (r) => (r?.code === 'synced' ? t('plugins.err.synced') : r?.code === 'confirmUnreadable' ? t('plugins.err.confirmUnreadable') : r?.error || t('plugins.err.generic'));

function Explore({ q, market, setMarket, markets, installedIds, reload, locale }) {
  const t = useT();
  const [items, setItems] = useState([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const seq = useRef(0);
  const load = useCallback(async (offset) => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const r = await call('plugins.search', { query: q, marketplace: market, offset, limit: PAGE });
      if (mine !== seq.current) return;
      setItems((prev) => (offset ? [...prev, ...(r.items ?? [])] : r.items ?? []));
      setTotal(r.total ?? 0); setError(r.error || null);
    } catch (e) { if (mine === seq.current) setError(e?.message || t('plugins.err.generic')); } finally { if (mine === seq.current) setLoading(false); }
  }, [q, market, t]);
  useEffect(() => { load(0); }, [load]);
  const compact = new Intl.NumberFormat(locale, { notation: 'compact', maximumFractionDigits: 1 });
  return (
    <div className="grid gap-3">
      {markets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={t('plugins.market.label')}>
          {['all', ...markets.map((m) => m.name)].map((name) => (
            <Button key={name} size="xs" variant={market === name ? 'secondary' : 'ghost'} aria-pressed={market === name} onClick={() => setMarket(name)} data-testid={`plugins-market-${name}`}>
              {name === 'all' ? t('plugins.market.all') : marketLabel(name)}
            </Button>
          ))}
        </div>
      ) : null}
      <Panel className="mt-0">
        {error ? <Stack><Hint role="alert">{error}</Hint></Stack> : null}
        {!error && !loading && !items.length ? <Stack><Hint>{t('plugins.noResults')}</Hint></Stack> : null}
        {items.map((p) => <ExploreRow key={p.id} p={p} installed={installedIds.has(p.id)} compact={compact} onDone={reload} />)}
        {loading ? <Stack className="items-center py-4" role="status"><Spinner /></Stack> : null}
      </Panel>
      {!loading && items.length < total ? (
        <div className="flex justify-center"><Button size="sm" variant="outline" onClick={() => load(items.length)} data-testid="plugins-more">{t('plugins.more')}</Button></div>
      ) : null}
    </div>
  );
}

function ExploreRow({ p, installed, compact, onDone }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState(null);
  const install = async () => {
    setBusy(true); setErr(null);
    try {
      const r = await withConfirm('plugins.install', p.id);
      if (r?.ok) { setDone(true); onDone(); } else if (!r?.cancelled) setErr(errorText(r));
    } catch (e) { setErr(e?.message || t('plugins.err.generic')); } finally { setBusy(false); }
  };
  // the installed list is the truth: a plugin removed elsewhere must offer Install again
  useEffect(() => { if (!installed) setDone(false); }, [installed]);
  const has = installed || done;
  return (
    <ListRow className="border-border rounded-none not-first:border-t" data-testid={`plugin-row-${p.id}`}
      title={p.name}
      meta={(
        <>
          <span className="line-clamp-2 whitespace-normal">{p.description}</span>
          {err ? <span className="text-destructive block" role="alert" data-testid="plugin-error">{err}</span> : null}
        </>
      )}
      trailing={(
        <div className="flex flex-none items-center gap-1.5">
          <Badge variant="secondary">{marketLabel(p.marketplace)}</Badge>
          {p.installs != null ? <span className="text-muted-foreground text-caption whitespace-nowrap">{t('plugins.installs', { n: compact.format(p.installs) })}</span> : null}
          {p.sourceUrl ? <BubbleTip title={t('plugins.source')}><Button size="icon-xs" variant="ghost" aria-label={t('plugins.sourceNamed', { name: p.name })} onClick={() => act(bridge.openExternal(p.sourceUrl))}><ExternalLink /></Button></BubbleTip> : null}
          <Button size="xs" variant={has ? 'ghost' : 'outline'} disabled={has || busy} onClick={install} data-testid={`plugin-install-${p.id}`}>
            {busy ? <><Spinner className="size-3 motion-reduce:animate-none" />{t('plugins.installing')}</> : has ? <><Check />{t('plugins.installed')}</> : t('plugins.install')}
          </Button>
        </div>
      )} />
  );
}

function InstalledList({ items, state, reload, filtered }) {
  const t = useT();
  if (!items.length) return <Panel className="mt-0"><Stack><Hint>{filtered ? t('plugins.noResults') : t('plugins.noneInstalled')}</Hint></Stack></Panel>;
  return <Panel className="mt-0">{items.map((p) => <InstalledRow key={p.id} p={p} reload={reload} marketCount={state.marketplaces?.length ?? 0} />)}</Panel>;
}

function InstalledRow({ p, reload }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [details, setDetails] = useState(null);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const [on, setOn] = useState(p.enabled);
  useEffect(() => setOn(p.enabled), [p.enabled]);
  const toggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next && !details) call('plugins.details', { id: p.id }).then(setDetails).catch(() => setDetails({ ok: false }));
  };
  const run = async (kind, fn) => {
    setBusy(kind); setErr(null);
    try { const r = await fn(); if (r?.ok) { setDetails(null); await reload(); } else if (!r?.cancelled) { setErr(errorText(r)); return false; } } catch (e) { setErr(e?.message || t('plugins.err.generic')); return false; } finally { setBusy(null); }
    return true;
  };
  const toggle = async (v) => { setOn(v); if (!await run('toggle', () => call('plugins.setEnabled', { id: p.id, enabled: v }))) setOn(!v); };
  const update = () => run('update', () => withConfirm('plugins.update', p.id));
  const uninstall = async () => {
    if (!await confirm(t('plugins.uninstall.title', { name: p.name }), t('plugins.uninstall.body'), { ok: t('plugins.uninstall'), danger: true })) return;
    run('uninstall', () => call('plugins.uninstall', { id: p.id }));
  };
  const panelId = `plugin-details-${p.id}`;
  return (
    <div className="border-border not-first:border-t" data-testid={`plugin-row-${p.id}`}>
      <ListRow className="rounded-none" data-testid={`plugin-head-${p.id}`}
        leading={<button type="button" className="text-muted-foreground focus-visible:outline-ring -m-1 cursor-pointer rounded-sm p-1 outline-none focus-visible:outline-2" aria-expanded={open} aria-controls={panelId} aria-label={t('plugins.details', { name: p.name })} onClick={toggleOpen} data-testid={`plugin-expand-${p.id}`}><ChevronRight className={open ? 'size-4 rotate-90' : 'size-4'} /></button>}
        title={p.name}
        meta={<>{p.version ? `v${p.version}` : null}{err ? <span className="text-destructive ml-2" role="alert" data-testid="plugin-error">{err}</span> : null}</>}
        trailing={(
          <div className="flex flex-none items-center gap-1.5">
            {busy && busy !== 'toggle' ? <Spinner className="size-3.5 motion-reduce:animate-none" /> : null}
            <Badge variant="secondary">{marketLabel(p.marketplace)}</Badge>
            {p.synced ? <Badge variant="outline" data-testid="plugin-synced">{t('plugins.synced')}</Badge> : null}
            <Switch checked={on} disabled={Boolean(busy)} onCheckedChange={toggle} aria-label={t('plugins.toggle', { name: p.name })} data-testid={`plugin-toggle-${p.id}`} />
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild><MoreButton label={t('plugins.more.named', { name: p.name })} data-testid={`plugin-menu-${p.id}`} /></DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                <DropdownMenuItem disabled={Boolean(busy)} onSelect={update} data-testid={`plugin-update-${p.id}`}><RefreshCw />{t('plugins.update')}</DropdownMenuItem>
                {p.synced ? null : <DropdownMenuItem variant="destructive" disabled={Boolean(busy)} onSelect={uninstall} data-testid={`plugin-uninstall-${p.id}`}><Trash2 />{t('plugins.uninstall')}</DropdownMenuItem>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )} />
      {open ? (
        <div id={panelId} className="text-muted-foreground px-[52px] pb-3 text-caption" data-testid={`plugin-details-${p.id}`}>
          {!details ? <Spinner className="size-3.5" /> : !details.ok ? t('plugins.details.none') : (
            <>
              <div>{detailsLine(details)}</div>
              {details.skills?.names?.length ? <div className="mt-1 font-mono">{details.skills.names.join(', ')}</div> : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}

function detailsLine(d) {
  const n = (x) => x?.count ?? 0;
  const hooks = typeof d.hooks === 'number' ? d.hooks : n(d.hooks);
  const mcp = typeof d.mcp === 'number' ? d.mcp : n(d.mcp);
  return t('plugins.details.line', { skills: n(d.skills), agents: n(d.agents), hooks, mcp, tokens: d.alwaysOnTokens ?? 0 });
}

function SkillsGroup({ skills }) {
  const t = useT();
  const dir = skills[0]?.dir ? skills[0].dir.replace(/[\\/][^\\/]+$/, '') : null;
  return (
    <Block title={t('plugins.skills')} count={skills.length} note={t('plugins.skillsHint')}
      actions={dir ? <BubbleTip title={t('plugins.openFolder')}><Button size="icon-xs" variant="ghost" onClick={() => act(bridge.openPath(dir))} aria-label={t('plugins.openFolder')} data-testid="plugins-open-skills"><FolderOpen /></Button></BubbleTip> : null}>
      <Panel className="mt-0">
        {skills.length ? skills.map((s) => <ListRow key={s.dir} className="border-border rounded-none not-first:border-t" title={<code className="font-mono text-body">{s.name}</code>} meta={s.description} data-testid={`plugins-skill-${s.name}`} />) : <Stack><Hint>{t('plugins.noSkills')}</Hint></Stack>}
      </Panel>
    </Block>
  );
}
