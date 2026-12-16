// Handy as Orb's dictation: fixed commands to the detected program only, the pinned and verified one-click install, the
// composer's pure plan, and the API staying out of reach of agents and phones.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { EventEmitter } from 'node:events';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT } from './helpers.mjs';
import { driveHandy, startHandyHidden, installHandy, cancelHandyInstall, trustedHandy, handyInstallStage, HANDY_RELEASE, HANDY_ARGS, INSTALL_ARGS } from '../src/engine/host/handy.mjs';
import { METHODS, REMOTE_METHODS } from '../src/domain/security/permissions.mjs';
import { detectEngines } from '../src/engine/host/dictation.mjs';
import { handyDirs } from '../src/shared/handy-dirs.mjs';
import { defaultPersonalRoots, setPersonalRoots, isOrbData } from '../src/domain/security/guard.mjs';
import { handyPress, handyKey, suggestHandy, handyEnterBlocked, handyPasteLike } from '../src/shared/dictation.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-handytest-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const detectFound = (file) => async () => ({ handy: { found: true, file } });
const yes = async () => true;
const fakeSpawn = (calls) => (file, args, opts) => {
  calls.push({ file, args, opts });
  const child = Object.assign(new EventEmitter(), { unref() { calls.at(-1).unref = true; } });
  queueMicrotask(() => child.emit('spawn'));
  return child;
};

test('pinned release constants are exactly the ones agreed', () => {
  assert.equal(HANDY_RELEASE.url, 'https://github.com/cjpais/Handy/releases/download/v0.10.3/Handy_0.10.3_x64-setup.exe');
  assert.equal(HANDY_RELEASE.size, 17215632);
  assert.equal(HANDY_RELEASE.sha256, 'aefe94ed92b2caa89813827fbc08e230b2809edda9c381a0f7e576353d7d437a');
  assert.equal(HANDY_RELEASE.signer, 'YNYNG LLC');
  assert.deepEqual(INSTALL_ARGS, ['/S']);
});

test('toggle and cancel run only the detected program with fixed argv, detached, no shell', async () => {
  const calls = [];
  assert.deepEqual(await driveHandy('toggle', { detect: detectFound('C:\\L\\Handy\\handy.exe'), spawnFn: fakeSpawn(calls), verify: yes }), { ok: true });
  assert.deepEqual(await driveHandy('cancel', { detect: detectFound('C:\\L\\Handy\\handy.exe'), spawnFn: fakeSpawn(calls), verify: yes }), { ok: true });
  assert.deepEqual(calls.map((c) => c.args), [['--toggle-transcription'], ['--cancel']]);
  assert.ok(calls.every((c) => c.file === 'C:\\L\\Handy\\handy.exe' && c.opts.shell === false && c.opts.windowsHide === true && c.opts.detached === true && c.unref));
});

test('any other action, a missing Handy or a failing start never runs anything wrong and never throws', async () => {
  const calls = [];
  for (const action of ['start', '--evil', undefined, '__proto__', 'toggle; calc']) assert.equal((await driveHandy(action, { detect: detectFound('x'), spawnFn: fakeSpawn(calls), verify: yes })).ok, false);
  assert.equal(calls.length, 0);
  assert.deepEqual(await driveHandy('toggle', { detect: async () => ({ handy: { found: false, file: null } }), spawnFn: fakeSpawn(calls), verify: yes }), { ok: false, code: 'notFound' });
  assert.deepEqual(await driveHandy('toggle', { detect: async () => { throw new Error('x'); }, spawnFn: fakeSpawn(calls), verify: yes }), { ok: false, code: 'failed' });
  assert.equal((await driveHandy('toggle', { detect: detectFound('x'), spawnFn: () => { throw new Error('boom'); }, verify: yes })).ok, false);
  assert.equal(calls.length, 0);
});

test('start at launch uses --start-hidden and only when Handy is found', async () => {
  const calls = [];
  assert.equal(await startHandyHidden({ detect: detectFound('h.exe'), spawnFn: fakeSpawn(calls), verify: yes }), true);
  assert.deepEqual(calls[0].args, HANDY_ARGS.start);
  assert.equal(await startHandyHidden({ detect: async () => ({ handy: { found: false } }), spawnFn: fakeSpawn(calls), verify: yes }), false);
  assert.equal(calls.length, 1);
});

// ---- install ----
const payload = Buffer.alloc(4096, 7);
const release = (over = {}) => ({ ...HANDY_RELEASE, size: payload.length, sha256: crypto.createHash('sha256').update(payload).digest('hex'), ...over });
const okFetch = (body = payload) => async () => ({ ok: true, headers: new Headers(), body: Readable.from([body.subarray(0, 1000), body.subarray(1000)]) });
const goodSig = async () => ({ status: 'Valid', subject: 'CN=YNYNG LLC, O=YNYNG LLC, C=US' });
const leftovers = () => (fs.existsSync(path.join(root, 'inst')) ? fs.readdirSync(path.join(root, 'inst')) : []);
const base = (over = {}) => ({ platform: 'win32', arch: 'x64', release: release(), fetchFn: okFetch(), verifySignature: goodSig, install: async () => true, detect: detectFound('h.exe'), root: path.join(root, 'inst'), ...over });
const code = async (over) => { try { await installHandy(base(over)); return 'ok'; } catch (e) { return e.code; } };

test('install: success downloads, verifies, runs /S, deletes the file and re-detects', async () => {
  const seen = {};
  const r = await installHandy(base({ install: async (file, args) => { seen.file = file; seen.args = args; seen.existed = fs.existsSync(file); seen.size = fs.statSync(file).size; return true; } }));
  assert.deepEqual(r, { found: true, file: 'h.exe' });
  assert.deepEqual(seen.args, ['/S']); assert.equal(seen.existed, true); assert.equal(seen.size, payload.length);
  assert.equal(fs.existsSync(seen.file), false); assert.deepEqual(leftovers(), []);
});

test('install refuses a wrong size, hash or signer, never runs the installer and deletes the download', async () => {
  let ran = 0; const install = async () => { ran++; };
  assert.equal(await code({ install, fetchFn: okFetch(Buffer.alloc(4095, 7)) }), 'badSize');
  assert.equal(await code({ install, fetchFn: okFetch(Buffer.alloc(5000, 7)) }), 'badSize');
  assert.equal(await code({ install, fetchFn: okFetch(Buffer.alloc(4096, 8)) }), 'badHash');
  assert.equal(await code({ install, verifySignature: async () => ({ status: 'Valid', subject: 'CN=Someone Else' }) }), 'badSigner');
  assert.equal(await code({ install, verifySignature: async () => ({ status: 'NotSigned', subject: 'CN=YNYNG LLC' }) }), 'badSigner');
  assert.equal(await code({ install, verifySignature: async () => ({ status: 'HashMismatch', subject: 'CN=YNYNG LLC' }) }), 'badSigner');
  assert.equal(ran, 0); assert.deepEqual(leftovers(), []);
});

test('install: network failure, bad HTTP status, other platforms and a failing installer', async () => {
  assert.equal(await code({ fetchFn: async () => { throw new Error('offline'); } }), 'download');
  assert.equal(await code({ fetchFn: async () => ({ ok: false, status: 404 }) }), 'download');
  assert.equal(await code({ platform: 'linux' }), 'unsupported');
  assert.equal(await code({ arch: 'arm64' }), 'unsupported');
  assert.equal(await code({ install: async () => { throw Object.assign(new Error('x'), { code: 'installFailed' }); } }), 'installFailed');
  assert.deepEqual(leftovers(), []);
});

test('install can be canceled and only one runs at a time', async () => {
  assert.equal(cancelHandyInstall(), false);
  let release1; const gate = new Promise((r) => { release1 = r; });
  const slow = async (_u, { signal }) => { await gate; if (signal.aborted) throw new Error('aborted'); return { ok: true, headers: new Headers(), body: Readable.from([payload]) }; };
  const first = installHandy(base({ fetchFn: slow })).catch((e) => e.code);
  assert.equal(await code({}), 'busy');
  assert.equal(cancelHandyInstall(), true); release1();
  assert.equal(await first, 'canceled');
  assert.deepEqual(leftovers(), []);
});

// ---- who can reach it ----
test('the Handy API is this PC only: not remote, not in any external MCP tool', () => {
  for (const m of ['dictation.handy', 'dictation.installHandy', 'dictation.installHandyCancel']) { assert.equal(METHODS[m], 'pc'); assert.equal(REMOTE_METHODS.has(m), false); }
  for (const f of ['mcp-external-tools.mjs', 'mcp-external-bridge.mjs', 'mcp-external.mjs']) {
    assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src', 'engine', 'host', f), 'utf8'), /dictation|handy/i, f);
  }
});

// ---- the composer's plan ----
test('microphone plan: press toggles, Esc cancels, nothing is ever sent', () => {
  assert.deepEqual(handyPress(null), { call: 'toggle', next: 'listening', send: false });
  assert.deepEqual(handyPress('listening'), { call: 'toggle', next: null, send: false });
  assert.deepEqual(handyKey('listening', 'Escape'), { call: 'cancel', next: null, send: false });
  assert.equal(handyKey(null, 'Escape'), null); assert.equal(handyKey('listening', 'Enter'), null);
  // the Handy path of the composer never calls the send callback
  const src = fs.readFileSync(path.join(ROOT, 'src', 'ui', 'components', 'conversation', 'composer.jsx'), 'utf8');
  const part = src.slice(src.indexOf('const toggleHandy'), src.indexOf('const dictate = async'));
  assert.doesNotMatch(part, /onSend|submit|send\(/);
});

test('the Handy suggestion shows only while Windows is chosen and Handy is found', () => {
  assert.equal(suggestHandy('windows', { handy: { found: true } }), true);
  assert.equal(suggestHandy(undefined, { handy: { found: true } }), true);
  assert.equal(suggestHandy('handy', { handy: { found: true } }), false);
  assert.equal(suggestHandy('windows', { handy: { found: false } }), false);
  assert.equal(suggestHandy('windows', {}), false);
});

test('a handy.exe without the publisher signature is never run, and a good one is checked once per file version', async () => {
  const calls = [];
  const r = await driveHandy('toggle', { detect: detectFound('h.exe'), spawnFn: fakeSpawn(calls), verify: async () => false });
  assert.deepEqual(r, { ok: false, code: 'untrusted' });
  assert.equal(await startHandyHidden({ detect: detectFound('h.exe'), spawnFn: fakeSpawn(calls), verify: async () => false }), false);
  assert.equal(calls.length, 0);
  const file = path.join(root, 'fake-handy.exe'); fs.writeFileSync(file, 'a');
  let checks = 0; const verifySignature = async () => { checks++; return { status: 'Valid', subject: 'CN=YNYNG LLC' }; };
  assert.equal(await trustedHandy(file, { verifySignature }), true); assert.equal(await trustedHandy(file, { verifySignature }), true);
  assert.equal(checks, 1, 'cached');
  fs.writeFileSync(file, 'bb'); assert.equal(await trustedHandy(file, { verifySignature }), true); assert.equal(checks, 2, 'a changed file is checked again');
  const other = path.join(root, 'other-handy.exe'); fs.writeFileSync(other, 'c');
  assert.equal(await trustedHandy(other, { verifySignature: async () => ({ status: 'Valid', subject: 'CN=Evil' }) }), false);
  assert.equal(await trustedHandy(path.join(root, 'nope.exe'), { verifySignature }), false);
});

test('a handy found only on the PATH is reported but never offered to run', async () => {
  const bin = path.join(root, 'pathbin'); fs.mkdirSync(bin, { recursive: true }); const f = path.join(bin, 'handy.exe'); fs.writeFileSync(f, '');
  const r = await detectEngines({ platform: 'win32', env: { PATH: bin, LOCALAPPDATA: path.join(root, 'nolocal'), ProgramFiles: path.join(root, 'nopf') }, home: root });
  assert.equal(r.handy.found, false); assert.equal(r.handy.file, null); assert.equal(r.handy.onPath, f);
});

test('the installer runs from a folder under the given root, re-hashed before it runs, and is removed', async () => {
  let where;
  await installHandy(base({ install: async (file) => { where = file; return true; } }));
  assert.ok(where.startsWith(path.join(root, 'inst')));
  assert.equal(fs.existsSync(where), false);
  // swapped between the signature check and the run: refused
  let ran = 0;
  const swap = async (file) => { fs.writeFileSync(file, 'evil'); return goodSig(); };
  assert.equal(await code({ verifySignature: swap, install: async () => { ran++; } }), 'badHash');
  assert.equal(ran, 0); assert.deepEqual(leftovers(), []);
});

test('a failure before the download does not leave the install «busy»', async () => {
  const blocked = path.join(root, 'is-a-file'); fs.writeFileSync(blocked, '');
  await assert.rejects(installHandy(base({ root: path.join(blocked, 'sub') })));
  assert.equal(handyInstallStage(), 'idle');
  assert.equal(await code({}), 'ok');
  assert.equal(await code({ root: null }), 'installFailed'); assert.equal(handyInstallStage(), 'idle');
});

test('a real fetch abort (DOMException, numeric code) is «canceled», not a failure', async () => {
  const slow = (_u, { signal }) => new Promise((_, reject) => { signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
  const first = installHandy(base({ fetchFn: slow })).catch((e) => e.code);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(handyInstallStage(), 'downloading'); assert.equal(cancelHandyInstall(), true);
  assert.equal(await first, 'canceled');
});

test('once the installer runs it cannot be canceled, and a slow one is not killed: timeout unless Handy is then genuine', async () => {
  let stage; let cancelled;
  await installHandy(base({ install: async () => { stage = handyInstallStage(); cancelled = cancelHandyInstall(); } }));
  assert.equal(stage, 'installing'); assert.equal(cancelled, false);
  const never = () => new Promise(() => {});
  assert.equal(await code({ install: never, waitMs: 30, detect: async () => ({ handy: { found: false } }) }), 'timeout');
  const f = path.join(root, 'late-handy.exe'); fs.writeFileSync(f, 'x');
  const r = await installHandy(base({ install: never, waitMs: 30, detect: detectFound(f) }));
  assert.equal(r.found, true);
  assert.equal(await code({ install: never, waitMs: 30, detect: detectFound(f), verifySignature: async () => ({ status: 'NotSigned', subject: '' }) }), 'badSigner');
});

test('the guard closes the Handy install folders to agents, and dev-control refuses the Handy API', { skip: process.platform !== 'win32' }, () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', APPDATA: 'C:\\Users\\a\\AppData\\Roaming', ProgramFiles: 'C:\\Program Files' };
  assert.ok(handyDirs({ platform: 'win32', env, home: 'C:\\Users\\a' }).length >= 3);
  setPersonalRoots(defaultPersonalRoots(env, 'C:\\Users\\a'));
  try {
    for (const t of ['C:\\Users\\a\\AppData\\Local\\Handy\\handy.exe', 'C:\\Users\\a\\AppData\\Local\\Programs\\Handy\\handy.exe', 'C:\\Program Files\\Handy\\handy.exe']) assert.equal(isOrbData(t, 'C:\\core', 'C:\\work'), true, t);
    assert.equal(isOrbData('C:\\Users\\a\\AppData\\Local\\Handyx\\a.exe', 'C:\\core', 'C:\\work'), false);
  } finally { setPersonalRoots(defaultPersonalRoots()); }
  const dev = fs.readFileSync(path.join(ROOT, 'src', 'engine', 'dev-control.mjs'), 'utf8');
  assert.ok(dev.includes('dictation\\.(handy|installHandy')); assert.ok(dev.includes('handyAtStart'));
});

test('Enter right after Handy pasted is swallowed, later or unarmed it is not', () => {
  const now = 100_000;
  assert.equal(handyEnterBlocked({ armedUntil: now + 5000, lastChange: now - 500, now }), true);
  assert.equal(handyEnterBlocked({ armedUntil: now + 5000, lastChange: now - 2000, now }), false);
  assert.equal(handyEnterBlocked({ armedUntil: now - 1, lastChange: now - 10, now }), false);
  assert.equal(handyEnterBlocked({}), false);
});

test('only a paste-like change arms the Enter guard, not single keystrokes', () => {
  assert.equal(handyPasteLike(10, 11), false); assert.equal(handyPasteLike(10, 13), false);
  assert.equal(handyPasteLike(10, 14), true); assert.equal(handyPasteLike(0, 25), true);
  assert.equal(handyPasteLike(10, 11, 'insertFromPaste'), true); assert.equal(handyPasteLike(10, 5), false);
});
