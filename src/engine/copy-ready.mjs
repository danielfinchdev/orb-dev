// Ready-to-use copies: what an isolated copy (a chat's worktree or a task's) gets right after it is made: the files git does
// not keep (.env), the project's setup commands and, on demand, its web preview. One entry point, readyCopy(), is called
// after the copy exists; nothing here ever writes outside the copy or reads outside the project.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { ctx, tr } from '../platform/context.mjs';
import { git } from '../platform/git.mjs';
import { cleanEnv, killTree } from '../platform/proc.mjs';
import { decide } from '../domain/security/guard.mjs';
import { gitPushBarrier } from '../domain/security/git-barrier.mjs';
import { pushBarrierEnv } from '../domain/security/native-modes.mjs';
import { riskCategories } from '../domain/security/guard/risks.mjs';
import { ownPorts } from './host/host.mjs';

// On Unix the setup and preview commands run through `sh -c`, so the real server is a grandchild: they start as
// leaders of their own process group, which lets killTree stop the whole group and not just the shell.
const IS_WIN = process.platform === 'win32';

export const SETUP_MS = 10 * 60_000; // a setup that runs longer is stopped
export const PREVIEW_WAIT_MS = 90_000;
export const MAX_FILES = 40; // files copied per pattern list
export const MAX_FILE_BYTES = 2 * 1024 * 1024; // a secrets file is small; anything bigger is data, not configuration
const MAX_PATTERNS = 30; const MAX_SETUP = 10; const MAX_TEXT = 500; const MAX_APPROVALS = 100; const LOG_MAX = 200_000;

const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');
const lower = (p) => path.resolve(String(p)).toLowerCase();
const userError = (key, vars) => Object.assign(new Error(tr(key, vars)), { userFacing: true });
const within = (root, file) => { const r = lower(root); const f = lower(file); return f === r || f.startsWith(r + path.sep); };
const real = (p) => { try { return fs.realpathSync.native(p); } catch { return null; } };

export const settingsKey = (name) => `projcopy:${String(name).toLowerCase()}`;
const approvalsKey = (name) => `projcopyok:${String(name).toLowerCase()}`;
// A copy is known by its worktree's top folder, so a project in a subfolder of its repo has one key however it is named.
// Asked to git once per folder (a call costs ~90 ms on Windows and the window asks often); forgetCopy drops it, so a folder
// made again under the same name is asked again, and the key of a copy that is already gone is still known when it is forgotten.
const keys = new Map();
const keyOf = (copyPath) => {
  const at = lower(copyPath);
  if (keys.has(at)) return keys.get(at);
  try { const top = git(copyPath, 'rev-parse', '--show-toplevel').stdout.trim(); if (top) { const k = lower(real(top) ?? top); keys.set(at, k); return k; } } catch { /* not a repository (any more) */ }
  return lower(real(copyPath) ?? copyPath);
};
const readyKey = (copyPath) => `copyready:${sha(keyOf(copyPath)).slice(0, 24)}`;

// ---- the project's settings

// Why a pattern may not be used (null: it may). Relative to the project, forward slashes, no wildcard before the last
// segment, and never a way out of the project, into git's own folder or into Orb's core.
export function patternProblem(raw) {
  if (typeof raw !== 'string') return 'type';
  const p = raw.trim().replace(/\\/g, '/');
  if (!p || p.length > 200 || /[\0\r\n]/.test(p)) return 'empty';
  if (p.startsWith('/') || /^[a-z]:/i.test(p) || p.startsWith('~')) return 'absolute';
  const parts = p.split('/').filter((s) => s !== '' && s !== '.');
  if (!parts.length) return 'empty';
  if (parts.some((s) => s === '..' || /^\.+$/.test(s))) return 'outside';
  if (parts.some((s) => s.toLowerCase() === '.git')) return 'git';
  const internal = ctx.paths?.internal ? path.basename(ctx.paths.internal).toLowerCase() : 'core';
  if (parts.some((s) => ['core', internal].includes(s.toLowerCase()))) return 'core';
  if (parts.slice(0, -1).some((s) => /[*?]/.test(s))) return 'wildcard';
  if (parts.some((s) => /[<>:"|]/.test(s))) return 'chars';
  return null;
}
const cleanPattern = (raw) => String(raw).trim().replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.').join('/');
const cleanList = (list, max) => [...new Set((Array.isArray(list) ? list : []).filter((x) => typeof x === 'string').map((x) => x.trim()).filter(Boolean))].slice(0, max);

// The settings as the code uses them (always complete, whatever the row holds).
export function readSettings(board, name) {
  const raw = board.settingJson(settingsKey(name)) ?? {};
  const files = cleanList(raw.copyFiles, MAX_PATTERNS).filter((p) => patternProblem(p) === null).map(cleanPattern);
  const setup = cleanList(raw.setup, MAX_SETUP).filter((c) => c.length <= MAX_TEXT && !/[\r\n]/.test(c));
  const command = typeof raw.preview?.command === 'string' && raw.preview.command.length <= MAX_TEXT && !/[\r\n]/.test(raw.preview.command) ? raw.preview.command.trim() : '';
  const url = typeof raw.preview?.path === 'string' && /^\/[\w\-./~%?=&#]*$/.test(raw.preview.path) && !raw.preview.path.startsWith('//') ? raw.preview.path : '/';
  return { copyFiles: files, setup, preview: { command, path: url } };
}

// Checks what the owner typed and saves it; throws (with the reason) for a pattern or text that cannot be kept.
export function saveSettings(board, name, input) {
  if (!input || typeof input !== 'object') throw userError('msg.api.badParams');
  const files = cleanList(input.copyFiles, MAX_PATTERNS + 1);
  if (files.length > MAX_PATTERNS) throw userError('msg.copyReady.tooMany', { n: MAX_PATTERNS });
  for (const p of files) if (patternProblem(p)) throw userError('msg.copyReady.badPattern', { pattern: p.slice(0, 80) });
  const setup = cleanList(input.setup, MAX_SETUP + 1);
  if (setup.length > MAX_SETUP) throw userError('msg.copyReady.tooMany', { n: MAX_SETUP });
  const command = typeof input.preview?.command === 'string' ? input.preview.command.trim() : '';
  for (const c of [...setup, command].filter(Boolean)) if (c.length > MAX_TEXT || /[\r\n]/.test(c)) throw userError('msg.copyReady.badCommand');
  const url = typeof input.preview?.path === 'string' && input.preview.path ? input.preview.path : '/';
  if (!/^\/[\w\-./~%?=&#]*$/.test(url) || url.startsWith('//')) throw userError('msg.copyReady.badUrl');
  const clean = { copyFiles: files.map(cleanPattern), setup, preview: { command, path: url } };
  const empty = !clean.copyFiles.length && !clean.setup.length && !clean.preview.command;
  board.settingJson(settingsKey(name), empty ? null : clean);
  board.changed('projects');
  return readSettings(board, name);
}

// What Orb would propose for a project that has nothing set yet (only proposed: the owner decides).
export function suggestSettings(projectPath) {
  const out = { copyFiles: [], setup: [], preview: { command: '', path: '/' } };
  const has = (f) => fs.existsSync(path.join(projectPath, f));
  if (has('pnpm-lock.yaml')) out.setup.push('pnpm install');
  else if (has('package-lock.json')) out.setup.push('npm ci');
  else if (has('yarn.lock')) out.setup.push('yarn install');
  for (const f of ['.env', '.env.local']) {
    if (!has(f)) continue;
    const ig = git(projectPath, 'check-ignore', '-q', '--', f);
    if (ig.status === 0 && patternProblem(f) === null) out.copyFiles.push(f);
  }
  try {
    const scripts = JSON.parse(fs.readFileSync(path.join(projectPath, 'package.json'), 'utf8'))?.scripts ?? {};
    if (typeof scripts.dev === 'string') out.preview.command = 'npm run dev -- --port $PORT';
  } catch { /* no package.json */ }
  return out;
}

// ---- the guard

// What a command may run besides its own text: the package.json scripts and the .npmrc of the folder it runs in.
const contentOf = (dir) => { let npmrc = ''; try { npmrc = fs.readFileSync(path.join(dir, '.npmrc'), 'utf8'); } catch { /* none */ } return sha(`${scriptsOf(dir)}\0${npmrc}`); };
// What the owner approves is the text AND that content: the same text over other scripts is another command.
const commandHash = (project, command, dir = project.path) => sha(`${String(project.name).toLowerCase()}\0${lower(project.path)}\0${command}\0${contentOf(dir)}`);
const approvedHashes = (board, name) => { const l = board.settingJson(approvalsKey(name)); return Array.isArray(l) ? l : []; };

// The guard's word on a command as an agent in «Aceptar ediciones» would get it, inside the copy.
export function verdict(command, copyPath, guard = decide) {
  // Publishing is the guard's fixed limit: nobody types «súbelo» for a setup command, so it is never run, not even approved.
  if (riskCategories(command).includes('publish')) return { decision: 'deny', reason: tr('msg.copyReady.noPublish') };
  return guard({ permission: 'editar', tool: 'Bash', kind: 'execute', command, internalDir: ctx.paths?.internal, cwd: copyPath, lang: ctx.config?.language, projectDir: copyPath, userAsked: [] });
}

const scriptsOf = (dir) => { try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'))?.scripts ?? {}); } catch { return ''; } };

// May this command run? → { run: true } | { run: false, why: 'deny'|'ask', reason }. «ask» is let through only for a
// command the owner approved with exactly this text for this project.
export function permit(board, project, command, copyPath, guard = decide) {
  const v = verdict(command, copyPath, guard);
  if (v.decision === 'allow') return { run: true };
  if (v.decision === 'ask') {
    const approved = approvedHashes(board, project.name);
    // approved for the content this folder has now
    if (approved.includes(commandHash(project, command, copyPath))) return { run: true };
    // approved for what the project had, and the copy's scripts differ from it: said apart
    if (approved.includes(commandHash(project, command, project.path))) return { run: false, why: 'ask', reason: tr('msg.copyReady.scriptsChanged') };
  }
  return { run: false, why: v.decision === 'ask' ? 'ask' : 'deny', reason: v.reason ?? '' };
}

// The owner approves one command of the project (the one currently set); the guard must not have denied it.
export function approveCommand(board, project, command, guard = decide) {
  const s = readSettings(board, project.name);
  const text = typeof command === 'string' ? command.trim() : '';
  if (!text || ![...s.setup, s.preview.command].includes(text)) throw userError('msg.copyReady.notSet');
  const v = verdict(text, project.path, guard);
  if (v.decision === 'deny') throw userError('msg.copyReady.denied', { command: text.slice(0, 120), reason: v.reason ?? '' });
  const list = approvedHashes(board, project.name);
  const h = commandHash(project, text);
  if (!list.includes(h)) board.settingJson(approvalsKey(project.name), [...list, h].slice(-MAX_APPROVALS));
  return { approved: true };
}

// What each command of the settings would get (for the window's card): allowed, needs the owner's approval, or refused.
export function verdicts(board, project, guard = decide) {
  const s = readSettings(board, project.name);
  const one = (command) => { const p = permit(board, project, command, project.path, guard); return { command, state: p.run ? 'ok' : p.why, reason: p.reason ?? '' }; };
  return { setup: s.setup.map(one), preview: s.preview.command ? one(s.preview.command) : null };
}

// ---- state of each copy

const states = new Map(); // copy path -> { status: 'preparing' | 'ready' | 'failed' | 'approval', message, log, files }
const running = new Map(); // copy path -> the setup command's process
const previews = new Map(); // copy path -> { child, port, url }
const reserved = new Set(); // ports given to previews
const busy = new Set(); // copies with a setup or a preview being started: a second request waits for it, never doubles it

export const stateOf = (copyPath) => ({ ...(states.get(keyOf(copyPath)) ?? { status: 'none' }), preview: previews.has(keyOf(copyPath)) ? { port: previews.get(keyOf(copyPath)).port, url: previews.get(keyOf(copyPath)).url } : null });
const setState = (board, copyPath, patch) => {
  const key = keyOf(copyPath);
  states.set(key, { ...(states.get(key) ?? { status: 'none' }), ...patch });
  board.changed('copies');
};

// Files recorded as copied into this copy, with the hash they had: a copy removed with them untouched loses nothing.
export function copiedIn(board, copyPath) { return board.settingJson(readyKey(copyPath))?.copied ?? {}; }
export const sameAsCopied = (board, copyPath, rel, file) => {
  const want = copiedIn(board, copyPath)[rel];
  if (!want) return false;
  try { return crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex') === want; } catch { return false; }
};

// ---- files

// The files a pattern names inside the project (a wildcard only in the last segment).
function matches(projectPath, pattern) {
  const parts = pattern.split('/'); const last = parts.pop();
  const dir = path.join(projectPath, ...parts);
  if (!/[*?]/.test(last)) return [path.join(dir, last)];
  const rx = new RegExp(`^${last.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]')}$`, 'i');
  try { return fs.readdirSync(dir).filter((n) => rx.test(n)).map((n) => path.join(dir, n)); } catch { return []; }
}

// Copies the ignored files the settings name. Reads only inside the project, writes only inside the copy, never follows a
// link, skips what git tracks (the copy already has it) and what is not ignored. → { copied: { rel: sha1 }, skipped: [...] }
export function copyFiles(projectPath, copyPath, patterns) {
  const copied = {}; const skipped = [];
  const srcRoot = real(projectPath); const dstRoot = real(copyPath);
  if (!srcRoot || !dstRoot) return { copied, skipped: patterns };
  const core = ctx.paths?.internal ? real(ctx.paths.internal) : null;
  // the repository's own top folder, to give the recorded keys relative to it (git status reports them so)
  const top = git(copyPath, 'rev-parse', '--show-toplevel').stdout.trim();
  const base = top && real(top) ? path.relative(real(top), dstRoot).split(path.sep).filter(Boolean).join('/') : '';
  let n = 0;
  for (const pattern of patterns) {
    if (patternProblem(pattern)) { skipped.push(pattern); continue; }
    for (const file of matches(projectPath, pattern)) {
      if (n >= MAX_FILES) { skipped.push(pattern); break; }
      const rel = path.relative(projectPath, file).split(path.sep).join('/');
      try {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.size > MAX_FILE_BYTES) { skipped.push(rel); continue; }
        const src = real(file);
        if (!src || !within(srcRoot, src) || (core && within(core, src))) { skipped.push(rel); continue; }
        if (git(projectPath, 'check-ignore', '-q', '--', rel).status !== 0) { skipped.push(rel); continue; }
        const dest = path.join(copyPath, ...rel.split('/'));
        if (!within(dstRoot, path.resolve(dest)) || fs.existsSync(dest)) { skipped.push(rel); continue; }
        // the nearest folder that exists must be the copy's own before anything is made below it (a link could lead out)
        let up = path.dirname(dest); while (!fs.existsSync(up)) up = path.dirname(up);
        const upReal = real(up);
        if (!upReal || !within(dstRoot, upReal)) { skipped.push(rel); continue; }
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        // the folder just made (or found) must still be the copy's own: a link in the copy could lead out of it
        const parent = real(path.dirname(dest));
        if (!parent || !within(dstRoot, parent)) { skipped.push(rel); continue; }
        fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
        copied[[base, rel].filter(Boolean).join('/')] = crypto.createHash('sha1').update(fs.readFileSync(dest)).digest('hex');
        n++;
      } catch { skipped.push(rel); }
    }
  }
  return { copied, skipped };
}

// ---- running commands

const logFile = (copyPath) => path.join(ctx.paths.runs, 'copias', `${sha(keyOf(copyPath)).slice(0, 16)}.log`);
// The environment that makes every `git push` of the program fail (the copy's scripts are the project's, not the owner's words);
// when the remotes cannot be listed the base barrier still holds.
async function barrierFor(dir, env = {}) {
  const base = cleanEnv(env);
  try { return (await gitPushBarrier(dir, { base })).env ?? pushBarrierEnv({ base }); } catch { return pushBarrierEnv({ base }); }
}
// Bumped whenever a copy (or every copy) is told to stop: work that was still getting ready to start then does not start,
// and a setup that was killed leaves its record as «preparing» so the next start takes it up again.
const stops = new Map(); let allStops = 0;
const stamp = (copyPath) => `${allStops}:${stops.get(keyOf(copyPath)) ?? 0}`;
async function shellRun(command, { cwd, env = {}, log, timeoutMs, onChild }) {
  const before = stamp(cwd);
  const barrier = await barrierFor(cwd, env);
  if (stamp(cwd) !== before) return { code: null, error: 'stopped' };
  return new Promise((resolve) => {
    let child;
    try { child = spawn(command, { cwd, env: cleanEnv({ ...env, ...barrier }), shell: true, detached: !IS_WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); } catch (error) { resolve({ code: null, error: error.message }); return; }
    onChild?.(child);
    let size = 0; let timedOut = false;
    const sink = (chunk) => { if (size < LOG_MAX) { size += chunk.length; try { fs.appendFileSync(log, chunk); } catch { /* the log is a courtesy */ } } };
    child.stdout.on('data', sink); child.stderr.on('data', sink);
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs); timer.unref?.();
    child.on('error', (error) => { clearTimeout(timer); resolve({ code: null, error: error.message }); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, timedOut }); });
  });
}

// Setup commands, one after the other, in the copy; stops at the first one that is refused, waits for approval or fails.
async function runSetup(args) {
  const k = keyOf(args.copyPath);
  if (busy.has(`setup:${k}`)) return;
  busy.add(`setup:${k}`);
  try { await runSetupNow(args); } finally { busy.delete(`setup:${k}`); }
}
async function runSetupNow({ board, project, copyPath, commands, guard, emit, timeoutMs, run, again = false }) {
  const log = logFile(copyPath);
  fs.mkdirSync(path.dirname(log), { recursive: true }); fs.writeFileSync(log, '');
  setState(board, copyPath, { status: 'preparing', message: '', log });
  const key = keyOf(copyPath);
  const fail = (message, status = 'failed', extra = {}) => { settled(board, copyPath); setState(board, copyPath, { status, message, log, ...extra }); try { board.notice?.(message, 'warning'); } catch { /* a notice is a courtesy */ } emit?.('copy:ready', { path: copyPath, status }); };
  for (const command of commands) {
    // A setup taken up again after Orb closed in the middle of it ran beside an agent that may have changed what it runs
    // (a dependency with an install script): only what the guard lets through on its own runs; the owner starts the rest.
    const ok = again ? (verdict(command, copyPath, guard).decision === 'allow' ? { run: true } : { run: false, why: 'ask', reason: tr('msg.copyReady.scriptsChanged') }) : permit(board, project, command, copyPath, guard);
    if (!ok.run) {
      if (ok.why === 'ask') return fail(tr('msg.copyReady.needsApproval', { command: command.slice(0, 120), reason: ok.reason }), 'approval', { command });
      return fail(tr('msg.copyReady.denied', { command: command.slice(0, 120), reason: ok.reason }));
    }
    fs.appendFileSync(log, `\n$ ${command}\n`);
    const at = stamp(copyPath);
    const r = await run(command, { cwd: copyPath, log, timeoutMs, onChild: (c) => running.set(key, c) });
    running.delete(key);
    if (stamp(copyPath) !== at) return; // stopped on purpose (the copy goes, or Orb closes): nothing to report
    if (r.timedOut) return fail(tr('msg.copyReady.timeout', { command: command.slice(0, 120), minutes: Math.round(timeoutMs / 60_000) }));
    if (r.error || r.code !== 0) return fail(tr('msg.copyReady.failed', { command: command.slice(0, 120), code: r.error ?? r.code ?? '?', log }));
  }
  settled(board, copyPath);
  setState(board, copyPath, { status: 'ready', message: '', log });
  emit?.('copy:ready', { path: copyPath, status: 'ready' });
}
// The record of a copy says `preparing` from the moment its setup starts until it ends (well or not): Orb closed in
// between leaves it so, and the next start prepares the copy again instead of taking it for ready.
function settled(board, copyPath) {
  try { const rec = board.settingJson(readyKey(copyPath)); if (rec?.preparing) board.settingJson(readyKey(copyPath), { ...rec, preparing: false }); } catch { /* a closed board */ }
}

// The one entry point. projectPath: the project's folder; copyPath: where the agent works in the copy (the same subfolder).
// Files are copied now; setup runs in the background (`done` settles when it ends, for the callers that wait). A copy
// is prepared once: the same path called again (a task started again) is left as it is.
export function readyCopy({ board, project, copyPath, projectPath = project?.path, guard = decide, emit = null, timeoutMs = SETUP_MS, run = shellRun }) {
  const none = { files: [], skipped: [], setup: 0, done: Promise.resolve() };
  try {
    if (!board || !project || !copyPath || !projectPath || !fs.existsSync(copyPath) || lower(copyPath) === lower(projectPath)) return none;
    const s = readSettings(board, project.name);
    if (!s.copyFiles.length && !s.setup.length) return none;
    const rec = board.settingJson(readyKey(copyPath));
    // made ready before: left as it is, unless its setup was cut short (Orb closed) and nothing in this run has taken it up
    if (rec && !(rec.preparing && !states.has(keyOf(copyPath)))) return none;
    const { copied, skipped } = rec ? { copied: rec.copied ?? {}, skipped: [] } : s.copyFiles.length ? copyFiles(projectPath, copyPath, s.copyFiles) : { copied: {}, skipped: [] };
    board.settingJson(readyKey(copyPath), { at: rec?.at ?? new Date().toISOString(), project: project.name, copied, ...(s.setup.length ? { preparing: true } : {}) });
    const inside = { ...project, path: projectPath };
    if (!s.setup.length) { setState(board, copyPath, { status: 'ready', message: '', files: Object.keys(copied) }); return { files: Object.keys(copied), skipped, setup: 0, done: Promise.resolve() }; }
    setState(board, copyPath, { status: 'preparing', message: '', files: Object.keys(copied) });
    const done = runSetup({ board, project: inside, copyPath, commands: s.setup, guard, emit, timeoutMs, run, again: Boolean(rec) }).catch((error) => {
      setState(board, copyPath, { status: 'failed', message: error.message });
    });
    return { files: Object.keys(copied), skipped, setup: s.setup.length, done };
  } catch (error) {
    try { board.notice?.(tr('msg.copyReady.failedAll', { error: error.message }), 'warning'); } catch { /* a notice is a courtesy */ }
    return none;
  }
}

// Runs the setup again (after the owner approved a command or fixed the problem).
export function retrySetup({ board, project, copyPath, guard = decide, emit = null, timeoutMs = SETUP_MS, run = shellRun }) {
  const s = readSettings(board, project.name);
  if (!s.setup.length) return Promise.resolve();
  return runSetup({ board, project, copyPath, commands: s.setup, guard, emit, timeoutMs, run });
}

// ---- web preview

const free = (port) => new Promise((resolve) => { const srv = net.createServer(); srv.on('error', () => resolve(false)); srv.listen(port, '127.0.0.1', () => srv.close(() => resolve(true))); });
// A port the system just gave out and no preview or Orb server has.
export async function freePort() {
  for (let i = 0; i < 50; i++) {
    const port = await new Promise((resolve, reject) => { const srv = net.createServer(); srv.on('error', reject); srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); }); });
    if (!reserved.has(port) && !ownPorts.has(port) && await free(port)) return port;
  }
  throw userError('msg.copyReady.noPort');
}
const answers = (port) => new Promise((resolve) => {
  let left = 2; let up = false;
  const done = () => { if (--left === 0) resolve(up); };
  for (const host of ['127.0.0.1', '::1']) { const c = net.connect({ port, host, timeout: 800 }); c.on('connect', () => { up = true; c.destroy(); done(); }); c.on('error', () => { c.destroy(); done(); }); c.on('timeout', () => { c.destroy(); done(); }); }
});

// True when something answers on this PC's address in the local network (a dev server that ignored the request to listen on
// 127.0.0.1 only): the copy, with its copied .env files, would be served to everyone on the network.
export const lanAnswers = async (port) => {
  const addrs = Object.values(os.networkInterfaces()).flat().filter((i) => i && !i.internal && (i.family === 'IPv4' || (i.family === 'IPv6' && !/^fe80/i.test(i.address)))).map((i) => i.address);
  for (const host of addrs) if (await new Promise((resolve) => { const c = net.connect({ port, host, timeout: 800 }); c.on('connect', () => { c.destroy(); resolve(true); }); c.on('error', () => { c.destroy(); resolve(false); }); c.on('timeout', () => { c.destroy(); resolve(false); }); })) return true;
  return false;
};

// Starts the preview of this copy (once; asked again it returns the one running). → { port, url }; opening it is the caller's.
export async function startPreview({ board, project, copyPath, guard = decide, waitMs = PREVIEW_WAIT_MS, ready = answers, start = null, exposed = lanAnswers }) {
  const key = keyOf(copyPath);
  const have = previews.get(key);
  // still starting: the page is not answering yet, so it is not offered
  if (have && have.ready === false) throw userError('msg.copyReady.busy');
  if (have) return { port: have.port, url: have.url, reused: true };
  if (busy.has(`preview:${key}`)) throw userError('msg.copyReady.busy');
  busy.add(`preview:${key}`);
  try { return await startPreviewNow({ board, project, copyPath, key, guard, waitMs, ready, start, exposed }); } finally { busy.delete(`preview:${key}`); }
}
async function startPreviewNow({ board, project, copyPath, key, guard, waitMs, ready, start, exposed }) {
  const s = readSettings(board, project.name);
  if (!s.preview.command) throw userError('msg.copyReady.noPreview');
  const ok = permit(board, project, s.preview.command, copyPath, guard);
  if (!ok.run) throw userError(ok.why === 'ask' ? 'msg.copyReady.needsApproval' : 'msg.copyReady.denied', { command: s.preview.command.slice(0, 120), reason: ok.reason });
  const port = await freePort();
  reserved.add(port);
  const command = s.preview.command.replace(/\$\{?PORT\}?|%PORT%/g, String(port));
  const url = `http://localhost:${port}${s.preview.path}`;
  const stampBefore = stamp(copyPath);
  const barrier = start ? {} : await barrierFor(copyPath);
  if (stamp(copyPath) !== stampBefore) { reserved.delete(port); throw userError('msg.copyReady.busy'); }
  const log = logFile(`${copyPath}#preview`);
  fs.mkdirSync(path.dirname(log), { recursive: true }); fs.writeFileSync(log, '');
  let exited = false;
  const child = start ? start(command, { cwd: copyPath, port }) : spawn(command, { cwd: copyPath, env: cleanEnv({ PORT: String(port), HOST: '127.0.0.1', HOSTNAME: '127.0.0.1', ...barrier }), shell: true, detached: !IS_WIN, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const entry = { child, port, url, ready: false };
  previews.set(key, entry);
  const forget = () => { exited = true; reserved.delete(port); if (previews.get(key) === entry) previews.delete(key); board.changed('copies'); };
  child.on?.('exit', forget); child.on?.('error', forget);
  let size = 0; const sink = (chunk) => { if (size < LOG_MAX) { size += chunk.length; try { fs.appendFileSync(log, chunk); } catch { /* courtesy */ } } };
  child.stdout?.on('data', sink); child.stderr?.on('data', sink);
  const end = Date.now() + waitMs;
  while (!exited && Date.now() < end) { if (await ready(port)) {
      // listening beyond this PC (the program ignored HOST): never kept
      if (await exposed(port)) { stopPreview(copyPath); throw userError('msg.copyReady.exposed'); }
      entry.ready = true; board.changed('copies'); return { port, url };
    } await new Promise((r) => setTimeout(r, 400)); }
  stopPreview(copyPath);
  throw userError('msg.copyReady.previewFailed', { log });
}

export function stopPreview(copyPath) {
  const e = previews.get(keyOf(copyPath));
  if (!e) return false;
  previews.delete(keyOf(copyPath)); reserved.delete(e.port);
  killTree(e.child);
  return true;
}

// The copy is about to go (removed or closed): only what Orb started in it stops, so a program does not hold its folder.
export function stopCopy(copyPath) {
  stops.set(keyOf(copyPath), (stops.get(keyOf(copyPath)) ?? 0) + 1);
  stopPreview(copyPath);
  const setup = running.get(keyOf(copyPath)); if (setup) { running.delete(keyOf(copyPath)); killTree(setup); }
}
// The copy is gone: its records go with it.
// Called after the folder is gone: its key is the one asked while it existed (keyOf's memory), never a guess from a path git cannot read.
export function forgetCopy(board, copyPath) {
  const key = keyOf(copyPath);
  states.delete(key);
  try { board?.settingJson(`copyready:${sha(key).slice(0, 24)}`, null); } catch { /* a closed board */ }
  keys.delete(lower(copyPath));
}
export function stopAllCopies() { allStops++; for (const key of [...previews.keys()]) stopPreview(key); for (const c of running.values()) killTree(c); running.clear(); }
process.once('exit', stopAllCopies);
