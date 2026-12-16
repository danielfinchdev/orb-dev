// Handy (https://github.com/cjpais/Handy, MIT, local speech-to-text) driven from Orb's microphone, and its one-click install.
// Two rules shape this file: the program that runs is only ever the one detection found in the known install folders (never a
// path from the window or an agent), and the installer is the single pinned release asset, checked three ways before it runs.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn, execFile } from 'node:child_process';
import { detectEngines } from './dictation.mjs';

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

// action: 'toggle' | 'cancel'. Never throws: → { ok: true } or { ok: false, code: 'notFound' | 'failed' }.
export async function driveHandy(action, { detect = detectEngines, spawnFn = spawn } = {}) {
  const args = Object.hasOwn(HANDY_ARGS, action) && action !== 'start' ? HANDY_ARGS[action] : null;
  if (!args) return { ok: false, code: 'failed' };
  try {
    const file = (await detect())?.handy?.file;
    if (!file) return { ok: false, code: 'notFound' };
    await startDetached(file, args, spawnFn);
    return { ok: true };
  } catch { return { ok: false, code: 'failed' }; }
}

// «Open Handy when Orb starts»: once, hidden, and only if it is installed. Never throws.
export async function startHandyHidden(deps = {}) {
  const { detect = detectEngines, spawnFn = spawn } = deps;
  try {
    const file = (await detect())?.handy?.file;
    if (!file) return false;
    await startDetached(file, HANDY_ARGS.start, spawnFn);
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
  return new Promise((resolve, reject) => {
    run(file, args, { timeout: INSTALL_TIMEOUT_MS, windowsHide: true }, (error) => (error ? reject(failure('installFailed')) : resolve(true)));
  });
}

// Streams the response to disk, hashing as it goes, and stops at once if it is bigger than the pinned size.
async function download(url, file, { fetchFn, signal, release }) {
  const res = await fetchFn(url, { redirect: 'follow', signal });
  if (!res?.ok || !res.body) throw failure('download');
  const declared = Number(res.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > 0 && declared !== release.size) throw failure('badSize');
  const hash = crypto.createHash('sha256');
  const out = fs.createWriteStream(file, { flags: 'wx' });
  let size = 0;
  try {
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > release.size) throw failure('badSize');
      hash.update(chunk);
      if (!out.write(chunk)) await new Promise((r) => out.once('drain', r));
    }
  } finally { await new Promise((r) => out.end(r)); }
  return { size, sha256: hash.digest('hex') };
}

let current = null; // the install in progress: one at a time, and the one «cancel» stops

export function cancelHandyInstall() { if (!current) return false; current.abort(); return true; }

// The explicit «Install Handy» click. → { found, file } after re-detecting. Errors carry a code:
// unsupported, busy, download, badSize, badHash, badSigner, installFailed, canceled. The downloaded file is always removed.
export async function installHandy({
  platform = process.platform, arch = process.arch, release = HANDY_RELEASE, fetchFn = globalThis.fetch,
  verifySignature = checkSignature, install = runInstaller, detect = detectEngines, tmpRoot = os.tmpdir()
} = {}) {
  if (platform !== 'win32' || arch !== 'x64') throw failure('unsupported');
  if (current) throw failure('busy');
  const controller = new AbortController();
  current = controller;
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS); timer.unref?.();
  const dir = fs.mkdtempSync(path.join(tmpRoot, 'orb-handy-'));
  try {
    const file = path.join(dir, path.basename(new URL(release.url).pathname));
    let got;
    try { got = await download(release.url, file, { fetchFn, signal: controller.signal, release }); } catch (error) {
      if (error.code) throw error;
      throw failure(controller.signal.aborted ? 'canceled' : 'download');
    } finally { clearTimeout(timer); }
    if (got.size !== release.size) throw failure('badSize');
    if (got.sha256 !== release.sha256) throw failure('badHash');
    const sig = await verifySignature(file);
    if (sig?.status !== 'Valid' || !String(sig.subject).includes(release.signer)) throw failure('badSigner');
    if (controller.signal.aborted) throw failure('canceled');
    await install(file, INSTALL_ARGS);
    const found = (await detect())?.handy;
    return { found: Boolean(found?.found), file: found?.file ?? null };
  } finally {
    current = null; clearTimeout(timer);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* the OS cleans its temp folder */ }
  }
}
