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
