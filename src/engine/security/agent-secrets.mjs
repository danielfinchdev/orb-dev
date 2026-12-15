// An agent asks for a secret (an API token, a password for one command) with orb_request_secret, naming that command.
// The window of this PC shows a private card in that chat with the exact command and folder; the user types the value
// there (or uses one saved in the vault, or saves the one typed, both with the master password) and the ENGINE runs the
// command with it (agent-command.mjs). The agent gets the command's output with the value hidden: never the value, nor
// anything it could trade for it. The value goes to no chat, log, bitácora, database or phone.
// The command is the agent's choice, so the guard judges it like any command of that chat, and what the command does with
// the value is what the user accepts on the card (docs/architecture/28-security.md).
// A request still waiting, and a command still running, go when Orb locks or its password changes, when the chat's agent
// is closed or stopped, and when the engine stops.
// The card and its answer are this PC's only (permissions.mjs: secrets.* 'pc'; the event is not one a phone gets).
import { ctx, tr } from '../../platform/context.mjs';
import { ENV_NAME } from '../../domain/security/connector-secrets.mjs';
import { decide } from '../../domain/security/guard.mjs';
import { oneLine } from '../../shared/text.mjs';
import { RUN_MINUTES, RUN_MINUTES_MAX, checkCommand, commandLine, folderInside, findProgram, steersPrograms, runWithSecret } from './agent-command.mjs';

export const ASK_MS = 5 * 60_000; // how long the agent waits for the user
export const MAX_VALUE = 8 * 1024;
const PER_SESSION = 3; // requests waiting or running at once in one chat
// the master-password check of a typed value counts no try in the vault, so the card would be an
// oracle with no waits for whoever could answer cards (an injected script in the window, with an agent asking again and
// again). At most this many values checked in that time; then the card says to wait.
export const MASTER_CHECKS = 6;
export const MASTER_CHECKS_MS = 10 * 60_000;

// Whether a typed value is the master password (checked in the vault, no try counted, nothing kept).
async function isMaster(m, value) {
  if (!m?.isPassword) return false;
  try { return (await m.isPassword(value)) === true; } catch { return false; }
}
const userError = (key, vars) => Object.assign(new Error(tr(key, vars)), { userFacing: true });

// The guard's word on a command of this chat, as if its agent ran it.
export function guardOf(s, { line, cwd }) {
  return decide({ permission: s.permission, tool: 'Bash', kind: 'execute', command: line, internalDir: ctx.paths?.internal, cwd, lang: ctx.config?.language, projectDir: s.project ? s.cwd : null, userAsked: [] });
}

// What the agent is told when its command is over.
function report(name, r) {
  if (r.error) return tr('msg.secrets.noStart', { error: r.error });
  const head = r.stopped ? tr(`msg.secrets.stopped.${r.stopped}`) : tr('msg.secrets.ran', { code: r.code ?? '?' });
  return [head, tr('msg.secrets.hidden', { name }), ...(r.stdout ? ['--- stdout ---', r.stdout] : []), ...(r.stderr ? ['--- stderr ---', r.stderr] : [])].join('\n');
}

// sessions: the engine's (get, addItem); session(id): that chat as its turn runs it now; master(): the vault (ctx.master).
export function createSecretRequests({ sessions, master, session = (id) => sessions.get(id), emit = () => {}, log = () => {}, askMs = ASK_MS, now = Date.now, guard = guardOf, run = runWithSecret }) {
  let seq = 0;
  let checks = []; // when each typed value was checked against the master password
  const mayCheck = () => {
    const t = now();
    checks = checks.filter((at) => t - at < MASTER_CHECKS_MS);
    if (checks.length >= MASTER_CHECKS) return false;
    checks.push(t); return true;
  };
  const pending = new Map(); // id -> the request waiting for the user
  const running = new Map(); // id -> { session, stop }
  const view = (r) => {
    let saved = false; let canSave = false;
    try { const m = master(); canSave = Boolean(m?.unlocked() && m.hasPassword()); saved = canSave && m.agentHas(r.name) === true; } catch { saved = false; }
    return { id: r.id, session: r.session, agent: r.agent, name: r.name, reason: r.reason, saved, canSave, command: r.line, program: r.file, cwd: r.cwd, env: r.envName, minutes: r.minutes, warning: r.warning };
  };
  const finish = (r, result) => {
    if (pending.get(r.id) !== r) return;
    pending.delete(r.id); clearTimeout(r.timer);
    emit('secret:done', { id: r.id, session: r.session });
    r.done(result);
  };
  const must = (id) => { const r = pending.get(Number(id)); if (!r) throw userError('msg.secrets.gone'); return r; };
  // May this command run for this chat? → the guard's warning ('' for none), or throws the refusal.
  const judge = (s, command) => {
    if (s.permission === 'leer' || s.permission === 'plan') throw userError('msg.secrets.readOnly');
    const verdict = guard(s, command);
    if (verdict.decision === 'deny') throw userError('msg.secrets.denied', { reason: verdict.reason });
    return verdict.decision === 'ask' || verdict.auto ? String(verdict.reason) : '';
  };
  // The card may have waited for minutes: the chat's permission, the rails, the folder and the program as they are now.
  // A request that may no longer run ends here, and both the agent and the card are told why.
  const stillGood = (r) => {
    try {
      const s = session(r.session);
      if (!s) throw userError('msg.secrets.gone');
      judge(s, r);
      if (folderInside(s.cwd, r.cwd) !== r.cwd) throw userError('msg.secrets.badCwd');
      if (findProgram(r.program) !== r.file) throw userError('msg.secrets.noProgram', { program: r.program });
    } catch (error) { finish(r, error.message); throw error; }
  };
  const wipe = (why = 'locked', only = null) => {
    const mine = (x) => only == null || x.session === only;
    for (const r of [...pending.values()].filter(mine)) finish(r, tr(`msg.secrets.cancelled.${why}`, { name: r.name }));
    for (const job of [...running.values()].filter(mine)) job.stop(why);
  };

  return {
    // The agent's tool (the engine resolves its session from its signed grant, never from an argument). → text for it
    request(s, args = {}) {
      if (!s) throw userError('msg.secrets.noChat');
      const name = String(args.name ?? '');
      if (!ENV_NAME.test(name) || name.length > 64) throw userError('msg.secrets.badName');
      const reason = oneLine(String(args.reason ?? ''), 300);
      if (!reason) throw userError('msg.secrets.noReason');
      const command = checkCommand(args.program, args.args ?? []);
      if (!command) throw userError('msg.secrets.badCommand');
      const envName = args.env == null ? null : String(args.env);
      if ((envName == null) === (args.stdin !== true)) throw userError('msg.secrets.badPass');
      if (envName != null && (!ENV_NAME.test(envName) || envName.length > 64 || steersPrograms(envName))) throw userError('msg.secrets.badEnv');
      const minutes = args.timeout_minutes ?? RUN_MINUTES;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > RUN_MINUTES_MAX) throw userError('msg.secrets.badMinutes', { max: RUN_MINUTES_MAX });
      const cwd = s.cwd ? folderInside(s.cwd, args.cwd == null ? '.' : String(args.cwd)) : null;
      if (!cwd) throw userError('msg.secrets.badCwd');
      const line = commandLine(command.program, command.args);
      const warning = judge(s, { line, cwd });
      const file = findProgram(command.program);
      if (!file) throw userError('msg.secrets.noProgram', { program: command.program });
      const sid = String(s.id);
      if ([...pending.values(), ...running.values()].filter((r) => r.session === sid).length >= PER_SESSION) throw userError('msg.secrets.tooMany');
      return new Promise((resolve) => {
        const r = { id: ++seq, session: sid, agent: String(s.agent ?? ''), name, reason, ...command, line, file, cwd, envName, minutes, warning, done: resolve, timer: null };
        r.timer = setTimeout(() => finish(r, tr('msg.secrets.noAnswer', { name })), askMs); r.timer.unref?.();
        pending.set(r.id, r);
        log(`secreto: pedido ${name} · chat ${r.session}`);
        try { sessions.addItem(r.session, 'system', 'status', tr('msg.secrets.asked', { name })); } catch { /* the chat went */ }
        emit('secret:request', view(r));
      });
    },
    // The window's list (also after a reload).
    pending: () => [...pending.values()].map(view),
    // The user's answer on the card: a value typed now (and saved, if asked), or the one saved in the vault.
    // unlock: the password token of this very action; the vault spends it to open or seal the saved one.
    async answer({ id, value, save = false, saved = false, unlock }) {
      const r = must(id);
      // checked first, so a command that may not run spends no token and saves nothing
      stillGood(r);
      let secret;
      if (saved) {
        try { secret = master()?.agentGet(unlock, r.name); } catch { throw userError('msg.master.needUnlock'); }
        if (typeof secret !== 'string' || !secret) throw userError('msg.secrets.noSaved');
      } else {
        secret = typeof value === 'string' ? value : '';
        if (!secret || secret.length > MAX_VALUE || secret.includes('\0')) throw userError('msg.secrets.badValue');
        if (save && !master()?.hasPassword()) throw userError('msg.secrets.noMaster');
        // Orb never asks for its master password on this card: a card that gets it (a tricked user) refuses it.
        if (!mayCheck()) { log('secreto: demasiadas respuestas seguidas; se espera'); throw userError('msg.secrets.wait'); }
        if (await isMaster(master(), secret)) throw userError('msg.secrets.isMaster');
        if (pending.get(r.id) !== r) throw userError('msg.secrets.gone');
        stillGood(r);
        if (save) { try { master().agentSet(unlock, r.name, secret); } catch { throw userError('msg.master.needUnlock'); } }
      }
      // from here the request is the running command: it cannot be answered twice
      pending.delete(r.id); clearTimeout(r.timer);
      const job = run({ program: r.program, args: r.args, cwd: r.cwd, envName: r.envName, secret, timeoutMs: r.minutes * 60_000 });
      secret = null;
      running.set(r.id, { session: r.session, stop: job.stop });
      emit('secret:done', { id: r.id, session: r.session });
      log(`secreto: usado ${r.name} en un comando · chat ${r.session}${save ? ' · guardado en la bóveda' : saved ? ' · de la bóveda' : ''}`);
      job.done.then((result) => {
        running.delete(r.id);
        log(`secreto: comando terminado (${result.stopped ?? result.code ?? 'sin arrancar'}) · chat ${r.session}`);
        r.done(report(r.name, result));
      });
      return true;
    },
    decline({ id }) { const r = must(id); log(`secreto: rechazado ${r.name} · chat ${r.session}`); finish(r, tr('msg.secrets.declined', { name: r.name })); return true; },
    // Orb locked or its password changed, or the engine stops: nothing waits and nothing keeps running with a secret.
    wipe,
    // The same for one chat: its agent was closed or stopped.
    closeSession: (id) => wipe('closed', String(id))
  };
}
