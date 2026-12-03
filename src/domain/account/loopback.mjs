// RFC 8252 loopback redirect receiver: one short-lived HTTP listener on 127.0.0.1 that catches the authorization
// response and then shuts down. It never logs, because the callback query carries the authorization code.
import http from 'node:http';
import { OidcError } from './oidc.mjs';

const PAGE = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Orb</title>
<style>body{font-family:system-ui,sans-serif;display:grid;place-items:center;height:100vh;margin:0;background:#111;color:#eee}</style>
</head><body><main><h1>Ya puedes volver a Orb</h1><p>You can return to Orb</p></main></body></html>`;

export function startLoopback({ timeoutMs = 300000 } = {}) {
  return new Promise((resolveStart, rejectStart) => {
    let settle;
    let fail;
    const result = new Promise((res, rej) => { settle = res; fail = rej; });
    result.catch(() => {}); // a caller that never awaits wait() must not trigger an unhandled rejection
    let timer = null;
    let done = false;

    const server = http.createServer((req, res) => {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
      if (req.method !== 'GET') { res.writeHead(405, { allow: 'GET' }).end(); return; }
      if (done) { res.writeHead(404).end(); return; }
      done = true;
      clearTimeout(timer);
      res.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
        connection: 'close'
      });
      res.end(PAGE, () => close());
      settle(new URL(req.url, `http://127.0.0.1:${server.address().port}`));
    });

    function close() {
      clearTimeout(timer);
      if (server.listening) server.close();
      server.closeAllConnections?.();
    }

    server.once('error', rejectStart);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      timer = setTimeout(() => {
        if (done) return;
        done = true;
        close();
        fail(new OidcError('timeout', 'Sign-in was not completed in time'));
      }, timeoutMs);
      resolveStart({ port, redirectUri: `http://127.0.0.1:${port}/callback`, wait: () => result, close });
    });
  });
}
