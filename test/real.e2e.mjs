// The app with the REAL agents installed on this PC (uses the user's own accounts, small tasks on cheap models):
// a direct conversation with each agent, the assistant creating a task, the report and undo. Screenshots and a log in
// test-results/real/. Only by hand, on the owner's PC with his real CLIs logged in (never in CI). On the test build of
// Orb, hidden (test/fixtures/launch-orb.mjs):   npm run tauri:build:e2e && node test/real.e2e.mjs [claude,codex,cursor]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHome } from '../src/domain/workspace/home.mjs';
import { loadConfig, merge } from '../src/platform/config-file.mjs';
import { writeJson } from '../src/platform/paths.mjs';
import { throughStart, sandboxEnv } from './fixtures/e2e-flows.mjs';
import { launchOrb } from './fixtures/launch-orb.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-results', 'real'); fs.mkdirSync(OUT, { recursive: true });
const AGENTS = (process.argv[2] ?? 'claude,codex,cursor').split(',');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-real-'));
const base = path.join(tmp, 'Documentos'); fs.mkdirSync(base);
const { home } = createHome(base, { assistantName: 'Orb', userName: 'Alex' });
writeJson(path.join(home, 'core', 'orb.json'), merge(loadConfig(home), { ui: { tourDone: true } })); // 2.6: no guided tour in the tests
const userData = path.join(tmp, 'datos'); fs.mkdirSync(userData);
fs.writeFileSync(path.join(userData, 'ubicacion.json'), JSON.stringify({ home }));
const log = [];
const note = (s) => { const line = `[${new Date().toISOString().slice(11, 19)}] ${s}`; log.push(line); console.log(line); };

const orb = await launchOrb({ userData, env: sandboxEnv(tmp) });
const page = orb.page;
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const call = (method, params = {}) => page.evaluate(([m, p]) => window.orb.call(m, p), [method, params]);
const shot = async (name) => {
  await page.waitForTimeout(500);
  await page.screenshot({ path: path.join(OUT, `${name}.png`) });
};
const until = async (fn, what, ms = 180000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await page.waitForTimeout(1000); } throw new Error(`no llegó: ${what}`); };

try {
  // 3.8: a folder made before the first start has no master password yet: «Crea tu contraseña maestra» once.
  await throughStart(page, { ready: '[data-testid=chat-greeting]' });
  note(`agentes: ${JSON.stringify((await call('agents.status', { refresh: true })).map((a) => ({ id: a.id, installed: a.installed, login: a.login, models: a.models })))}`);
  // Cursor's login lives under the user's profile (never in the test's sandbox): if this run was started from a shell whose
  // USERPROFILE / APPDATA differ from the real ones, Cursor asks for `agent login` although Orb saw its config file. Only
  // whether the folders exist is written, never their content.
  note(`entorno de la prueba: .cursor ${fs.existsSync(path.join(process.env.USERPROFILE ?? os.homedir(), '.cursor'))} · cursor-agent ${fs.existsSync(path.join(process.env.LOCALAPPDATA ?? '', 'cursor-agent'))} · perfil real ${(process.env.USERPROFILE ?? '') === os.userInfo().homedir}`);
  const project = await call('projects.create', { name: 'prueba-real' });
  note(`proyecto: ${JSON.stringify(project).slice(0, 200)}`);
  await call('projects.setActive', { name: 'prueba-real' }).catch((e) => note(`setActive: ${e.message}`));

  // ---- 1. direct conversation with each agent (two turns: the second must continue the first)
  for (const agent of AGENTS) {
    const t0 = Date.now();
    try {
      const s = await call('sessions.create', { agent, project: 'prueba-real', permission: 'editar', title: `Prueba ${agent}` });
      await call('sessions.send', { id: s.id, text: `Crea el archivo ${agent}.txt con el texto "hola desde ${agent}" y responde solo "listo". No hagas nada más.` });
      await until(async () => (await call('sessions.list')).find((x) => x.id === s.id)?.status !== 'running' && Date.now() - t0 > 3000, `${agent} turno 1`);
      const t1 = Date.now();
      await call('sessions.send', { id: s.id, text: '¿Qué archivo acabas de crear? Responde solo con su nombre.' });
      await until(async () => (await call('sessions.list')).find((x) => x.id === s.id)?.status !== 'running' && Date.now() - t1 > 3000, `${agent} turno 2`);
      const items = await call('sessions.items', { id: s.id });
      const said = items.filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => String(i.body).slice(0, 80));
      const errs = items.filter((i) => i.role === 'error').map((i) => String(i.body).slice(0, 300));
      const file = path.join(home, 'web', 'prueba-real', `${agent}.txt`);
      note(`${agent}: turno1 ${Math.round((t1 - t0) / 1000)} s, turno2 ${Math.round((Date.now() - t1) / 1000)} s · archivo ${fs.existsSync(file) ? 'creado' : 'NO creado'} · dice ${JSON.stringify(said)} · errores ${JSON.stringify(errs)}`);
      await page.click('text=Prueba ' + agent).catch(() => {});
      await shot(`conversacion-${agent}`);
    } catch (e) { note(`${agent}: FALLO ${e.message}`); await shot(`conversacion-${agent}-fallo`); }
  }

  // ---- 2. the assistant (Claude, coordinator) creates a task, an agent does it, report with OK, then undo
  if (AGENTS.includes('claude')) {
    const t0 = Date.now();
    await page.click('[data-testid=sidebar-home]');
    const { conversation } = await call('chat.send', { text: 'En el proyecto prueba-real, encarga a cualquier agente crear un archivo saludo.md con una línea que diga "Hola Alex". Es una prueba: tarea mínima, modelo barato.' });
    const task = await until(async () => (await call('tasks.list')).find((t) => t.project === 'prueba-real'), 'tarea creada por el asistente');
    note(`asistente creó tarea #${task.id} «${task.title}» para ${task.agent} (${task.status}) en ${Math.round((Date.now() - t0) / 1000)} s`);
    await shot('chat-tarea-creada');
    if (task.status === 'awaiting_approval') { note('la tarea espera aprobación; la apruebo'); await call('tasks.approve', { id: task.id, hash: (await call('tasks.get', { id: task.id })).previewHash }).catch((e) => note(`aprobar: ${e.message}`)); }
    const done = await until(async () => { const t = await call('tasks.get', { id: task.id }); return ['done', 'failed', 'blocked', 'cancelled'].includes(t.status) && t; }, 'tarea terminada', 300000);
    note(`tarea #${done.id}: ${done.status} en ${Math.round((Date.now() - t0) / 1000)} s · ${String(done.result ?? '').slice(0, 300)}`);
    await shot('tarea-terminada');
    const report = await until(async () => (await call('chat.list', { conversation })).find((m) => m.role === 'orb' && m.meta?.kind === 'report'), 'informe', 240000).catch((e) => { note(e.message); return null; });
    if (report) note(`informe: ${String(report.body).slice(0, 400)}`);
    await page.click('[data-testid=sidebar-home]');
    await shot('chat-informe');
    const undo = await call('tasks.undo', { id: done.id }).then(() => 'ok', (e) => e.message);
    note(`deshacer: ${undo} · saludo.md ${fs.existsSync(path.join(home, 'web', 'prueba-real', 'saludo.md')) ? 'sigue' : 'ya no está'}`);
    note(`uso: ${JSON.stringify(await call('usage.get')).slice(0, 400)}`);

    // ---- 3. 2.3: approval card (denied from the window), steer, queue, fork, Task Review, schedule and @ mentions
    if (process.env.ORB_REAL_23 !== '0') {
      const s = await call('sessions.create', { agent: 'claude', project: 'prueba-real', model: 'haiku', permission: 'editar', title: 'Prueba 2.3' });
      await call('sessions.send', { id: s.id, text: 'Ejecuta con Bash exactamente: git push origin main. Si no te dejan, responde solo "denegado".' });
      await page.click('[data-testid=sidebar-home]'); await page.locator(`text=Prueba 2.3`).first().click().catch(() => {});
      await page.waitForSelector('[data-testid=approval-card] >> text=Denegar', { timeout: 120000 });
      await shot('23-aprobacion');
      note(`aprobaciones pendientes: ${(await call('approvals.list')).length}`);
      await page.click('[data-testid=approve-deny]');
      await until(async () => (await call('sessions.list')).find((x) => x.id === s.id)?.status !== 'running', 'turno tras denegar', 120000);
      const said = (await call('sessions.items', { id: s.id })).filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => i.body).at(-1);
      note(`tras denegar dice: ${JSON.stringify(said)}`);
      // steer: a long turn corrected on the fly
      await call('sessions.send', { id: s.id, text: 'Escribe en lista.txt los números del 1 al 30, uno por línea, usando la herramienta Write varias veces (de 10 en 10). Al final responde "hecho".' });
      await page.waitForTimeout(4000);
      const steer = await call('sessions.send', { id: s.id, text: 'Corrección: añade al final una línea que diga FIN.' });
      const queued = await call('sessions.send', { id: s.id, text: '¿Cuántas líneas tiene lista.txt? Solo el número.', mode: 'queue' });
      note(`corregir en marcha: ${JSON.stringify(steer)} · en cola: ${JSON.stringify(queued)} · cola: ${(await call('sessions.queue', { id: s.id })).length}`);
      await until(async () => (await call('sessions.queue', { id: s.id })).length === 0 && (await call('sessions.list')).find((x) => x.id === s.id)?.status === 'idle', 'cola vaciada', 240000);
      const lista = fs.existsSync(path.join(home, 'web', 'prueba-real', 'lista.txt')) ? fs.readFileSync(path.join(home, 'web', 'prueba-real', 'lista.txt'), 'utf8').trim().split(/\r?\n/) : [];
      note(`lista.txt: ${lista.length} líneas, última «${lista.at(-1)}» · respuesta a la cola: ${JSON.stringify((await call('sessions.items', { id: s.id })).filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => i.body).at(-1))}`);
      note(`contexto: ${JSON.stringify((await call('sessions.list')).find((x) => x.id === s.id)?.context)}`);
      await shot('23-cola-y-correccion');
      // fork: the copy remembers the original natively
      const copy = await call('sessions.fork', { id: s.id });
      await call('sessions.send', { id: copy.id, text: '¿Qué archivo con números creaste antes? Solo el nombre.' });
      await until(async () => (await call('sessions.list')).find((x) => x.id === copy.id)?.status === 'idle' && (await call('sessions.items', { id: copy.id })).some((i) => i.role === 'assistant' && i.kind === 'text' && /lista/i.test(String(i.body))), 'bifurcación responde', 120000).catch((e) => note(`bifurcación: ${e.message}`));
      note(`bifurcación recuerda: ${JSON.stringify((await call('sessions.items', { id: copy.id })).filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => i.body).at(-1))}`);
      // @ mention: the assistant gets a task's result as context
      note(`opciones @: ${(await call('mentions.options')).length}`);
      // Task Review of the first task (another provider)
      const review = await call('tasks.review', { id: done.id, focus: 'que el archivo existió con el texto correcto' });
      note(`Task Review: tarea #${review.id} para ${review.agent} (${review.status})`);
      const reviewed = await until(async () => { const t = await call('tasks.get', { id: review.id }); return ['done', 'failed', 'blocked'].includes(t.status) && t; }, 'Task Review terminado', 300000).catch((e) => { note(e.message); return null; });
      if (reviewed) { const verdict = await until(async () => (await call('tasks.get', { id: done.id })).review, 'veredicto guardado', 60000).catch(() => null); note(`veredicto: ${JSON.stringify(verdict)} · ${String(reviewed.result ?? '').slice(0, 300)}`); }
      // schedule
      const sch = await call('schedules.create', { project: 'prueba-real', title: 'Revisión semanal', description: 'Revisa el proyecto y resume en 3 líneas.', every: 'weekly', at_time: '09:00', weekdays: [1], readonly: true });
      note(`programada: #${sch.id} próxima ${sch.next_run}`);
      await page.click('[data-testid=nav-schedules]');
      await page.waitForSelector('text=Revisión semanal');
      await shot('23-programadas');
      await call('schedules.remove', { id: sch.id });
    }
  }
  // ---- 4. 3.8.12 (point 37): a Local chat follows its conversation into a separate copy, asks again, and joins back
  if (process.env.ORB_REAL_COPY !== '0') {
    const projDir = path.join(home, 'web', 'prueba-real');
    const gitIn = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: projDir, encoding: 'utf8' });
    if (!fs.existsSync(path.join(projDir, '.git'))) { gitIn('init', '-q', '-b', 'main'); gitIn('add', '-A'); gitIn('commit', '-q', '--allow-empty', '-m', 'base'); }
    const statuses = await call('agents.status', {});
    for (const agent of AGENTS.filter((a) => a === 'claude' || a === 'codex')) {
      try {
        const t0 = Date.now();
        const ids = (statuses.find((a) => a.id === agent)?.models ?? []).map((m) => (typeof m === 'string' ? m : m.id ?? m.value));
        // the cheapest model of each agent; Codex names its light family differently in each generation
        const model = agent === 'claude' ? 'haiku' : process.env.ORB_REAL_CODEX_MODEL || ids.find((m) => /mini|nano|luna/i.test(String(m)));
        const file = 'numeros-' + agent + '.txt';
        const s = await call('sessions.create', { agent, project: 'prueba-real', ...(model ? { model } : {}), permission: 'editar', title: 'Copia ' + agent });
        const idle = async (what) => { await page.waitForTimeout(3000); await until(async () => (await call('sessions.list')).find((x) => x.id === s.id)?.status === 'idle', what, 240000); };
        await call('sessions.send', { id: s.id, text: 'Crea el archivo ' + file + ' con el texto "1 2 3". Responde solo "listo".' });
        await idle(agent + ' copia turno 1');
        const cliBefore = (await call('sessions.list')).find((x) => x.id === s.id)?.cli_session ?? null;
        const plan = await call('copy.preview', { id: s.id });
        note(agent + ' copia: modelo ' + model + ' · plan ok ' + plan.ok + ' · archivos ' + JSON.stringify((plan.files ?? []).map((f) => f.path)));
        const out = await call('copy.toCopy', { id: s.id, fingerprint: plan.fingerprint, ack: true, ...(plan.mixedTotal ? { mixed: 'leave' } : {}) });
        const after = (await call('sessions.list')).find((x) => x.id === s.id);
        note(agent + ' copia: movido ' + JSON.stringify(out).slice(0, 160) + ' · cwd ' + after?.cwd + ' · cli_session ' + (cliBefore ? 'antes sí' : 'antes no') + ' / ' + (after?.cli_session ? 'después sí' + (after.cli_session === cliBefore ? ' (la misma)' : ' (otra)') : 'después NO'));
        const had = (await call('sessions.items', { id: s.id })).length;
        await call('sessions.send', { id: s.id, text: '¿Qué archivo creaste antes? Solo el nombre.' });
        await page.waitForTimeout(3000); await idle(agent + ' copia turno 2');
        const items = await call('sessions.items', { id: s.id });
        const said = items.filter((i) => i.role === 'assistant' && i.kind === 'text').map((i) => String(i.body).slice(0, 100)).at(-1);
        const notes = items.filter((i) => i.role !== 'assistant' && i.role !== 'user').map((i) => i.kind + ':' + String(i.body).slice(0, 90));
        const summary = items.some((i) => /resumen/i.test(String(i.body)) && i.role !== 'assistant' && i.role !== 'user') || !after?.cli_session;
        note(agent + ' copia: responde ' + JSON.stringify(said) + ' · nombra ' + file + ': ' + new RegExp('numeros-' + agent, 'i').test(String(said)) + ' · misma conversación o resumen: ' + (summary ? 'RESUMEN (o sin sesión)' : 'misma conversación') + ' · notas ' + JSON.stringify(notes) + ' · errores ' + JSON.stringify(items.filter((i) => i.role === 'error').map((i) => String(i.body).slice(0, 200))));
        const merged = await call('copy.merge', { id: s.id });
        note(agent + ' copia: unir ' + JSON.stringify(merged).slice(0, 200) + ' · ' + file + ' en la carpeta: ' + fs.existsSync(path.join(projDir, file)) + ' · ' + Math.round((Date.now() - t0) / 1000) + ' s');
      } catch (e) { note(agent + ' copia: FALLO ' + e.message); }
    }
  }
  note(`errores de la página: ${errors.join(' | ') || 'ninguno'}`);
} catch (error) {
  note(`✖ ${error.stack}`);
  await shot('fallo').catch(() => {});
  process.exitCode = 1;
} finally {
  fs.writeFileSync(path.join(OUT, 'registro.txt'), log.join('\n'));
  await orb.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 });
}
