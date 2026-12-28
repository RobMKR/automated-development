import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { pathToFileURL } from 'node:url';
import {
  symlinkSync, copyFileSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  renameSync, rmSync, truncateSync, writeFileSync,
} from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createServer } from 'node:net';
import { fingerprint, settings } from './settings.mjs';
import { statePath } from './profile.mjs';
import { privateStateAccess } from './private-storage.mjs';
import { serverFor } from './dashboard-http.mjs';
import { offlineDashboard } from './offline.mjs';

function sandbox(t) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'viewer-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('offline adapter accepts only private viewing actions, including on fresh state', async (t) => {
  const dir = sandbox(t);
  const view = offlineDashboard(dir);
  const server = serverFor(view, 0);
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const identity = { 'x-automation': 'offline-inbox', 'x-profile': fingerprint };
  const headers = { ...identity, origin, 'content-type': 'application/json' };
  const post = (op, body = '{}', opts = {}) => fetch(origin + '/api/' + op, {
    method: 'POST', headers: { ...headers, ...opts }, body,
  });
  const html = await (await fetch(origin)).text();
  assert.match(html, /data-offline="true"/);
  assert.ok(!html.includes(settings.repo) && !html.includes('href="https://'));
  const connected = { ...identity, 'x-automation': 'dashboard' };
  assert.equal((await fetch(origin + '/api/status', { headers: connected })).status, 403);
  assert.equal((await post('alerts', '{"enabled":true}', connected)).status, 403);
  const status = await fetch(origin + '/api/status', { headers: identity });
  assert.equal(status.status, 200);
  const snapshot = await status.json();
  assert.equal(snapshot.offline, true);
  assert.deepEqual(snapshot.inbox.messages, []);
  assert.equal(snapshot.inbox.alerts, false);
  for (const operation of ['start', 'stop', 'pause', 'after', 'continue', 'resume', 'resume-issue', 'queue', 'remove', 'refresh', 'answer']) {
    assert.equal((await post(operation)).status, 403, operation);
    assert.throws(() => view.action(operation, {}));
  }
  for (const wrong of [
    { origin: 'https://invalid.example' }, { 'x-profile': 'foreign' }, { 'x-automation': 'other' },
    { 'sec-fetch-site': 'cross-site' }, { 'content-type': 'text/plain' },
  ]) assert.ok(!(await post('alerts', '{"enabled":true}', wrong)).ok);
  assert.equal((await post('alerts', '{')).status, 400);
  assert.equal((await post('alerts', '{"enabled":true,"delivery":"direct"}')).status, 400);
  assert.equal((await post('read-all', '{"version":"other"}')).status, 400);
  assert.equal((await post('read', '{"ids":["../latest.json"]}')).status, 400);
  assert.equal((await post('history', '{"before":"invalid"}')).status, 400);
  assert.equal((await post('alerts', '{"enabled":false,"displayName":"Cedar"}')).status, 200);
  assert.equal(view.status().inbox.displayName, 'Cedar');
  const other = sandbox(t);
  const linked = join(dir, 'linked');
  symlinkSync(other, linked);
  assert.throws(() => offlineDashboard(linked).status());
  symlinkSync(join(other, 'absent.json'), join(dir, 'latest.json'));
  assert.deepEqual(view.status().inbox.messages, []);
});

for (const replaced of ['state', 'parent']) {
  test('offline requests reject a substituted ' + replaced + ' after startup', (t) => {
    const root = sandbox(t);
    const parent = join(root, 'profile');
    const dir = join(parent, 'state');
    const other = join(root, 'other');
    const foreign = join(other, 'state');
    const started = '2026-01-01T00:00:00.000Z';
    const report = { started, binding: fingerprint, items: [{ number: 1 }] };
    for (const path of [dir, foreign]) {
      mkdirSync(path, { recursive: true });
      writeFileSync(join(path, 'latest.json'), JSON.stringify(report));
    }
    const alerts = 'alerts-' + fingerprint + '.json';
    writeFileSync(join(foreign, alerts), 'true');
    const view = offlineDashboard(dir);
    const { messages, version } = view.status().inbox;
    const { id } = messages[0];
    const previous = process.cwd();
    const source = replaced === 'state' ? dir : parent;
    renameSync(source, source + '-original');
    symlinkSync(replaced === 'state' ? foreign : other, source);
    assert.throws(() => view.status());
    assert.throws(() => view.action('history', { version, before: id }));
    assert.throws(() => view.action('alerts', { displayName: 'Cedar' }));
    assert.throws(() => view.action('read', { ids: [id] }));
    assert.throws(() => view.action('read-all', { version }));
    assert.equal(process.cwd(), previous);
    assert.deepEqual(readdirSync(foreign).sort(), [alerts, 'latest.json']);
    assert.equal(readFileSync(join(foreign, alerts), 'utf8'), 'true');
    rmSync(source);
    renameSync(source + '-original', source);
    assert.equal(view.status().inbox.unread, 1);
    assert.equal(view.status().inbox.alerts, false);
    // Force the same substitution between validation and the atomic write.
    // The relative temporary file and rename must stay in the original directory.
    view.action('alerts', {
      get displayName() {
        renameSync(source, source + '-original');
        symlinkSync(replaced === 'state' ? foreign : other, source);
        return 'Cedar';
      },
    });
    assert.equal(process.cwd(), previous);
    assert.equal(readFileSync(join(foreign, alerts), 'utf8'), 'true');
    rmSync(source);
    renameSync(source + '-original', source);
    assert.equal(view.status().inbox.displayName, 'Cedar');
  });
}

test('offline startup cannot create state through a parent swapped just before mkdir', (t) => {
  const root = sandbox(t);
  const parent = join(root, 'profile');
  const foreign = join(root, 'foreign');
  const state = join(parent, 'state');
  const original = join(root, 'original');
  mkdirSync(parent);
  mkdirSync(foreign);
  const previous = process.cwd();
  const mkdir = fs.mkdirSync;
  let swapped = false;
  t.mock.method(fs, 'mkdirSync', (path, options) => {
    renameSync(parent, original);
    symlinkSync(foreign, parent);
    swapped = true;
    return mkdir(path, options);
  });
  syncBuiltinESMExports();
  try {
    assert.throws(() => privateStateAccess(state), /Invalid private directory|Private directory changed|ENOENT/);
    assert.ok(swapped);
    assert.equal(process.cwd(), previous);
    assert.deepEqual(readdirSync(foreign), []);
    assert.deepEqual(readdirSync(original), ['state']);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('offline startup creates missing private directories and retains their identity', (t) => {
  const root = sandbox(t);
  const state = join(root, 'profile', 'state');
  const access = privateStateAccess(state);
  assert.equal(access(() => process.cwd()), state);
  renameSync(state, state + '-saved');
  mkdirSync(state);
  assert.throws(() => access(() => readdirSync('.')), /Private directory changed/);
});

test('offline startup rejects linked and replaced profiles before reading their contents', async (t) => {
  const dir = sandbox(t);
  for (const file of ['profile.mjs', 'private-storage.mjs', 'validation.mjs'])
    copyFileSync(join(import.meta.dirname, file), join(dir, file));
  const { directory, offlineProfile } = await import(pathToFileURL(join(dir, 'profile.mjs')).href);
  mkdirSync(directory);
  const file = join(directory, 'sample.json');
  const other = join(dir, 'other.json');
  const previous = process.cwd();
  const open = fs.openSync;
  const change = process.chdir;
  const foreign = join(dir, 'foreign');
  let swapDirectory = false;
  let substitute;
  let reads = 0;
  t.mock.method(fs, 'readFileSync', () => { reads++; throw Error('Unexpected content read'); });
  t.mock.method(fs, 'openSync', (...args) => {
    substitute?.();
    return open(...args);
  });
  syncBuiltinESMExports();
  t.mock.method(process, 'chdir', (path) => {
    if (path === directory && swapDirectory) {
      renameSync(directory, directory + '-saved');
      symlinkSync(foreign, directory);
    }
    change(path);
  });
  const reject = () => {
    assert.throws(() => offlineProfile('sample'), /Invalid private record|Private directory changed|ELOOP/);
    assert.equal(reads, 0);
    assert.equal(process.cwd(), previous);
  };
  try {
    writeFileSync(other, '{}');
    linkSync(other, file);
    reject();
    rmSync(file);
    writeFileSync(file, '{}');
    truncateSync(file, 32 * 1024 * 1024 + 1);
    reject();
    truncateSync(file, 2);
    substitute = () => renameSync(other, file);
    reject();
    substitute = () => {
      renameSync(file, other);
      symlinkSync(other, file);
    };
    reject();
    rmSync(file);
    renameSync(other, file);
    substitute = undefined;
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'sample.json'), '{}');
    swapDirectory = true;
    reject();
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test('strict CLI and loopback startup for both missing targets without connected dependencies', { timeout: 30000 }, async (t) => {
  const dir = sandbox(t);
  const profiles = join(dir, '.profiles');
  mkdirSync(profiles);
  for (const file of ['cli.mjs', 'profile.mjs', 'private-storage.mjs', 'settings.mjs', 'offline.mjs', 'dashboard-http.mjs', 'inbox.mjs', 'validation.mjs', 'issue-order.mjs'])
    copyFileSync(join(import.meta.dirname, file), join(dir, file));
  // Importing even one of these modules fails startup, including discovery or recovery.
  for (const file of ['process', 'dashboard', 'github', 'runner', 'budget-monitor'])
    writeFileSync(join(dir, file + '.mjs'), "throw Error('Connected module loaded');");
  const env = { HOME: dir, PATH: dir };
  const command = (...args) => execFileSync(process.execPath, ['cli.mjs', ...args], {
    cwd: dir, env, stdio: 'pipe', timeout: 3000,
  });
  for (const args of [['--ofline'], ['--offline=true'], ['--profile'], ['extra'], ['--offline', '--offline'],
    ['--profile', 'a', '--profile', 'b'], ['--offline', '--profile', '../other']])
    assert.throws(() => command('dashboard', ...args), (err) => !err.signal && !/ENOENT|Connected module/.test(err.stderr));
  for (const mode of ['runner', 'verify'])
    assert.throws(() => command(mode, '--offline'), /dashboard/);

  const { createHash } = await import('node:crypto');
  for (const self of [true, false]) {
    const socket = createServer();
    socket.listen(0, '127.0.0.1');
    await once(socket, 'listening');
    const { port } = socket.address();
    await new Promise((resolve) => socket.close(resolve));
    const name = self ? 'workshop' : 'sample';
    const profile = {
      ...settings, delivery: 'local', merge: false, postgres: false, slack: undefined, project: undefined,
      port, checks: ['test', 'test:ui'], checkout: join(dir, 'absent-target'),
      ...(self && { selfDevelopment: true, localIssues: true, account: undefined, node: undefined,
        checkout: join(profiles, name, 'checkout') }),
    };
    const file = join(profiles, name + '.json');
    writeFileSync(file, JSON.stringify(profile));
    const state = self ? join(profiles, name, 'state') : join(dir, statePath(profile).slice(homedir().length + 1));
    mkdirSync(dirname(state), { recursive: true });
    const child = spawn(process.execPath, [
      '--permission', '--allow-fs-read=' + dir, '--allow-fs-write=' + state,
      'cli.mjs', 'dashboard', '--profile', name, '--offline',
    ], { cwd: dir, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let errors = '';
    child.stderr.on('data', (chunk) => { errors += chunk; });
    const closed = once(child, 'close');
    t.after(() => { if (child.exitCode === null && !child.killed) child.kill(); });
    try {
      const line = await Promise.race([once(child.stdout, 'data'), closed]);
      const origin = 'http://127.0.0.1:' + port;
      assert.ok(String(line[0]).includes(origin), errors);
      const hash = createHash('sha256').update(JSON.stringify(profile)).digest('hex');
      const status = await fetch(origin + '/api/status', { headers: { 'x-automation': 'offline-inbox', 'x-profile': hash } });
      assert.equal(status.status, 200);
      assert.deepEqual((await status.json()).inbox.messages, []);
    } finally {
      child.kill();
      await closed;
    }
    writeFileSync(file, JSON.stringify({ ...profile, slack: settings.slack }));
    assert.throws(() => command('dashboard', '--profile', name, '--offline'));
    writeFileSync(file, JSON.stringify({ ...profile, delivery: settings.delivery }));
    assert.throws(() => command('dashboard', '--profile', name, '--offline'));
    if (self) {
      writeFileSync(file, JSON.stringify({ ...profile, checkout: join(dir, 'wrong') }));
      assert.throws(() => command('dashboard', '--profile', name, '--offline'), /checkout/);
    }
  }
});
