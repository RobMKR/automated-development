import { settings, owner, name, fingerprint } from './settings.mjs';
import { localInbox } from './inbox.mjs';
import { check } from './check.mjs';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const dir = import.meta.dirname;
const routes = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/issue-order.mjs', ['issue-order.mjs', 'text/javascript']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
]);
const offlinePosts = new Set(['/api/history', '/api/read', '/api/alerts']);

export class StaleHistory extends Error {}

export function serverFor(adapter, listenPort = settings.port, { offline = false } = {}) {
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
            binding: fingerprint,
            offline: String(offline),
            repoLink: offline ? '' : 'href="https://github.com/' + settings.repo + '"',
            final: local ? 'Handoff' : 'Merge',
            destination: local ? 'Local' : 'GitHub',
            repo: settings.repo,
            owner,
            name,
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
            readFileSync(resolve(dir, path), 'utf8').replace(/{{(\w+)}}/g, (_, k) => bindings[k]),
            type,
          );
        }
        return send(200, readFileSync(resolve(dir, path)), type);
      }
      if (req.headers['x-automation'] !== 'dashboard' || req.headers['x-profile'] !== fingerprint)
        return send(403, { error: 'Dashboard only' });
      if (req.headers['x-view'] !== undefined && req.headers['x-view'] !== (offline ? 'offline' : 'connected'))
        return send(403, { error: 'Dashboard mode changed. Reload the page.' });
      if (req.method === 'GET' && req.url === '/api/status') {
        const status = await adapter.status();
        return send(200, offline ? { inbox: status.inbox } : { ...status, manualOrder: true });
      }
      if (
        req.method === 'POST' &&
        (!offline || offlinePosts.has(req.url)) &&
        /^\/api\/(start|stop|pause|after|continue|resume|resume-issue|queue|remove|refresh|history|read|alerts|answer)$/.test(req.url) &&
        req.headers.origin === 'http://' + host &&
        req.headers['content-type'] === 'application/json'
      ) {
        const chunks = [];
        let bytes = 0;
        for await (const chunk of req) {
          bytes += chunk.length;
          check(bytes <= 2048, 'Request too large');
          chunks.push(chunk);
        }
        const result = await adapter.action(req.url.slice(5), JSON.parse(Buffer.concat(chunks).toString('utf8')));
        return send(200, { ok: true, ...result });
      }
      send(404, { error: 'Not found' });
    } catch (error) {
      if (offline && error instanceof StaleHistory)
        return send(400, { code: 'stale-history', error: 'Inbox history changed. Reload earlier messages.' });
      if (offline) return send(400, { error: 'Could not update the local Inbox. Reload and try again.' });
      if (localInbox || ['/api/history', '/api/read', '/api/alerts', '/api/answer'].includes(req.url))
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
