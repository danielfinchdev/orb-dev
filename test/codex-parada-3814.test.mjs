// A task whose turn Orb stopped (or that ended interrupted on its own) never ends as done, and what depends on it waits.
import { tempHome, until, startEngine, fakeLog, wait } from './helpers.mjs';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';

let t; let engine;
afterEach(async () => { await engine?.stop(); engine = null; t?.cleanup(); });

for (const [what, description] of [
  ['stopped by Orb', 'PARADA_GUARDIA'],
  ['stopped by Orb after its agent closed it as done', 'PARADA_GUARDIA CERRADA'],
  ['whose turn ends interrupted by itself', 'INTERRUMPIDA']
]) {
  test(`a task ${what} stays blocked and its dependent does not start`, async () => {
    t = tempHome(); engine = await startEngine(t.home);
    const { call } = engine;
    await call('projects.create', { name: 'web' });
    await call('projects.setActive', { name: 'web' });
    const a = await call('tasks.create', { project: 'web', title: 'A', description, agent: 'codex' });
    const b = await call('tasks.create', { project: 'web', title: 'B', description: 'algo', agent: 'codex', depends_on: [a.id] });
    const ended = await until(async () => { const x = await call('tasks.get', { id: a.id }); return !['queued', 'running'].includes(x.status) && x.pid == null && x; }, 'A terminada', 60_000);
    assert.equal(ended.status, 'blocked');
    assert.match(ended.result, /se detuvo antes de terminar/);
    if (/PARADA/.test(description)) assert.match(ended.result, /motivo de prueba/);
    if (/CERRADA/.test(description)) assert.match(ended.result, /hecho, decía el agente/);
    await wait(3500); // several ticks
    assert.equal((await call('tasks.get', { id: b.id })).status, 'queued');
    assert.equal(fakeLog(t.home, b.id).length, 0);
  });
}
