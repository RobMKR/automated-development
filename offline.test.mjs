import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { get as request } from 'node:http';
import { createServer } from 'node:net';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  realpathSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { statePath, selfChecks } from './profile.mjs';
import { settings } from './settings.mjs';
import { claimWriter } from './writer.mjs';
import { draft, wizardFixture } from './wizard-fixture.mjs';

const hash = (p) => createHash('sha256').update(JSON.stringify(p)).digest('hex');
const save = (file, data) => writeFileSync(file, JSON.stringify(data));
const command = ['dashboard', '--profile', 'sample', '--offline'];

// Run the real CLI with only disposable files. Even a swallowed attempt at
// checkout, credential, service or subprocess access must fail the child.
const guard = `
  import fs from 'node:fs';
  import net from 'node:net';
  import child from 'node:child_process';
  import { registerHooks, syncBuiltinESMExports } from 'node:module';
  const forbidden = () => process.exit(86);
  registerHooks({ resolve(specifier, context, next) {
    if (/\\/(dashboard|workflow|reporter|runner|github|process|local-queue|project-sync|budget-monitor)\\.mjs$/.test(specifier))
      forbidden();
    return next(specifier, context);
  }});
  for (const method of ['existsSync', 'lstatSync', 'statSync', 'realpathSync', 'readFileSync', 'readdirSync']) {
    const original = fs[method];
    fs[method] = (path, ...args) => {
      if (/\\/(checkout|missing-target|issues|\\.git|\\.env|\\.codex)(\\/|$)/.test(String(path))) forbidden();
      return original(path, ...args);
    };
  }
  globalThis.fetch = net.Socket.prototype.connect = child.ChildProcess.prototype.spawn = forbidden;
  syncBuiltinESMExports();
`;

async function sandbox(t, { fileMode = false, wizard } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'offline-inbox-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const profiles = join(root, '.profiles');
  mkdirSync(profiles);
  for (const file of readdirSync(import.meta.dirname))
    if (file.endsWith('.mjs') && !file.endsWith('.test.mjs'))
      copyFileSync(join(import.meta.dirname, file), join(root, file));
  cpSync(join(import.meta.dirname, 'public'), join(root, 'public'), { recursive: true });
  const reservation = createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const { port } = reservation.address();
  await new Promise((resolve) => reservation.close(resolve));
  let profile = {
    ...settings, port, delivery: 'local', merge: false, postgres: false, strict: false,
    slack: undefined, project: undefined, checks: ['test'], checkout: join(root, 'missing-target'),
  };
  if (fileMode) Object.assign(profile, {
    selfDevelopment: true, localIssues: true, checks: selfChecks, account: undefined, node: undefined,
    checkout: join(profiles, 'sample', 'checkout'),
  });
  const file = join(profiles, 'sample.json');
  if (wizard) {
    wizard.project.identity.checkout = profile.checkout;
    const session = wizard.session();
    const { review } = await session('review', await draft(session, { name: 'sample', port }));
    await session('save', { review });
    copyFileSync(join(wizard.folder, 'sample.json'), file);
    profile = JSON.parse(readFileSync(file, 'utf8'));
  } else save(file, profile);
  const state = statePath(profile);
  const dir = fileMode ? state : join(root, basename(dirname(state)), basename(state));
  mkdirSync(dir, { recursive: true });
  const binding = hash(profile);
  const origin = 'http://127.0.0.1:' + port;
  const args = ['--import', 'data:text/javascript,' + encodeURIComponent(guard), 'cli.mjs'];
  const options = { cwd: root, env: { HOME: root }, encoding: 'utf8' };
  const headers = { origin, 'x-automation': 'dashboard', 'x-profile': binding, 'content-type': 'application/json' };
  const get = (path, extra) => fetch(origin + path, { headers: { ...headers, ...extra } });
  const post = (op, body, extra, method = 'POST') => fetch(origin + '/api/' + op, {
    method, headers: { ...headers, ...extra }, body: JSON.stringify(body),
  });
  async function status() {
    const response = await get('/api/status');
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.deepEqual(Object.keys(result), ['inbox']);
    return result.inbox;
  }
  async function start() {
    const proc = spawn(process.execPath, [...args, ...command], options);
    const exited = once(proc, 'exit');
    async function stop() {
      if (proc.exitCode === null && !proc.signalCode) proc.kill('SIGINT');
      await exited;
    }
    t.after(stop);
    const line = await Promise.race([
      once(proc.stdout, 'data').then(([chunk]) => String(chunk)),
      exited.then(([code]) => { throw Error('Inbox exited before listening: ' + code); }),
    ]);
    assert.ok(line.includes(origin));
    return stop;
  }
  return { dir, file, binding, profile, start, origin, get, post, status, args, options };
}

test('offline CLI rejects ambiguous arguments and unsupported profiles before touching the target', async (t) => {
  const f = await sandbox(t);
  const reject = (argv) => {
    const result = spawnSync(process.execPath, [...f.args, ...argv], { ...f.options, timeout: 5000 });
    assert.equal(result.status, 1, argv.join(' '));
    assert.doesNotMatch(result.stderr, /missing-target|SyntaxError|private detail/);
  };
  for (const args of [
    ['dashboard', '--offline'], ['dashboard', '--profile'], ['dashboard', '--offlne'],
    ['dashboard', '--profile', '../sample', '--offline'], ['dashboard', '--profile', 'missing', '--offline'],
    ['runner', '--offline'], ['verify', '--offline'], [...command, '--offline'],
    [...command, '--profile', 'sample'], [...command, '--run-checks'], [...command, 'resume'],
    [...command, '--'], [...command, '--offline=true'],
  ]) reject(args);
  for (const change of [
    { delivery: 'direct' }, { port: 0 }, { account: undefined }, { checkout: 'relative' },
    { slack: settings.slack }, { checks: [] }, { selfDevelopment: true, checks: selfChecks },
  ]) {
    save(f.file, { ...f.profile, ...change });
    reject(command);
  }
  writeFileSync(f.file, '{private detail');
  reject(command);
  save(f.file, f.profile);
  symlinkSync(f.file, join(f.options.cwd, '.profiles', 'alias.json'));
  reject(['dashboard', '--offline', '--profile', 'alias']);
  // Normal startup still attempts the connected origin check.
  const connected = spawnSync(process.execPath, [...f.args, ...command.slice(0, -1)], { ...f.options, timeout: 5000 });
  assert.equal(connected.status, 86);
});

const time = (index) => new Date(Date.UTC(2026, 1, 2, 0, 0, index)).toISOString();
const report = (binding, index, title) => ({
  started: time(index), binding, items: [{ number: 1, title, status: 'running' }], events: [],
});
const archive = (dir, record) =>
  save(join(dir, record.started.replaceAll(':', '-') + '.json'), record);

test('offline Inbox reads wizard-created local profiles without a checkout or service access', async (t) => {
  const wizard = wizardFixture();
  t.after(wizard.dispose);
  const f = await sandbox(t, { wizard });
  assert.equal(f.profile.repo, wizard.project.identity.repo);
  assert.ok(!existsSync(f.profile.checkout));
  archive(f.dir, report(f.binding, 1, 'Wizard history'));
  archive(f.dir, report('a'.repeat(64), 2, 'Other profile'));
  await f.start();
  const box = await f.status();
  assert.deepEqual(box.messages.map((m) => m.title), ['Wizard history']);
  assert.equal(box.unread, 1);
});

test('file profile opens only filtered Inbox history and rejects every run, queue and answer operation', async (t) => {
  const f = await sandbox(t, { fileMode: true });
  const { dir, binding, get, post, status } = f;
  const queue = join(dir, 'issue-1.json');
  const latest = join(dir, 'latest.json');
  const paused = report(binding, 1, 'Fictional item');
  Object.assign(paused.items[0], {
    status: 'needs-input', stage: 'triage', body: 'private detail',
    question: { scope: 'a'.repeat(64), nonce: '11111111-1111-4111-8111-111111111111' },
    handoffs: [{
      local: true, n: 1, time: paused.started,
      body: '[Automation][Astra][NEEDS_CLARIFICATION] issue=1\n\nWhich color should we use?\nprivate detail',
    }],
  });
  paused.suspended = 'paused';
  save(latest, paused);
  // Bind the queue to the exact handoff so the denied answer carries a valid question key.
  const item = paused.items[0];
  const key = hash([binding, item.number, item.question, item.handoffs.at(-1)]);
  const pending = { number: 1, state: 'needs-input', body: 'private detail', question: key };
  save(queue, pending);
  save(join(dir, 'alerts-' + binding + '.json'), true);
  const other = { ...f.profile, checkout: join(f.options.cwd, '.profiles', 'other', 'checkout') };
  const foreignBinding = hash(other);
  archive(dir, report(foreignBinding, 2, 'Wrong profile'));
  writeFileSync(join(dir, '2025-01-01T00-00-00.000Z.json'), '{');
  writeFileSync(join(dir, 'latest.json.tmp'), 'private detail');
  const before = readdirSync(dir);
  const stop = await f.start();
  const html = await get('/');
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(html.headers.get('cache-control'), 'no-store');
  const page = await html.text();
  assert.ok(page.includes(binding));
  assert.match(page, /data-offline="true"/);
  assert.doesNotMatch(page, /href="https?:|missing-target|private detail/);
  const [foreign] = await once(request(f.origin + '/', { headers: { host: 'other.invalid' } }), 'response');
  assert.equal(foreign.statusCode, 403);
  foreign.resume();
  for (const path of ['/app.js', '/issue-order.mjs', '/style.css', '/icon.svg'])
    assert.equal((await get(path)).status, 200);
  const box = await status();
  assert.equal(box.alerts, true);
  assert.equal(box.pending, 1);
  assert.doesNotMatch(JSON.stringify(box), /private detail|Wrong profile/);
  assert.equal((await get('/api/status', { 'x-profile': foreignBinding })).status, 403);
  const question = box.messages.find((m) => m.action);
  assert.ok(question?.unread);
  assert.match(question.text, /Which color should we use\?/);
  assert.match(question.question, /^[a-f0-9]{64}$/);
  assert.equal(question.question, key);
  assert.equal((await post('answer', {
    number: 1, question: question.question, answer: 'Use blue.',
  })).status, 404);
  for (const op of ['start', 'stop', 'pause', 'after', 'continue', 'resume', 'resume-issue',
    'queue', 'remove', 'refresh', 'answer', 'unknown', 'status', 'read?extra'])
    assert.equal((await post(op, {})).status, 404, op);
  for (const path of ['/api/read', '/api/refresh', '/latest.json', '/profile.mjs', '/api/status?refresh'])
    assert.equal((await get(path)).status, 404);
  assert.equal((await post('read', {}, {}, 'PUT')).status, 404);
  assert.equal((await post('read', { ids: [question.id] }, { origin: '' })).status, 404);
  for (const headers of [
    { origin: 'https://other.invalid' }, { 'x-automation': '' }, { 'x-profile': 'stale' },
    { 'sec-fetch-site': 'cross-site' }, { 'x-view': 'connected' },
  ]) assert.equal((await post('alerts', { enabled: false }, headers)).status, 403);
  assert.equal((await post('alerts', { enabled: false }, { 'content-type': 'text/plain' })).status, 404);
  assert.equal((await post('alerts', { enabled: 'yes' })).status, 400);
  assert.equal((await post('read', { ids: ['x'.repeat(2050)] })).status, 400);
  const prepare = { prepare: box.version, count: box.unread };
  assert.equal((await post('read', prepare, { 'x-profile': 'f'.repeat(64) })).status, 403);
  const preview = await post('read', prepare);
  assert.equal(preview.status, 200);
  const { selection, count } = await preview.json();
  assert.equal(count, box.unread);
  assert.equal((await status()).unread, count);
  // A valid preference with padding exceeds 2048 bytes only after UTF-8 encoding.
  const padded = { enabled: false, padding: 'é'.repeat(1024) };
  assert.ok(JSON.stringify(padded).length < 2048 && Buffer.byteLength(JSON.stringify(padded)) > 2048);
  assert.equal((await post('alerts', padded)).status, 400);
  assert.equal((await status()).alerts, true);
  assert.equal(readFileSync(latest, 'utf8'), JSON.stringify(paused));
  assert.equal(JSON.parse(readFileSync(queue, 'utf8')).state, 'needs-input');
  const release = claimWriter(dir);
  try {
    assert.equal((await post('read', { ids: [question.id] })).status, 400);
    assert.equal((await post('read', { selection, count })).status, 400);
  } finally {
    release();
  }
  assert.equal((await status()).unread, box.unread);
  assert.equal((await post('read', { ids: [question.id] })).status, 200);
  assert.equal((await post('alerts', { enabled: false })).status, 200);
  await stop();
  await f.start();
  const restored = await status();
  assert.equal(restored.pending, 1);
  assert.equal(restored.unread, box.unread - 1);
  assert.equal(restored.alerts, false);
  assert.equal(restored.messages.find((m) => m.action).id, question.id);
  assert.equal(readFileSync(queue, 'utf8'), JSON.stringify(pending));
  assert.equal(readFileSync(latest, 'utf8'), JSON.stringify(paused));
  assert.deepEqual(readdirSync(dir).sort(), [...before, 'read-' + question.id, 'writer.sqlite'].sort());
  assert.ok(!existsSync(f.profile.checkout));
  assert.equal((await post('read', { selection, count })).status, 400);
  const retry = await post('read', { prepare: restored.version, count: restored.unread });
  assert.equal(retry.status, 200);
  const saved = await retry.json();
  const confirm = { selection: saved.selection, count: saved.count };
  assert.equal((await post('read', confirm)).status, 200);
  assert.equal((await post('read', confirm)).status, 400);
  const after = await status();
  assert.equal(after.unread, 0);
  assert.equal(after.pending, 1);
  assert.equal(after.messages.find((m) => m.action).question, key);
  assert.equal(readFileSync(queue, 'utf8'), JSON.stringify(pending));
  assert.equal(readFileSync(latest, 'utf8'), JSON.stringify(paused));
});

test('GitHub-backed local history pages by saved cursor and validates current ownership before reading', async (t) => {
  const { dir, binding, start, status, post, get } = await sandbox(t);
  await start();
  assert.deepEqual((await status()).messages, []);
  for (let i = 0; i < 203; i++) archive(dir, report(binding, i, 'Example ' + i));
  const box = await status();
  assert.equal(box.messages.length, 200);
  assert.equal(box.unread, 203);
  const { version, more: before } = box;
  archive(dir, report(binding, 204, 'Incoming'));
  const page = await post('history', { before, version });
  assert.equal(page.status, 200);
  const tail = (await page.json()).inbox;
  assert.deepEqual(tail.messages.map((m) => m.title), ['Example 2', 'Example 1', 'Example 0']);
  assert.equal(tail.more, undefined);
  const invalid = await post('history', { before: '0'.repeat(64), version });
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).code, undefined);
  const id = box.messages[0].id;
  const removed = box.messages[1].id;
  archive(dir, report('a'.repeat(64), 201, 'Another profile'));
  const denied = await post('read', { ids: [id, removed] });
  assert.equal(denied.status, 400);
  assert.doesNotMatch(await denied.text(), /Another profile|latest.json|Unknown message/);
  assert.equal((await post('read', { ids: [id, id] })).status, 400);
  assert.equal((await status()).unread, 203);
  // Another tab records a receipt and polls status before the first tab pages.
  const first = await status();
  assert.equal((await post('read', { ids: [id] })).status, 200);
  const current = await status();
  assert.equal(current.unread, 202);
  assert.notEqual(current.version, first.version);
  const stale = await post('history', { before: first.more, version: first.version });
  assert.equal(stale.status, 400);
  assert.deepEqual(await stale.json(), {
    code: 'stale-history', error: 'Inbox history changed. Reload earlier messages.',
  });
  const rebuilt = await post('history', { before: current.more, version: current.version });
  assert.equal(rebuilt.status, 200);
  const last = (await rebuilt.json()).inbox;
  assert.equal(last.version, current.version);
  assert.deepEqual(last.messages.map((m) => m.id), tail.messages.map((m) => m.id));
  assert.equal(last.unread, 202);
  assert.equal(current.messages[0].title, 'Incoming');
  assert.ok(current.messages[0].unread);
  assert.equal((await get('/api/status', { 'x-profile': 'f'.repeat(64) })).status, 403);
  assert.equal((await post('history', { before, version })).status, 400);
  const run = report(binding, 205, 'Stable owner');
  run.messageVersion = 1;
  run.runId = '11111111-1111-4111-8111-111111111111';
  const attemptId = '22222222-2222-4222-8222-222222222222';
  run.items[0].attemptId = attemptId;
  run.events.push({
    number: 1, stage: 'claim', status: 'running', time: run.started, attemptId,
    messageId: '33333333-3333-4333-8333-333333333333',
  });
  const file = join(dir, 'latest.json');
  save(file, run);
  const original = (await status()).messages[0];
  assert.equal(original.title, 'Stable owner');
  save(file, { ...run, runId: '44444444-4444-4444-8444-444444444444' });
  assert.equal((await post('read', { ids: [original.id] })).status, 400);
  const replacement = (await status()).messages[0];
  assert.notEqual(replacement.id, original.id);
  assert.ok(replacement.unread);
});
