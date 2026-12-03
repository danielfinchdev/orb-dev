// The only place that decides which provider the optional Orb account talks to. Empty means "no account offered":
// nothing is hard-coded, a tenant is chosen by the settings table or, for tests, by the environment.
export function accountConfig(board, env = process.env) {
  const read = (key) => { try { return String(board?.setting?.(key) ?? '').trim(); } catch { return ''; } };
  return {
    issuer: String(env.ORB_ACCOUNT_ISSUER || '').trim() || read('account.issuer'),
    clientId: String(env.ORB_ACCOUNT_CLIENT_ID || '').trim() || read('account.clientId')
  };
}
