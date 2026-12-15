// Minimal in-process OIDC provider for tests: discovery, JWKS, authorize (302 to a loopback redirect), token with
// PKCE verification and refresh rotation, revocation and end-session. Failure behaviour is switched by `fake.mode`.
import http from 'node:http';
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto';

const b64u = (b) => Buffer.from(b).toString('base64url');
const rand = () => randomBytes(18).toString('base64url');

export async function startFakeOidc({ clientId = 'orb-desktop', mode = null } = {}) {
  const makeKey = (kid) => {
    const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    return { kid, privateKey, jwk: { ...publicKey.export({ format: 'jwk' }), kid, alg: 'RS256', use: 'sig' } };
  };
  const key = makeKey('key-1');
  const otherKey = makeKey('key-1'); // same kid, different material: a forged signature
  const codes = new Map();
  const refreshTokens = new Map();
  const revoked = new Set();
  const devices = new Map(); // device_code -> { userCode, state: 'pending'|'approved'|'denied'|'expired', polls }
  const counters = { device: 0, devicePoll: 0, discovery: 0, jwks: 0, authorize: 0, token: 0, refresh: 0, revoke: 0, endSession: 0 };
  let issuer = '';

  const fake = {
    mode, revoked, counters,
    // The first N JWKS responses are empty, which simulates a key published after the client cached the set.
    jwksEmptyResponses: 0,
    lastAuthorize: null,
    // Every secret the provider handed out or received, so tests can check none of them leaks into logs or events.
    issued: [],
    seen: { codes: [], verifiers: [], deviceCodes: [], userCodes: [] },
    // Device flow knobs: the first N polls answer slow_down; approval happens by approveDevice() or after N pending polls.
    deviceSlowDowns: 0, deviceApproveAfterPolls: null, deviceInterval: 5, deviceExpiresIn: 900,
    devicePollTimes: [],
    // Overrides for the device page URLs (a hostile provider), and the `sub` claim (a string or a number).
    deviceVerificationUri: null, deviceVerificationUriComplete: null, sub: 'user-1',
    // Awaited at the start ('before') and just before the answer ('after') of every /token request; lets a test hold one open.
    onToken: null,
    approveDevice(userCode) { for (const d of devices.values()) if (d.userCode === userCode) d.state = 'approved'; },
    denyDevice(userCode) { for (const d of devices.values()) if (d.userCode === userCode) d.state = 'denied'; },
    expireDevice(userCode) { for (const d of devices.values()) if (d.userCode === userCode) d.state = 'expired'; },
    revokeRefreshToken(token) { refreshTokens.delete(token); revoked.add(token); },
    get refreshTokens() { return [...refreshTokens.keys()]; }
  };

  function sign(claims, { alg = 'RS256', signWith = key } = {}) {
    const header = b64u(JSON.stringify({ alg, typ: 'JWT', kid: key.kid }));
    const payload = b64u(JSON.stringify(claims));
    if (alg === 'none') return `${header}.${payload}.`;
    const sig = createSign('RSA-SHA256').update(`${header}.${payload}`).sign(signWith.privateKey);
    return `${header}.${payload}.${b64u(sig)}`;
  }

  function idToken(nonce) {
    const now = Math.floor(Date.now() / 1000);
    const claims = {
      iss: fake.mode === 'wrongIssuer' ? `${issuer}/other` : issuer,
      sub: fake.sub, email: 'user@example.test', name: 'Test User',
      aud: fake.mode === 'wrongAudience' ? 'another-client' : clientId,
      iat: now, exp: fake.mode === 'expired' ? now - 3600 : now + 600
    };
    if (nonce !== undefined) claims.nonce = fake.mode === 'wrongNonce' ? 'not-the-nonce' : nonce;
    return sign(claims, {
      alg: fake.mode === 'algNone' ? 'none' : 'RS256',
      signWith: fake.mode === 'badSignature' ? otherKey : key
    });
  }

  function issueTokens(nonce) {
    const refresh_token = `rt-${rand()}`;
    refreshTokens.set(refresh_token, { nonce });
    const out = { access_token: `at-${rand()}`, token_type: 'Bearer', expires_in: 600, refresh_token, id_token: idToken(nonce) };
    fake.issued.push(out);
    return out;
  }

  const json = (res, status, body) => {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  async function readForm(req) {
    let raw = '';
    for await (const c of req) raw += c;
    return new URLSearchParams(raw);
  }

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, issuer);
    const p = url.pathname;
    if (p === '/.well-known/openid-configuration') {
      counters.discovery++;
      return json(res, 200, {
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`, jwks_uri: `${issuer}/jwks`,
        revocation_endpoint: `${issuer}/revoke`, end_session_endpoint: `${issuer}/end_session`,
        ...(fake.noDeviceEndpoint ? {} : { device_authorization_endpoint: `${issuer}/oauth/device/code` }),
        code_challenge_methods_supported: ['S256']
      });
    }
    if (p === '/jwks') {
      counters.jwks++;
      const empty = counters.jwks <= fake.jwksEmptyResponses;
      return json(res, 200, { keys: empty ? [] : [key.jwk] });
    }
    if (p === '/authorize') {
      counters.authorize++;
      const q = url.searchParams;
      let redirect;
      try { redirect = new URL(q.get('redirect_uri')); } catch { return json(res, 400, { error: 'invalid_request' }); }
      const okRedirect = redirect.protocol === 'http:' && redirect.hostname === '127.0.0.1' && redirect.pathname === '/callback';
      if (q.get('client_id') !== clientId || q.get('response_type') !== 'code' || q.get('code_challenge_method') !== 'S256' ||
          !q.get('code_challenge') || !okRedirect) return json(res, 400, { error: 'invalid_request' });
      fake.lastAuthorize = Object.fromEntries(q);
      if (fake.mode === 'deny') redirect.searchParams.set('error', 'access_denied');
      else {
        const code = `code-${rand()}`;
        codes.set(code, { challenge: q.get('code_challenge'), nonce: q.get('nonce') ?? undefined, redirectUri: q.get('redirect_uri'), used: false });
        redirect.searchParams.set('code', code);
      }
      redirect.searchParams.set('state', q.get('state') || '');
      res.writeHead(302, { location: redirect.toString() });
      return res.end();
    }
    if (p === '/oauth/device/code' && req.method === 'POST') {
      counters.device++;
      const f = await readForm(req);
      if (f.get('client_id') !== clientId) return json(res, 400, { error: 'invalid_client' });
      const deviceCode = `dc-${rand()}`;
      const userCode = `${rand().slice(0, 4)}-${rand().slice(0, 4)}`.toUpperCase();
      devices.set(deviceCode, { userCode, state: 'pending', polls: 0 });
      fake.seen.deviceCodes.push(deviceCode);
      fake.seen.userCodes.push(userCode);
      return json(res, 200, {
        device_code: deviceCode, user_code: userCode, verification_uri: fake.deviceVerificationUri ?? `${issuer}/activate`,
        verification_uri_complete: fake.deviceVerificationUriComplete ?? `${issuer}/activate?user_code=${userCode}`, expires_in: fake.deviceExpiresIn, interval: fake.deviceInterval
      });
    }
    if (p === '/token' && req.method === 'POST') {
      counters.token++;
      const f = await readForm(req);
      const grant = f.get('grant_type');
      await fake.onToken?.('before', grant);
      const reply = async (status, body) => { await fake.onToken?.('after', grant); return json(res, status, body); };
      if (f.get('client_id') !== clientId) return reply(400, { error: 'invalid_client' });
      if (f.get('grant_type') === 'authorization_code') {
        fake.seen.codes.push(f.get('code'));
        fake.seen.verifiers.push(f.get('code_verifier'));
        const entry = codes.get(f.get('code'));
        if (!entry || entry.used || entry.redirectUri !== f.get('redirect_uri')) return reply(400, { error: 'invalid_grant' });
        entry.used = true;
        const challenge = createHash('sha256').update(f.get('code_verifier') || '').digest('base64url');
        if (challenge !== entry.challenge) return reply(400, { error: 'invalid_grant' });
        return reply(200, issueTokens(entry.nonce));
      }
      if (f.get('grant_type') === 'urn:ietf:params:oauth:grant-type:device_code') {
        counters.devicePoll++;
        fake.devicePollTimes.push(Date.now());
        const d = devices.get(f.get('device_code'));
        if (!d) return reply(400, { error: 'invalid_grant' });
        d.polls++;
        if (d.polls <= fake.deviceSlowDowns) return reply(400, { error: 'slow_down' });
        if (fake.deviceApproveAfterPolls != null && d.polls > fake.deviceApproveAfterPolls && d.state === 'pending') d.state = 'approved';
        if (d.state === 'pending') return reply(400, { error: 'authorization_pending' });
        if (d.state === 'denied') return reply(400, { error: 'access_denied' });
        if (d.state === 'expired') return reply(400, { error: 'expired_token' });
        devices.delete(f.get('device_code'));
        return reply(200, issueTokens(undefined));
      }
      if (f.get('grant_type') === 'refresh_token') {
        counters.refresh++;
        const old = f.get('refresh_token');
        if (!refreshTokens.has(old)) return reply(400, { error: 'invalid_grant' });
        refreshTokens.delete(old);
        return reply(200, issueTokens(undefined));
      }
      return reply(400, { error: 'unsupported_grant_type' });
    }
    if (p === '/revoke' && req.method === 'POST') {
      counters.revoke++;
      const f = await readForm(req);
      const t = f.get('token');
      if (t) { revoked.add(t); refreshTokens.delete(t); }
      res.writeHead(200).end();
      return;
    }
    if (p === '/end_session') {
      counters.endSession++;
      res.writeHead(200, { 'content-type': 'text/plain' }).end('bye');
      return;
    }
    res.writeHead(404).end();
  });

  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  issuer = `http://127.0.0.1:${server.address().port}`;
  fake.issuer = issuer;
  fake.clientId = clientId;
  fake.close = () => new Promise((r) => { server.close(r); server.closeAllConnections?.(); });
  return fake;
}

// Free ports picked by the OS, so tests never depend on the production loopback ports being free.
export async function freePorts(n = 3) {
  const net = await import('node:net');
  const servers = await Promise.all(Array.from({ length: n }, () => new Promise((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => resolve(s));
  })));
  const ports = servers.map((s) => s.address().port);
  await Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
  return ports;
}

// Holds the given ports open (a "busy" loopback). Returns a release function.
export async function occupyPorts(ports) {
  const net = await import('node:net');
  const servers = await Promise.all(ports.map((port) => new Promise((resolve, reject) => {
    const s = net.createServer().once('error', reject).listen(port, '127.0.0.1', () => resolve(s));
  })));
  return () => Promise.all(servers.map((s) => new Promise((r) => s.close(r))));
}
