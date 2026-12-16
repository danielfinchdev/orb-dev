// 3.8.23: «Volver a antes de este mensaje» (rewind of the files only, with a binding preview) and the per-chat photo limit.
import { tempHome, until } from './helpers.mjs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Board } from '../src/domain/tasks/board.mjs';
import { Sessions } from '../src/engine/sessions.mjs';
import { Orchestrator } from '../src/engine/orchestrator.mjs';
import { Scheduler } from '../src/engine/scheduler/index.mjs';
import { buildApi } from '../src/engine/api/index.mjs';
import { DESKTOP, METHODS } from '../src/domain/security/permissions.mjs';
import { git } from '../src/platform/git.mjs';
import { snapshotCommit, snapshotCommitAsync, undoCheckpoint } from '../src/domain/tasks/checkpoints.mjs';
import { snapshotBeforeTurn, snapshotAfterTurn } from '../src/domain/conversations/turns.mjs';
import { rewindFiles, undoRewindFiles } from '../src/domain/conversations/rewind.mjs';
import { pruneBefore } from '../src/domain/conversations/turns.mjs';

let t; let board; let api; let sessions; let repo; let sent; let release;
const call = (method, params = {}) => api.call(method, params, DESKTOP);
const g = (cwd, ...a) => git(cwd, ...a).stdout.trim();
const ident = ['-c', 'user.name=t', '-c', 'user.email=t@t'];
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

before(() => {
  t = tempHome(); board = new Board();
  const emit = () => {};
  const orchestrator = new Orchestrator(board, { emit });
  sessions = new Sessions(board, { emit });
  const scheduler = new Scheduler(board, sessions, { orchestrator, emit });
  api = buildApi({ board, sessions, orchestrator, scheduler, emit, log: () => {}, version: 'test', remoteRef: { current: null, link: null } });
  repo = path.join(t.home, 'web', 'rebob'); fs.mkdirSync(repo, { recursive: true });
  git(repo, 'init', '-q', '-b', 'main'); fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n'); fs.writeFileSync(path.join(repo, 'gone.txt'), 'keep me\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'ignored.log\n');
  git(repo, 'add', '-A'); git(repo, ...ident, 'commit', '-q', '-m', 'first');
  board.addProject({ name: 'rebob', path: repo }, 'usuario', { fromUser: true });
  sent = [];
  // the simulated agent writes in the chat's own folder: «write f=x», «del f» and «hold» (a turn that stays running)
  sessions.getLive = (s) => ({ lastUsed: Date.now(), logFile: null, live: { caps: {}, close() {}, isClosed: () => false, async send({ text }) {
    sent.push(`${s.id}:${text}`);
    // the last command is the user's: an edited turn carries the earlier ones in its summary
    const w = [...text.matchAll(/write (\S+)=(\S+)/g)].at(-1); if (w) { fs.mkdirSync(path.dirname(path.join(s.cwd, w[1])), { recursive: true }); fs.writeFileSync(path.join(s.cwd, w[1]), `${w[2]}\n`); }
    const d = /del (\S+)/.exec(text); if (d) fs.rmSync(path.join(s.cwd, d[1]), { force: true });
    if (/hold/.test(text)) await new Promise((r) => { release = r; });
    return { final: 'ok', text: 'ok', isError: false, usage: {} };
  } } });
});
after(() => { try { sessions.stopAll(); board.db.close(); } catch { /* closed */ } t.cleanup(); });

const items = (id) => board.all('SELECT * FROM session_items WHERE session_id = ? ORDER BY id', id);
const userItems = (id) => items(id).filter((i) => i.role === 'user');
const users = (id) => userItems(id).map((i) => i.body);
const idle = (id) => until(() => sessions.get(id).status === 'idle' && !sessions.running.has(id), 'turno');
const photos = (id) => g(sessions.get(id).cwd, 'for-each-ref', '--format=%(refname)', `refs/orb/turnos/${id}/`).split('\n').filter((r) => !r.includes('/antes/') && !r.includes('/pre/') && /\/\d+$/.test(r)).length;
// a turn and its closing photo
async function turn(id, text) {
  const had = sent.length; const photosBefore = photos(id);
  await call('sessions.send', { id, text });
  await until(() => sent.length > had, 'arranca'); await idle(id);
  await until(() => photos(id) === photosBefore + (photosBefore ? 1 : 2), 'foto'); // the first turn also leaves the baseline
}
const create = (cwd = repo) => sessions.create({ kind: 'chat', agent: 'claude', project: 'rebob', cwd, permission: 'editar', title: 'chat' });

// 3.8.23 «Deshacer por mensaje»: the files go back to before one message, the conversation stays, and the dialog's preview is binding.
test('preview writes nothing; the rewind with its hash restores what the turns changed, deletes what they made, keeps the user\'s own later edit and leaves the conversation', { timeout: 280000 }, async () => {
  const s = create();
  await turn(s.id, 'write b.txt=uno'); await turn(s.id, 'write a.txt=dos');
  const first = userItems(s.id)[0];
  fs.writeFileSync(path.join(repo, 'mine.txt'), 'by hand\n'); // made after the last answer: not part of what the turns did
  const before = items(s.id).length;
  const preview = await call('sessions.rewindPreview', { id: s.id, item: first.id });
  assert.equal(items(s.id).length, before, 'the preview adds nothing to the chat');
  assert.equal(read(repo, 'a.txt'), 'dos\n', 'and writes no file');
  assert.match(preview.hash, /^[0-9a-f]{32}$/);
  const act = Object.fromEntries(preview.files.map((f) => [f.path, f.action]));
  assert.equal(act['a.txt'], 'restore'); assert.equal(act['b.txt'], 'remove');
  const out = await call('sessions.rewindOnly', { id: s.id, item: first.id, hash: preview.hash });
  assert.equal(out.ok, true);
  assert.equal(read(repo, 'a.txt'), 'one\n'); assert.ok(!fs.existsSync(path.join(repo, 'b.txt')), 'a file the turns created goes');
  assert.equal(read(repo, 'mine.txt'), 'by hand\n', 'the user\'s own file is not touched');
  assert.equal(userItems(s.id).length, 2, 'the conversation keeps every message');
  const rows = items(s.id);
  assert.ok(rows.some((i) => i.kind === 'rewind' && JSON.parse(i.body).only === true), 'the line that undoes it');
  assert.ok(rows.some((i) => i.kind === 'status' && /devueltos a antes de este mensaje|before this message/i.test(i.body)), 'the note in the chat');
  // the agent is told once, with its next message
  const had = sent.length; await call('sessions.send', { id: s.id, text: 'write d.txt=x' }); await until(() => sent.length > had, 'arranca'); await idle(s.id);
  assert.match(sent.at(-1), /went back|han vuelto/i);
  assert.equal(board.settingJson(`files_note:${s.id}`), null, 'the note is used up');
  // and the rewind line undoes it
  const line = items(s.id).find((i) => i.kind === 'rewind');
  const back = await call('sessions.rewindUndo', { id: s.id, item: line.id });
  assert.ok(back.restored >= 1);
});

test('a plan that changed since the preview is refused and nothing is written', { timeout: 280000 }, async () => {
  const s = create();
  await turn(s.id, 'write f1.txt=uno'); await turn(s.id, 'write f2.txt=dos');
  const second = userItems(s.id)[1];
  const preview = await call('sessions.rewindPreview', { id: s.id, item: second.id });
  fs.writeFileSync(path.join(repo, 'f2.txt'), 'changed after the preview\n'); // a file of that turn edited after the dialog opened
  const refsBefore = g(repo, 'for-each-ref', '--format=%(refname)', 'refs/orb/rescate/').split('\n').filter(Boolean).length;
  await assert.rejects(() => call('sessions.rewindOnly', { id: s.id, item: second.id, hash: preview.hash }), /vista previa|preview/i);
  assert.equal(read(repo, 'f2.txt'), 'changed after the preview\n', 'nothing was written');
  assert.equal(g(repo, 'for-each-ref', '--format=%(refname)', 'refs/orb/rescate/').split('\n').filter(Boolean).length, refsBefore, 'the rescue copy of the refused attempt is dropped');
  assert.ok(!items(s.id).some((i) => i.kind === 'rewind'), 'and no line was left');
});

test('it is refused while the chat works and for a message without a photo, and only from the PC', { timeout: 280000 }, async () => {
  const s = create();
  await turn(s.id, 'write g.txt=uno');
  const first = userItems(s.id)[0];
  const had = sent.length; await call('sessions.send', { id: s.id, text: 'hold' }); await until(() => sent.length > had, 'arranca');
  await assert.rejects(() => call('sessions.rewindPreview', { id: s.id, item: first.id }), /Espera|wait/i);
  await assert.rejects(() => call('sessions.rewindOnly', { id: s.id, item: first.id }), /Espera|wait/i);
  release(); await idle(s.id);
  await assert.rejects(() => call('sessions.rewindOnly', { id: s.id, item: 999999 }), /./);
  assert.equal(METHODS['sessions.rewindOnly'], 'pc'); assert.equal(METHODS['sessions.rewindPreview'], 'pc');
});

test('pruneBefore keeps only the newest photos of a chat and leaves other chats alone', async () => {
  const head = g(repo, 'rev-parse', 'HEAD');
  for (const n of [3, 10, 2, 100]) git(repo, 'update-ref', `refs/orb/turnos/prune1/antes/${n}`, head);
  git(repo, 'update-ref', 'refs/orb/turnos/prune2/antes/1', head);
  assert.equal(await pruneBefore(repo, 'prune1', 2), 2);
  assert.deepEqual(g(repo, 'for-each-ref', '--format=%(refname)', 'refs/orb/turnos/prune1/antes/').split('\n').sort(), ['refs/orb/turnos/prune1/antes/10', 'refs/orb/turnos/prune1/antes/100']);
  assert.equal(g(repo, 'for-each-ref', '--format=%(refname)', 'refs/orb/turnos/prune2/').split('\n').length, 1);
  assert.equal(await pruneBefore(repo, 'prune1', 2), 0);
});
