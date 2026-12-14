// The optional Orb account (identity only): sign-in with the system browser, the tokens in the vault, nothing else.
// Nothing here may block the app on the provider: every network step runs in the background or under a short timeout.
// Tokens, codes, the PKCE verifier, state and nonce are never logged, emitted or returned; only an OidcError code is.
import crypto from 'node:crypto';
import {
  discover, createPkce, randomUrlSafe, buildAuthorizeUrl, parseCallback, exchangeCode, refresh, revoke, endSessionUrl,
  validateIdToken, createJwksGetter, startDeviceAuthorization, pollDeviceToken, OidcError
} from './oidc.mjs';
import { startLoopback } from './loopback.mjs';
import { DEFAULT_LOOPBACK_PORTS } from './config.mjs';

const K = { refresh: 'account.refresh', idToken: 'account.idToken', profile: 'account.profile', binding: 'account.binding' };
const PREFIX = 'account.';
const LOGOUT_TIMEOUT_MS = 3000;
const META_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export const subHashOf = (sub) => (sub ? crypto.createHash('sha256').update(String(sub)).digest('hex').slice(0, 16) : null);
const codeOf = (e) => (e instanceof OidcError ? e.code : 'unknown');

export function createAccount({ master, config, openUrl, emit = () => {}, log = () => {}, fetch = globalThis.fetch, now = Date.now, loopbackTimeoutMs, logoutWaitMs = LOGOUT_TIMEOUT_MS, sleep } = {}) {
  let flow = null; // { loopback, device, controller, abort(), promise }
  let expired = false; // the provider refused the refresh token: everything was wiped, the user has to sign in again
  let lastError = null;
  let offline = false;
  let refreshing = null; // { promise, rotated }: the refresh in flight and the token the provider gave it
  let unsaved = null; // { token, gen }: a rotated refresh token the vault could not take (locked meanwhile); memory only
  let metaCache = null; // { issuer, meta, at }
  // Bumped whenever the session changes under a request in flight (sign-in start, sign-out, cancel, lock): a late answer
  // from an older generation must not write, wipe or change anything.
  let generation = 0;

  const vault = () => { try { const m = master?.(); return m && m.unlocked() ? m : null; } catch { return null; } };
  const settings = () => {
    const c = config() || {};
    return { issuer: c.issuer || '', clientId: c.clientId || '', ports: Array.isArray(c.ports) && c.ports.length ? c.ports : DEFAULT_LOOPBACK_PORTS };
  };
  const configured = () => { const c = settings(); return Boolean(c.issuer && c.clientId); };
  const profileOf = (m) => { try { return JSON.parse(m.get(K.profile) || 'null'); } catch { return null; } };
  const bindingOf = (m) => {
    try {
      const b = JSON.parse(m.get(K.binding) || 'null');
      return b && typeof b.issuer === 'string' && typeof b.clientId === 'string' ? b : null;
    } catch { return null; }
  };
  // The stored session belongs to the provider it was created with; a changed configuration never reuses its tokens.
  const boundTo = (m) => {
    const b = bindingOf(m); const c = settings();
    return b && b.issuer === c.issuer && b.clientId === c.clientId ? b : null;
  };

  function status() {
    if (!configured()) return { configured: false, state: 'off', name: null, email: null, subHash: null, offline: false, error: null };
    const base = { configured: true, name: null, email: null, subHash: null, offline, error: lastError };
    const m = vault();
    if (!m) return { ...base, state: 'locked', offline: false };
    if (flow) return { ...base, state: 'signing-in', ...(flow.device ? { device: { userCode: flow.device.userCode, verificationUri: flow.device.verificationUri } } : {}) };
    let profile = null; let hasRefresh = false;
    try { profile = profileOf(m); hasRefresh = Boolean(m.get(K.refresh)); } catch { /* unreadable: signed out */ }
    if (!profile || !boundTo(m)) return { ...base, state: expired ? 'expired' : 'signed-out', offline: false };
    return { ...base, state: hasRefresh ? 'signed-in' : 'expired', name: profile.name ?? null, email: profile.email ?? null, subHash: subHashOf(profile.sub) };
  }
  const publish = () => { const s = status(); try { emit('account', s); } catch { /* a listener failing is not ours */ } return s; };

  async function metaFor(issuer, timeoutMs) {
    if (metaCache?.issuer === issuer && !timeoutMs && now() - metaCache.at < META_MAX_AGE_MS) return metaCache.meta;
    const meta = await discover(issuer, { fetch, timeoutMs });
    metaCache = { issuer, meta, at: now() };
    return meta;
  }

  const wipe = (m) => { for (const id of m.ids(PREFIX)) m.set(id, null); };
  const bump = () => { generation += 1; refreshing = null; unsaved = null; };
  // The provider spends the old refresh token when it rotates it, so the new one is the session from that moment on.
  const saveRotated = () => {
    if (!unsaved) return;
    if (unsaved.gen !== generation) { unsaved = null; return; }
    const m = vault(); if (!m) return;
    try { m.set(K.refresh, unsaved.token); unsaved = null; } catch { log('cuenta: no se pudo guardar el refresco'); }
  };

  // Browser sign-in through the loopback redirect (code flow with PKCE, nonce checked).
  async function viaLoopback(f, ctx, loopback) {
    const { meta, clientId, pkce, state, nonce, abortable } = ctx;
    f.loopback = loopback;
    if (f.cancelled) throw new OidcError('cancelled');
    const url = buildAuthorizeUrl(meta, { clientId, redirectUri: loopback.redirectUri, state, nonce, challenge: pkce.challenge });
    try { await openUrl(url); } catch { throw new OidcError('open_failed', 'Could not open the browser'); }
    const back = await abortable(loopback.wait());
    const { code } = parseCallback(back.href, state, meta.issuer);
    const tokens = await abortable(exchangeCode(meta, { clientId, code, redirectUri: loopback.redirectUri, verifier: pkce.verifier, fetch }));
    return { tokens, skipNonce: false };
  }

  // Fallback when every loopback port is busy: the user types a short code on the provider's page (RFC 8628).
  async function viaDevice(f, ctx) {
    const { meta, clientId, abortable } = ctx;
    const dev = await abortable(startDeviceAuthorization(meta, { clientId, fetch }));
    if (f.cancelled) throw new OidcError('cancelled');
    // The user code and the page are meant to be shown; the device code never leaves this closure.
    f.device = { userCode: dev.userCode, verificationUri: dev.verificationUri };
    publish();
    try { await openUrl(dev.verificationUriComplete || dev.verificationUri); } catch { /* the user can open the page by hand */ }
    const tokens = await abortable(pollDeviceToken(meta, {
      clientId, deviceCode: dev.deviceCode, interval: dev.interval, expiresIn: dev.expiresIn, fetch, signal: f.controller.signal, ...(sleep ? { sleep } : {})
    }));
    return { tokens, skipNonce: true };
  }

  async function run(f) {
    const { issuer, clientId, ports } = settings();
    const meta = await metaFor(issuer);
    const abortable = (p) => Promise.race([p, f.aborted]);
    const pkce = await createPkce();
    const state = randomUrlSafe(24);
    const nonce = randomUrlSafe(24);
    let loopback = null;
    try {
      loopback = await startLoopback({ ports, expectedState: state, timeoutMs: loopbackTimeoutMs });
    } catch (e) {
      if (!(e instanceof OidcError && e.code === 'loopback_unavailable')) throw e;
    }
    const ctx = { meta, clientId, pkce, state, nonce, abortable };
    const { tokens, skipNonce } = loopback ? await viaLoopback(f, ctx, loopback) : await viaDevice(f, ctx);
    if (typeof tokens.id_token !== 'string') throw new OidcError('provider_error', 'No ID token');
    if (typeof tokens.refresh_token !== 'string') throw new OidcError('no_refresh_token', 'No refresh token');
    const getKey = createJwksGetter(meta, { fetch, now });
    const claims = await abortable(validateIdToken(tokens.id_token, { issuer: meta.issuer, clientId, nonce, getKey, now: now(), skipNonce }));
    if (f.cancelled || f.gen !== generation) throw new OidcError('cancelled');
    const m = vault();
    if (!m) throw new OidcError('locked', 'The vault is locked');
    // Written only now that everything checked out: a failed sign-in leaves nothing behind.
    m.set(K.binding, JSON.stringify({ issuer, clientId }));
    m.set(K.profile, JSON.stringify({ sub: String(claims.sub ?? ''), name: claims.name ?? null, email: claims.email ?? null }));
    m.set(K.idToken, tokens.id_token);
    m.set(K.refresh, tokens.refresh_token);
    expired = false;
    return claims;
  }

  async function login() {
    if (!configured()) return { started: false, error: 'not_configured' };
    if (flow) return { started: false, error: 'busy' };
    const m0 = vault();
    if (!m0) return { started: false, error: 'locked' };
    if (status().state === 'signed-in') return { started: false, error: 'signed_in' };
    // Leftovers of a session bound to another provider are dropped without contacting anyone.
    try { if (m0.ids(PREFIX).length) wipe(m0); } catch { log('cuenta: no se pudo borrar'); }
    bump();
    lastError = null; offline = false; expired = false;
    let abort;
    const f = { loopback: null, device: null, cancelled: false, gen: generation, controller: new AbortController() };
    f.aborted = new Promise((_, rej) => { abort = rej; });
    f.aborted.catch(() => {});
    f.abort = () => { f.cancelled = true; f.controller.abort(); abort(new OidcError('cancelled')); try { f.loopback?.close(); } catch { /* closed */ } };
    flow = f;
    f.promise = run(f).then((claims) => {
      log(`cuenta: sesión iniciada (${subHashOf(claims.sub)})`);
    }, (e) => {
      if (!f.cancelled) { lastError = codeOf(e); log(`cuenta: fallo ${lastError}`); }
    }).finally(() => {
      try { f.loopback?.close(); } catch { /* closed */ }
      if (flow === f) flow = null;
      publish();
    });
    publish();
    return { started: true };
  }

  function cancel() {
    // Only a running sign-in is cancelled: bumping without one would drop a refresh that the provider
    // has already rotated, and the old refresh token would then be refused (reuse detection).
    if (flow) { bump(); flow.abort(); flow = null; }
    lastError = null;
    return publish();
  }

  async function doRefresh(flight) {
    saveRotated();
    const m = vault();
    const old = m && (unsaved?.token ?? m.get(K.refresh));
    const bound = m && old ? boundTo(m) : null;
    if (!old || !bound) return; // no session, or one that belongs to another provider: nobody is contacted
    const { issuer, clientId } = bound;
    const sub = profileOf(m)?.sub; // read now: the vault may be closed by the time the answer comes
    const gen = generation;
    const stale = () => gen !== generation;
    try {
      const meta = await metaFor(issuer);
      const tokens = await refresh(meta, { clientId, refreshToken: old, fetch });
      if (typeof tokens.refresh_token === 'string') flight.rotated = tokens.refresh_token;
      if (stale()) return;
      // Before anything else can fail or the vault can lock: with the old one spent, losing this one ends the session.
      if (typeof tokens.refresh_token === 'string') { unsaved = { token: tokens.refresh_token, gen }; saveRotated(); }
      let claims = null;
      if (typeof tokens.id_token === 'string') {
        claims = await validateIdToken(tokens.id_token, { issuer: meta.issuer, clientId, getKey: createJwksGetter(meta, { fetch, now }), now: now(), skipNonce: true });
        if (String(claims.sub) !== sub) throw new OidcError('invalid_grant', 'Different account');
      }
      if (stale()) return;
      const cur = vault();
      if (!cur) return;
      if (claims) {
        cur.set(K.idToken, tokens.id_token);
        const prev = profileOf(cur) || {};
        cur.set(K.profile, JSON.stringify({ sub: prev.sub, name: claims.name ?? prev.name ?? null, email: claims.email ?? prev.email ?? null }));
      }
      offline = false; lastError = null;
    } catch (e) {
      if (stale()) return;
      const code = codeOf(e);
      if (code === 'offline' || code === 'timeout') { offline = true; return; }
      if (code === 'invalid_grant') {
        // A refused refresh token (also what refresh-token reuse detection looks like) ends the whole session.
        try { const cur = vault(); if (cur) wipe(cur); } catch { log('cuenta: no se pudo borrar'); }
        unsaved = null; expired = true; offline = false; lastError = null; return;
      }
      lastError = code; log(`cuenta: refresco ${code}`);
    }
  }

  async function refreshNow() {
    if (!configured() || !vault() || flow) return status();
    if (!refreshing) {
      const flight = { rotated: null, promise: null };
      flight.promise = doRefresh(flight).catch(() => {}).finally(() => { if (refreshing === flight) refreshing = null; });
      refreshing = flight;
    }
    await refreshing.promise;
    return publish();
  }

  // The vault was opened again: the card must stop saying it is locked.
  function unlocked() { saveRotated(); return publish(); }

  async function logout() {
    const flight = refreshing;
    const rotated = unsaved?.gen === generation ? unsaved.token : null;
    bump();
    const gen = generation;
    // A sign-in started while this logout waits on the network must not be ended by it.
    const superseded = () => gen !== generation;
    if (flow) { flow.abort(); flow = null; }
    const m = vault();
    let token = null; let idToken = null; let issuer = ''; let clientId = '';
    if (m) {
      // Only a session bound to the current provider is revoked, and always with the values it was created with.
      const bound = boundTo(m);
      if (bound) ({ issuer, clientId } = bound);
      try { if (bound) { token = rotated ?? m.get(K.refresh); idToken = m.get(K.idToken); } } catch { /* nothing to revoke */ }
      try { wipe(m); } catch (e) { log('cuenta: no se pudo borrar'); }
    }
    lastError = null; offline = false; expired = false;
    publish();
    if (issuer && clientId && (token || idToken)) {
      const revokeAt = async (meta, spent) => { try { await revoke(meta, { clientId, token: spent, fetch, timeoutMs: LOGOUT_TIMEOUT_MS }); } catch { /* the provider may be offline */ } };
      try {
        // This PC is already signed out. A refresh in flight may be rotating the token, and the one to revoke is the live
        // one: it is given a moment, and if its answer comes later still, that token is revoked then.
        if (flight) {
          let timer; let late = false;
          const ended = flight.promise.then(async () => { if (late && flight.rotated) { try { await revokeAt(await metaFor(issuer), flight.rotated); } catch { /* offline */ } } });
          await Promise.race([flight.promise, new Promise((resolve) => { timer = setTimeout(() => { late = true; resolve(); }, logoutWaitMs); })]);
          clearTimeout(timer);
          ended.catch(() => {});
          token = flight.rotated ?? token;
        }
        const meta = await metaFor(issuer, LOGOUT_TIMEOUT_MS);
        // The old session's own token: revoking it does not touch a sign-in made meanwhile, and left alone it would live on.
        if (token) await revokeAt(meta, token);
        const end = endSessionUrl(meta, { clientId, idTokenHint: idToken });
        if (end && !superseded()) { try { await openUrl(end); } catch { /* best effort */ } }
      } catch { /* offline: local sign-out is what counts */ }
    }
    return publish();
  }

  return { status, login, cancel, refreshNow, logout, unlocked, idle: () => flow?.promise ?? Promise.resolve() };
}
