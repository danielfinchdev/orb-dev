// The five modes of 3.8.18 and how each agent's own permission mode carries them. PERMISSIONS (guard.mjs) stays the
// stored vocabulary: auto = Automático, editar = Aceptar ediciones, preguntar = Manual, plan = Planificar, total = Omitir
// permisos; 'leer' and 'probar' stay internal and always use the guard. Pure: nothing here reads the disk or the config.

export const MODES = Object.freeze(['auto', 'editar', 'preguntar', 'plan', 'total']);

// Whether the agent's own mode decides (with limits.mjs on top) or the guard of decide does.
export const usesNative = (agent, permission, { classic, caps } = {}) => (agent === 'claude' || agent === 'codex')
  && MODES.includes(permission) && classic !== true && caps?.native !== false;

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
export function codexMode(permission) {
  switch (permission) {
    case 'auto': return { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'auto_review' };
    case 'editar': return { approvalPolicy: 'on-request', sandbox: 'workspace-write', approvalsReviewer: 'user' };
    case 'preguntar': return { approvalPolicy: 'on-request', sandbox: 'read-only', approvalsReviewer: 'user' };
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

// The git settings that turn every push into a failure, for the environment the agent starts with (also inside its
// scripts). `pushInsteadOf` with an empty value matches every URL, a path included; each remote also gets a dead
// `pushurl` (the empty one first clears any it had). Fetching reads `url`, which is left alone. The result holds only the
// variables to set, numbered after any GIT_CONFIG_COUNT entries already in `base`.
export function pushBarrierEnv({ remotes = [], base = {} } = {}) {
  const names = [...new Set(remotes.map(String))];
  for (const n of names) if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(n)) throw new Error(`unusual remote name: ${n.slice(0, 40)}`);
  const first = Number.parseInt(base.GIT_CONFIG_COUNT ?? '0', 10);
  let count = Number.isInteger(first) && first > 0 ? first : 0;
  const env = {};
  const add = (key, value) => { env[`GIT_CONFIG_KEY_${count}`] = key; env[`GIT_CONFIG_VALUE_${count}`] = value; count++; };
  add('url.orb-blocked://.pushInsteadOf', '');
  for (const n of names) { add(`remote.${n}.pushurl`, ''); add(`remote.${n}.pushurl`, 'orb-blocked://blocked'); }
  env.GIT_CONFIG_COUNT = String(count);
  return env;
}
