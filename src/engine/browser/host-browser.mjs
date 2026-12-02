// the agents' browser under Tauri. Its pages are hidden WebView2 windows that Rust makes in a browser
// environment of their own (another data folder, so another browser process: Orb's window is never in it) and drives
// with CallDevToolsProtocolMethod. Nothing listens on a port: the engine reaches a page only through its own stdio
// channel with the app (src-tauri/src/browser.rs):
//   engine → app  host.browser.open → { page }, host.browser.cdp { page, method, params } → result, host.browser.close,
//                 host.browser.rest { page, state }: shown, hidden or asleep (browser-rest.mjs decides which)
//   app → engine  { type: 'browserEvent', page, method, params }   the page's DevTools events and Orb.* (agent-browser.mjs)
// Rust itself enforces the limits a page cannot get past whatever the engine asks: only http(s) addresses, no other app's
// protocol, no new windows (refused before they exist), no permissions, no downloads, no HTTP sign-in prompts, sound off,
// and only the DevTools methods the driver uses (src-tauri/src/browser_rules.rs).
//
// And the little live window (PiP) in the top-right corner: what the agent is doing on its page, as Electron's. Its
// pictures come from Page.startScreencast while it is shown (not as a pill), at most 4 a second. A page keeps at most two
// frames unacknowledged, and the engine acknowledges them only once the app has taken a picture (the newest): one frame
// at a time towards the window, at most two from the page, so a slow app slows the pictures down instead of
// piling them up in the pipes (src/engine/transport/stdio.mjs).
//
// A page is drawn only while a tool or the user is using it, the little window shows it or it is being recorded;
// otherwise it is hidden, and suspended when its turn is over, no connection holds it or its conversation waits for a
// permission. After a turn the little window still gets pictures for a moment, then keeps the last one.
import { hostCall, ownPorts } from '../host/host.mjs';
import { createCdpBrowser } from './agent-browser.mjs';
import { cdpDriver } from './browser-cdp.mjs';
import { createRest, createTurns } from './browser-rest.mjs';
import { pointAt } from './browser-point.mjs';
import { RECORD_FPS, RECORD_MAX_MS, RECORD_MAX_BYTES, resample, mjpegAvi } from './browser-record.mjs';
import { translate } from '../../shared/i18n.mjs';

const FRAME_MS = 250;
const MODES = ['normal', 'grande', 'pildora'];
const LINGER_MS = 20_000; // after a turn ends the little window stays this long: live, or before it hides
const PAINT_MS = 1000;
// Answers once the page has drawn again: a capture just after a hidden page is shown could get an old or empty picture.
const PAINTED = 'new Promise((r) => { requestAnimationFrame(() => requestAnimationFrame(() => r(true))); setTimeout(() => r(false), 500); })';

// the little window also points at an element of the page (onPointed({ session, selector, tag, text,
// url, png })) and records what the agent does (saveRecording(session, avi) when it stops: at most 3 minutes). The
// session is the one of the page's conversation (its key «agent:session»), never something the page says.
const sessionOf = (tab) => String(tab?.key ?? '').split(':').pop();

// call: hostCall (the tests pass their own). pipEnabled(), label(agent), language(), skin(): from the settings.
// project(session): the project of the conversation a page belongs to (null when it has none), only for the little window.
// waiting(session): that conversation waits for the user's permission (attention() says it may have changed).
// turn(session, running): a turn of that conversation started or ended (overAfterMs: how long its page is still drawn).
export function createHostBrowser({ waiting = () => false, restGraceMs, overAfterMs = LINGER_MS, call = hostCall, language = () => 'es', skin = () => 'orb', label = (a) => a, project = () => null, pipEnabled = () => true, log = () => {}, idleMs, onPointed = () => {}, saveRecording = async () => null, now = () => Date.now() } = {}) {
  const pages = new Map(); // page id -> { listeners: method -> Set, rest }
  // A turn is over (its moment after the end has passed): the little window showing that conversation's page hides by
  // itself. The agent's process, and with it its connection, lives on between turns, so nothing else would hide it. Not
  // when the user opened it after the end (`kept`), nor while it records.
  const kept = new Set();
  const turns = createTurns({ graceMs: overAfterMs, onChange: () => { const s = pipTab ? sessionOf(pipTab) : null; if (shown && s != null && turns.over(s) && !kept.has(s) && !recording) hide(); else casting(); } });
  const tabOf = (id) => browser.tabs().find((t) => t.page?.id === id);
  // A call of the waking and sleeping itself: a page that does not answer never holds up the use that follows.
  async function brief(call) {
    let timer;
    try {
      await Promise.race([call, new Promise((r) => { timer = setTimeout(r, PAINT_MS); })]);
    } catch { /* the use that woke it says what is wrong */ } finally { clearTimeout(timer); }
  }
  // Focus emulation keeps a page running even when suspended, so it goes off before sleeping. A page merely hidden
  // keeps it: between two actions of a turn the page must not see itself lose the focus (open menus would close).
  async function applyRest(id, level, raw) {
    const focus = (enabled) => brief(raw('Emulation.setFocusEmulationEnabled', { enabled }));
    if (level === 'asleep') await focus(false);
    await call('host.browser.rest', { page: id, state: level }, 10_000);
    if (level === 'asleep') return;
    await focus(true);
    if (level === 'shown') await brief(raw('Runtime.evaluate', { expression: PAINTED, returnByValue: true, awaitPromise: true }));
  }
  const windows = {
    async open() {
      const { page: id } = await call('host.browser.open', { blockPorts: [...ownPorts] }, 30_000);
      const listeners = new Map();
      // the ports go with every call: a server of the engine's may start while the page is open
      const raw = (method, params = {}) => call('host.browser.cdp', { page: id, method, params, blockPorts: [...ownPorts] }, 45_000);
      const rest = createRest({
        apply: (level) => applyRest(id, level, raw), graceMs: restGraceMs, log,
        needed: () => { const t = tabOf(id); return Boolean(t) && ((recording?.tab === t && !t.crashed) || watched(t)); },
        suspendable: () => { const t = tabOf(id); return Boolean(t) && (t.users <= 0 || waiting(sessionOf(t)) || turns.ended(sessionOf(t))); }
      });
      pages.set(id, { listeners, rest });
      return {
        id,
        // Every DevTools call is a use: the page is awake and drawn before it gets there.
        async send(method, params = {}) {
          const done = rest.hold();
          try {
            await rest.ready();
            // a wake that failed leaves the view invisible, where a call may hang until its timeout
            if (rest.level !== 'shown') throw new Error(translate(language() === 'en' ? 'en' : 'es', 'sys.browser.notAwake'));
            return await raw(method, params);
          } finally { done(); }
        },
        hold: () => rest.hold(),
        on(method, fn) {
          if (!listeners.has(method)) listeners.set(method, new Set());
          listeners.get(method).add(fn);
          return () => listeners.get(method)?.delete(fn);
        },
        close: () => { rest.dispose(); pages.delete(id); return call('host.browser.close', { page: id }, 10_000).catch(() => {}); }
      };
    }
  };
  const settleRest = () => { for (const p of pages.values()) p.rest.update(); };

  // ---- the little window
  let mode = 'normal'; let pipTab = null; let shown = false; let castTab = null;
  // Closing the little window lasts for the whole conversation, not for one page: the agent opens and switches pages
  // all the time and each of those would otherwise bring the window back.
  const dismissed = new Set();
  let recording = null; // { tab, frames: [{ at, data }], bytes, started, timer }
  const state = () => {
    const t = pipTab;
    return { mode, agent: t ? label(t.agent) : null, task: t?.task || null, project: t ? project(sessionOf(t)) || null : null, url: t?.url ?? '', title: t?.title ?? '', loading: Boolean(t?.loading), tabs: browser.tabs().length, action: t?.action ?? '', language: language(), skin: skin(), recording: Boolean(recording && recording.tab === t) };
  };
  const sendState = () => { call('host.pip.state', { state: state() }).catch(() => {}); };
  // Pictures only of the page on show, only while the little window shows it.
  let latest = null; let busy = false; let lastSent = 0; let frameTimer = null;
  function pump() {
    if (busy || !latest) return;
    const wait = FRAME_MS - (Date.now() - lastSent);
    if (wait > 0) { if (!frameTimer) { frameTimer = setTimeout(() => { frameTimer = null; pump(); }, wait); frameTimer.unref?.(); } return; }
    const f = latest; latest = null; busy = true;
    call('host.pip.frame', { data: f.data }, 10_000).catch(() => {}).finally(() => {
      lastSent = Date.now(); busy = false;
      for (const sessionId of f.acks) f.tab.page?.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
      pump();
    });
  }
  // The picture goes to the little window only while it shows that page; a recording keeps the screencast on without it.
  const onShow = (tab) => shown && mode !== 'pildora' && pipTab === tab;
  // Somebody is looking at its pictures: not while its conversation waits for a permission, nor once its turn is over
  // (the last picture stays).
  const watched = (tab) => Boolean(tab) && !tab.crashed && onShow(tab) && !waiting(sessionOf(tab)) && !turns.over(sessionOf(tab));
  // Called after every change of what is shown or recorded: the screencast follows it, then each page's rest.
  function casting() { recast(); settleRest(); }
  function recast() {
    const want = recording && !recording.tab.crashed ? recording.tab : watched(pipTab) ? pipTab : null;
    if (want === castTab) return;
    if (castTab) { castTab.page?.send('Page.stopScreencast').catch(() => {}); castTab.offFrame?.(); castTab.offFrame = null; }
    castTab = want; latest = null;
    if (!want) return;
    want.offFrame = want.page.on('Page.screencastFrame', ({ data, sessionId }) => {
      if (castTab !== want) return;
      if (recording?.tab === want) record(data);
      if (!onShow(want)) { want.page.send('Page.screencastFrameAck', { sessionId }).catch(() => {}); return; }
      // A newer frame while the last one still waits for its turn: the old picture is dropped, and both are acknowledged
      // together once the newer one reaches the app.
      latest = { tab: want, data, acks: [...(latest?.acks ?? []), sessionId] }; pump();
    });
    const big = mode === 'grande';
    want.page.send('Page.startScreencast', { format: 'jpeg', quality: 70, maxWidth: big ? 1280 : 820, maxHeight: big ? 800 : 560, everyNthFrame: 1 }).catch((error) => log(`navegador del agente: screencast: ${error.message}`));
  }
  function show(tab, { force = false } = {}) {
    pipTab = tab;
    if (!pipEnabled() || (dismissed.has(sessionOf(tab)) && !force)) { sendState(); casting(); return; }
    sendState();
    if (!shown) { shown = true; call('host.pip.show', { mode }).catch(() => {}); }
    casting();
  }
  function hide() { if (shown) { shown = false; call('host.pip.hide').catch(() => {}); } casting(); }
  // The user's X: the window is told to hide even when the engine thinks it already is, as the two can disagree.
  function dismiss() { if (pipTab) dismissed.add(sessionOf(pipTab)); shown = false; call('host.pip.hide').catch(() => {}); casting(); }
  function setMode(next) {
    if (!MODES.includes(next)) return;
    mode = next;
    if (shown) call('host.pip.show', { mode }).catch(() => {});
    sendState();
    if (castTab) { const t = castTab; castTab = null; t.page?.send('Page.stopScreencast').catch(() => {}); t.offFrame?.(); t.offFrame = null; }
    casting();
  }

  // ---- recording and pointing
  function record(data) {
    const r = recording; if (!r) return;
    const buf = Buffer.from(String(data ?? ''), 'base64');
    r.bytes += buf.length; r.frames.push({ at: now(), data: buf });
    if (r.bytes > RECORD_MAX_BYTES) stopRecording();
  }
  function startRecording() {
    const tab = pipTab;
    if (!tab || recording) return;
    recording = { tab, frames: [], bytes: 0, started: now(), timer: setTimeout(() => stopRecording(), RECORD_MAX_MS) };
    recording.timer.unref?.();
    log(`navegador del agente: grabando · chat ${sessionOf(tab)}`);
    sendState(); casting();
  }
  async function stopRecording() {
    const r = recording; if (!r) return null;
    recording = null; clearTimeout(r.timer);
    sendState(); casting();
    if (!r.frames.length) return null;
    try { return await saveRecording(sessionOf(r.tab), mjpegAvi(resample(r.frames, RECORD_FPS), RECORD_FPS)); } catch (error) { log(`navegador del agente: grabación: ${error.message}`); return null; } // building the file can fail too
  }
  const driver = cdpDriver((key, vars) => translate(language() === 'en' ? 'en' : 'es', key, vars));
  async function point(x, y) {
    const tab = pipTab;
    if (!tab || tab.crashed || !tab.page) return null;
    try {
      const got = await pointAt(tab, Number(x), Number(y), driver.world);
      if (got) onPointed({ session: sessionOf(tab), ...got });
      return got ? { selector: got.selector } : null;
    } catch (error) { log(`navegador del agente: señalar: ${error.message}`); return null; }
  }

  const browser = createCdpBrowser({
    windows, language, log, idleMs,
    onActivity(tab, action) { turns.look(sessionOf(tab)); show(tab, { force: action === 'open' && !dismissed.has(sessionOf(tab)) }); },
    onUpdate(tab) { if (tab === pipTab) sendState(); },
    // The agent's process let the page go: the little window keeps its last picture for a moment and hides.
    onRelease(tab) { settleRest(); clearTimeout(tab.hideTimer); tab.hideTimer = setTimeout(() => { if (tab.users <= 0 && tab === pipTab) hide(); }, LINGER_MS); tab.hideTimer.unref?.(); },
    onClose(tab) {
      clearTimeout(tab.hideTimer);
      if (!browser.tabs().some((t) => t !== tab && sessionOf(t) === sessionOf(tab))) dismissed.delete(sessionOf(tab));
      if (recording?.tab === tab) stopRecording();
      if (tab === castTab) { castTab = null; tab.offFrame?.(); latest = null; }
      if (tab !== pipTab) return;
      pipTab = browser.tabs().filter((t) => t !== tab).sort((a, b) => b.used - a.used)[0] ?? null;
      if (!pipTab) hide(); else { sendState(); casting(); }
    }
  });

  return {
    pipe: browser.pipe, token: browser.token, ready: browser.ready,
    closeTask: (task) => browser.closeTask(task),
    state: () => ({ ...browser.state(), pip: shown }),
    // An event of one of the pages (from the app).
    event(msg) {
      const listeners = pages.get(msg?.page)?.listeners; if (!listeners) return;
      for (const fn of listeners.get(String(msg.method ?? '')) ?? []) { try { fn(msg.params ?? {}); } catch (error) { log(`navegador del agente: ${msg.method}: ${error.message}`); } }
    },
    // A permission was asked or answered in some conversation.
    attention: () => casting(),
    turn: (session, running) => { if (!running) dismissed.delete(String(session)); else kept.delete(String(session)); turns.set(String(session), Boolean(running)); },
    // The little window's buttons, and Ajustes › «Ver el navegador» (show): answers with the state. Point (x, y:
    // fractions of the picture, checked by the app too), grabar / parar.
    pip(action, args = {}) {
      // Opened or enlarged after the turn: fresh pictures for a moment.
      if (pipTab && (action === 'show' || (MODES.includes(action) && action !== 'pildora'))) { if (turns.ended(sessionOf(pipTab))) kept.add(sessionOf(pipTab)); turns.look(sessionOf(pipTab)); }
      if (action === 'point') { point(args.x, args.y); return { ...browser.state(), pip: shown }; }
      if (action === 'grabar') startRecording();
      else if (action === 'parar') stopRecording();
      else if (MODES.includes(action)) setMode(action);
      else if (action === 'cerrar') dismiss();
      else if (action === 'show' && pipTab) { dismissed.clear(); show(pipTab, { force: true }); }
      else if (action === 'loaded') sendState();
      return { ...browser.state(), pip: shown };
    },
    // Orb locked: the recording stops (what it got is saved in its chat, as with «Parar»); nothing is recorded behind the
    // lock screen.
    lock: () => stopRecording(),
    shutdown() { turns.dispose(); clearTimeout(frameTimer); if (recording) { clearTimeout(recording.timer); recording = null; } browser.shutdown(); hide(); }
  };
}
