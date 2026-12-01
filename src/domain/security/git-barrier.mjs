// The push barrier for a folder: reads what git itself says about its remotes and the user's own `pushInsteadOf` entries,
// and builds the environment of native-modes.mjs › pushBarrierEnv. It runs git directly (no shell, with a timeout).
// → { env, existing, reason }: env is null with a reason when the barrier cannot be made (git too old, a config git
// rejects). existing lists the user's `url.<base>.pushInsteadOf` prefixes: git keeps the first of equal prefixes and the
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
const probes = new Map();
export function clearsPushurl(git = 'git') {
  if (!probes.has(git)) {
    probes.set(git, (async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'orb-gitprobe-'));
      try {
        const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', HOME: dir, USERPROFILE: dir, XDG_CONFIG_HOME: dir, GIT_CONFIG_COUNT: '3', GIT_CONFIG_KEY_0: 'remote.t.pushurl', GIT_CONFIG_VALUE_0: 'https://example.invalid/first',
          GIT_CONFIG_KEY_1: 'remote.t.pushurl', GIT_CONFIG_VALUE_1: '', GIT_CONFIG_KEY_2: 'remote.t.pushurl', GIT_CONFIG_VALUE_2: 'orb-blocked://blocked' };
        if (!(await run(git, ['init', '-q', dir], { env })).ok || !(await run(git, ['remote', 'add', 't', 'https://example.invalid/r'], { cwd: dir, env: { ...env, GIT_CONFIG_COUNT: '0' } })).ok) return false;
        const r = await run(git, ['remote', 'get-url', '--push', 't'], { cwd: dir, env });
        return r.ok && r.stdout.trim() === 'orb-blocked://blocked';
      } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ } }
    })());
  }
  return probes.get(git);
}

export async function gitPushBarrier(dir, { base = process.env, git = 'git' } = {}) {
  try {
    if (!(await clearsPushurl(git))) return { env: null, existing: [], reason: 'git is too old to clear a push URL' };
    const remotes = await run(git, ['-C', dir, 'remote'], { env: base });
    if (!remotes.ok) return { env: null, existing: [], reason: `git could not list the remotes: ${remotes.stderr.trim().slice(0, 200)}` };
    // exit 1 is «no such key»
    const entries = await run(git, ['-C', dir, 'config', '-z', '--get-regexp', String.raw`^url\..*\.pushinsteadof$`], { env: base });
    if (!entries.ok && entries.code !== 1) return { env: null, existing: [], reason: `git could not read its settings: ${entries.stderr.trim().slice(0, 200)}` };
    const existing = entries.stdout.split('\0').filter(Boolean).map((e) => e.slice(e.indexOf('\n') + 1)).filter(Boolean);
    return { env: pushBarrierEnv({ remotes: remotes.stdout.split(/\r?\n/).filter(Boolean), base }), existing, reason: null };
  } catch (e) { return { env: null, existing: [], reason: String(e?.message ?? e).slice(0, 200) }; }
}
