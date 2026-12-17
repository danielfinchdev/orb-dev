// 3.9.2: the adb download that survives Google withdrawing a version, and connecting to a phone by address.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { tempHome, fake, until } from './helpers.mjs';
import { useHome, ctx } from '../src/platform/context.mjs';
import { ensureAdb, adbStatus, manifestPin, parseConnectAddress, parseTailscale, createAndroid } from '../src/engine/host/android.mjs';

const sha1 = (b) => crypto.createHash('sha1').update(b).digest('hex');
const OSNAME = { win32: 'windows', darwin: 'macosx', linux: 'linux' }[process.platform];
const SUFFIX = { win32: 'win', darwin: 'darwin', linux: 'linux' }[process.platform];
const manifest = ({ file, sum, size, channel = 'channel-0' }) => `<?xml version="1.0"?><repo:repository>
<remotePackage path="platform-tools"><channelRef ref="channel-2"/><archives><archive><complete><size>1</size><checksum type="sha1">${'a'.repeat(40)}</checksum><url>platform-tools_r99.0.0-${SUFFIX}.zip</url></complete><host-os>${OSNAME}</host-os></archive></archives></remotePackage>
<remotePackage path="platform-tools"><channelRef ref="${channel}"/><archives><archive><complete><size>${size}</size><checksum type="sha1">${sum}</checksum><url>${file}</url></complete><host-os>${OSNAME}</host-os></archive></archives></remotePackage>
</repo:repository>`;
const reply = (body, status = 200) => ({ ok: status === 200, status, headers: new Map(), arrayBuffer: async () => (Buffer.isBuffer(body) ? body : Buffer.from(body)) });

// A real zip with platform-tools/adb(.exe): bsdtar (Windows' System32, macOS) writes zip with -a; GNU tar on Linux does not
// (it writes a plain tar, which the PK header check rightly refuses), so Linux uses zip.
function makeZip() {
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-pt392-'));
  fs.mkdirSync(path.join(src, 'platform-tools'));
  fs.writeFileSync(path.join(src, 'platform-tools', process.platform === 'win32' ? 'adb.exe' : 'adb'), 'no es adb');
  const zip = path.join(src, 'pt.zip');
  if (process.platform === 'linux') execFileSync('zip', ['-qr', zip, 'platform-tools'], { cwd: src });
  else execFileSync(process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar', ['-a', '-cf', zip, '-C', src, 'platform-tools'], { windowsHide: true });
  const buf = fs.readFileSync(zip); fs.rmSync(src, { recursive: true, force: true });
  return buf;
}

test('adb: the pinned URL works; a 404 falls back to the manifest and its SHA-1 is checked', async () => {
  const t = tempHome();
  try {
    useHome(t.home);
    const buf = makeZip();
    const pin = { url: 'https://dl.google.com/android/repository/platform-tools_r1.0.0-x.zip', size: buf.length, sha1: sha1(buf) };
    const asked = [];
    let r = await ensureAdb({ fetchImpl: async (u) => { asked.push(u); return reply(buf); }, pin });
    assert.equal(r.state, 'ready', r.error); assert.deepEqual(asked, [pin.url]);
    fs.rmSync(ctx.paths.adb, { recursive: true, force: true });

    const file = `platform-tools_r37.0.9-${SUFFIX}.zip`;
    const mk = (over = {}) => async (u, opts) => {
      asked.push(u);
      assert.equal(opts.redirect, 'error');
      if (u === pin.url) return reply('gone', 404);
      if (u.endsWith('repository2-3.xml')) return reply(manifest({ file, sum: sha1(buf), size: buf.length, ...over }));
      return reply(buf);
    };
    asked.length = 0;
    r = await ensureAdb({ fetchImpl: mk(), pin });
    assert.equal(r.state, 'ready', r.error);
    assert.deepEqual(asked, [pin.url, 'https://dl.google.com/android/repository/repository2-3.xml', `https://dl.google.com/android/repository/${file}`]);
    assert.match(fs.readFileSync(path.join(ctx.paths.data, 'adb-huellas.json'), 'utf8'), /r37\.0\.9/);
    fs.rmSync(ctx.paths.adb, { recursive: true, force: true });

    // wrong SHA-1 in the manifest: refused, nothing unpacked
    r = await ensureAdb({ fetchImpl: mk({ sum: 'b'.repeat(40) }), pin });
    assert.equal(r.state, 'error'); assert.equal(adbStatus().ready, false);
    // bad file names and foreign hosts: refused before any download of the archive
    for (const bad of ['https://evil.example/platform-tools_r37.0.9-win.zip', '../platform-tools_r37.0.9-win.zip', 'platform-tools_r37.0.9-win.exe', `other_r1-${SUFFIX}.zip`, 'platform-tools_r37.0.9-win.zip/../x']) {
      asked.length = 0;
      r = await ensureAdb({ fetchImpl: mk({ file: bad }), pin });
      assert.equal(r.state, 'error', bad);
      assert.ok(!asked.some((u) => u.includes('evil') || u.includes('..')), bad);
      assert.equal(asked.length, 2, bad);
    }
    // only the stable channel counts
    await assert.rejects(manifestPin(async () => reply(manifest({ file, sum: sha1(buf), size: 1, channel: 'channel-2' }))), /Google/);
  } finally { t.cleanup(); }
});

test('connect by address: valid and invalid addresses', () => {
  assert.equal(parseConnectAddress('100.67.131.107'), '100.67.131.107:5555');
  assert.equal(parseConnectAddress(' 100.67.131.107:5556 '), '100.67.131.107:5556');
  assert.equal(parseConnectAddress('[fd7a::1]:5555'), '[fd7a::1]:5555');
  assert.equal(parseConnectAddress('s23.tail1234.ts.net'), 's23.tail1234.ts.net:5555');
  assert.equal(parseConnectAddress('s23:65535'), 's23:65535');
  for (const bad of ['', 'a b', '1.2.3.4:0', '1.2.3.4:65536', '1.2.3.4:x', '999.1.1.1', '[]', '[abc]:5555', 'x;rm -rf', '-s evil', '1.2.3.4:5555:1', '--help']) assert.equal(parseConnectAddress(bad), null, bad);
});

test('connect by address: bad address makes no adb call; unauthorized then device is stored', async () => {
  const t = tempHome();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-adb392-'));
  const log = path.join(work, 'calls.jsonl'); fs.writeFileSync(log, '');
  const keep = { d: process.env.FAKE_ADB_DIR, l: process.env.FAKE_ADB_LOG };
  Object.assign(process.env, { FAKE_ADB_DIR: work, FAKE_ADB_LOG: log });
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  try {
    useHome(t.home);
    const settings = new Map();
    const board = { settingJson: (k, v) => { if (v !== undefined) { settings.set(k, v); return v; } return settings.get(k) ?? null; } };
    const android = createAndroid({ board, exe: () => fake('fake-adb-link.mjs'), pollMs: 20, ensure: async () => ({}), tailscale: async () => '' });
    await assert.rejects(android.connectAddress({ address: 'no valid' }), /Dirección no válida/);
    assert.equal(calls().length, 0);
    fs.writeFileSync(path.join(work, 'state'), 'unauthorized');
    const p = android.connectAddress({ address: '100.67.131.107' });
    await until(async () => android.connectState().state === 'unauthorized', 'unauthorized', 10000);
    fs.writeFileSync(path.join(work, 'state'), 'device');
    const dev = await p;
    assert.deepEqual(calls()[0], ['connect', '100.67.131.107:5555']);
    assert.equal(dev.serial, '100.67.131.107:5555'); assert.equal(dev.host, '100.67.131.107'); assert.equal(dev.model, 'SM S911B'); assert.equal(dev.via, 'address'); assert.ok(dev.pairedAt);
    assert.equal(board.settingJson('android_devices')[0].via, 'address');
    assert.equal(android.connectState().state, 'done');
    // refused by the phone: a plain error, state recorded
    process.env.FAKE_ADB_CONNECT = 'failed to connect to 100.67.131.107:5555\n';
    await assert.rejects(android.connectAddress({ address: '100.67.131.107' }), /No se pudo conectar/);
    delete process.env.FAKE_ADB_CONNECT;
    // never trusted: times out telling the user to accept the prompt
    fs.writeFileSync(path.join(work, 'state'), 'unauthorized');
    const slow = createAndroid({ board, exe: () => fake('fake-adb-link.mjs'), pollMs: 10, linkMs: 80, ensure: async () => ({}), tailscale: async () => '' });
    await assert.rejects(slow.connectAddress({ address: '100.67.131.107' }), /Permitir/);
  } finally {
    for (const [k, v] of [['FAKE_ADB_DIR', keep.d], ['FAKE_ADB_LOG', keep.l]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    delete process.env.FAKE_ADB_CONNECT; fs.rmSync(work, { recursive: true, force: true }); t.cleanup();
  }
});

test('discover: tailscale peers (android, online only) and mdns phones, connected ones dropped', async () => {
  const sample = JSON.stringify({ Peer: {
    a: { HostName: 'sm-s911b', OS: 'android', Online: true, TailscaleIPs: ['100.67.131.107', 'fd7a::1'] },
    b: { HostName: 'pc', OS: 'windows', Online: true, TailscaleIPs: ['100.1.1.1'] },
    c: { HostName: 'srv', OS: 'linux', Online: true, TailscaleIPs: ['100.1.1.2'] },
    d: { HostName: 'old-phone', OS: 'android', Online: false, TailscaleIPs: ['100.1.1.3'] },
    e: { HostName: 'v6only', OS: 'android', Online: true, TailscaleIPs: ['fd7a::2'] }
  } });
  assert.deepEqual(parseTailscale(sample), [{ name: 'sm-s911b', address: '100.67.131.107:5555' }]);
  assert.deepEqual(parseTailscale('not json'), []);
  assert.deepEqual(parseTailscale(''), []);

  const t = tempHome();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-adb392d-'));
  const keep = { d: process.env.FAKE_ADB_DIR, l: process.env.FAKE_ADB_LOG };
  Object.assign(process.env, { FAKE_ADB_DIR: work, FAKE_ADB_LOG: '' });
  try {
    useHome(t.home);
    const board = { settingJson: (k, v) => (v === undefined ? (k === 'android_devices' ? [{ guid: 'adb-R5-x', host: '192.168.1.20', serial: 'adb-R5-x' }] : null) : v) };
    const mk = (tailscale) => createAndroid({ board, exe: () => fake('fake-adb-link.mjs'), pollMs: 10, ensure: async () => ({}), tailscale });
    fs.writeFileSync(path.join(work, 'mdns.txt'), 'adb-R5-x\t_adb-tls-connect._tcp\t192.168.1.20:41000\nadb-R5-stranger\t_adb-tls-connect._tcp\t192.168.1.99:41000\nadb-R5-x\t_adb-tls-connect._tcp\tfe80::1%eth0:41000\nadb-R5-y\t_adb-tls-pairing._tcp\t192.168.1.20:37000\n');
    assert.deepEqual(await mk(async () => sample).discover(), [
      { name: 'sm-s911b', address: '100.67.131.107:5555', source: 'tailscale' },
      { name: 'adb-R5-x', address: '192.168.1.20:41000', source: 'wifi' }]);
    // no tailscale installed: no error, only the wifi ones
    assert.deepEqual((await mk(async () => { throw new Error('ENOENT'); }).discover()).map((c) => c.source), ['wifi']);
    // already connected: dropped
    fs.writeFileSync(path.join(work, 'state'), 'device');
    assert.deepEqual((await mk(async () => sample).discover()).map((c) => c.address), ['192.168.1.20:41000']);
  } finally {
    for (const [k, v] of [['FAKE_ADB_DIR', keep.d], ['FAKE_ADB_LOG', keep.l]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(work, { recursive: true, force: true }); t.cleanup();
  }
});

const streamed = (chunks, status = 200) => ({ ok: status === 200, status, headers: new Map(), body: { getReader: () => { let i = 0; return { read: async () => (i < chunks.length ? { done: false, value: chunks[i++] } : { done: true }), cancel: async () => { streamed.cancelled = true; } }; } } });

test('adb: the manifest install is marked, replaced by a build with another pin, and capped', async () => {
  const t = tempHome();
  try {
    useHome(t.home);
    const buf = makeZip();
    const pin = { url: 'https://dl.google.com/android/repository/platform-tools_r1.0.0-x.zip', size: buf.length, sha1: sha1(buf) };
    const file = `platform-tools_r37.0.9-${SUFFIX}.zip`;
    const asked = [];
    const mk = (over = {}) => async (u) => {
      asked.push(u);
      if (u === pin.url) return reply('gone', 404);
      if (u.endsWith('repository2-3.xml')) return reply(manifest({ file, sum: sha1(buf), size: buf.length, ...over }));
      return reply(buf);
    };
    let r = await ensureAdb({ fetchImpl: mk(), pin });
    assert.equal(r.state, 'ready', r.error); assert.equal(r.source, 'manifest');
    // same build again: trusted as it is
    asked.length = 0;
    r = await ensureAdb({ fetchImpl: mk(), pin });
    assert.equal(r.source, 'manifest'); assert.deepEqual(asked, []);
    // a build with a different pin that serves its archive: downloads again and records the pin
    const pin2 = { ...pin, url: 'https://dl.google.com/android/repository/platform-tools_r2.0.0-x.zip' };
    r = await ensureAdb({ fetchImpl: async (u) => { asked.push(u); return reply(buf); }, pin: pin2 });
    assert.equal(r.state, 'ready', r.error); assert.equal(r.source, 'pin'); assert.deepEqual(asked, [pin2.url]);
    fs.rmSync(ctx.paths.adb, { recursive: true, force: true });

    // downgrade and oversize are refused
    await assert.rejects(manifestPin(async () => reply(manifest({ file: `platform-tools_r37.0.2-${SUFFIX}.zip`, sum: sha1(buf), size: 1000 }))), /Google/);
    await assert.rejects(manifestPin(async () => reply(manifest({ file: `platform-tools_r36.9.9-${SUFFIX}.zip`, sum: sha1(buf), size: 1000 }))), /Google/);
    await assert.rejects(manifestPin(async () => reply(manifest({ file, sum: sha1(buf), size: 64 * 1024 * 1024 + 1 }))), /Google/);
    assert.equal((await manifestPin(async () => reply(manifest({ file: `platform-tools_r37.0.3-${SUFFIX}.zip`, sum: sha1(buf), size: 1000 })))).size, 1000);
    assert.equal((await manifestPin(async () => reply(manifest({ file: `platform-tools_r100.0.0-${SUFFIX}.zip`, sum: sha1(buf), size: 1000 })))).source, 'manifest');

    // a streamed body without content-length is cut as soon as it passes the expected size
    streamed.cancelled = false;
    r = await ensureAdb({ fetchImpl: async () => streamed([Buffer.alloc(buf.length), Buffer.alloc(10)]), pin });
    assert.equal(r.state, 'error'); assert.ok(streamed.cancelled);
  } finally { t.cleanup(); }
});

test('connect by address keeps the guid of a phone already paired at that host', async () => {
  const t = tempHome();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-adb392g-'));
  const keep = { d: process.env.FAKE_ADB_DIR, l: process.env.FAKE_ADB_LOG };
  Object.assign(process.env, { FAKE_ADB_DIR: work, FAKE_ADB_LOG: '' });
  try {
    useHome(t.home);
    fs.writeFileSync(path.join(work, 'state'), 'device');
    const settings = new Map([['android_devices', [{ guid: 'adb-QR-1', host: '100.67.131.107', serial: 'old', model: 'x', pairedAt: 'z' }]]]);
    const board = { settingJson: (k, v) => { if (v !== undefined) { settings.set(k, v); return v; } return settings.get(k) ?? null; } };
    const android = createAndroid({ board, exe: () => fake('fake-adb-link.mjs'), pollMs: 10, ensure: async () => ({}), tailscale: async () => '' });
    const dev = await android.connectAddress({ address: '100.67.131.107' });
    assert.equal(dev.guid, 'adb-QR-1');
    assert.equal(settings.get('android_devices').length, 1);
  } finally {
    for (const [k, v] of [['FAKE_ADB_DIR', keep.d], ['FAKE_ADB_LOG', keep.l]]) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(work, { recursive: true, force: true }); t.cleanup();
  }
});
