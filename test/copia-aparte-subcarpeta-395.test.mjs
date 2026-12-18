// 3.9.5: chat copies for a project that lives in a subfolder of its repository, a join after a resolution the copy did not
// really merge, and git status read with -z.
import { tempHome, until } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP } from '../src/domain/security/permissions.mjs';
import { git } from '../src/platform/git.mjs';
import { ChatWorktrees, porcelainZ } from '../src/engine/chat-worktrees.mjs';
import { ChatCopy } from '../src/engine/chat-copy.mjs';

let t; let board; let api; let sessions; let scheduler; let chatTrees; let copy; let sent; let counter = 0; let abortMerge = false;
const call = (method, params = {}) => api.call(method, params, DESKTOP);
const g = (dir, ...a) => git(dir, ...a).stdout.trim();
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8').split(String.fromCharCode(13)).join('');
function writeBumped(file, text) {
  const before = fs.existsSync(file) ? fs.statSync(file).mtimeMs : 0;
  fs.writeFileSync(file, text);
  const at = new Date(Math.max(Date.now(), before + 2000));
  fs.utimesSync(file, at, at);
}

before(() => {
  t = tempHome(); board = new Board();
  const emit = () => {};
  const orchestrator = new Orchestrator(board, { emit });
  sessions = new Sessions(board, { emit });
  scheduler = new Scheduler(board, sessions, { orchestrator, emit });
  api = buildApi({ board, sessions, orchestrator, scheduler, emit, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
  chatTrees = new ChatWorktrees({ board, sessions });
  copy = new ChatCopy({ board, sessions, chatTrees, hold: (n) => scheduler.hold(n), held: (n) => scheduler.held(n), claudeDir: () => path.join(t.base, 'claude-config') });
  sessions.onTurnEnd = (id) => { copy.afterTurn(id, () => {}).catch(() => {}); };
  sent = [];
  sessions.getLive = (s) => ({ lastUsed: Date.now(), logFile: null, live: { caps: {}, close() {}, isClosed: () => false, async send({ text }) {
    sent.push({ id: s.id, text, cwd: s.cwd });
    for (const w of text.matchAll(/write (\S+)=(\S+)/g)) { fs.mkdirSync(path.dirname(path.join(s.cwd, w[1])), { recursive: true }); writeBumped(path.join(s.cwd, w[1]), `${w[2]}\n`); }
    // asked to resolve a conflict: a misbehaving agent aborts the merge instead
    if (/Hay archivos que cambiaron a la vez/.test(text) && abortMerge) git(s.cwd, 'merge', '--abort');
    return { final: 'ok', text: 'ok', isError: false, usage: {} };
  } } });
});
after(() => { try { sessions.stopAll(); board.db.close(); } catch { /* closed */ } t.cleanup(); });

// The repository is `repoN`; the project is its `sub` folder.
function mkSub(files = {}) {
  const name = `sub${++counter}`; const repo = path.join(t.home, 'web', `repo${counter}`); const dir = path.join(repo, 'sub');
  fs.mkdirSync(dir, { recursive: true }); git(repo, 'init', '-q', '-b', 'main');
  const all = { 'root.txt': 'root\n', 'sub/a.txt': 'one\n', 'sub/u.txt': 'user\n', 'sub/.gitignore': 'node_modules/\n', ...files };
  for (const [f, c] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true }); fs.writeFileSync(path.join(repo, f), c); }
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'first');
  board.addProject({ name, path: dir }, 'usuario', { fromUser: true });
  return { name, dir, repo };
}
const mkChat = (project) => call('sessions.create', { agent: 'claude', project: project.name, permission: 'editar', title: 'x' });
async function turn(id, text) {
  const had = sent.length;
  await call('sessions.send', { id, text });
  await until(() => sent.length > had, 'arranca');
  await until(() => sessions.get(id).status === 'idle' && !sessions.running.has(id), 'turno');
}
const move = async (id) => { const p = await copy.preview(id); assert.equal(p.ok, true, p.message); return copy.toCopy(id, { fingerprint: p.fingerprint, ack: true, ...(p.mixedTotal ? { mixed: 'leave' } : {}) }); };

test('a project in a subfolder: joining and undoing use the repository root, never sub/sub', async () => {
  const p = mkSub(); const s = await mkChat(p);
  await move(s.id);
  const info = chatTrees.info(s.id);
  assert.equal(path.resolve(info.repo).toLowerCase(), path.resolve(p.repo).toLowerCase(), 'the record holds the repository root');
  await turn(s.id, 'write a.txt=two write new.txt=fresh');
  const out = await copy.merge(s.id);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(read(p.dir, 'a.txt'), 'two\n'); assert.equal(read(p.dir, 'new.txt'), 'fresh\n');
  assert.ok(!fs.existsSync(path.join(p.dir, 'sub')), 'nothing written in sub/sub');
  const undone = await copy.undoMerge(s.id);
  assert.equal(undone.ok, true);
  assert.equal(read(p.dir, 'a.txt'), 'one\n'); assert.ok(!fs.existsSync(path.join(p.dir, 'new.txt')));
});

test('a record saved with the project folder as repository is normalised to the root', async () => {
  const p = mkSub(); const s = await mkChat(p);
  await move(s.id);
  const info = chatTrees.info(s.id);
  board.settingJson(`chatwt:${s.id}`, { ...info, repo: p.dir });
  const repo = await chatTrees.repoOf(s.id, chatTrees.info(s.id));
  assert.equal(path.resolve(repo).toLowerCase(), path.resolve(p.repo).toLowerCase());
  assert.equal(path.resolve(chatTrees.info(s.id).repo).toLowerCase(), path.resolve(p.repo).toLowerCase());
});

test('an agent that aborts the merge it was asked to resolve never makes the join revert the folder', async () => {
  const p = mkSub({ 'sub/o.txt': 'other\n' }); const s = await mkChat(p);
  await move(s.id);
  await turn(s.id, 'write a.txt=chat-version');
  fs.writeFileSync(path.join(p.dir, 'a.txt'), 'user-version\n');
  fs.writeFileSync(path.join(p.dir, 'o.txt'), 'edited meanwhile in the folder\n');
  abortMerge = true;
  try {
    await copy.resolve(s.id);
    await until(() => sent.some((x) => /Hay archivos que cambiaron a la vez/.test(x.text)) && !sessions.running.has(s.id), 'el agente');
    await new Promise((r) => setTimeout(r, 1500));
  } finally { abortMerge = false; }
  assert.equal(read(p.dir, 'o.txt'), 'edited meanwhile in the folder\n', 'the folder keeps the user’s edit');
  assert.equal(read(p.dir, 'a.txt'), 'user-version\n');
  assert.equal(copy.where(s.id), 'copy', 'the conflict is reported again instead of joining');
});

test('git status of a copy is read with -z: accented names are not quoted and attachments are ignored in a subfolder', async () => {
  const p = mkSub(); const s = await mkChat(p);
  await move(s.id);
  const info = chatTrees.info(s.id);
  fs.writeFileSync(path.join(info.path, 'día.txt'), 'x\n');
  fs.mkdirSync(path.join(info.path, 'sub', 'diseño', 'node_modules'), { recursive: true });
  fs.writeFileSync(path.join(info.path, 'sub', 'diseño', 'node_modules', 'x.js'), 'x\n');
  fs.mkdirSync(path.join(info.path, 'sub', '.orb-adjuntos'), { recursive: true });
  fs.writeFileSync(path.join(info.path, 'sub', '.orb-adjuntos', 'img.png'), 'x\n');
  const st = await chatTrees.status(s.id);
  assert.deepEqual(st.dirty, ['día.txt']);
  assert.ok(st.regenerable >= 1, 'node_modules under an accented folder is regenerable');
});

test('porcelainZ skips the origin path of a rename', () => {
  assert.deepEqual(porcelainZ('R  new.txt\0old.txt\0?? día.txt\0'), [{ xy: 'R ', path: 'new.txt' }, { xy: '??', path: 'día.txt' }]);
});
