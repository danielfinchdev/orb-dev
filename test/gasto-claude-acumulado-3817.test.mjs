// Claude reports the running cost total of its session in every result: the ledger keeps the difference per turn, so the
// usage page, the day digest and the totals add up to what was spent, and the input counts what Claude wrote to its cache.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { tempHome } from './helpers.mjs';
import { Board } from '../src/domain/tasks/board.mjs';
import { recordSpend, usageHistory } from '../src/domain/usage/budget.mjs';
import { dayDigest } from '../src/domain/activity/day-digest.mjs';
import { localDay, ownerTz } from '../src/shared/tz.mjs';
import { ctx } from '../src/platform/context.mjs';

const t = tempHome();
after(() => t.cleanup());

const claude = (costUsd, scope = 'claude-A', extra = {}) => ({ costUsd, costCumulative: true, costScope: scope, inputTokens: 3, outputTokens: 10, cacheReadTokens: 100, cacheWriteTokens: 1000, ...extra });
const sum = (board, where = '1=1') => board.one(`SELECT COALESCE(SUM(usd), 0) AS v FROM usage_spend WHERE ${where}`).v;
const rows = (board, session) => board.all('SELECT usd FROM usage_ledger WHERE session_id = ? ORDER BY id', session).map((r) => r.usd);
const near = (a, b, msg) => assert.ok(Math.abs(a - b) < 1e-9, `${msg ?? ''} ${a} != ${b}`);

test('several turns in one process add only what each turn cost', () => {
  const board = new Board();
  for (const total of [1, 2.5, 2.5, 4]) recordSpend(board, { account: 'claude', session: 's1', usage: claude(total) });
  assert.deepEqual(rows(board, 's1'), [1, 1.5, 0, 1.5]);
  near(sum(board), 4);
});

test('a resumed session in a new process, and an engine restart, continue from the stored total', () => {
  const board = new Board();
  recordSpend(board, { account: 'claude', session: 's2', usage: claude(5) });
  // new process, resumed: Claude's first result already carries the earlier turns
  recordSpend(board, { account: 'claude', session: 's2', usage: claude(6.25) });
  assert.deepEqual(rows(board, 's2'), [5, 1.25]);
  const again = new Board(); // the engine restarts: only the database is left
  recordSpend(again, { account: 'claude', session: 's2', usage: claude(7) });
  near(sum(again, "session_id = 's2'"), 7);
});

test('a total that drops (/clear, a new Claude session) counts whole; zero and null count nothing and keep the base', () => {
  const board = new Board();
  recordSpend(board, { account: 'claude', session: 's3', usage: claude(8) });
  recordSpend(board, { account: 'claude', session: 's3', usage: claude(0) });
  recordSpend(board, { account: 'claude', session: 's3', usage: claude(null) });
  recordSpend(board, { account: 'claude', session: 's3', usage: claude(9) });
  assert.deepEqual(rows(board, 's3'), [8, null, null, 1]);
  recordSpend(board, { account: 'claude', session: 's3', usage: claude(2) }); // lower than 9: starts over
  recordSpend(board, { account: 'claude', session: 's3', usage: claude(3, 'claude-B') }); // another Claude session: whole
  assert.deepEqual(rows(board, 's3').slice(4), [2, 3]);
});

test('two sessions at once keep their own totals; a subagent is inside the total already', () => {
  const board = new Board();
  recordSpend(board, { account: 'claude', session: 'a', usage: claude(3) });
  recordSpend(board, { account: 'claude', session: 'b', usage: claude(10, 'claude-B') });
  recordSpend(board, { account: 'claude', session: 'a', usage: claude(3.5) });
  recordSpend(board, { account: 'claude', session: 'b', usage: claude(10.2, 'claude-B') });
  near(sum(board, "session_id = 'a'"), 3.5); near(sum(board, "session_id = 'b'"), 10.2);
});

test('input counts cache writes; reads stay apart; Codex and Cursor rows are stored as before', () => {
  const board = new Board();
  recordSpend(board, { account: 'claude', session: 'tk', usage: claude(1) });
  const r = board.one("SELECT tokens_in, tokens_out, tokens_cache, usd FROM usage_ledger WHERE session_id = 'tk'");
  assert.deepEqual({ ...r }, { tokens_in: 1003, tokens_out: 10, tokens_cache: 100, usd: 1 });
  recordSpend(board, { account: 'codex', session: 'cx', usage: { inputTokens: 50, outputTokens: 7, cacheReadTokens: 20 } });
  recordSpend(board, { account: 'cursor', session: 'cu', usage: { inputTokens: 9, outputTokens: 2 } });
  recordSpend(board, { account: 'codex', session: 'cx', usage: { inputTokens: 60, outputTokens: 8, cacheReadTokens: 30 } });
  assert.deepEqual(board.all("SELECT tokens_in, tokens_out, tokens_cache, usd FROM usage_ledger WHERE session_id IN ('cx', 'cu') ORDER BY id").map((x) => ({ ...x })), [
    { tokens_in: 50, tokens_out: 7, tokens_cache: 20, usd: null }, { tokens_in: 9, tokens_out: 2, tokens_cache: null, usd: null }, { tokens_in: 60, tokens_out: 8, tokens_cache: 30, usd: null }]);
  recordSpend(board, { account: 'x', session: 'n', usage: {} });
  assert.equal(board.one("SELECT tokens_in FROM usage_ledger WHERE session_id = 'n'").tokens_in, null);
});

test('the usage page and the day digest add up to the real total, not to the sum of the running totals', () => {
  const board = new Board(); // the database is shared with the tests above: what is measured is the change
  const day = localDay(new Date(), ownerTz(ctx.config));
  const before = { h: usageHistory(board, { days: 7 }).total, d: dayDigest(board, { day }).usage.find((u) => u.agent === 'claude')?.usd ?? 0 };
  for (const total of [1, 2, 3, 4, 5]) recordSpend(board, { account: 'claude', session: 'p', usage: claude(total) });
  const h = usageHistory(board, { days: 7 });
  near(h.total.usd - before.h.usd, 5);
  assert.equal(h.total.tokensIn - before.h.tokensIn, 5 * 1003);
  near(dayDigest(board, { day }).usage.find((u) => u.agent === 'claude').usd - before.d, 5, 'digest');
});

test('rows saved before the fix are read as differences, and the first new row continues from them', () => {
  const board = new Board();
  const old = (usd) => board.run("INSERT INTO usage_ledger (at, day, session_id, turns, tokens_in, tokens_out, usd) VALUES (?, ?, 'o', 1, 1, 1, ?)", new Date().toISOString(), localDay(new Date(), ownerTz(ctx.config)), usd);
  [1, 2, 3].forEach(old); // 6 summed, 3 spent
  near(sum(board, "session_id = 'o'"), 3);
  recordSpend(board, { account: 'claude', session: 'o', usage: claude(3.5, 'claude-O') });
  near(sum(board, "session_id = 'o'"), 3.5);
});

test('another Claude process under the same session id keeps its own total: main 0.5, side 0.2, main 0.9 adds 0.4', () => {
  const board = new Board();
  recordSpend(board, { session: 's-side', usage: claude(0.5, 'main-proc') });
  recordSpend(board, { session: 's-side', usage: claude(0.2, 'side-proc') });
  recordSpend(board, { session: 's-side', usage: claude(0.9, 'main-proc') });
  const got = rows(board, 's-side');
  near(got[0], 0.5); near(got[1], 0.2); near(got[2], 0.4, 'the difference from the main process own last total');
});
test('a legacy raw base is used only when the session has no row with a total', () => {
  const board = new Board();
  board.run("INSERT INTO usage_ledger (at, day, session_id, turns, usd) VALUES ('2026-01-01T00:00:00Z', '2026-01-01', 's-old', 1, 0.5)");
  recordSpend(board, { session: 's-old', usage: claude(0.8, 'p1') });
  recordSpend(board, { session: 's-old', usage: claude(0.3, 'p2') });
  const got = rows(board, 's-old');
  near(got[1], 0.3, 'the legacy base counts once'); near(got[2], 0.3, 'a new scope after totals exist counts whole');
});
