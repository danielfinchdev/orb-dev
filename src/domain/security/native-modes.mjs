// The five modes of 3.8.18 and how each agent's own permission mode carries them. PERMISSIONS (guard.mjs) stays the
// stored vocabulary: auto = Automático, editar = Aceptar ediciones, preguntar = Manual, plan = Planificar, total = Omitir
// permisos; 'leer' and 'probar' stay internal and always use the guard. Pure: nothing here reads the disk or the config.

// From the mode that lets an agent do least by itself to the one that lets it do most.
export const MODES = Object.freeze(['plan', 'preguntar', 'editar', 'auto', 'total']);
// Whether permission `a` lets an agent do less than `b`. The internal values are below every mode.
export const lowerThan = (a, b) => MODES.indexOf(a) < MODES.indexOf(b);

// Whether the agent's own mode decides (with limits.mjs on top) or the guard of decide does.
export const usesNative = (agent, permission) => (agent === 'claude' || agent === 'codex') && MODES.includes(permission);

// An agent process is started for one permission and one answer to this question, and both stay for its life: the engine
// starts another process when either changes (sessions.mjs › liveKey). Git's push barrier belongs in the environment of
// every native mode but «Omitir permisos», unless the owner's own message asked to publish.
export const wantsPushBarrier = (agent, permission, userAsked = []) => usesNative(agent, permission) && permission !== 'total' && !userAsked.includes('publish');

// Claude Code's own modes in the same order, to tell a process that has more than its chat.
const CLAUDE_MODES = ['plan', 'default', 'acceptEdits', 'auto', 'bypassPermissions'];
export const claudeModeAbove = (a, b) => CLAUDE_MODES.indexOf(a) > CLAUDE_MODES.indexOf(b);

// A mode never goes up: a model without Claude's automatic mode runs «Aceptar ediciones» and the chat says so.
export function claudeMode(permission, { autoSupported } = {}) {
  switch (permission) {
    case 'auto': return autoSupported ? { mode: 'auto', downgraded: false } : { mode: 'acceptEdits', downgraded: true };
    case 'editar': return { mode: 'acceptEdits', downgraded: false };
    case 'preguntar': return { mode: 'default', downgraded: false };
    case 'plan': return { mode: 'plan', downgraded: false };
    case 'total': return { mode: 'bypassPermissions', downgraded: false };
    default: return null;
  }
}

// denyEscalation: «Planificar» in Codex is read-only and any request to leave the sandbox is refused, never asked.
// «Manual» is the policy with which Codex itself asks before every command and every change («untrusted»); under
// «on-request» the question is the model's to ask, and a model that never asks does nothing and shows no card. What the
// owner allows then runs in the workspace sandbox: a read-only one would refuse it after the yes.
export function codexMode(permission) {
  switch (permission) {
    case 'auto': return { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' };
    case 'editar': return { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' };
    case 'preguntar': return { approvalPolicy: 'untrusted', sandbox: 'workspace-write', approvalsReviewer: 'user' };
    case 'plan': return { approvalPolicy: 'on-request', sandbox: 'read-only', approvalsReviewer: 'user', denyEscalation: true };
    case 'total': return { approvalPolicy: 'never', sandbox: 'danger-full-access', approvalsReviewer: 'user' };
    default: return null;
  }
}

// Claude's automatic mode needs Opus or Sonnet 4.6+, Haiku 5.5+ or any Fable. Aliases and an empty model (the account's
// default) count as supported; an id this code cannot read does not, so the mode goes down rather than failing at launch.
const MIN = { opus: [4, 6], sonnet: [4, 6], haiku: [5, 5], fable: [0, 0] };
export function claudeAutoSupported(modelId) {
  const id = String(modelId ?? '').trim().toLowerCase();
  if (!id || id === 'default') return true;
  const m = /^(?:claude-)?(opus|sonnet|haiku|fable)(?:-(\d+)(?:[-.](\d{1,2}))?)?(?:-\d{8})?(?:\[[^\]]*\])?$/.exec(id);
  if (!m) return false;
  if (m[2] === undefined) return true;
  const [major, minor] = [Number(m[2]), Number(m[3] ?? 0)];
  const [needMajor, needMinor] = MIN[m[1]];
  return major > needMajor || (major === needMajor && minor >= needMinor);
}

// Until a mode is wired in an agent, «Planificar» is exactly what it was for the old guard: read-only.
export const asOldGuard = (permission) => (permission === 'plan' ? 'leer' : permission);

// The git settings that turn every push into a failure, for the environment the agent starts with (also inside its
// scripts). `pushInsteadOf` with an empty value matches every URL, a path included; each remote also gets a dead
// `pushurl` (the empty one first clears any it had; that needs a git that does, see git-barrier.mjs). Fetching reads
// `url`, which is left alone. The result holds only the variables to set, numbered after the GIT_CONFIG_COUNT entries
// already in `base`. A user's own longer `pushInsteadOf` prefix still wins for a remote added later or an explicit URL:
// git keeps the first of equal prefixes and the environment is read last, so repeating the prefix changes nothing.
export function pushBarrierEnv({ remotes = [], base = {} } = {}) {
  const names = [...new Set(remotes.map(String))];
  // what git itself refuses as a remote name (refname rules); anything else is a fine config key
  for (const n of names) if (!n || n.length > 255 || /[\s\x00-\x1f\x7f~^:?*[\\]|\.\.|@\{|^-|[/.]$|\.lock$/.test(n)) throw new Error('unusual remote name');
  // Windows environment names ignore case: keep the spelling `base` already uses so a merge replaces, never doubles.
  const spelled = new Map(Object.keys(base).map((k) => [k.toLowerCase(), k]));
  const key = (name) => spelled.get(name.toLowerCase()) ?? name;
  const given = base[key('GIT_CONFIG_COUNT')];
  let count = 0;
  if (given !== undefined && given !== '') {
    if (!/^\d{1,4}$/.test(String(given))) throw new Error('bad GIT_CONFIG_COUNT');
    count = Number(given);
    for (let n = 0; n < count; n++) if (base[key(`GIT_CONFIG_KEY_${n}`)] === undefined || base[key(`GIT_CONFIG_VALUE_${n}`)] === undefined) throw new Error('GIT_CONFIG_COUNT lists a missing entry');
  }
  const env = {};
  const add = (k, value) => { env[key(`GIT_CONFIG_KEY_${count}`)] = k; env[key(`GIT_CONFIG_VALUE_${count}`)] = value; count++; };
  add('url.orb-blocked://.pushInsteadOf', '');
  for (const n of names) { add(`remote.${n}.pushurl`, ''); add(`remote.${n}.pushurl`, 'orb-blocked://blocked'); }
  env[key('GIT_CONFIG_COUNT')] = String(count);
  return env;
}
