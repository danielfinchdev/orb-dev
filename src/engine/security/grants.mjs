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
// What brings «total» back after an unlock lives in the vault, never in orb.json or orb.db: those are files an agent that got
// past a path check could write, and the vault only opens for the engine with the master key. An absent, unreadable or
// malformed entry always means «off».
//   START_ID: {on} the switch «Empezar los chats con acceso total», written only with the fresh password.
//   HELD_ID:  the chats given «total» through give() (the password or the sealed switch), as a list of ids.
//   LOST_ID:  the part of HELD that a lock took away, to give back on unlock.
const START_ID = 'grant_start_total';
const HELD_ID = 'grant_total_held';
const LOST_ID = 'grant_total_lost';
const vaultGet = (id) => { try { return ctx.master?.get(id) ?? null; } catch { return null; } };
const vaultIds = (id) => { const v = vaultGet(id); return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []; };
const vaultPut = (id, value) => { ctx.master.set(id, value); };
const vaultTry = (id, value) => { try { vaultPut(id, value); return true; } catch { return false; } };
const sealedStart = () => vaultGet(START_ID)?.on === true;
const startsTotal = () => ctx.config?.permissions?.startTotal === true && sealedStart();
// The switch, sealed when it is turned on with the password (throws when the vault cannot take it, so the setting is not saved).
export function sealStartTotal(on) {
  if (on) vaultPut(START_ID, { on: true });
  else { vaultTry(START_ID, { on: false }); vaultTry(LOST_ID, null); }
}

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
  // Called before the vault closes on a lock: the chats that were given «total» and still hold it become the list to give back.
  // Only chats in the vault's own list count: a row someone wrote as 'total' in the database never gets in.
  function sealBeforeLock() {
    try {
      if (!ctx.master?.unlocked()) return;
      const held = vaultIds(HELD_ID);
      const now = held.filter((id) => sessions.get(id)?.permission === 'total');
      if (!now.length) return;
      vaultPut(LOST_ID, [...new Set([...vaultIds(LOST_ID), ...now])]);
      vaultPut(HELD_ID, held.filter((id) => !now.includes(id)));
    } catch (error) { log(`acceso: ${error.message}`); }
  }
  // Every grant of every chat goes (Orb locked). → how many chats lost one.
  async function revokeAll(why = 'bloqueo') {
    // Only a lock may give «total» back: a new password revokes for good, and so does a second lock with nothing held.
    const byLock = String(why).startsWith('bloqueo');
    if (byLock) sealBeforeLock();
    else { vaultTry(LOST_ID, null); vaultTry(HELD_ID, null); }
    const rows = board.all("SELECT id FROM sessions WHERE kind = 'chat' AND (permission = 'total' OR android = 1)");
    for (const { id } of rows) {
      const s = sessions.get(id); if (!s) continue;
      if (holdsTotal(s)) { sessions.update(s.id, { permission: before(s) }); audit(s, 'totalOff', why); }
      if (Number(s.android) === 1) { sessions.update(s.id, { android: 0 }); audit(s, 'androidOff', why); }
      halt(s);
    }
    try { await android?.stopServer(); } catch (error) { log(`android: ${error.message}`); }
    return rows.length;
  }
  // «total» for a chat, remembering what it had (taking it back returns to that). why: what the log says.
  const give = (s, why) => {
    vaultPut(HELD_ID, [...new Set([...vaultIds(HELD_ID), s.id])]);
    board.settingJson(`grant_prev:${s.id}`, s.permission);
    const out = sessions.update(s.id, { permission: 'total' });
    audit(s, 'totalOn', why);
    return out;
  };
  return {
    revokeAll,
    sealBeforeLock,
    // A chat made in this PC's window while «Empezar los chats con acceso total» is on (the caller checks who asks).
    startTotal(id) {
      if (!startsTotal()) return null;
      const s = sessions.get(id);
      return s && s.kind === 'chat' && !holdsTotal(s) ? give(s, 'inicio') : null;
    },
    // Orb started with its vault open (no lock in between): a chat holds «total» only while the vault's own list says it was
    // given. A row written as 'total' in the database, and the «total» of an Orb older than 3.9.3 (which opened far less),
    // go back like at a lock; the owner gives it again with the password. → how many chats lost it.
    verifyAtStart() {
      if (!ctx.master?.unlocked()) return 0;
      const held = new Set(vaultIds(HELD_ID)); let n = 0;
      for (const { id } of board.all("SELECT id FROM sessions WHERE kind = 'chat' AND permission = 'total'")) {
        const s = sessions.get(id);
        if (s && !held.has(id)) { sessions.update(s.id, { permission: before(s) }); audit(s, 'totalOff', 'inicio (sin sello)'); halt(s); n++; }
      }
      return n;
    },
    // Orb unlocked: the chats that lost «total» to the last lock get it back, only while the setting is on and sealed. Any
    // other chat holding «total» now was written as such while Orb was locked, and goes back like at a lock.
    restoreAfterUnlock() {
      const ids = vaultIds(LOST_ID);
      vaultTry(LOST_ID, null);
      const verified = startsTotal() ? new Set(ids) : new Set();
      for (const { id } of board.all("SELECT id FROM sessions WHERE kind = 'chat' AND permission = 'total'")) {
        const s = sessions.get(id);
        if (s && !verified.has(id)) { sessions.update(s.id, { permission: before(s) }); audit(s, 'totalOff', 'desbloqueo (sin sello)'); halt(s); }
      }
      let n = 0;
      for (const id of verified) {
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
        if (g === 'total' && holdsTotal(s)) { vaultTry(HELD_ID, vaultIds(HELD_ID).filter((x) => x !== s.id)); const out = sessions.update(s.id, { permission: before(s) }); audit(s, 'totalOff'); halt(s); return out; }
        if (g === 'android' && Number(s.android) === 1) { const out = sessions.update(s.id, { android: 0 }); audit(s, 'androidOff'); halt(s); return out; }
        return s;
      }
    }
  };
}
