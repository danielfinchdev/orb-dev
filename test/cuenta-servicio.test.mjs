// The optional Orb account service (src/domain/account/account.mjs) against the in-process fake provider, with a real vault.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Master } from '../src/domain/security/master.mjs';
import { createAccount } from '../src/domain/account/account.mjs';
import { OidcError } from '../src/domain/account/oidc.mjs';
import { startFakeOidc, freePorts, occupyPorts } from './fixtures/fake-oidc.mjs';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { METHODS, principalOf, PermissionError } from '../src/domain/security/permissions.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';

const PASS = 'una frase larga de prueba';

async function setup(t, { logoutWaitMs, vaultOf = (m) => m, mode = null, configured = true, busyPorts = 0, tick = 0, wrapFetch = null } = {}) {
  const fake = await startFakeOidc({ mode });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cuenta-'));
  const master = new Master(dir, { secret: crypto.randomBytes(32) });
  master.openWithMachine();
  await master.create(PASS);
  const logs = []; const events = []; const opened = []; const sleeps = [];
  const ports = await freePorts(3);
  const release = busyPorts ? await occupyPorts(ports.slice(0, busyPorts)) : null;
  // Polling waits are virtual: tests never sit through a real device interval.
  const sleep = async (ms, signal) => {
    sleeps.push(ms);
    await new Promise((r) => setTimeout(r, tick));
    if (signal?.aborted) throw new OidcError('cancelled');
  };
  // The "browser": follows the authorize redirect and then the loopback one, like the system browser would.
  const openUrl = async (url) => {
    opened.push(url);
    if (!url.startsWith(`${fake.issuer}/authorize`)) return;
    const first = await fetch(url, { redirect: 'manual' });
    const location = first.headers.get('location');
    if (location) await fetch(location);
  };
  const cfg = { issuer: fake.issuer, clientId: fake.clientId, ports };
  // A virtual clock on top of the real one (tokens are minted with the real time).
  const clock = { offset: 0 };
  const account = createAccount({
    master: () => vaultOf(master), config: () => (configured ? cfg : {}), openUrl, now: () => Date.now() + clock.offset,
    ...(wrapFetch ? { fetch: wrapFetch } : {}),
    emit: (event, payload) => events.push({ event, payload }), log: (line) => logs.push(String(line)), loopbackTimeoutMs: 5000, logoutWaitMs, sleep
  });
  t.after(async () => { account.cancel(); await fake.close().catch(() => {}); master.close(); await release?.(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { fake, master, account, logs, events, opened, cfg, ports, sleeps, sleep, clock, openUrl };
}
const waitFor = async (fn, ms = 3000) => {
  const end = Date.now() + ms;
  for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) assert.fail('timed out waiting'); await new Promise((r) => setTimeout(r, 5)); }
};
const signIn = async (s) => { const r = await s.account.login(); await s.account.idle(); return r; };
const keys = (s) => s.master.ids('account.');

test('cuenta: entrar guarda perfil y refresco en la bóveda y el estado es signed-in', async (t) => {
  const s = await setup(t);
  assert.equal(s.account.status().state, 'signed-out');
  assert.deepEqual(await s.account.login(), { started: true });
  assert.equal(s.account.status().state, 'signing-in');
  await s.account.idle();
  const st = s.account.status();
  assert.equal(st.state, 'signed-in');
  assert.equal(st.name, 'Test User');
  assert.equal(st.email, 'user@example.test');
  assert.match(st.subHash, /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(st).includes('user-1'), 'the sub is only shown hashed');
  assert.deepEqual(keys(s).sort(), ['account.binding', 'account.idToken', 'account.profile', 'account.refresh']);
  assert.equal(JSON.parse(s.master.get('account.profile')).sub, 'user-1');
  assert.ok(s.fake.refreshTokens.includes(s.master.get('account.refresh')));
  assert.equal(s.events.at(-1).event, 'account');
  assert.equal(s.events.at(-1).payload.state, 'signed-in');
});

for (const [mode, code] of [['wrongNonce', 'nonce_mismatch'], ['expired', 'token_expired'], ['badSignature', 'bad_signature'], ['deny', 'access_denied']]) {
  test(`cuenta: ${mode} acaba sin sesión, con el código ${code} y nada en la bóveda`, async (t) => {
    const s = await setup(t, { mode });
    await signIn(s);
    const st = s.account.status();
    assert.equal(st.state, 'signed-out');
    assert.equal(st.error, code);
    assert.deepEqual(keys(s), []);
  });
}

test('cuenta: con el proveedor sin conexión falla enseguida con offline', async (t) => {
  const s = await setup(t);
  await s.fake.close();
  const started = Date.now();
  await signIn(s);
  assert.ok(Date.now() - started < 3000, 'no cuelga');
  assert.equal(s.account.status().state, 'signed-out');
  assert.equal(s.account.status().error, 'offline');
  assert.deepEqual(keys(s), []);
});

test('cuenta: login devuelve a la vez, antes de que el proveedor conteste', async (t) => {
  const s = await setup(t);
  const slow = createAccount({ master: () => s.master, config: () => s.cfg, openUrl: async () => {}, fetch: () => new Promise(() => {}), loopbackTimeoutMs: 1000 });
  t.after(() => slow.cancel());
  const r = await Promise.race([slow.login(), new Promise((res) => setTimeout(() => res('hung'), 1000))]);
  assert.deepEqual(r, { started: true });
});

test('cuenta: el refresco rota el token guardado', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const before = s.master.get('account.refresh');
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'signed-in');
  assert.equal(st.offline, false);
  const after = s.master.get('account.refresh');
  assert.notEqual(after, before);
  assert.equal(after, s.fake.issued.at(-1).refresh_token);
  assert.equal(s.fake.counters.refresh, 1);
  assert.equal(JSON.parse(s.master.get('account.profile')).sub, 'user-1');
});

test('cuenta: un refresco revocado deja la sesión caducada y borra el token', async (t) => {
  const s = await setup(t);
  await signIn(s);
  s.fake.revokeRefreshToken(s.master.get('account.refresh'));
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'expired');
  assert.deepEqual(keys(s), [], 'every account.* entry is wiped, not only the refresh token');
  assert.equal(s.account.status().state, 'expired');
  assert.equal(s.account.status().name, null);
});

test('cuenta: invalid_grant por reutilización del token (rotación) borra todo y caduca la sesión', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const stale = s.master.get('account.refresh');
  await s.account.refreshNow(); // rotates: `stale` is now a used token
  s.master.set('account.refresh', stale); // an attacker/old copy replays it
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'expired');
  assert.deepEqual(keys(s), []);
  // Signing in again recovers a normal session.
  await signIn(s);
  assert.equal(s.account.status().state, 'signed-in');
});

test('cuenta: expirada vuelve a signed-out al salir', async (t) => {
  const s = await setup(t);
  await signIn(s);
  s.fake.revokeRefreshToken(s.master.get('account.refresh'));
  await s.account.refreshNow();
  assert.equal(s.account.status().state, 'expired');
  assert.equal((await s.account.logout()).state, 'signed-out');
});

test('cuenta: el refresco sin nonce (skipNonce) valida y mantiene la sesión', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'signed-in');
  assert.equal(st.error, null);
});

test('cuenta: sin conexión el refresco conserva los tokens y avisa', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const token = s.master.get('account.refresh');
  await s.fake.close();
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'signed-in');
  assert.equal(st.offline, true);
  assert.equal(s.master.get('account.refresh'), token);
});

test('cuenta: salir revoca el token y borra todo lo de account.*', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const token = s.master.get('account.refresh');
  const st = await s.account.logout();
  assert.equal(st.state, 'signed-out');
  assert.ok(s.fake.revoked.has(token));
  assert.equal(s.fake.counters.revoke, 1);
  assert.deepEqual(keys(s), []);
  assert.ok(s.opened.some((u) => u.startsWith(`${s.fake.issuer}/end_session`)), 'the end-session page is opened');
});

test('cuenta: salir borra todo aunque el proveedor esté sin conexión', async (t) => {
  const s = await setup(t);
  await signIn(s);
  await s.fake.close();
  const started = Date.now();
  const st = await s.account.logout();
  assert.ok(Date.now() - started < 5000);
  assert.equal(st.state, 'signed-out');
  assert.deepEqual(keys(s), []);
});

test('cuenta: cancelar cierra el acceso y vuelve a signed-out sin tocar la bóveda', async (t) => {
  const s = await setup(t);
  s.account = createAccount({ master: () => s.master, config: () => s.cfg, openUrl: async () => {}, loopbackTimeoutMs: 5000 });
  assert.deepEqual(await s.account.login(), { started: true });
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(s.account.status().state, 'signing-in');
  assert.deepEqual(await s.account.login(), { started: false, error: 'busy' });
  assert.equal(s.account.cancel().state, 'signed-out');
  await s.account.idle();
  assert.equal(s.account.status().error, null);
  assert.equal(s.fake.counters.token, 0);
  assert.deepEqual(keys(s), []);
});

test('cuenta: sin configurar no hay cuenta y entrar se rechaza', async (t) => {
  const s = await setup(t, { configured: false });
  assert.equal(s.account.status().configured, false);
  assert.equal(s.account.status().state, 'off');
  assert.deepEqual(await s.account.login(), { started: false, error: 'not_configured' });
  assert.equal(s.fake.counters.discovery, 0);
});

test('cuenta: con la bóveda bloqueada el estado es locked y no se entra', async (t) => {
  const s = await setup(t);
  await signIn(s);
  // A vault that was not opened on this PC's key (what a locked Orb has): same files, no data key.
  const closed = new Master(s.master.dir, { secret: crypto.randomBytes(32) });
  t.after(() => closed.close());
  const locked = createAccount({ master: () => closed, config: () => s.cfg, openUrl: async () => {} });
  assert.equal(locked.status().state, 'locked');
  assert.deepEqual(await locked.login(), { started: false, error: 'locked' });
});

test('cuenta: ni los registros ni los eventos contienen un secreto', async (t) => {
  const secrets = new Set();
  const collect = (s) => {
    for (const c of s.fake.seen.codes) secrets.add(c);
    for (const v of s.fake.seen.verifiers) secrets.add(v);
    if (s.fake.lastAuthorize) { secrets.add(s.fake.lastAuthorize.state); secrets.add(s.fake.lastAuthorize.nonce); secrets.add(s.fake.lastAuthorize.code_challenge); }
    for (const i of s.fake.issued) { secrets.add(i.access_token); secrets.add(i.refresh_token); secrets.add(i.id_token); }
  };
  const lines = [];
  for (const mode of [null, 'wrongNonce', 'expired', 'deny', 'badSignature']) {
    const s = await setup(t, { mode });
    await signIn(s);
    if (!mode) { await s.account.refreshNow(); await s.account.logout(); }
    collect(s);
    lines.push(...s.logs, JSON.stringify(s.events));
  }
  const offline = await setup(t); await offline.fake.close(); await signIn(offline); lines.push(...offline.logs, JSON.stringify(offline.events));
  // Device flow: the device code and every token stay out of logs and events; the user code may be shown but never logged.
  const userCodes = new Set();
  for (const outcome of ['approve', 'deny', 'expire']) {
    const d = await setup(t, { busyPorts: 3 });
    d.fake.deviceApproveAfterPolls = outcome === 'approve' ? 1 : null;
    await d.account.login();
    await waitFor(() => d.account.status().device);
    const { userCode } = d.account.status().device;
    userCodes.add(userCode);
    if (outcome === 'deny') d.fake.denyDevice(userCode);
    if (outcome === 'expire') d.fake.expireDevice(userCode);
    await d.account.idle();
    collect(d);
    for (const c of d.fake.seen.deviceCodes) secrets.add(c);
    lines.push(...d.logs, JSON.stringify(d.events));
    assert.ok(d.events.some((e) => JSON.stringify(e.payload).includes(userCode)), 'the user code is shown through the status');
    assert.ok(!d.logs.join(' | ').includes(userCode), 'the user code is not logged');
  }
  assert.equal(userCodes.size, 3);
  assert.ok(secrets.size > 10 && lines.length > 3, 'something was collected');
  const all = lines.join('\n');
  for (const secret of secrets) { assert.ok(secret, 'a recorded secret'); assert.ok(!all.includes(secret), 'a secret leaked into a log or an event'); }
});

test('cuenta API: los métodos account.* existen, son solo del PC y account.status va sin configuración', async (t) => {
  const home = tempHome(); const board = new Board();
  const sessions = new Sessions(board, { emit: () => {} });
  const orchestrator = new Orchestrator(board, { emit: () => {} });
  const scheduler = new Scheduler(board, sessions, { orchestrator, emit: () => {} });
  const api = buildApi({ board, sessions, orchestrator, scheduler, emit: () => {}, log: () => {}, version: 'test', remoteRef: { current: null } });
  t.after(() => { orchestrator.closing = true; orchestrator.stopAll(); try { board.db.close(); } catch { /* closed */ } home.cleanup(); });
  const names = ['account.status', 'account.login', 'account.cancel', 'account.logout', 'account.refresh'];
  for (const m of names) { assert.ok(api.methodNames().includes(m), m); assert.equal(METHODS[m], 'pc', m); }
  const st = await api.call('account.status', {}, principalOf());
  assert.equal(st.configured, false);
  assert.equal(st.state, 'off');
  assert.deepEqual(await api.call('account.login', {}, principalOf()), { started: false, error: 'not_configured' });
  const phone = principalOf({ device: { id: 'm1', kind: 'phone' } });
  for (const m of names) await assert.rejects(api.call(m, {}, phone), (e) => e instanceof PermissionError, m);
});

test('cuenta: con el primer puerto ocupado entra por el segundo', async (t) => {
  const s = await setup(t, { busyPorts: 1 });
  await signIn(s);
  assert.equal(s.account.status().state, 'signed-in');
  assert.equal(new URL(s.fake.lastAuthorize.redirect_uri).port, String(s.ports[1]));
  assert.equal(s.fake.counters.device, 0, 'no device flow when a port is free');
});

test('cuenta: la lista de puertos sale de una sola configuración (ORB_ACCOUNT_PORTS)', async () => {
  const { loopbackPorts, DEFAULT_LOOPBACK_PORTS, accountConfig } = await import('../src/domain/account/config.mjs');
  assert.deepEqual([...DEFAULT_LOOPBACK_PORTS], [47811, 47812, 47813]);
  assert.deepEqual(loopbackPorts({}), [47811, 47812, 47813]);
  assert.deepEqual(loopbackPorts({ ORB_ACCOUNT_PORTS: '5001, 5002' }), [5001, 5002]);
  assert.deepEqual(loopbackPorts({ ORB_ACCOUNT_PORTS: 'x,0,99999' }), [47811, 47812, 47813]);
  assert.deepEqual(accountConfig(null, { ORB_ACCOUNT_PORTS: '6001' }).ports, [6001]);
});

test('cuenta: con todos los puertos ocupados entra por el flujo de dispositivo', async (t) => {
  const s = await setup(t, { busyPorts: 3 });
  s.fake.deviceApproveAfterPolls = 1;
  assert.deepEqual(await s.account.login(), { started: true });
  const device = await waitFor(() => s.account.status().device);
  assert.equal(s.account.status().state, 'signing-in');
  assert.equal(device.verificationUri, `${s.fake.issuer}/activate`);
  assert.match(device.userCode, /^[A-Z0-9_-]{4}-[A-Z0-9_-]{4}$/);
  assert.ok(!('deviceCode' in device) && !JSON.stringify(s.account.status()).includes(s.fake.seen.deviceCodes[0]));
  await s.account.idle();
  const st = s.account.status();
  assert.equal(st.state, 'signed-in');
  assert.equal(st.device, undefined);
  assert.equal(st.name, 'Test User');
  assert.deepEqual(keys(s).sort(), ['account.binding', 'account.idToken', 'account.profile', 'account.refresh']);
  assert.ok(s.opened.includes(`${s.fake.issuer}/activate?user_code=${device.userCode}`), 'the browser opens the complete URL');
  assert.equal(s.fake.counters.authorize, 0);
  assert.deepEqual(s.sleeps, [5000, 5000]);
});

test('cuenta: el flujo de dispositivo respeta slow_down', async (t) => {
  const s = await setup(t, { busyPorts: 3 });
  s.fake.deviceSlowDowns = 1; s.fake.deviceApproveAfterPolls = 1;
  await s.account.login();
  await s.account.idle();
  assert.equal(s.account.status().state, 'signed-in');
  assert.deepEqual(s.sleeps, [5000, 10000]);
});

test('cuenta: dispositivo denegado o caducado acaba sin sesión y sin nada en la bóveda', async (t) => {
  for (const [outcome, code] of [['deny', 'access_denied'], ['expire', 'expired_token']]) {
    const s = await setup(t, { busyPorts: 3 });
    await s.account.login();
    const { userCode } = await waitFor(() => s.account.status().device);
    if (outcome === 'deny') s.fake.denyDevice(userCode); else s.fake.expireDevice(userCode);
    await s.account.idle();
    const st = s.account.status();
    assert.equal(st.state, 'signed-out');
    assert.equal(st.error, code);
    assert.equal(st.device, undefined);
    assert.deepEqual(keys(s), []);
  }
});

test('cuenta: cancelar durante el sondeo del dispositivo lo detiene', async (t) => {
  const s = await setup(t, { busyPorts: 3, tick: 5 });
  await s.account.login();
  await waitFor(() => s.account.status().device);
  await waitFor(() => s.fake.counters.devicePoll >= 1);
  assert.equal(s.account.cancel().state, 'signed-out');
  await s.account.idle();
  const polls = s.fake.counters.devicePoll;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.fake.counters.devicePoll, polls, 'no polling after cancel');
  assert.equal(s.account.status().error, null);
  assert.equal(s.account.status().device, undefined);
  assert.deepEqual(keys(s), []);
});

test('cuenta: sin endpoint de dispositivo y sin puertos libres falla con device_flow_unavailable', async (t) => {
  const s = await setup(t, { busyPorts: 3 });
  s.fake.noDeviceEndpoint = true;
  await signIn(s);
  assert.equal(s.account.status().error, 'device_flow_unavailable');
  assert.equal(s.account.status().state, 'signed-out');
});

test('cuenta: el usuario puede abrir la página a mano si el navegador no se abre en el flujo de dispositivo', async (t) => {
  const s = await setup(t, { busyPorts: 3 });
  s.fake.deviceApproveAfterPolls = 0;
  const a = createAccount({ master: () => s.master, config: () => s.cfg, openUrl: async () => { throw new Error('no browser'); }, sleep: s.sleep });
  await a.login(); await a.idle();
  assert.equal(a.status().state, 'signed-in');
});

test('cuenta: dos refrescos a la vez comparten una sola petición y el mismo resultado', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const [a, b] = await Promise.all([s.account.refreshNow(), s.account.refreshNow()]);
  assert.equal(s.fake.counters.refresh, 1, 'one refresh grant only: rotation would revoke the family otherwise');
  assert.deepEqual(a, b);
  assert.equal(a.state, 'signed-in');
  await s.account.refreshNow();
  assert.equal(s.fake.counters.refresh, 2, 'a later refresh is a new request');
});

test('cuenta: un kid desconocido da un error suave, sin excepción, y no guarda nada', async (t) => {
  const s = await setup(t);
  s.fake.jwksEmptyResponses = 99;
  await signIn(s);
  assert.equal(s.account.status().state, 'signed-out');
  assert.equal(s.account.status().error, 'bad_signature');
  assert.deepEqual(keys(s), []);
});

const gate = () => { let open; const promise = new Promise((r) => { open = r; }); return { promise, open }; };
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms));
// Holds the first refresh request at `phase` until released; returns when it has arrived.
const holdRefresh = (fake, phase) => {
  const g = gate(); const arrived = gate(); let once = true;
  fake.onToken = async (at, grant) => { if (once && at === phase && grant === 'refresh_token') { once = false; arrived.open(); await g.promise; } };
  return { release: () => g.open(), arrived: arrived.promise };
};

test('cuenta: salir con un refresco pendiente no resucita la sesión al llegar la respuesta', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const hold = holdRefresh(s.fake, 'after');
  const pending = s.account.refreshNow();
  await hold.arrived;
  await s.account.logout();
  hold.release();
  await pending;
  assert.deepEqual(keys(s), []);
  assert.equal(s.account.status().state, 'signed-out');
});

for (const [name, phase] of [['con éxito', 'after'], ['con invalid_grant', 'before']]) {
  test(`cuenta: un refresco viejo ${name} no toca la sesión nueva tras salir y entrar`, async (t) => {
    const s = await setup(t);
    await signIn(s);
    const hold = holdRefresh(s.fake, phase);
    const pending = s.account.refreshNow();
    await hold.arrived;
    await s.account.logout();
    await signIn(s);
    const fresh = s.master.get('account.refresh');
    assert.ok(fresh);
    hold.release();
    await pending;
    assert.equal(s.master.get('account.refresh'), fresh);
    assert.deepEqual(keys(s).sort(), ['account.binding', 'account.idToken', 'account.profile', 'account.refresh']);
    assert.equal(s.account.status().state, 'signed-in');
    assert.equal(s.account.status().error, null);
  });
}

test('cuenta: bloquear tras la respuesta de tokens y antes de escribir no deja nada en la bóveda', async (t) => {
  const hold = gate(); const arrived = gate();
  const wrapFetch = async (url, init) => { if (String(url).endsWith('/jwks')) { arrived.open(); await hold.promise; } return fetch(url, init); };
  const s = await setup(t, { wrapFetch });
  await s.account.login();
  await arrived.promise;
  s.master.lock();
  s.account.cancel(); // what the lock handler does
  await s.master.verify(PASS).catch(() => {});
  hold.open();
  await s.account.idle();
  assert.deepEqual(keys(s), []);
  assert.equal(s.account.status().state, 'signed-out');
});

test('cuenta: cancelar durante exchangeCode o validateIdToken no escribe nada', async (t) => {
  const holdToken = gate(); const arrivedToken = gate();
  const s1 = await setup(t);
  s1.fake.onToken = async (at, grant) => { if (at === 'after' && grant === 'authorization_code') { arrivedToken.open(); await holdToken.promise; } };
  await s1.account.login();
  await arrivedToken.promise;
  s1.account.cancel();
  holdToken.open();
  await s1.account.idle();
  assert.deepEqual(keys(s1), []);
  assert.equal(s1.account.status().state, 'signed-out');

  const hold = gate(); const arrived = gate();
  const s2 = await setup(t, { wrapFetch: async (url, init) => { if (String(url).endsWith('/jwks')) { arrived.open(); await hold.promise; } return fetch(url, init); } });
  await s2.account.login();
  await arrived.promise;
  s2.account.cancel();
  hold.open();
  await s2.account.idle();
  await tick();
  assert.deepEqual(keys(s2), []);
});

test('cuenta: con otra configuración la sesión guardada no se envía a ningún proveedor', async (t) => {
  const a = await setup(t);
  await signIn(a);
  assert.deepEqual(JSON.parse(a.master.get('account.binding')), { issuer: a.fake.issuer, clientId: a.fake.clientId });
  const b = await startFakeOidc({});
  t.after(() => b.close().catch(() => {}));
  const cfg = { issuer: b.issuer, clientId: b.clientId, ports: a.ports };
  const opened = [];
  const other = createAccount({ master: () => a.master, config: () => cfg, openUrl: async (u) => { opened.push(u); }, loopbackTimeoutMs: 1000 });
  t.after(() => other.cancel());
  const before = { ...a.fake.counters };
  assert.equal(other.status().state, 'signed-out');
  assert.equal((await other.refreshNow()).state, 'signed-out');
  assert.deepEqual(a.fake.counters, before);
  assert.deepEqual(b.counters, { device: 0, devicePoll: 0, discovery: 0, jwks: 0, authorize: 0, token: 0, refresh: 0, revoke: 0, endSession: 0 });
  assert.equal((await other.logout()).state, 'signed-out');
  assert.deepEqual(keys(a), [], 'the local entries are wiped');
  assert.deepEqual(a.fake.counters, before, 'nothing was revoked at the old provider');
  assert.equal(b.counters.revoke + b.counters.discovery + b.counters.token, 0);
  assert.deepEqual(opened, []);
});

test('cuenta: entrar con una sesión de otro proveedor la borra sin contactarlo', async (t) => {
  const a = await setup(t);
  await signIn(a);
  const b = await startFakeOidc({});
  t.after(() => b.close().catch(() => {}));
  const before = { ...a.fake.counters };
  const other = createAccount({ master: () => a.master, config: () => ({ issuer: b.issuer, clientId: b.clientId, ports: a.ports }), openUrl: a.openUrl, loopbackTimeoutMs: 1000 });
  t.after(() => other.cancel());
  assert.deepEqual(await other.login(), { started: true });
  assert.deepEqual(a.master.ids('account.'), [], 'the stale session is gone before the new flow ends');
  other.cancel();
  assert.deepEqual(a.fake.counters, before);
});

test('cuenta: entrar con la sesión ya iniciada devuelve signed_in', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const before = s.master.get('account.refresh');
  assert.deepEqual(await s.account.login(), { started: false, error: 'signed_in' });
  assert.equal(s.master.get('account.refresh'), before);
  assert.equal(s.account.status().state, 'signed-in');
});

test('cuenta: el descubrimiento en caché caduca a las 24 horas', async (t) => {
  const s = await setup(t);
  await signIn(s);
  assert.equal(s.fake.counters.discovery, 1);
  s.clock.offset = 60 * 60 * 1000;
  await s.account.refreshNow();
  assert.equal(s.fake.counters.discovery, 1, 'still cached after one hour');
  s.clock.offset = 25 * 60 * 60 * 1000;
  await s.account.refreshNow();
  assert.equal(s.fake.counters.discovery, 2, 'fetched again after a day');
});

test('cuenta: un sub numérico se compara como texto al refrescar', async (t) => {
  const s = await setup(t);
  s.fake.sub = 12345;
  await signIn(s);
  assert.equal(JSON.parse(s.master.get('account.profile')).sub, '12345');
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'signed-in');
  assert.equal(s.fake.counters.refresh, 1);
});

for (const [name, uri, complete] of [
  ['javascript:', 'javascript:alert(1)', ''],
  ['file:', 'file:///C:/Windows/System32/calc.exe', ''],
  ['http en un servidor que no es local', 'http://evil.example/activate', ''],
  ['una URL completa con otro esquema', null, 'javascript:alert(1)']
]) {
  test(`cuenta: el flujo de dispositivo rechaza ${name} antes de abrir nada`, async (t) => {
    const s = await setup(t, { busyPorts: 3 });
    s.fake.deviceVerificationUri = uri;
    s.fake.deviceVerificationUriComplete = complete;
    await s.account.login();
    await s.account.idle();
    assert.deepEqual(s.opened, []);
    assert.equal(s.account.status().state, 'signed-out');
    assert.equal(s.account.status().error, 'bad_discovery');
    assert.deepEqual(keys(s), []);
    assert.equal(s.fake.counters.devicePoll, 0);
  });
}

test('cuenta: una entrada nueva mientras salir espera a la red no queda cerrada por ese salir', async (t) => {
  const hold = gate(); const arrived = gate(); let once = true;
  const wrapFetch = async (url, init) => { if (once && String(url).endsWith('/revoke')) { once = false; arrived.open(); await hold.promise; } return fetch(url, init); };
  const s = await setup(t, { wrapFetch });
  await signIn(s);
  const out = s.account.logout();
  await arrived.promise;
  await signIn(s);
  assert.equal(s.account.status().state, 'signed-in');
  hold.open();
  await out;
  assert.ok(!s.opened.some((u) => u.includes('end_session')), 'the old logout does not end the new browser session');
  assert.equal(s.account.status().state, 'signed-in');
  assert.deepEqual(keys(s).sort(), ['account.binding', 'account.idToken', 'account.profile', 'account.refresh']);
});

test('cuenta: cancelar sin una entrada en curso no tira el refresco ya rotado', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const old = s.master.get('account.refresh');
  const hold = holdRefresh(s.fake, 'after');
  const pending = s.account.refreshNow();
  await hold.arrived;
  s.account.cancel();
  hold.release();
  await pending;
  const now = s.master.get('account.refresh');
  assert.ok(now && now !== old, 'the rotated refresh token is kept');
  assert.equal(s.account.status().state, 'signed-in');
});

test('cuenta: si falla la validación tras rotar, el token nuevo ya está guardado', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const old = s.master.get('account.refresh');
  s.fake.mode = 'badSignature';
  await s.account.refreshNow();
  const now = s.master.get('account.refresh');
  assert.ok(now && now !== old && s.fake.refreshTokens.includes(now), 'the live token is the stored one');
  s.fake.mode = null;
  const st = await s.account.refreshNow();
  assert.equal(st.state, 'signed-in'); assert.equal(st.error, null);
});

test('cuenta: una bóveda cerrada durante un refresco no pierde el token rotado; al abrirla se guarda y se avisa', async (t) => {
  let open = true;
  // A closed vault refuses every read, also through a reference taken before it closed.
  const refuse = new Set(['get', 'set', 'ids']);
  const s = await setup(t, { vaultOf: (m) => new Proxy(m, { get: (o, k) => (k === 'unlocked' ? () => open : refuse.has(k) && !open ? () => { throw new Error('locked'); } : typeof o[k] === 'function' ? o[k].bind(o) : o[k]) }) });
  await signIn(s);
  const old = s.master.get('account.refresh');
  const hold = holdRefresh(s.fake, 'after');
  const pending = s.account.refreshNow();
  await hold.arrived;
  open = false; s.account.cancel(); // what the lock handler does
  hold.release(); await pending;
  assert.equal(s.account.status().state, 'locked');
  open = true;
  assert.equal(s.account.unlocked().state, 'signed-in');
  assert.equal(s.events.at(-1).payload.state, 'signed-in', 'the card is told');
  const now = s.master.get('account.refresh');
  assert.ok(now !== old && s.fake.refreshTokens.includes(now));
  assert.equal((await s.account.refreshNow()).state, 'signed-in');
});

test('cuenta: salir durante un refresco revoca el token que queda vivo', async (t) => {
  const s = await setup(t);
  await signIn(s);
  const hold = holdRefresh(s.fake, 'after');
  const pending = s.account.refreshNow();
  await hold.arrived;
  const out = s.account.logout();
  assert.deepEqual(keys(s), [], 'signed out here at once, before the provider answers');
  await tick(); hold.release();
  await pending; await out;
  assert.deepEqual(s.fake.refreshTokens, [], 'no token is left alive at the provider');
  assert.deepEqual(keys(s), []);
});

test('cuenta: un refresco que contesta después de salir también queda revocado', async (t) => {
  const s = await setup(t, { logoutWaitMs: 20 });
  await signIn(s);
  const hold = holdRefresh(s.fake, 'after');
  const pending = s.account.refreshNow();
  await hold.arrived;
  await s.account.logout();
  assert.equal(s.fake.refreshTokens.length, 1, 'the late token is still alive');
  hold.release(); await pending;
  await waitFor(() => s.fake.refreshTokens.length === 0);
  assert.deepEqual(keys(s), []);
});

test('cuenta: volver a entrar mientras salir espera al refresco no deja viva la sesión anterior', async (t) => {
  for (const logoutWaitMs of [5000, 20]) { // the refresh answers within the wait, and after it
    const s = await setup(t, { logoutWaitMs });
    await signIn(s);
    const hold = holdRefresh(s.fake, 'after');
    const pending = s.account.refreshNow();
    await hold.arrived;
    const out = s.account.logout();
    await signIn(s);
    if (logoutWaitMs === 20) await out;
    hold.release(); await pending; await out;
    const mine = s.master.get('account.refresh');
    await waitFor(() => s.fake.refreshTokens.length === 1);
    assert.deepEqual(s.fake.refreshTokens, [mine], 'only the new session is alive at the provider');
    assert.equal(s.account.status().state, 'signed-in');
  }
});
