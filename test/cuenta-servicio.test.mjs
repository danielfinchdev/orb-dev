// The optional Orb account service (src/domain/account/account.mjs) against the in-process fake provider, with a real vault.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Master } from '../src/domain/security/master.mjs';
import { createAccount } from '../src/domain/account/account.mjs';
import { startFakeOidc } from './fixtures/fake-oidc.mjs';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { METHODS, principalOf, PermissionError } from '../src/domain/security/permissions.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';

const PASS = 'una frase larga de prueba';

async function setup(t, { mode = null, configured = true } = {}) {
  const fake = await startFakeOidc({ mode });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cuenta-'));
  const master = new Master(dir, { secret: crypto.randomBytes(32) });
  master.openWithMachine();
  await master.create(PASS);
  const logs = []; const events = []; const opened = [];
  // The "browser": follows the authorize redirect and then the loopback one, like the system browser would.
  const openUrl = async (url) => {
    opened.push(url);
    if (!url.startsWith(`${fake.issuer}/authorize`)) return;
    const first = await fetch(url, { redirect: 'manual' });
    const location = first.headers.get('location');
    if (location) await fetch(location);
  };
  const cfg = { issuer: fake.issuer, clientId: fake.clientId };
  const account = createAccount({
    master: () => master, config: () => (configured ? cfg : {}), openUrl,
    emit: (event, payload) => events.push({ event, payload }), log: (line) => logs.push(String(line)), loopbackTimeoutMs: 5000
  });
  t.after(async () => { account.cancel(); await fake.close().catch(() => {}); master.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { fake, master, account, logs, events, opened, cfg, secretsSeen: [] };
}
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
  assert.deepEqual(keys(s).sort(), ['account.idToken', 'account.profile', 'account.refresh']);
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
  assert.ok(!s.master.get('account.refresh'));
  assert.equal(s.account.status().name, 'Test User', 'the profile stays to say who has to sign in again');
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
