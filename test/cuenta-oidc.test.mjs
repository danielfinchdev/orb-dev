import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { startFakeOidc } from './fixtures/fake-oidc.mjs';
import { startLoopback } from '../src/domain/account/loopback.mjs';
import {
  OidcError, createPkce, randomUrlSafe, discover, buildAuthorizeUrl, parseCallback, exchangeCode, refresh, revoke,
  endSessionUrl, validateIdToken, createJwksGetter, checkEndpointUrl
} from '../src/domain/account/oidc.mjs';

const CLIENT = 'orb-desktop';
const secrets = [];

// Runs authorize in "the browser": follows the 302 to the loopback listener and returns the callback URL it saw.
async function signIn(fake, { tamperState } = {}) {
  const meta = await discover(fake.issuer);
  const lb = await startLoopback({ timeoutMs: 5000 });
  const pkce = await createPkce();
  const state = randomUrlSafe(16);
  const nonce = randomUrlSafe(16);
  secrets.push(pkce.verifier, state, nonce);
  const url = buildAuthorizeUrl(meta, { clientId: CLIENT, redirectUri: lb.redirectUri, state, nonce, challenge: pkce.challenge });
  const r = await fetch(url, { redirect: 'manual' });
  assert.equal(r.status, 302);
  let location = r.headers.get('location');
  if (tamperState) location = location.replace(/state=[^&]+/, 'state=forged');
  const hit = await fetch(location);
  assert.equal(hit.headers.get('cache-control'), 'no-store');
  const cb = await lb.wait();
  return { meta, lb, pkce, state, nonce, cb };
}

const code = async (fn) => { try { await fn(); } catch (e) { assert.ok(e instanceof OidcError, String(e)); return e; } assert.fail('expected OidcError'); };

test('pkce verifier and challenge are well formed', async () => {
  const p = await createPkce();
  assert.match(p.verifier, /^[A-Za-z0-9_-]{43,128}$/);
  assert.equal(p.method, 'S256');
  const { createHash } = await import('node:crypto');
  assert.equal(p.challenge, createHash('sha256').update(p.verifier).digest('base64url'));
});

test('happy path: authorize, callback, exchange, validate id token', async () => {
  const fake = await startFakeOidc();
  try {
    const s = await signIn(fake);
    assert.equal(fake.lastAuthorize.code_challenge, s.pkce.challenge);
    assert.equal(fake.lastAuthorize.code_challenge_method, 'S256');
    const { code: c } = parseCallback(s.cb.href, s.state);
    const tokens = await exchangeCode(s.meta, { clientId: CLIENT, code: c, redirectUri: s.lb.redirectUri, verifier: s.pkce.verifier, fetch });
    const claims = await validateIdToken(tokens.id_token, { issuer: fake.issuer, clientId: CLIENT, nonce: s.nonce, getKey: createJwksGetter(s.meta) });
    assert.equal(claims.sub, 'user-1');
    assert.equal(claims.email, 'user@example.test');
    assert.ok(tokens.refresh_token);
  } finally { await fake.close(); }
});

test('state mismatch and provider error are rejected', async () => {
  const fake = await startFakeOidc();
  try {
    const s = await signIn(fake, { tamperState: true });
    assert.equal((await code(() => parseCallback(s.cb.href, s.state))).code, 'state_mismatch');
    fake.mode = 'deny';
    const d = await signIn(fake);
    assert.equal((await code(() => parseCallback(d.cb.href, d.state))).code, 'access_denied');
    assert.equal((await code(() => parseCallback(`http://127.0.0.1/callback?state=${d.state}`, d.state))).code, 'missing_code');
  } finally { await fake.close(); }
});

for (const [mode, expected] of [
  ['wrongNonce', 'nonce_mismatch'], ['expired', 'token_expired'], ['wrongAudience', 'bad_audience'],
  ['wrongIssuer', 'bad_issuer'], ['badSignature', 'bad_signature'], ['algNone', 'bad_signature']
]) {
  test(`id token rejected: ${mode}`, async () => {
    const fake = await startFakeOidc({ mode });
    try {
      const s = await signIn(fake);
      const { code: c } = parseCallback(s.cb.href, s.state);
      const t = await exchangeCode(s.meta, { clientId: CLIENT, code: c, redirectUri: s.lb.redirectUri, verifier: s.pkce.verifier, fetch });
      secrets.push(c, t.id_token, t.access_token, t.refresh_token);
      const e = await code(() => validateIdToken(t.id_token, { issuer: fake.issuer, clientId: CLIENT, nonce: s.nonce, getKey: createJwksGetter(s.meta) }));
      assert.equal(e.code, expected);
    } finally { await fake.close(); }
  });
}

test('unknown kid triggers exactly one JWKS refetch', async () => {
  const fake = await startFakeOidc();
  try {
    fake.jwksEmptyResponses = 1;
    const s = await signIn(fake);
    const { code: c } = parseCallback(s.cb.href, s.state);
    const t = await exchangeCode(s.meta, { clientId: CLIENT, code: c, redirectUri: s.lb.redirectUri, verifier: s.pkce.verifier, fetch });
    await validateIdToken(t.id_token, { issuer: fake.issuer, clientId: CLIENT, nonce: s.nonce, getKey: createJwksGetter(s.meta) });
    assert.equal(fake.counters.jwks, 2);
    // A kid that never shows up must not loop: one initial fetch plus one refetch, then failure.
    fake.counters.jwks = 0;
    fake.jwksEmptyResponses = 99;
    const e = await code(() => validateIdToken(t.id_token, { issuer: fake.issuer, clientId: CLIENT, nonce: s.nonce, getKey: createJwksGetter(s.meta) }));
    assert.equal(e.code, 'bad_signature');
    assert.equal(fake.counters.jwks, 2);
  } finally { await fake.close(); }
});

test('token endpoint rejects a wrong verifier and a reused code', async () => {
  const fake = await startFakeOidc();
  try {
    const s = await signIn(fake);
    const { code: c } = parseCallback(s.cb.href, s.state);
    const other = await createPkce();
    const e = await code(() => exchangeCode(s.meta, { clientId: CLIENT, code: c, redirectUri: s.lb.redirectUri, verifier: other.verifier, fetch }));
    assert.equal(e.code, 'invalid_grant');
    const again = await code(() => exchangeCode(s.meta, { clientId: CLIENT, code: c, redirectUri: s.lb.redirectUri, verifier: s.pkce.verifier, fetch }));
    assert.equal(again.code, 'invalid_grant');
  } finally { await fake.close(); }
});

test('refresh rotates; revoked or old refresh token gives invalid_grant', async () => {
  const fake = await startFakeOidc();
  try {
    const s = await signIn(fake);
    const { code: c } = parseCallback(s.cb.href, s.state);
    const t1 = await exchangeCode(s.meta, { clientId: CLIENT, code: c, redirectUri: s.lb.redirectUri, verifier: s.pkce.verifier, fetch });
    const t2 = await refresh(s.meta, { clientId: CLIENT, refreshToken: t1.refresh_token, fetch });
    assert.notEqual(t2.refresh_token, t1.refresh_token);
    assert.equal((await code(() => refresh(s.meta, { clientId: CLIENT, refreshToken: t1.refresh_token, fetch }))).code, 'invalid_grant');
    fake.revokeRefreshToken(t2.refresh_token);
    assert.equal((await code(() => refresh(s.meta, { clientId: CLIENT, refreshToken: t2.refresh_token, fetch }))).code, 'invalid_grant');
    const t3 = await refresh(s.meta, { clientId: CLIENT, refreshToken: (await (async () => {
      const s2 = await signIn(fake);
      const r = await exchangeCode(s2.meta, { clientId: CLIENT, code: parseCallback(s2.cb.href, s2.state).code, redirectUri: s2.lb.redirectUri, verifier: s2.pkce.verifier, fetch });
      return r;
    })()).refresh_token, fetch });
    await revoke(s.meta, { clientId: CLIENT, token: t3.refresh_token, fetch });
    assert.ok(fake.revoked.has(t3.refresh_token));
    const u = new URL(endSessionUrl(s.meta, { clientId: CLIENT, idTokenHint: 'x', postLogoutRedirectUri: 'http://127.0.0.1/' }));
    assert.equal(u.searchParams.get('client_id'), CLIENT);
    assert.equal(endSessionUrl({}, { clientId: CLIENT }), null);
  } finally { await fake.close(); }
});

test('offline provider maps to "offline" quickly', async () => {
  const srv = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => srv.once('listening', r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  const t0 = Date.now();
  const e = await code(() => discover(`http://127.0.0.1:${port}`, { timeoutMs: 8000 }));
  assert.equal(e.code, 'offline');
  assert.ok(Date.now() - t0 < 3000);
});

test('loopback ignores other paths and methods, then times out', async () => {
  const lb = await startLoopback({ timeoutMs: 400 });
  assert.equal((await fetch(`http://127.0.0.1:${lb.port}/other?code=x`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${lb.port}/callback`, { method: 'POST' })).status, 405);
  const e = await code(() => lb.wait());
  assert.equal(e.code, 'timeout');
});

test('loopback serves a self-contained page with privacy headers', async () => {
  const lb = await startLoopback({ timeoutMs: 5000 });
  const r = await fetch(`${lb.redirectUri}?code=a&state=b`);
  assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
  const html = await r.text();
  assert.match(html, /Ya puedes volver a Orb/);
  assert.doesNotMatch(html, /https?:\/\//);
  assert.equal((await lb.wait()).searchParams.get('code'), 'a');
});

test('https is enforced for non-loopback issuers', async () => {
  const noNet = async () => { throw new Error('no network expected'); };
  assert.equal((await code(() => discover('http://auth.example.com', { fetch: noNet }))).code, 'bad_discovery');
  assert.throws(() => checkEndpointUrl('http://auth.example.com/token', new URL('https://auth.example.com')), OidcError);
  assert.throws(() => checkEndpointUrl('http://evil.example.com/token', new URL('http://127.0.0.1:1')), OidcError);
  assert.equal(checkEndpointUrl('http://127.0.0.1:5/token', new URL('http://127.0.0.1:5')), 'http://127.0.0.1:5/token');
});

test('discovery rejects an issuer mismatch', async () => {
  const fake = await startFakeOidc();
  try {
    const e = await code(() => discover(`${fake.issuer}/`, { fetch }));
    assert.equal(e.code, 'bad_discovery');
  } finally { await fake.close(); }
});

test('error messages never contain secrets', () => {
  const errs = [];
  const state = 'STATE-SECRET-123';
  for (const url of [
    `http://127.0.0.1/callback?code=CODE-SECRET&state=forged`,
    `http://127.0.0.1/callback?error=access_denied&state=${state}`,
    `http://127.0.0.1/callback?error=${'CODE-SECRET'}&state=${state}`,
    `http://127.0.0.1/callback?state=${state}`
  ]) {
    try { parseCallback(url, state); } catch (e) { errs.push(e); }
  }
  assert.equal(errs.length, 4);
  for (const e of errs) for (const s of ['CODE-SECRET', state, ...secrets]) {
    assert.ok(!e.message.includes(s) && !e.code.includes(s));
  }
});
