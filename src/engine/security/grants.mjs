// what a chat may do beyond its permission, given with the master password.
//   «Acceso total al PC»     a chat without a project (and «Acceso total» of a chat with a project, the same way): permission «total» (src/domain/security/guard.mjs: the user's own power over his Windows
//                            session; still never Orb's core, the folders kept outside it, Orb's install folder or its own data). Claude in
//                            Chrome when the installed Claude Code has it (src/agents/claude.mjs).
//   «Usar mi móvil Android»  any chat: Orb's orb_android_* tools (src/engine/host/android.mjs). «Acceso total» of any chat includes it, adb by hand too.
// Both last until the owner takes them back, also across a reload or a new start of Orb, but never past a lock: when Orb
// locks (minutes without use, «Bloquear ahora», Windows' lock screen or the PC sleeping: master.lock; also a new
// password) every one of them goes, the chats go back to «Solo lectura» and adb's server stops. Giving one asks for the
// password every time (src/domain/security/permissions.mjs › FRESH_UNLOCK): only this PC's window, never a phone or an agent.
// Each grant and each take-back is written to the engine's log (motor.log) and shown in the chat.
import { tr, ctx } from '../../platform/context.mjs';
import { fail, str, oneOf } from '../api/common.mjs';
import { permissionAfterTotal } from '../../domain/security/guard.mjs';

const GRANTS = ['total', 'android'];
// The chats that held «total» when Orb locked, kept so the same setting that started them can give it back on unlock.
const LOST_KEY = 'total_lost_on_lock';
const startsTotal = () => ctx.config?.permissions?.startTotal === true;

export function grantMethods({ board, sessions, log = () => {}, android = null }) {
  const chat = (id) => {
    const s = sessions.must(str(id, 'conversación', 64));
    if (s.kind !== 'chat') fail(tr('msg.grants.chatOnly'));
    return s;
  };
  const audit = (s, what, why = 'usuario') => {
    log(`acceso: ${what} · chat ${s.id} «${String(s.title ?? '').slice(0, 60)}» · ${why}`);
    try { sessions.addItem(s.id, 'system', 'status', tr(`msg.grants.${what}`)); } catch { /* the chat went */ }
  };
  // «total» of a chat follows the same rules with or without a project; taken back, it returns to the permission it had
  // (kept in settings), or the default mode.
  const holdsTotal = (s) => s.permission === 'total';
  // what the chat is doing goes with what it lost: its running turn stops and its agent process (and
  // every shell it started under it) is closed; the next message starts it again with the new permission.
  const halt = (s) => { try { sessions.stop(s.id); } catch { /* not running */ } try { sessions.closeLive(s.id); } catch { /* not open */ } };
  const before = (s) => { const k = `grant_prev:${s.id}`; const p = board.settingJson(k); board.settingJson(k, null); return permissionAfterTotal(p, Boolean(s.project)); };
  // Every grant of every chat goes (Orb locked). → how many chats lost one.
  async function revokeAll(why = 'bloqueo') {
    const rows = board.all("SELECT id FROM sessions WHERE kind = 'chat' AND (permission = 'total' OR android = 1)");
    // Only a lock may give «total» back: a new password revokes for good, and so does a second lock with nothing held.
    const byLock = String(why).startsWith('bloqueo');
    const lost = byLock ? new Set(board.settingJson(LOST_KEY) ?? []) : new Set();
    for (const { id } of rows) {
      const s = sessions.get(id); if (!s) continue;
      if (holdsTotal(s)) { if (byLock) lost.add(s.id); sessions.update(s.id, { permission: before(s) }); audit(s, 'totalOff', why); }
      if (Number(s.android) === 1) { sessions.update(s.id, { android: 0 }); audit(s, 'androidOff', why); }
      halt(s);
    }
    board.settingJson(LOST_KEY, lost.size ? [...lost] : null);
    try { await android?.stopServer(); } catch (error) { log(`android: ${error.message}`); }
    return rows.length;
  }
  // «total» for a chat, remembering what it had (taking it back returns to that). why: what the log says.
  const give = (s, why) => {
    board.settingJson(`grant_prev:${s.id}`, s.permission);
    const out = sessions.update(s.id, { permission: 'total' });
    audit(s, 'totalOn', why);
    return out;
  };
  return {
    revokeAll,
    // A chat made in this PC's window while «Empezar los chats con acceso total» is on (the caller checks who asks).
    startTotal(id) {
      if (!startsTotal()) return null;
      const s = sessions.get(id);
      return s && s.kind === 'chat' && !holdsTotal(s) ? give(s, 'inicio') : null;
    },
    // Orb unlocked: the chats that lost «total» to the last lock get it back, only while the setting is on.
    restoreAfterUnlock() {
      const ids = board.settingJson(LOST_KEY) ?? [];
      board.settingJson(LOST_KEY, null);
      if (!startsTotal()) return 0;
      let n = 0;
      for (const id of ids) {
        const s = sessions.get(id);
        if (s && s.kind === 'chat' && !s.archived && !holdsTotal(s)) { give(s, 'desbloqueo'); n++; }
      }
      return n;
    },
    methods: {
      // Both guarded (checkUnlock): a token for this action alone, from the password typed right now.
      'sessions.grantTotal': ({ id }) => {
        const s = chat(id);
        if (holdsTotal(s)) return s;
        return give(s, 'usuario');
      },
      'sessions.grantAndroid': ({ id }) => {
        const s = chat(id);
        if (Number(s.android) === 1) return s;
        const out = sessions.update(s.id, { android: 1 });
        audit(s, 'androidOn');
        return out;
      },
      // Taking one back needs nothing.
      'sessions.revokeGrant': ({ id, grant }) => {
        const s = chat(id); const g = oneOf(grant, GRANTS, 'permiso');
        if (g === 'total' && holdsTotal(s)) { const out = sessions.update(s.id, { permission: before(s) }); audit(s, 'totalOff'); halt(s); return out; }
        if (g === 'android' && Number(s.android) === 1) { const out = sessions.update(s.id, { android: 0 }); audit(s, 'androidOff'); halt(s); return out; }
        return s;
      }
    }
  };
}
