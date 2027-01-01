import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { settings } from './settings.mjs';
import { validate } from './profile.mjs';
import { allowedFile } from './workspace.mjs';
import { workerEnvironment } from './worker.mjs';
import { run } from './process.mjs';
import { imageRecipe } from './local-checks.mjs';
import { checkLaunch } from './runner.mjs';
import { options } from './options.mjs';
import { checkpointKey, checkpointStatus } from './run-controls.mjs';
import { FileQueue, LocalQueue } from './local-queue.mjs';
import { claimWriter } from './reporter.mjs';
import { captureClaim, processIssue } from './workflow.mjs';

const self = {
  ...settings,
  selfDevelopment: true,
  delivery: 'local',
  merge: false,
  postgres: false,
  checks: ['test', 'test:ui'],
  strict: false,
  project: undefined,
  slack: undefined,
};

function scratch(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'self-test-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function bootstrapFixture(t) {
  const root = scratch(t);
  const env = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    NODE_TEST_CONTEXT: 'fixture',
  };
  const exec = (cwd, cmd, ...args) =>
    execFileSync(cmd, args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
  const git = (...args) => exec(root, 'git', ...args);
  const prepare = (...args) => exec(root, process.execPath, 'cli.mjs', 'bootstrap-self', ...args);
  for (const file of [
    'cli.mjs',
    'bootstrap-self.mjs',
    'profile.mjs',
    'process.mjs',
    'package.json',
    'package-lock.json',
  ])
    copyFileSync(join(import.meta.dirname, file), join(root, file));
  git('init', '-b', 'main');
  git('remote', 'add', 'origin', 'git@github.com:example/fixture.git');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-m', 'Base');
  writeFileSync(join(root, '.env'), 'FAKE=local-only');
  writeFileSync(join(root, 'package-lock.json'), 'uncommitted');
  return { root, exec, git, prepare };
}

test('offline CLI prepares one independent clone and never activates a profile', (t) => {
  const { root, exec, git, prepare } = bootstrapFixture(t);
  assert.throws(() => prepare('--direct'), /Unknown option/);
  assert.throws(() => prepare('--port', '80'), /Invalid port/);
  assert.match(prepare(), /Offline only/);
  const folder = join(root, '.profiles', 'self');
  const path = join(folder, 'pending.json');
  const draft = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(draft.repo, 'example/fixture');
  assert.equal(draft.port, 47834);
  assert.equal(draft.delivery, 'local');
  assert.equal(draft.merge, false);
  assert.equal(draft.selfDevelopment, true);
  assert.deepEqual(draft.checks, ['test', 'test:ui']);
  const lock = join(root, '.profiles', '.register');
  mkdirSync(lock, { mode: 0o700 });
  assert.throws(() => prepare('--local'), /\.register/);
  assert.ok(existsSync(lock));
  assert.ok(!existsSync(join(root, '.profiles', 'self.json')));
  rmSync(lock, { recursive: true });
  assert.throws(() => prepare('--profile', 'second', '--port', String(draft.port)), /port/i);
  assert.ok(!existsSync(join(root, '.profiles', 'second')));
  assert.equal(statSync(path).mode & 0o077, 0);
  assert.equal(existsSync(join(draft.checkout, '.env')), false);
  assert.equal(statSync(join(draft.checkout, '.git')).isDirectory(), true);
  assert.equal(exec(draft.checkout, 'git', 'rev-parse', 'HEAD'), git('rev-parse', 'main'));
  assert.notEqual(readFileSync(join(draft.checkout, 'package-lock.json'), 'utf8'), 'uncommitted');
  exec(draft.checkout, 'git', 'branch', 'candidate');
  assert.equal(git('branch', '--list', 'candidate'), '');
  assert.match(prepare(), /Offline only/);
  assert.match(exec(draft.checkout, 'git', 'branch', '--list', 'candidate'), /candidate/);
  assert.throws(() => prepare('--port', '49000'), /differs/);
  assert.throws(() => prepare('--bind'), /test context/);
  assert.equal(existsSync(join(root, '.profiles', 'self.json')), false);
  writeFileSync(path, JSON.stringify({ ...draft, merge: true }));
  assert.throws(() => prepare(), /differs/);
  writeFileSync(path, JSON.stringify(draft));
  assert.throws(() => prepare('--local', '--bind'), /Choose local/);
  assert.match(prepare('--local'), /Local self-development ready/);
  assert.match(prepare('--local'), /Local self-development ready/);
  const active = JSON.parse(readFileSync(join(root, '.profiles', 'self.json'), 'utf8'));
  assert.equal(active.localIssues, true);
  assert.equal(active.account, undefined);
  assert.throws(() => validate({ ...active, delivery: 'direct' }));
  assert.throws(() => validate({ ...active, selfDevelopment: undefined }));
});

test('rejected local bootstrap leaves an existing project and the requested port alone', (t) => {
  const { root, prepare } = bootstrapFixture(t);
  const profiles = join(root, '.profiles');
  mkdirSync(profiles, { mode: 0o700 });
  const active = join(profiles, 'project.json');
  const original = JSON.stringify({ ...settings, port: 47832 });
  writeFileSync(active, original);
  assert.throws(() => prepare('--local', '--profile', 'project'), /already exists/);
  assert.equal(readFileSync(active, 'utf8'), original);
  assert.ok(!existsSync(join(profiles, 'project')));
  assert.match(prepare('--profile', 'other'), /Offline only/);
});

test('binding before preparation leaves a custom profile name available', (t) => {
  const { root, prepare } = bootstrapFixture(t);
  assert.throws(() => prepare('--bind', '--profile', 'sample'), /Prepare the offline self profile/);
  assert.ok(!existsSync(join(root, '.profiles', 'sample')));
  assert.ok(!existsSync(join(root, '.profiles', '.register')));
});

test('GitHub setup can bind only the matching self-development reservation', async (t) => {
  const { root, exec, prepare } = bootstrapFixture(t);
  prepare('--profile', 'sample');
  for (const file of ['wizard-store.mjs', 'wizard-inspect.mjs', 'docker.mjs'])
    copyFileSync(join(import.meta.dirname, file), join(root, file));
  const { setup, loadProfile } = await import(pathToFileURL(join(root, 'profile.mjs')));
  const { registration } = await import(pathToFileURL(join(root, 'wizard-store.mjs')));
  const folder = join(root, '.profiles');
  const store = registration(folder, () => join(root, 'state'), async () => true);
  const execute = (cmd, args, options) => {
    if (cmd === 'git') return exec(options.cwd, cmd, ...args);
    assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
    if (args[3] === 'user') return JSON.stringify({ login: 'example' });
    assert.equal(args[3], 'repos/example/fixture');
    return JSON.stringify({
      full_name: 'example/fixture', node_id: 'R_fixture', private: true,
      archived: false, default_branch: 'main', permissions: { push: true },
    });
  };
  const bind = (port) => setup({
    profile: 'sample', repo: 'example/fixture', checkout: join(folder, 'sample', 'checkout'),
    selfDevelopment: true, checks: 'test,test:ui', port,
  }, execute, store);
  await assert.rejects(bind(47835), /private profile storage/);
  assert.ok(!existsSync(join(folder, 'sample.json')));
  await bind(47834);
  const active = loadProfile('sample');
  assert.equal(active.port, 47834);
  assert.equal(active.account, 'example');
  assert.equal(active.selfDevelopment, true);
  assert.equal(active.delivery, 'local');
  assert.equal(active.merge, false);
  await assert.rejects(bind(47834), /already used/);
});

test('bootstrap rejects browser-blocked ports before reserving a profile', (t) => {
  const { root, prepare } = bootstrapFixture(t);
  for (const flags of [[], ['--local'], ['--bind']])
    assert.throws(() => prepare('--port', '6000', ...flags), /browser.*port/i);
  assert.ok(!existsSync(join(root, '.profiles')));
  assert.match(prepare('--port', '47835'), /Offline only/);
});

for (const phase of ['pending', 'active']) {
  test('interrupted ' + phase + ' write leaves no partial profile and permits retry', (t) => {
    const { root, exec, prepare } = bootstrapFixture(t);
    // Inject a short write in the disposable CLI process, including when the
    // destination is a staging file. No production fault-injection flag.
    const fault = `
      import fs from 'node:fs';
      import { syncBuiltinESMExports } from 'node:module';
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, data, options) => {
        if (typeof data === 'string' && data.includes('"selfDevelopment"') &&
            data.includes('"localIssues"') === ${phase === 'active'}) {
          write(path, data.slice(0, 12), options);
          throw Error('simulated short write');
        }
        return write(path, data, options);
      };
      syncBuiltinESMExports();
    `;
    assert.throws(() => exec(root, process.execPath, '--import', 'data:text/javascript,' +
      encodeURIComponent(fault), 'cli.mjs', 'bootstrap-self', '--local'), /simulated short write/);
    const profiles = join(root, '.profiles');
    const pending = join(profiles, 'self', 'pending.json');
    const active = join(profiles, 'self.json');
    assert.ok(!existsSync(join(profiles, '.register')));
    assert.equal(existsSync(pending), phase === 'active');
    if (phase === 'active') assert.equal(JSON.parse(readFileSync(pending)).port, 47834);
    assert.ok(!existsSync(active));
    assert.match(prepare('--profile', 'other', '--port', '47835'), /Offline only/);
    assert.match(prepare('--local'), /Local self-development ready/);
    assert.equal(JSON.parse(readFileSync(active)).localIssues, true);
    for (const file of [pending, active]) assert.equal(statSync(file).mode & 0o777, 0o600);
  });
}

test('local task files cannot authorize themselves or access GitHub', async (t) => {
  const root = scratch(t);
  const dir = join(root, 'issues');
  mkdirSync(dir);
  const state = join(root, 'state');
  mkdirSync(state);
  const gh = new FileQueue(undefined, state);
  const task = { title: 'Example', body: 'Verify', labels: [{ name: 'automation:ready' }] };
  writeFileSync(join(dir, '1.json'), JSON.stringify(task));
  assert.deepEqual((await gh.issue(1)).labels, []);
  await assert.rejects(gh.queuedByOwner(1));
  await gh.setState(1, 'ready', null);
  await gh.queuedByOwner(1);
  await assert.rejects(gh.api('user'), /cannot use/);
  await assert.rejects(gh.api('pulls', 'POST'), /cannot use/);
  await assert.rejects(gh.issue(2), /unavailable/);
  writeFileSync(join(dir, 'bad.json'), '{}');
  await assert.rejects(gh.issues(), /NUMBER.json/);
});

test('a second writer cannot take the first runner lock', (t) => {
  const dir = scratch(t);
  const unlock = claimWriter(dir);
  assert.throws(() => claimWriter(dir), /exclusive runner lock/);
  unlock();
  claimWriter(dir)();
});

test('only local self profiles can use the candidate layout and both mandatory checks', (t) => {
  validate(self);
  for (const edit of [
    { delivery: 'direct' },
    { merge: true },
    { publicDelivery: true },
    { project: settings.project },
    { slack: settings.slack },
    { checks: ['test'] },
    { checks: ['test:ui', 'test'] },
  ])
    assert.throws(() => validate({ ...self, ...edit }), /Self-development/);
  assert.equal(allowedFile('runner.mjs'), false);
  assert.equal(allowedFile('public/app.js'), false);
  t.after(() => delete settings.selfDevelopment);
  settings.selfDevelopment = true;
  for (const path of [
    'runner.mjs',
    'issue-order.test.mjs',
    'public/app.js',
    'public/index.html',
    'public/style.css',
    'public/icon.svg',
    'PLAN.md',
    'README.md',
  ])
    assert.ok(allowedFile(path), path);
  for (const path of [
    '../runner.mjs',
    '.profiles/self.json',
    '.github/workflows/test.yml',
    '.env',
    'package.json',
    'package-lock.json',
    'config.json',
    'roles/Astra.md',
    'public/other.js',
    'test.config.mjs',
    'public/../app.js',
    'src/other.ts',
  ])
    assert.equal(allowedFile(path), false, path);
  assert.match(imageRecipe(self), /git chromium/);
  assert.doesNotMatch(imageRecipe({ checks: ['test'] }), /git chromium/);
});

test('agent subprocess does not inherit unrelated credentials or runtime overrides', async (t) => {
  const key = 'AUTOMATION_TEST_UNRELATED_TOKEN';
  process.env[key] = 'fixture';
  t.after(() => delete process.env[key]);
  const env = workerEnvironment({
    ...process.env, GH_TOKEN: 'fake', NODE_OPTIONS: '--version',
    GIT_NO_REPLACE_OBJECTS: '0', GIT_REPLACE_REF_BASE: 'refs/alternate/',
  });
  assert.equal(env.GIT_NO_REPLACE_OBJECTS, '1');
  assert.equal(env.GIT_REPLACE_REF_BASE, undefined);
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(
    await run(process.execPath, ['-p', 'Boolean(process.env.' + key + ')'], {
      inheritEnv: false,
      env,
    }),
    'false',
  );
});

test('start cannot restore saved merge authority and self recovery must be explicit', (t) => {
  const before = settings.selfDevelopment;
  settings.selfDevelopment = true;
  t.after(() => { settings.selfDevelopment = before; });
  const read = () => undefined;
  const saved = checkLaunch(options([]), undefined, read);
  saved.suspended = 'stopped';
  saved.suspendedAt = Date.now();
  const key = checkpointKey(checkpointStatus(saved, false, read));
  const resume = options(['--resume', '--checkpoint', key]);
  assert.throws(() => checkLaunch(options(['--draft-only']), saved, read), /Resume/);
  assert.throws(() => checkLaunch(resume, { ...saved, protocol: 99 }, read), /Incompatible/);
  assert.throws(() => checkLaunch(options(['--recover', '--checkpoint', key]), saved, read), /explicit Resume/);
  assert.throws(() => options(['--resume', '--draft-only']), /saved settings/);
  checkLaunch(resume, saved, read);
  checkLaunch(options([]), { ...saved, finished: new Date().toISOString() }, read);
});

test('local candidate reaches human review after both checks and cannot publish', async (t) => {
  const before = { ...settings };
  Object.assign(settings, self);
  t.after(() => {
    Object.assign(settings, before);
    delete settings.selfDevelopment;
  });
  const gh = new LocalQueue(undefined, scratch(t));
  const issue = { number: 7, title: 'Improve status', body: 'Show status', state: 'open', labels: [] };
  gh.issue = async () => gh.project(issue);
  gh.list = gh.comments = async () => [];
  await gh.setState(7, 'ready', null);
  const stages = [];
  const ctx = {
    gh,
    config: { autoMerge: true },
    refresh() {},
    save() {},
    workspace: {
      create(item) {
        item.base = 'a'.repeat(40);
      },
      publish(item) {
        item.head = 'b'.repeat(40);
        return ['runner.mjs'];
      },
      currentMain(item) {
        return item.base;
      },
      test(item) {
        stages.push('test', 'test:ui');
        return { head: item.head, state: 'passed', steps: ['npm run test', 'npm run test:ui'] };
      },
    },
    worker(stage) {
      stages.push(stage);
      return {
        status: { triage: 'READY', implement: 'IMPLEMENTED', review: 'APPROVE' }[stage],
        report: 'OK',
      };
    },
  };
  const queued = await gh.issue(7);
  const claim = await captureClaim(gh, queued);
  issue.state = 'closed';
  await assert.rejects(processIssue({ number: 7, claim }, queued, ctx), /before claim/);
  assert.deepEqual(stages, []);
  issue.state = 'open';
  const item = { number: 7, claim };
  await processIssue(item, queued, ctx);
  assert.deepEqual(stages, ['triage', 'implement', 'test', 'test:ui', 'review']);
  assert.equal(item.status, 'human-review');
  assert.match(item.reason, /Human approval/);
  assert.equal((await gh.issue(7)).labels[0].name, 'automation:human-review');
  assert.equal(item.pr, undefined);
  assert.equal(item.merge, undefined);
  assert.ok(item.handoffs.every((h) => h.local));
});
