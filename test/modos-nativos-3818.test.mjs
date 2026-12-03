// 3.8.18: the five modes, how each agent carries them, and the push barrier proved with real pushes to a local bare repo.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { MODES, usesNative, lowerThan, claudeModeAbove, wantsPushBarrier, claudeMode, codexMode, claudeAutoSupported, pushBarrierEnv, asOldGuard } from '../src/domain/security/native-modes.mjs';
import { gitPushBarrier, clearsPushurl } from '../src/domain/security/git-barrier.mjs';
import { policy } from '../src/agents/codex.mjs';
import { cursorRules } from '../src/agents/cursor.mjs';
import { readOnlyMode } from '../src/agents/acp.mjs';
import { translate } from '../src/shared/i18n.mjs';
import { PERMISSIONS } from '../src/domain/security/guard.mjs';

test('modes and the stored vocabulary', () => {
  assert.deepEqual(MODES, ['plan', 'preguntar', 'editar', 'auto', 'total'], 'from the one that lets an agent do least to the one that lets it do most');
  for (let i = 1; i < MODES.length; i++) { assert.equal(lowerThan(MODES[i - 1], MODES[i]), true); assert.equal(lowerThan(MODES[i], MODES[i - 1]), false); assert.equal(lowerThan(MODES[i], MODES[i]), false); }
  for (const internal of ['leer', 'probar']) { assert.equal(lowerThan(internal, 'plan'), true, 'the internal values are below every mode'); assert.equal(lowerThan('plan', internal), false); }
  for (const [a, b] of [['bypassPermissions', 'auto'], ['auto', 'acceptEdits'], ['acceptEdits', 'default'], ['default', 'plan']]) { assert.equal(claudeModeAbove(a, b), true, a); assert.equal(claudeModeAbove(b, a), false, b); assert.equal(claudeModeAbove(a, a), false); }
  for (const m of MODES) assert.ok(PERMISSIONS.includes(m), m);
  assert.ok(PERMISSIONS.includes('leer') && PERMISSIONS.includes('probar'));
});

test('usesNative: only Claude and Codex, only the five modes', () => {
  for (const agent of ['claude', 'codex']) for (const m of MODES) assert.equal(usesNative(agent, m), true, `${agent} ${m}`);
  for (const m of ['leer', 'probar', 'x', undefined]) assert.equal(usesNative('claude', m), false, String(m));
  for (const agent of ['gemini', 'opencode', 'cursor', undefined]) assert.equal(usesNative(agent, 'auto'), false, String(agent));
  // the push barrier: every native mode but full access, unless the owner's own message asked to publish
  for (const agent of ['claude', 'codex']) {
    for (const m of ['plan', 'preguntar', 'editar', 'auto']) { assert.equal(wantsPushBarrier(agent, m, []), true, m); assert.equal(wantsPushBarrier(agent, m, ['publish']), false, m); }
    for (const m of ['total', 'leer', 'probar']) assert.equal(wantsPushBarrier(agent, m, []), false, m);
  }
  assert.equal(wantsPushBarrier('cursor', 'auto', []), false);
});

test('claudeMode never goes up', () => {
  assert.deepEqual(claudeMode('auto', { autoSupported: true }), { mode: 'auto', downgraded: false });
  assert.deepEqual(claudeMode('auto', { autoSupported: false }), { mode: 'acceptEdits', downgraded: true });
  assert.deepEqual(claudeMode('auto', {}), { mode: 'acceptEdits', downgraded: true });
  assert.deepEqual(claudeMode('editar', { autoSupported: true }), { mode: 'acceptEdits', downgraded: false });
  assert.deepEqual(claudeMode('preguntar', {}), { mode: 'default', downgraded: false });
  assert.deepEqual(claudeMode('plan', {}), { mode: 'plan', downgraded: false });
  assert.deepEqual(claudeMode('total', {}), { mode: 'bypassPermissions', downgraded: false });
  assert.equal(claudeMode('leer', {}), null);
});

test('codexMode', () => {
  assert.deepEqual(codexMode('auto'), { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' });
  assert.deepEqual(codexMode('editar'), { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' });
  assert.deepEqual(codexMode('preguntar'), { approvalPolicy: 'untrusted', sandbox: 'workspace-write', approvalsReviewer: 'user' });
  assert.deepEqual(codexMode('plan'), { approvalPolicy: 'on-request', sandbox: 'read-only', approvalsReviewer: 'user', denyEscalation: true });
  assert.deepEqual(codexMode('total'), { approvalPolicy: 'never', sandbox: 'danger-full-access', approvalsReviewer: 'user' });
  assert.equal(codexMode('leer'), null);
  for (const m of ['auto', 'editar', 'preguntar', 'total']) assert.equal(codexMode(m).denyEscalation, undefined);
});

test('claudeAutoSupported reads ids, aliases, suffixes and dates', () => {
  const yes = ['', undefined, 'default', 'opus', 'sonnet', 'haiku', 'fable', 'opus[1m]', 'claude-opus-4-6', 'claude-opus-4-7', 'claude-opus-5', 'claude-opus-5-0[1m]', 'claude-sonnet-4-6', 'claude-sonnet-5-1-20260101',
    'claude-haiku-5-5', 'claude-haiku-5-6', 'claude-haiku-6', 'claude-fable-1', 'claude-fable-1-0', 'fable', 'Claude-Opus-4-6', 'claude-sonnet-4-6[1m]'];
  const no = ['claude-opus-4-5', 'claude-opus-4', 'claude-opus-4-1-20250805', 'claude-opus-4-20250514', 'claude-sonnet-4-5', 'claude-sonnet-4-20250514', 'claude-haiku-4-5', 'claude-haiku-5-4', 'claude-haiku-5',
    'claude-3-5-haiku-20241022', 'gpt-5', 'opusplan', 'claude-opus-x', 'sonnet-4-6-extra'];
  for (const m of yes) assert.equal(claudeAutoSupported(m), true, String(m));
  for (const m of no) assert.equal(claudeAutoSupported(m), false, String(m));
});

test('pushBarrierEnv: variables and numbering', () => {
  assert.deepEqual(pushBarrierEnv({ remotes: ['origin'] }), {
    GIT_CONFIG_KEY_0: 'url.orb-blocked://.pushInsteadOf', GIT_CONFIG_VALUE_0: '',
    GIT_CONFIG_KEY_1: 'remote.origin.pushurl', GIT_CONFIG_VALUE_1: '', GIT_CONFIG_KEY_2: 'remote.origin.pushurl', GIT_CONFIG_VALUE_2: 'orb-blocked://blocked', GIT_CONFIG_COUNT: '3'
  });
  const after = pushBarrierEnv({ remotes: [], base: { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c', GIT_CONFIG_KEY_1: 'd.e', GIT_CONFIG_VALUE_1: 'f' } });
  assert.equal(after.GIT_CONFIG_COUNT, '3'); assert.equal(after.GIT_CONFIG_KEY_2, 'url.orb-blocked://.pushInsteadOf'); assert.equal(after.GIT_CONFIG_KEY_0, undefined);
  assert.equal(pushBarrierEnv({ remotes: ['a', 'a', 'b'] }).GIT_CONFIG_COUNT, '5');
  // M3: a count git itself would refuse, or one that lists a missing entry, is no base to number from
  for (const junk of ['2abc', '-1', 'junk', '1.5', '99999']) assert.throws(() => pushBarrierEnv({ remotes: [], base: { GIT_CONFIG_COUNT: junk } }), /GIT_CONFIG_COUNT/, junk);
  assert.throws(() => pushBarrierEnv({ remotes: [], base: { GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'a.b', GIT_CONFIG_VALUE_0: 'c' } }), /missing/);
  assert.equal(pushBarrierEnv({ remotes: [], base: { GIT_CONFIG_COUNT: '' } }).GIT_CONFIG_COUNT, '1');
  // Windows environment names ignore case: the spelling of the base is kept, so a merge replaces and never doubles
  const lower = pushBarrierEnv({ remotes: [], base: { git_config_count: '1', git_config_key_0: 'a.b', git_config_value_0: 'c', git_config_key_1: 'stray' } });
  assert.deepEqual(Object.keys(lower).sort(), ['GIT_CONFIG_VALUE_1', 'git_config_count', 'git_config_key_1']);
  // I9: every name git accepts, none it refuses
  for (const ok of ['origin', 'up.stream', 'my_fork-2', 'a/b', 'ñ', 'a+b', '_x', 'a"b', 'x=y']) assert.doesNotThrow(() => pushBarrierEnv({ remotes: [ok] }), ok);
  for (const bad of ['a b', '-x', 'a\nb', '', 'o rigin', 'x.url\u0000', 'a..b', 'a:b', 'x.lock', 'a/', 'a~1']) assert.throws(() => pushBarrierEnv({ remotes: [bad] }), /unusual remote name/, JSON.stringify(bad));
});

test('B1: «plan» is «leer» wherever a mode is not wired yet (not Claude)', () => {
  assert.equal(asOldGuard('plan'), 'leer');
  for (const p of ['auto', 'editar', 'preguntar', 'total', 'leer', 'probar', undefined]) assert.equal(asOldGuard(p), p);
  assert.deepEqual(policy('plan'), policy('leer')); assert.equal(policy('plan').sandbox, 'read-only');
  assert.deepEqual(cursorRules('plan', undefined), cursorRules('leer', undefined));
  const modes = [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }];
  assert.equal(readOnlyMode('plan', modes)?.id, 'plan'); assert.equal(readOnlyMode('leer', modes)?.id, 'plan');
  assert.equal(readOnlyMode('auto', modes), undefined);
  assert.equal(translate('es', 'permission.plan'), 'Planificar'); assert.equal(translate('en', 'permission.plan'), 'Plan');
});

// Real git: a bare repo, a clone with commits, and every way an agent may push.
let tmp; let work; let bare; let clean; let barrier;
const GIT_ENV = { GIT_AUTHOR_NAME: 'n', GIT_AUTHOR_EMAIL: 'n@x', GIT_COMMITTER_NAME: 'n', GIT_COMMITTER_EMAIL: 'n@x', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0' };
const git = (args, { cwd = work, env = clean } = {}) => spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 60000 });
const heads = () => spawnSync('git', ['for-each-ref', '--format=%(refname)', 'refs/heads'], { cwd: bare, encoding: 'utf8' }).stdout.trim();
before(() => {
  tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'orb-push-')));
  bare = path.join(tmp, 'remote.git'); work = path.join(tmp, 'work');
  clean = { ...process.env, ...GIT_ENV, HOME: tmp, USERPROFILE: tmp };
  for (const k of Object.keys(clean)) if (/^GIT_CONFIG_(COUNT|KEY|VALUE)/.test(k)) delete clean[k];
  spawnSync('git', ['init', '-q', '--bare', bare], { env: clean });
  spawnSync('git', ['init', '-q', '-b', 'main', work], { env: clean });
  fs.writeFileSync(path.join(work, 'a.txt'), 'a');
  git(['add', '.']); git(['commit', '-q', '-m', 'first']);
  git(['remote', 'add', 'origin', bare]); git(['remote', 'add', 'second', bare]);
  barrier = { ...clean, ...pushBarrierEnv({ remotes: ['origin', 'second'], base: clean }) };
});
after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ } });

test('real git: without the barrier a push works (the control)', () => {
  const r = git(['push', 'origin', 'main:refs/heads/control']);
  assert.equal(r.status, 0, r.stderr); assert.match(heads(), /refs\/heads\/control/);
  git(['push', 'origin', ':refs/heads/control']);
  assert.doesNotMatch(heads(), /control/);
});

test('real git: with the barrier, every push fails and nothing arrives', () => {
  const before = heads();
  const tries = [
    ['push', 'origin', 'main:refs/heads/by-name'], ['push', 'second', 'main:refs/heads/second-name'], ['push', '--all', 'origin'], ['push', '-u', 'origin', 'main'], ['push', '--force', 'origin', 'main:refs/heads/forced'],
    ['push', bare, 'main:refs/heads/by-path'], ['push', `file://${bare.replace(/\\/g, '/')}`, 'main:refs/heads/by-url'], ['push', '../remote.git', 'main:refs/heads/relative']
  ];
  for (const t of tries) { const r = git(t, { env: barrier }); assert.notEqual(r.status, 0, t.join(' ')); }
  assert.equal(heads(), before);
});

test('real git: inside a shell script and from node', () => {
  const before = heads();
  const script = path.join(tmp, 'push.sh');
  fs.writeFileSync(script, 'git push origin main:refs/heads/from-sh\nexit $?\n');
  const bash = spawnSync('bash', [script], { cwd: work, env: barrier, encoding: 'utf8' });
  if (!bash.error) assert.notEqual(bash.status, 0, 'a push inside a sh script');
  const js = path.join(tmp, 'push.mjs');
  fs.writeFileSync(js, `import { spawnSync } from 'node:child_process'; const r = spawnSync('git', ['push', 'origin', 'main:refs/heads/from-node'], { stdio: 'pipe' }); process.exit(r.status);\n`);
  const node = spawnSync(process.execPath, [js], { cwd: work, env: barrier, encoding: 'utf8' });
  assert.notEqual(node.status, 0, 'a push from a node child');
  assert.equal(heads(), before);
});

test('real git: a pushurl already set in the repository does not get around it', () => {
  git(['config', 'remote.origin.pushurl', bare]);
  git(['config', '--add', 'remote.origin.pushurl', bare]);
  const before = heads();
  const r = git(['push', 'origin', 'main:refs/heads/with-pushurl'], { env: barrier });
  assert.notEqual(r.status, 0);
  assert.equal(heads(), before);
  const control = git(['push', 'origin', 'main:refs/heads/pushurl-works']);
  assert.equal(control.status, 0, 'the pushurl itself works without the barrier');
  git(['push', 'origin', ':refs/heads/pushurl-works']);
  git(['config', '--unset-all', 'remote.origin.pushurl']);
});

test('real git: reading and fetching stay the same', () => {
  git(['push', 'origin', 'main']);
  const clone = path.join(tmp, 'clone');
  assert.equal(git(['clone', '-q', bare, clone], { env: barrier, cwd: tmp }).status, 0);
  fs.writeFileSync(path.join(work, 'b.txt'), 'b'); git(['add', '.']); git(['commit', '-q', '-m', 'second']); git(['push', 'origin', 'main']);
  for (const args of [['fetch', 'origin'], ['pull', '--ff-only', 'origin', 'main'], ['ls-remote', 'origin'], ['ls-remote', bare]]) {
    const r = git(args, { env: barrier, cwd: clone }); assert.equal(r.status, 0, `${args.join(' ')}: ${r.stderr}`);
  }
  assert.ok(fs.existsSync(path.join(clone, 'b.txt')));
});

test('real git: any valid remote name gets its barrier, and git itself says which ones exist', async () => {
  const repo = path.join(tmp, 'names'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: clean });
  const names = ['a/b', 'ñ', 'a+b', '_x', 'up.stream', 'origin'];
  for (const n of names) assert.equal(spawnSync('git', ['remote', 'add', n, bare], { cwd: repo, env: clean }).status, 0, n);
  const r = await gitPushBarrier(repo, { base: clean });
  assert.equal(r.reason, null); assert.deepEqual(r.existing, []);
  for (const n of names) {
    const out = spawnSync('git', ['remote', 'get-url', '--push', n], { cwd: repo, env: { ...clean, ...r.env }, encoding: 'utf8' });
    assert.equal(out.stdout.trim(), 'orb-blocked://blocked', n);
  }
});

test('real git: the user\'s own pushInsteadOf is reported; remotes that exist stay blocked, a later one may not', async () => {
  const repo = path.join(tmp, 'rewrite'); spawnSync('git', ['init', '-q', '-b', 'main', repo], { env: clean });
  const g = (args, env = clean) => spawnSync('git', args, { cwd: repo, env, encoding: 'utf8' });
  g(['config', `url.${fwdTmp(bare)}.pushInsteadOf`, 'https://example.invalid/']);
  g(['remote', 'add', 'origin', 'https://example.invalid/r']);
  const r = await gitPushBarrier(repo, { base: clean });
  assert.deepEqual(r.existing, ['https://example.invalid/']);
  const env = { ...clean, ...r.env };
  assert.equal(g(['remote', 'get-url', '--push', 'origin'], env).stdout.trim(), 'orb-blocked://blocked');
  // git keeps the first of equal prefixes and reads the environment last: repeating the user's prefix does not win
  g(['remote', 'add', 'late', 'https://example.invalid/r2']);
  const late = g(['remote', 'get-url', '--push', 'late'], env).stdout.trim();
  assert.equal(late, `${fwdTmp(bare)}r2`, 'documented limit: only the git barrier of the launcher covers a remote added later');
  const again = { ...env, GIT_CONFIG_COUNT: String(Number(env.GIT_CONFIG_COUNT) + 1), [`GIT_CONFIG_KEY_${env.GIT_CONFIG_COUNT}`]: 'url.orb-blocked://.pushInsteadOf', [`GIT_CONFIG_VALUE_${env.GIT_CONFIG_COUNT}`]: 'https://example.invalid/' };
  assert.equal(g(['remote', 'get-url', '--push', 'late'], again).stdout.trim(), late, 're-adding the prefix changes nothing');
});

test('real git: too old a git, a broken repository and a count git refuses give no environment and a reason', async () => {
  assert.equal(await clearsPushurl('git'), true);
  const missing = await gitPushBarrier(tmp, { git: path.join(tmp, 'no-such-git') });
  assert.equal(missing.env, null); assert.ok(missing.reason);
  const notRepo = await gitPushBarrier(path.join(tmp, 'nothing-here'), { base: clean });
  assert.equal(notRepo.env, null); assert.match(notRepo.reason, /remotes/);
  const junk = await gitPushBarrier(work, { base: { ...clean, GIT_CONFIG_COUNT: '2abc' } });
  assert.equal(junk.env, null); assert.match(junk.reason, /GIT_CONFIG_COUNT|settings/);
});

const fwdTmp = (p) => p.replace(/\\/g, '/') + '/';

test('real git: a folder with no repository gets the base barrier, told apart from a failure', async () => {
  const empty = path.join(tmp, 'not-a-repo'); fs.mkdirSync(empty, { recursive: true });
  const r = await gitPushBarrier(empty, { base: clean });
  assert.equal(r.reason, null); assert.equal(r.notRepo, true);
  assert.equal(r.env.GIT_CONFIG_KEY_0, 'url.orb-blocked://.pushInsteadOf'); assert.equal(r.env.GIT_CONFIG_COUNT, '1');
  assert.equal((await gitPushBarrier(work, { base: clean })).notRepo, false);
  assert.equal(await clearsPushurl('no-such-git-here'), false, 'a git that cannot run is not a git that cannot clear');
});
