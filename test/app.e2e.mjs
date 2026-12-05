// End-to-end test of the desktop app with fake agents (no real CLI or account needed).
// Runs the real Orb on Tauri (its test build, window hidden, driven over CDP: test/fixtures/launch-orb.mjs; Windows:
// npm run tauri:build:e2e && npm run test:app), goes through the first run, the assistant's chat (which creates a task
// through the MCP server), a task run, a direct conversation and every view. Screenshots go to test-results/.
// What would show something on the desktop is not done here (the window stays hidden): picking a folder in Windows'
// dialog, maximising, and opening an editor or a terminal (their plans: cargo test › tools.rs).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import http from 'node:http';
import { throughStart, sandboxEnv, TEST_MASTER } from './fixtures/e2e-flows.mjs';
import { launchOrb } from './fixtures/launch-orb.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'test-results');
fs.mkdirSync(OUT, { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-e2e-'));
const base = path.join(tmp, 'Documentos'); fs.mkdirSync(base);
const fake = (name) => path.join(ROOT, 'test', 'fixtures', name);
// Playwright also watches the agents' hidden pages and tries to dismiss their alert() boxes, which the app already blocks.
process.on('unhandledRejection', (e) => { if (/No dialog is showing/.test(String(e?.message))) return; console.error(e); process.exitCode = 1; });

// 2.3: the fake agents live inside the engine (ORB_FAKE_AGENTS), so nothing is launched as a program.
const orb = await launchOrb({ userData: path.join(tmp, 'datos-app'), env: { ...sandboxEnv(tmp), ORB_DEFAULT_BASE: base, ORB_FAKE_AGENTS: fake('fake-live.mjs'), ORB_FAKE_UPDATE: '9.9.9', ORB_NO_UPDATE: '' } });
const errors = [];
const win = orb.page;
win.on('pageerror', (e) => errors.push(e.message));
win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await win.setViewportSize({ width: 1360, height: 860 });
const shot = (name) => win.screenshot({ path: path.join(OUT, `${name}.png`) });
const call = (method, params = {}) => win.evaluate(([m, p]) => window.orb.call(m, p), [method, params]);
const until = async (fn, what, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await win.waitForTimeout(200); } throw new Error(`no llegó: ${what}`); };
let step = 'inicio';
try {
  // ---- first run
  step = 'primer arranque';
  // 3.8: the welcome never sees the real C:\Orb (ORB_DEFAULT_BASE) nor this PC's backups (sandboxEnv).
  assert.ok(base.startsWith(os.tmpdir()), 'carpeta temporal');
  const button = (name) => win.getByRole('button', { name, exact: true });
  const dialogButton = (name) => win.getByRole('dialog').getByRole('button', { name, exact: true });
  // 3.7: the 3.5.1 welcome again: the assistant's name, what to call you, where its folder goes (3.8: already chosen,
  // C:\Orb on a real PC: ORB_DEFAULT_BASE here); 3.8: then «Ordenar carpetas» (only with folders of an earlier Orb) and
  // «Crea tu contraseña maestra» (mandatory); on Windows then «Preparando tu PC» (the official installers of what is
  // missing). No questions about people or uses.
  await win.waitForSelector('[data-testid=setup-datos]');
  await win.fill('[data-testid=setup-assistant]', 'Orbe');
  await win.fill('[data-testid=setup-user]', 'Ana');
  await win.locator('[data-testid=setup-target]', { hasText: path.join(base, 'Orb') }).waitFor();
  assert.ok(await win.isEnabled('[data-testid=setup-create]'), '3.8: la carpeta viene ya elegida');
  // «Cambiar ubicación…» opens Windows' own folder dialog (Rust): not clicked with the window hidden.
  assert.equal(await win.locator('[data-testid=setup-folder]').count(), 1, '«Cambiar ubicación…»');
  await win.waitForTimeout(500);
  await shot('01-bienvenida');
  await win.click('[data-testid=setup-create]');
  const screens = await throughStart(win, {
    ready: '[data-testid=chat-greeting]', thorough: true,
    onScreen: async (name) => {
      if (name === 'layout') { await win.waitForTimeout(400); await shot('01a-ordenar-carpetas'); }
      if (name === 'master') {
        await win.getByText('Crea tu contraseña maestra').waitFor();
        await win.locator('[data-testid=master-warning]').waitFor();
        await win.waitForTimeout(400); await shot('01a-contrasena-maestra');
      }
      if (name === 'prepare') { await win.getByText('Preparando tu PC').waitFor(); await win.waitForTimeout(800); await shot('01b-preparo-equipo'); }
    }
  });
  assert.ok(screens.includes('master'), `la contraseña maestra es obligatoria (pantallas: ${screens.join(' → ')})`);
  assert.equal(screens.includes('layout'), false, 'una carpeta nueva no tiene nada que ordenar');
  const ms = await call('master.state');
  assert.ok(ms.exists && !ms.locked, 'contraseña maestra creada y la ventana abierta');
  for (const sel of ['wizard-quien', 'wizard-para']) assert.equal(await win.locator(`[data-testid=${sel}]`).count(), 0, sel);
  // What 3.6 asked is done without asking: the user's name and this PC's time zone in the settings; backups on.
  const config = (await call('app.state')).config;
  assert.equal(config.assistantName, 'Orbe'); assert.equal(config.userName, 'Ana');
  assert.ok(config.tz, 'zona horaria del PC');
  assert.ok((await call('backup.status')).enabled, 'copias activas sin preguntar');
  const home = path.join(base, 'Orb');
  for (const f of ['core/orb.json', 'core/datos/orb.db', 'core/bitacora/GENERAL.md', 'core/mcp', 'windows', 'linux', 'ios', 'android', 'web', 'multi']) assert.ok(fs.existsSync(path.join(home, f)), `falta ${f}`);
  // The approval secret is kept encrypted by Windows (DPAPI, ORB2 in clave2.enc) and the plain file is gone.
  await until(() => fs.existsSync(path.join(home, 'core/datos/clave2.enc')), 'clave cifrada por Windows');
  assert.ok(fs.readFileSync(path.join(home, 'core/datos/clave2.enc')).subarray(0, 4).equals(Buffer.from('ORB2')), 'ORB2');
  assert.ok(!fs.existsSync(path.join(home, 'core/datos/clave.bin')), 'sin clave en texto plano');

  // ---- the guided tour (2.6): the robot starts it by itself on the first launch; one step forward, then «Saltar
  // tutorial»; it is remembered in the assistant's folder and never comes back on its own.
  step = 'tutorial guiado';
  await win.locator('[data-testid=tour]').waitFor({ timeout: 10000 });
  await win.locator('[data-testid=tour-counter]', { hasText: /^1 de \d+/ }).waitFor();
  await win.getByRole('button', { name: 'Siguiente', exact: true }).click();
  await win.locator('[data-testid=tour][data-step=chat]').waitFor();
  await win.locator('[data-testid=tour-counter]', { hasText: /^2 de \d+/ }).waitFor();
  await win.locator('[data-testid=tour] .tour-spot').waitFor();
  await win.waitForTimeout(500);
  await shot('01c-tutorial-guiado');
  await win.getByRole('button', { name: 'Saltar tutorial', exact: true }).click();
  await until(async () => (await win.locator('[data-testid=tour]').count()) === 0, 'tutorial cerrado');
  await until(async () => (await call('app.state')).config.ui.tourDone === true, 'tutorial recordado en orb.json');
  await win.waitForTimeout(1500);
  assert.equal(await win.locator('[data-testid=tour]').count(), 0, 'el tutorial no vuelve solo');
  await win.waitForTimeout(400);
  await shot('02-chat-vacio');

  // ---- fake agents
  step = 'agentes falsos';
  await call('config.save', { patch: { agents: { codex: { models: [] }, cursor: { enabled: false }, gemini: { enabled: false }, opencode: { enabled: false }, qwen: { enabled: false }, copilot: { enabled: false }, hermes: { enabled: false } } } });
  assert.equal((await call('agents.status', { refresh: true })).find((a) => a.id === 'claude').installed, true);

  // ---- a project from the chat's project control: a folder in the web category (the default) of the assistant's folder
  step = 'proyecto';
  await win.click('[data-testid=project-picker]');
  await win.getByRole('menuitem', { name: 'Crear proyecto' }).click();
  await win.getByRole('dialog').locator('input[type=text]').first().fill('webviaproject');
  await dialogButton('Crear').click();
  await until(async () => (await call('app.state')).activeProject?.name === 'webviaproject', 'proyecto activo');
  assert.ok(fs.existsSync(path.join(home, 'web', 'webviaproject', '.git')), 'D:\\Orb\\webviaproject');
  // A folder created by hand in the Explorer shows up as a project too.
  fs.mkdirSync(path.join(home, 'windows', 'hecha-a-mano'));
  await until(async () => (await call('projects.list')).some((p) => p.name === 'hecha-a-mano'), 'carpeta creada a mano');

  // ---- the assistant creates a task through MCP (identity "orb"), the scheduler runs it
  step = 'chat con el asistente';
  await win.fill('[data-testid=chat-input]', 'CREA_TAREA webviaproject');
  await win.keyboard.press('Enter');
  const task = await until(async () => (await call('tasks.list')).find((t) => t.title === 'Tarea del asistente'), 'tarea creada por el asistente');
  assert.equal(task.created_by, 'orb');
  const finished = await until(async () => { const t = await call('tasks.get', { id: task.id }); return ['done', 'failed', 'blocked'].includes(t.status) && t; }, 'tarea terminada', 30000);
  assert.equal(finished.status, 'done', finished.result);
  assert.ok(fs.existsSync(path.join(home, 'web', 'webviaproject', 'hecho-por-claude.txt')));
  assert.match(fs.readFileSync(path.join(home, 'core', 'bitacora', 'proyectos', 'webviaproject.md'), 'utf8'), /Tarea #\d+: Tarea del asistente/);

  // ---- the way back: review, report, OK
  step = 'informe y OK';
  // 3.2: in the conversation that asked for the task (the screen is that conversation since the first message).
  assert.ok(task.conversation_id, 'la tarea es de una conversación');
  const report = await until(async () => (await call('chat.list', { conversation: task.conversation_id })).find((m) => m.role === 'orb' && m.meta?.kind === 'report'), 'informe del asistente', 30000);
  assert.deepEqual(report.meta.tasks, [task.id]);
  await win.waitForSelector('[data-testid=report-actions] >> text=OK');
  await win.waitForTimeout(300);
  await shot('03-informe-con-ok');
  await win.locator('[data-testid=report-actions]').getByRole('button', { name: 'OK' }).click();
  await win.waitForSelector('text=Aceptado');
  assert.equal((await call('tasks.get', { id: task.id })).accepted, true);

  // ---- 3.8.3 («Auto»): a push the user asked for with their own words starts at once (the task carries the request);
  // what the user did not ask for in words (a payment) still waits for its explicit approval.
  step = 'aprobaciones';
  const asked = await call('tasks.create', { project: 'webviaproject', title: 'Publicar', description: 'haz push a producción', agent: 'codex' });
  assert.equal(asked.status, 'queued'); assert.deepEqual(asked.user_asked, ['publish']);
  const risky = await call('tasks.create', { project: 'webviaproject', title: 'Cobrar', description: 'haz el pago de la factura con la tarjeta', agent: 'codex' });
  assert.equal(risky.status, 'awaiting_approval');

  // ---- tasks view, undo
  step = 'vista tareas';
  await win.click('[data-testid=nav-tasks]');
  await win.getByRole('tab', { name: /Todas/ }).click();
  await win.getByRole('button', { name: /Tarea del asistente/ }).first().click();
  await win.waitForSelector('[data-testid=task-detail] >> text=Deshacer esta tarea');
  await win.waitForTimeout(300);
  await shot('04-tareas');
  // The tasks just created in that project (the push and the payment) may still be closing in the same folder: «Deshacer» is
  // refused while something works in it (by design), so wait for them and click again if the engine still says it is busy.
  await until(async () => (await call('tasks.list')).filter((t) => t.id !== task.id && t.project === 'webviaproject' && t.agent === 'codex').every((t) => !['queued', 'waiting', 'running'].includes(t.status)), 'tareas del proyecto asentadas');
  const gone = () => !fs.existsSync(path.join(home, 'web', 'webviaproject', 'hecho-por-claude.txt'));
  for (let i = 0; !gone() && i < 5; i++) {
    await win.getByRole('button', { name: 'Deshacer esta tarea' }).click();
    await dialogButton('Deshacer').click();
    // an accepted undo hides the button, so a second round would wait for a button that is gone: give this one time
    for (let j = 0; j < 75 && !gone(); j++) await win.waitForTimeout(200);
  }
  await until(gone, 'deshacer');

  // ---- direct conversation with Codex
  step = 'conversación directa';
  // 3.0: «Nuevo chat» opens a clean conversation with the assistant, no pop-up (clicked twice: still one view). The picker asks where: the project, so the agent works in its folder.
  // 3.6: from the «+» of the chat list.
  // The menu animates in (and may close on a late re-render on slow CI screens): reopen and retry.
  const newChat = async () => {
    for (let i = 0; ; i++) {
      try {
        if (!(await win.locator('[data-testid=new-chat-project-webviaproject]').isVisible())) await win.click('[data-testid=chats-new]');
        await win.click('[data-testid=new-chat-project-webviaproject]', { timeout: 5000 });
        break;
      } catch (e) { if (i >= 3) throw e; await win.keyboard.press('Escape'); await win.waitForTimeout(300); }
    }
    await win.locator('[data-testid=new-chat-project-webviaproject]').waitFor({ state: 'detached' });
    await win.waitForTimeout(200);
  };
  await newChat();
  await newChat();
  await win.waitForSelector('[data-testid=chat-input]');
  assert.equal(await win.locator('[role=dialog]').count(), 0, 'sin ventana emergente');
  await win.click('[data-testid=brain-picker]');
  // 2.6: the list comes folded: one group per agent (and «Recomendados» when there are any).
  assert.equal(await win.locator('[data-testid=brain-codex-default]').count(), 0, 'los grupos empiezan plegados');
  await win.click('[data-testid=brain-group-codex]');
  await win.locator('[data-testid=brain-codex-default]').waitFor();
  await shot('05a-nuevo-chat');
  await win.keyboard.press('Escape');
  // A direct conversation with Codex (the same screen as a task's conversation), opened from the menu.
  const direct = await call('sessions.create', { agent: 'codex', project: 'webviaproject', permission: 'editar', title: 'Hola Codex' });
  await call('sessions.send', { id: direct.id, text: 'Hola Codex, ¿qué hay en la carpeta?' });
  await win.getByText('Hola Codex', { exact: true }).first().click();
  await win.waitForSelector('[data-testid=session-input]');
  await win.waitForSelector('text=Codex empieza');
  await win.fill('[data-testid=session-input]', 'Y ahora sigue');
  await win.keyboard.press('Enter');
  await win.waitForSelector('text=Codex sigue');
  // The tool calls come folded under «Trabajó…»; unfolded, each call keeps its own folding row.
  await win.locator('[data-testid=worked-toggle]').first().click();
  await win.getByRole('button', { name: /Bash/ }).first().click();
  await win.waitForTimeout(300);
  await shot('05-conversacion-codex');

  // ---- the agent's browser: Claude opens a local page, types and presses a button; the little window shows it live
  step = 'navegador del agente';
  const site = http.createServer((_req, res) => { res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Prueba</title><body style="font:20px sans-serif;background:#eef"><h1>Web de prueba</h1><script>alert(\'ventana molesta\')</script><input id="q" placeholder="Escribe aquí"><input type="file" id="f"><button onclick="document.getElementById(\'r\').textContent=\'Recibido: \'+document.getElementById(\'q\').value;document.title=\'Enviado\'">Enviar</button><p id="r"></p></body>'); });
  await new Promise((r) => site.listen(0, '127.0.0.1', r));
  const browsing = await call('sessions.create', { agent: 'claude', project: 'webviaproject', permission: 'editar', title: 'Navegador' });
  await call('sessions.send', { id: browsing.id, text: `NAVEGA http://127.0.0.1:${site.address().port}/` });
  const pip = await until(() => orb.browser.contexts().flatMap((c) => c.pages()).find((w) => w.url().endsWith('pip.html')), 'ventanita del navegador');
  const navFile = path.join(home, 'web', 'webviaproject', 'navegador.txt');
  await until(() => fs.existsSync(navFile), 'el agente usó el navegador', 30000);
  const nav = fs.readFileSync(navFile, 'utf8');
  assert.match(nav, /button "Enviar"/, nav);
  assert.match(nav, /Recibido: Hola, navegador/, `escribir y pulsar en la página: ${nav}`);
  assert.match(nav, /captura: [1-9]\d{3,}/, 'captura de pantalla');
  assert.match(nav, /tecla no permitida/, 'solo teclas de la lista');
  assert.match(nav, /no sube archivos/, 'nunca abre el selector de archivos del equipo');
  await pip.waitForSelector('[data-testid=pip] img');
  await pip.waitForTimeout(500);
  await pip.screenshot({ path: path.join(OUT, '05b-ventanita-navegador.png') });
  // Hidden in this test (its place on screen and «always on top» are in the list of checks with a window); what it was
  // asked to do is in <data>\pip-e2e.jsonl.
  const pipLog = () => fs.readFileSync(path.join(tmp, 'datos-app', 'pip-e2e.jsonl'), 'utf8');
  await until(() => /"show":"normal"/.test(pipLog()), 'la ventanita se pide');
  await pip.getByRole('button', { name: 'Contraer' }).click();
  await until(() => /"show":"pildora"/.test(pipLog()), 'contraída');
  await pip.getByRole('button', { name: 'Mostrar' }).click();
  site.close();

  // ---- other views
  step = 'otras vistas';
  for (const [nav, name, wait] of [['nav-projects', '06-proyectos', 'webviaproject'], ['nav-agents', '07-agentes', 'Agentes y cuentas'], ['nav-memories', '08-bitacoras', 'Solo lectura'], ['memories-activity', '09-actividad', 'Creaste la tarea'], ['nav-tutorials', '08b-tutoriales', 'Preguntas frecuentes']]) {
    await win.click(`[data-testid=${nav}]`);
    await win.waitForSelector(`text=${wait}`);
    await win.waitForTimeout(400);
    await shot(name);
  }
  // Tutoriales (2.6): the search narrows the cards, a question unfolds, and the guided tour starts again from its button
  // (skipped here with Esc).
  await win.fill('[data-testid=help-search]', 'deshacer');
  await until(async () => (await win.locator('[data-testid^=tutorial-]').count()) < 10, 'la búsqueda filtra los tutoriales');
  await win.fill('[data-testid=help-search]', '');
  await until(async () => (await win.locator('[data-testid^=tutorial-]').count()) >= 10, 'sin búsqueda vuelven todos los tutoriales');
  // The first question comes open; another one unfolds with a click.
  await win.waitForSelector('text=Orb usa su programa oficial');
  await win.click('[data-testid=faq-2]');
  await win.waitForSelector('text=En la carpeta de Orb');
  await win.click('[data-testid=tour-replay]');
  await win.locator('[data-testid=tour]').waitFor();
  await win.keyboard.press('Escape');
  await until(async () => (await win.locator('[data-testid=tour]').count()) === 0, 'tutorial saltado con Esc');

  // ---- Ajustes: a window over the app, with its sections on the left and the developer's GitHub and the version below
  step = 'ajustes';
  await win.click('[data-testid=nav-settings]');
  await win.locator('[data-testid=settings-dialog]').getByText('Nombre del asistente', { exact: true }).waitFor();
  await win.waitForTimeout(400);
  await shot('10-ajustes');
  // 3.6: six sections; some of the old ones are now a part of one (clicked under its name in the menu).
  const PARTS = { actualizaciones: ['general', 'actualizaciones'], tareas: ['agentes'], experto: ['avanzado', 'experto'], contribuye: ['acerca', 'contribuye'], apps: ['acerca', 'apps'] };
  const section = async (name) => {
    const [id, part] = PARTS[name] ?? [name];
    await win.click(`[data-testid=settings-nav-${id}]`);
    // the menu only has the eight sections: a block inside one is reached by scrolling to it
    if (part) await win.evaluate((p) => document.getElementById(`settings-${p}`)?.scrollIntoView({ block: 'start' }), part);
    await win.waitForTimeout(250);
  };
  // 3.6: the version and the developer's GitHub are in «Acerca de».
  await section('acerca');
  await win.locator('[data-testid=settings-about]', { hasText: '@danielfinchdev' }).waitFor();
  await win.locator('[data-testid=settings-about]', { hasText: /Instalada: \d+\.\d+\.\d+/ }).waitFor();
  // 3.8: «Datos» has the master password's card (change it, «He olvidado la contraseña»).
  await section('permisos');
  await win.locator('[data-testid=master-card] [data-testid=master-change]').waitFor();
  await win.waitForTimeout(300);
  await shot('10j-ajustes-datos');
  // 3.8: one person per Orb: no Usuarios, PIN nor admin anywhere in Ajustes.
  for (const id of ['usuarios', 'personas', 'conexiones', 'servidor']) assert.equal(await win.locator(`[data-testid=settings-nav-${id}]`).count(), 0, `sin la sección ${id}`);
  await section('apariencia');
  await win.locator('[data-testid=skin-picker]').waitFor();
  await shot('10e-ajustes-apariencia');
  // A visual theme applies at once to the whole app; the professional one has no robot.
  await win.click('[data-testid=skin-retro]');
  await until(async () => (await win.evaluate(() => document.documentElement.dataset.skin)) === 'retro', 'tema retro');
  await until(async () => (await call('app.state')).config.ui.skin === 'retro', 'tema guardado');
  await win.waitForTimeout(400);
  await shot('10f-tema-retro');
  await win.click('[data-testid=skin-predeterminado]');
  await until(async () => (await win.evaluate(() => document.documentElement.dataset.skin)) === 'predeterminado', 'tema predeterminado');
  await win.waitForTimeout(400);
  await shot('10g-tema-predeterminado');
  await win.click('[data-testid=skin-orb]');
  await until(async () => (await win.evaluate(() => document.documentElement.dataset.skin)) === 'orb', 'vuelve al tema Orb');
  // 2.6: no Windows title bar nor Windows buttons: minimise, maximise and close are the app's own, and the top bars move
  // the window and leave room for them.
  const bar = await win.evaluate(() => { const h = document.querySelector('main header'); const s = getComputedStyle(h); return { wco: navigator.windowControlsOverlay?.visible ?? false, drag: s.getPropertyValue('-webkit-app-region') || s.getPropertyValue('app-region'), pad: parseFloat(s.paddingRight) }; });
  assert.equal(bar.drag, 'drag', 'la cabecera mueve la ventana');
  assert.equal(bar.wco, false, 'sin los botones de Windows');
  assert.ok(bar.pad > 100, `hueco para los botones (${bar.pad} px)`);
  await win.locator('[data-testid=window-close]').waitFor();
  // Maximising would show the hidden window: only its state is asked here (the buttons, in the list with a window).
  await win.locator('[data-testid=window-maximize]').waitFor();
  assert.equal((await win.evaluate(() => window.orb.windowControls.act('state'))).maximized, false);
  await section('contribuye');
  await win.locator('[data-testid=feedback-message]').waitFor();
  await shot('10h-ajustes-contribuye');
  await section('apps');
  await win.locator('[data-testid=app-open-control-edge]').waitFor();
  await shot('10i-ajustes-mas-apps');
  await section('apariencia');

  // ---- interface size: Ctrl + / Ctrl - / Ctrl 0 and the presets in Ajustes (kept per PC)
  step = 'tamaño de la interfaz';
  // The interface's size (100 % real in WebView2: protocol.rs › ZOOM_BASE = 1); the keys are read by the page itself.
  const factor = () => win.evaluate(() => window.orb.zoom());
  const ctrl = (key) => win.keyboard.press(`Control+${key}`);
  assert.ok(Math.abs((await factor()) - 1) < 0.01, 'por defecto «Normal»');
  await ctrl('Equal');
  await until(async () => Math.abs((await factor()) - 1.1) < 0.01, 'Ctrl + agranda');
  await ctrl('Minus'); await ctrl('Minus');
  await until(async () => Math.abs((await factor()) - 0.9) < 0.01, 'Ctrl - reduce');
  await ctrl('Digit0');
  await until(async () => Math.abs((await factor()) - 1) < 0.01, 'Ctrl 0 vuelve a normal');
  await win.getByText('Tamaño de la interfaz', { exact: true }).waitFor();
  // Settings scroll to the section they open: let that end before the menu opens (it would open off screen).
  const sizeBox = win.getByRole('combobox').filter({ hasText: 'Normal' });
  await sizeBox.scrollIntoViewIfNeeded(); await win.waitForTimeout(800); await sizeBox.scrollIntoViewIfNeeded();
  await sizeBox.click();
  await win.getByRole('option', { name: 'Grande (110 %)', exact: true }).first().click();
  await until(async () => Math.abs((await factor()) - 1.1) < 0.01, 'tamaño grande');
  assert.equal(JSON.parse(fs.readFileSync(path.join(tmp, 'datos-app', 'interfaz.json'), 'utf8')).zoom, 1.1);
  await win.waitForTimeout(400);
  await shot('10a-ajustes-grande');
  await ctrl('Digit0');
  // A switch of Ajustes applies at once, also clicking its text (before, it waited for «Guardar»).
  await section('tareas');
  const autoRun = (await call('app.state')).config.autoRun;
  await win.getByText('Iniciar las tareas automáticamente').click();
  await until(async () => (await call('app.state')).config.autoRun === !autoRun, 'interruptor aplicado al momento');
  await win.getByText('Iniciar las tareas automáticamente').click();
  await until(async () => (await call('app.state')).config.autoRun === autoRun, 'y vuelve');
  // 2.6: one slider from maximum saving to maximum use sets every limit; the limits stay under «Opciones avanzadas».
  // Changing the safety limits asks for the master password every time.
  const unlock = async () => {
    const ask = win.getByRole('dialog').filter({ hasText: 'Contraseña maestra' });
    await ask.locator('input').first().fill(TEST_MASTER);
    await ask.getByRole('button', { name: 'Desbloquear', exact: true }).click();
  };
  await win.click('[data-testid=spend-low]');
  await unlock();
  await until(async () => { const c = (await call('app.state')).config; return c.budget.profile === 0 && c.maxParallel === 1 && c.budget.stopAt === 0.75; }, 'máximo ahorro aplicado');
  await win.click('[data-testid=spend-advanced]');
  await shot('10f-ajustes-ahorro');
  await win.locator('[data-testid=spend-slider]').fill('2');
  await unlock();
  await until(async () => { const c = (await call('app.state')).config; return c.budget.profile === 2 && c.maxParallel === 3; }, 'vuelve a equilibrado');

  // ---- a new version (ORB_FAKE_UPDATE: no network): the card in the corner and the Updates card in Ajustes
  step = 'actualización';
  await win.evaluate(() => window.orb.update.check()); // the app also checks by itself 15 s after opening
  await win.waitForSelector('[data-testid=update-card] >> text=Nueva versión disponible: 9.9.9');
  await section('actualizaciones');
  await win.waitForSelector('[data-testid=updates-card] >> text=Nueva versión disponible: 9.9.9');
  await win.waitForTimeout(500); // the card fades in
  await shot('10c-actualizacion');
  await win.keyboard.press('Escape');
  await until(async () => (await win.locator('[data-testid=settings-dialog]').count()) === 0, 'ajustes cerrado');
  await win.click('[data-testid=sidebar-home]'); // in the chat it must not cover the message box
  await win.waitForTimeout(400);
  await shot('10d-actualizacion-chat');
  await win.click('[data-testid=chat-input]');
  await win.locator('[data-testid=update-card]').getByRole('button', { name: 'Cerrar' }).click();
  await until(async () => (await win.locator('[data-testid=update-card]').count()) === 0, 'tarjeta cerrada');

  // ---- the chat list (3.6): one group per project with its chats; a finished chat goes under «Ver completados»; a task is
  // found by its number in the search; each chat can be brought back or put away by hand from its menu.
  step = 'proyectos del menú';
  const folder = win.locator('[data-testid=orb-group-webviaproject]');
  await folder.waitFor();
  const firstTask = (await call('tasks.list')).find((x) => x.project === 'webviaproject' && x.status === 'done');
  await win.fill('[data-testid=sidebar-search-input]', `#${firstTask.id}`);
  await win.click(`[data-testid=sidebar-results] [data-testid=item-t${firstTask.id}]`);
  await win.locator('[data-testid=task-detail]', { hasText: `#${firstTask.id} ·` }).waitFor();
  await win.fill('[data-testid=sidebar-search-input]', '');
  // The conversation of the first request is done after the OK (nothing of it is still open): only under «Ver completados».
  assert.equal((await call('conversations.list')).find((c) => c.id === task.conversation_id).status, 'done', 'conversación completada con el OK');
  const doneItem = win.locator(`[data-testid=item-c${task.conversation_id}]`);
  assert.equal(await doneItem.count(), 0, 'la conversación completada no está en la lista');
  await win.click('[data-testid=sidebar-completed]');
  await doneItem.waitFor();
  await shot('12b-menu-completados');
  // Brought back to its project, and put away again.
  await doneItem.click({ button: 'right' });
  await win.click('[data-testid=chat-menu-list] [data-testid=chat-reopen]');
  await until(async () => (await call('conversations.list')).find((c) => c.id === task.conversation_id).status !== 'done', 'devuelta a su proyecto');
  await win.click('[data-testid=sidebar-completed]').catch(() => {}); // «Ocultar completados» (gone if nothing is done)
  await win.locator(`[data-testid=orb-group-webviaproject] [data-testid=item-c${task.conversation_id}]`).waitFor();
  await doneItem.click({ button: 'right' });
  await win.click('[data-testid=chat-menu-list] [data-testid=chat-complete]');
  await until(async () => (await call('conversations.list')).find((c) => c.id === task.conversation_id).status === 'done', 'completada otra vez');
  await until(async () => (await doneItem.count()) === 0, 'fuera de la lista');
  // The project's ⋯ starts a new chat in that project.
  await folder.locator('[data-testid=project-head-webviaproject]').hover();
  await win.click('[data-testid=project-menu-webviaproject]');
  await win.click('[data-testid=project-new-chat]');
  await win.locator('[data-testid=chat-greeting]').waitFor();
  assert.equal((await call('app.state')).activeProject?.name, 'webviaproject', 'un clic empieza una conversación en el proyecto');

  // ---- expert mode (PC only): turned on in Settings, files, git and panels chosen by the user
  step = 'modo experto';
  await win.click('[data-testid=nav-settings]');
  await section('experto');
  await win.click('[data-testid=expert-switch]');
  await until(async () => (await call('app.state')).config.expert.enabled === true, 'modo experto activado');
  await win.keyboard.press('Escape');
  await win.click('[data-testid=orb-places-more]'); // 3.6: under «Más» of the places
  await win.click('[data-testid=nav-expert]');
  await win.waitForSelector('[data-testid=expert-view]');
  await win.locator('[data-testid=expert-tree]').getByText('navegador.txt').click();
  await win.waitForSelector('[data-testid=expert-viewer] >> text=Recibido: Hola, navegador');
  await win.locator('[data-testid=expert-git]').getByText('navegador.txt').click();
  await win.waitForSelector('[data-testid=expert-diff] >> text=+Página: Prueba');
  await win.waitForSelector('[data-testid=expert-system] >> text=Memoria');
  await win.waitForTimeout(400);
  await shot('10b-modo-experto');
  // 3.8.1: the bar's buttons never go under the window's minimise / maximise / close, also in a narrower window.
  const clearOfControls = async (label) => {
    const [iw, sw] = await win.evaluate(() => [innerWidth, document.documentElement.scrollWidth]);
    assert.ok(sw <= iw + 1, `${label}: la ventana se sale por los lados`);
    if (iw < 1024) { assert.equal(await win.locator('[data-testid=expert-view]:visible').count(), 0, `${label}: God mode pide una ventana más ancha`); return; }
    const [panels, controls, bar] = await win.evaluate(() => ['[data-testid=expert-panels]', '.win-controls', '[data-testid=expert-bar]'].map((q) => { const r = document.querySelector(q)?.getBoundingClientRect(); return r ? { left: r.left, right: r.right, width: r.width } : null; }));
    assert.ok(panels && panels.width > 0, `${label}: se ve «Paneles»`);
    if (controls) assert.ok(panels.right <= controls.left + 1, `${label}: «Paneles» (${Math.round(panels.right)}) bajo los botones de la ventana (${Math.round(controls.left)})`);
    const overflow = await win.evaluate(() => { const b = document.querySelector('[data-testid=expert-bar]'); return b.scrollWidth - b.clientWidth; });
    assert.ok(overflow <= 1, `${label}: la barra de God mode se sale (${overflow} px)`);
  };
  await clearOfControls('1360');
  for (const width of [800, 1024, 1040, 1100, 1200]) {
    await win.setViewportSize({ width, height: 860 });
    await win.waitForTimeout(200);
    await clearOfControls(String(width));
  }
  await shot('10c-modo-experto-1024');
  await win.setViewportSize({ width: 1360, height: 860 });
  await win.waitForTimeout(200);
  await win.click('[data-testid=expert-panels]');
  await win.getByRole('menuitem', { name: /Actividad en directo/ }).click();
  await until(async () => (await call('app.state')).config.expert.panels.activity === false, 'panel quitado');
  await win.keyboard.press('Escape');
  await until(async () => (await win.locator('[data-testid=panel-activity]').count()) === 0, 'panel oculto');
  assert.match(String(await call('expert.read', { project: 'webviaproject', path: '../../core/orb.json' }).catch((e) => e.message ?? e)), /fuera del proyecto/);
  // 3.2: «Abrir en» and the project's actions. Opening or running them would show an editor or a terminal on the
  // desktop: here only the button and the saved action (what would start: cargo test › tools.rs).
  step = 'acciones del God mode';
  await win.locator('[data-testid=open-in-main]').waitFor();
  await win.click('[data-testid=actions-menu]');
  await win.click('[data-testid=action-add]');
  await win.fill('[data-testid=action-name]', 'Probar');
  await win.click('[data-testid=action-shortcut]'); await win.keyboard.press('Control+Shift+KeyT');
  assert.equal(await win.inputValue('[data-testid=action-shortcut]'), 'Ctrl+Shift+T');
  await win.fill('[data-testid=action-command]', 'npm test');
  await win.fill('[data-testid=action-preview]', 'http://localhost:5173');
  await shot('10b2-nueva-accion');
  await dialogButton('Guardar acción').click();
  await until(async () => (await call('actions.list', { project: 'webviaproject' })).length === 1, 'acción guardada');
  await win.click('[data-testid=actions-menu]');
  await win.getByRole('menuitem', { name: /Probar/ }).waitFor();
  await shot('10b3-acciones');
  assert.equal((await call('actions.list', { project: 'webviaproject' }))[0].command, 'npm test');
  await win.keyboard.press('Escape');

  // ---- free mode and model choice from the chat
  step = 'modo libre';
  // 3.2: the bubble only comes with the account's real usage high: Claude at 60 % (a session that reports it).
  const rateSession = await call('sessions.create', { agent: 'claude', project: 'webviaproject' });
  await call('sessions.send', { id: rateSession.id, text: 'RATE 60' });
  await until(async () => (await call('usage.get')).find((u) => u.account === 'claude')?.real?.utilization === 0.6, 'uso real de Claude');
  await until(async () => (await call('sessions.list')).find((s) => s.id === rateSession.id)?.status !== 'running', 'sesión del uso parada').catch(() => {});
  await call('sessions.remove', { id: rateSession.id }).catch(() => {});
  await newChat();
  // 60 % with the default model: no bubble (before, it came out for the model alone).
  await win.waitForTimeout(600);
  assert.equal(await win.locator('[data-testid=usage-bubble]').count(), 0, 'sin globo con uso medio y modelo normal');
  await win.click('[data-testid=brain-picker]');
  await win.click('[data-testid=brain-group-rec]');
  await win.click('[data-testid=brain-claude-claude-opus-5-5-rec]');
  await until(async () => (await call('app.state')).config.orchestrator.model === 'claude-opus-5-5', 'modelo Opus');
  // Opus with the account at 60 %: the bubble says so, for a few seconds, and it stays in the bell.
  await win.locator('[data-testid=usage-bubble]').waitFor();
  await shot('11a-aviso-uso');
  await win.locator('[data-testid=usage-bubble]').waitFor({ state: 'detached', timeout: 6000 });
  await win.locator('[data-testid=bar-notices-dot]').waitFor();
  await win.click('[data-testid=bar-notices]');
  await win.locator('[data-testid=notice-center] >> text=Opus').first().waitFor();
  await shot('11a2-notificaciones');
  await win.keyboard.press('Escape');
  assert.equal(await win.locator('[data-testid=bar-notices-dot]').count(), 0, 'abierta la campanita, sin punto');
  // Chosen again, it does not come back (45 min of quiet for that account).
  await call('chat.settings', { model: 'sonnet' }); await call('chat.settings', { model: 'claude-opus-5-5' });
  await win.waitForTimeout(800);
  assert.equal(await win.locator('[data-testid=usage-bubble]').count(), 0, 'el globo no se repite');
  // 2.6: a clean top bar: the clock and icon buttons with their bubble. 3.6: in a new chat nothing in the middle (the
  // project is chosen and shown in the composer only).
  // 3.6: the chat's pill (its title, project and who answers; it opens the chat's info) is all there is besides the buttons.
  assert.equal(await win.locator('main header').evaluate((h) => [h.querySelector('[data-testid=orb-chat-head]'), h.querySelector('h1'), h.querySelector('[data-testid=bar-clock]')].reduce((txt, e) => txt.replace(e?.innerText ?? '', ''), h.innerText).trim()), '', 'sin modo, modelo ni carpeta en la barra');
  // The pill says who answers (assistant and model); the pickers for model and folder live in the composer, not in the bar.
  assert.match(await win.locator('[data-testid=orb-chat-head]').innerText(), /Orbe · Opus/, 'la píldora dice quién responde');
  assert.equal(await win.locator('main header [data-testid=brain-picker], main header [data-testid=project-picker]').count(), 0, 'el modelo y la carpeta se eligen en el compositor');
  await win.hover('[data-testid=orb-chat-more]');
  // The bubble that is open (another one may still be closing for a moment: seen on the CI's Linux machine).
  await win.locator('[data-testid=bubble-tip]:not([data-state=closed])').first().waitFor();
  await shot('11b-barra-globo');
  await win.click('[data-testid=orb-chat-more]');
  await win.click('[data-testid=bar-games]');
  await win.locator('[data-testid=games-dialog]').waitFor();
  await shot('11c-minijuegos');
  for (const game of ['snake', 'tetris', 'chess', 'runner', 'g2048', 'breakout', 'invaders', 'pacman']) {
    await win.click(`[data-testid=game-${game}]`);
    await win.waitForTimeout(500);
    if (game === 'chess') { await win.click('[data-testid=chess-52]'); await win.click('[data-testid=chess-36]'); await win.waitForSelector('text=Te toca', { timeout: 15000 }); }
    else await win.keyboard.press('ArrowUp');
    await win.waitForTimeout(400);
    await shot(`11d-juego-${game}`);
    await win.getByRole('button', { name: 'Volver a los juegos' }).first().click(); // the arrow in the header and the button at the foot do the same
  }
  await win.keyboard.press('Escape');
  await until(async () => (await win.locator('[data-testid=games-dialog]').count()) === 0, 'minijuegos cerrados');
  // 3.2: «Orquestador» off: the conversation is directly with the agent chosen, in the project folder.
  await win.click('[data-testid=orchestrator-check]');
  await dialogButton('Hablar directamente').click();
  await until(async () => (await call('app.state')).config.orchestrator.orchestrate === false, 'conversación directa');
  fs.rmSync(path.join(home, 'web', 'webviaproject', 'hecho-por-claude.txt'), { force: true });
  await win.fill('[data-testid=chat-input]', 'ESCRIBE algo directamente');
  await win.keyboard.press('Enter');
  await win.locator('[data-testid=session-input]').waitFor({ timeout: 15000 });
  await until(() => fs.existsSync(path.join(home, 'web', 'webviaproject', 'hecho-por-claude.txt')), 'el agente trabaja en la carpeta del proyecto');
  await win.waitForTimeout(600);
  await shot('11-chat-directo');
  await call('chat.settings', { orchestrate: true });

  // ---- night mode from the sun / moon button
  step = 'modo noche';
  const wasDark = await win.evaluate(() => document.documentElement.classList.contains('dark'));
  await win.getByRole('button', { name: 'Cambiar entre modo claro y oscuro' }).click();
  await until(async () => (await win.evaluate(() => document.documentElement.classList.contains('dark'))) !== wasDark, 'cambio día/noche');
  await win.click('[data-testid=nav-tasks]');
  await win.waitForTimeout(500);
  await shot('12-noche-tareas');
  await win.click('[data-testid=sidebar-home]');
  await win.waitForTimeout(500);
  await shot('13-noche-chat');

  // ---- a narrow window (the app is responsive; only expert mode needs a wide one)
  step = 'ventana estrecha';
  await win.setViewportSize({ width: 420, height: 860 });
  for (const [nav, name] of [['sidebar-home', '14-estrecha-chat'], ['nav-tasks', '15-estrecha-tareas'], ['nav-settings', '16-estrecha-ajustes'], ['nav-agents', '17-estrecha-agentes']]) {
    await win.getByRole('button', { name: 'Menú' }).click();
    await win.locator(`[data-testid=${nav}]:visible`).click();
    await win.waitForTimeout(500);
    const [sw, iw] = await win.evaluate(() => [document.documentElement.scrollWidth, innerWidth]);
    const wide = sw > iw + 1 ? await win.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => e.getBoundingClientRect().right > innerWidth + 1).slice(-4).map((e) => `${e.tagName}.${String(e.className).slice(0, 60)} ${Math.round(e.getBoundingClientRect().right)}`).join(' | ')) : '';
    assert.ok(sw <= iw + 1, `${name}: se sale por los lados ${wide}`);
    await shot(name);
    if (nav === 'nav-settings') await win.keyboard.press('Escape');
  }
  await win.getByRole('button', { name: 'Menú' }).click();
  assert.equal(await win.locator('[data-testid=nav-expert]:visible').count(), 0, 'el modo experto necesita una ventana ancha');
  await win.keyboard.press('Escape');
  await until(async () => (await win.locator('[data-testid=nav-tasks]:visible').count()) === 0, 'el menú se cierra con Escape');
  await win.setViewportSize({ width: 1360, height: 860 });

  assert.deepEqual(errors, [], `errores en la página: ${errors.join(' | ')}`);
  console.log(`✔ prueba de la app completa (${fs.readdirSync(OUT).length} capturas en ${OUT})`);
} catch (error) {
  await shot('fallo').catch(() => {});
  console.error(`✖ falló en «${step}»: ${error.stack}\nerrores de la página: ${errors.join(' | ')}`);
  process.exitCode = 1;
} finally {
  await orb.close().catch(() => {});
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
