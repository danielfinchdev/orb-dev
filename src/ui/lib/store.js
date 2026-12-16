// App state shared by every view: what the engine knows (assistant, projects, tasks, conversations) plus the current
// route. The state container itself is state.js; engine events trigger a debounced refresh.
import { notifyError, notifyOk } from './notify.js';
import { bumpNav, navTicket, stillHere } from './nav.js';
import { cleanRoute, backStep } from './phone-nav.js';
import { t, rememberLanguage } from './i18n.js';
import { SKINS, FONTS, CODE_FONTS, CODE_THEMES, PALETTES, plainSkin, robotSkin, darkOnlySkin, lightOnlySkin, phoneSkin } from '../../shared/appearance.mjs';
export { plainSkin, robotSkin, darkOnlySkin, lightOnlySkin };
import { applyFeed, sinceOf } from '../../shared/feed.mjs';
import { frameBatch } from './batch.js';
import { streamText } from '../../shared/chat-stream.mjs';
import { pendingShown } from './pending.js';
import { healthTest } from './health-test.js';
export { pendingShown };

// The bridge to the PC: the desktop app's (src/ui/lib/tauri-bridge.js), or the phone's web bridge (src/ui/lib/web-bridge.js). Read when used, not when
// this module loads: the bundler may load this module before the phone's bridge has defined window.orb.
export const bridge = new Proxy({}, { get: (_, key) => window.orb?.[key], has: (_, key) => Boolean(window.orb) && key in window.orb });
export const call = (method, params) => bridge.call(method, params);
// the whole PC app, not the phone: mini-games, God mode, PC Status and the themes live only here.
export const fullPc = () => !bridge.mobile;
// a computer's browser linked with an Orb: the PC's layout, with what
// a linked device may do. Decided once, when the page opens (a phone, or the Android app, keeps the phone's layout).
let wide = null;
const wideBrowser = () => (wide ??= Boolean(bridge.mobile) && !window.__orbHost && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) && window.innerWidth >= 1024);
export const phoneLayout = () => Boolean(bridge.mobile) && !wideBrowser();

// «Iniciar test» shows on the first opening of the day (on the PC), until the user writes to the assistant.
function firstOpenToday() {
  if (bridge.mobile) return false;
  const day = new Date().toLocaleDateString('sv');
  try { if (localStorage.getItem('orb.testDay') === day) return false; localStorage.setItem('orb.testDay', day); return true; } catch { return false; }
}
import { getState, setState, useStore, uiLanguage } from './state.js';
import { quiet } from './quiet.js';
export { getState, setState, useStore, uiLanguage };

// Ajustes is a window over the current view: open on a section (general, apariencia, contribuye…) or close it.
// settingsAt: each open (also of the same part again) scrolls that part into view (SettingsDialog).
export function openSettings(section = 'general') { setState({ settings: section, settingsAt: Date.now() }); }
// the mini-games window (while the agents work).
export function openGames() { setState({ games: true }); }
// the sidebar folded away (remembered on this PC). Its button is next to day / night; folded, the top bar shows one
// to bring it back.
export function setSidebarCollapsed(collapsed) {
  setState({ sidebarCollapsed: collapsed });
  try { localStorage.setItem('orb.sidebar', collapsed ? 'plegada' : 'abierta'); } catch { /* this session only */ }
}
try { if (localStorage.getItem('orb.sidebar') === 'plegada') setState({ sidebarCollapsed: true }); } catch { /* storage unavailable */ }
export function closeSettings() { setState({ settings: null }); }
// the guided tour (components/tour.jsx): the robot walks through the app, on the first launch after the setup and
// from Tutoriales. Ajustes closes so the tour can point at the screens; done or skipped, ui.tourDone is saved in the
// assistant folder's settings so it never comes back on its own.
export function startTour() { closeSettings(); setState({ tour: { key: Date.now() } }); }
export function endTour() {
  setState({ tour: null });
  if (getState().app?.config?.ui?.tourDone !== true) call('config.save', { patch: { ui: { tourDone: true } } }).catch(quiet);
}

// the screens this build has (main.jsx says it once): a route of a screen that is gone (a bot's of 3.7, from an old
// notification or link) opens the chats instead of a blank screen (lib/phone-nav.js).
let views = null;
export const setViews = (names) => { views = names; };
export function go(route) {
  let next = cleanRoute(route, { views, phone: phoneLayout() }) ?? { view: phoneLayout() ? 'chats' : 'chat' };
  if (next.view === 'settings') { openSettings(next.section); return; }
  // a task opened from a chat remembers it, so that «back» on the phone returns there (phone-nav.js › backStep).
  const here = getState().route;
  if (next.view === 'tasks' && next.id != null && !next.from && (here?.view === 'chat' || here?.view === 'session')) next = { ...next, from: { view: here.view, ...(here.id != null ? { id: here.id } : {}) } };
  bumpNav(); // even to the same screen («Nuevo chat» while on a new chat): the user chose where to be
  setState({ route: next });
  const keep = KEEPS_ID.has(next.view) ? next : { view: next.view };
  try { localStorage.setItem('orb.route', JSON.stringify(keep)); } catch { /* storage unavailable */ }
}

// The screens that keep their id in the saved route (the last conversation or session).
const KEEPS_ID = new Set(['session', 'chat']);
// Android's back (or a phone browser's): one level up (lib/phone-nav.js › backStep). → the step taken, or what the
// caller must do ({ close }: what is open over the screen; { exit }: the first screen).
export function goBack({ overlay = false } = {}) {
  const step = backStep({ route: getState().route, overlay, phone: phoneLayout() });
  if (step?.go) go(step.go);
  return step;
}
// a screen that failed to draw: the saved route goes (the app must never reopen on it) and the home screen shows.
export function resetRoute() {
  try { localStorage.removeItem('orb.route'); } catch { /* storage unavailable */ }
  bumpNav();
  setState({ route: { view: phoneLayout() ? 'chats' : 'chat' } });
}

// the chat list (inbox.list zone «orb»: pins, mutes, unread and the last line of each
// conversation with Orbe). Always this Orb's (the conversations live here, never on a linked server). An Orb without
// inbox.list leaves it empty: the list is then made from the conversations alone (lib/inbox.js › orbItems).
let orbTimer = null;
export const loadOrbInbox = oneAtATime(async () => {
  try {
    const out = await feedCall('inbox.list', { zone: 'orb' }, (x) => x.key);
    const now = getState().orbInbox;
    // an older engine: the whole object; nothing moved: the same object (nothing draws again)
    const orbInbox = out.plain !== undefined ? out.plain : out.list && (out.changed || !now || now.fallback) ? { ...out.meta, items: out.list } : now;
    if (orbInbox !== now) setState({ orbInbox });
    return orbInbox;
  }
  catch { feeds['inbox.list'] = null; setState({ orbInbox: { zone: 'orb', items: [], sections: [], unread: 0, fallback: true } }); return null; }
});
export function loadOrbInboxSoon(ms = 200) { clearTimeout(orbTimer); orbTimer = setTimeout(() => { loadOrbInbox(); }, ms); }
export async function orbAct(method, params, okText) { const r = await act(call(method, params), okText); loadOrbInboxSoon(0); return r; }
// The info pane of the Orb zone (views/orb/info.jsx): { type: 'chat' } (the conversation on screen) or { type: 'project',
// name }; null: closed.
export const openOrbInfo = (info) => setState({ orbInfo: info });
export const closeOrbInfo = () => setState({ orbInfo: null });

// the lists of every refresh come as changes since what this window holds (src/shared/feed.mjs): only the
// rows that moved travel (also to the phone, over its encrypted link), and a list where nothing moved keeps the same
// array, so the screens that read it draw nothing again. One call of each at a time (oneAtATime): a late answer to an
// older request never undoes a newer one. An older engine answers whole (applyFeed takes it as it comes).
const feeds = {};
async function feedCall(method, params, key, again = false) {
  const res = await call(method, { ...params, since: sinceOf(feeds[method]) });
  const out = applyFeed(feeds[method], res, key);
  feeds[method] = out.state;
  if (out.again && !again) return feedCall(method, params, key, true); // could not be applied: the whole list
  return out;
}
const listOf = async (method, params = {}, key = undefined) => (await feedCall(method, params, key)).list;
// fn runs once at a time; asked while it runs, it runs once more after it (and every caller waits for that one).
function oneAtATime(fn) {
  let running = null; let queued = null;
  const run = () => {
    if (!running) { running = fn().finally(() => { running = null; }); return running; }
    queued ??= running.catch(quiet).then(() => { queued = null; return run(); });
    return queued;
  };
  return run;
}

const REFRESHED = ['sessions.list', 'projects.list', 'tasks.list', 'conversations.list'];
export const refresh = oneAtATime(async () => {
  let app, sessions, projects, tasks, conversations;
  try { [app, sessions, projects, tasks, conversations] = await Promise.all([call('app.state'), listOf('sessions.list'), listOf('projects.list', {}, (p) => p.name), listOf('tasks.list', { limit: 200 }), listOf('conversations.list')]); }
  catch (error) { for (const m of REFRESHED) feeds[m] = null; throw error; } // what did arrive is not shown: the next refresh asks for it whole
  // version: views refetch their own data when it moves. A list missing (an answer that came too late) stays as it was.
  const { chats, ...rest } = app;
  setState((s) => ({ app: rest, chats: snapshotChats(s.chats, chats), sessions: sessions ?? s.sessions, projects: projects ?? s.projects, tasks: tasks ?? s.tasks, conversations: conversations ?? s.conversations, ready: true, version: s.version + 1 }));
  const { projects: all } = getState();
  // the projects' icons, again only when the list of projects changes (or one is set by hand: loadProjectIcons).
  const names = all.map((p) => p.name).join('|');
  if (names !== iconsFor) loadProjectIcons(names);
  let phoneTheme = null; if (bridge.mobile) { try { phoneTheme = localStorage.getItem('orb.theme'); } catch { /* none */ } }
  applyTheme(phoneTheme || app.config.ui?.theme);
  applyAppearance(app.config.ui);
  document.title = app.config.assistantName;
  document.documentElement.lang = uiLanguage(getState()) === 'en' ? 'en' : 'es';
  rememberLanguage(uiLanguage(getState()));
});
// The app's language (Ajustes › General).

let iconsFor = null;
function loadProjectIcons(names = iconsFor) {
  iconsFor = names;
  return call('projects.icons').then((projectIcons) => setState({ projectIcons })).catch(quiet);
}

let timer = null; let missed = false; let firstAsk = 0;
// while the window is not visible (minimised, another tab on the phone) nothing is fetched; one refresh when it
// shows again. The notifications of the PC come from the main process, not from here. The engine's events
// in a row make one refresh 120 ms after the last one, and never more than 1 s after the first one (a steady stream of
// events no longer puts it off for ever).
export function refreshSoon() {
  if (document.hidden) { missed = true; return; }
  const now = Date.now();
  if (!timer) firstAsk = now;
  clearTimeout(timer);
  timer = setTimeout(() => { timer = null; refresh().catch(quiet); }, Math.max(0, Math.min(120, firstAsk + 1000 - now)));
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && missed) { missed = false; refreshSoon(); } });

// Runs an engine action with a toast on error (and on success when okText is given). Returns undefined on error.
export async function act(promise, okText) {
  try { const r = await promise; if (okText) notifyOk(okText); return r; }
  catch (error) { notifyError(error); return undefined; }
}

// «Nuevo chat»: the screen of a new conversation (it is made with its first message), in that project when one is
// given (it becomes the working folder) or in the current one.
export async function newChat(project) {
  if (project !== undefined && (project ?? '') !== (getState().app?.activeProject?.name ?? '')) await act(call('projects.setActive', { name: project ?? '' }));
  go({ view: 'chat' });
}
// what a conversation with the assistant is doing now (answering, its streamed text, its steps).
export const chatOf = (s, id) => (id == null ? null : (s.chats ?? []).find((c) => c.conversation === Number(id)) ?? null);
export const anyChatBusy = (s) => (s.chats ?? []).some((c) => c.busy);
// The engine's live states of the conversations (chat:state), drawn once per frame (only the newest of each counts; a
// window hidden before that frame still gets them: lib/batch.js). A state that ends a turn brings the line it wrote.
const liveAt = new Map(); // conversation → when its last live state arrived
const chatStates = frameBatch((states) => setState((s) => {
  let chats = s.chats; let answers = s.answers;
  for (const p of states.values()) {
    const others = chats.filter((c) => c.conversation !== p.conversation);
    chats = p.busy || p.waiting ? [...others, p] : others;
    if (p.answer) answers = { ...answers, [p.conversation]: p.answer };
  }
  return { chats, answers };
}));
// while it streams, a state brings only the text added since the last one (src/shared/chat-stream.mjs): it is made
// whole here, from the text the window holds. One that does not follow it (the window reloaded meanwhile) is dropped and
// the conversation's state is read again whole.
const holding = new Map(); // conversation → the streamed text the window holds
export const chatStateSoon = (payload) => {
  const id = payload.conversation;
  const text = streamText(holding.get(id), payload);
  if (text == null) { holding.delete(id); liveAt.delete(id); refreshSoon(); return; }
  if (payload.append != null) { const { append: _append, base: _base, ...rest } = payload; payload = { ...rest, partial: text }; }
  if (payload.busy) holding.set(id, text); else holding.delete(id);
  liveAt.set(id, Date.now()); chatStates.add(id, payload);
};
export const flushChatStates = () => chatStates.flush();

// a message the user just sent shows at once (T3 Code's optimistic messages), before the engine has saved it.
// where: 'chat:<id>', 'session:<id>' or 'new' (a new chat, until the engine says which conversation it made); after: the
// last line on screen when it was sent. It goes when its saved line appears after that one (pendingShown) or the send fails.
let pendingSeq = 0;
export function addPending(where, text, after = 0) {
  const p = { id: `pendiente-${++pendingSeq}`, where, text: String(text), after: Number(after) || 0, at: new Date().toISOString() };
  setState((s) => ({ pending: [...(s.pending ?? []), p] }));
  return p.id;
}
export const movePending = (id, where) => setState((s) => ({ pending: (s.pending ?? []).map((p) => (p.id === id ? { ...p, where } : p)) }));
export const dropPending = (id) => setState((s) => ({ pending: (s.pending ?? []).filter((p) => p.id !== id) }));
const NONE = [];
export const usePending = (where) => useStore((s) => { const list = (s.pending ?? NONE).filter((p) => p.where === where); return list.length ? list : NONE; });
// A refresh's snapshot of the states is older than a live state that came meanwhile (on a phone they come by different
// connections): a conversation heard live in the last seconds keeps its live state.
function snapshotChats(live, snapshot = []) {
  const recent = (id) => Date.now() - (liveAt.get(id) ?? 0) < 3000;
  const taken = snapshot.filter((c) => !recent(c.conversation));
  for (const c of taken) if (c.busy) holding.set(c.conversation, c.partial ?? ''); else holding.delete(c.conversation);
  return [...live.filter((c) => recent(c.conversation)), ...taken];
}

// Whether «Iniciar test» is offered in the chat (decided once per opening of the app, the first time the chat shows).
export function initTestOfTheDay() { if (getState().testToday === null) setState({ testToday: firstOpenToday() }); }
export const dismissTest = () => { if (getState().testToday) setState({ testToday: false }); };
export { navTicket, stillHere };
// «Iniciar test» (lib/health-test.js). confirm: the dialog that says what it does and what it spends.
export async function runTest(prompt, confirm) {
  let ticket = null;
  const ok = await act(healthTest({ confirm, onStart: () => { dismissTest(); ticket = navTicket(); }, call, t, prompt, projects: getState().projects ?? [], agent: getState().app?.assistant?.agent }));
  if (!ok) return;
  await refresh().catch(quiet);
  if (stillHere(ticket)) go({ view: 'chat', id: ok.conversation });
}

// Ctrl+J: a terminal in the folder of what is on screen (a conversation's project, the active project) or the assistant's.
function terminalFolder() {
  const { route, sessions, projects, app } = getState();
  const session = route.view === 'session' ? sessions.find((s) => s.id === route.id) : null;
  const named = (name) => projects.find((p) => p.name === name)?.path;
  return session?.cwd ?? (route.project && named(route.project)) ?? app?.activeProject?.path ?? app?.home ?? null;
}
export async function openTerminal(folder = terminalFolder()) {
  if (!bridge.openTerminal) return;
  try { const name = await bridge.openTerminal(folder); notifyOk(t('app.terminalOpened', { name })); }
  catch (error) { notifyError(error); }
}

// Theme: "sistema" follows Windows, "claro" / "oscuro" force it.
const media = window.matchMedia('(prefers-color-scheme: dark)');
// A dark-only theme (Retro) forces .dark and a light-only one (Cristal) forces light, whatever ui.theme says;
// the saved choice stays in `theme` untouched.
let theme = 'sistema';
let currentSkin = SKINS[0];
export function applyTheme(next = theme) {
  theme = next || 'sistema';
  const dark = darkOnlySkin(currentSkin) || (!lightOnlySkin(currentSkin) && (theme === 'oscuro' || (theme === 'sistema' && media.matches)));
  document.documentElement.classList.toggle('dark', dark);
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  if (bridge.mobile) syncThemeColor(dark);
  rememberLook(dark);
}

// The look of <html> is saved so public/boot.js can put it back before the next first paint (the loading screen then has
// the right colours and theme). Only after the appearance has been applied, and never at the cost of the start.
const BOOT_ATTRS = ['skin', 'palette', 'font', 'codeFont', 'codeTheme', 'motion', 'contrast'];
function rememberLook(dark) {
  try {
    const data = document.documentElement.dataset;
    if (!data.skin) return;
    const attrs = {};
    for (const key of BOOT_ATTRS) if (data[key]) attrs[key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/^/, 'data-')] = data[key];
    localStorage.setItem('orb.boot', JSON.stringify({ dark, attrs }));
  } catch { /* storage unavailable */ }
}
// The phone's status bar follows the page, not the OS scheme: the served page carries a media pair for the first
// paint, and here the theme chosen in the app replaces it with one tag holding the real background colour.
function syncThemeColor(dark) {
  let color = dark ? '#0e0e0e' : '#fcfcfc';
  try {
    const c = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    // An unparsable colour leaves the sentinel in place: then the scheme's default stays.
    c.fillStyle = '#010203';
    c.fillStyle = getComputedStyle(document.body).backgroundColor;
    c.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = c.getImageData(0, 0, 1, 1).data;
    if (a === 255 && c.fillStyle !== '#010203') color = `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;
  } catch { /* keep the default colour of the scheme */ }
  document.querySelectorAll('meta[name="theme-color"][media]').forEach((m) => m.remove());
  let meta = document.querySelector('meta[name="theme-color"]');
  if (!meta) { meta = document.createElement('meta'); meta.name = 'theme-color'; document.head.append(meta); }
  meta.content = color;
}
media.addEventListener('change', () => applyTheme());
// The theme worn here: any on the PC, only the default or Orb on the phone.
const skinOf = (skin) => { const id = SKINS.includes(skin) ? skin : SKINS[0]; return fullPc() ? id : phoneSkin(id); };
// True while the active theme only exists in dark (or only in light); the day / night controls disable themselves with it.
export const useDarkOnly = () => useStore((s) => fullPc() && !highContrast(s.app?.config?.ui) && darkOnlySkin(s.app?.config?.ui?.skin));
export const useLightOnly = () => useStore((s) => fullPc() && !highContrast(s.app?.config?.ui) && lightOnlySkin(s.app?.config?.ui?.skin));
// The theme worn here, or the default one on the phone; for DOM only some themes draw.
export const useSkin = () => useStore((s) => (highContrast(s.app?.config?.ui) ? SKINS[0] : skinOf(s.app?.config?.ui?.skin)));
export const isDark = () => document.documentElement.classList.contains('dark');

// High contrast (Ajustes → Apariencia): 'alto' always, 'suave' never, and 'normal' (the default) follows the system's
// «more contrast» preference. It wears the plain default theme: the others paint shaders and veils behind the text.
const contrastMedia = window.matchMedia('(prefers-contrast: more)');
export const highContrast = (ui) => ui?.contrast === 'alto' || ((ui?.contrast ?? 'normal') === 'normal' && contrastMedia.matches);
let lastUi = {};
contrastMedia.addEventListener?.('change', () => applyAppearance(lastUi));

// Ajustes → Apariencia: visual theme, fonts and colours of code, as data attributes of <html> that the CSS reads
// (data-skin, data-font, data-code-font, data-code-theme). Unknown or missing values fall back to the defaults.
export function applyAppearance(ui = {}) {
  const pick = (value, list) => (list.includes(value) ? value : list[0]);
  const root = document.documentElement.dataset;
  // writing an attribute with its own value still reports a mutation: only what changes is written (a refresh runs this
  // every second while an agent works, and every observer of <html> would wake for nothing).
  const put = (key, value) => { if (value == null) { if (key in root) delete root[key]; } else if (root[key] !== value) root[key] = value; };
  lastUi = ui;
  const contrast = highContrast(ui);
  const skin = contrast ? SKINS[0] : skinOf(ui.skin); // the phone wears the default theme or Orb
  currentSkin = skin;
  put('skin', skin);
  put('contrast', contrast ? 'alto' : null);
  put('material', null);
  // only the two themes that wear a palette write it; the default palette needs no attribute.
  const palette = pick(ui.palette, PALETTES);
  put('palette', !contrast && (skin === 'predeterminado' || skin === 'cristal') && palette !== PALETTES[0] ? palette : null);
  put('font', pick(ui.font, FONTS));
  put('codeFont', pick(ui.codeFont, CODE_FONTS));
  put('codeTheme', pick(ui.codeTheme, CODE_THEMES));
  put('motion', ui.motion === 'minima' ? 'minima' : 'completa'); // the themes' moving backdrops stop with it
  applyTheme(); // a dark-only theme forces .dark; leaving it gives the saved choice back
}
