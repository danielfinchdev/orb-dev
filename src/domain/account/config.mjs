// The only place that decides which provider the optional Orb account talks to. Empty means "no account offered":
// nothing is hard-coded, a tenant is chosen by the settings table or, for tests, by the environment.

// Redirect URIs must be registered at the provider up front, so the loopback listener only tries these fixed ports.
export const DEFAULT_LOOPBACK_PORTS = Object.freeze([47811, 47812, 47813]);

export function loopbackPorts(env = process.env) {
  const raw = String(env.ORB_ACCOUNT_PORTS || '').trim();
  if (!raw) return [...DEFAULT_LOOPBACK_PORTS];
  const ports = raw.split(',').map((p) => Number(p.trim())).filter((p) => Number.isInteger(p) && p > 0 && p < 65536);
  return ports.length ? ports : [...DEFAULT_LOOPBACK_PORTS];
}

export function accountConfig(board, env = process.env) {
  const read = (key) => { try { return String(board?.setting?.(key) ?? '').trim(); } catch { return ''; } };
  return {
    issuer: String(env.ORB_ACCOUNT_ISSUER || '').trim() || read('account.issuer'),
    clientId: String(env.ORB_ACCOUNT_CLIENT_ID || '').trim() || read('account.clientId'),
    ports: loopbackPorts(env)
  };
}
