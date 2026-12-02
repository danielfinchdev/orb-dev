// The push barrier for a folder: reads what git itself says about its remotes and the user's own `pushInsteadOf` entries,
// and builds the environment of native-modes.mjs › pushBarrierEnv. It runs git directly (no shell, with a timeout).
// → { env, existing, reason, notRepo }: env is null with a reason when the barrier cannot be made (git too old, a config
// git rejects); notRepo says the folder holds no repository, and env is then the base barrier alone (no remote to
// block yet). existing lists the user's `url.<base>.pushInsteadOf` prefixes: git keeps the first of equal prefixes and the
// environment is read last, so a user's prefix longer than ours still rewrites a push to a remote added later or to an
// explicit URL; the remotes that exist now are safe (an explicit pushurl is never rewritten). The caller may refuse or warn.
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pushBarrierEnv } from './native-modes.mjs';

const run = (git, args, { cwd, env, timeout = 5000 } = {}) => new Promise((resolve) => {
  execFile(git, args, { cwd, env, timeout, windowsHide: true, maxBuffer: 4 << 20, encoding: 'utf8' }, (error, stdout, stderr) => resolve({ ok: !error, code: error?.code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
});

// An empty `remote.<n>.pushurl` clears the ones before it only in newer gits, and an older one would keep the user's push
// URL: so the behaviour is asked of git itself, once per program, instead of guessed from a version number.
// Only an answer git gave is kept: a probe that could not run (no temp folder, git not found) is asked again next time.
const probes = new Map();
export async function clearsPushurl(git = 'git') {
  if (probes.has(git)) return probes.get(git);
  let dir; let answer = null; // null: the probe could not run
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-gitprobe-'));
    const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'remote.t.pushurl', GIT_CONFIG_VALUE_0: 'https://example.invalid/first',
      GIT_CONFIG_KEY_1: 'remote.t.pushurl', GIT_CONFIG_VALUE_1: '', GIT_CONFIG_KEY_2: 'remote.t.pushurl', GIT_CONFIG_VALUE_2: 'orb-blocked://blocked' };
    if ((await run(git, ['init', '-q', dir], { env })).ok && (await run(git, ['remote', 'add', 't', 'https://example.invalid/r'], { cwd: dir, env: { ...env, GIT_CONFIG_COUNT: '0' } })).ok) {
      const r = await run(git, ['remote', 'get-url', '--push', 't'], { cwd: dir, env });
      if (r.ok) answer = r.stdout.trim() === 'orb-blocked://blocked';
    }
  } catch { /* no temp folder */ } finally { if (dir) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } }
  if (answer !== null) probes.set(git, answer);
  return answer === true;
}

// The folders of the repository `dir` belongs to: `common` (.git) and `own` (the same, or .git/worktrees/<name> for a
// worktree). → null when it is no repository or git could not say.
export async function gitFolders(dir, { git = 'git' } = {}) {
  const r = await run(git, ['-C', dir, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--git-dir']);
  const [common, own] = r.ok ? r.stdout.split(/\r?\n/).filter(Boolean) : [];
  return common && own && path.isAbsolute(common) && path.isAbsolute(own) ? { common: path.resolve(common), own: path.resolve(own) } : null;
}

export async function gitPushBarrier(dir, { base = process.env, git = 'git' } = {}) {
  try {
    if (!(await clearsPushurl(git))) return { env: null, existing: [], reason: 'git is too old to clear a push URL, or could not be run' };
    // LC_ALL=C so that «not a git repository» can be told from any other failure in every language
    const remotes = await run(git, ['-C', dir, 'remote'], { env: { ...base, LC_ALL: 'C' } });
    // a folder that is no repository has no remote to push to, but `git init` there could add one: the base barrier stays
    const notRepo = !remotes.ok && /not a git repository/i.test(remotes.stderr);
    if (!remotes.ok && !notRepo) return { env: null, existing: [], reason: `git could not list the remotes: ${remotes.stderr.trim().slice(0, 200)}` };
    // exit 1 is «no such key»
    const entries = await run(git, ['-C', dir, 'config', '-z', '--get-regexp', String.raw`^url\..*\.pushinsteadof$`], { env: base });
    if (!entries.ok && entries.code !== 1) return { env: null, existing: [], reason: `git could not read its settings: ${entries.stderr.trim().slice(0, 200)}` };
    const existing = entries.stdout.split('\0').filter(Boolean).map((e) => e.slice(e.indexOf('\n') + 1)).filter(Boolean);
    return { env: pushBarrierEnv({ remotes: notRepo ? [] : remotes.stdout.split(/\r?\n/).filter(Boolean), base }), existing, reason: null, notRepo };
  } catch (e) { return { env: null, existing: [], reason: String(e?.message ?? e).slice(0, 200) }; }
}
