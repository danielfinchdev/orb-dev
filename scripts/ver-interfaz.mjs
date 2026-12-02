// Development only: opens the test build of Orb (cargo feature `e2e`) on a throwaway workspace with the fake agents and
// takes pictures of the pieces a change must be looked at on screen: the «Modo» menu of a chat without a project and the
// HTML page an agent shows, open, folded and enlarged. Never the real C:\Orb or the installed app (scripts/lib/e2e-window.mjs).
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
const { launch, quit } = await sandbox({ name: 'ver-interfaz' });
const { throughStart } = await import('../test/fixtures/e2e-flows.mjs');

const run = await launch();
const { page } = run;
const shot = async (name) => { await wait(400); await page.screenshot({ path: path.join(out, `${name}.png`) }); console.log(`captura: ${name}.png`); };
const call = (method, params = {}) => page.evaluate(([m, p]) => window.orb.call(m, p), [method, params]);
try {
  await throughStart(page);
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
  fs.rmSync(page1, { force: true });
  await wait(Number(arg('keep', 0)) * 1000);
} finally { await quit(run); }
process.exit(0);
