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
import { driveHandy, startHandyHidden, installHandy, cancelHandyInstall, HANDY_RELEASE, HANDY_ARGS, INSTALL_ARGS } from '../src/engine/host/handy.mjs';
import { METHODS, REMOTE_METHODS } from '../src/domain/security/permissions.mjs';
import { handyPress, handyKey, suggestHandy } from '../src/shared/dictation.mjs';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-handytest-'));
after(() => fs.rmSync(root, { recursive: true, force: true }));
const detectFound = (file) => async () => ({ handy: { found: true, file } });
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
  assert.deepEqual(await driveHandy('toggle', { detect: detectFound('C:\\L\\Handy\\handy.exe'), spawnFn: fakeSpawn(calls) }), { ok: true });
  assert.deepEqual(await driveHandy('cancel', { detect: detectFound('C:\\L\\Handy\\handy.exe'), spawnFn: fakeSpawn(calls) }), { ok: true });
  assert.deepEqual(calls.map((c) => c.args), [['--toggle-transcription'], ['--cancel']]);
  assert.ok(calls.every((c) => c.file === 'C:\\L\\Handy\\handy.exe' && c.opts.shell === false && c.opts.windowsHide === true && c.opts.detached === true && c.unref));
});

test('any other action, a missing Handy or a failing start never runs anything wrong and never throws', async () => {
  const calls = [];
  for (const action of ['start', '--evil', undefined, '__proto__', 'toggle; calc']) assert.equal((await driveHandy(action, { detect: detectFound('x'), spawnFn: fakeSpawn(calls) })).ok, false);
  assert.equal(calls.length, 0);
  assert.deepEqual(await driveHandy('toggle', { detect: async () => ({ handy: { found: false, file: null } }), spawnFn: fakeSpawn(calls) }), { ok: false, code: 'notFound' });
  assert.deepEqual(await driveHandy('toggle', { detect: async () => { throw new Error('x'); }, spawnFn: fakeSpawn(calls) }), { ok: false, code: 'failed' });
  assert.equal((await driveHandy('toggle', { detect: detectFound('x'), spawnFn: () => { throw new Error('boom'); } })).ok, false);
  assert.equal(calls.length, 0);
});

test('start at launch uses --start-hidden and only when Handy is found', async () => {
  const calls = [];
  assert.equal(await startHandyHidden({ detect: detectFound('h.exe'), spawnFn: fakeSpawn(calls) }), true);
  assert.deepEqual(calls[0].args, HANDY_ARGS.start);
  assert.equal(await startHandyHidden({ detect: async () => ({ handy: { found: false } }), spawnFn: fakeSpawn(calls) }), false);
  assert.equal(calls.length, 1);
});

// ---- install ----
const payload = Buffer.alloc(4096, 7);
const release = (over = {}) => ({ ...HANDY_RELEASE, size: payload.length, sha256: crypto.createHash('sha256').update(payload).digest('hex'), ...over });
const okFetch = (body = payload) => async () => ({ ok: true, headers: new Headers(), body: Readable.from([body.subarray(0, 1000), body.subarray(1000)]) });
const goodSig = async () => ({ status: 'Valid', subject: 'CN=YNYNG LLC, O=YNYNG LLC, C=US' });
const leftovers = () => fs.readdirSync(root).filter((n) => n.startsWith('orb-handy-'));
const base = (over = {}) => ({ platform: 'win32', arch: 'x64', release: release(), fetchFn: okFetch(), verifySignature: goodSig, install: async () => true, detect: detectFound('h.exe'), tmpRoot: root, ...over });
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
