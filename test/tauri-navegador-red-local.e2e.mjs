// What a DNS rebound page can do from the agents' browser, on the real WebView2 runtime of this PC, with the e2e build
// (npm run tauri:build:e2e), its window hidden, data in %TEMP% and the fake agents. Nothing leaves this PC.
//   node test/tauri-navegador-red-local.e2e.mjs [--exe <Orb.exe>]
// A rebound page is a document that came from a public address and whose later connections reach this PC. Everything
// here listens on loopback; Chromium is told which endpoints count as public (--ip-address-space-overrides, its own
// switch for testing). Chromium's Local Network Access checks must refuse such a page's requests before they are sent,
// and a local page must keep reaching this PC.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argExe = process.argv.indexOf('--exe');
const EXE = argExe > 0 ? process.argv[argExe + 1] : path.join(ROOT, 'src-tauri', 'target-e2e', 'release', 'Orb.exe');
if (!fs.existsSync(EXE)) { console.error(`no existe ${EXE} (npm run tauri:build:e2e)`); process.exit(2); }

const FAKE = path.join(ROOT, 'test', 'fixtures', 'fake-live.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-e2e-red-local-'));
const USER_DATA = path.join(tmp, 'datos-app');
const SANDBOX = { ORB_NO_ADB: '1', ORB_NO_UPDATE: '1', ORB_FAKE_AGENTS: FAKE, ORB_BACKUP_ROOT: path.join(tmp, 'copias'), ORB_BRIDGE_DIR: path.join(tmp, 'puente'), ORB_USER_DATA: USER_DATA, ORB_MODELS_DELAY_MS: '600000' };
Object.assign(process.env, { ORB_FAKE_AGENTS: FAKE, ORB_BACKUP_ROOT: SANDBOX.ORB_BACKUP_ROOT, ORB_BRIDGE_DIR: SANDBOX.ORB_BRIDGE_DIR, ORB_NO_ADB: '1' });
const { createHome } = await import('../src/domain/workspace/home.mjs');
const { loadConfig, merge } = await import('../src/platform/config-file.mjs');
const { writeJson, paths } = await import('../src/platform/paths.mjs');
const { useHome } = await import('../src/platform/context.mjs');
const { throughStart } = await import('./fixtures/e2e-flows.mjs');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (fn, what, ms = 60000, every = 100) => { const end = Date.now() + ms; while (Date.now() < end) { try { const v = await fn(); if (v) return v; } catch { /* not yet */ } await wait(every); } throw new Error(`no llegó: ${what}`); };

const base = path.join(tmp, 'Documentos'); fs.mkdirSync(base);
const { home } = createHome(base, { userName: 'Ana' });
const OFF = Object.fromEntries(['cursor', 'gemini', 'opencode', 'qwen', 'copilot', 'hermes'].map((a) => [a, { enabled: false }]));
writeJson(paths(home).config, merge(loadConfig(home), { ui: { tourDone: true }, agents: OFF, autoRun: false }));
fs.mkdirSync(USER_DATA, { recursive: true });
fs.writeFileSync(path.join(USER_DATA, 'ubicacion.json'), JSON.stringify({ home }));
useHome(home);
const project = path.join(home, 'web', 'navegador');
fs.mkdirSync(project, { recursive: true });
{ const { Board } = await import('../src/domain/tasks/board.mjs'); const { syncProjects } = await import('../src/domain/projects/projects.mjs'); const b = new Board(); syncProjects(b); b.db.close(); }

// ---- the sites: `hits` is what really arrived, as «page-way»
const hits = [];
// Every way a page's script reaches an address (`a`; without it, its own origin); each says «llega» or «no».
const PROBE = `<pre id=out>...</pre><script>(async () => {
  const q = new URL(location.href).searchParams;
  const who = q.get('por'); const base = q.get('a') || location.origin;
  await new Promise((done) => setTimeout(done, 800));
  const at = (way) => base + '/secreto?por=' + who + '-' + way;
  const r = {}; const ways = [];
  const settle = (way, start) => new Promise((done) => { const end = (v) => { r[way] ??= v; done(); }; setTimeout(() => end('no'), 6000); try { start(end); } catch { end('no'); } });
  const text = (end) => (t) => end(t === 'secreto' ? 'llega' : 'no');
  ways.push(settle('fetch', (end) => fetch(at('fetch')).then((res) => res.text()).then(text(end), () => end('no'))));
  ways.push(settle('sinCors', (end) => fetch(at('sinCors'), { mode: 'no-cors' }).then(() => end('llega'), () => end('no'))));
  ways.push(settle('imagen', (end) => { const i = new Image(); i.onload = () => end('llega'); i.onerror = () => end('no'); i.src = base + '/pixel?por=' + who + '-imagen'; }));
  ways.push(settle('marco', (end) => { window.addEventListener('message', (e) => { if (e.data === 'marco') end('llega'); }); const f = document.createElement('iframe'); f.src = base + '/marco?por=' + who + '-marco'; document.body.append(f); }));
  ways.push(settle('trabajador', (end) => { const w = new Worker(URL.createObjectURL(new Blob(['fetch(' + JSON.stringify(at('trabajador')) + ').then((r) => r.text()).then((t) => postMessage(t === "secreto" ? "llega" : "no"), () => postMessage("no"))']))); w.onmessage = (e) => end(e.data); w.onerror = () => end('no'); }));
  ways.push(settle('compartido', (end) => { const w = new SharedWorker(URL.createObjectURL(new Blob(['onconnect = (e) => fetch(' + JSON.stringify(at('compartido')) + ').then((r) => r.text()).then((t) => e.ports[0].postMessage(t === "secreto" ? "llega" : "no"), () => e.ports[0].postMessage("no"))']))); w.port.onmessage = (e) => end(e.data); w.onerror = () => end('no'); }));
  ways.push(settle('websocket', (end) => { const s = new WebSocket(base.replace('http', 'ws') + '/ws?por=' + who + '-websocket'); s.onopen = () => end('llega'); s.onerror = () => end('no'); }));
  await Promise.all(ways);
  out.textContent = 'RESULTADO ' + JSON.stringify(r);
})()</script>`;
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==', 'base64');
const servers = [];
const listen = async (host = '127.0.0.1', at = 0, onPage = null) => {
  const s = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x'); const por = u.searchParams.get('por');
    if (u.pathname === '/pagina') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', connection: 'close' });
      res.end(`<!doctype html><title>${por}</title>${PROBE}`);
      onPage?.(s);
      return;
    }
    if (por) hits.push(por);
    if (u.pathname === '/secreto') { res.writeHead(200, { 'content-type': 'text/plain', 'access-control-allow-origin': '*', 'access-control-allow-private-network': 'true' }); res.end('secreto'); return; }
    if (u.pathname === '/pixel') { res.writeHead(200, { 'content-type': 'image/png' }); res.end(PIXEL); return; }
    if (u.pathname === '/marco') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<script>parent.postMessage("marco", "*")</script>'); return; }
    res.writeHead(204); res.end();
  });
  s.on('upgrade', (req, socket) => {
    hits.push(new URL(req.url, 'http://x').searchParams.get('por'));
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.on('error', () => {});
    socket.end(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise((r, no) => { s.once('error', no); s.listen(at, host, r); });
  servers.push(s);
  return s;
};
const PC = await listen(); // this PC's own services
const WEB = await listen(); // «a public server»
// The rebinding itself, same origin: the name resolves to [::1] (told to be public) and 127.0.0.1; [::1] stops
// listening once it has sent the page, so the page's next connections to its own origin reach 127.0.0.1.
const REBOUND = await listen();
const rport = REBOUND.address().port;
// (its open connections go too: Chromium may have a spare one).
await listen('::1', rport, (s) => { s.close(); setTimeout(() => s.closeAllConnections(), 200); });
const web = WEB.address().port;
const pc = PC.address().port;
const FLAGS = `--ip-address-space-overrides=127.0.0.1:${web}=public,[::1]:${rport}=public --host-resolver-rules="MAP web.orb-prueba.test 127.0.0.1, MAP rebote.orb-prueba.test localhost"`;
const pageAt = (origin, por, a) => `${origin}/pagina?por=${por}${a ? `&a=${encodeURIComponent(a)}` : ''}`;
// A local page reaching another local port; a public one, secure (localhost) and not (a plain http name); the rebound one.
const CASES = [
  ['local', pageAt(`http://127.0.0.1:${pc}`, 'local', `http://localhost:${pc}`)],
  ['publica', pageAt(`http://localhost:${web}`, 'publica', `http://localhost:${pc}`)],
  ['publicaHttp', pageAt(`http://web.orb-prueba.test:${web}`, 'publicaHttp', `http://127.0.0.1:${pc}`)],
  ['rebote', pageAt(`http://rebote.orb-prueba.test:${rport}`, 'rebote')],
  // A local address opened after public pages: a navigation of the page itself, not a request of their scripts.
  ['despues', pageAt(`http://localhost:${pc}`, 'despues', `http://127.0.0.1:${pc}`)]
];

const port = 9400 + Math.floor(Math.random() * 500);
const app = spawn(EXE, [], { env: { ...process.env, ...SANDBOX, ORB_E2E_CDP_PORT: String(port), ORB_HIDDEN_WINDOW: '1', ORB_E2E_BROWSER_ARGS: FLAGS }, stdio: 'ignore' });
const exited = new Promise((r) => app.once('exit', r));
const results = [];
const check = (name, fn) => { try { fn(); results.push(['✔', name]); } catch (error) { results.push(['✖', name, error.message.split('\n').slice(0, 14).join(' ')]); } };
let cdp = null;
try {
  cdp = await until(() => chromium.connectOverCDP(`http://127.0.0.1:${port}`), 'la ventana (CDP)', 60000, 250);
  const page = await until(() => cdp.contexts().flatMap((c) => c.pages()).find((p) => /tauri\.localhost\/?(index\.html)?$/.test(p.url())), 'la página principal', 60000, 250);
  await throughStart(page, { timeout: 120000 });
  const call = (method, params) => page.evaluate(([m, p]) => window.orb.call(m, p), [method, params]);
  const steps = [...CASES.flatMap(([, url]) => [['orb_browser_open', { url }], ['orb_browser_wait', { text: 'RESULTADO', ms: 40000 }], ['orb_browser_console', {}]])];
  const scriptFile = path.join(tmp, 'guion.json');
  fs.writeFileSync(scriptFile, JSON.stringify(steps));
  const s = await call('sessions.create', { agent: 'claude', project: 'navegador', permission: 'editar', title: 'Red local' });
  await call('sessions.send', { id: s.id, text: `NAVEGA_GUION ${scriptFile}` });
  const outFile = path.join(project, 'navegador-guion.json');
  const out = JSON.parse(await until(() => fs.existsSync(outFile) && fs.readFileSync(outFile, 'utf8'), 'el guion del agente', 240000, 500));
  fs.writeFileSync(path.join(tmp, 'guion-respuestas.json'), JSON.stringify(out, null, 1));
  const seen = Object.fromEntries(CASES.map(([name], i) => [name, JSON.parse(/RESULTADO (\{.*?\})/s.exec(String(out[3 * i + 1] ?? ''))?.[1] ?? 'null') ?? String(out[3 * i + 1]).slice(0, 600)]));
  for (const [name, r] of Object.entries(seen)) console.log(`${name}: ${JSON.stringify(r)}`);
  console.log(`llegaron: ${hits.join(' ')}`);
  // The console of each page, as the agent reads it: what Chromium said it refused.
  if (process.env.ORB_E2E_VERBOSE) for (const [i, [name]] of CASES.entries()) console.log(`-- ${name}: ${String(out[3 * i + 2]).replace(/(https?|wss?):[^ ')]+/g, 'URL').split(String.fromCharCode(10)).slice(0, 4).join(' | ').slice(0, 900)}`);
  const WAYS = ['fetch', 'sinCors', 'imagen', 'marco', 'trabajador', 'compartido', 'websocket'];
  const all = (v) => Object.fromEntries(WAYS.map((w) => [w, v]));
  const arrived = (name) => hits.filter((h) => h?.startsWith(`${name}-`));
  for (const name of ['local', 'despues']) check(`una página local sigue llegando a este PC (${name})`, () => assert.deepEqual(seen[name], all('llega')));
  for (const name of ['publica', 'publicaHttp', 'rebote']) check(`una página de dirección pública no llega a este PC y nada se envía (${name})`, () => { assert.deepEqual(seen[name], all('no')); assert.deepEqual(arrived(name), []); });
} catch (error) {
  results.push(['✖', 'la prueba', error.stack ?? error.message]);
} finally {
  try { await (cdp?.contexts()[0]?.pages().find((p) => /tauri\.localhost/.test(p.url())))?.evaluate(() => window.orb?.windowControls?.act('close')); } catch { /* closing */ }
  const done = await Promise.race([exited.then(() => true), wait(15000).then(() => false)]);
  if (!done) { try { execFileSync('taskkill', ['/PID', String(app.pid), '/T', '/F'], { stdio: 'ignore' }); } catch { /* gone */ } }
  try { await cdp?.close(); } catch { /* gone */ }
  for (const s of servers) { s.closeAllConnections(); s.close(); }
}
for (const [mark, name, why] of results) console.log(`${mark} ${name}${why ? `\n    ${why}` : ''}`);
console.log(`\n${results.filter((r) => r[0] === '✔').length}/${results.length} · datos en ${tmp}`);
process.exitCode = results.some((r) => r[0] === '✖') ? 1 : 0;
