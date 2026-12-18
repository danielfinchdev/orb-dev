// The startup sweep of core\copias\aisladas: a new or empty database knows no task and no project, so it must not be
// enough to call a copy an orphan. Everything runs in temporary folders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { tempHome } from './helpers.mjs';
import { ctx } from '../src/platform/context.mjs';

const run = (dir, ...args) => {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`); return r.stdout;
};
const write = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);

// A repository outside Orb with one commit, and an Orb whose database is empty.
async function scene(body) {
  const h = tempHome();
  const { Board } = await import('../src/domain/tasks/board.mjs');
  const { Scheduler } = await import('../src/engine/scheduler/index.mjs');
  const board = new Board();
  try {
    const repo = path.join(h.base, 'repo'); fs.mkdirSync(repo);
    run(repo, 'init', '-q'); write(repo, 'x.txt', 'uno\n'); write(repo, '.gitignore', 'build/\n.env\n');
    run(repo, 'add', '-A'); run(repo, 'commit', '-qm', 'base');
    fs.mkdirSync(ctx.paths.worktrees, { recursive: true });
    const copy = (name) => { const dir = path.join(ctx.paths.worktrees, name); run(repo, 'worktree', 'add', '-q', '-b', `orb/${name}`, dir); return dir; };
    // git forgets the worktree while its folder stays, as when «worktree remove» meets a locked file.
    const forget = (dir) => fs.rmSync(path.join(repo, '.git', 'worktrees', path.basename(dir)), { recursive: true });
    const start = async () => { const lines = []; await new Scheduler(board, {}, { log: (l) => lines.push(l) }).swept; return lines.join('\n'); };
    await body({ h, board, repo, copy, forget, start });
  } finally { board.db.close(); h.cleanup(); }
}

test('empty database: live worktrees stay, clean or with uncommitted work', () => scene(async ({ board, repo, copy, start }) => {
  assert.equal(board.projects().length, 0, 'no project is registered');
  const clean = copy('repo-1'); const dirty = copy('repo-2');
  write(dirty, 'x.txt', 'dos\n'); write(dirty, 'nuevo.txt', 'sin commit\n');
  const log = await start();
  assert.ok(fs.existsSync(path.join(clean, 'x.txt')), 'the clean one is kept');
  assert.equal(fs.readFileSync(path.join(dirty, 'x.txt'), 'utf8'), 'dos\n');
  assert.ok(fs.existsSync(path.join(dirty, 'nuevo.txt')), 'the untracked file is kept');
  assert.equal(run(repo, 'worktree', 'list').trim().split('\n').length, 3, 'the repository still has both');
  assert.match(log, /conservada: repo-1 /); assert.doesNotMatch(log, /borrada/);
}));

test('true orphans go: debris without .git, and a forgotten worktree whose files are all in commits', () => scene(async ({ copy, forget, start }) => {
  const debris = path.join(ctx.paths.worktrees, 'repo-3'); fs.mkdirSync(debris); write(debris, 'a.txt', 'resto\n');
  const forgotten = copy('repo-4'); forget(forgotten);
  fs.mkdirSync(path.join(forgotten, 'build')); write(path.join(forgotten, 'build'), 'out.js', 'ignorado\n');
  const log = await start();
  assert.equal(fs.existsSync(debris), false); assert.equal(fs.existsSync(forgotten), false);
  assert.match(log, /borrada: repo-3/); assert.match(log, /borrada: repo-4/);
}));

test('a forgotten worktree with modified, new, only staged or ignored work stays', () => scene(async ({ copy, forget, start }) => {
  const modified = copy('repo-5'); write(modified, 'x.txt', 'cambiado\n');
  const added = copy('repo-6'); write(added, 'ñandú nuevo.txt', 'sin commit\n');
  const staged = copy('repo-7'); write(staged, 'preparado.txt', 'solo en el índice\n'); run(staged, 'add', '-A');
  const secret = copy('repo-14'); write(secret, '.env', 'LOCAL=1\n');
  const removed = copy('repo-15'); fs.rmSync(path.join(removed, 'x.txt'));
  const renamed = copy('repo-16'); fs.renameSync(path.join(renamed, 'x.txt'), path.join(renamed, 'z.txt'));
  // held only by one of Orb's own snapshots, which expire
  const shot = copy('repo-17'); write(shot, 'foto.txt', 'solo en una foto\n'); run(shot, 'add', '-A'); run(shot, 'commit', '-qm', 'foto');
  run(shot, 'update-ref', 'refs/orb/t17-1', 'HEAD'); run(shot, 'reset', '-q', '--soft', 'HEAD~1');
  // past MAX_PATH, where git without core.longpaths only warns
  const deep = copy('repo-18'); const long = path.join(deep, ...Array(6).fill('d'.repeat(50))); fs.mkdirSync(long, { recursive: true }); write(long, 'hondo.txt', 'sin commit\n');
  const all = [modified, added, staged, secret, removed, renamed, shot, deep];
  for (const dir of all) forget(dir);
  await start();
  for (const dir of all) assert.ok(fs.existsSync(dir), path.basename(dir));
}));

test('what cannot be established stays: repository not found, unreadable pointer, a repository of its own', () => scene(async ({ h, repo, copy, start }) => {
  const away = copy('repo-8');
  const odd = path.join(ctx.paths.worktrees, 'raro-9'); fs.mkdirSync(odd); write(odd, '.git', 'otra cosa\n');
  const own = path.join(ctx.paths.worktrees, 'propio-10'); fs.mkdirSync(own); run(own, 'init', '-q');
  fs.renameSync(repo, path.join(h.base, 'movido'));
  await start();
  for (const dir of [away, odd, own]) assert.ok(fs.existsSync(dir), path.basename(dir));
}));

test('deferred removals (orphan_copy) still go, unless a task works in that path again', () => scene(async ({ board, repo, copy, start }) => {
  board.run('INSERT INTO projects (name, path, notes, created_at) VALUES (?, ?, ?, ?)', 'repo', repo, '', new Date().toISOString());
  const locked = copy('repo-11'); write(locked, 'x.txt', 'descartado\n');
  const reused = copy('repo-12');
  const task = board.createTask({ project: 'repo', title: 'otra vez', description: 'x', agent: 'claude' }, 'usuario');
  board.patch(task.id, { status: 'done', workdir: reused, branch: 'orb/repo-12' }, 'orb', 'task.done');
  board.settingJson('orphan_copy:11', { path: locked }); board.settingJson(`orphan_copy:${task.id}`, { path: reused });
  board.settingJson('orphan_copy:13', { path: path.join(ctx.paths.worktrees, 'ya-no-esta') });
  await start();
  assert.equal(fs.existsSync(locked), false, 'the noted copy is removed');
  assert.ok(fs.existsSync(reused), 'the one in use again is kept');
  assert.equal(board.all("SELECT key FROM settings WHERE key LIKE 'orphan_copy:%' AND value IS NOT NULL AND value <> ''").length, 0, 'no row is left');
}));

test('a new task whose folder name is taken by a kept copy gets its own folder, and finds it again', () => scene(async ({ repo, copy }) => {
  const { prepareWorkdir } = await import('../src/domain/tasks/checkpoints.mjs');
  const old = copy('repo-1'); write(old, 'x.txt', 'de antes\n');
  const task = { id: 1, title: 'nueva' }; const project = { name: 'repo', path: repo };
  const made = prepareWorkdir(task, project, ctx.paths.worktrees);
  assert.equal(path.basename(made.workdir), 'repo-1-2');
  assert.equal(fs.readFileSync(path.join(old, 'x.txt'), 'utf8'), 'de antes\n');
  assert.equal(prepareWorkdir(task, project, ctx.paths.worktrees).workdir, made.workdir);
  const known = { ...task, branch: made.branch, workdir: made.workdir };
  assert.equal(prepareWorkdir(known, project, ctx.paths.worktrees).workdir, made.workdir);
  run(made.workdir, 'checkout', '-q', '-b', 'otra');
  // clean and nothing would be lost: the task's own copy goes back to its branch
  assert.equal(prepareWorkdir(known, project, ctx.paths.worktrees).workdir, made.workdir);
  assert.equal(run(made.workdir, 'rev-parse', '--abbrev-ref', 'HEAD').trim(), made.branch);
  // with uncommitted work it is left alone and reported
  run(made.workdir, 'checkout', '-q', 'otra'); write(made.workdir, 'mio.txt', 'sin guardar\n');
  assert.throws(() => prepareWorkdir(known, project, ctx.paths.worktrees), /otra/, 'its own folder on another branch with work is reported');
  assert.equal(fs.readFileSync(path.join(made.workdir, 'mio.txt'), 'utf8'), 'sin guardar\n');
}));

test('the start does not wait for the sweep, and a copy a task went back to meanwhile stays', () => scene(async ({ board, repo, copy, forget }) => {
  const { Scheduler } = await import('../src/engine/scheduler/index.mjs');
  board.run('INSERT INTO projects (name, path, notes, created_at) VALUES (?, ?, ?, ?)', 'repo', repo, '', new Date().toISOString());
  const gone = copy('repo-20'); const back = copy('repo-21'); forget(gone); forget(back);
  const scheduler = new Scheduler(board, {}, { log: () => {} });
  assert.ok(fs.existsSync(gone), 'nothing was looked at inside the constructor');
  const task = board.createTask({ project: 'repo', title: 'otra vez', description: 'x', agent: 'claude' }, 'usuario');
  board.patch(task.id, { status: 'running', workdir: back, branch: 'orb/repo-21' }, 'orb', 'task.launched');
  await scheduler.swept;
  assert.equal(fs.existsSync(gone), false); assert.ok(fs.existsSync(back));
}));
