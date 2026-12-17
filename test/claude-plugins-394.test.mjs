// 3.9.4: Claude plugins from the engine (src/engine/host/claude-plugins.mjs + src/engine/api/claude-plugins.mjs).
import './helpers.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT } from './helpers.mjs';
import { createClaudePlugins, parseDetails, parseTokens } from '../src/engine/host/claude-plugins.mjs';
import { claudePluginMethods } from '../src/engine/api/claude-plugins.mjs';
import { METHODS, allowed, principalOf } from '../src/domain/security/permissions.mjs';

const LIST = {
  installed: [
    { id: 'frontend-design@claude-plugins-official', version: '1.0.0', scope: 'user', enabled: true, installedAt: 't1', lastUpdated: 't2' },
    { id: 'cloud-thing@claude.ai', version: '2', scope: 'synced', enabled: true }
  ],
  available: [
    { pluginId: 'frontend-design@claude-plugins-official', name: 'frontend-design', description: 'Build UIs', marketplaceName: 'claude-plugins-official', source: { source: 'url', url: 'https://github.com/x/y.git' }, installCount: 500 },
    { pluginId: 'alpha@dir', name: 'alpha', description: 'mentions frontend things', marketplaceName: 'dir', source: { source: 'git', url: 'git@host:a.git' }, installCount: 9000 },
    { pluginId: 'beta@dir', name: 'beta', description: 'Plain', marketplaceName: 'dir', source: { source: 'x', url: 'ftp://nope' }, installCount: 10 },
    { pluginId: 'gamma@dir', name: 'gamma', description: 'Plain', marketplaceName: 'dir', installCount: 20 }
  ]
};

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-cp394-'));
  fs.copyFileSync(path.join(ROOT, 'test', 'fixtures', 'fake-claude-cli.mjs'), path.join(dir, 'claude.mjs'));
  fs.writeFileSync(path.join(dir, 'list.json'), JSON.stringify(LIST));
  fs.writeFileSync(path.join(dir, 'calls.jsonl'), '');
  const home = path.join(dir, 'home'); fs.mkdirSync(home);
  const calls = () => fs.readFileSync(path.join(dir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const write = (n, v) => fs.writeFileSync(path.join(dir, n), v);
  const make = (o = {}) => createClaudePlugins({ exe: () => ({ cmd: process.execPath, pre: [path.join(dir, 'claude.mjs')] }), home, ...o });
  return { dir, home, calls, write, make, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('state parses the list; counts, synced flag, marketplaces, fetchedAt', async () => {
  const t = setup();
  try {
    const s = await t.make().state();
    assert.equal(s.available, true);
    assert.deepEqual(s.counts, { installed: 2, available: 4 });
    assert.equal(s.installed[0].name, 'frontend-design'); assert.equal(s.installed[0].marketplace, 'claude-plugins-official');
    assert.equal(s.installed[1].synced, true); assert.equal(s.installed[0].synced, false);
    assert.equal(s.marketplaces[0].repo, 'anthropics/claude-plugins-official');
    assert.ok(s.fetchedAt);
  } finally { t.done(); }
});

test('no Claude Code: available false, empty lists, nothing spawned', async () => {
  const api = claudePluginMethods({ plugins: createClaudePlugins({ exe: () => { throw new Error('nope'); }, home: os.tmpdir() }) });
  const s = await api['claudePlugins.state']();
  assert.equal(s.available, false); assert.deepEqual(s.installed, []); assert.equal(s.counts.available, 0);
  assert.deepEqual(await api['claudePlugins.search']({ query: 'x' }), { items: [], total: 0 });
  assert.equal((await api['claudePlugins.install']({ id: 'a@b' })).ok, false);
});

test('search: ranking, marketplace filter, paging, limit clamp, installed flag, sourceUrl', async () => {
  const t = setup();
  try {
    const p = t.make();
    const r = await p.search({ query: 'FRONTEND' });
    assert.equal(r.total, 2);
    assert.deepEqual(r.items.map((i) => i.id), ['frontend-design@claude-plugins-official', 'alpha@dir']); // name match before description match
    assert.equal(r.items[0].installed, true); assert.equal(r.items[1].installed, false);
    assert.equal(r.items[0].sourceUrl, 'https://github.com/x/y.git');
    const all = await p.search({});
    assert.deepEqual(all.items.map((i) => i.id), ['alpha@dir', 'frontend-design@claude-plugins-official', 'gamma@dir', 'beta@dir']);
    assert.equal(all.items.find((i) => i.name === 'alpha').sourceUrl, null); // not http(s)
    assert.equal(all.items.find((i) => i.name === 'beta').sourceUrl, null);
    assert.equal(all.items.find((i) => i.name === 'gamma').sourceUrl, null);
    assert.equal((await p.search({ marketplace: 'dir' })).total, 3);
    const page = await p.search({ offset: 1, limit: 2 });
    assert.deepEqual(page.items.map((i) => i.name), ['frontend-design', 'gamma']); assert.equal(page.total, 4);
    assert.equal((await p.search({ limit: 0 })).items.length, 1);
    assert.equal((await p.search({ limit: 9999 })).items.length, 4);
  } finally { t.done(); }
});

test('list is cached, shared while in flight, and dropped after a write', async () => {
  const t = setup();
  try {
    const p = t.make();
    t.write('delay', '150');
    await Promise.all([p.state(), p.search({}), p.state()]);
    const lists = () => t.calls().filter((c) => c.args[1] === 'list').length;
    assert.equal(lists(), 1);
    await p.search({});
    assert.equal(lists(), 1);
    t.write('delay', '0');
    assert.deepEqual(await p.setEnabled('frontend-design@claude-plugins-official', false), { ok: true });
    assert.equal(lists(), 2); // the write re-reads the list to find plugins installed elsewhere
    await p.search({});
    assert.equal(lists(), 3);
    await p.refresh();
    assert.equal(lists(), 4);
  } finally { t.done(); }
});

test('cache expires after its time', async () => {
  const t = setup();
  try {
    let clock = 0;
    const p = t.make({ now: () => clock });
    await p.search({}); clock = 9 * 60_000; await p.search({});
    assert.equal(t.calls().filter((c) => c.args[1] === 'list').length, 1);
    clock = 11 * 60_000; await p.search({});
    assert.equal(t.calls().filter((c) => c.args[1] === 'list').length, 2);
  } finally { t.done(); }
});

test('marketplaces are cached with the list: state twice spawns the CLI once for each', async () => {
  const t = setup();
  try {
    const p = t.make();
    await p.state(); await p.state();
    assert.equal(t.calls().filter((c) => c.args[1] === 'marketplace').length, 1);
    assert.equal(t.calls().filter((c) => c.args[1] === 'list').length, 1);
  } finally { t.done(); }
});

test('run spawns the { cmd, pre } shape the resolved binary has', async () => {
  const t = setup();
  try {
    const p = t.make();
    assert.equal((await p.state()).counts.installed, 2);
    assert.deepEqual(t.calls()[0].args.slice(0, 2), ['plugin', 'list']);
  } finally { t.done(); }
});

test('a timeout resolves even when the process never reports its end', async () => {
  const t = setup();
  try {
    const api = claudePluginMethods({ plugins: t.make({ longMs: 200, killGraceMs: 300 }) });
    await api['claudePlugins.state']();
    t.write('delay', '30000');
    const started = Date.now();
    assert.equal((await api['claudePlugins.install']({ id: 'alpha@dir' })).code, 'timeout');
    assert.ok(Date.now() - started < 200 + 300 + 1500);
  } finally { t.done(); }
});

test('a shown command without a hash inside it is not offered for confirmation', async () => {
  const t = setup();
  try {
    const api = claudePluginMethods({ plugins: t.make() });
    t.write('mode', 'noshahash');
    const r = await api['claudePlugins.install']({ id: 'alpha@dir' });
    assert.equal(r.ok, false); assert.equal(r.code, 'confirmUnreadable'); assert.equal(r.needsConfirm, undefined);
  } finally { t.done(); }
});

test('a failed read keeps the shape and carries the error', async () => {
  const t = setup();
  try {
    t.write('list.json', 'not json');
    const api = claudePluginMethods({ plugins: t.make() });
    const s = await api['claudePlugins.state']();
    assert.equal(s.available, true); assert.ok(s.error); assert.deepEqual(s.installed, []);
    const q = await api['claudePlugins.search']({});
    assert.deepEqual([q.items, q.total, Boolean(q.error)], [[], 0, true]);
    assert.ok((await api['claudePlugins.refresh']()).error);
  } finally { t.done(); }
});

test('uninstall finds a plugin installed from a terminal after the list was cached', async () => {
  const t = setup();
  try {
    const p = t.make();
    await p.state();
    t.write('list.json', JSON.stringify({ ...LIST, installed: [...LIST.installed, { id: 'late@dir', scope: 'user' }] }));
    assert.deepEqual(await p.uninstall('late@dir'), { ok: true });
  } finally { t.done(); }
});

test('write operations run one at a time', async () => {
  const t = setup();
  try {
    const p = t.make();
    await p.search({});
    t.write('delay', '250');
    const started = Date.now();
    const results = await Promise.all([p.install('a@dir'), p.install('b@dir'), p.install('c@dir')]);
    assert.ok(results.every((r) => r.ok));
    const at = t.calls().filter((c) => c.args[1] === 'install').map((c) => c.at);
    assert.equal(at.length, 3);
    assert.ok(at[1] - at[0] >= 200 && at[2] - at[1] >= 200, `overlapping runs: ${at}`);
    assert.ok(Date.now() - started >= 700);
  } finally { t.done(); }
});

test('ids and hashes are validated before anything is spawned', async () => {
  const t = setup();
  try {
    const api = claudePluginMethods({ plugins: t.make() });
    for (const id of ['--foo', 'a b', 'x;rm', '-s', '', 'a@b@c', 'a\n', null, 5, 'a'.repeat(200)]) {
      for (const m of ['install', 'uninstall', 'update', 'details']) {
        const r = await api[`claudePlugins.${m}`]({ id });
        assert.equal(r.ok, false, `${m} ${id}`); assert.equal(r.code, 'invalid');
      }
      assert.equal((await api['claudePlugins.setEnabled']({ id, enabled: true })).code, 'invalid');
    }
    for (const sha of ['xyz', 'A'.repeat(64), 'a'.repeat(63), '--yes']) assert.equal((await api['claudePlugins.install']({ id: 'a@b', acceptCommand: sha })).code, 'invalid');
    assert.equal(t.calls().length, 0);
  } finally { t.done(); }
});

test('install: -s user, no -y; failure JSON; needsConfirm then acceptCommand forwarded', async () => {
  const t = setup();
  try {
    const api = claudePluginMethods({ plugins: t.make() });
    assert.deepEqual(await api['claudePlugins.install']({ id: 'alpha@dir' }), { ok: true });
    const args = t.calls().find((c) => c.args[1] === 'install').args;
    assert.deepEqual(args, ['plugin', 'install', 'alpha@dir', '--json', '-s', 'user']);
    t.write('mode', 'fail');
    const bad = await api['claudePlugins.install']({ id: 'nope@dir' });
    assert.deepEqual(bad, { ok: false, error: 'Plugin not found', code: 'not_found' });
    t.write('mode', 'shown');
    const ask = await api['claudePlugins.install']({ id: 'alpha@dir' });
    assert.equal(ask.ok, false); assert.deepEqual(ask.needsConfirm, { command: JSON.stringify({ command: 'npx evil --run', sha256: 'a'.repeat(64) }, null, 2), sha256: 'a'.repeat(64) });
    const sha = 'a'.repeat(64);
    assert.deepEqual(await api['claudePlugins.install']({ id: 'alpha@dir', acceptCommand: sha }), { ok: true });
    const last = t.calls().at(-1).args;
    assert.deepEqual(last.slice(-2), ['--accept-command', sha]);
    assert.ok(t.calls().every((c) => !c.args.includes('-y') && !c.args.includes('--yes')));
  } finally { t.done(); }
});

test('uninstall: synced refused without spawning the write; unknown id; normal one works', async () => {
  const t = setup();
  try {
    const api = claudePluginMethods({ plugins: t.make() });
    const s = await api['claudePlugins.uninstall']({ id: 'cloud-thing@claude.ai' });
    assert.equal(s.ok, false); assert.equal(s.code, 'synced');
    assert.equal((await api['claudePlugins.uninstall']({ id: 'ghost@dir' })).code, 'notInstalled');
    assert.equal(t.calls().filter((c) => c.args[1] === 'uninstall').length, 0);
    assert.deepEqual(await api['claudePlugins.uninstall']({ id: 'frontend-design@claude-plugins-official' }), { ok: true });
    assert.ok(t.calls().some((c) => c.args[1] === 'uninstall'));
    // a synced plugin can still be switched
    assert.deepEqual(await api['claudePlugins.setEnabled']({ id: 'cloud-thing@claude.ai', enabled: false }), { ok: true });
    assert.equal(t.calls().find((c) => c.args[1] === 'disable').args[2], 'cloud-thing@claude.ai');
    assert.deepEqual(await api['claudePlugins.update']({ id: 'frontend-design@claude-plugins-official' }), { ok: true });
  } finally { t.done(); }
});

test('a write that outlives its timeout is killed and reports timeout', async () => {
  const t = setup();
  try {
    const api = claudePluginMethods({ plugins: t.make({ longMs: 300 }) });
    await api['claudePlugins.state']();
    t.write('delay', '5000');
    const started = Date.now();
    const r = await api['claudePlugins.install']({ id: 'alpha@dir' });
    assert.equal(r.code, 'timeout');
    assert.ok(Date.now() - started < 4000);
  } finally { t.done(); }
});

test('details parsing, including ~2.7k tokens', async () => {
  assert.equal(parseTokens('~80 tok   added to every session'), 80);
  assert.equal(parseTokens('~2.7k tok'), 2700);
  const text = 'Component inventory\n  Skills (2)  frontend-design, other\n  Agents (0)\n  Hooks (1)  pre\n  MCP servers (0)\n  LSP servers (0)\nProjected token cost\n  Always-on:   ~2.7k tok   added to every session\n';
  const d = parseDetails(text);
  assert.deepEqual(d.skills, { count: 2, names: ['frontend-design', 'other'] });
  assert.deepEqual(d.agents, { count: 0, names: [] });
  assert.equal(d.hooks.count, 1); assert.equal(d.alwaysOnTokens, 2700);
  assert.equal(parseDetails('').alwaysOnTokens, null);
  const t = setup();
  try {
    t.write('details.txt', text);
    const api = claudePluginMethods({ plugins: t.make() });
    const r = await api['claudePlugins.details']({ id: 'frontend-design@claude-plugins-official' });
    assert.equal(r.ok, true); assert.equal(r.skills.count, 2); assert.equal(r.alwaysOnTokens, 2700);
    assert.equal((await api['claudePlugins.details']({ id: 'ghost@dir' })).code, 'notInstalled');
  } finally { t.done(); }
});

test('user skills: folders with SKILL.md, frontmatter, bad files skipped', async () => {
  const t = setup();
  try {
    const root = path.join(t.home, '.claude', 'skills');
    fs.mkdirSync(path.join(root, 'one'), { recursive: true });
    fs.writeFileSync(path.join(root, 'one', 'SKILL.md'), '---\nname: first-skill\ndescription: "Does a thing"\n---\nbody');
    fs.mkdirSync(path.join(root, 'two'));
    fs.writeFileSync(path.join(root, 'two', 'SKILL.md'), 'no frontmatter');
    fs.mkdirSync(path.join(root, 'empty'));
    fs.writeFileSync(path.join(root, 'loose.txt'), 'x');
    fs.mkdirSync(path.join(root, 'big'));
    fs.writeFileSync(path.join(root, 'big', 'SKILL.md'), `---\nname: big\ndescription: ok\n---\n${'x'.repeat(200_000)}`);
    const outside = path.join(t.dir, 'outside'); fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'SKILL.md'), '---\nname: evil\n---');
    try { fs.symlinkSync(outside, path.join(root, 'link'), 'junction'); } catch { /* no link rights */ }
    const skills = (await t.make().state()).skills;
    assert.deepEqual(skills.map((s) => s.name), ['big', 'first-skill', 'two']);
    assert.equal(skills.find((s) => s.name === 'first-skill').description, 'Does a thing');
    assert.equal(skills.find((s) => s.name === 'two').description, '');
  } finally { t.done(); }
});

test('every claudePlugins method is for this PC only', () => {
  const names = ['state', 'search', 'details', 'install', 'uninstall', 'setEnabled', 'update', 'refresh'];
  const api = claudePluginMethods({ plugins: createClaudePlugins({ exe: () => null, home: os.tmpdir() }) });
  for (const n of names) {
    assert.ok(api[`claudePlugins.${n}`], n);
    assert.equal(METHODS[`claudePlugins.${n}`], 'pc');
    assert.equal(allowed(principalOf(), `claudePlugins.${n}`), true);
    assert.equal(allowed(principalOf({ device: { id: 'm1', kind: 'phone' } }), `claudePlugins.${n}`), false);
  }
});
