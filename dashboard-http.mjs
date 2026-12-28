import { settings, owner, name, fingerprint } from './settings.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from './validation.mjs';
import { localInbox } from './inbox.mjs';

const dir = import.meta.dirname;
const port = settings.port;
const offlineActions = new Set(['history', 'read', 'read-all', 'alerts']);
const routes = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/issue-order.mjs', ['issue-order.mjs', 'text/javascript']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
]);

export function serverFor(adapter, listenPort = port) {
  return createServer(async (req, res) => {
    const host = req.headers.host;
    const bound = listenPort || req.socket.localPort;
    const send = (code, data, type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
      });
      res.end(type === 'application/json' ? JSON.stringify(data) : data);
    };
    if (
      !['127.0.0.1:' + bound, 'localhost:' + bound].includes(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])
    )
      return send(403, { error: 'Local only' });
    try {
      if (req.method === 'GET' && routes.has(req.url)) {
        const [path, type] = routes.get(req.url);
        if (req.url === '/') {
          const local = settings.delivery === 'local';
          const bindings = {
            offline: String(!!adapter.offline),
            binding: fingerprint,
            final: local ? 'Handoff' : 'Merge',
            destination: local ? 'Local' : 'GitHub',
            repo: adapter.offline ? '' : settings.repo,
            owner: adapter.offline ? '' : owner,
            name: adapter.offline ? '' : name,
            mode: settings.delivery,
            localIssues: String(!!settings.localIssues),
            merge: String(!local && settings.merge),
            slack: !local && settings.slack ? '#' + settings.slack.name : 'Disabled',
            policy: settings.selfDevelopment
              ? 'Local self-development. Every revision requires human review before installation.'
              : local
                ? 'Local only. Work stays on a local branch for review.'
                : settings.merge
                  ? 'Requires Astra approval and passing checks.'
                  : 'Draft PRs only. Merging disabled by profile.',
            queue: settings.localIssues
              ? 'This profile reads local issue files only.'
              : local
                ? 'The queue is private to this checkout. GitHub is read-only.'
                : 'Queue adds automation:ready on GitHub.',
          };
          return send(
            200,
            readFileSync(resolve(dir, path), 'utf8')
              .replace('href="https://github.com/{{repo}}"', adapter.offline ? '' : 'href="https://github.com/{{repo}}"')
              .replace(/{{(\w+)}}/g, (_, k) => bindings[k]),
            type,
          );
        }
        return send(200, readFileSync(resolve(dir, path)), type);
      }
      // A tab may outlive its server. Reject the other mode before any adapter call.
      const client = adapter.offline ? 'offline-inbox' : 'dashboard';
      if (req.headers['x-automation'] !== client || req.headers['x-profile'] !== fingerprint)
        return send(403, { error: 'Dashboard only' });
      if (req.method === 'GET' && req.url === '/api/status')
        return send(200, adapter.offline ? await adapter.status() : { ...(await adapter.status()), manualOrder: true });
      if (
        req.method === 'POST' &&
        /^\/api\/(start|stop|pause|after|continue|resume|resume-issue|queue|remove|refresh|history|read|alerts|read-all|answer)$/.test(req.url) &&
        req.headers.origin === 'http://' + host &&
        req.headers['content-type'] === 'application/json'
      ) {
        if (adapter.offline && !offlineActions.has(req.url.slice(5))) return send(403, { error: 'Offline view' });
        req.setEncoding('utf8');
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          check(body.length <= 2048, 'Request too large');
        }
        const result = await adapter.action(req.url.slice(5), JSON.parse(body));
        return send(200, { ok: true, ...result });
      }
      send(404, { error: 'Not found' });
    } catch (error) {
      if (adapter.offline || localInbox || ['/api/history', '/api/read', '/api/alerts', '/api/read-all', '/api/answer'].includes(req.url))
        return send(400, { error: 'Could not confirm this change. Refresh and check the queue, scope and plain text.' });
      const msg = error.message;
      send(400, {
        error: /^(node|gh|git|codex|\/)/.test(msg)
          ? 'Command failed. Refresh and check the local runner report.'
          : msg.slice(0, 170),
      });
    }
  });
}
