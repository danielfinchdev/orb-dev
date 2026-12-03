// RFC 8252 loopback redirect receiver: one short-lived HTTP listener on 127.0.0.1 that catches the authorization
// response and then shuts down. It never logs, because the callback query carries the authorization code.
import http from 'node:http';
import { OidcError, constantTimeEqual } from './oidc.mjs';

const PAGE = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Orb</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#eee}</style>
</head><body><main><h1>Ya puedes volver a Orb</h1><p>You can return to Orb</p></main></body></html>`;

const reject400 = (res) => { res.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', connection: 'close' }).end('Bad request'); };

// `ports` are tried in order (a busy one is skipped). Only a request carrying `expectedState` settles the wait; any
// other callback gets a neutral 400 and the listener keeps waiting, so a stray page cannot consume the sign-in.
export function startLoopback({ ports, expectedState, timeoutMs = 300000 } = {}) {
  if (!Array.isArray(ports) || !ports.length) throw new TypeError('startLoopback needs a port list');
  if (typeof expectedState !== 'string' || !expectedState) throw new TypeError('startLoopback needs the expected state');
  return new Promise((resolveStart, rejectStart) => {
    let settle;
    let fail;
    const result = new Promise((res, rej) => { settle = res; fail = rej; });
    result.catch(() => {}); // a caller that never awaits wait() must not trigger an unhandled rejection
    let timer = null;
    let done = false;
    let boundPort = 0;

    const server = http.createServer((req, res) => {
      let url;
      try { url = new URL(req.url, 'http://127.0.0.1'); } catch { reject400(res); return; }
      if (req.headers.host !== `127.0.0.1:${boundPort}`) { reject400(res); return; }
      if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return; }
      if (done) { res.writeHead(404).end(); return; }
      if (!constantTimeEqual(url.searchParams.get('state') || '', expectedState)) { reject400(res); return; }
      done = true;
      clearTimeout(timer);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        connection: 'close'
      });
      res.end(PAGE, () => close());
      settle(new URL(`http://127.0.0.1:${boundPort}${req.url}`));
    });

    function close() {
      clearTimeout(timer);
      if (!done) { done = true; fail(new OidcError('cancelled', 'The sign-in was closed')); }
      if (server.listening) server.close();
      server.closeAllConnections?.();
    }

    let index = 0;
    const onError = (e) => {
      if ((e.code === 'EADDRINUSE' || e.code === 'EACCES') && index < ports.length) { tryNext(); return; }
      if (e.code === 'EADDRINUSE' || e.code === 'EACCES') { server.off('error', onError); rejectStart(new OidcError('loopback_unavailable', 'No loopback port is free')); return; }
      server.off('error', onError);
      rejectStart(new OidcError('loopback_unavailable', 'The loopback listener could not start'));
    };
    function tryNext() {
      if (index >= ports.length) { onError({ code: 'EADDRINUSE' }); return; }
      server.listen(ports[index++], '127.0.0.1');
    }
    server.on('error', onError);
    server.on('listening', () => {
      server.off('error', onError);
      server.on('error', () => {}); // a late socket error must never reach uncaughtException
      boundPort = server.address()?.port ?? 0;
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        close();
        fail(new OidcError('timeout', 'Sign-in was not completed in time'));
      }, timeoutMs);
      resolveStart({ port: boundPort, redirectUri: `http://127.0.0.1:${boundPort}/callback`, wait: () => result, close });
    });
    tryNext();
  });
}
