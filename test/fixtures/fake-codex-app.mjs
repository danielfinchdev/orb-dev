// A minimal "codex app-server" (JSON-RPC over stdio) to test src/agents/codex.mjs. Run as `node fake-codex-app.mjs
// app-server -c …` (Node is the executable; the script is never started as a program). Keywords in the turn's text:
//   PERMISO  asks item/commandExecution/requestApproval for "git push origin main"
//   ESPERA   works until turn/interrupt or turn/steer arrives
//   LIMITE   the account hits its usage limit (rate limits + failed turn with usageLimitExceeded)
//   FALLA    the turn fails with an error
//   MARCADO  asks approval for a command carrying the no-op of Orb's hook
//   GANCHOFALLA  reports that the hook given by command line failed to run, then waits
//   NEGADA   announces FAKE_CMD as a command, asks its approval and completes it as the answer says
//            (NEGADACORRE: it runs all the same)
//   SINPREGUNTA  announces FAKE_CMD and runs it unasked (SALIDA: with output; FIN: only its end; MUDA: nothing; TURNO:
//            the turn just ends)
//   REVISOR  the automatic reviewer refuses FAKE_CMD ("riesgo de borrar") and the command ends declined (REVISORSI: it approves)
// FAKE_READINESS: what windowsSandbox/readiness answers (default «ready»; «error»: the method is not known).
// FAKE_HOOKS: hooks/list answers with the hook of the command line («otro»: without it; «error»: an error, as an older Codex).
// FAKE_SANDBOX: JSON put as the effective "sandbox" in the answer of thread/start, resume and fork (a string or an object).
// FAKE_NO_PROFILES: ends at once when the command line carries Orb's permissions profiles, as an older Codex does.
// FAKE_PROFILE: the id put as activePermissionProfile in the answer of thread/start, resume and fork.
// Every message received (and the command line) goes to FAKE_LOG when it is set.
import fs from 'node:fs';
import readline from 'node:readline';

const sandbox = { ...(process.env.FAKE_SANDBOX ? { sandbox: JSON.parse(process.env.FAKE_SANDBOX) } : {}), ...(process.env.FAKE_PROFILE ? { activePermissionProfile: { id: process.env.FAKE_PROFILE } } : {}) };
const log = (m) => { if (process.env.FAKE_LOG) fs.appendFileSync(process.env.FAKE_LOG, `${JSON.stringify(m)}\n`); };
// FAKE_ONE_CHUNK: everything written in one go (the answer to turn/start and the whole turn), as a busy pipe delivers it.
let pending = null;
const write = (m) => {
  const line = `${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`;
  if (process.env.FAKE_ONE_CHUNK !== '1') return void process.stdout.write(line);
  if (pending == null) { pending = ''; setImmediate(() => { const out = pending; pending = null; process.stdout.write(out); }); }
  pending += line;
};
const notify = (method, params) => write({ method, params });
log({ argv: process.argv.slice(2), codexHome: process.env.CODEX_HOME ?? null });
if (process.env.FAKE_NO_PROFILES && process.argv.some((a) => a.startsWith('permissions.orb_'))) { process.stderr.write('error: unknown variant `mxc`\n'); process.exit(2); }
let threadId = null; let n = 0; const waiting = new Map(); let wake = null;
const request = (method, params) => new Promise((resolve) => { const id = `srv-${++n}`; waiting.set(id, resolve); write({ id, method, params }); });

async function turn(turnId, text) {
  const done = (status, extra = {}) => notify('turn/completed', { threadId, turn: { id: turnId, status, ...extra } });
  notify('item/started', { threadId, item: { id: 'c1', type: 'commandExecution', command: 'ls' } });
  notify('item/completed', { threadId, item: { id: 'c1', type: 'commandExecution', command: 'ls', aggregatedOutput: 'a.txt\n', exitCode: 0 } });
  notify('item/completed', { threadId, item: { id: 'f1', type: 'fileChange', changes: [{ path: 'a.txt', kind: { type: 'add' } }] } });
  notify('item/completed', { threadId: 'otro-hilo', item: { id: 'x', type: 'agentMessage', text: 'esto es de un subagente' } });
  notify('thread/tokenUsage/updated', { threadId, tokenUsage: { last: { inputTokens: 900 }, total: { inputTokens: 1200, outputTokens: 80, cachedInputTokens: 100 }, modelContextWindow: 272000 } });
  notify('account/rateLimits/updated', { rateLimits: { primary: { usedPercent: 42, resetsAt: 2_000_000_000, windowDurationMins: 300 } } });
  let extra = '';
  if (/PERMISO/.test(text)) { const r = await request('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'c2', command: 'git push origin main' }); extra = ` decisión: ${r?.decision}`; }
  if (/MARCADO/.test(text)) { const r = await request('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'c3', command: '"powershell.exe" -Command \'$null=$null; git push origin main\'' }); extra = ` ${r?.decision}`; }
  const run = { id: 'c9', type: 'commandExecution', command: process.env.FAKE_CMD };
  const ran = () => notify('item/completed', { threadId, item: { ...run, status: 'completed', aggregatedOutput: 'x', exitCode: 0 } });
  if (/NEGADA/.test(text)) {
    notify('item/started', { threadId, item: run });
    const r = await request('item/commandExecution/requestApproval', { threadId, turnId, itemId: run.id, command: run.command });
    if (/NEGADACORRE/.test(text) || r?.decision !== 'decline') ran();
    else notify('item/completed', { threadId, item: { ...run, status: 'declined' } });
    extra = ` negada: ${r?.decision}`;
    // time for a correction or an interrupt to arrive
    const how = await new Promise((resolve) => { wake = resolve; setTimeout(() => resolve('nada'), 300); });
    if (/NEGADACORRE/.test(text)) { const stop = how === 'interrupt' ? how : await new Promise((resolve) => { wake = resolve; setTimeout(() => resolve('nada'), 5000); }); if (stop === 'interrupt') return done('interrupted'); }
    else if (how === 'interrupt') return done('interrupted');
    wake = null;
  }
  // SIEMPRE asks approval for FAKE_CMD without announcing it first (the guard may allow it then).
  if (/SIEMPRE/.test(text)) { const r = await request('item/commandExecution/requestApproval', { threadId, turnId, itemId: 'c8', command: run.command }); extra = ` siempre: ${r?.decision}`; }
  if (/SINPREGUNTA/.test(text)) {
    const stopped = new Promise((resolve) => { wake = (how) => { if (how === 'interrupt') resolve(true); }; setTimeout(() => resolve(false), /TURNO/.test(text) ? 50 : 5000); });
    notify('item/started', { threadId, item: run });
    if (/SALIDA/.test(text)) notify('item/commandExecution/outputDelta', { threadId, itemId: run.id, delta: 'x' });
    if (/FIN/.test(text)) ran();
    if (await stopped) return done('interrupted');
    wake = null;
  }
  if (/REVISOR/.test(text)) {
    notify('item/started', { threadId, item: run });
    const approved = /REVISORSI/.test(text);
    notify('item/autoApprovalReview/completed', { threadId, turnId, targetItemId: run.id, reviewId: 'r1', action: { type: 'command', command: run.command, cwd: 'x', source: 'shell' }, review: { status: approved ? 'approved' : 'denied', rationale: approved ? null : 'riesgo de borrar' } });
    if (approved) ran(); else notify('item/completed', { threadId, item: { ...run, status: 'declined' } });
  }
  if (/GANCHOFALLA/.test(text)) notify('hook/completed', { threadId, turnId, run: { source: 'sessionFlags', status: 'failed' } });
  if (/ESPERA|GANCHOFALLA/.test(text)) {
    const how = await new Promise((resolve) => { wake = resolve; setTimeout(() => resolve('nada'), 20000); });
    wake = null;
    if (how === 'interrupt') return done('interrupted');
    extra = ` corrección: ${how}`;
  }
  if (/LIMITE/.test(text)) {
    notify('account/rateLimits/updated', { rateLimits: { rateLimitReachedType: 'primary', primary: { usedPercent: 100, resetsAt: 2_000_000_000, windowDurationMins: 300 } } });
    return done('failed', { error: { message: "You've hit your usage limit", codexErrorInfo: 'usageLimitExceeded' } });
  }
  if (/FALLA/.test(text)) return done('failed', { error: { message: 'algo salió mal en Codex' } });
  notify('item/agentMessage/delta', { threadId, itemId: 'm1', delta: 'Codex: ' });
  notify('item/completed', { threadId, item: { id: 'm1', type: 'agentMessage', text: `Codex: ${text.split('\n')[0].slice(0, 60)}${extra}` } });
  done('completed');
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  log(m);
  if (m.id != null && !m.method) { waiting.get(m.id)?.(m.result); waiting.delete(m.id); return; }
  const { id, method, params = {} } = m;
  if (method === 'initialize') return write({ id, result: { userAgent: 'codex-falso/0.0' } });
  if (method === 'initialized') return;
  if (method === 'hooks/list' && process.env.FAKE_HOOKS === 'error') return write({ id, error: { code: -32601, message: 'method not found: hooks/list' } });
  if (method === 'hooks/list' && process.env.FAKE_HOOKS) {
    const command = JSON.parse(/command=("(?:[^"\\]|\\.)*")/.exec(process.argv.find((a) => a.startsWith('hooks.PreToolUse=')))[1]);
    const hooks = process.env.FAKE_HOOKS === 'otro' ? [] : [{ key: 'sesion:pre_tool_use:0:0', source: 'sessionFlags', command, currentHash: 'sha256:falso' }];
    return write({ id, result: { data: [{ cwd: params.cwds?.[0], hooks }] } });
  }
  if (method === 'windowsSandbox/readiness') return process.env.FAKE_READINESS === 'error' ? write({ id, error: { code: -32601, message: 'method not found' } }) : write({ id, result: { status: process.env.FAKE_READINESS ?? 'ready' } });
  if (method === 'thread/start') { threadId = 'hilo-nuevo'; return write({ id, result: { thread: { id: threadId }, model: params.model ?? 'gpt-falso', ...sandbox } }); }
  if (method === 'thread/resume' && process.env.FAKE_RESUME_ERROR) return write({ id, error: { code: -32600, message: process.env.FAKE_RESUME_ERROR } });
  if (method === 'thread/resume') { threadId = params.threadId; return write({ id, result: { thread: { id: threadId }, model: 'gpt-falso', ...sandbox } }); }
  if (method === 'thread/fork') { threadId = `copia-de-${params.threadId}`; return write({ id, result: { thread: { id: threadId }, model: 'gpt-falso' } }); }
  if (method === 'turn/start') { const turnId = `turno-${++n}`; write({ id, result: { turn: { id: turnId } } }); return void turn(turnId, params.input?.[0]?.text ?? ''); }
  // 3.6: compaction of the thread: answers at once, then works as a turn of its own with a contextCompaction item.
  if (method === 'thread/compact/start') {
    if (process.env.FAKE_NO_COMPACT === '1') return write({ id, error: { code: -32601, message: 'method not found: thread/compact/start' } });
    write({ id, result: {} });
    const turnId = `compacta-${++n}`;
    notify('turn/started', { threadId, turn: { id: turnId } });
    notify('item/started', { threadId, item: { id: 'cc1', type: 'contextCompaction' } });
    notify('thread/tokenUsage/updated', { threadId, tokenUsage: { last: { inputTokens: 300 }, total: { inputTokens: 300, outputTokens: 0 }, modelContextWindow: 272000 } });
    notify('item/completed', { threadId, item: { id: 'cc1', type: 'contextCompaction' } });
    // FAKE_COMPACT_SLOW_END: the compaction's turn ends a moment after its summary (as a busy pipe can deliver it).
    const end = () => notify('turn/completed', { threadId, turn: { id: turnId, status: 'completed' } });
    return void (process.env.FAKE_COMPACT_SLOW_END === '1' ? setTimeout(end, 300) : end());
  }
  if (method === 'turn/steer') { write({ id, result: {} }); return void wake?.(params.input?.[0]?.text ?? ''); }
  if (method === 'turn/interrupt') { write({ id, result: {} }); return void wake?.('interrupt'); }
  if (id != null) write({ id, error: { code: -32601, message: `método no soportado: ${method}` } });
});
