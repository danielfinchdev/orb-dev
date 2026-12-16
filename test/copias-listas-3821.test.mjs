// 3.8.21: copias listas para usar. Repo temporal: el .env ignorado se copia, el setup se ejecuta, la guardia manda,
// los patrones peligrosos se rechazan y cada vista previa tiene su puerto.
import { tempHome } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { Board } from '../src/domain/tasks/board.mjs';
import { git } from '../src/platform/git.mjs';
import { ChatWorktrees } from '../src/engine/chat-worktrees.mjs';
import { readyCopy, saveSettings, readSettings, patternProblem, verdicts, approveCommand, permit, startPreview, stopCopy, forgetCopy, stateOf, retrySetup, suggestSettings, copyFiles } from '../src/engine/copy-ready.mjs';
import { METHODS } from '../src/domain/security/permissions.mjs';

let t; let board; let repo; let project; let n = 0;
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const allow = () => ({ decision: 'allow' });
const ask = () => ({ decision: 'ask', reason: 'test' });

before(() => {
  t = tempHome(); board = new Board();
  repo = path.join(t.home, 'web', 'listas'); fs.mkdirSync(path.join(repo, 'config'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\nconfig/local.json\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'first');
  fs.writeFileSync(path.join(repo, '.env'), 'KEY=1\n');
  fs.writeFileSync(path.join(repo, 'config', 'local.json'), '{}');
  fs.writeFileSync(path.join(repo, 'notignored.txt'), 'x');
  board.addProject({ name: 'listas', path: repo }, 'usuario', { fromUser: true });
  project = board.project('listas');
});
after(() => { try { board.db.close(); } catch { /* closed */ } t.cleanup(); });

// a separate copy of the repo, made as Orb makes it for a chat
const makeCopy = () => {
  const wt = new ChatWorktrees({ board, sessions: { get: () => null }, log: () => {} });
  const id = `c${++n}x${n}`;
  return { wt, id, ...wt.create({ id, project }) };
};
const plainCopy = () => { const dir = path.join(t.home, `plain${++n}`); git(repo, 'worktree', 'add', '-q', '-b', `plain${n}`, dir); return dir; };

test('an ignored .env is copied into a new chat copy, and a file git does not ignore is not', async () => {
  saveSettings(board, 'listas', { copyFiles: ['.env', 'config/local.json', 'notignored.txt'] });
  const { cwd } = makeCopy();
  assert.equal(fs.readFileSync(path.join(cwd, '.env'), 'utf8'), 'KEY=1\n');
  assert.ok(fs.existsSync(path.join(cwd, 'config', 'local.json')));
  assert.ok(!fs.existsSync(path.join(cwd, 'notignored.txt')), 'only what git ignores is copied');
  assert.equal(stateOf(cwd).status, 'ready');
});

test('a copy made ready is not prepared twice', () => {
  const dir = plainCopy();
  saveSettings(board, 'listas', { copyFiles: ['.env'] });
  assert.deepEqual(readyCopy({ board, project, copyPath: dir }).files, ['.env']);
  fs.rmSync(path.join(dir, '.env'));
  assert.deepEqual(readyCopy({ board, project, copyPath: dir }).files, []);
  assert.ok(!fs.existsSync(path.join(dir, '.env')));
});

test('patterns that leave the project, reach core or .git are refused, and never saved', () => {
  for (const bad of ['../x/.env', 'a/../../.env', '/etc/passwd', 'C:/Windows/win.ini', 'core/secrets.json', 'sub/core/x', '.git/config', 'src/*/x.env', '~/.ssh/id_rsa', '..']) {
    assert.ok(patternProblem(bad), `${bad} must be refused`);
    assert.throws(() => saveSettings(board, 'listas', { copyFiles: [bad] }), /./);
  }
  assert.equal(patternProblem('.env.local'), null);
  assert.equal(patternProblem('config/*.local.json'), null);
});

test('a link in the project that points outside is not followed', { skip: process.platform === 'win32' }, () => {
  const outside = path.join(t.home, 'outside.env'); fs.writeFileSync(outside, 'S=1');
  fs.symlinkSync(outside, path.join(repo, 'link.env')); fs.appendFileSync(path.join(repo, '.gitignore'), 'link.env\n');
  const dir = plainCopy();
  const r = copyFiles(repo, dir, ['link.env']);
  assert.deepEqual(r.copied, {});
  assert.ok(!fs.existsSync(path.join(dir, 'link.env')));
});

test('the setup command runs in the copy when the guard lets it through', async () => {
  const dir = plainCopy();
  saveSettings(board, 'listas', { setup: ['node -e "require(\'fs\').writeFileSync(\'made.txt\',\'ok\')"'] });
  const r = readyCopy({ board, project, copyPath: dir, guard: allow });
  assert.equal(stateOf(dir).status, 'preparing');
  await r.done;
  assert.equal(fs.readFileSync(path.join(dir, 'made.txt'), 'utf8'), 'ok');
  assert.equal(stateOf(dir).status, 'ready');
});

test('a command the guard denies is not run, and the copy stays usable', async () => {
  const dir = plainCopy();
  saveSettings(board, 'listas', { setup: ['sudo node -e "require(\'fs\').writeFileSync(\'bad.txt\',\'x\')"'] });
  await readyCopy({ board, project, copyPath: dir }).done; // the real guard
  assert.ok(!fs.existsSync(path.join(dir, 'bad.txt')));
  assert.equal(stateOf(dir).status, 'failed');
  assert.ok(fs.existsSync(path.join(dir, 'a.txt')));
});

test('a command the guard asks about waits for the owner; once approved it runs, and a changed command asks again', async () => {
  const cmd = 'node -e "require(\'fs\').writeFileSync(\'asked.txt\',\'ok\')"';
  saveSettings(board, 'listas', { setup: [cmd] });
  const dir = plainCopy();
  await readyCopy({ board, project, copyPath: dir, guard: ask }).done;
  assert.equal(stateOf(dir).status, 'approval');
  assert.ok(!fs.existsSync(path.join(dir, 'asked.txt')));
  assert.equal(verdicts(board, project, ask).setup[0].state, 'ask');
  approveCommand(board, project, cmd, ask);
  assert.equal(verdicts(board, project, ask).setup[0].state, 'ok');
  await retrySetup({ board, project, copyPath: dir, guard: ask });
  assert.equal(fs.readFileSync(path.join(dir, 'asked.txt'), 'utf8'), 'ok');
  const changed = `${cmd} `.replace('ok', 'ok2');
  assert.equal(permit(board, project, changed, dir, ask).run, false, 'another text is another command');
  assert.throws(() => approveCommand(board, project, 'not in the settings', ask), /./);
  assert.throws(() => approveCommand(board, project, cmd, () => ({ decision: 'deny', reason: 'no' })), /./, 'a denied command cannot be approved');
});

test('a failing setup is reported and the copy keeps working; a timeout stops the command', async () => {
  const dir = plainCopy();
  saveSettings(board, 'listas', { setup: ['node -e "process.exit(3)"'] });
  await readyCopy({ board, project, copyPath: dir, guard: allow }).done;
  assert.equal(stateOf(dir).status, 'failed');
  assert.match(stateOf(dir).message, /3/);
  const slow = plainCopy();
  saveSettings(board, 'listas', { setup: ['node -e "setTimeout(()=>{},60000)"'] });
  await readyCopy({ board, project, copyPath: slow, guard: allow, timeoutMs: 700 }).done;
  assert.equal(stateOf(slow).status, 'failed');
  assert.match(stateOf(slow).message, /minutos|minutes/);
});

test('two previews get different ports and each answers; stopping the copy stops only its own', async () => {
  saveSettings(board, 'listas', { preview: { command: 'node -e "require(\'net\').createServer(()=>{}).listen($PORT,\'127.0.0.1\');setInterval(()=>{},1000)"', path: '/x' } });
  const a = plainCopy(); const b = plainCopy();
  const [pa, pb] = [await startPreview({ board, project, copyPath: a, guard: allow }), await startPreview({ board, project, copyPath: b, guard: allow })];
  assert.notEqual(pa.port, pb.port);
  assert.match(pa.url, /^http:\/\/localhost:\d+\/x$/);
  assert.equal((await startPreview({ board, project, copyPath: a, guard: allow })).port, pa.port, 'asked again it is the same one');
  stopCopy(a);
  await new Promise((res) => setTimeout(res, 800));
  const up = (port) => new Promise((res) => { const c = net.connect({ port, host: '127.0.0.1' }); c.on('connect', () => { c.destroy(); res(true); }); c.on('error', () => res(false)); });
  assert.equal(await up(pa.port), false);
  assert.equal(await up(pb.port), true);
  stopCopy(b);
  forgetCopy(board, a);
});

test('publishing commands are never run, even when the guard only asks and the owner approves', async () => {
  saveSettings(board, 'listas', { setup: ['git push origin main', 'npm publish'] });
  for (const c of ['git push origin main', 'npm publish']) {
    assert.equal(permit(board, project, c, repo, ask).run, false);
    assert.throws(() => approveCommand(board, project, c, ask), /./);
  }
  const dir = plainCopy();
  await readyCopy({ board, project, copyPath: dir }).done; // the real guard
  assert.equal(stateOf(dir).status, 'failed');
});

test('a preview command the guard denies does not start', async () => {
  saveSettings(board, 'listas', { preview: { command: 'sudo node server.js --port $PORT', path: '/' } });
  await assert.rejects(startPreview({ board, project, copyPath: plainCopy() }), /./);
});

test('the proposal reads the project, saves nothing, and the window methods are the owner\'s', () => {
  fs.writeFileSync(path.join(repo, 'package-lock.json'), '{}');
  const s = suggestSettings(repo);
  assert.deepEqual(s.setup, ['npm ci']); assert.deepEqual(s.copyFiles, ['.env']);
  saveSettings(board, 'listas', {});
  assert.deepEqual(readSettings(board, 'listas'), { copyFiles: [], setup: [], preview: { command: '', path: '/' } });
  for (const m of ['projects.copySettings', 'projects.setCopySettings', 'projects.copySuggest', 'projects.copyApprove', 'copies.state', 'copies.preview', 'copies.stopPreview', 'copies.retry']) assert.equal(METHODS[m], 'pc', m);
});
