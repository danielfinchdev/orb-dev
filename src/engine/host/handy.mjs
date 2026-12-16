// Handy (https://github.com/cjpais/Handy, MIT, local speech-to-text) driven from Orb's microphone, and its one-click install.
// Two rules shape this file: the program that runs is only ever the one detection found in the known install folders (never a
// path from the window or an agent), and the installer is the single pinned release asset, checked three ways before it runs.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { detectEngines } from './dictation.mjs';
import { ctx } from '../../platform/context.mjs';

// Pinned on purpose: a newer Handy is a decision for a new Orb release, not something to fetch on the fly.
export const HANDY_RELEASE = Object.freeze({
  url: 'https://github.com/cjpais/Handy/releases/download/v0.10.3/Handy_0.10.3_x64-setup.exe',
  size: 17215632,
  sha256: 'aefe94ed92b2caa89813827fbc08e230b2809edda9c381a0f7e576353d7d437a',
  signer: 'YNYNG LLC'
});

// Fixed command lines: nothing the window sends ever reaches argv.
export const HANDY_ARGS = Object.freeze({ toggle: ['--toggle-transcription'], cancel: ['--cancel'], start: ['--start-hidden'] });
export const INSTALL_ARGS = Object.freeze(['/S']);
export const INSTALL_TIMEOUT_MS = 5 * 60_000;
const DOWNLOAD_TIMEOUT_MS = 5 * 60_000;
const SIGNATURE_TIMEOUT_MS = 60_000;

const failure = (code) => Object.assign(new Error(code), { code });

// Handy is a long-lived tray app: «handy --toggle-transcription» either hands the order to the running copy and exits, or
// (when Handy is closed) becomes the running copy. Waiting for it with a timeout would kill Handy, so it is started detached
// and only «it started» is awaited.
function startDetached(file, args, spawnFn) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawnFn(file, args, { detached: true, stdio: 'ignore', windowsHide: true, shell: false }); } catch (error) { reject(error); return; }
    child.once('error', reject);
    child.once('spawn', () => { child.unref?.(); resolve(true); });
  });
}

const signedByPublisher = (sig, release = HANDY_RELEASE) => sig?.status === 'Valid' && String(sig.subject).includes(release.signer);

// An installed handy.exe is run only if its Authenticode signature is valid and from Handy's publisher: even inside the
// folders the guard closes, a swapped file must not start. Cached by path, size and modified time, so the check costs a
// second once, not on every press.
const trusted = new Map();
export async function trustedHandy(file, { verifySignature = checkSignature } = {}) {
  let st; try { st = fs.statSync(file); } catch { return false; }
  const key = `${file}|${st.size}|${st.mtimeMs}`;
  if (trusted.get(file) === key) return true;
  if (!signedByPublisher(await verifySignature(file))) { trusted.delete(file); return false; }
  trusted.set(file, key);
  return true;
}

async function runnableHandy(detect, verify) {
  const file = (await detect())?.handy?.file;
  if (!file) return { code: 'notFound' };
  if (!(await verify(file))) return { code: 'untrusted' };
  return { file };
}

// action: 'toggle' | 'cancel'. Never throws: → { ok: true } or { ok: false, code: 'notFound' | 'untrusted' | 'failed' }.
export async function driveHandy(action, { detect = detectEngines, spawnFn = spawn, verify = trustedHandy } = {}) {
  const args = Object.hasOwn(HANDY_ARGS, action) && action !== 'start' ? HANDY_ARGS[action] : null;
  if (!args) return { ok: false, code: 'failed' };
  try {
    const r = await runnableHandy(detect, verify);
    if (!r.file) return { ok: false, code: r.code };
    await startDetached(r.file, args, spawnFn);
    return { ok: true };
  } catch { return { ok: false, code: 'failed' }; }
}

// «Open Handy when Orb starts»: once, hidden, and only if it is installed and genuine. Never throws.
export async function startHandyHidden(deps = {}) {
  const { detect = detectEngines, spawnFn = spawn, verify = trustedHandy } = deps;
  try {
    const r = await runnableHandy(detect, verify);
    if (!r.file) return false;
    await startDetached(r.file, HANDY_ARGS.start, spawnFn);
    return true;
  } catch { return false; }
}

// Authenticode check through PowerShell. The path travels in an environment variable, so it can never be parsed as code.
export function checkSignature(file, { run = execFile } = {}) {
  const script = '$s = Get-AuthenticodeSignature -LiteralPath $env:ORB_VERIFY_FILE; [Console]::Out.Write((@{ status = [string]$s.Status; subject = [string]$s.SignerCertificate.Subject } | ConvertTo-Json -Compress))';
  return new Promise((resolve) => {
    run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
      { timeout: SIGNATURE_TIMEOUT_MS, windowsHide: true, env: { ...process.env, ORB_VERIFY_FILE: file } }, (error, stdout) => {
        if (error) { resolve({ status: 'Error', subject: '' }); return; }
        try { const r = JSON.parse(String(stdout)); resolve({ status: String(r.status), subject: String(r.subject ?? '') }); } catch { resolve({ status: 'Error', subject: '' }); }
      });
  });
}

function runInstaller(file, args, { run = execFile } = {}) {
  // No timeout option: execFile would kill a slow installer half way. The caller stops waiting instead.
  return new Promise((resolve, reject) => { run(file, args, { windowsHide: true }, (error) => (error ? reject(failure('installFailed')) : resolve(true))); });
}

// Streams the response into memory, hashing as it goes, and stops at once if it is bigger than the pinned size.
async function download(url, { fetchFn, signal, release }) {
  const res = await fetchFn(url, { redirect: 'follow', signal });
  if (!res?.ok || !res.body) throw failure('download');
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > 0 && declared !== release.size) throw failure('badSize');
  const hash = crypto.createHash('sha256');
  const chunks = []; let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > release.size) throw failure('badSize');
    hash.update(chunk); chunks.push(Buffer.from(chunk));
  }
  return { bytes: Buffer.concat(chunks), size, sha256: hash.digest('hex') };
}

let current = null; // the install in progress: one at a time. { controller, stage: 'downloading' | 'installing' }

// Only the download can be stopped; once the installer runs it is left to finish.
export function cancelHandyInstall() { if (!current || current.stage !== 'downloading') return false; current.controller.abort(); return true; }
export const handyInstallStage = () => current?.stage ?? 'idle';

// Where the verified installer is written and run from: inside Orb's own core folder, which the guard closes to agents
// (a shared temp folder would let one swap the file or plant a DLL next to it after the checks).
const installRoot = () => (ctx.paths?.internal ? path.join(ctx.paths.internal, 'instalador-handy') : null);

// The explicit «Install Handy» click. → { found, file } after re-detecting. Errors carry a code:
// unsupported, busy, download, badSize, badHash, badSigner, installFailed, timeout, canceled. The installer file is always removed.
export async function installHandy({
  platform = process.platform, arch = process.arch, release = HANDY_RELEASE, fetchFn = globalThis.fetch,
  verifySignature = checkSignature, install = runInstaller, detect = detectEngines, root = installRoot(), waitMs = INSTALL_TIMEOUT_MS
} = {}) {
  if (platform !== 'win32' || arch !== 'x64') throw failure('unsupported');
  if (current) throw failure('busy');
  const controller = new AbortController();
  current = { controller, stage: 'downloading' };
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS); timer.unref?.();
  let dir = null;
  try {
    if (!root) throw failure('installFailed');
    let got;
    try { got = await download(release.url, { fetchFn, signal: controller.signal, release }); } catch (error) {
      // a real abort throws a DOMException whose numeric code is not ours: ask the signal first
      if (controller.signal.aborted) throw failure('canceled');
      if (typeof error.code === 'string') throw error;
      throw failure('download');
    } finally { clearTimeout(timer); }
    if (got.size !== release.size) throw failure('badSize');
    if (got.sha256 !== release.sha256) throw failure('badHash');
    // Written from the verified bytes into a folder only this call made, checked as a file, then re-hashed right before it
    // runs: what is verified is what runs.
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* leftovers of an earlier run */ }
    fs.mkdirSync(root, { recursive: true });
    dir = fs.mkdtempSync(path.join(root, 'handy-'));
    const file = path.join(dir, path.basename(new URL(release.url).pathname));
    fs.writeFileSync(file, got.bytes, { flag: 'wx' });
    const sig = await verifySignature(file);
    if (!signedByPublisher(sig, release)) throw failure('badSigner');
    if (crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== release.sha256) throw failure('badHash');
    current.stage = 'installing';
    let timedOut = false; let wait;
    const running = install(file, INSTALL_ARGS); running.catch(() => {});
    // not unref'd: while the owner waits for the installer, this wait is what keeps the call alive; cleared once it settles
    await Promise.race([
      running,
      new Promise((resolve) => { wait = setTimeout(() => { timedOut = true; resolve(); }, waitMs); })
    ]).finally(() => clearTimeout(wait));
    const found = (await detect())?.handy;
    if (timedOut && !(found?.found && await trustedHandy(found.file, { verifySignature }))) throw failure('timeout');
    return { found: Boolean(found?.found), file: found?.file ?? null };
  } finally {
    current = null; clearTimeout(timer);
    if (dir) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* removed on the next install */ } }
  }
}
