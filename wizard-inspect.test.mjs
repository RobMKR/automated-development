import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { run } from './process.mjs';
import { Workspace } from './workspace.mjs';
import { prepareSnapshot } from './local-checks.mjs';
import { registration } from './wizard-store.mjs';
import { discovery } from './wizard-inspect.mjs';
import { draft, wizardFixture } from './wizard-fixture.mjs';
import { wizardSession } from './wizard.mjs';

function checkout(t) {
  const fixture = wizardFixture();
  t.after(fixture.dispose);
  const { repo, checkout: root } = fixture.project.identity;
  mkdirSync(join(root, '.git', 'objects'), { recursive: true });
  const head = 'f'.repeat(40);
  const origin = 'https://github.com/' + repo + '.git';
  const input = {
    installation: 'git@github.com:example/automation.git',
    installationRepo: { full_name: 'example/automation', node_id: 'R_automation' },
    shorthand: head, symbolic: 'refs/remotes/origin/main',
    fetch: origin, push: 'git@github.com:' + repo + '.git', local: head, root,
    user: { login: 'example' },
    repository: {
      full_name: repo, node_id: 'R_catalog', private: true, archived: false, disabled: false,
      permissions: { push: true }, default_branch: 'main', has_issues: true, allow_squash_merge: true,
    },
    ref: { ref: 'refs/heads/main', object: { type: 'commit', sha: head } },
    scripts: { build: 'do not execute', 'test:smoke': 'synthetic-private-text',
      'test:<img>': 'hostile', 'lint && other': 'hostile', blank: ' ' },
    lock: { lockfileVersion: 3 },
    tree: ['package-lock.json', 'package.json'].map((file) => '100644 blob ' + head + '\t' + file).join('\n'),
  };
  const calls = [];
  const source = discovery(root, async (command, args, options) => {
    calls.push([command, args, options]);
    if (command === 'git') {
      if (options.cwd === import.meta.dirname) {
        if (args.includes('--show-toplevel')) return import.meta.dirname;
        if (args.includes('get-url')) return input.installation;
        throw Error('Unexpected installation command');
      }
      if (input.executeGit) return input.executeGit(args, options);
      if (args.includes('--show-toplevel')) return input.root;
      if (args.includes('--absolute-git-dir')) return join(root, '.git');
      if (args.includes('for-each-ref')) return '';
      if (args.includes('get-url')) return args.includes('--push') ? input.push : input.fetch;
      if (args.includes('var')) return 'example identity';
      if (args.includes('--verify') && args.at(-1) === 'refs/remotes/origin/main') return input.local;
      if (args.includes('rev-parse') && args.at(-1) === 'origin/main')
        return args.includes('--symbolic-full-name') ? input.symbolic : input.shorthand;
      if (args.includes('ls-tree')) return input.tree;
      if (args.includes('cat-file')) {
        if (args.includes('-s')) return '512';
        if (args.at(-1) === head + ':package.json')
          return JSON.stringify({ scripts: input.scripts, dependencies: { react: '1', pg: '1' } });
        if (args.at(-1) === head + ':package-lock.json') return JSON.stringify(input.lock);
      }
    }
    if (args[0] === 'api') {
      if (args.at(-1) === 'user') return JSON.stringify(input.user);
      if (args.at(-1) === 'repos/example/automation' || args.at(-1) === 'repos/old-owner/tool') {
        if (!input.installationRepo) throw Error('synthetic-private-text');
        return JSON.stringify(input.installationRepo);
      }
      if (args.at(-1) === 'repos/' + repo) return JSON.stringify(input.repository);
      if (args.at(-1) === 'repos/' + repo + '/git/ref/heads/main') return JSON.stringify(input.ref);
    }
    if (command === 'docker') {
      if (input.dockerFailure) throw Error('synthetic-private-text');
      if (args[0] === 'context') return 'unix:///fake';
      if (args[0] === 'version') return '27.0';
    }
    throw Error('Forbidden action or unexpected command');
  }, {});
  return { ...fixture, root, repo, input, calls, source, request: wizardSession(source, fixture.storage) };
}

// Exercise the real target Git reads. The installation, API and Docker stay simulated.
function repositoryFixture(t) {
  const fixture = checkout(t);
  const { input, root } = fixture;
  const env = {
    PATH: process.env.PATH, HOME: root, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1',
  };
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, env, encoding: 'utf8', stdio: 'pipe' }).trimEnd();
  input.executeGit = (args, options) => run('git', args, {
    ...options, inheritEnv: false, env: { ...env, ...options.env },
  });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.test');
  git('remote', 'add', 'origin', input.fetch);
  writeFileSync(join(root, 'package-lock.json'), JSON.stringify(input.lock));
  function commit(script) {
    writeFileSync(join(root, 'package.json'), JSON.stringify({ scripts: { [script]: 'fixture' } }));
    git('add', 'package.json', 'package-lock.json');
    git('commit', '-m', script);
    return git('rev-parse', 'HEAD');
  }
  const head = commit('test:original');
  git('update-ref', 'refs/remotes/origin/main', head);
  input.ref.object.sha = head;
  const other = commit('test:substitute');
  return { ...fixture, git, env, head, other };
}

test('inspection refuses existing replacements before service calls and preserves every ref', async (t) => {
  const { request, repo, git, head, other, calls, folder } = repositoryFixture(t);
  git('replace', head, other);
  const refs = git('show-ref');
  assert.match(git('show', head + ':package.json'), /test:substitute/);
  await request('detect', {});
  await assert.rejects(request('inspect', { repo }), /replacement refs.*inspect again/i);
  assert.ok(calls.every(([command]) => command === 'git'));
  assert.equal(git('show-ref'), refs);
  assert.ok(!existsSync(folder));
});

test('an unreadable ref inventory fails closed with fixed operator guidance', async (t) => {
  const { request, repo, input, folder } = repositoryFixture(t);
  const execute = input.executeGit;
  input.executeGit = (args, options) => {
    if (args.includes('for-each-ref')) throw Error('synthetic-private-ref');
    return execute(args, options);
  };
  await request('detect', {});
  await assert.rejects(request('inspect', { repo }), (error) => {
    assert.match(error.message, /replacement refs.*clean checkout/i);
    assert.doesNotMatch(error.message, /synthetic-private-ref/);
    return true;
  });
  assert.ok(!existsSync(folder));
});

test('save rejects packed replacements added after review and requires fresh approval after recovery', async (t) => {
  const { request, git, head, other, folder } = repositoryFixture(t);
  const data = await draft(request);
  assert.deepEqual(data.checks, ['test:original']);
  const { review } = await request('review', data);
  git('replace', head, other);
  git('pack-refs', '--all', '--prune');
  const refs = git('show-ref');
  await assert.rejects(request('save', { review }), /replacement refs/i);
  assert.equal(git('show-ref'), refs);
  assert.ok(!existsSync(folder));
  git('replace', '-d', head);
  await assert.rejects(request('save', { review }), /expired/i);
  const fresh = await request('review', await draft(request));
  await request('save', { review: fresh.review });
  assert.ok(existsSync(join(folder, data.name + '.json')));
});

test('the last port probe cannot introduce a replacement unnoticed before publication', async (t) => {
  const { source, folder, state, git, head, other } = repositoryFixture(t);
  let publishing = false;
  const request = wizardSession(source, registration(folder, state, async () => {
    if (publishing) git('replace', head, other);
    return true;
  }));
  const { review } = await request('review', await draft(request));
  publishing = true;
  await assert.rejects(request('save', { review }), /replacement refs/i);
  assert.equal(git('rev-parse', 'refs/replace/' + head), other);
  assert.ok(!existsSync(folder));
});

function replacementNamespace(t, env, prefix) {
  const previous = process.env.GIT_REPLACE_REF_BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.GIT_REPLACE_REF_BASE;
    else process.env.GIT_REPLACE_REF_BASE = previous;
  });
  process.env.GIT_REPLACE_REF_BASE = prefix;
  env.GIT_REPLACE_REF_BASE = prefix;
}

test('an inherited replacement namespace cannot hide standard or alternate refs from inspection', async (t) => {
  const { request, repo, git, head, other, env } = repositoryFixture(t);
  replacementNamespace(t, env, 'refs/alternate/');
  await request('detect', {});
  for (const prefix of ['refs/replace/', 'refs/alternate/']) {
    const ref = prefix + head;
    git('update-ref', ref, other);
    await assert.rejects(request('inspect', { repo }), /replacement refs/i);
    assert.equal(git('rev-parse', ref), other);
    git('update-ref', '-d', ref, other);
  }
  assert.equal((await request('inspect', { repo })).head, head);
});

test('registered verification, checkout, patch and test snapshot agree despite late replacements', async (t) => {
  const { request, root, git, head, other, env } = repositoryFixture(t);
  const data = await draft(request);
  const { review } = await request('review', data);
  await request('save', { review });
  const workspace = new Workspace(root);
  const pinned = await workspace.baseRevision();
  assert.equal(pinned, head);
  const manifest = pinned + ':package.json';
  const original = git('show', manifest);
  const substitute = git('show', other + ':package.json');
  assert.notEqual(original, substitute);
  const expectedPatch = git('diff', head, other, '--', 'package.json');
  assert.match(expectedPatch, /test:original/);

  replacementNamespace(t, env, 'refs/replace/');
  for (const [kind, suffix] of [['commit', ''], ['tree', '^{tree}'], ['blob', ':package.json']]) {
    // The tracking ref has already been resolved. Mutate only the disposable ref store.
    const prefix = kind === 'blob' ? 'refs/alternate/' : 'refs/replace/';
    process.env.GIT_REPLACE_REF_BASE = prefix;
    env.GIT_REPLACE_REF_BASE = prefix;
    const ref = prefix + git('rev-parse', head + suffix);
    const target = git('rev-parse', other + suffix);
    git('update-ref', ref, target);
    assert.equal(git('show', manifest), substitute, kind);
    if (kind === 'commit') {
      const raw = join(root, '..', 'unprotected.tar');
      git('archive', '-o', raw, head);
      assert.equal(execFileSync('tar', ['-xOf', raw, 'package.json'], { env, encoding: 'utf8' }), substitute);
    }
    const verified = await workspace.git(root, 'show', manifest);
    assert.equal(verified, original, kind);
    assert.equal(await workspace.git(root, 'diff', head, other, '--', 'package.json'), expectedPatch);
    const path = join(root, '..', kind);
    await workspace.git(root, 'worktree', 'add', '--detach', path, head);
    assert.equal(readFileSync(join(path, 'package.json'), 'utf8'), verified);
    const archive = join(path, 'snapshot.tar');
    const deps = join(path, 'deps');
    await prepareSnapshot((cmd, args) => run(cmd, args, {
      cwd: path, inheritEnv: false, env,
    }), head, archive, deps);
    assert.equal(readFileSync(join(deps, 'package.json'), 'utf8'), verified);
    assert.equal(await run('tar', ['-xOf', archive, 'package.json'], { cwd: path }), verified);
    assert.equal(git('rev-parse', ref), target);
    git('update-ref', '-d', ref, target);
  }
  git('update-ref', env.GIT_REPLACE_REF_BASE + other, head);
  assert.equal(await workspace.git(root, 'merge-base', head, other), head);
});

test('trusted discovery reads only pinned regular blobs, suggests a custom test and hides config', async (t) => {
  const { request, calls, repo, input, root } = checkout(t);
  assert.deepEqual(calls, []);
  assert.deepEqual(await request('detect', {}), { repo });
  assert.ok(calls.every(([command]) => command === 'git'));
  const result = await request('inspect', { repo });
  assert.deepEqual(result.scripts, ['build', 'test:smoke']);
  assert.deepEqual(result.checks, ['test:smoke']);
  assert.equal(result.postgres, true);
  assert.equal(result.framework, 'react');
  assert.equal(result.head, input.local);
  assert.doesNotMatch(JSON.stringify(result), /synthetic-private-text|<img>|do not execute|checkout|R_catalog|R_automation/);
  assert.ok(!JSON.stringify(result).includes(root));
  const files = [];
  const installationReads = [];
  for (const [command, args, options] of calls) {
    assert.ok(options.silent && options.timeout <= 15000 && options.max <= 1048576);
    if (command === 'git') {
      if (options.cwd === import.meta.dirname) {
        const start = args.findIndex((arg) => arg === 'rev-parse' || arg === 'remote');
        assert.ok(start >= 0);
        installationReads.push(args.slice(start));
      } else assert.equal(options.cwd, root);
      assert.equal(options.env.GIT_ALLOW_PROTOCOL, '');
      assert.ok(!args.some((arg) => ['fetch', 'clone', 'checkout', 'pull', 'show', 'ls-remote'].includes(arg)));
      if (args.includes('cat-file') && args.includes('blob')) files.push(args.at(-1));
    } else if (command !== 'docker') {
      assert.equal(args[0], 'api');
      assert.ok(!args.includes('--method'));
      assert.ok(!args.includes('-f'));
    }
  }
  assert.deepEqual(files, [input.local + ':package.json', input.local + ':package-lock.json']);
  const expected = [
    ['remote', 'get-url', '--all', 'origin'],
    ['rev-parse', '--show-toplevel'],
    ['remote', 'get-url', '--all', 'origin'],
    ['remote', 'get-url', '--push', '--all', 'origin'],
  ];
  assert.deepEqual(installationReads, [...expected, ...expected]);
});

test('independent automation clones cannot enter local or direct registration, including on recheck', async (t) => {
  const { request, input, folder, calls, repo } = checkout(t);
  const installation = input.installation;
  input.installation = 'git@github.com:' + repo.toUpperCase() + '.git';
  await assert.rejects(request('detect', {}), /self-development/);
  assert.ok(calls.every(([command]) => command === 'git'));
  input.installation = 'invalid-private-url';
  await assert.rejects(request('detect', {}), (error) => !error.message.includes('invalid-private-url'));
  for (const direct of [false, true]) {
    input.installation = installation;
    const { review } = await request('review', await draft(request, { direct, merge: direct }));
    input.installation = input.fetch;
    await assert.rejects(request('save', { review }), /self-development/);
    assert.ok(!existsSync(folder));
  }
});

test('a renamed installation cannot register itself through a distinct origin name', async (t) => {
  const { request, input, folder, repo, calls } = checkout(t);
  input.installation = 'git@github.com:old-owner/tool.git';
  const separate = input.installationRepo;
  const redirected = { full_name: repo, node_id: input.repository.node_id };
  input.installationRepo = redirected;
  assert.deepEqual(await request('detect', {}), { repo });
  assert.ok(calls.every(([command]) => command === 'git'));
  await assert.rejects(request('inspect', { repo }), /self-development/);
  assert.ok(!calls.some(([, args]) => args.includes('ls-tree')));
  for (const direct of [false, true]) {
    input.installationRepo = separate;
    const { review } = await request('review', await draft(request, { direct, merge: direct }));
    input.installationRepo = redirected;
    await assert.rejects(request('save', { review }), /self-development/);
    assert.ok(!existsSync(folder));
  }
});

test('installation access and identity must be verifiable and stable through save', async (t) => {
  const { request, input, repo, folder } = checkout(t);
  await request('detect', {});
  const original = input.installationRepo;
  for (const metadata of [null, {}, { node_id: 'invalid' }, { node_id: ['R_automation'] }]) {
    input.installationRepo = metadata;
    await assert.rejects(request('inspect', { repo }), /installation/);
  }
  input.installationRepo = original;
  const { review } = await request('review', await draft(request));
  input.installationRepo = { ...original, node_id: 'R_other' };
  await assert.rejects(request('save', { review }), /changed/);
  assert.ok(!existsSync(folder));
});

test('origin/main must resolve uniquely to the verified tracking commit during inspection and save', async (t) => {
  const { request, input, repo, calls, folder } = checkout(t);
  await request('detect', {});
  assert.equal(input.local, input.ref.object.sha);
  // A local branch refs/heads/origin/main shadows the tracking ref used by discovery.
  input.shorthand = 'b'.repeat(40);
  input.symbolic = 'refs/heads/origin/main';
  await assert.rejects(request('inspect', { repo }), /origin\/main/);
  input.shorthand = input.local;
  input.symbolic = '';
  await assert.rejects(request('inspect', { repo }), /origin\/main/);
  assert.ok(!calls.some(([, args]) => args.includes('ls-tree')));
  input.symbolic = 'refs/remotes/origin/main';
  const { review } = await request('review', await draft(request));
  input.shorthand = 'b'.repeat(40);
  await assert.rejects(request('save', { review }), /origin\/main/);
  assert.ok(!existsSync(folder));
});

test('reject mismatched origins and linked, reserved or nested directories before a remote read', async (t) => {
  const { input, calls, source, root } = checkout(t);
  const original = input.fetch;
  for (const url of [
    'https://example.invalid/sample/catalog', original + '\n' + original,
    'https://user:synthetic-private-text@github.com/sample/catalog', 'git@github.com:other/catalog.git',
  ]) {
    input.push = url;
    await assert.rejects(source.detect(), (error) => !error.message.includes('synthetic-private-text'));
  }
  input.push = original;
  input.root = join(root, 'nested');
  await assert.rejects(source.detect());
  input.root = root;
  symlinkSync(root, join(root, '.git', 'commondir'));
  await assert.rejects(source.detect());
  let touched = false;
  const local = discovery(import.meta.dirname, async () => {
    touched = true;
    throw Error('reserved checkout');
  });
  await assert.rejects(local.detect());
  assert.equal(touched, false);
  assert.ok(calls.every(([command]) => command === 'git'));
});

test('stale, inaccessible, empty or unsupported targets fail closed before review', async (t) => {
  const { request, input, repo, folder } = checkout(t);
  await request('detect', {});
  const original = structuredClone(input);
  for (const change of [
    { user: {} }, { user: { login: '<img>' } }, { local: '0'.repeat(40) },
    { ref: {} }, { dockerFailure: true }, { tree: '' }, { tree: original.tree.replace('100644', '120000') },
    { lock: null }, { scripts: { build: 'only' } }, { scripts: { test: 123 } },
    { scripts: { 'test:malicious;echo': 'text' } },
    ...[{ archived: true }, { disabled: true }, { permissions: {} }, { has_issues: false },
      { visibility: 'public' }, { visibility: 'internal' },
      { full_name: 'different/sample' }, { default_branch: 'other' }, { node_id: 'invalid' }, { private: null }]
      .map((data) => ({ repository: { ...original.repository, ...data } })),
  ]) {
    Object.assign(input, structuredClone(original), { dockerFailure: false }, change);
    await assert.rejects(request('inspect', { repo }), (error) => !error.message.includes('synthetic-private-text'));
  }
  Object.assign(input, original);
  const result = await request('inspect', { repo });
  const { review } = await request('review', {
    inspection: result.inspection, port: result.port, name: result.name, checks: result.checks,
    postgres: false, direct: false, public: false, merge: false,
  });
  input.local = '1'.repeat(40);
  await assert.rejects(request('save', { review }), /origin\/main/);
  assert.equal(result.repo, repo);
  assert.ok(!existsSync(folder));
});
