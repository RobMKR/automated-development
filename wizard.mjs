import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { location, planChecks, projectProfile } from './profile.mjs';
import { attempt, discovery, requireInput, WizardError } from './wizard-inspect.mjs';
import { registration } from './wizard-store.mjs';
import { html, css } from './wizard-page.mjs';

const invalid = 'Invalid request. Return to project selection and try again.';
const expired = 'This step expired. Go back to the project and inspect again.';
function fields(data, ...keys) {
  requireInput(data && typeof data === 'object' && !Array.isArray(data) &&
    Object.keys(data).length === keys.length && keys.every((key) => Object.hasOwn(data, key)), invalid);
}

function selection(project, data) {
  fields(data, 'inspection', 'name', 'port', 'checks', 'postgres', 'direct', 'public', 'merge');
  requireInput(typeof data.name === 'string' && Number.isInteger(data.port), invalid);
  for (const flag of ['postgres', 'direct', 'public', 'merge'])
    requireInput(typeof data[flag] === 'boolean', invalid);
  const { identity: id, scripts, squash } = project;
  requireInput(data.public === (data.direct && !id.private),
    'Public delivery requires separate permission for direct writes to a public repository.');
  requireInput(!data.merge || (data.direct && squash), 'Merging requires direct delivery and squash access.');
  requireInput(Array.isArray(data.checks) && data.checks.length &&
    data.checks.every((name) => typeof name === 'string' && scripts.includes(name)),
    'Choose only listed npm scripts.');
  return attempt('Check the profile name, port and unique scripts. Include a test or check.', () => {
    location(data.name);
    const checks = planChecks(Object.fromEntries(scripts.map((name) => [name, true])), data.checks.join(','));
    return projectProfile(
      { repo: id.repo, port: data.port, postgres: data.postgres, direct: data.direct,
        public: data.public, 'allow-merge': data.merge },
      id.checkout, { login: id.account }, { private: id.private, node_id: id.node }, checks,
    );
  });
}

export function wizardSession(source, storage) {
  let repo, project, inspection, review, saved;
  let busy = false, cancelled = false;
  return async function request(action, data) {
    requireInput(!busy, 'Another step is in progress. Wait and try again.');
    requireInput(!cancelled, 'Setup cancelled. Restart the wizard to begin again.');
    if (saved) {
      const complete = 'Already registered. Close this wizard.';
      requireInput(action === 'save', complete);
      fields(data, 'review');
      requireInput(data.review === saved.review, complete);
      return saved;
    }
    busy = true;
    try {
      if (action === 'cancel' || action === 'detect') {
        fields(data);
        review = project = repo = undefined;
        if (action === 'cancel') {
          cancelled = true;
          return {};
        }
        repo = await source.detect();
        return { repo };
      }
      if (action === 'inspect') {
        fields(data, 'repo');
        requireInput(repo && repo === data.repo, expired);
        review = project = undefined;
        const result = await source.inspect(repo);
        const suggestion = await storage.suggest(repo);
        project = result;
        inspection = randomUUID();
        const { identity, head, framework, scripts, checks, postgres, squash } = project;
        return { inspection, repo, head, framework, scripts, checks, postgres, squash,
          private: identity.private, account: identity.account, ...suggestion };
      }
      if (action === 'edit') {
        fields(data, 'review');
        requireInput(review && data.review === review.id, expired);
        // Back may be retried after a lost response. Revoke the save even
        // when the browser never receives the acknowledgement.
        review = { id: review.id };
        return {};
      }
      if (action === 'review') {
        requireInput(project && data?.inspection === inspection, expired);
        review = undefined;
        const profile = await selection(project, data);
        await storage.register(data.name, profile, false);
        review = { id: randomUUID(), name: data.name, profile };
        const { checks, postgres, port, delivery, publicDelivery, merge } = profile;
        return { review: review.id, name: data.name, checks, postgres, port, delivery, publicDelivery, merge };
      }
      requireInput(action === 'save', invalid);
      fields(data, 'review');
      requireInput(review?.profile && review.id === data.review, expired);
      const { name, profile, id } = review;
      // A failed verification can go back to editing, never replay the approval.
      review = { id };
      const current = await source.inspect(repo);
      requireInput(isDeepStrictEqual(current, project), 'Project or account changed. Go back and inspect again.');
      const warning = await storage.register(name, profile, true, source.checkReplacements);
      saved = { name, port: profile.port, review: id };
      if (warning) saved.warning = warning;
      return saved;
    } finally {
      busy = false;
    }
  };
}

const script = readFileSync(new URL('./wizard-client.mjs', import.meta.url), 'utf8');
const assets = new Map([
  ['/', ['text/html', html]], ['/wizard.css', ['text/css', css]], ['/wizard.js', ['text/javascript', script]],
]);
// Canonical JSON for 256 ASCII script names of 128 bytes plus review fields.
async function body(req) {
  const limit = req.url === '/review' ? 256 * 131 + 1024 : 32768;
  requireInput(Number(req.headers['content-length'] ?? 0) <= limit, invalid);
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    requireInput(size <= limit, invalid);
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function listenWizard(session) {
  const token = randomUUID();
  const server = createServer({ requestTimeout: 10000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    function send(status, value, type = 'application/json') {
      res.writeHead(status, {
        'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
        'Cross-Origin-Resource-Policy': 'same-origin',
      });
      res.end(type === 'application/json' ? JSON.stringify(value) : value);
    }
    const host = '127.0.0.1:' + server.address().port;
    const headers = req.headers;
    if (headers.host !== host || (headers.origin && headers.origin !== 'http://' + host))
      return send(403, { error: 'Invalid local address.' });
    const asset = assets.get(req.url);
    if (req.method === 'GET' && asset) return send(200, asset[1], asset[0]);
    if (req.method !== 'POST' || headers.origin !== 'http://' + host ||
        headers['x-wizard'] !== token || headers['content-type'] !== 'application/json')
      return send(403, { error: 'Use the private link printed by the wizard.' });
    try {
      requireInput(/^\/(detect|inspect|review|edit|save|cancel)$/.test(req.url), invalid);
      send(200, await session(req.url.slice(1), await body(req)));
    } catch (error) {
      send(400, { error: error instanceof WizardError ? error.message : invalid });
    }
  });
  server.maxConnections = 16;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return { server, url: 'http://127.0.0.1:' + server.address().port + '/#' + token };
}

export async function startWizard(checkout) {
  const source = await attempt('Choose an existing trusted checkout directory.', () => discovery(checkout));
  const { url } = await listenWizard(wizardSession(source, registration()));
  console.log('Open this private setup link on this Mac. Press Control-C to stop the wizard.\n' + url);
}
