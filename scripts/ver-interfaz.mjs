// Development only: opens the test build of Orb (cargo feature `e2e`) on a throwaway workspace with the fake agents and
// takes pictures of the pieces a change must be looked at on screen: the HTML page an agent shows (open, folded, enlarged
// and after a lock), the «Modo» menu with Claude, Codex and Cursor, the model selector, a picture in the chat and in its
// window, the working mark, and the window narrow and as narrow as a phone. Never the real C:\Orb or the installed app
// (scripts/lib/e2e-window.mjs).
//
//   node scripts/ver-interfaz.mjs --out <folder> [--exe src-tauri/target-e2e/release/Orb.exe] [--keep 30]
//
// --keep <seconds>: leaves the window open that long at the end, to look at it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sandbox, arg, wait, until } from './lib/e2e-window.mjs';

const out = path.resolve(arg('out', path.join(os.tmpdir(), 'orb-ver-interfaz')));
fs.mkdirSync(out, { recursive: true });
const { launch, quit, configure } = await sandbox({ name: 'ver-interfaz' });
// Codex and Cursor on (fake ones), for their «Modo» menus; the rest of the agents off, as the sandbox leaves them
configure({ agents: { ...Object.fromEntries(['gemini', 'opencode', 'qwen', 'copilot', 'hermes'].map((a) => [a, { enabled: false }])), codex: { enabled: true }, cursor: { enabled: true } } });
// the agent's picture: Orb's icon rather than one pixel, so the image window has something to show
process.env.FAKE_IMAGE = path.resolve('src/ui/public/icon.png');
const { throughStart, TEST_MASTER } = await import('../test/fixtures/e2e-flows.mjs');

const run = await launch();
const { page } = run;
// what breaks in the page is said, not only seen
page.on('pageerror', (e) => console.log(`ERROR de la página: ${e.message}\n${(e.stack ?? '').split('\n').slice(1, 4).join('\n')}`));
page.on('console', (m) => { if (m.type() === 'error') console.log(`consola: ${m.text().slice(0, 400)}`); });
const shot = async (name) => { await wait(400); await page.screenshot({ path: path.join(out, `${name}.png`) }); console.log(`captura: ${name}.png`); };
const call = (method, params = {}) => page.evaluate(([m, p]) => window.orb.call(m, p), [method, params]);
try {
  await throughStart(page);
  // the one notice that Automatic is on (3 s after the start): held in a phone-wide window, shown once there is room
  const full = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.setViewportSize({ width: 400, height: 820 });
  await wait(6000);
  const held = !(await page.locator('[data-sonner-toast]').count());
  console.log(`el aviso de Automático en la ventana de móvil: ${held ? 'espera' : 'SALE ENCIMA'}`);
  await shot('aviso-retenido-movil');
  await page.setViewportSize(full);
  const shown = await until(() => page.locator('[data-sonner-toast]').count(), 'el aviso con sitio', 10000).then(() => true, () => false);
  console.log(`el aviso de Automático con sitio: ${shown ? 'sale' : 'NO SALE'}`);
  await shot('aviso-con-sitio');
  // a direct chat without a project: it starts in the mode of new chats and has the whole menu
  const chat = await call('sessions.create', { agent: 'claude', title: 'Justificante' });
  console.log(`chat sin proyecto: permiso ${chat.permission}, carpeta ${chat.cwd}`);
  const page1 = path.join(os.tmpdir(), `orb-ver-pagina-${process.pid}.json`);
  const html = '<!doctype html><meta charset="utf-8"><body style="font:16px system-ui;margin:24px;background:#f3f5f8"><button style="font:600 16px system-ui;padding:12px 20px;border-radius:8px;border:0;background:#1f3550;color:#fff">Descargar Word (.docx)</button>'
    + Array.from({ length: 12 }, (_v, i) => `<p style="background:#fff;border:1px solid #d8dde5;border-radius:8px;padding:14px">Párrafo ${i + 1} del justificante transcrito.</p>`).join('') + '</body>';
  fs.writeFileSync(page1, JSON.stringify([['orb_html_show', { title: 'Transcripción del justificante en Word', html }]]));
  await call('sessions.send', { id: chat.id, text: `NAVEGA_GUION ${page1}` });
  await page.getByText('Justificante', { exact: true }).first().click();
  await page.waitForSelector('[data-testid=session-input]');
  await until(() => page.locator('[data-testid=html-frame]').count(), 'la página del agente', 30000);
  await wait(1200);
  await shot('pagina-abierta');
  await page.locator('[data-testid=html-fold]').first().click();
  await shot('pagina-plegada');
  await page.locator('[data-testid=html-fold]').first().click();
  await page.locator('[data-testid=html-expand]').first().click();
  await shot('pagina-ampliada');
  await page.locator('[data-testid=html-big]').press('Escape');
  await page.locator('[data-testid=html-big]').waitFor({ state: 'detached' });
  // the «Modo» menu, with the lines of this chat's agent
  await page.locator('[data-testid=session-permission-more]').click();
  await shot('menu-modo');
  await page.keyboard.press('Escape');
  // what each element measures, to compare without the picture
  const sizes = await page.evaluate(() => Object.fromEntries(['aux-panels', 'html-pages', 'html-page', 'html-frame', 'session-input'].map((id) => { const r = document.querySelector(`[data-testid=${id}]`)?.getBoundingClientRect(); return [id, r ? { top: Math.round(r.top), height: Math.round(r.height) } : null]; })));
  console.log(JSON.stringify({ window: await page.evaluate(() => ({ w: innerWidth, h: innerHeight })), sizes }));

  // the pages come back after a lock: lock, unlock and look again
  await call('master.lock', { reason: 'hand' });
  await wait(800);
  await shot('bloqueado');
  // unlocked from its own screen, as a person does (the engine's answer alone does not close it)
  await page.locator('[data-testid=master-locked] [data-testid=master-password] input, [data-testid=master-locked] input[data-testid=master-password]').first().fill(TEST_MASTER);
  await page.locator('[data-testid=master-unlock]').click();
  await page.locator('[data-testid=master-locked]').waitFor({ state: 'detached', timeout: 30000 });
  const back = await until(() => page.locator('[data-testid=html-frame]').count(), 'la página tras desbloquear', 30000).then(() => true, () => false);
  console.log(`la página tras desbloquear: ${back ? 'vuelve' : 'NO VUELVE'}`);
  await wait(800);
  await shot('pagina-tras-bloqueo');

  // the model selector of the chat, open
  await page.locator('[data-testid=session-model]').first().click();
  await shot('selector-modelo');
  await page.keyboard.press('Escape');

  // a picture the agent makes, in the chat and in its window
  await call('sessions.send', { id: chat.id, text: 'CREA_IMAGEN' });
  await until(() => page.locator('[data-testid=generated-image]').count(), 'la imagen del agente', 30000);
  await wait(800);
  await shot('imagen-en-chat');
  await page.locator('[data-testid=generated-image] button').first().click();
  const opened = await page.locator('[data-testid=image-editor]').waitFor({ timeout: 8000 }).then(() => true, () => false);
  console.log(`la ventana de la imagen: ${opened ? 'se abre' : 'NO SE ABRE'}`);
  await shot('imagen-ventana');
  if (opened) { await page.keyboard.press('Escape'); await page.locator('[data-testid=image-editor]').waitFor({ state: 'detached' }); }

  // the working mark while the agent works (DUERME: 30 s, stopped right after the picture)
  await call('sessions.send', { id: chat.id, text: 'DUERME' });
  await until(() => page.locator('[data-testid=activity-mark], [data-testid=orb-working]').count(), 'la marca de trabajo', 15000);
  await wait(1200);
  await shot('marca-trabajo');
  await call('sessions.stop', { id: chat.id });

  // the «Modo» menu of a Codex chat and of a Cursor chat (Cursor cannot take the two modes that ask)
  for (const agent of ['codex', 'cursor']) {
    const other = await call('sessions.create', { agent, title: `Modo ${agent}` });
    await page.getByText(`Modo ${agent}`, { exact: true }).first().click();
    await page.waitForSelector('[data-testid=session-input]');
    await page.locator('[data-testid=session-permission-more]').click();
    await shot(`menu-modo-${agent}`);
    await page.keyboard.press('Escape');
    console.log(`chat ${agent}: permiso ${other.permission}`);
  }

  // a narrow window and one as narrow as a phone: the chat and the «Modo» menu (a sheet from the bottom on the phone)
  // the one notice that Automatic is on lasts 20 s and would cover the message box of a phone-wide window
  for (const x of await page.locator('[data-sonner-toast] [data-close-button]').all()) await x.click().catch(() => {});
  for (const [name, width] of [['estrecha', 760], ['como-movil', 400]]) {
    await page.setViewportSize({ width, height: 820 });
    await wait(600);
    await shot(`ventana-${name}`);
    const button = page.locator('[data-testid=session-permission-more]:visible');
    if (await button.count()) { await button.first().click(); await shot(`ventana-${name}-modo`); await page.keyboard.press('Escape'); }
  }
  fs.rmSync(page1, { force: true });
  await wait(Number(arg('keep', 0)) * 1000);
} finally { await quit(run); }
process.exit(0);
