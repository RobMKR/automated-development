import test from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { request as httpRequest } from 'node:http';
import { registration } from './wizard-store.mjs';
import { setup } from './profile.mjs';
import { listenWizard, wizardSession } from './wizard.mjs';
import { draft, wizardFixture } from './wizard-fixture.mjs';

function fixture(t) {
  const f = wizardFixture();
  t.after(f.dispose);
  return f;
}

test('standalone CLI serves a fresh installation without loading settings or contacting a target', async (t) => {
  const f = fixture(t);
  const installation = join(f.root, 'install');
  mkdirSync(installation);
  for (const module of [
    'cli', 'profile', 'process', 'docker', 'wizard', 'wizard-client', 'wizard-page', 'wizard-inspect', 'wizard-store',
  ]) {
    const file = module + '.mjs';
    copyFileSync(join(import.meta.dirname, file), join(installation, file));
  }
  const cli = spawn(process.execPath, ['cli.mjs', 'wizard', '--checkout', f.project.identity.checkout], {
    cwd: installation, env: { PATH: installation }, stdio: ['ignore', 'pipe', 'pipe'], timeout: 10000,
  });
  t.after(() => cli.kill());
  let url;
  for await (const line of createInterface({ input: cli.stdout })) {
    if (line.startsWith('http://127.0.0.1:')) {
      url = line;
      break;
    }
  }
  assert.ok(url);
  assert.match(await (await fetch(url)).text(), /wizard\.js/);
  assert.ok(!existsSync(join(installation, '.profiles')));
  assert.deepEqual(readdirSync(f.project.identity.checkout), []);
});

test('first and independent second profiles, private publication, exact handoff and replay', async (t) => {
  const f = fixture(t);
  const setup = f.session();
  assert.deepEqual(f.calls, []);
  assert.ok(!existsSync(f.folder));
  const choices = await draft(setup, { checks: ['migrate', 'test:unit'] });
  assert.equal(choices.name, 'catalog');
  const review = await setup('review', choices);
  assert.equal(review.postgres, true);
  assert.equal(review.delivery, 'local');
  assert.equal(review.merge, false);
  assert.equal(review.publicDelivery, false);
  assert.ok(!existsSync(f.folder));
  const approval = { review: review.review };
  await assert.rejects(setup('save', { ...approval, direct: true }));
  const saved = await setup('save', approval);
  assert.deepEqual(saved, { name: choices.name, port: choices.port, ...approval });
  assert.deepEqual(await setup('save', approval), saved);
  assert.deepEqual(f.calls, ['detect', 'inspect', 'inspect']);
  const file = join(f.folder, 'catalog.json');
  const before = readFileSync(file, 'utf8');
  const profile = JSON.parse(before);
  assert.deepEqual(profile.checks, choices.checks);
  assert.equal(profile.postgres, true);
  assert.equal(profile.delivery, 'local');
  assert.ok(!profile.slack && !profile.project && !profile.merge && !profile.publicDelivery);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal(statSync(f.folder).mode & 0o777, 0o700);
  assert.deepEqual(readdirSync(f.root).sort(), ['profiles', 'target']);

  const duplicate = f.session();
  const next = await draft(duplicate);
  assert.notEqual(choices.name, next.name);
  assert.notEqual(choices.port, next.port);
  await assert.rejects(duplicate('review', next), /state|history/i);
  f.project.identity.checkout = join(f.root, 'another');
  f.project.identity.node = 'R_other';
  f.project.identity.repo = 'second/catalog';
  const second = f.session();
  const data = await draft(second);
  await assert.rejects(second('review', { ...data, port: choices.port }), /port/i);
  await assert.rejects(second('review', { ...data, name: choices.name }), /name/i);
  f.occupied.add(data.port);
  await assert.rejects(second('review', data), /port/i);
  f.occupied.clear();
  const final = await second('review', data);
  await second('save', { review: final.review });
  const other = JSON.parse(readFileSync(join(f.folder, data.name + '.json'), 'utf8'));
  assert.notEqual(f.state(profile), f.state(other));
  assert.equal(other.repo, 'second/catalog');
  assert.equal(readFileSync(file, 'utf8'), before);
  assert.deepEqual(readdirSync(f.folder).sort(), [data.name + '.json', 'catalog.json'].sort());
});

test('strict input, consent and review binding survive forged requests, back and cancel', async (t) => {
  const f = fixture(t);
  const request = f.session();
  const origin = await request('detect', {});
  await assert.rejects(request('inspect', { ...origin, checkout: '/other' }));
  await assert.rejects(request('inspect', { repo: 'other/path' }));
  assert.deepEqual(f.calls, ['detect']);
  const input = await draft(request);
  for (const change of [
    { checks: [] }, { checks: ['build'] }, { checks: ['test:unit', 'test:unit'] },
    { checks: ['test:unit', 'absent'] }, { checks: ['test:unit;exit'] },
    { name: '../target' }, { name: 'self' }, { port: 1023 }, { port: '12345' },
    { inspection: 'old' }, { checkout: '/other' }, { selfDevelopment: true },
    { merge: true }, { public: true }, { direct: true }, { postgres: 'true' },
    { direct: 1 }, { strict: false }, { project: {} }, { slack: {} }, { __extra: true },
  ]) await assert.rejects(request('review', { ...input, ...change }));
  const original = await request('review', input);
  await request('edit', { review: original.review });
  await assert.rejects(request('save', { review: original.review }));
  const direct = await request('review', { ...input, direct: true, public: true, merge: true });
  assert.equal(direct.merge, true);
  assert.equal(direct.publicDelivery, true);
  await request('cancel', {});
  await assert.rejects(request('save', { review: direct.review }));
  assert.ok(!existsSync(f.folder));
  f.project.squash = false;
  const next = f.session();
  const again = await draft(next, { direct: true, public: true });
  await assert.rejects(next('review', { ...again, merge: true }));
  const last = await next('review', again);
  await next('save', { review: last.review });
  const saved = JSON.parse(readFileSync(join(f.folder, again.name + '.json'), 'utf8'));
  assert.equal(saved.delivery, 'direct');
  assert.equal(saved.publicDelivery, true);
  assert.equal(saved.merge, false);
});

test('Back can retry after a lost response without retaining permission to save', async (t) => {
  const f = fixture(t);
  const request = f.session();
  const choices = await draft(request);
  const { review } = await request('review', choices);
  await request('edit', { review });
  await request('edit', { review });
  await assert.rejects(request('save', { review }), /expired/);
  assert.ok(!existsSync(f.folder));
  const fresh = await request('review', choices);
  await assert.rejects(request('edit', { review }), /expired/);
  await request('save', { review: fresh.review });
});

test('a stale tab cannot invalidate a newer review', async (t) => {
  const request = fixture(t).session();
  const stale = await draft(request);
  const current = await draft(request, { name: 'current' });
  const { review } = await request('review', current);
  await assert.rejects(request('review', stale), /expired/);
  assert.equal((await request('save', { review })).name, 'current');
});

test('completed sessions explain their status and only replay the exact save', async (t) => {
  const f = fixture(t);
  const request = f.session();
  const { review } = await request('review', await draft(request));
  const saved = await request('save', { review });
  for (const action of ['detect', 'cancel'])
    await assert.rejects(request(action, {}), /already registered/i);
  await assert.rejects(request('save', { review: 'other' }));
  await assert.rejects(request('save', { review, extra: true }));
  assert.deepEqual(await request('save', { review }), saved);
  assert.deepEqual(f.calls, ['detect', 'inspect', 'inspect']);
});

test('identity, visibility, SHA or script drift invalidates approval and allows a fresh review', async (t) => {
  const f = fixture(t);
  const request = f.session();
  for (const update of [
    () => f.project.identity.account = 'another',
    () => f.project.identity.node = 'R_new',
    () => f.project.identity.private = true,
    () => f.project.head = 'b'.repeat(40),
    () => f.project.scripts.push('lint'),
  ]) {
    const { review } = await request('review', await draft(request));
    update();
    await assert.rejects(request('save', { review }), /changed/i);
    await assert.rejects(request('save', { review }));
    await request('edit', { review });
    assert.ok(!existsSync(f.folder));
  }
  const data = await draft(request);
  const { review } = await request('review', data);
  f.occupied.add(data.port);
  await assert.rejects(request('save', { review }), /port/i);
  f.occupied.clear();
  const fresh = await request('review', data);
  await request('save', { review: fresh.review });
  assert.deepEqual(readdirSync(f.folder), [data.name + '.json']);
});

test('state on disk and pending self registration reserve state, name and port', async (t) => {
  const f = fixture(t);
  const folder = join(f.folder, 'reserved');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, 'pending.json'), JSON.stringify({ port: 49111 }));
  const request = f.session();
  const data = await draft(request);
  await assert.rejects(request('review', { ...data, name: 'reserved' }), /name/i);
  await assert.rejects(request('review', { ...data, port: 49111 }), /port/i);
  const { review } = await request('review', data);
  mkdirSync(f.state({ ...f.project.identity, delivery: 'local' }), { recursive: true });
  await assert.rejects(request('save', { review }), /history|state/i);
  assert.deepEqual(readdirSync(f.folder), ['reserved']);
});

test('simultaneous submissions, including a renamed alias, publish one complete profile', async (t) => {
  const f = fixture(t);
  const a = f.session(), b = f.session();
  const r = await a('review', await draft(a));
  const s = await b('review', await draft(b, { name: 'another', port: r.port + 2 }));
  const first = a('save', { review: r.review });
  const repeat = a('save', { review: r.review });
  const other = b('save', { review: s.review });
  const results = await Promise.allSettled([first, repeat, other]);
  assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(results[1].status, 'rejected');
  const files = readdirSync(f.folder);
  assert.equal(files.length, 1);
  assert.equal(JSON.parse(readFileSync(join(f.folder, files[0]), 'utf8')).repo, 'sample/catalog');
});

function setupCommands(identity) {
  const { repo, account, node, checkout } = identity;
  return async (command, args) => {
    if (command === 'git') {
      if (args.includes('--show-toplevel')) return checkout;
      if (args.includes('get-url')) return 'https://github.com/' + repo + '.git';
      if (args.includes('show')) return JSON.stringify({ scripts: { test: 'synthetic' } });
      if (args.includes('cat-file')) return '';
    } else if (args[0] === 'api') {
      if (args.at(-1) === 'user') return JSON.stringify({ login: account });
      if (args.at(-1) === 'repos/' + repo) return JSON.stringify({
        full_name: repo, node_id: node, private: false, archived: false,
        default_branch: 'main', permissions: { push: true },
      });
    }
    throw Error('Unexpected setup command');
  };
}

test('a held registration lock excludes both CLI and wizard until its owner releases it', async (t) => {
  for (const writer of ['wizard', 'cli']) {
    const f = fixture(t);
    const { repo, checkout } = f.project.identity;
    const request = f.session();
    const choices = await draft(request);
    const { review } = await request('review', choices);
    const cli = () => setup({ profile: 'cli', repo, checkout }, setupCommands(f.project.identity), f.storage);
    const lock = join(f.folder, '.register');
    mkdirSync(lock, { recursive: true, mode: 0o700 });
    await assert.rejects(writer === 'cli' ? cli() : request('save', { review }), /storage|busy/i);
    assert.deepEqual(readdirSync(f.folder), ['.register']);
    rmdirSync(lock);
    if (writer === 'cli') await cli();
    else {
      const next = await request('review', choices);
      await request('save', { review: next.review });
    }
    assert.deepEqual(readdirSync(f.folder), [(writer === 'cli' ? 'cli' : choices.name) + '.json']);
  }
});

test('CLI and wizard writers with different names cannot share a state key or port', async (t) => {
  for (const collision of ['state', 'port']) {
    const f = fixture(t);
    const { repo, checkout } = f.project.identity;
    const execute = setupCommands(f.project.identity);
    // Let both writers complete their first inventory before either publishes.
    const waiting = [];
    let racing = false;
    const free = (port) => !racing ? f.free(port) : new Promise((resolve) => {
      waiting.push(resolve);
      if (waiting.length === 2) {
        for (const resume of collision === 'state' ? waiting : waiting.reverse()) resume(true);
      }
    });
    const wizard = registration(f.folder, f.state, free);
    const cli = registration(f.folder, f.state, free);
    const request = wizardSession(f.source, wizard);
    const { review, port } = await request('review', await draft(request));
    const direct = collision === 'port';
    racing = true;
    const results = await Promise.allSettled([
      request('save', { review }),
      setup({ profile: 'cli', repo, checkout, direct, public: direct, port: direct ? port : port + 1 }, execute, cli),
    ]);
    assert.equal(results.filter((entry) => entry.status === 'fulfilled').length, 1);
    assert.match(results.find((entry) => entry.status === 'rejected').reason.message, new RegExp(collision, 'i'));
    const files = readdirSync(f.folder);
    assert.equal(files.length, 1);
    assert.equal(JSON.parse(readFileSync(join(f.folder, files[0]), 'utf8')).repo, repo);
  }
});

test('post-link cleanup failure returns a safe, replayable saved handoff', async (t) => {
  const f = fixture(t);
  const storage = registration(f.folder, f.state, f.free, writeFileSync, () => {
    throw Error('private staging path');
  });
  const request = wizardSession(f.source, storage);
  const choices = await draft(request);
  const { review } = await request('review', choices);
  const saved = await request('save', { review });
  assert.equal(saved.name, choices.name);
  assert.equal(saved.port, choices.port);
  assert.match(saved.warning, /saved.*cleanup/i);
  assert.doesNotMatch(JSON.stringify(saved), /private staging path/);
  assert.deepEqual(await request('save', { review }), saved);
  assert.deepEqual(f.calls, ['detect', 'inspect', 'inspect']);
  assert.deepEqual(readdirSync(f.folder).filter((name) => name.endsWith('.json')), [choices.name + '.json']);
  const file = join(f.folder, choices.name + '.json');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).repo, f.project.identity.repo);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.ok(!existsSync(join(f.folder, '.register')));
});

test('browser-restricted ports fail review and publication even when loopback is free', async (t) => {
  const f = fixture(t);
  const request = f.session();
  const choices = await draft(request);
  for (const port of [1719, 6000, 6667, 10080]) {
    assert.ok(await f.free(port));
    await assert.rejects(request('review', { ...choices, port }), /browser.*port/i);
  }
  const { review } = await request('review', choices);
  const saved = await request('save', { review });
  const file = join(f.folder, saved.name + '.json');
  const profile = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(profile.port, choices.port);
  await assert.rejects(f.storage.register('blocked', { ...profile, port: 6000 }, true), /browser.*port/i);
  assert.deepEqual(readdirSync(f.folder), [saved.name + '.json']);
});

test('interrupted write publishes no partial file and a new session can retry', async (t) => {
  const f = fixture(t);
  const storage = registration(f.folder, f.state, f.free, (path, data, options) => {
    writeFileSync(path, data.slice(0, 10), options);
    throw Error('synthetic failure');
  });
  const broken = wizardSession(f.source, storage);
  const { review } = await broken('review', await draft(broken));
  await assert.rejects(broken('save', { review }), /storage/i);
  assert.deepEqual(readdirSync(f.folder), []);
  const next = f.session();
  const fresh = await next('review', await draft(next));
  await next('save', { review: fresh.review });
  assert.deepEqual(readdirSync(f.folder), ['catalog.json']);
});

test('private HTTP service enforces Host, Origin, token, request limits and safe failure text', async (t) => {
  const f = fixture(t);
  const { server, url } = await listenWizard(f.session());
  t.after(() => server.close());
  const { origin, host, hash } = new URL(url);
  const post = (headers = {}, value = '{}', path = '/detect') => new Promise((resolve, reject) => {
    const req = httpRequest(origin + path, {
      method: 'POST',
      headers: { Host: host, Origin: origin, 'X-Wizard': hash.slice(1), 'Content-Type': 'application/json', ...headers },
    }, (res) => {
      let output = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => output += chunk);
      res.on('end', () => resolve({ status: res.statusCode, output }));
    });
    req.on('error', reject);
    req.end(value);
  });
  assert.equal(server.address().address, '127.0.0.1');
  const response = await fetch(origin);
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.ok(!(await response.text()).includes(hash.slice(1)));
  for (const bad of [
    { Host: 'example.invalid' }, { Origin: 'null' }, { Origin: '' }, { Origin: 'https://example.invalid' },
    { 'X-Wizard': '' }, { 'Content-Type': 'text/plain' },
  ]) assert.equal((await post(bad)).status, 403);
  for (const value of ['{', '[]', '{"checkout":"/other"}', ' '.repeat(32769)])
    assert.equal((await post({}, value)).status, 400);
  assert.equal((await post({}, '{}', '/api/start')).status, 400);
  assert.deepEqual(f.calls, []);
  assert.equal((await post()).status, 200);
  f.project.scripts = Array.from({ length: 256 }, (_, index) => ('test:' + index).padEnd(128, 'x'));
  const target = JSON.stringify({ repo: f.project.identity.repo });
  const project = await post({}, target, '/inspect');
  assert.equal(project.status, 200);
  const { inspection, name, port, scripts, postgres } = JSON.parse(project.output);
  const largest = JSON.stringify({
    inspection, name, port, postgres, checks: scripts, direct: false, public: false, merge: false,
  });
  assert.ok(largest.length > 32768);
  assert.equal((await post({}, largest + ' '.repeat(2048), '/review')).status, 400);
  assert.equal((await post({}, largest, '/review')).status, 200);
  f.source.inspect = () => { throw Error('private command output'); };
  const failure = await post({}, JSON.stringify({ repo: f.project.identity.repo }), '/inspect');
  assert.equal(failure.status, 400);
  assert.doesNotMatch(failure.output, /private command output|checkout|R_catalog/);
  assert.ok(!existsSync(f.folder));
});
