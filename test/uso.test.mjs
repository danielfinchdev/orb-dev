// 2.6: every window of a plan the agents report (session, weekly, weekly of one model) is kept for the usage panel of the
// context ring, shortest first, and the ones already over are dropped.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { recordRate, rateWindows } from '../src/domain/usage/budget.mjs';

const t = tempHome();
after(() => t.cleanup());

test('el panel de uso guarda cada ventana del plan, la más corta primero', () => {
  const board = new Board();
  const hour = 3_600_000;
  recordRate(board, 'claude', { utilization: 0.28, resetAt: Date.now() + 50 * hour, window: 'seven_day', status: 'allowed' });
  recordRate(board, 'claude', { utilization: 0.04, resetAt: Date.now() + 4 * hour, window: 'five_hour', status: 'allowed' });
  recordRate(board, 'claude', { utilization: 0.3, resetAt: Date.now() + 50 * hour, window: 'seven_day_opus', status: 'allowed' });
  recordRate(board, 'claude', { utilization: 0.1, resetAt: Date.now() - 1000, window: 'viejo', status: 'allowed' });
  assert.deepEqual(rateWindows(board, 'claude').map((w) => [w.window, w.utilization]), [['five_hour', 0.04], ['seven_day', 0.28], ['seven_day_opus', 0.3]]);
  recordRate(board, 'claude', { utilization: 0.06, resetAt: Date.now() + 4 * hour, window: 'five_hour', status: 'allowed' });
  assert.equal(rateWindows(board, 'claude')[0].utilization, 0.06, 'la última lectura de cada ventana manda');
  assert.deepEqual(rateWindows(board, 'codex'), []);
});

test('el uso de una cuenta es la ventana más cercana a pararla: la de 5 h al 98 % gana a la semanal al 44 %', async () => {
  const { usageReport } = await import('../src/domain/usage/budget.mjs');
  const board = new Board();
  const hour = 3_600_000;
  // Codex reports the 5-hour window first and the weekly one right after; the weekly one must not replace the display.
  recordRate(board, 'codex', { utilization: 0.98, resetAt: Date.now() + 2 * hour, window: '300min', status: 'allowed' });
  recordRate(board, 'codex', { utilization: 0.44, resetAt: Date.now() + 50 * hour, window: '10080min', status: 'allowed' });
  let real = usageReport(board).find((u) => u.account === 'codex').real;
  assert.deepEqual([real.utilization, real.window], [0.98, '300min']);
  assert.ok(real.resetAt < Date.now() + 3 * hour, 'con la hora de reinicio de su propia ventana');
  // the weekly window read last (usage spent outside Orb) does not hide the 5-hour one either
  recordRate(board, 'codex', { utilization: 0.45, resetAt: Date.now() + 50 * hour, window: '10080min', status: 'allowed' });
  assert.equal(usageReport(board).find((u) => u.account === 'codex').real.window, '300min');
  // the 5-hour window renewed: the weekly one is what is left
  recordRate(board, 'codex', { utilization: 0.02, resetAt: Date.now() + 5 * hour, window: '300min', status: 'allowed' });
  real = usageReport(board).find((u) => u.account === 'codex').real;
  assert.deepEqual([real.utilization, real.window], [0.45, '10080min']);
  // a window of one model never stands for the account
  recordRate(board, 'claude', { utilization: 0.1, resetAt: Date.now() + 4 * hour, window: 'five_hour', status: 'allowed' });
  recordRate(board, 'claude', { utilization: 0.2, resetAt: Date.now() + 50 * hour, window: 'seven_day', status: 'allowed' });
  recordRate(board, 'claude', { utilization: 0.9, resetAt: Date.now() + 50 * hour, window: 'seven_day_opus', status: 'allowed' });
  assert.equal(usageReport(board).find((u) => u.account === 'claude').real.window, 'seven_day');
});

test('Codex dice cuándo vuelve el uso: «try again at …» y «try again in …»', async () => {
  const { resetFromLimitText } = await import('../src/agents/codex.mjs');
  const now = new Date(2026, 11, 17, 10, 0).getTime();
  const at = (t) => new Date(resetFromLimitText(t, now));
  assert.deepEqual([at("You've hit your usage limit. Try again at 12:10 PM.").getHours(), at("or try again at 12:10 PM.").getMinutes()], [12, 10]);
  assert.equal(at('try again at 9:05 AM').getDate(), 18, 'una hora que ya pasó hoy es la de mañana');
  assert.equal(resetFromLimitText('try again at Dec 20th, 2026 12:10 AM', now), new Date(2026, 11, 20, 0, 10).getTime());
  assert.equal(resetFromLimitText('try again in 2 hours 5 minutes', now), now + 125 * 60_000);
  assert.equal(resetFromLimitText('try again in 4 days 3 hours 2 minutes', now), now + (4 * 1440 + 182) * 60_000);
  assert.equal(resetFromLimitText('algo distinto', now), null);
  assert.equal(resetFromLimitText('try again at Jan 2nd, 2020 9:00 AM', now), null, 'una fecha completa ya pasada no dice cuándo acaba');
  assert.equal(new Date(resetFromLimitText('try again at 12:00 PM', new Date(2026, 11, 17, 9, 0).getTime())).getHours(), 12);
  assert.equal(new Date(resetFromLimitText('try again at 12:05 AM', new Date(2026, 11, 17, 9, 0).getTime())).getHours(), 0);
});
