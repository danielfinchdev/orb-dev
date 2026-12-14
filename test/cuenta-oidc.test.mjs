import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { generateKeyPairSync, createSign } from 'node:crypto';
import { startFakeOidc, freePorts, occupyPorts } from './fixtures/fake-oidc.mjs';
import { startLoopback } from '../src/domain/account/loopback.mjs';
import {
  OidcError, createPkce, randomUrlSafe, discover, buildAuthorizeUrl, parseCallback, exchangeCode, refresh, revoke,
  endSessionUrl, validateIdToken, createJwksGetter, checkEndpointUrl, startDeviceAuthorization, pollDeviceToken
} from '../src/domain/account/oidc.mjs';

const CLIENT = 'orb-desktop';
const secrets = [];

// Runs authorize in "the browser": follows the 302 to the loopback listener and returns the callback URL it saw.
async function signIn(fake, { tamperState } = {}) {
  const meta = await discover(fake.issuer);
  const pkce = await createPkce();
  const state = randomUrlSafe(16);
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: state, timeoutMs: 5000 });
  const nonce = randomUrlSafe(16);
  secrets.push(pkce.verifier, state, nonce);
  const url = buildAuthorizeUrl(meta, { clientId: CLIENT, redirectUri: lb.redirectUri, state, nonce, challenge: pkce.challenge });
  const r = await fetch(url, { redirect: 'manual' });
  assert.equal(r.status, 302);
  let location = r.headers.get('location');
  const hit = await fetch(location);
  assert.equal(hit.headers.get('cache-control'), 'no-store');
  const cb = await lb.wait();
  // A forged state never reaches the callback through the listener, so tampering happens on what it returned.
  if (tamperState) return { meta, lb, pkce, state, nonce, cb: new URL(cb.href.replace(/state=[^&]+/, 'state=forged')) };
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
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: 'S', timeoutMs: 400 });
  assert.equal((await fetch(`http://127.0.0.1:${lb.port}/other?code=x`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${lb.port}/callback`, { method: 'POST' })).status, 405);
  const e = await code(() => lb.wait());
  assert.equal(e.code, 'timeout');
});

test('loopback serves a self-contained page with privacy headers', async () => {
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: 'b', timeoutMs: 5000 });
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

// ---- loopback hardening ----

const rawRequest = (port, text) => new Promise((resolve, reject) => {
  const sock = net.connect(port, '127.0.0.1', () => sock.write(text));
  let out = '';
  sock.on('data', (d) => { out += d; });
  sock.on('close', () => resolve(out));
  sock.on('error', reject);
  setTimeout(() => sock.destroy(), 1500);
});

const withHost = (port, host, path) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path, headers: { host } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); }).on('error', reject);
});

test('loopback survives a malformed request-target and keeps waiting', async () => {
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: 'S', timeoutMs: 5000 });
  const out = await rawRequest(lb.port, `GET http://[ HTTP/1.1\r\nHost: 127.0.0.1:${lb.port}\r\nConnection: close\r\n\r\n`);
  assert.match(out, /^HTTP\/1\.1 400/);
  assert.equal((await fetch(`${lb.redirectUri}?code=c&state=S`)).status, 200);
  assert.equal((await lb.wait()).searchParams.get('code'), 'c');
});

test('closing the loopback before a callback rejects wait() with cancelled', async () => {
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: 'S', timeoutMs: 5000 });
  const pending = lb.wait();
  lb.close();
  assert.equal((await code(() => pending)).code, 'cancelled');
});

test('a forged callback (wrong or missing state) does not consume the listener', async () => {
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: 'GOOD-STATE', timeoutMs: 5000 });
  for (const q of ['code=evil&state=BAD', 'code=evil', 'error=access_denied']) {
    const r = await fetch(`${lb.redirectUri}?${q}`);
    assert.equal(r.status, 400);
    const body = await r.text();
    assert.doesNotMatch(body, /volver a Orb|return to Orb/);
  }
  const real = await fetch(`${lb.redirectUri}?code=real&state=GOOD-STATE`);
  assert.equal(real.status, 200);
  assert.equal((await lb.wait()).searchParams.get('code'), 'real');
});

test('loopback rejects a Host header other than 127.0.0.1:port', async () => {
  const lb = await startLoopback({ ports: await freePorts(1), expectedState: 'S', timeoutMs: 5000 });
  assert.equal(await withHost(lb.port, `evil.example:${lb.port}`, '/callback?code=x&state=S'), 400);
  assert.equal(await withHost(lb.port, `localhost:${lb.port}`, '/callback?code=x&state=S'), 400);
  assert.equal(await withHost(lb.port, `127.0.0.1:${lb.port}`, '/callback?code=ok&state=S'), 200);
  assert.equal((await lb.wait()).searchParams.get('code'), 'ok');
});

test('loopback binds the first free port of the list and skips busy ones', async () => {
  const [a, b, c] = await freePorts(3);
  const release = await occupyPorts([a]);
  const lb = await startLoopback({ ports: [a, b, c], expectedState: 'S', timeoutMs: 5000 });
  assert.equal(lb.port, b);
  assert.equal(lb.redirectUri, `http://127.0.0.1:${b}/callback`);
  lb.close();
  await release();
});

test('loopback with every port busy fails with loopback_unavailable', async () => {
  const ports = await freePorts(3);
  const release = await occupyPorts(ports);
  const e = await code(() => startLoopback({ ports, expectedState: 'S' }));
  assert.equal(e.code, 'loopback_unavailable');
  await release();
});

// ---- ID token validation edge cases ----

const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 });
const rsaJwk = { ...rsa.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
const ec = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const ecJwk = { ...ec.publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig' };
const NOW = 1_800_000_000_000; // fixed clock, epoch ms
const nowSec = NOW / 1000;
const ISS = 'https://issuer.example.test';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
function mint(claims, { header = {}, key = rsa.privateKey, alg = 'RS256' } = {}) {
  const h = b64({ alg, typ: 'JWT', kid: 'k1', ...header });
  const p = b64({ iss: ISS, sub: 'u', aud: CLIENT, iat: nowSec, exp: nowSec + 600, nonce: 'N', ...claims });
  const sig = alg === 'RS256' ? createSign('RSA-SHA256').update(`${h}.${p}`).sign(key)
    : createSign('SHA256').update(`${h}.${p}`).sign({ key, dsaEncoding: 'ieee-p1363' });
  return `${h}.${p}.${sig.toString('base64url')}`;
}
const check = (token, extra = {}, jwk = rsaJwk) => validateIdToken(token, { issuer: ISS, clientId: CLIENT, nonce: 'N', jwks: { keys: [jwk] }, now: NOW, ...extra });
const rejects = async (promise, expected) => { assert.equal((await code(() => promise)).code, expected); };

test('validateIdToken accepts a well formed RS256 and ES256 token', async () => {
  assert.equal((await check(mint({}))).sub, 'u');
  assert.equal((await check(mint({}, { key: ec.privateKey, alg: 'ES256' }), {}, ecJwk)).sub, 'u');
});

test('validateIdToken requires a non-empty issuer and client id', async () => {
  const t = mint({});
  await rejects(check(t, { issuer: '' }), 'bad_config');
  await rejects(check(t, { issuer: undefined }), 'bad_config');
  await rejects(check(t, { clientId: '' }), 'bad_config');
  await rejects(check(t, { clientId: undefined }), 'bad_config');
});

test('validateIdToken rejects a key whose alg or type does not fit the header', async () => {
  await rejects(check(mint({}), {}, { ...rsaJwk, alg: 'RS384' }), 'bad_signature');
  await rejects(check(mint({}), {}, ecJwk), 'bad_signature'); // EC key for an RS256 header
  await rejects(check(mint({}), {}, { ...rsaJwk, use: 'enc' }), 'bad_signature');
  await rejects(check(mint({}, { key: ec.privateKey, alg: 'ES256' }), {}, rsaJwk), 'bad_signature');
  const hs = mint({}, { header: { alg: 'HS256' } });
  await rejects(check(hs), 'bad_signature');
});

test('validateIdToken enforces iat, nbf, exp and azp', async () => {
  const skew = 120;
  assert.ok(await check(mint({ iat: nowSec + skew })), 'iat exactly at the skew boundary is fine');
  await rejects(check(mint({ iat: nowSec + skew + 1 })), 'token_expired');
  await rejects(check(mint({ iat: undefined })), 'bad_claims');
  await rejects(check(mint({ iat: String(nowSec) })), 'bad_claims');
  await rejects(check(mint({ exp: nowSec * 1000 })), 'bad_claims'); // a milliseconds exp
  await rejects(check(mint({ exp: nowSec - skew })), 'token_expired');
  assert.ok(await check(mint({ nbf: nowSec - 10 })));
  assert.ok(await check(mint({ nbf: nowSec + skew })));
  await rejects(check(mint({ nbf: nowSec + skew + 1 })), 'token_expired');
  await rejects(check(mint({ azp: 'another-client' })), 'bad_audience'); // single aud, azp present
  assert.ok(await check(mint({ azp: CLIENT })));
  await rejects(check(mint({ aud: [CLIENT, 'other'] })), 'bad_audience'); // more than one audience is never accepted
  await rejects(check(mint({ aud: [CLIENT, 'other'], azp: CLIENT })), 'bad_audience');
  await rejects(check(mint({ aud: [] })), 'bad_audience');
  await rejects(check(mint({ aud: undefined })), 'bad_audience');
  assert.ok(await check(mint({ aud: [CLIENT] })));
  assert.ok(await check(mint({ aud: [CLIENT], azp: CLIENT })));
});

test('iss must equal the configured issuer exactly, trailing slash included', async () => {
  const slash = 'https://auth.example.test/';
  assert.ok(await check(mint({ iss: slash }), { issuer: slash }));
  await rejects(check(mint({ iss: 'https://auth.example.test' }), { issuer: slash }), 'bad_issuer');
  await rejects(check(mint({ iss: slash }), { issuer: 'https://auth.example.test' }), 'bad_issuer');
});

test('JOSE jwk, jku, x5u and x5c headers are ignored: a token signed with an attacker key is rejected', async () => {
  const attacker = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const attackerJwk = { ...attacker.publicKey.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256' };
  const t = mint({}, { key: attacker.privateKey, header: { jwk: attackerJwk, jku: 'https://evil.example/jwks', x5u: 'https://evil.example/c', x5c: ['AAAA'] } });
  await rejects(check(t), 'bad_signature');
});

test('the JWKS cache expires after 24 h and an unknown kid costs one refetch', async () => {
  let clock = 1_000_000;
  let fetches = 0;
  const doc = async () => { fetches++; return { ok: true, json: async () => ({ keys: [rsaJwk] }) }; };
  const getKey = createJwksGetter({ jwks_uri: 'https://x.example/jwks' }, { fetch: doc, now: () => clock });
  await getKey('k1', false, 'RS256'); await getKey('k1', false, 'RS256');
  assert.equal(fetches, 1);
  clock += 24 * 3600 * 1000 - 1;
  await getKey('k1', false, 'RS256');
  assert.equal(fetches, 1);
  clock += 1;
  await getKey('k1', false, 'RS256');
  assert.equal(fetches, 2);
  fetches = 0;
  await rejects(validateIdToken(mint({}, { header: { kid: 'nope' } }), { issuer: ISS, clientId: CLIENT, nonce: 'N', getKey, now: NOW }), 'bad_signature');
  assert.equal(fetches, 1, 'cache was fresh: only the forced refetch');
});

test('nonce is mandatory for sign-in and only skipNonce (refresh, device) may omit it', async () => {
  const noNonce = mint({ nonce: undefined });
  await rejects(check(noNonce), 'nonce_mismatch');
  await rejects(check(noNonce, { nonce: undefined }), 'nonce_mismatch');
  assert.ok(await check(noNonce, { nonce: undefined, skipNonce: true }));
  // Skipping the nonce does not skip signature, issuer, audience or expiry.
  await rejects(check(mint({ nonce: undefined, iss: 'https://evil.example' }), { skipNonce: true }), 'bad_issuer');
  await rejects(check(mint({ nonce: undefined, exp: nowSec - 3600 }), { skipNonce: true }), 'token_expired');
});

test('the JWKS getter ignores keys of another type or use', async () => {
  const fetchKeys = async () => ({ ok: true, json: async () => ({ keys: [{ ...ecJwk }, { ...rsaJwk, use: 'enc' }, rsaJwk] }) });
  const getKey = createJwksGetter({ jwks_uri: 'https://x.example/jwks' }, { fetch: fetchKeys });
  assert.equal((await getKey('k1', false, 'RS256')).kty, 'RSA');
  assert.equal((await getKey('k1', false, 'ES256')).kty, 'EC');
});

test('discovery rejects an issuer carrying a query or a fragment', async () => {
  const noNet = async () => { throw new Error('no network expected'); };
  for (const issuer of ['https://auth.example.com/?a=1', 'https://auth.example.com/#x', 'https://auth.example.com?']) {
    assert.equal((await code(() => discover(issuer, { fetch: noNet }))).code, 'bad_discovery', issuer);
  }
});

test('parseCallback checks the RFC 9207 iss parameter when present', () => {
  const base = 'http://127.0.0.1:1/callback?code=c&state=S';
  assert.equal(parseCallback(base, 'S', ISS).code, 'c'); // absent: nothing to compare
  assert.equal(parseCallback(`${base}&iss=${encodeURIComponent(ISS)}`, 'S', ISS).code, 'c');
  assert.throws(() => parseCallback(`${base}&iss=${encodeURIComponent('https://evil.example')}`, 'S', ISS), (e) => e.code === 'issuer_mismatch');
  assert.throws(() => parseCallback(`${base}&iss=${encodeURIComponent(ISS)}`, 'S'), (e) => e.code === 'issuer_mismatch');
});

test('revocation and end-session endpoints come from discovery, never from fixed paths', async () => {
  const doc = {
    issuer: ISS, authorization_endpoint: `${ISS}/a`, token_endpoint: `${ISS}/t`, jwks_uri: `${ISS}/j`,
    revocation_endpoint: `${ISS}/custom/rv`, end_session_endpoint: `${ISS}/custom/logout`
  };
  const calls = [];
  const fakeFetch = async (url, init) => { calls.push(String(url)); return { ok: true, json: async () => doc, init }; };
  const meta = await discover(ISS, { fetch: fakeFetch });
  assert.equal(await revoke(meta, { clientId: CLIENT, token: 'x', fetch: fakeFetch }), true);
  assert.ok(calls.includes(`${ISS}/custom/rv`));
  assert.ok(endSessionUrl(meta, { clientId: CLIENT }).startsWith(`${ISS}/custom/logout`));
  assert.equal(await revoke({ ...meta, revocation_endpoint: undefined }, { clientId: CLIENT, token: 'x', fetch: fakeFetch }), false);
});

// ---- device authorization grant ----

const fastSleep = (log = []) => async (ms, signal) => {
  log.push(ms);
  await new Promise((r) => setImmediate(r));
  if (signal?.aborted) throw new OidcError('cancelled');
};

test('device authorization needs an endpoint in discovery', async () => {
  const e = await code(() => startDeviceAuthorization({ issuer: ISS }, { clientId: CLIENT, fetch: async () => { throw new Error('no network'); } }));
  assert.equal(e.code, 'device_flow_unavailable');
});

test('device flow end to end: code, approval, tokens with no nonce that still validate', async () => {
  const fake = await startFakeOidc();
  try {
    const meta = await discover(fake.issuer);
    const dev = await startDeviceAuthorization(meta, { clientId: CLIENT, fetch });
    assert.equal(dev.verificationUri, `${fake.issuer}/activate`);
    assert.ok(dev.verificationUriComplete.includes(dev.userCode));
    assert.equal(dev.interval, 5);
    fake.deviceApproveAfterPolls = 2;
    const sleeps = [];
    const tokens = await pollDeviceToken(meta, { clientId: CLIENT, deviceCode: dev.deviceCode, interval: dev.interval, expiresIn: dev.expiresIn, fetch, sleep: fastSleep(sleeps) });
    assert.deepEqual(sleeps, [5000, 5000, 5000]);
    const claims = await validateIdToken(tokens.id_token, { issuer: fake.issuer, clientId: CLIENT, getKey: createJwksGetter(meta), skipNonce: true });
    assert.equal(claims.sub, 'user-1');
    await rejects(validateIdToken(tokens.id_token, { issuer: fake.issuer, clientId: CLIENT, getKey: createJwksGetter(meta) }), 'nonce_mismatch');
  } finally { await fake.close(); }
});

test('device polling adds five seconds after slow_down', async () => {
  const fake = await startFakeOidc();
  try {
    const meta = await discover(fake.issuer);
    const dev = await startDeviceAuthorization(meta, { clientId: CLIENT, fetch });
    fake.deviceSlowDowns = 2;
    fake.deviceApproveAfterPolls = 3;
    const sleeps = [];
    await pollDeviceToken(meta, { clientId: CLIENT, deviceCode: dev.deviceCode, interval: 5, expiresIn: 900, fetch, sleep: fastSleep(sleeps) });
    assert.deepEqual(sleeps, [5000, 10000, 15000, 15000]);
  } finally { await fake.close(); }
});

test('device polling reports denial and expiry', async () => {
  const fake = await startFakeOidc();
  try {
    const meta = await discover(fake.issuer);
    const a = await startDeviceAuthorization(meta, { clientId: CLIENT, fetch });
    fake.denyDevice(a.userCode);
    assert.equal((await code(() => pollDeviceToken(meta, { clientId: CLIENT, deviceCode: a.deviceCode, fetch, sleep: fastSleep() }))).code, 'access_denied');
    const b = await startDeviceAuthorization(meta, { clientId: CLIENT, fetch });
    fake.expireDevice(b.userCode);
    assert.equal((await code(() => pollDeviceToken(meta, { clientId: CLIENT, deviceCode: b.deviceCode, fetch, sleep: fastSleep() }))).code, 'expired_token');
    // Never approved: the local deadline ends it even if the provider keeps saying "pending".
    const c = await startDeviceAuthorization(meta, { clientId: CLIENT, fetch });
    const sleeps = [];
    const e = await code(() => pollDeviceToken(meta, { clientId: CLIENT, deviceCode: c.deviceCode, interval: 5, expiresIn: 20, fetch, sleep: fastSleep(sleeps) }));
    assert.equal(e.code, 'expired_token');
    assert.equal(sleeps.length, 4);
  } finally { await fake.close(); }
});

test('device polling stops when the signal aborts', async () => {
  const fake = await startFakeOidc();
  try {
    const meta = await discover(fake.issuer);
    const dev = await startDeviceAuthorization(meta, { clientId: CLIENT, fetch });
    const ctl = new AbortController();
    let n = 0;
    const sleep = async (ms, signal) => { if (++n === 2) ctl.abort(); await new Promise((r) => setImmediate(r)); if (signal?.aborted) throw new OidcError('cancelled'); };
    const e = await code(() => pollDeviceToken(meta, { clientId: CLIENT, deviceCode: dev.deviceCode, fetch, sleep, signal: ctl.signal }));
    assert.equal(e.code, 'cancelled');
    assert.equal(fake.counters.devicePoll, 1);
  } finally { await fake.close(); }
});

test('device verification pages must be https or loopback', async () => {
  const meta = { issuer: ISS, device_authorization_endpoint: `${ISS}/d` };
  const bad = async () => ({ ok: true, json: async () => ({ device_code: 'd', user_code: 'U', verification_uri: 'http://evil.example/x', expires_in: 60 }) });
  assert.equal((await code(() => startDeviceAuthorization(meta, { clientId: CLIENT, fetch: bad }))).code, 'bad_discovery');
});
