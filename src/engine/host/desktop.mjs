// The user's desktop for an agent under «Acceso total»: a picture of the screen and mouse/keyboard input. The work is
// done by the app in native code (src-tauri/src/desktop_input.rs, SendInput: no helper program, no script) through the
// host request `host.desktop`; the app checks every request again. This module only decides WHO may use it and checks
// the arguments before they leave the engine.
// Coordinates are pixels of the last picture the chat got (the app remembers its geometry), so the agent never has to
// know the screen's real size or scale.
import { tr } from '../../platform/context.mjs';
import { hostCall } from './host.mjs';

const TIMEOUT_MS = 20_000;
const TYPE_KEY_MS = 20;
const BUTTONS = ['left', 'right', 'middle'];
const DIRECTIONS = ['up', 'down', 'left', 'right'];
const COORD = 100_000;

// «Acceso total» of a chat, checked on EVERY call: a grant can be taken back at any moment (any Orb lock revokes it).
export const desktopAllowed = (s) => Boolean(s && s.kind === 'chat' && s.permission === 'total');

const userError = (key, vars) => Object.assign(new Error(tr(key, vars)), { userFacing: true });
const coord = (v) => { const n = Number(v); return Number.isInteger(n) && Math.abs(n) <= COORD ? n : null; };
const point = (a) => { const x = coord(a.x); const y = coord(a.y); if (x === null || y === null || x < 0 || y < 0) throw userError('msg.desktop.badArgs'); return { x, y }; };

// What each tool sends to the app, and what it writes in the log (never the text typed: it can be a password).
const TOOLS = {
  screenshot: {
    params(a) {
      if (a.monitor === undefined || a.monitor === null) return { action: 'screenshot' };
      const n = Number(a.monitor);
      if (!Number.isInteger(n) || n < 1 || n > 16) throw userError('msg.desktop.badArgs');
      return { action: 'screenshot', monitor: n };
    },
    note: (a) => (a.monitor ? `monitor ${Number(a.monitor)}` : 'pantalla completa')
  },
  move: { params: (a) => ({ action: 'move', ...point(a) }), note: (a) => `${a.x},${a.y}` },
  click: {
    params(a) {
      const button = a.button ?? 'left';
      if (!BUTTONS.includes(button) || (a.double !== undefined && typeof a.double !== 'boolean')) throw userError('msg.desktop.badArgs');
      return { action: 'click', ...point(a), button, double: a.double === true };
    },
    note: (a) => `${a.x},${a.y} ${a.button ?? 'left'}${a.double === true ? ' doble' : ''}`
  },
  type: {
    params(a) {
      if (typeof a.text !== 'string' || !a.text || [...a.text].length > 2000) throw userError('msg.desktop.badArgs');
      return { action: 'type', text: a.text };
    },
    note: (a) => `${[...String(a.text ?? '')].length} caracteres`
  },
  key: {
    params(a) {
      if (typeof a.key !== 'string' || !a.key.trim() || a.key.length > 60) throw userError('msg.desktop.badArgs');
      return { action: 'key', key: a.key };
    },
    note: (a) => String(a.key ?? '').slice(0, 60)
  },
  scroll: {
    params(a) {
      const amount = a.amount === undefined ? 3 : Number(a.amount);
      if (!DIRECTIONS.includes(a.direction) || !Number.isInteger(amount) || amount < 1 || amount > 50) throw userError('msg.desktop.badArgs');
      return { action: 'scroll', ...point(a), direction: a.direction, amount };
    },
    note: (a) => `${a.x},${a.y} ${a.direction} ${a.amount ?? 3}`
  }
};

export const DESKTOP_TOOLS = Object.freeze(Object.keys(TOOLS));

// call and platform are injectable for tests.
export function createDesktop({ log, call = hostCall, platform = process.platform } = {}) {
  return {
    // An agent's tool. Returns { text } or, for the screenshot, { text, image, mime }.
    async tool(s, name, args = {}) {
      if (!desktopAllowed(s)) throw userError('msg.desktop.notAllowed');
      const spec = Object.hasOwn(TOOLS, name) ? TOOLS[name] : null;
      if (!spec) throw userError('msg.desktop.unknownTool', { name });
      if (platform !== 'win32') throw userError('msg.desktop.windowsOnly');
      const a = args && typeof args === 'object' ? args : {};
      const params = { ...spec.params(a), chat: String(s.id ?? '') };
      log(`desktop: ${name} (${spec.note(a)}) · chat ${s.id}`);
      let r;
      // typing goes one keystroke at a time (about 15 ms each, src-tauri/src/desktop_input.rs): a long text needs longer
      const wait = name === 'type' ? TIMEOUT_MS + String(params.text ?? '').length * 2 * TYPE_KEY_MS : TIMEOUT_MS;
      try { r = await call('host.desktop', params, wait); }
      catch (error) {
        if (error?.code === 'noApp') throw userError('msg.desktop.noApp');
        log(`desktop: ${name} falló: ${error?.message}`);
        throw userError('msg.desktop.failed', { error: String(error?.message ?? '').slice(0, 300) });
      }
      if (name !== 'screenshot') return { text: tr('msg.desktop.done', { name }) };
      if (typeof r?.image !== 'string' || !r.image || !Number.isInteger(r.width) || !Number.isInteger(r.height)) throw userError('msg.desktop.failed', { error: 'captura vacía' });
      const monitors = Array.isArray(r.monitors) ? r.monitors.map((m) => tr('msg.desktop.monitor', { n: m.index, w: m.width, h: m.height, x: m.x, y: m.y, primary: m.primary ? tr('msg.desktop.primary') : '' })).join(' ') : '';
      return { text: tr('msg.desktop.screenshot', { w: r.width, h: r.height, sw: r.sourceWidth, sh: r.sourceHeight, monitors }), image: r.image, mime: r.mime || 'image/jpeg' };
    }
  };
}
