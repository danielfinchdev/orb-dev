// Entry of the window: first-run setup or the app (sidebar + current view), live refresh from the engine's events.
import './lib/tauri-bridge.js'; // first of all: in the desktop app it provides window.orb
import './lib/app-bridge.js'; // then: in the Android app it tells the web bridge where the linked Orb is
import './lib/web-bridge.js'; // last: in a phone's browser (or the app) it provides window.orb
import './app.css';
import './splash.css';
import './lib/scroll-hint.js';
// the Android app's «glass» look, only in the Android build (the other builds drop this line and its CSS).
if (import.meta.env.MODE === 'android') (await import('./lib/glass.js')).enableGlass();
import { StrictMode, Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { notify, notifyError, notifyOk, holdNotices, Toaster } from '@/lib/notify.js';
import { Menu, Smartphone, ScanLine, Link2, RotateCw, RefreshCw, FolderOpen, Folder, Database, TriangleAlert, Download, KeyRound, ArrowLeft, WifiOff, Search, ClipboardCheck, FolderGit2, CalendarSync, Presentation } from 'lucide-react';
import { Button } from '@/components/ui/button.jsx';
import { BusyLabel, Field, Input, Textarea, Spinner } from '@/components/ui/basic.jsx';
import { MobileTabs, MoreView } from '@/components/mobile-tabs.jsx';
import { prefetchDigest } from '@/components/day-digest.jsx';
import { TooltipProvider, Checkbox } from '@/components/ui/overlay.jsx';
import { DialogHost, confirm, form } from '@/components/dialogs.jsx';
import { askNewSecret } from '@/components/new-secret.jsx';
import { ImagePreviewHost } from '@/components/image-viewer.jsx';
import { Sidebar } from '@/components/sidebar.jsx';
import { Companion } from '@/components/companion.jsx';
import { UpdateCard, useUpdate, updateActions } from '@/components/update-card.jsx';
import { migrationView } from '@/lib/migration.js';
import { Notices } from '@/components/notices.jsx';
import { ActionShortcuts } from '@/components/project-tools.jsx';
import { CommandPalette } from '@/components/command-palette.jsx';
import { SelectionToChat } from '@/components/conversation/selection-to-chat.jsx';
import { ChatTabs } from '@/components/chat-tabs.jsx';
import { loadKeys } from '@/lib/keys.js';
import { Scene } from '@/components/scene.jsx';
import { Robot } from '@/components/robot.jsx';
import { Wordmark } from '@/components/wordmark.jsx';
import { Splash, StartStrip } from '@/components/splash.jsx';
import { useStore, setState, getState, refresh, refreshSoon, call, bridge, act, go, goBack, resetRoute, setViews, applyTheme, openTerminal, startTour, closeSettings, anyChatBusy, flushChatStates, phoneLayout, loadOrbInbox } from '@/lib/store.js';
import { restoreRoute, keyboardOpen } from '@/lib/phone-nav.js';
import { listenPoints } from '@/lib/browser-points.js';
import { startupPhase } from '@/lib/startup.js';
import { watchIdle, lockMinutesOf } from '@/lib/idle-lock.js';
import { startMusic, pauseAll } from '@/lib/music.js';
import { dropUnlock } from '@/lib/core-access.js';
import { isReloadKey, reloadOrb } from '@/lib/reload.js';
import { isOffline, retryLoop } from '@/lib/net.js';
import { ago } from '@/lib/utils.js';
import { ErrorBoundary, CrashCard, OfflineCard } from '@/components/error-boundary.jsx';
import { lazyScreen } from '@/lib/lazy.js';
import { AGENT } from '@/lib/labels.js';
import { WindowControls, WindowControlsSlot } from '@/components/window-controls.jsx';
import { FieldError } from '@/components/ui/primitives.jsx';
import { useT, t as tNow, languageReady } from '@/lib/i18n.js';
import { MasterCreate, MasterLocked } from '@/views/master.jsx';
import { ChatView } from '@/views/chat.jsx';
import { SessionView } from '@/views/session.jsx';
import { OrbChatsView } from '@/views/orb/inbox.jsx';
import { OrbInfoHost } from '@/views/orb/info.jsx';
import { UpdateNeeded } from '@/components/update-needed.jsx';
import { StartNotice, StartDetails, StartPath, StartProgress, startText, startHint } from '@/components/start-card.jsx';
import { NoteOpener } from '@/lib/notes.js';
import { RecoveryNotice } from '@/views/data.jsx';
import { StoppedDelete, FinishUninstall } from '@/views/uninstall.jsx';
import { AutoNotice } from '@/components/autonomy-switch.jsx';
import { useEngineEvents } from '@/app/engine-events.js';
import { quiet } from '@/lib/quiet.js';

// the screens other than the chats load the first time they open, so the app starts with less to read; once
// it is up, they load in the background while the window is idle (opening one later is instant; on a phone's browser
// they come from the PC over the network). A load that fails can be tried again (lib/lazy.js, ErrorBoundary).
const later = [];
const deferred = (load, name) => { const Screen = lazyScreen(load, name); later.push(Screen.preload); return Screen; };
const loadSettings = () => import('@/views/settings/index.jsx');
const TasksView = deferred(() => import('@/views/tasks.jsx'), 'TasksView');
const ProjectsView = deferred(() => import('@/views/projects.jsx'), 'ProjectsView');
const AgentsView = deferred(() => import('@/views/agents.jsx'), 'AgentsView');
const MemoriesView = deferred(() => import('@/views/memories.jsx'), 'MemoriesView');
const SchedulesView = deferred(() => import('@/views/schedules.jsx'), 'SchedulesView');
const UsageView = deferred(() => import('@/views/usage.jsx'), 'UsageView');
const HistoryView = deferred(() => import('@/views/history.jsx'), 'HistoryView');
const ExpertView = deferred(() => import('@/views/expert.jsx'), 'ExpertView');
const TutorialsView = deferred(() => import('@/views/tutorials.jsx'), 'TutorialsView');
const WhiteboardView = deferred(() => import('@/views/whiteboard.jsx'), 'WhiteboardView');
const PhoneView = deferred(loadSettings, 'PhoneView');
const SettingsDialog = deferred(loadSettings, 'SettingsDialog');
const GamesDialog = deferred(() => import('@/games/games.jsx'), 'GamesDialog');
const Tour = deferred(() => import('@/components/tour.jsx'), 'Tour');
// The start's own screens: only on a first run, a missing core or folders to review.
const PreviousQuestion = lazy(() => import('@/views/uninstall.jsx').then((m) => ({ default: m.PreviousQuestion })));
const Setup = lazy(() => import('@/views/setup.jsx').then((m) => ({ default: m.Setup })));
const CoreMissing = lazy(() => import('@/views/core-missing.jsx').then((m) => ({ default: m.CoreMissing })));
const LayoutReview = lazy(() => import('@/views/layout.jsx').then((m) => ({ default: m.LayoutReview })));
function loadTheRest() {
  const run = () => { for (const preload of later) preload(); };
  if (window.requestIdleCallback) requestIdleCallback(run, { timeout: 4000 }); else setTimeout(run, 1500);
}
// A screen still loading (only seen when its file is slow to come, as over a phone's network): a spinner that shows
// after a moment, so a quick load never flashes.
const Loading = () => <div className="screen-loading grid min-h-0 flex-1 place-items-center" data-testid="screen-loading"><Spinner className="size-5" /></div>;
// A window over the screen that failed (Ajustes, the games, the tour): it closes and says why; opening it again retries.
const windowFailed = (close) => ({ offline }) => { close(); notify({ body: tNow(offline ? 'app.loadOfflineToast' : 'app.crashTitle'), tone: 'error' }); };
const closeSettingsFailed = windowFailed(closeSettings);
const closeGamesFailed = windowFailed(() => setState({ games: false }));
const closeTourFailed = windowFailed(() => setState({ tour: null }));
// Settings and the games are windows over the screen: drawn once first asked for, then kept (they close with their animation).
function OnceOpened({ when, onFail, children }) {
  const opened = useRef(false);
  if (when) opened.current = true;
  return opened.current ? <ErrorBoundary onFail={onFail} resetKey={when}><Suspense fallback={null}>{children}</Suspense></ErrorBoundary> : null;
}

const COMPANION_VIEWS = new Set(['tasks', 'projects', 'logs', 'activity', 'rules']);
// the phone: the conversations («Chats») and «Más» are screens of their own; Agentes and Modo experto are PC only.
// «Chats» is the Orb zone's chat list (views/orb/inbox.jsx); the PC has it in the sidebar.
const ChatsView = OrbChatsView;
// a route of a screen that is gone (a bot's, saved before or in an old notification) falls back to the chat.
const VIEWS = bridge.mobile
  ? { chat: ChatView, session: SessionView, tasks: TasksView, projects: ProjectsView, logs: MemoriesView, activity: MemoriesView, rules: MemoriesView, schedules: SchedulesView, usage: UsageView, phone: PhoneView, tutorials: TutorialsView, chats: ChatsView, more: MoreView, board: WhiteboardView }
  : { chat: ChatView, session: SessionView, tasks: TasksView, projects: ProjectsView, agents: AgentsView, history: HistoryView, logs: MemoriesView, activity: MemoriesView, rules: MemoriesView, schedules: SchedulesView, usage: UsageView, phone: PhoneView, tutorials: TutorialsView, board: WhiteboardView, expert: ExpertView };
setViews(Object.keys(VIEWS));
const routeKey = (route) => `${route.view}:${route.id ?? ''}:${route.project ?? ''}`;

// the floating tab bar hides while the on-screen keyboard is up (it rose over the keyboard): a text field has the
// focus and the window lost height (lib/phone-nav.js › keyboardOpen).
const EDITABLE = 'input:not([type="checkbox"], [type="radio"], [type="range"], [type="button"], [type="submit"]), textarea, [contenteditable="true"]';
function useKeyboard() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    let full = window.innerHeight;
    const check = () => {
      const editing = Boolean(document.activeElement?.matches?.(EDITABLE));
      if (!editing) full = Math.max(full, window.innerHeight);
      setOpen(keyboardOpen({ editing, height: window.visualViewport?.height ?? window.innerHeight, fullHeight: full }));
    };
    const later = () => setTimeout(check, 60); // focusout: wait for the next field to take the focus
    window.addEventListener('focusin', check); window.addEventListener('focusout', later);
    window.addEventListener('resize', check); window.visualViewport?.addEventListener('resize', check);
    return () => { window.removeEventListener('focusin', check); window.removeEventListener('focusout', later); window.removeEventListener('resize', check); window.visualViewport?.removeEventListener('resize', check); };
  }, []);
  return open;
}

// the link with the PC dropped while the app is open (web-bridge.js: link:offline / link:online): a thin line at
// the top of the screen, in the flow (it never covers the status bar or the header), and a refresh when it is back.
function useLinkDown() {
  const [down, setDown] = useState(false);
  useEffect(() => bridge.on('*', (event) => {
    if (event === 'link:offline') setDown(true);
    if (event === 'link:online') { setDown(false); refreshSoon(); }
  }), []);
  return down;
}

// The phone's frame: the screen (each with its own header) and the tabs at the bottom.
function MobileShell() {
  const t = useT();
  const route = useStore((s) => s.route);
  const View = VIEWS[route.view] ?? ChatView;
  const keyboard = useKeyboard();
  const down = useLinkDown();
  // a conversation (with Orbe, new or not, or directly with an agent) takes the whole screen (with its back
  // arrow); the tabs are on the list.
  const fullChat = route.view === 'chat' || route.view === 'session';
  return (
    <div className="mobile-shell relative isolate flex h-full flex-col">
      <Scene />
      {down ? <div className="bg-warning text-warning-foreground flex shrink-0 items-center justify-center gap-2 px-4 py-1.5 text-caption font-medium" role="status" data-testid="link-down"><WifiOff className="size-3.5" />{t('app.offlineBar')}</div> : null}
      <main className="theme-scene flex min-h-0 min-w-0 flex-1 flex-col">
        <ErrorBoundary key={routeKey(route)} onHome={resetRoute}>
          <Suspense fallback={<Loading />}><View key={routeKey(route)} route={route} /></Suspense>
        </ErrorBoundary>
      </main>
      {fullChat || keyboard ? null : <><NotifyOffer /><MobileTabs /></>}
      <Notices />
      <OrbInfoHost />
    </div>
  );
}

function Shell() {
  const t = useT();
  const route = useStore((s) => s.route);
  const app = useStore((s) => s.app);
  const [drawer, setDrawer] = useState(false);
  const folded = useStore((s) => s.sidebarCollapsed);
  // the shortcuts of the project's actions: God mode's project there, the working folder elsewhere.
  const projects = useStore((s) => s.projects);
  const expertProject = useStore((s) => s.expertProject);
  const shortcutProject = projects.find((p) => p.name === (route.view === 'expert' ? expertProject : app.activeProject?.name)) ?? null;
  useEffect(() => { if (!drawer) return undefined; const esc = (e) => { if (e.key === 'Escape') setDrawer(false); }; window.addEventListener('keydown', esc); return () => window.removeEventListener('keydown', esc); }, [drawer]);
  // the robot thinks while the assistant answers in any conversation (and talks while one streams its answer).
  // a word, not the states themselves: a streamed piece does not redraw the whole window.
  const mood = useStore((s) => (anyChatBusy(s) ? (s.chats.some((c) => c.partial) ? 'talking' : 'thinking') : 'idle'));
  AGENT.orb = app.config.assistantName;
  // the guided tour, once, the first time the app opens after the setup (never on the phone); later from Tutoriales.
  const tour = useStore((s) => s.tour);
  const settingsOpen = useStore((s) => Boolean(s.settings));
  const gamesOpen = useStore((s) => Boolean(s.games));
  useEffect(loadTheRest, []);
  useEffect(() => {
    if (bridge.mobile || getState().app?.config?.ui?.tourDone === true) return undefined;
    const id = setTimeout(startTour, 900);
    return () => clearTimeout(id);
  }, []);
  if (phoneLayout()) return <MobileShell />;
  return (
    <div className="relative isolate flex h-full">
      <Scene />
      {/* folded away (its button next to day / night), the screens take the whole width. */}
      <div className={folded ? 'hidden' : 'hidden md:flex'}><Sidebar mood={mood} /></div>
      {/* Narrow windows: the sidebar is a drawer behind a menu button (phones have their own shell). */}
      {drawer ? <div data-modal="" className="fixed inset-0 z-50 flex md:hidden" onClick={() => setDrawer(false)}><div className="animate-in slide-in-from-left flex h-full shadow-2xl" onClick={(e) => { if (e.target.closest('button')) setTimeout(() => setDrawer(false), 50); }}><Sidebar mood={mood} /></div><div className="flex-1 bg-black/40" /></div> : null}
      <main className="theme-scene flex min-w-0 flex-1 flex-col">
        <div className="relative topbar theme-band app-titlebar wco-pad bg-sidebar flex h-14 shrink-0 items-center gap-2 border-b px-3 md:hidden">
          <button className="hover:bg-accent grid size-9 cursor-pointer place-items-center rounded-lg" onClick={() => setDrawer(true)} aria-label={t('app.menu')}><Menu className="size-5" /></button>
          <Robot size={26} mood={mood} /><span className="min-w-0 flex-1 truncate text-card-title font-medium">{app.config.assistantName}</span>
          <WindowControlsSlot />
        </div>
        <ChatTabs route={route} render={(r) => { const V = VIEWS[r.view] ?? ChatView; return (
          <ErrorBoundary key={routeKey(r)} onHome={resetRoute}>
            <Suspense fallback={<Loading />}><V key={routeKey(r)} route={r} /></Suspense>
          </ErrorBoundary>
        ); }} />
      </main>
      {/* the info pane on the right (a chat, a project). */}
      <OrbInfoHost />
      {/* The floating robot only where there is room for it: never over forms or conversations (it covered the switches of
          Ajustes and took their clicks), and those views leave room at the bottom so nothing stays under it. */}
      {/* a browser linked with an Orb gets the PC's layout, not what only the PC itself does. */}
      {bridge.mobile ? null : <><UpdateCard /><OnceOpened when={settingsOpen} onFail={closeSettingsFailed}><SettingsDialog /></OnceOpened><OnceOpened when={gamesOpen} onFail={closeGamesFailed}><GamesDialog /></OnceOpened><RecoveryNotice /><StoppedDelete /><AutoNotice /></>}
      <Notices />
      {bridge.mobile ? null : <><ActionShortcuts project={shortcutProject} /><CommandPalette /><SelectionToChat /></>}
      <div className="hidden md:contents"><Companion name={app.config.assistantName} base={mood} hidden={app.config.ui?.companion === false || !COMPANION_VIEWS.has(route.view) || bridge.mobile || Boolean(tour)} /></div>
      {tour ? <ErrorBoundary key={tour.key} onFail={closeTourFailed}><Suspense fallback={null}><Tour /></Suspense></ErrorBoundary> : null}
    </div>
  );
}

document.addEventListener('visibilitychange', flushChatStates);

// The linking screen's own «back» (AppLink): true when it took the press.
const linkBack = { current: null };
// after linking, the phone's notifications (off until turned on) are offered, saying what they do. In the
// list of chats, in the flow above the tabs (never over a screen's buttons, as the toast was), until the person answers.
// The Android app updated from an earlier version starts with no choice saved (a new origin): notifications are
// turned back on by themselves when Android already allows them, else offered the same way.
const OFFER_NOTIFY = 'orb.ofrecerAvisos';
const offerNotify = () => { try { localStorage.setItem(OFFER_NOTIFY, '1'); } catch { /* storage unavailable */ } };
function NotifyOffer() {
  const t = useT();
  const view = useStore((s) => s.route.view);
  const [show, setShow] = useState(false);
  useEffect(() => {
    let gone = false;
    (async () => {
      const p = bridge.push;
      if (!p || p.enabled() || !p.supported() || (p.ios() && !p.installed())) return;
      let flag = null; try { flag = localStorage.getItem(OFFER_NOTIFY); } catch { /* storage unavailable */ }
      if (flag !== '1' && p.undecided?.()) {
        if (await p.adopt?.().catch(() => false)) return;
        flag = '1'; offerNotify();
      }
      if (flag === '1' && !gone) setShow(true);
    })();
    return () => { gone = true; };
  }, []);
  if (!show || view !== 'chats') return null;
  const done = () => { try { localStorage.removeItem(OFFER_NOTIFY); } catch { /* storage unavailable */ } setShow(false); };
  const p = bridge.push;
  return (
    <div className="bg-card flex shrink-0 flex-col gap-2 border-t px-4 py-3 text-control" role="region" aria-label={t('app.notifyOfferOk')} data-testid="notify-offer">
      <span>{t(p?.whenClosed?.() === false ? 'app.notifyOfferApp' : 'app.notifyOffer')}</span>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => { p?.decline?.(); done(); }} data-testid="notify-offer-later">{t('app.notifyOfferLater')}</Button>
        <Button size="sm" onClick={async () => { if (await act(p.enable()) !== undefined) { notifyOk(tNow('app.notifyOn')); done(); } }} data-testid="notify-offer-ok">{t('app.notifyOfferOk')}</Button>
      </div>
    </div>
  );
}
function AppRoot() {
  const t = useT();
  const ready = useStore((s) => s.ready);
  const [phase, setPhase] = useState('loading'); // loading | setup | pair | update | offline | core | migration | master | unlock | layout | app | error
  const [error, setError] = useState('');
  const [startError, setStartError] = useState(null); // Tauri: why the engine did not start ({ code, message })
  const [migration, setMigration] = useState(null);
  const [core, setCore] = useState(null);
  const [layout, setLayout] = useState(null);
  const [masterState, setMasterState] = useState(null);
  const [resume, setResume] = useState(null); // a welcome left halfway: { step, plan }
  // The desktop window is born hidden and shown as soon as the splash (a first screen of its own, with no text) has been
  // committed. Rust shows it anyway after a time limit if this never runs. No wait for an animation frame: a hidden page
  // runs none.
  useEffect(() => { bridge.windowReady?.()?.catch(quiet); }, []);
  // The first real screen waits (at most ~300 ms, i18n.js) for the English texts, so an English start never shows Spanish.
  const [textsReady, setTextsReady] = useState(false);
  useEffect(() => { languageReady.then(() => setTextsReady(true)); }, []);
  useEffect(() => {
    let alive = true;
    (async () => {
      // the engine could not look for the workspace: an error to retry, never the welcome.
      let info;
      try { info = await bridge.info(); } catch (e) { setError(String(e?.message ?? e)); return alive && setPhase('error'); }
      setState({ info });
      // a workspace of an earlier install is on this PC: the question comes before the welcome (nothing is adopted in silence)
      if (info.needsSetup && info.previous) return alive && setPhase('previous');
      if (info.needsSetup) return alive && setPhase('setup');
      if (info.needsPairing) return alive && setPhase('pair');
      // this app is older than what the Orb asks for (protocol of the link): update first.
      if (info.needsUpdate) return alive && setPhase('update');
      // the phone cannot reach its PC (off, asleep, another network, Orb closed): a calm screen that keeps trying.
      if (info.offline) return alive && setPhase('offline');
      // The engine may still be starting: retry for a few seconds.
      for (let i = 0; i < 40 && alive; i++) {
        try {
          // this PC only: core gone, the data of 3.7 not updated, the master password (typed, or made once), a
          // welcome left halfway, folders of an earlier Orb to decide about (lib/startup.js).
          const start = await startupPhase((method) => bridge.call(method), { mobile: bridge.mobile });
          if (start.phase !== 'app') {
            if (start.phase === 'core' || start.phase === 'uninstalling' || start.phase === 'stoppedDelete') setCore(start.data);
            else if (start.phase === 'migration') setMigration(start.data);
            else if (start.phase === 'unlock' || start.phase === 'master') setMasterState(start.data);
            else if (start.phase === 'layout') setLayout(start.data);
            else if (start.phase === 'setup') setResume(start.data);
            return alive && setPhase(start.phase);
          }
          // the day's digest travels with the startup data, so its card is in the first paint of the chat list
          await Promise.all([refresh(), prefetchDigest()]);
          // the saved route only if it still exists (lib/phone-nav.js › restoreRoute): the phone opens on its chat
          // list unless it was left in a chat that is still there or on one of its tabs; a broken one is forgotten.
          let saved = null; try { saved = JSON.parse(localStorage.getItem('orb.route') || 'null'); } catch { /* broken: home */ }
          const { sessions, conversations } = getState();
          const route = restoreRoute(saved, { views: Object.keys(VIEWS), phone: phoneLayout(), sessions, conversations });
          setState({ route });
          try { localStorage.setItem('orb.route', JSON.stringify(route)); } catch { /* storage unavailable */ }
          loadOrbInbox(); // the unread badges
          loadKeys(); // the user's shortcuts (core/keybindings.json)
          return setPhase('app');
        } catch (e) {
          // the phone lost its PC while starting: the same calm screen, never «No se pudo iniciar Orb».
          if (bridge.mobile && isOffline(e)) { setState({ info: { ...getState().info, offline: true } }); return alive && setPhase('offline'); }
          setError(String(e?.message ?? e)); await new Promise((r) => setTimeout(r, 250));
        }
      }
      if (bridge.retryStart) { const again = await bridge.info().catch(() => null); if (again?.startError) { setStartError(again.startError); setError(again.startError.message); } }
      if (alive) setPhase('error');
    })();
    return () => { alive = false; };
  }, []);
  // F5 reloads Orb's window on the PC, on every screen (the engine goes on; unsent messages come back).
  useEffect(() => {
    if (!bridge.desktop) return undefined;
    const key = (e) => { if (isReloadKey(e)) { e.preventDefault(); reloadOrb(getState().route); } };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);
  // Ctrl+J: a terminal in the folder on screen (also from the menu Ver → Abrir terminal).
  useEffect(() => {
    if (phase !== 'app' || !bridge.openTerminal) return undefined;
    // The key itself is read by the desktop bridge (tauri-bridge.js), which fires ui:terminal: listening here too opened
    // two terminals per press.
    return bridge.on('ui:terminal', () => openTerminal());
  }, [phase]);
  // the agents' browser, from its little window: an element pointed at opens its chat (its message box
  // gets it) and a recording is said once saved. This PC's window only.
  useEffect(() => {
    if (phase !== 'app' || bridge.mobile) return undefined;
    const offPoint = listenPoints(bridge, (id) => go({ view: 'session', id }));
    const offRec = bridge.on('browser:recorded', () => notifyOk(tNow('session.recordingSaved')));
    return () => { offPoint(); offRec(); };
  }, [phase]);
  // Orb's lock screen (decision 20): Windows locked, the PC asleep, «Bloquear» or the minutes of Ajustes › Datos
  // without use (lib/idle-lock.js). The engine says so with 'master:locked' { screen: true }; the screen comes back,
  // without reloading, once the password is typed (the agents never stopped).
  useEffect(() => {
    if (bridge.mobile || !bridge.on) return undefined;
    return bridge.on('master:locked', (p) => {
      if (!p?.screen) return;
      pauseAll(); // the music stops with the lock and does not come back by itself (lib/music.js)
      dropUnlock();
      setMasterState((s) => ({ ...(s ?? {}), exists: true, locked: false, lost: false, screenLocked: true }));
      setPhase((now) => (now === 'app' ? 'unlock' : now));
    });
  }, []);
  // the background music (Windows): remembered as on, it comes back with the first click (lib/music.js).
  useEffect(() => (phase === 'app' ? startMusic() : undefined), [phase]);
  useEffect(() => {
    if (phase !== 'app' || bridge.mobile) return undefined;
    return watchIdle({ minutes: () => lockMinutesOf(getState().app?.config), onIdle: () => { call('master.lock', { reason: 'idle' }).catch((e) => notifyError(e)); } });
  }, [phase]);
  useEffect(() => { const off = () => setPhase('pair'); window.addEventListener('orb:unpaired', off); return () => window.removeEventListener('orb:unpaired', off); }, []);
  // Android's back button or gesture, and a phone browser's back: inside the app (lib/phone-nav.js › backStep).
  const phaseRef = useRef(phase); phaseRef.current = phase;
  useEffect(() => {
    if (!bridge.mobile) return undefined;
    let lastExit = 0;
    const back = () => {
      const overlay = document.querySelector(OVERLAYS);
      // linking the app has steps of its own (the password back to scanning, «Enlazar sin cámara» closed).
      if (phaseRef.current !== 'app' && !overlay && linkBack.current?.()) return 'stay';
      const step = phaseRef.current === 'app' ? goBack({ overlay: Boolean(overlay) }) : overlay ? { close: true } : { exit: true };
      if (step?.close) { (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); return 'stay'; }
      if (!step?.exit) return 'stay';
      // The first screen: twice within 2 s leaves (the app goes to the background; a browser goes back).
      if (Date.now() - lastExit < 2000) return 'exit';
      lastExit = Date.now();
      notify({ body: tNow('app.backExit') }, { ms: 2000, record: false, always: true });
      return 'stay';
    };
    if (bridge.onBack) return bridge.onBack(() => { if (back() === 'exit') bridge.minimize?.(); });
    // A phone's browser: one entry of its history stands for «inside Orb»; going back from it runs the same steps.
    if (!phoneLayout()) return undefined;
    history.pushState({ orb: 'back' }, '');
    const pop = () => { if (back() === 'exit') history.back(); else history.pushState({ orb: 'back' }, ''); };
    window.addEventListener('popstate', pop);
    return () => window.removeEventListener('popstate', pop);
  }, []);
  // the Android app: something shared from another app («Compartir con Orb») opens the chat, which takes it.
  useEffect(() => {
    if (phase !== 'app' || !bridge.takeShared) return undefined;
    const open = () => { if (getState().route?.view !== 'chat') go({ view: 'chat' }); };
    if (bridge.hasShared?.()) open();
    window.addEventListener('orb:shared', open);
    return () => window.removeEventListener('orb:shared', open);
  }, [phase]);
  // Screens without a top bar of their own (welcome, loading, error): a strip at the top still moves the window (the
  // PC's only: on a phone it would only take the taps at the top of the screen).
  // The wordmark sits in it, on the PC and on a phone (it is the product's logo: the assistant's own name does not change it).
  const strip = <StartStrip />;
  useEngineEvents(phase);
  // the main screen's first frame, marked for scripts/medir.mjs (the same mark under every app, read whenever the
  // measurement reaches the page).
  useEffect(() => {
    if (phase !== 'app' || !ready) return;
    try { if (!performance.getEntriesByName('orb:ready').length) requestAnimationFrame(() => performance.mark('orb:ready')); } catch { /* no performance API */ }
  }, [phase, ready]);
  // the loading screen: while the engine answers, while the texts load and while the main screen waits for its data
  if (phase === 'loading' || !textsReady || (phase === 'app' && !ready)) return <Splash />;
  // whichever the answer, the app now has a workspace: the start goes on as for any start (the welcome included, after «Empezar de cero»)
  if (phase === 'previous') return <>{strip}<Suspense fallback={<Splash />}><PreviousQuestion previous={getState().info?.previous} onAnswered={() => window.location.reload()} /></Suspense></>;
  if (phase === 'setup') return <>{strip}<Suspense fallback={<Splash />}><Setup resume={resume} onDone={async (route) => { await refresh(); setPhase('app'); if (route) go(route); }} /></Suspense></>;
  if (phase === 'pair' && bridge.link) return <>{strip}<AppLink /></>;
  // a browser opened from the QR: the master password before linking.
  if (phase === 'pair' && getState().info?.pairLink && bridge.pairPending) return <>{strip}<BrowserPair /></>;
  if (phase === 'pair') return (
    <div className="brand-sky flex h-full overflow-y-auto p-6 pt-20 text-center">
      {strip}
      <div className="bg-card/95 m-auto grid w-full max-w-sm gap-3 rounded-3xl p-7 shadow-2xl">
        <div className="-mt-16 flex justify-center"><Robot size={110} mood="idle" /></div>
        <h1 className="text-xl">{t('app.pairTitle')}</h1>
        <p className="text-muted-foreground text-sm">{t('app.pairBody1')}<b>{t('app.pairBodyPath')}</b>{t('app.pairBody2')}</p>
        {getState().info?.pairError ? <p className="text-destructive text-sm" role="alert">{getState().info.pairError}</p> : null}
        <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-xs"><Smartphone className="size-3.5" />{t('app.pairPrivate')}</p>
      </div>
    </div>
  );
  if (phase === 'update') return <>{strip}<UpdateNeeded info={getState().info} /></>;
  if (phase === 'offline') return <>{strip}<PcOffline info={getState().info} onRelink={() => setPhase('pair')} /></>;
  if (phase === 'stoppedDelete') return <>{strip}<StoppedDelete pending={core} /></>;
  if (phase === 'uninstalling') return <>{strip}<FinishUninstall code={core?.code} /></>;
  if (phase === 'core') return <>{strip}<Suspense fallback={<Splash />}><CoreMissing state={core} /></Suspense></>;
  if (phase === 'master') return <>{strip}<MasterCreate upgrade={Boolean(masterState?.upgraded)} onDone={() => location.reload()} /></>;
  if (phase === 'unlock') return <><StartStrip above /><MasterLocked state={masterState} onDone={() => { if (masterState?.screenLocked && getState().ready) { setPhase('app'); refreshSoon(); } else location.reload(); }} /></>;
  if (phase === 'layout') return <>{strip}<Suspense fallback={<Splash />}><LayoutReview plan={layout} onDone={() => location.reload()} /></Suspense></>;
  if (phase === 'migration') return <>{strip}<MigrationFailed state={migration} /></>;
  // on the phone, a way out: try again, or link with another PC.
  if (phase === 'error') return <>{strip}<StartError error={error} startError={startError} onRelink={() => setPhase('pair')} /></>;
  if (phase !== 'app') return <Splash />;
  // a tapped notification opens its chat (lib/notes.js).
  return bridge.mobile ? <><NoteOpener /><Shell /></> : <Shell />;
}

// What counts as «something open over the screen» for back: a dialog or sheet, the menu ☰, a menu or a list.
const OVERLAYS = '[data-slot="dialog-content"], [data-slot="drawer-content"], [data-slot="menu-content"], [data-slot="select-content"], [role="dialog"]';

// the phone cannot reach its PC. It keeps trying (3 s, 6 s, 12 s… up to 30 s, and at once when the phone comes back
// to the app or to a network) and opens Orb as soon as the PC answers.
// One loop of tries (lib/net.js › retryLoop): never two at once, none while the app is hidden.
// «Vincular con otro PC» forgets this phone's keys for its PC: asked first (with the PC off, linking again
// needs it on). → whether it was done.
async function relinkPhone(name) {
  if (!bridge.unlink) return false;
  if (!await confirm(tNow('app.relinkTitle'), tNow(name ? 'app.relinkBodyNamed' : 'app.relinkBody', { name }), { ok: tNow('app.offlineRelink'), danger: true })) return false;
  await bridge.unlink();
  return true;
}
function PcOffline({ info, onRelink }) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [wait, setWait] = useState(null); // seconds to the next try
  // the PC answers but needs attention (its data could not be updated): said so, still retrying.
  const [attention, setAttention] = useState(info?.attention ?? null);
  const loop = useRef(null);
  useEffect(() => {
    const l = retryLoop({
      attempt: async () => { const r = await bridge.info(); if (r.offline) { setAttention(r.attention ?? null); return false; } location.reload(); return true; },
      onWait: (s, b) => { setWait(s); setBusy(b); },
      hidden: () => document.visibilityState === 'hidden'
    });
    loop.current = l;
    l.now();
    const seen = () => { if (document.visibilityState === 'visible') l.now({ reset: true }); else l.pause(); };
    const online = () => l.now({ reset: true });
    document.addEventListener('visibilitychange', seen); window.addEventListener('online', online);
    return () => { l.stop(); document.removeEventListener('visibilitychange', seen); window.removeEventListener('online', online); };
  }, []);
  const relink = async () => { if (await relinkPhone(info?.pcName)) { loop.current.stop(); onRelink(); } };
  return (
    <div className="brand-sky flex h-full overflow-y-auto p-6 pt-20" data-testid="pc-offline" data-attention={attention ?? undefined}>
      <div className="bg-card/95 m-auto grid w-full max-w-sm gap-3 rounded-3xl p-7 text-center shadow-2xl">
        <div className="-mt-16 flex justify-center"><Robot size={110} mood={busy ? 'thinking' : 'sleeping'} /></div>
        {attention ? (
          <>
            <h1 className="text-xl">{info?.pcName ? t('app.pcAttentionTitleNamed', { name: info.pcName }) : t('app.pcAttentionTitle')}</h1>
            <p className="text-muted-foreground text-sm" data-testid="pc-attention">{t('app.pcAttentionBody')}</p>
          </>
        ) : (
          <>
            <h1 className="text-xl">{info?.pcName ? t('app.offlineTitleNamed', { name: info.pcName }) : t('app.offlineTitle')}</h1>
            <p className="text-muted-foreground text-sm">{t('app.offlineBody')}</p>
          </>
        )}
        {/* the Android app: a PC still on Orb 3.8.0 refuses it (another origin) and looks just like one turned off. */}
        {window.__orbHost?.app && !attention ? <p className="text-muted-foreground text-sm" data-testid="pc-offline-old">{t('app.offlineOldPc')}</p> : null}
        {info?.seenAt ? <p className="text-muted-foreground text-xs">{t('app.offlineSeen', { when: ago(info.seenAt) })}</p> : null}
        <Button size="lg" disabled={busy} onClick={() => loop.current?.now({ reset: true })} data-testid="pc-offline-retry">{busy ? <Spinner /> : <RotateCw />}{t('app.offlineRetry')}</Button>
        <p className="text-muted-foreground min-h-4 text-xs" aria-live="polite">{wait ? t('app.offlineNext', { s: wait }) : ''}</p>
        {bridge.unlink ? <Button variant="ghost" size="sm" onClick={relink} data-testid="pc-offline-relink"><Link2 />{t('app.offlineRelink')}</Button> : null}
      </div>
    </div>
  );
}

// «No se pudo iniciar Orb»: the engine did not start (main.jsx › Root, phase 'error'). On the phone, a way out: try again, or link with another PC.
function StartError({ error, startError, onRelink }) {
  const t = useT();
  return (
    <StartNotice testid="app-error" icon={startError?.code === 'secretUnreadable' ? KeyRound : TriangleAlert} title={t('app.errorTitle')}
      footer={(
        <>
          {bridge.mobile && bridge.unlink ? <Button variant="ghost" onClick={async () => { if (await relinkPhone(getState().info?.pcName)) onRelink(); }} data-testid="app-error-relink"><Link2 />{t('app.offlineRelink')}</Button> : null}
          {/* after sealed keys that do not open, the engine may also start with a new key (asked first). */}
          {bridge.retryStart && startError?.code === 'secretUnreadable' ? <Button variant="outline" data-testid="app-error-new-secret" onClick={async () => {
            if (!(await askNewSecret(startError))) return;
            await bridge.retryStart({ newSecret: true }).catch(quiet); location.reload();
          }}><KeyRound />{t('app.newSecretOk')}</Button> : null}
          {/* on the phone, a way out: try again, or link with another PC; on the PC, start the engine again. */}
          {bridge.mobile ? <Button onClick={() => location.reload()} data-testid="app-error-retry"><RotateCw />{t('app.offlineRetry')}</Button> : null}
          {bridge.retryStart ? <Button onClick={() => bridge.retryStart().catch(quiet).finally(() => location.reload())} data-testid="app-error-retry"><RotateCw />{t('app.offlineRetry')}</Button> : null}
        </>
      )}>
      <p className={`${startText} break-words`}>{error}</p>
      {/* the engine did not start here: the hint must not say that Orb keeps working underneath (that one is the crash card's) */}
      {bridge.desktop ? <p className={startHint}>{t('app.crashHint')}</p> : null}
    </StartNotice>
  );
}

// Start-up notices preview, only for the e2e tour (test/explora.e2e.mjs, ORB_EXPLORA_START=1): it pictures the cards that
// cannot be provoked, with sample data and without the engine. Only whoever drives the page over CDP can set
// window.__ORB_START_PREVIEW__ (an init script); the value only picks among this fixed list and is never evaluated or
// used as HTML. The cards sit inside an `inert` box: nothing in them can be focused or pressed.
const START_PREVIEWS = new Set(['core', 'core-sin', 'core-danada', 'core-confirma', 'migra', 'migra-act', 'error', 'clave', 'falla', 'falla-red', 'actualiza']);
const previewName = () => { const v = window.__ORB_START_PREVIEW__; return typeof v === 'string' && START_PREVIEWS.has(v) ? v : null; };
// A static drawing of the sidebar for the preview only: the real one reads the engine's state and cannot mount without it.
function PreviewSidebar() {
  const t = useT();
  const places = [[ClipboardCheck, 'nav.tasks'], [FolderGit2, 'nav.projects'], [CalendarSync, 'nav.schedules'], [Presentation, 'nav.board']];
  return (
    <aside className="bg-sidebar hidden h-full w-[340px] shrink-0 flex-col border-r md:flex" aria-hidden="true" inert data-testid="start-preview-sidebar">
      <div className="flex h-14 shrink-0 items-center px-4">
        <Wordmark />
      </div>
      <div className="px-3 pb-2">
        <div className="bg-muted text-muted-foreground flex h-[var(--ctl)] items-center gap-2 rounded-ctl px-3 text-control opacity-70"><Search className="size-4" />{t('orbchats.search')}</div>
      </div>
      <nav className="grid grid-cols-[repeat(4,minmax(0,1fr))] gap-x-[3px] px-2 pb-1.5">
        {places.map(([Icon, label]) => (
          <div key={label} className="text-muted-foreground flex min-w-0 flex-col items-center gap-[3px] pt-[7px] pb-1.5 text-caption leading-[1.45]"><Icon className="size-5" /><span className="max-w-full truncate">{t(label)}</span></div>
        ))}
      </nav>
      <div className="flex flex-col gap-1 px-3 pt-2">
        {[72, 58, 66].map((w) => (
          <div key={w} className="flex items-center gap-3 px-1 py-2"><span className="bg-muted size-9 shrink-0 rounded-full" /><span className="flex flex-1 flex-col gap-1.5"><span className="bg-muted h-2.5 rounded" style={{ width: `${w}%` }} /><span className="bg-muted/60 h-2 w-[45%] rounded" /></span></div>
        ))}
      </div>
    </aside>
  );
}
// A screen that fails or cannot load happens inside the app: the card sits in the content area, the sidebar still on view.
function InArea({ children }) {
  return (
    <div className="flex h-full">
      <PreviewSidebar />
      <main className="flex min-w-0 flex-1 flex-col">{children}</main>
    </div>
  );
}
function StartPreview({ name }) {
  const t = useT();
  const [data, setData] = useState(null);
  useEffect(() => {
    let alive = true;
    import('@/lib/start-preview.js').then((m) => { if (alive) setData(m.PREVIEW[name] ?? null); });
    return () => { alive = false; };
  }, [name]);
  // The small dialogs of the mock-up open over their card; their answer is ignored (they call nothing).
  useEffect(() => {
    if (data?.confirm) confirm(t('data.core.fresh'), t('data.core.freshConfirm'), { ok: t('data.core.fresh'), danger: true, tone: 'primary', noClose: true });
    if (data?.dialog) askNewSecret(data.startError);
  }, [data]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  return (
    <>
      {/* the full-window cards wear the logo strip like the real screens; the tag sits at the right so it does not cover it or the sidebar's */}
      {data.card === 'crash' || data.card === 'offline' ? null : <StartStrip />}
      <div className="bg-foreground text-background fixed top-0 right-3 z-[60] rounded-b-md px-2 py-0.5 text-micro" data-testid="start-preview-tag">Vista previa — datos de ejemplo</div>
      <div inert className="flex h-full flex-col" data-testid="start-preview" data-preview={name}>
        {data.card === 'core' ? <Suspense fallback={null}><CoreMissing state={data.state} /></Suspense>
          : data.card === 'migration' ? <MigrationFailed state={data.state} preview={{ update: data.update }} />
            : data.card === 'error' ? <StartError error={data.error} startError={data.startError} onRelink={() => {}} />
              : data.card === 'crash' ? <InArea><CrashCard onHome={() => {}} /></InArea>
                : data.card === 'offline' ? <InArea><OfflineCard onRetry={() => {}} /></InArea>
                  : <UpdateNeeded info={data.info} />}
      </div>
    </>
  );
}
function Root() {
  const name = previewName();
  return name ? <StartPreview name={name} /> : <AppRoot />;
}

// the data of Orb 3.7 could not be updated (src/domain/data/legacy/migrate-38.mjs): what to do, where the copy is («Abrir
// carpeta»), «Reintentar», a new version of Orb (the way out when the cause is Orb's own) and the reason under «Detalles».
function MigrationFailed({ state, preview = null }) {
  const t = useT();
  const [s, setS] = useState(state);
  const [busy, setBusy] = useState(false);
  const live = useUpdate(!preview); // a preview (the e2e tour's) never asks the updater
  const v = migrationView(s, preview ? preview.update : live);
  const u = v.update;
  const retry = async () => {
    setBusy(true);
    try { const r = await bridge.call('app.migrationRetry'); if (r?.failed) setS(r); else location.reload(); }
    catch (e) { setS({ ...s, reason: String(e?.message ?? e) }); }
    finally { setBusy(false); }
  };
  const footer = (
    <>
      {v.folder && bridge.openPath ? <Button variant="ghost" onClick={() => act(bridge.openPath(v.folder))}><FolderOpen />{t('data.migration38.openFolder')}</Button> : null}
      {u?.action === 'check' ? <Button variant="outline" disabled={u.busy} onClick={updateActions.check} data-testid="migration-update">{u.busy ? <Spinner /> : <RefreshCw />}{t('data.migration38.checkUpdate')}</Button> : null}
      {u?.action === 'update' ? <Button variant="outline" onClick={() => updateActions.update({ portable: u.portable })} data-testid="migration-update"><Download />{t(u.portable ? 'update.download' : 'update.update')} {u.version}</Button> : null}
      {/* while the download runs the same button stays in place, off, so the card does not jump (it starts nothing new) */}
      {u?.percent != null ? <Button variant="outline" disabled data-testid="migration-update"><Download />{t(u.portable ? 'update.download' : 'update.update')} {u.version}</Button> : null}
      {u?.action === 'restart' ? <Button variant="outline" onClick={updateActions.restart} data-testid="migration-update"><RotateCw />{t('update.restart')}</Button> : null}
      <Button disabled={busy} onClick={retry} data-testid="migration-retry"><BusyLabel busy={busy} spinner={<Spinner className="border-primary-foreground/40 border-t-primary-foreground" />}>{t('data.migration38.retry')}</BusyLabel></Button>
    </>
  );
  return (
    <StartNotice testid="migration-failed" icon={Database} mood={busy ? 'thinking' : 'worried'} title={t('data.migration38.title')} footer={footer}
      details={<StartDetails>{t('data.migration38.reason', { reason: s.reason })}</StartDetails>}>
      <p className={startText}>{t(v.body)}</p>
      {u?.percent != null ? null : <p className={startText} role="alert">{t('data.migration38.help')}</p>}
      <StartPath icon={Folder} text={t(s.backup ? 'data.migration38.backup' : 'data.migration38.noBackup', { path: '{path}' })} path={s.backup ?? s.data} />
      {u?.percent != null ? <><StartProgress percent={u.percent} /><p className={startText}>{t('update.downloading', { percent: u.percent })}</p></> : null}
      {u?.none ? <p className={startText}>{t('data.migration38.noUpdate')}</p> : null}
    </StartNotice>
  );
}

// the PC's master password, the second step of linking (the app after scanning, a browser opened from the QR). It
// never leaves the phone (src/shared/mobile-crypto.mjs › linkDevice proves it is known) and is never kept. fp: the PC's
// fingerprint, to compare with the PC's screen (with a typed short code it must be confirmed first: confirmFp).
function PairPassword({ name, fp = null, confirmFp = false, busy, error, onSubmit, onBack = null }) {
  const t = useT();
  const [password, setPassword] = useState('');
  const [sure, setSure] = useState(!confirmFp);
  const field = useMemo(() => `p${Math.random().toString(36).slice(2)}`, []); // no saved password offered for this address
  return (
    <form className="grid gap-3 text-left" onSubmit={(e) => { e.preventDefault(); if (password && sure) onSubmit(password); }} data-testid="pair-password" autoComplete="off">
      <h1 className="text-center text-xl">{name ? t('app.linkPassTitleNamed', { name }) : t('app.linkPassTitle')}</h1>
      {fp ? (
        <div className="bg-muted/60 grid gap-1 rounded-xl px-3 py-2 text-center" data-testid="pair-fp">
          <span className="font-mono text-sm font-medium tracking-wide break-words">{t('app.linkFp', { fp })}</span>
          <span className="text-muted-foreground text-xs">{t('app.linkFpCheck')}</span>
          {confirmFp ? <label className="flex cursor-pointer items-center justify-center gap-2 text-control"><Checkbox checked={sure} onCheckedChange={(c) => setSure(c === true)} data-testid="pair-fp-ok" />{t('app.linkFpConfirm')}</label> : null}
        </div>
      ) : null}
      <p className="text-muted-foreground text-center text-sm">{t('app.linkPassBody')}</p>
      <Input type="password" name={field} autoComplete="off" autoFocus={!confirmFp} disabled={!sure} aria-label={t('app.linkPassLabel')} placeholder={t('app.linkPassLabel')} value={password} onChange={(e) => setPassword(e.target.value)} enterKeyHint="go" data-testid="pair-password-input" />
      <FieldError className="text-center text-sm">{error}</FieldError>
      <Button type="submit" size="lg" disabled={busy || !password || !sure}>{busy ? <Spinner /> : <KeyRound />}{t('app.linkPassGo')}</Button>
      {onBack ? <Button type="button" variant="ghost" size="sm" onClick={onBack}><ArrowLeft />{t('app.linkBack')}</Button> : null}
    </form>
  );
}

function BrowserPair() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(getState().info?.pairError ?? '');
  const [gone, setGone] = useState(false);
  const link = getState().info?.pairLink;
  const submit = async (password) => {
    setBusy(true); setError('');
    try { await bridge.pairPending(password); offerNotify(); location.reload(); }
    catch (e) { setError(String(e?.message ?? e)); if (e?.reason === 'newCode' || e?.status === 426) setGone(true); }
    finally { setBusy(false); }
  };
  return (
    <div className="brand-sky flex h-full overflow-y-auto p-6 pt-20" data-testid="browser-pair">
      <div className="bg-card/95 m-auto grid w-full max-w-sm gap-3 rounded-3xl p-7 shadow-2xl">
        <div className="-mt-16 flex justify-center"><Robot size={110} mood={busy ? 'thinking' : 'idle'} /></div>
        {/* never the master password in a page that came without encryption (plain http on the Wi-Fi). */}
        {link?.insecure ? <p className="text-destructive text-center text-sm" role="alert" data-testid="pair-http">{t('app.linkHttp')}</p>
          : gone ? <p className="text-destructive text-center text-sm" role="alert">{error}</p> : <PairPassword name={link?.name} fp={link?.fp} busy={busy} error={error} onSubmit={submit} />}
        <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-xs"><Smartphone className="size-3.5" />{t('app.pairPrivate')}</p>
      </div>
    </div>
  );
}

// the Android app: link it with an Orb by scanning its QR (Ajustes › Móvil), or by hand when the camera cannot.
// then the PC's master password.
function AppLink() {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(getState().info?.pairError ?? '');
  const [manual, setManual] = useState(false);
  const [form, setForm] = useState({ text: '', code: '', address: '' });
  const [link, setLink] = useState(null); // { input, name, fp, short }: read, waiting for the password
  const run = async (get) => {
    setBusy(true); setError('');
    try { const input = await get(); if (input == null) return; const p = await bridge.checkLink(input); setLink({ input, name: p?.name ?? null, fp: p?.fp ?? null, short: Boolean(p?.short) }); }
    catch (e) { setError(String(e?.message ?? e)); }
    finally { setBusy(false); }
  };
  const pair = async (password) => {
    setBusy(true); setError('');
    try { await bridge.link(link.input, { password }); offerNotify(); location.reload(); }
    catch (e) { setError(String(e?.message ?? e)); if (e?.reason === 'newCode' || e?.status === 426) setLink(null); }
    finally { setBusy(false); }
  };
  const field = (k) => ({ value: form[k], onChange: (e) => setForm({ ...form, [k]: e.target.value }) });
  useEffect(() => {
    linkBack.current = () => { if (link) { setLink(null); setError(''); return true; } if (manual) { setManual(false); return true; } return false; };
    return () => { linkBack.current = null; };
  }, [link, manual]);
  if (link) return (
    <div className="brand-sky flex h-full overflow-y-auto p-6 pt-20" data-testid="app-link">
      <div className="bg-card/95 m-auto grid w-full max-w-sm gap-3 rounded-3xl p-7 shadow-2xl">
        <div className="-mt-16 flex justify-center"><Robot size={110} mood={busy ? 'thinking' : 'idle'} /></div>
        <PairPassword key={link.fp ?? ''} name={link.name} fp={link.fp} confirmFp={link.short} busy={busy} error={error} onSubmit={pair} onBack={() => { setLink(null); setError(''); }} />
      </div>
    </div>
  );
  return (
    <div className="brand-sky flex h-full overflow-y-auto p-6 pt-20 text-center" data-testid="app-link">
      <div className="bg-card/95 m-auto grid w-full max-w-sm gap-3 rounded-3xl p-7 shadow-2xl">
        <div className="-mt-16 flex justify-center"><Robot size={110} mood={busy ? 'thinking' : 'idle'} /></div>
        <h1 className="text-xl">{t('app.linkTitle')}</h1>
        <p className="text-muted-foreground text-sm">{t('app.linkBody')}</p>
        <Button size="lg" disabled={busy} onClick={() => run(() => bridge.scanLink())} data-testid="app-link-scan">{busy ? <Spinner /> : <ScanLine />}{t('app.linkScan')}</Button>
        {manual ? (
          <form className="grid gap-2 text-left" onSubmit={(e) => { e.preventDefault(); run(() => (form.text.trim() ? form.text : { code: form.code, address: form.address })); }}>
            <Textarea rows={2} placeholder={t('app.linkPastePh')} aria-label={t('app.linkPaste')} {...field('text')} />
            <p className="text-muted-foreground text-center text-xs">{t('app.linkOr')}</p>
            <Input placeholder={t('app.linkCodePh')} aria-label={t('app.linkCode')} autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="off" {...field('code')} />
            <Input placeholder={t('app.linkAddressPh')} aria-label={t('app.linkAddress')} inputMode="url" autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="go" {...field('address')} />
            <Button type="submit" variant="outline" disabled={busy}><Link2 />{t('app.linkGo')}</Button>
          </form>
        ) : <Button variant="ghost" size="sm" onClick={() => setManual(true)} data-testid="app-link-manual">{t('app.linkManual')}</Button>}
        {error ? <p className="text-destructive text-sm" role="alert">{error}</p> : null}
        <p className="text-muted-foreground flex items-center justify-center gap-1.5 text-xs"><Smartphone className="size-3.5" />{t('app.pairPrivate')}</p>
      </div>
    </div>
  );
}

// Where the notices sit on the PC, worked out from what is on screen: bottom right of the content column (left of an open side
// panel) and, when a text box is there, over it and the row above it («Compactar»), never over its send button.
// Without a box they sit in the page's bottom padding, which a list leaves free once it is scrolled to its end.
// Over the whiteboard they clear its status bar and zoom controls; with a dialog open they stay outside its box (beside it,
// under it or above it, wherever the notice's real height fits) and only as a last resort sit in the window's corner.
const TOAST_GAP = 24;
const TOAST_W = 356;
const TOAST_H = 56;
// a notice with a title, a description and a button
const TOAST_TALL = 140;
function useToastInsets() {
  const [ins, setIns] = useState({ bottom: TOAST_GAP, right: TOAST_GAP });
  useEffect(() => {
    // a phone keeps its notices at the top: nothing to measure there
    if (phoneLayout()) return undefined;
    let frame = 0;
    const seen = new Set();
    const resizes = new ResizeObserver(() => schedule());
    const BOARD_BAR = '[data-testid="whiteboard-status"], .zoom-actions, .layer-ui__wrapper__footer-left';
    // the notice itself is watched too: a long text makes it taller than the guess, and the gap beside a dialog depends on it
    const WATCHED = `.composer-dock, [data-testid="chat-panel"], [data-slot="dialog-content"], [data-sonner-toast], ${BOARD_BAR}`;
    const measure = () => {
      frame = 0;
      // a box or panel that left the page is let go, or the observer would keep its whole view alive
      for (const el of seen) if (!el.isConnected) { resizes.unobserve(el); seen.delete(el); }
      // boxes and panels come and go with the views: watch each as it appears, and its size from then on
      for (const el of document.querySelectorAll(WATCHED)) if (!seen.has(el)) { seen.add(el); resizes.observe(el); }
      const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 ? r : null; };
      // with two conversations side by side the one nearest the right edge is where the notice lands
      const docks = [...document.querySelectorAll('.composer-dock')].map(shown).filter(Boolean).sort((a, b) => b.right - a.right);
      const panel = [...document.querySelectorAll('[data-testid="chat-panel"][data-state="open"]')].map(shown).find(Boolean);
      const bars = [...document.querySelectorAll(BOARD_BAR)].map(shown).filter(Boolean);
      const barTop = bars.length ? Math.min(...bars.map((r) => r.top)) : null;
      // the newest dialog is the last one in the page
      const dialog = [...document.querySelectorAll('[data-slot="dialog-content"]')].map(shown).filter(Boolean).pop();
      let next = {
        bottom: docks[0] ? Math.max(TOAST_GAP, Math.round(innerHeight - docks[0].top + 8)) : barTop != null ? Math.max(TOAST_GAP, Math.round(innerHeight - barTop + 8)) : TOAST_GAP,
        right: panel && panel.left < innerWidth ? Math.round(innerWidth - panel.left + TOAST_GAP) : TOAST_GAP
      };
      if (dialog) {
        const below = innerHeight - dialog.bottom;
        const edge = Math.max(TOAST_GAP, Math.round(innerWidth - dialog.right));
        if (innerWidth - dialog.right >= TOAST_W + 2 * TOAST_GAP) next = { bottom: TOAST_GAP, right: TOAST_GAP };
        else {
          const toastH = [...document.querySelectorAll('[data-sonner-toast]')].map(shown).find(Boolean)?.height ?? TOAST_H;
          if (below >= toastH + 8) next = { bottom: Math.max(4, Math.floor((below - toastH) / 2)), right: edge };
          else if (dialog.top >= toastH + 8) next = { bottom: Math.round(innerHeight - dialog.top + 8), right: edge };
          // nowhere outside the box: the window's corner, so the notice never sits inside the dialog's own area higher up
          else next = { bottom: 4, right: 4 };
        }
      }
      // no room for a tall notice at the right of the dialog, below it or above it: those wait until it closes
      holdNotices(Boolean(dialog) && innerWidth - dialog.right < TOAST_W + 2 * TOAST_GAP && innerHeight - dialog.bottom < TOAST_TALL + 8 && dialog.top < TOAST_TALL + 8);
      setIns((old) => (old.bottom === next.bottom && old.right === next.right ? old : next));
    };
    function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
    // Only a box or a panel coming or going moves the notices (their size is the ResizeObserver's): an agent writing its
    // answer changes the page many times a second and must not cost a measure each time.
    const touches = (nodes) => { for (const n of nodes) if (n.nodeType === 1 && (n.matches(WATCHED) || n.querySelector(WATCHED))) return true; return false; };
    const mutations = new MutationObserver((list) => { if (list.some((m) => touches(m.addedNodes) || touches(m.removedNodes))) schedule(); });
    mutations.observe(document.body, { childList: true, subtree: true });
    addEventListener('resize', schedule);
    schedule();
    return () => { cancelAnimationFrame(frame); mutations.disconnect(); resizes.disconnect(); removeEventListener('resize', schedule); };
  }, []);
  return ins;
}

// the notifications follow the app's day / night (not the system's): more of them now that the notices pass by here.
function ThemedToaster() {
  const insets = useToastInsets();
  const [dark, setDark] = useState(() => document.documentElement.classList.contains('dark'));
  useEffect(() => {
    const obs = new MutationObserver(() => setDark(document.documentElement.classList.contains('dark')));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    return () => obs.disconnect();
  }, []);
  // On the PC they sit at the bottom right (useToastInsets), clear of the top bar's and the filters' controls
  // (the robot of the Orb theme keeps its own corner lower down); drawn as the mock-up's .pop (themes/pieces.css › .orb-toast),
  // the tone shown by its icon. One on screen at a time (the newest); the others are under the bell of the top bar.
  // On a phone they stay at the top, below the status bar as well (edge to edge, the page starts under it).
  const phone = phoneLayout();
  return <Toaster position={phone ? 'top-center' : 'bottom-right'} offset={phone ? 72 : insets} mobileOffset={{ top: 'calc(env(safe-area-inset-top, 0px) + 64px)' }} visibleToasts={1} theme={dark ? 'dark' : 'light'} closeButton toastOptions={{ className: 'font-sans orb-toast' }} />;
}

applyTheme();
if (window.orb?.windowControls) document.documentElement.classList.add('has-win-controls');
// The animated backdrop pauses while the window is in the background or hidden (themes.css: html.window-idle).
const idle = () => document.documentElement.classList.toggle('window-idle', document.hidden || !document.hasFocus());
window.addEventListener('blur', idle); window.addEventListener('focus', idle); document.addEventListener('visibilitychange', idle);
idle(); // a window that opens behind another one starts paused
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <TooltipProvider delayDuration={300} skipDelayDuration={600} disableHoverableContent>
      <ErrorBoundary onHome={() => { resetRoute(); location.reload(); }}><Root /></ErrorBoundary>
      <DialogHost />
      <ImagePreviewHost />
      <WindowControls />
      <ThemedToaster />
    </TooltipProvider>
  </StrictMode>
);
