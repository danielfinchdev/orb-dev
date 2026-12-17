// «Empezar los chats con acceso total» seen from the callers that must NOT get it: a linked phone or browser, and the calls
// that carry no principal (Orb's MCP bridge for outside agents, tasks).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { tempHome } from './helpers.mjs';
import { Master } from '../src/domain/security/master.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP, principalOf, allowed } from '../src/domain/security/permissions.mjs';
import { grantMethods, sealStartTotal } from '../src/engine/security/grants.mjs';
import { ctx } from '../src/platform/context.mjs';
import { saveConfig } from '../src/platform/config.mjs';

let t; let board; let sessions; let api;
before(() => {
  t = tempHome();
  // the engine's vault (Rust), opened by this PC's secret as at a normal start
  const vaultDir = path.join(t.home, 'vault-test'); fs.mkdirSync(vaultDir, { recursive: true });
  ctx.master = new Master(vaultDir, { secret: crypto.randomBytes(32) }); ctx.master.openWithMachine();
  board = new Board();
  const emit = () => {};
  sessions = new Sessions(board, { emit });
  const orchestrator = new Orchestrator(board, { emit });
  const scheduler = new Scheduler(board, sessions, { orchestrator, emit });
  api = buildApi({ board, sessions, orchestrator, scheduler, emit, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
});
after(() => { try { sessions.stopAll(); board.db.close(); } catch { /* closed */ } t.cleanup(); });

test('un móvil o un navegador no pueden tocar el interruptor ni por su método ni por config.save', async () => {
  for (const kind of ['phone', 'browser']) {
    const p = principalOf({ device: { id: 'd1', kind } });
    assert.equal(allowed(p, 'permissions.setStartTotal'), false);
    assert.equal(allowed(p, 'config.save'), false);
    await assert.rejects(api.call('permissions.setStartTotal', { on: true }, p), /./);
    await assert.rejects(api.call('config.save', { patch: { permissions: { startTotal: true } } }, p), /./);
  }
  assert.notEqual(ctx.config.permissions?.startTotal, true);
});

test('con el ajuste puesto, solo el chat creado desde la ventana del PC empieza con acceso total', async () => {
  saveConfig({ permissions: { startTotal: true } });
  sealStartTotal(true);
  const grants = grantMethods({ board, sessions });
  const a = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'a' });
  const b = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'b' });
  assert.equal(grants.startTotal(a.id).permission, 'total');
  assert.equal(board.settingJson(`grant_prev:${a.id}`), 'auto', 'quitarlo vuelve a lo que tenía');
  // the creating door only calls startTotal for the desktop principal: a phone's or an absent one never reaches it
  const created = (principal) => { const s = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'c' }); if (principal?.channel === 'desktop') grants.startTotal(s.id); return sessions.get(s.id); };
  assert.equal(created(DESKTOP).permission, 'total');
  assert.equal(created(principalOf({ device: { id: 'd1', kind: 'phone' } })).permission, 'auto');
  assert.equal(created(undefined).permission, 'auto');
  // the real door (sessions.create): the window's chat starts with it; a level picked by hand (startTotal: false), a phone
  // and a caller without a principal do not
  const viaApi = async (params, principal) => { try { return await api.call('sessions.create', { agent: 'claude', ...params }, principal); } catch { return { permission: 'rechazado' }; } };
  assert.equal((await viaApi({}, DESKTOP)).permission, 'total');
  assert.equal((await viaApi({ permission: 'plan', startTotal: false }, DESKTOP)).permission, 'plan', 'el nivel elegido a mano manda');
  assert.notEqual((await viaApi({}, principalOf({ device: { id: 'd1', kind: 'phone' } }))).permission, 'total');
  assert.notEqual((await viaApi({}, undefined)).permission, 'total');
  saveConfig({ permissions: { startTotal: false } });
  sealStartTotal(false);
  assert.equal(grants.startTotal(b.id), null, 'apagado no da nada');
  assert.equal(sessions.get(b.id).permission, 'auto');
});

test('revokeAll por una contraseña nueva no deja nada que devolver', async () => {
  saveConfig({ permissions: { startTotal: true } });
  sealStartTotal(true);
  const grants = grantMethods({ board, sessions });
  const s = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'd' });
  grants.startTotal(s.id);
  await grants.revokeAll('contraseña cambiada');
  assert.equal(grants.restoreAfterUnlock(), 0);
  assert.equal(sessions.get(s.id).permission, 'auto');
  grants.startTotal(s.id);
  await grants.revokeAll('bloqueo (sin usar)');
  assert.equal(grants.restoreAfterUnlock(), 1);
  assert.equal(sessions.get(s.id).permission, 'total');
});

test('desde el PC: activarlo sin contraseña falla, apagarlo no pide nada y config.save no lo toca', async () => {
  await assert.rejects(api.call('permissions.setStartTotal', { on: true }, DESKTOP), /contraseña/i);
  await assert.rejects(api.call('config.save', { patch: { permissions: { startTotal: true } } }, DESKTOP), /Empezar los chats con acceso total/);
  await assert.rejects(api.call('config.save', { patch: { permissions: { startTotal: false } } }, DESKTOP), /Empezar los chats con acceso total/);
  saveConfig({ permissions: { startTotal: true } });
  assert.deepEqual(await api.call('permissions.setStartTotal', { on: false }, DESKTOP), { startTotal: false });
  assert.equal(ctx.config.permissions.startTotal, false);
  assert.equal((await api.call('permissions.setMode', { chatMode: 'editar' }, DESKTOP)).chatMode, 'editar');
  assert.equal(ctx.config.permissions.startTotal, false, 'cambiar el modo conserva el ajuste');
});

test('el ajuste sin sello (escrito a mano en orb.json) no da ni devuelve acceso total', async () => {
  const grants = grantMethods({ board, sessions });
  sealStartTotal(false);
  saveConfig({ permissions: { startTotal: true } });
  const a = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'forjado' });
  assert.equal(grants.startTotal(a.id), null, 'sin sello no hay acceso total al crear');
  assert.equal(sessions.get(a.id).permission, 'auto');
  saveConfig({ permissions: { startTotal: false } });
});

test('una fila escrita como total mientras Orb estaba bloqueado no sobrevive al desbloqueo', async () => {
  saveConfig({ permissions: { startTotal: true } });
  sealStartTotal(true);
  const grants = grantMethods({ board, sessions });
  const real = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'real' });
  const fake = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'falso' });
  grants.startTotal(real.id);
  await grants.revokeAll('bloqueo (a mano)');
  assert.equal(sessions.get(real.id).permission, 'auto');
  // someone writes a row as 'total' and a list in the database while Orb is locked
  sessions.update(fake.id, { permission: 'total' });
  assert.ok(grants.restoreAfterUnlock() >= 1, 'the chats of the earlier tests held it too');
  assert.equal(sessions.get(real.id).permission, 'total', 'lo concedido de verdad vuelve');
  assert.notEqual(sessions.get(fake.id).permission, 'total', 'lo forjado se quita');
  // the switch turned off in the file and not in the vault: still nothing is restored
  await grants.revokeAll('bloqueo (a mano)');
  saveConfig({ permissions: { startTotal: false } });
  assert.equal(grants.restoreAfterUnlock(), 0);
  assert.equal(sessions.get(real.id).permission, 'auto');
});

test('al arrancar, solo conserva el acceso total el chat que la bóveda dice que lo recibió', async () => {
  const grants = grantMethods({ board, sessions });
  const real = sessions.create({ kind: 'chat', agent: 'claude', permission: 'editar', title: 'dado con contraseña' });
  const fake = sessions.create({ kind: 'chat', agent: 'claude', permission: 'editar', title: 'escrito en la base' });
  const old = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'de un Orb anterior' });
  grants.methods['sessions.grantTotal']({ id: real.id });
  // a row written straight to the database, and the «total» an older Orb left (no entry in the vault's list)
  sessions.update(fake.id, { permission: 'total' });
  board.settingJson(`grant_prev:${old.id}`, 'auto'); sessions.update(old.id, { permission: 'total' });
  assert.ok(grants.verifyAtStart() >= 2);
  assert.equal(sessions.get(real.id).permission, 'total', 'lo concedido de verdad sigue tras reiniciar Orb');
  assert.notEqual(sessions.get(fake.id).permission, 'total');
  assert.equal(sessions.get(old.id).permission, 'auto', 'vuelve a lo que tenía');
  assert.equal(grants.verifyAtStart(), 0, 'la segunda vez no queda nada que quitar');
  grants.methods['sessions.revokeGrant']({ id: real.id, grant: 'total' });
  assert.notEqual(sessions.get(real.id).permission, 'total');
});

test('el interruptor activado a mano en orb.json con el sello apagado no devuelve nada tras el bloqueo', async () => {
  saveConfig({ permissions: { startTotal: true } });
  sealStartTotal(true);
  const grants = grantMethods({ board, sessions });
  const s = sessions.create({ kind: 'chat', agent: 'claude', permission: 'auto', title: 'sello' });
  grants.startTotal(s.id);
  await grants.revokeAll('bloqueo (a mano)');
  sealStartTotal(false);
  saveConfig({ permissions: { startTotal: true } });
  assert.equal(grants.restoreAfterUnlock(), 0);
  assert.equal(sessions.get(s.id).permission, 'auto');
  saveConfig({ permissions: { startTotal: false } });
});
