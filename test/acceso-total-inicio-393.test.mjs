// «Empezar los chats con acceso total» seen from the callers that must NOT get it: a linked phone or browser, and the calls
// that carry no principal (Orb's MCP bridge for outside agents, tasks).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP, principalOf, allowed } from '../src/domain/security/permissions.mjs';
import { grantMethods } from '../src/engine/security/grants.mjs';
import { ctx } from '../src/platform/context.mjs';
import { saveConfig } from '../src/platform/config.mjs';

let t; let board; let sessions; let api;
before(() => {
  t = tempHome();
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
  saveConfig({ permissions: { startTotal: false } });
  assert.equal(grants.startTotal(b.id), null, 'apagado no da nada');
  assert.equal(sessions.get(b.id).permission, 'auto');
});

test('revokeAll por una contraseña nueva no deja nada que devolver', async () => {
  saveConfig({ permissions: { startTotal: true } });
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
