// The permissions profiles Orb gives Codex through the command line (nothing is written to the user's config): a
// profile is a built-in base (workspace or read-only) plus a deny entry for each closed folder, so that no program a
// command starts can read or change them, and, in «Automático» only, the network. They are named here and chosen per turn.
import path from 'node:path';

export const PROFILE_OF = Object.freeze({ auto: 'orb_auto', editar: 'orb_edit', preguntar: 'orb_read', plan: 'orb_read', leer: 'orb_read' });

// A TOML basic string. Paths are written with forward slashes, so what is left to escape is the quote, the backslash and
// control characters; any other character (spaces, parentheses, accents) goes through as it is.
export const tomlString = (text) => `"${String(text).replace(/[\\"\u0000-\u001f\u007f]/g, (c) => ({ '\\': '\\\\', '"': '\\"', '\n': '\\n', '\r': '\\r', '\t': '\\t', '\b': '\\b', '\f': '\\f' }[c] ?? `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))}"`;

// A folder as Codex's profile names it: absolute, forward slashes, no trailing slash.
export const profilePath = (dir) => path.resolve(String(dir)).replace(/\\/g, '/').replace(/(?<=.)\/+$/, '');

// The -c overrides for the three profiles and the sandbox of Windows («mxc» needs no installation and no administrator).
// `denied` are the closed folders; each profile is told to deny all of them.
export function profileArgs({ denied = [], win = process.platform === 'win32' } = {}) {
  const deny = [...new Set(denied.filter((d) => typeof d === 'string' && d).map(profilePath))];
  const table = deny.length ? `{${deny.map((d) => `${tomlString(d)}="deny"`).join(',')}}` : null;
  const args = win ? ['-c', 'windows.sandbox="mxc"'] : [];
  for (const [id, base, network] of [['orb_auto', ':workspace', true], ['orb_edit', ':workspace', false], ['orb_read', ':read-only', false]]) {
    args.push('-c', `permissions.${id}.extends=${tomlString(base)}`);
    if (network) args.push('-c', `permissions.${id}.network.enabled=true`);
    if (table) args.push('-c', `permissions.${id}.filesystem=${table}`);
  }
  return [...args, '-c', 'default_permissions="orb_edit"'];
}

// The environment variables a command must keep (Codex drops names that look like keys unless they are set by name).
export const envArgs = (env) => (Object.keys(env ?? {}).length ? ['-c', `shell_environment_policy.set={${Object.entries(env).map(([k, v]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : tomlString(k)}=${tomlString(v)}`).join(',')}}`] : []);
