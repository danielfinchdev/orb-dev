// The history the owner lets travel in a handoff: «short» (default), «more» and «mine».
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildHandoff, MORE_COUNT, MORE_MAX, MORE_TOTAL, MINE_MAX, RECENT_MAX, TOTAL_MAX, OLD_MAX } from '../src/engine/handoff.mjs';

const chat = (n, size = 100) => Array.from({ length: n }, (_, i) => ({ kind: 'text', role: i % 2 ? 'assistant' : 'user', body: { text: `m${i} ${'ab '.repeat(Math.ceil(size / 3))}` } }));

test('short is the default and keeps old messages to one short line', () => {
  const a = buildHandoff(chat(30, 1000)); const b = buildHandoff(chat(30, 1000), { history: 'short' });
  assert.equal(a.text, b.text);
  assert.ok(a.text.split('\n').find((l) => l.includes('m0 ')).length <= OLD_MAX + 20);
});
test('an unknown mode falls back to short', () => {
  assert.equal(buildHandoff(chat(4), { history: 'everything' }).text, buildHandoff(chat(4)).text);
});
test('more keeps the last 20 messages whole, far past the short cap', () => {
  const items = chat(40, 3000);
  const more = buildHandoff(items, { history: 'more' }); const short = buildHandoff(items);
  assert.ok(more.text.length > short.text.length);
  assert.ok(more.text.length <= MORE_TOTAL);
  assert.ok(RECENT_MAX < 3000 && 3000 < MORE_MAX);
  const whole = more.text.split('\n').filter((l) => l.includes('ab '.repeat(990)));
  assert.equal(whole.length, MORE_COUNT);
  assert.ok(short.text.length <= TOTAL_MAX);
});
test('more never goes past its total, dropping the oldest first', () => {
  const items = chat(60, 7000);
  const more = buildHandoff(items, { history: 'more' });
  assert.ok(more.text.length <= MORE_TOTAL);
  assert.equal(more.truncated, true);
  assert.ok(more.text.includes('m59 ') && !more.text.includes('m0 '));
});
test('mine sends only the last user message', () => {
  const items = [...chat(7), { kind: 'text', role: 'assistant', body: 'agent says SECRETWORD' }];
  const r = buildHandoff(items, { history: 'mine' });
  assert.equal(r.count, 1);
  assert.ok(r.text.includes('m6 ') && !r.text.includes('m4 ') && !r.text.includes('SECRETWORD'));
  const big = buildHandoff([{ kind: 'text', role: 'user', body: 'yo '.repeat(MINE_MAX) }], { history: 'mine' });
  assert.ok(big.text.length < MINE_MAX + 800);
});
test('secrets, attachments and tool output stay out in every mode', () => {
  const items = [
    { kind: 'text', role: 'user', body: { text: 'key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789ABCDEF here', images: ['C:\\x\\a.png'] } },
    { kind: 'tool', role: 'assistant', body: { text: 'TOOLOUTPUT' } },
    { kind: 'text', role: 'user', body: 'data:image/png;base64,AAAAAAAAAAAAAAAA' }
  ];
  for (const history of ['short', 'more', 'mine']) {
    const t = buildHandoff(items, { history }).text;
    assert.ok(!t.includes('sk-ant-api03-abcdefghijklmnop') && !t.includes('TOOLOUTPUT') && !t.includes('a.png') && !t.includes('AAAAAAAAAAAAAAAA'), history);
  }
});
