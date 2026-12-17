// limits() is the only judge of Claude (PreToolUse hook under bypassPermissions) and Codex: it must close Orb's own data and
// install folder in every mode, «total» included, as the guard does.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decide, setAppRoots, setGuardedRoots, setPersonalRoots, defaultPersonalRoots } from '../src/domain/security/guard.mjs';
import { limits } from '../src/domain/security/limits.mjs';

const WIN_ONLY = { skip: process.platform !== 'win32' && "Orb's guard reads Windows paths" };
let base; let internal; let proj; let ownDir; let appDir; let cred;
before(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-own-')));
  internal = path.join(base, 'Orb', 'core'); proj = path.join(base, 'Orb', 'multi', 'x');
  ownDir = path.join(base, 'AppData', 'dev.orb.app'); appDir = path.join(base, 'apps', 'Orb'); cred = path.join(base, 'home', '.ssh');
  for (const d of [internal, proj, ownDir, appDir, cred]) fs.mkdirSync(d, { recursive: true });
  setGuardedRoots([]); setAppRoots([appDir]); setPersonalRoots([ownDir, cred], [ownDir]);
});
after(() => {
  setPersonalRoots(defaultPersonalRoots()); setGuardedRoots([]); setAppRoots([]);
  try { fs.rmSync(base, { recursive: true, force: true }); } catch { /* temp */ }
});
const L = (action, permission) => limits({ permission, internalDir: internal, cwd: proj, ...action });

test('Orb\'s own data is closed to every tool in every mode, total included', WIN_ONLY, () => {
  for (const permission of ['auto', 'editar', 'total']) {
    const f = path.join(ownDir, 'x.json');
    assert.equal(L({ tool: 'Write', kind: 'edit', paths: [f] }, permission)?.decision, 'deny', `write ${permission}`);
    assert.equal(L({ tool: 'Read', kind: 'read', paths: [f] }, permission)?.decision, 'deny', `read ${permission}`);
    assert.equal(L({ tool: 'Bash', command: `type ${f}` }, permission)?.decision, 'deny', `shell ${permission}`);
    assert.equal(L({ tool: 'Bash', command: `del "${f.replace(/\\/g, '/')}"` }, permission)?.decision, 'deny', `shell slash ${permission}`);
  }
});

test('the install folder may be read but never written or named by a command', WIN_ONLY, () => {
  const f = path.join(appDir, 'Orb.exe');
  for (const permission of ['auto', 'total']) {
    assert.equal(L({ tool: 'Write', kind: 'edit', paths: [f] }, permission)?.decision, 'deny', `write ${permission}`);
    assert.equal(L({ tool: 'Read', kind: 'read', paths: [f] }, permission), null, `read ${permission}`);
    assert.equal(L({ tool: 'Bash', command: `copy x.txt ${f}` }, permission)?.decision, 'deny', `shell ${permission}`);
  }
});

test('the user\'s credential folders are not judged here, and ordinary work stays open', WIN_ONLY, () => {
  assert.equal(L({ tool: 'Read', kind: 'read', paths: [path.join(cred, 'id_rsa')] }, 'total'), null);
  assert.equal(L({ tool: 'Write', kind: 'edit', paths: [path.join(proj, 'a.txt')] }, 'total'), null);
  assert.equal(L({ tool: 'Bash', command: 'npm test' }, 'total'), null);
});

test('the guard denies the same under total', WIN_ONLY, () => {
  const d = (action) => decide({ permission: 'total', internalDir: internal, cwd: proj, projectDir: proj, ...action }).decision;
  assert.equal(d({ tool: 'Write', kind: 'edit', paths: [path.join(ownDir, 'x')] }), 'deny');
  assert.equal(d({ tool: 'Write', kind: 'edit', paths: [path.join(appDir, 'x')] }), 'deny');
  assert.equal(d({ tool: 'Bash', command: `type ${path.join(ownDir, 'x')}` }), 'deny');
});
