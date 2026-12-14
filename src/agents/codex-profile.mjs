// The permissions profiles Orb gives Codex through the command line (nothing is written to the user's config): a
// profile is a built-in base (workspace or read-only) plus a deny entry for each closed folder, so that no program a
// command starts can read or change them, and the network: in «Automático», and in the other modes that write only for a
// process started to publish. They are named here and chosen per turn.
import fs from 'node:fs';
import path from 'node:path';

export const PROFILE_OF = Object.freeze({ auto: 'orb_auto', editar: 'orb_edit', preguntar: 'orb_edit', plan: 'orb_read', leer: 'orb_read' });

// A TOML basic string. Paths are written with forward slashes, so what is left to escape is the quote, the backslash and
// control characters; any other character (spaces, parentheses, accents) goes through as it is.
export const tomlString = (text) => `"${String(text).replace(/[\\"\u0000-\u001f\u007f]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' }[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))}"`;

// A folder as Codex's profile names it: absolute, forward slashes, no trailing slash.
export const profilePath = (dir) => path.resolve(String(dir)).replace(/\\/g, '/').replace(/(?<=.)\/+$/, '');

// Windows' sandbox refuses to start («0x80070003») when the folder that holds a denied path does not exist, and then Codex
// opens no conversation at all. The first missing part is denied instead: nothing is there yet, and nothing can be made
// there. → null when the drive itself is missing.
export function deniable(dir, exists = fs.existsSync) {
  let at = path.resolve(String(dir)), up = path.dirname(at);
  while (!exists(up)) { if (up === path.dirname(up)) return null; at = up; up = path.dirname(at); }
  return at;
}

// The -c overrides for the three profiles and the sandbox of Windows («mxc» needs no installation and no administrator).
// `denied` are the closed folders; each profile is told to deny all of them. `git` ({ common, own }, git-barrier.mjs ›
// gitFolders) is the repository the agent works in: the workspace profile keeps .git read-only, so a commit could never be
// made without leaving the sandbox. The two that write get the repository's folder (and a worktree's own one, which the
// sandbox does not take from its parent) for writing, with its settings and hooks still closed: a hook or an alias left
// there would later run outside the sandbox, in Orb's own git commands. Checked with the sandbox of Codex 0.166.
// `publish`: the owner's message asks to publish. A command the owner approves may write outside the folder but keeps the
// network of its profile, so an approved push would reach nobody without it.
export function profileArgs({ denied = [], git = null, publish = false, win = process.platform === 'win32', exists = fs.existsSync } = {}) {
  const entries = (list, access) => [...new Set(list.filter((d) => typeof d === 'string' && d).map(profilePath))].map((d) => `${tomlString(d)}=${tomlString(access)}`);
  const deny = entries(denied.filter((d) => typeof d === 'string' && d).map((d) => deniable(d, exists)).filter(Boolean), 'deny');
  const repo = git?.common ? [...entries([git.common, ...(git.own && git.own !== git.common ? [git.own] : [])], 'write'), ...entries([path.join(git.common, 'config'), path.join(git.common, 'hooks')], 'read')] : [];
  const args = win ? ['-c', 'windows.sandbox="mxc"'] : [];
  for (const [id, base, writes] of [['orb_auto', ':workspace', true], ['orb_edit', ':workspace', true], ['orb_read', ':read-only', false]]) {
    args.push('-c', `permissions.${id}.extends=${tomlString(base)}`);
    if (id === 'orb_auto' || (publish && id === 'orb_edit')) args.push('-c', `permissions.${id}.network.enabled=true`);
    const table = [...(writes ? repo : []), ...deny];
    if (table.length) args.push('-c', `permissions.${id}.filesystem={${table.join(',')}}`);
  }
  return [...args, '-c', 'default_permissions="orb_edit"'];
}

// Windows refuses a command line over 32,767 characters, and the deny table goes once per profile. Arguments that would
// not fit (with room for the program, its own arguments and quoting) are not tried: Codex starts without the profiles
// and Orb's guard decides, as when a Codex does not know them.
const COMMAND_LINE_ROOM = 30000;
export const fitsCommandLine = (args, room = COMMAND_LINE_ROOM) => args.reduce((n, a) => n + String(a).length * 2 + 3, 0) <= room;

// Whether a Codex settings file narrows the environment its commands get to a list of names (`include_only`): Orb's own
// variables would then not reach them, so nothing that depends on one (git's push barrier) can be counted on.
export function narrowsEnvironment(files, read = (f) => fs.readFileSync(f, 'utf8')) {
  return files.some((f) => { try { return /^\s*(?:shell_environment_policy\.)?include_only\s*=\s*\[\s*[^\]\s]/m.test(read(f)); } catch { return false; } });
}

// The environment variables a command must keep (Codex drops names that look like keys unless they are set by name). One
// override per variable, so the user's own `shell_environment_policy.set` table stays as it is.
export const envArgs = (env) => Object.entries(env ?? {}).flatMap(([k, v]) => ['-c', `shell_environment_policy.set.${/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k)}=${tomlString(v)}`]);
