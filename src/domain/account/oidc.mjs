// OIDC public-client core (Authorization Code + PKCE S256, RFC 7636 / RFC 8252) for the optional Orb account.
// Platform-neutral on purpose: only WebCrypto, TextEncoder and an injected fetch, so it can be ported 1:1 to Kotlin.
// Nothing here logs, and no error message ever carries a token, code, verifier, state or nonce.

export class OidcError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'OidcError';
    this.code = code;
  }
}

const DEFAULT_TIMEOUT_MS = 10000;
const DEFAULT_SCOPE = 'openid profile email offline_access';
const enc = new TextEncoder();

export function b64urlEncode(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlDecode(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomUrlSafe(bytes = 32) {
  return b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function createPkce() {
  const verifier = randomUrlSafe(32);
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(verifier));
  return { verifier, challenge: b64urlEncode(new Uint8Array(digest)), method: 'S256' };
}

// Compares without early exit on the first differing character.
export function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  let diff = a.length ^ b.length;
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  return diff === 0;
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

function isLoopbackUrl(u) {
  return LOOPBACK_HOSTS.has(u.hostname);
}

// https is mandatory except when the issuer itself is loopback (local test provider).
export function checkEndpointUrl(value, issuerUrl) {
  let u;
  try { u = new URL(value); } catch { throw new OidcError('bad_discovery', 'Invalid endpoint URL'); }
  if (u.protocol === 'https:') return value;
  if (u.protocol === 'http:' && isLoopbackUrl(issuerUrl) && isLoopbackUrl(u)) return value;
  throw new OidcError('bad_discovery', 'Endpoint must use https');
}

async function request(fetchFn, url, init, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    return await fetchFn(url, { ...init, signal: ctl.signal });
  } catch (e) {
    if (ctl.signal.aborted) throw new OidcError('timeout', 'The provider did not answer in time');
    throw new OidcError('offline', 'Could not reach the provider');
  } finally {
    clearTimeout(timer);
  }
}

async function readJson(res) {
  try { return await res.json(); } catch { return null; }
}

// Only the standard `error` code string of a provider body is ever surfaced.
function standardError(body) {
  const e = body && typeof body.error === 'string' ? body.error : '';
  return /^[a-z_]{1,40}$/.test(e) ? e : '';
}

export async function discover(issuer, { fetch: fetchFn = globalThis.fetch, timeoutMs } = {}) {
  let issuerUrl;
  try { issuerUrl = new URL(issuer); } catch { throw new OidcError('bad_discovery', 'Invalid issuer'); }
  if (issuerUrl.protocol !== 'https:' && !(issuerUrl.protocol === 'http:' && isLoopbackUrl(issuerUrl))) {
    throw new OidcError('bad_discovery', 'Issuer must use https');
  }
  if (issuerUrl.search || issuerUrl.hash || issuer.includes('?') || issuer.includes('#')) throw new OidcError('bad_discovery', 'Issuer must not carry a query or fragment');
  const base = issuer.replace(/\/+$/, '');
  const res = await request(fetchFn, `${base}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } }, timeoutMs);
  if (!res.ok) throw new OidcError('bad_discovery', 'Discovery document unavailable');
  const doc = await readJson(res);
  if (!doc || typeof doc !== 'object') throw new OidcError('bad_discovery', 'Discovery document is not JSON');
  if (doc.issuer !== issuer) throw new OidcError('bad_discovery', 'Issuer in discovery does not match');
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri']) {
    if (typeof doc[k] !== 'string') throw new OidcError('bad_discovery', `Discovery lacks ${k}`);
  }
  if (Array.isArray(doc.code_challenge_methods_supported) && !doc.code_challenge_methods_supported.includes('S256')) {
    throw new OidcError('bad_discovery', 'Provider does not support PKCE S256');
  }
  const meta = { issuer: doc.issuer };
  for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri', 'revocation_endpoint', 'end_session_endpoint', 'device_authorization_endpoint']) {
    if (doc[k] != null) meta[k] = checkEndpointUrl(doc[k], issuerUrl);
  }
  return meta;
}

export function buildAuthorizeUrl(meta, { clientId, redirectUri, scope = DEFAULT_SCOPE, state, nonce, challenge }) {
  const u = new URL(meta.authorization_endpoint);
  const q = u.searchParams;
  q.set('response_type', 'code');
  q.set('client_id', clientId);
  q.set('redirect_uri', redirectUri);
  q.set('scope', scope);
  q.set('state', state);
  q.set('nonce', nonce);
  q.set('code_challenge', challenge);
  q.set('code_challenge_method', 'S256');
  return u.toString();
}

// `expectedIssuer` applies the RFC 9207 check: when the provider names itself in the response, it must be the one we asked.
export function parseCallback(url, expectedState, expectedIssuer) {
  const q = new URL(url).searchParams;
  // State is checked first so a forged redirect cannot make us act on its error or code.
  if (!constantTimeEqual(q.get('state') || '', expectedState || '') || !expectedState) {
    throw new OidcError('state_mismatch', 'The sign-in response does not match this request');
  }
  if (q.has('iss') && (!expectedIssuer || !constantTimeEqual(q.get('iss'), expectedIssuer))) {
    throw new OidcError('issuer_mismatch', 'The sign-in response comes from another issuer');
  }
  const err = q.get('error');
  if (err) {
    const std = /^[a-z_]{1,40}$/.test(err) ? err : 'unknown';
    throw new OidcError(std === 'access_denied' ? 'access_denied' : 'provider_error', `The provider returned an error (${std})`);
  }
  const code = q.get('code');
  if (!code) throw new OidcError('missing_code', 'The sign-in response has no code');
  return { code };
}

async function tokenRequest(meta, fields, fetchFn, timeoutMs) {
  const res = await request(fetchFn, meta.token_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams(fields).toString()
  }, timeoutMs);
  const body = await readJson(res);
  if (!res.ok) {
    const std = standardError(body);
    if (std === 'invalid_grant') throw new OidcError('invalid_grant', 'The grant is invalid, expired or revoked');
    throw new OidcError('provider_error', `Token request failed${std ? ` (${std})` : ''}`);
  }
  if (!body || typeof body.access_token !== 'string') throw new OidcError('provider_error', 'Malformed token response');
  return body;
}

export function exchangeCode(meta, { clientId, code, redirectUri, verifier, fetch: fetchFn = globalThis.fetch, timeoutMs }) {
  return tokenRequest(meta, {
    grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirectUri, code_verifier: verifier
  }, fetchFn, timeoutMs);
}

export function refresh(meta, { clientId, refreshToken, fetch: fetchFn = globalThis.fetch, timeoutMs }) {
  return tokenRequest(meta, { grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken }, fetchFn, timeoutMs);
}

export async function revoke(meta, { clientId, token, fetch: fetchFn = globalThis.fetch, timeoutMs }) {
  if (!meta.revocation_endpoint) return false;
  const res = await request(fetchFn, meta.revocation_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token, token_type_hint: 'refresh_token', client_id: clientId }).toString()
  }, timeoutMs);
  if (!res.ok) throw new OidcError('provider_error', 'Revocation failed');
  return true;
}

export function endSessionUrl(meta, { clientId, idTokenHint, postLogoutRedirectUri } = {}) {
  if (!meta.end_session_endpoint) return null;
  const u = new URL(meta.end_session_endpoint);
  u.searchParams.set('client_id', clientId);
  if (idTokenHint) u.searchParams.set('id_token_hint', idTokenHint);
  if (postLogoutRedirectUri) u.searchParams.set('post_logout_redirect_uri', postLogoutRedirectUri);
  return u.toString();
}

// Cached JWKS reader; `refresh=true` forces a refetch (key rotation).
// Keys only ever come from the discovery `jwks_uri`, and a cached set is dropped after `maxAgeMs` (24 h by default).
export const JWKS_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export function createJwksGetter(meta, { fetch: fetchFn = globalThis.fetch, timeoutMs, now = Date.now, maxAgeMs = JWKS_MAX_AGE_MS } = {}) {
  let keys = null;
  let fetchedAt = 0;
  return async function getKey(kid, forceRefresh = false, alg) {
    if (!keys || forceRefresh || now() - fetchedAt >= maxAgeMs) {
      const res = await request(fetchFn, meta.jwks_uri, { headers: { accept: 'application/json' } }, timeoutMs);
      const body = res.ok ? await readJson(res) : null;
      if (!body || !Array.isArray(body.keys)) throw new OidcError('provider_error', 'Key set unavailable');
      keys = body.keys;
      fetchedAt = now();
    }
    return keys.find((k) => k.kid === kid && keyFits(k, alg)) || null;
  };
}

function parseJwt(token) {
  const parts = typeof token === 'string' ? token.split('.') : [];
  if (parts.length !== 3) throw new OidcError('bad_signature', 'Malformed ID token');
  try {
    const dec = (s) => JSON.parse(new TextDecoder().decode(b64urlDecode(s)));
    const header = dec(parts[0]); const claims = dec(parts[1]);
    if (!header || typeof header !== 'object' || !claims || typeof claims !== 'object') throw new Error('shape');
    return { header, claims, signed: enc.encode(`${parts[0]}.${parts[1]}`), sig: b64urlDecode(parts[2]) };
  } catch {
    throw new OidcError('bad_signature', 'Malformed ID token');
  }
}

// A key must be meant for signatures and match the algorithm of the token header (kty, curve and any `alg` it declares).
function keyFits(jwk, alg) {
  if (!jwk || typeof jwk !== 'object' || jwk.use === 'enc') return false;
  if (alg === undefined) return true;
  if (jwk.alg !== undefined && jwk.alg !== alg) return false;
  if (alg === 'RS256') return jwk.kty === 'RSA';
  if (alg === 'ES256') return jwk.kty === 'EC' && jwk.crv === 'P-256';
  return false;
}

async function verifySignature(alg, jwk, signed, sig) {
  const algo = alg === 'RS256'
    ? { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }
    : { name: 'ECDSA', namedCurve: 'P-256' };
  try {
    const key = await crypto.subtle.importKey('jwk', jwk, algo, false, ['verify']);
    return await crypto.subtle.verify(alg === 'RS256' ? algo : { name: 'ECDSA', hash: 'SHA-256' }, key, sig, signed);
  } catch {
    return false;
  }
}

// `now` is epoch milliseconds (Date.now()), `jwks` a { keys } set or `getKey(kid, forceRefresh, alg)` an async lookup.
// `skipNonce` is for tokens that carry no nonce by design (refresh, device flow); a code-flow sign-in never sets it.
export async function validateIdToken(idToken, { issuer, clientId, nonce, jwks, getKey, now = Date.now(), skewSec = 120, skipNonce = false } = {}) {
  if (typeof issuer !== 'string' || !issuer || typeof clientId !== 'string' || !clientId) {
    throw new OidcError('bad_config', 'Issuer and client id are required to validate an ID token');
  }
  const { header, claims, signed, sig } = parseJwt(idToken);
  if (header.alg !== 'RS256' && header.alg !== 'ES256') throw new OidcError('bad_signature', 'Unsupported signing algorithm');
  const lookup = getKey || (async (kid, _force, alg) => (jwks?.keys || []).find((k) => k.kid === kid && keyFits(k, alg)) || null);
  let jwk = await lookup(header.kid, false, header.alg);
  // A single refetch covers key rotation without letting a bad kid cause repeated requests.
  if (!jwk && getKey) jwk = await lookup(header.kid, true, header.alg);
  if (!jwk || !keyFits(jwk, header.alg)) throw new OidcError('bad_signature', 'Signing key not found');
  if (!(await verifySignature(header.alg, jwk, signed, sig))) throw new OidcError('bad_signature', 'ID token signature is invalid');

  if (claims.iss !== issuer) throw new OidcError('bad_issuer', 'ID token issuer is not the expected one');
  // Exactly one audience, and it is this client: a token minted for several parties is never accepted.
  const aud = typeof claims.aud === 'string' ? [claims.aud] : claims.aud;
  if (!Array.isArray(aud) || aud.length !== 1 || aud[0] !== clientId) throw new OidcError('bad_audience', 'ID token is not meant for this client');
  if (claims.azp != null && claims.azp !== clientId) throw new OidcError('bad_audience', 'ID token authorized party is wrong');
  const nowSec = Math.floor(now / 1000);
  // exp beyond year ~5138 is a milliseconds value, not a lifetime: never accept it as "valid for ever".
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp) || claims.exp > 1e11) throw new OidcError('bad_claims', 'ID token expiry is malformed');
  if (claims.exp <= nowSec - skewSec) throw new OidcError('token_expired', 'ID token has expired');
  if (typeof claims.iat !== 'number' || !Number.isFinite(claims.iat)) throw new OidcError('bad_claims', 'ID token has no issue time');
  if (claims.iat > nowSec + skewSec) throw new OidcError('token_expired', 'ID token was issued in the future');
  if (claims.nbf !== undefined && (typeof claims.nbf !== 'number' || claims.nbf > nowSec + skewSec)) throw new OidcError('token_expired', 'ID token is not valid yet');
  if (!skipNonce && (!nonce || !constantTimeEqual(typeof claims.nonce === 'string' ? claims.nonce : '', nonce))) {
    throw new OidcError('nonce_mismatch', 'ID token does not belong to this sign-in');
  }
  return claims;
}

// RFC 8628 device authorization grant: the fallback when no loopback port can be bound.
export async function startDeviceAuthorization(meta, { clientId, scope = DEFAULT_SCOPE, fetch: fetchFn = globalThis.fetch, timeoutMs } = {}) {
  if (!meta.device_authorization_endpoint) throw new OidcError('device_flow_unavailable', 'The provider offers no device sign-in');
  const res = await request(fetchFn, meta.device_authorization_endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, scope }).toString()
  }, timeoutMs);
  const body = await readJson(res);
  if (!res.ok) throw new OidcError('provider_error', `Device authorization failed${standardError(body) ? ` (${standardError(body)})` : ''}`);
  const issuerUrl = new URL(meta.issuer);
  const str = (v) => (typeof v === 'string' && v ? v : '');
  const deviceCode = str(body?.device_code); const userCode = str(body?.user_code);
  const verificationUri = str(body?.verification_uri || body?.verification_url);
  if (!deviceCode || !userCode || !verificationUri) throw new OidcError('provider_error', 'Malformed device authorization response');
  const complete = str(body.verification_uri_complete);
  const expiresIn = Number(body.expires_in);
  const interval = Number(body.interval);
  return {
    deviceCode, userCode,
    verificationUri: checkEndpointUrl(verificationUri, issuerUrl),
    verificationUriComplete: complete ? checkEndpointUrl(complete, issuerUrl) : '',
    expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 900,
    interval: Number.isFinite(interval) && interval > 0 ? interval : 5
  };
}

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(new OidcError('cancelled')); return; }
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(timer); reject(new OidcError('cancelled')); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

const MAX_POLL_NETWORK_FAILURES = 3;

// Polls the token endpoint until the user approves, denies, the code expires or `signal` aborts.
// `sleep(ms, signal)` is injectable so tests do not wait for real intervals.
export async function pollDeviceToken(meta, { clientId, deviceCode, interval = 5, expiresIn = 900, fetch: fetchFn = globalThis.fetch, signal, sleep = defaultSleep, timeoutMs } = {}) {
  let waited = 0;
  let wait = interval;
  let failures = 0;
  for (;;) {
    if (signal?.aborted) throw new OidcError('cancelled');
    await sleep(wait * 1000, signal);
    if (signal?.aborted) throw new OidcError('cancelled');
    waited += wait;
    let res;
    try {
      res = await request(fetchFn, meta.token_endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:device_code', device_code: deviceCode, client_id: clientId }).toString()
      }, timeoutMs);
    } catch (e) {
      // A network blip while the user is typing the code must not end the sign-in.
      if (++failures >= MAX_POLL_NETWORK_FAILURES) throw e;
      if (waited >= expiresIn) throw new OidcError('expired_token', 'The device code expired');
      continue;
    }
    failures = 0;
    const body = await readJson(res);
    if (res.ok) {
      if (!body || typeof body.access_token !== 'string') throw new OidcError('provider_error', 'Malformed token response');
      return body;
    }
    const std = standardError(body);
    if (std === 'slow_down') wait += 5;
    else if (std === 'access_denied') throw new OidcError('access_denied', 'The sign-in was denied');
    else if (std === 'expired_token') throw new OidcError('expired_token', 'The device code expired');
    else if (std !== 'authorization_pending') throw new OidcError('provider_error', `Token request failed${std ? ` (${std})` : ''}`);
    if (waited >= expiresIn) throw new OidcError('expired_token', 'The device code expired');
  }
}
