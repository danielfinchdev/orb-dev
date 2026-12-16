// Test helpers: a throwaway assistant folder with the fake agents (test/fixtures/fake-live.mjs) in place of the real ones.
// Import this module before any module of src/agents: ORB_FAKE_AGENTS is read when src/agents/index.mjs loads, and the
// engine and MCP processes the tests start inherit it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHome } from '../src/domain/workspace/home.mjs';
import { loadConfig, merge } from '../src/platform/config-file.mjs';
import { writeJson } from '../src/platform/paths.mjs';
import { useHome } from '../src/platform/context.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const fake = (name) => path.join(ROOT, 'test', 'fixtures', name);
process.env.ORB_FAKE_AGENTS ??= fake('fake-live.mjs');
process.env.ORB_NO_ADB = '1'; // 3.7: tests never start adb (each new adb.exe makes Windows ask for permission)
// 3.8: the 3.8 migration never touches this PC's real %LOCALAPPDATA%\OrbPuente (a folder that does not exist).
process.env.ORB_BRIDGE_DIR = path.join(os.tmpdir(), `orb-test-puente-${process.pid}`);
// 3.8: and the backups never go to this PC's real %LOCALAPPDATA%\Orb\copias.
process.env.ORB_BACKUP_ROOT ??= path.join(os.tmpdir(), `orb-test-copias-${process.pid}`);

// Cursor and the ACP agents are off by default so "any" tasks and reviews go to Claude or Codex (as in the old tests).
const OFF = Object.fromEntries(['cursor', 'gemini', 'opencode', 'qwen', 'copilot', 'hermes'].map((a) => [a, { enabled: false }]));

export function tempHome(patch = {}) {
  // macOS: the temp folder is a link (/var → /private/var); git and the engine report the real path.
  const made = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-test-'));
  const base = process.platform === 'win32' ? made : fs.realpathSync(made);
  const { home } = createHome(base, { userName: 'Ana' });
  const config = merge(loadConfig(home), merge({ agents: OFF }, patch));
  writeJson(path.join(home, 'core', 'orb.json'), config);
  useHome(home);
  // On Windows a database still open (this process or an engine that is closing) cannot be deleted: try for a moment and
  // leave the rest to the system's temp cleanup rather than failing the tests.
  const cleanup = () => { try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp folder */ } };
  return { base, home, cleanup };
}

export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Waits for a condition by polling. The limit only matters when something is really wrong (success returns at once), so it
// is multiplied by ORB_TEST_TIME_SCALE (default 3): a loaded PC (a build, other tests) must not turn slowness into a failure.
const SCALE = Math.max(1, Number(process.env.ORB_TEST_TIME_SCALE) || 3);
export async function until(fn, what, ms = 15000) {
  const end = Date.now() + ms * SCALE;
  while (Date.now() < end) { const v = await fn(); if (v) return v; await wait(100); }
  throw new Error(`timeout: ${what}`);
}

// The engine in its own process, as the app runs it: call(method, params) → result; events are collected.
// userData: the app's data folder (the saved location, the copies of the keys), as the app tells it. host(method, params): answers the
// engine's calls to the app (the Recycle Bin, whether an uninstaller is there); without it the engine gets no answer.
export async function startEngine(home, { env = {}, secret, screenLocked, userData, host } = {}) {
  const child = fork(path.join(ROOT, 'src', 'engine', 'engine.mjs'), [], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...env } });
  let n = 0; const pending = new Map(); const events = [];
  child.on('message', (m) => {
    if (m.type === 'reply') { const p = pending.get(m.id); pending.delete(m.id); if (p) (m.ok ? p.resolve(m.result) : p.reject(new Error(m.error))); }
    if (m.type === 'event') events.push(m);
    if (m.type === 'host' && host) Promise.resolve().then(() => host(m.method, m.params)).then((result) => child.send({ type: 'hostReply', id: m.id, ok: true, result }), (error) => child.send({ type: 'hostReply', id: m.id, ok: false, error: error.message }));
  });
  const exited = new Promise((r) => child.once('exit', r));
  await new Promise((resolve, reject) => {
    // Events may come before 'started' (e.g. a task that continues after a restart): wait for that message only.
    const onStart = (m) => { if (m?.type !== 'started') return; child.off('message', onStart); if (m.ok) resolve(); else reject(new Error(m.error)); };
    child.on('message', onStart);
    child.send({ type: 'start', home, version: 'test', secret, ...(userData ? { userData } : {}), ...(screenLocked ? { screenLocked: true } : {}) });
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++n; pending.set(id, { resolve, reject }); child.send({ type: 'call', id, method, params }); });
  const taskDone = (id, ms = 20000) => until(async () => { const x = await call('tasks.get', { id }); return !['queued', 'running'].includes(x.status) && x.pid == null && x; }, `tarea #${id}`, ms);
  return {
    child, call, events, taskDone, exited,
    // A clean stop (shutdown) or a crash (kill): both wait until the process is gone.
    stop: async () => { try { child.send({ type: 'shutdown' }); } catch { /* gone */ } await Promise.race([exited, wait(5000)]); },
    kill: async () => { child.kill('SIGKILL'); await exited; }
  };
}

// Lines the fake agents wrote to a run's registro.jsonl (a task: its id; a conversation: conversaciones/<id>).
export function fakeLog(home, run) {
  const file = path.join(home, 'core', 'ejecuciones', String(run), 'registro.jsonl');
  let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch { return []; }
  return text.split('\n').filter((l) => l.startsWith('{"fake"')).map((l) => JSON.parse(l));
}

// 3.8.3: Ajustes is a folder of files (src/ui/views/settings/); tests that read its source read them all, in order.
export const settingsSource = () => ['index', 'rows', 'general', 'devices', 'about'].map((f) => fs.readFileSync(path.join(ROOT, 'src', 'ui', 'views', 'settings', `${f}.jsx`), 'utf8')).join('\n');

// A one-use token of the master password for changing a rail's value (config.save, rails.set): creates the password the first time.
export async function railsToken(call, password = 'una frase larga de prueba') {
  if (!(await call('master.state')).exists) await call('master.create', { password });
  return (await call('master.unlock', { password, purpose: 'rails' })).unlock;
}
