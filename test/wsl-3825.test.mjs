// 3.8.25 (groundwork): WSL detection with a fake wsl.exe, path mapping, the one argv that starts a program in a distro,
// the push barrier for a Linux agent, and the guard seeing a distro's /mnt/<drive> as the Windows folder it is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodeWslOutput, parseDistros, detectWsl, uncToLinux, linuxToUnc, mntToWin, winToMnt, normLinux, linuxZone, wslArgv, wslPushEnv, GIT_WRAPPER } from '../src/platform/wsl.mjs';
import { localPath, isOrbData } from '../src/domain/security/guard/roots.mjs';

const utf16 = (text, bom = true) => Buffer.concat([bom ? Buffer.from([0xff, 0xfe]) : Buffer.alloc(0), Buffer.from(text, 'utf16le')]);
const LIST = '  NAME              STATE           VERSION\r\n* Ubuntu            Running         2\r\n  docker-desktop    Stopped         2\r\n  Debian            Stopped         1\r\n';

test('wsl.exe output is read as UTF-16 with or without a BOM, and plain bytes with NULs between letters', () => {
  assert.equal(decodeWslOutput(utf16('hola')), 'hola');
  assert.equal(decodeWslOutput(utf16('hola', false)), 'hola');
  assert.equal(decodeWslOutput(Buffer.from('plain text')), 'plain text');
  assert.equal(decodeWslOutput(Buffer.alloc(0)), '');
});

test('the distro list: names, states and versions; Docker\'s distros are hidden; the header language does not matter', () => {
  const d = parseDistros(LIST);
  assert.deepEqual(d.map((x) => [x.name, x.state, x.version, x.isDefault]), [['Ubuntu', 'Running', 2, true], ['Debian', 'Stopped', 1, false]]);
  assert.deepEqual(parseDistros('  NOMBRE   ESTADO   VERSIÓN\n* Ubuntu-22.04  Stopped  2\n').map((x) => x.name), ['Ubuntu-22.04']);
  assert.deepEqual(parseDistros('El Subsistema de Windows para Linux no está instalado.'), []);
});

test('detection: not installed (stub exits 1 or no wsl.exe), no distros, ready, and not Windows', async () => {
  assert.deepEqual(await detectWsl({ win: true, exec: async () => ({ code: 1, stdout: Buffer.alloc(0) }) }), { available: false, reason: 'not-installed', distros: [] });
  assert.equal((await detectWsl({ win: true, exec: async () => ({ code: null, missing: true }) })).reason, 'not-installed');
  assert.equal((await detectWsl({ win: true, exec: async () => ({ code: 0, stdout: utf16('  NAME  STATE  VERSION\r\n  docker-desktop  Stopped  2\r\n') }) })).reason, 'no-distros');
  const ok = await detectWsl({ win: true, exec: async (file, args) => { assert.equal(file, 'wsl.exe'); assert.deepEqual(args, ['-l', '-v']); return { code: 0, stdout: utf16(LIST) }; } });
  assert.equal(ok.available, true); assert.equal(ok.distros.length, 2);
  assert.equal((await detectWsl({ win: false })).reason, 'unsupported');
  assert.equal((await detectWsl({ win: true, exec: async () => { throw new Error('boom'); } })).available, false, 'never throws');
});

test('paths: UNC of a distro ↔ Linux, a drive ↔ /mnt, and nothing ambiguous is accepted', () => {
  assert.deepEqual(uncToLinux('\\\\wsl.localhost\\Ubuntu\\home\\dan\\app'), { distro: 'Ubuntu', path: '/home/dan/app' });
  assert.deepEqual(uncToLinux('\\\\wsl$\\Ubuntu\\'), { distro: 'Ubuntu', path: '/' });
  assert.equal(uncToLinux('\\\\wsl$\\Ubuntu\\home\\..\\etc'), null);
  assert.equal(uncToLinux('\\\\wsl$\\Ubuntu\\home/dan'), null, 'a mixed separator');
  assert.equal(uncToLinux('\\\\?\\UNC\\wsl$\\Ubuntu\\x'), null);
  assert.equal(uncToLinux('C:\\x'), null);
  assert.equal(linuxToUnc('Ubuntu', '/home/dan'), '\\\\wsl.localhost\\Ubuntu\\home\\dan');
  assert.equal(linuxToUnc('Ubuntu', '/home/../etc'), null);
  assert.equal(mntToWin('/mnt/c/Users/Dan'), 'C:\\Users\\Dan');
  assert.equal(mntToWin('/mnt/c'), 'C:\\');
  assert.equal(mntToWin('/mnt/wsl/x'), null);
  assert.equal(mntToWin('/mnt/c/a/../b'), null);
  assert.equal(winToMnt('C:\\Users\\Dan'), '/mnt/c/Users/Dan');
  assert.equal(winToMnt('C:\\a\\..\\b'), null);
  assert.equal(normLinux('/home/Dan/./x/../y'), '/home/Dan/y', 'case is kept');
  assert.notEqual(normLinux('/home/Dan'), normLinux('/home/dan'));
});

test('zones of a distro: /mnt/<drive> is Windows, the distro\'s Orb folder, a project, or outside', () => {
  const o = { projects: ['/home/dan/app'], orbRoot: '/home/dan/.orb' };
  assert.equal(linuxZone('/mnt/c/Users/Dan', o), 'windows');
  assert.equal(linuxZone('/mnt/c', o), 'windows');
  assert.equal(linuxZone('/home/dan/app/src', o), 'project');
  assert.equal(linuxZone('/home/dan/app/../.orb/x', o), 'orb');
  assert.equal(linuxZone('/home/dan/appx', o), 'outside');
  assert.equal(linuxZone('/home/Dan/app', o), 'outside', 'Linux is case sensitive');
});

test('the argv that starts a program in a distro has no shell: spaces, quotes and ; stay one word', () => {
  const argv = wslArgv({ distro: 'Ubuntu', cwd: '/home/dan/my app', bin: 'claude', args: ['-p', 'say "hi"; rm -rf /'] });
  assert.deepEqual(argv, ['-d', 'Ubuntu', '--cd', '/home/dan/my app', '--exec', 'claude', '-p', 'say "hi"; rm -rf /']);
  assert.deepEqual(wslArgv({ distro: 'Ubuntu', cwd: '/x', bin: 'git', user: 'dan' }).slice(0, 4), ['-d', 'Ubuntu', '-u', 'dan']);
  for (const bad of [{ distro: 'a;b' }, { cwd: 'C:\\x' }, { cwd: '/a\\b' }, { bin: '--help' }, { bin: 'a b' }, { args: ['x\0'] }, { user: 'a b' }]) {
    assert.throws(() => wslArgv({ distro: 'Ubuntu', cwd: '/x', bin: 'git', ...bad }), /bad/);
  }
});

test('the push barrier for a Linux agent: git environment variables and a git that refuses push', () => {
  const env = wslPushEnv(['origin']);
  assert.equal(env.GIT_CONFIG_COUNT, '3');
  assert.equal(env.GIT_CONFIG_KEY_0, 'url.orb-blocked://.pushInsteadOf');
  assert.equal(env.GIT_CONFIG_VALUE_2, 'orb-blocked://blocked');
  assert.match(GIT_WRAPPER, /push\|send-pack/);
  assert.match(GIT_WRAPPER, /-C\|--git-dir/, 'a push after global options is still a push');
  assert.match(GIT_WRAPPER, /send-pack/);
  assert.equal(wslPushEnv(['origin'], { WSLENV: 'FOO/p' }).WSLENV.split(':').includes('GIT_CONFIG_COUNT') && wslPushEnv(['origin'], { WSLENV: 'FOO/p' }).WSLENV.startsWith('FOO/p:'), true, 'the variables cross into the distro through WSLENV');
});

test('the guard reads a distro\'s /mnt/<drive> as the Windows folder, in every spelling of the UNC path', () => {
  assert.equal(localPath('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\Orb\\core\\datos'), 'C:\\Orb\\core\\datos');
  assert.equal(localPath('\\\\wsl$\\Ubuntu\\mnt\\d'), 'D:\\');
  assert.equal(localPath('//wsl.localhost/Ubuntu/mnt/c/Orb'), 'C:\\Orb');
  assert.equal(localPath('\\\\?\\UNC\\wsl.localhost\\Ubuntu\\mnt\\c\\Orb'), 'C:\\Orb');
  assert.equal(localPath('\\\\wsl.localhost\\Ubuntu\\home\\dan'), null, 'the distro\'s own files stay unplaced (the guard asks)');
});

test('a write into Orb\'s core through a distro\'s /mnt/c is Orb data, as it is by its Windows name', { skip: process.platform !== 'win32' }, () => {
  const core = 'C:\\Orb\\core';
  assert.equal(isOrbData('C:\\Orb\\core\\datos', core, 'C:\\proj'), true);
  assert.equal(isOrbData('\\\\wsl.localhost\\Ubuntu\\mnt\\c\\Orb\\core\\datos', core, 'C:\\proj'), true);
  assert.equal(isOrbData('\\\\wsl$\\Ubuntu\\home\\dan\\app', core, 'C:\\proj'), false, 'a distro\'s own file is not Orb data');
});

test('wsl.status answers for the window without launching anything, and is the owner\'s PC only', async () => {
  const { wslMethods } = await import('../src/engine/api/wsl.mjs');
  const { METHODS } = await import('../src/domain/security/permissions.mjs');
  assert.equal(METHODS['wsl.status'], 'pc');
  const out = await wslMethods()['wsl.status']({ force: true });
  assert.equal(out.launch, false, 'the launch path is closed until tried on a real distro');
  assert.equal(typeof out.label, 'string'); assert.ok(out.label.length > 0);
  if (!out.available) assert.match(out.label, /WSL/);
});

test('every odd spelling of a distro\'s path to a Windows drive is closed or placed exactly, never read as something else', () => {
  for (const odd of ['\\\\wsl$\\Ubuntu\\mnt\\x\\..\\c\\Orb\\core', '\\\\wsl$\\Ubuntu\\mnt.\\c\\Orb\\core', '\\\\wsl$\\Ubuntu\\mnt\\c.\\Orb', '\\\\wsl$\\Ubuntu\\mnt\\\\c\\Orb\\core',
    '\\\\wsl$\\Ubuntu\\.\\mnt\\c\\Orb', '\\\\wsl$\\Ubuntu\\home\\..\\mnt\\c\\Orb\\core', '\\\\?\\UNC\\wsl$\\Ubuntu\\mnt\\d\\..\\c\\Orb\\core', '\\\\wsl$\\Ubuntu\\mnt\\c\\..\\..\\x']) {
    assert.equal(localPath(odd), false, odd);
  }
  assert.equal(uncToLinux('\\\\wsl$\\Ubuntu\\home\\u\\.orb.\\db'), null);
});

test('the git wrapper refuses push, send-pack, aliases of push and -c alias, and runs the real git for the rest', { skip: process.platform === 'win32' ? false : false }, async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  let sh; try { sh = execFileSync(process.platform === 'win32' ? 'where.exe' : 'which', ['sh'], { encoding: 'utf8' }).split(/\r?\n/)[0].trim(); } catch { return; }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-wsl-')); const file = path.join(dir, 'git');
  try {
    // the wrapper looks for the real git in /usr/bin etc.; a stand-in that only echoes is enough here
    fs.writeFileSync(file, GIT_WRAPPER.replace('for d in /usr/local/bin /usr/bin /bin; do', `for d in ${dir.replace(/\\/g, '/')}/real; do`));
    fs.mkdirSync(path.join(dir, 'real')); fs.writeFileSync(path.join(dir, 'real', 'git'), '#!/bin/sh\nif [ "$1" = config ]; then [ "$3" = alias.p ] && echo push; [ "$3" = alias.ok ] && echo status; exit 0; fi\necho real:"$@"\n', { mode: 0o755 });
    const run = (...a) => { try { return { code: 0, out: execFileSync(sh, [file, ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }) }; } catch (e) { return { code: e.status }; } };
    for (const bad of [['push'], ['-C', 'x', 'push'], ['--git-dir=x', 'push'], ['send-pack', 'u'], ['-c', 'alias.p=push', 'p'], ['p'], ['-c', 'x.y=1', 'push'], ['-C', 'd', '-c', 'alias.q=push', 'q']]) assert.notEqual(run(...bad).code, 0, bad.join(' '));
    assert.match(run('status').out, /real:status/);
    assert.match(run('ok').out, /real:ok/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
