import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as cursor from '../src/agents/cursor.mjs';

const fake = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'fake-cursor.mjs');
const servers = { orb: { command: 'node', args: ['x.js'], env: { SECRET_TOKEN: 'abc' } } };

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cursor-395-'));
  fs.mkdirSync(path.join(dir, '.cursor'));
  return dir;
}
function open(dir, extra = {}) {
  const log = path.join(dir, 'cli.log');
  const events = [];
  const live = cursor.createLive({ exe: { cmd: process.execPath, pre: [fake] }, cwd: dir, permission: 'editar', env: { FAKE_LOG: log }, mcpServers: servers, onEvent: (e) => events.push(e), ...extra });
  return { live, events, started: () => fs.existsSync(log) };
}

test('Cursor: a failed preparation refuses the turn and puts back what was rewritten', async () => {
  const dir = project();
  const own = JSON.stringify({ mcpServers: { mine: { command: 'x' } } });
  fs.writeFileSync(path.join(dir, '.cursor', 'mcp.json'), own);
  fs.mkdirSync(path.join(dir, '.cursor', 'cli.json')); // cannot be read as a file
  const { live, started } = open(dir);
  const r = await live.send({ text: 'hola' });
  assert.equal(r.isError, true);
  assert.equal(started(), false, 'the CLI never ran without its rules');
  assert.equal(fs.readFileSync(path.join(dir, '.cursor', 'mcp.json'), 'utf8'), own);
  // the folder is free again: a later turn can prepare it
  fs.rmdirSync(path.join(dir, '.cursor', 'cli.json'));
  const again = await live.send({ text: 'otra vez' });
  assert.equal(again.isError, false, again.final);
  assert.equal(fs.readFileSync(path.join(dir, '.cursor', 'mcp.json'), 'utf8'), own);
});

test('Cursor: a user cli.json with a malformed deny list does not stop the guard rules', () => {
  const dir = project();
  fs.writeFileSync(path.join(dir, '.cursor', 'cli.json'), JSON.stringify({ permissions: { deny: 5 } }));
  const restore = cursor.prepareCursorFolder(dir, { deny: ['Shell(rm)'] });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'cli.json'), 'utf8')).permissions.deny, ['Shell(rm)']);
  restore();
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.cursor', 'cli.json'), 'utf8')).permissions.deny, 5);
});

test('Cursor: a second turn in a folder in use is refused, not run under the first one\'s rules', () => {
  const dir = project();
  const restore = cursor.prepareCursorFolder(dir, { deny: ['Shell(rm)'] });
  assert.throws(() => cursor.prepareCursorFolder(dir, { deny: ['Shell(rm)'] }));
  restore();
  cursor.prepareCursorFolder(dir, { deny: ['Shell(rm)'] })();
});

test('Cursor: a spawn that throws ends the turn and restores the folder', async () => {
  const dir = project();
  const { live } = open(dir, { exe: { cmd: process.execPath, pre: ['x'.repeat(40000)] } });
  const r = await live.send({ text: 'hola' });
  assert.equal(r.isError, true);
  assert.equal(live.busy, false);
  assert.equal(fs.existsSync(path.join(dir, '.cursor', 'cli.json')), false);
});

test('Cursor: a prompt starting with "-" is not left as an option', async () => {
  const dir = project();
  const { live } = open(dir);
  await live.send({ text: '--help' });
  const line = JSON.parse(fs.readFileSync(path.join(dir, 'cli.log'), 'utf8').trim().split('\n')[0]);
  assert.ok(!line.args.at(-1).startsWith('-'));
});
