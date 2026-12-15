// A turn is over when the program's pipes close, not when it exits: its last output (Cursor's usage-limit notice)
// may arrive afterwards. A grandchild that keeps the pipes open must not hang the turn.
import './helpers.mjs';
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { onProcessEnd } from '../src/agents/live.mjs';
import * as cursor from '../src/agents/cursor.mjs';
import * as pi from '../src/agents/pi.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cierre-'));
const holders = [];
after(() => {
  for (const file of holders) { try { process.kill(Number(fs.readFileSync(file, 'utf8'))); } catch { /* gone */ } }
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* temp */ }
});

const fakeChild = () => Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// A program that exits at once and leaves a grandchild, which holds its output, writes `text` after `delay` ms and
// stays `stay` ms more.
function lateWriter(name, { text, delay = 400, stay = 0, code = 1 }) {
  const pidFile = path.join(dir, `${name}.pid`); holders.push(pidFile);
  const grandchild = `setTimeout(() => { process.stderr.write(${JSON.stringify(text)}); setTimeout(() => {}, ${stay}); }, ${delay});`;
  const file = path.join(dir, `${name}.mjs`);
  fs.writeFileSync(file, `import { spawn } from 'node:child_process';
import fs from 'node:fs';
const g = spawn(process.execPath, ['-e', ${JSON.stringify(grandchild)}], { detached: true, stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true });
fs.writeFileSync(${JSON.stringify(pidFile)}, String(g.pid)); g.unref();
process.exit(${code});
`);
  return file;
}

test('onProcessEnd waits for the output written after exit', async () => {
  const child = fakeChild(); let seen = ''; const ends = [];
  child.stderr.on('data', (c) => { seen += c; });
  onProcessEnd(child, (code) => ends.push({ code, seen }), { graceMs: 5000 });
  child.emit('exit', 1);
  assert.equal(ends.length, 0, 'exit alone does not end it');
  child.stderr.write('late');
  await wait(20);
  child.emit('close', 1);
  assert.deepEqual(ends, [{ code: 1, seen: 'late' }]);
});

test('onProcessEnd ends once, after the grace, when the pipes never close', async () => {
  const child = fakeChild(); const ends = [];
  onProcessEnd(child, (code) => ends.push(code), { graceMs: 30 });
  child.emit('exit', 3);
  await wait(120);
  child.emit('close', 3);
  assert.deepEqual(ends, [3]);
  assert.ok(child.stdout.destroyed && child.stderr.destroyed, 'the held pipes are dropped');
});

test('onProcessEnd leaves a program that never started to its error handler', () => {
  const child = fakeChild(); const ends = [];
  onProcessEnd(child, (code) => ends.push(code));
  child.emit('close', -4058);
  assert.deepEqual(ends, []);
});

test('Cursor: a usage limit printed as it exits is still reported as a limit', async () => {
  const script = lateWriter('cursor-limit', { text: "ActionRequiredError: You've hit your usage limit.\n" });
  const events = [];
  const live = cursor.createLive({ exe: { cmd: process.execPath, pre: [script] }, cwd: dir, env: {}, onEvent: (ev) => events.push(ev) });
  const result = await live.send({ text: 'hola' });
  live.close();
  assert.equal(result.isError, true);
  assert.ok(result.limit, `reported as a limit: ${result.final}`);
});

test('Pi: a grandchild that keeps the pipes open does not hang the turn', async () => {
  const script = lateWriter('pi-held', { text: 'still here\n', delay: 100, stay: 60_000 });
  const live = pi.createLive({ exe: { cmd: process.execPath, pre: [script] }, cwd: dir, env: {}, permission: 'total', onEvent: () => {} });
  const started = Date.now();
  const result = await live.send({ text: 'hola' });
  live.close();
  assert.equal(result.isError, true);
  assert.ok(Date.now() - started < 20_000);
  assert.match(result.final, /still here/);
});
