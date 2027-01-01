import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalQueue } from './local-queue.mjs';
import { captureClaim, processIssue } from './workflow.mjs';
import { settings } from './settings.mjs';
import { location, realRemote, repository, statePath, planChecks, validate } from './profile.mjs';

test('setup pins the exact owner and repository and rejects paths and shell input', () => {
  const repo = 'acme/product';
  assert.ok(realRemote('git@github.com:acme/product.git', repo));
  assert.ok(realRemote('https://github.com/acme/product', repo));
  for (const candidate of [
    'git@github.com:other/product.git',
    'https://example.com/acme/product',
    'https://github.com/acme/product-old',
    'https://github.com/acme/product\nhttps://github.com/other/product',
  ])
    assert.ok(!realRemote(candidate, repo));
  for (const bad of ['../other', 'a/..', 'a/../../x', 'test app/repo', 'a/b.git', 'x/b?token=bad', 'a/'])
    assert.throws(() => repository(bad));
  assert.throws(() => location('../foo'));
  assert.throws(() => validate({ ...settings, checks: ['test', 'build; exit 0'] }));
  assert.throws(() => validate({ ...settings, private: false }));
  assert.throws(() => validate({ ...settings, checks: ['build'] }));
  assert.throws(() => validate({ ...settings, slack: { team: 'TTESTTEAM00' } }));
});
test('queue isolation includes repository identity, checkout, actor and delivery mode', () => {
  for (const replacement of [
    { repo: 'another/sample-app' },
    { node: 'R_newRepo' },
    { account: 'another' },
    { checkout: '/tmp/other' },
    { delivery: 'local' },
  ])
    assert.notEqual(statePath(settings), statePath({ ...settings, ...replacement }));
});
test('test commands come from target scripts', () => {
  assert.deepEqual(planChecks({ build: 'tsc', migrate: 'db', test: 'test' }), ['build', 'migrate', 'test']);
  assert.deepEqual(planChecks({ export: 'app', test: 'test', typecheck: 'tsc' }, 'test,typecheck,export'), [
    'test',
    'typecheck',
    'export',
  ]);
  assert.throws(() => planChecks({ build: 'tsc' }));
  assert.throws(() => planChecks({ test: 'test' }, 'test,missing'));
});
test('local-only handoffs run checks, fix and re-review without a PR, write API, or merge', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const strict = settings.strict;
  settings.strict = false;
  t.after(() => { settings.strict = strict; });
  const gh = new LocalQueue(undefined, dir);
  await assert.rejects(gh.api('pulls', 'POST'), /cannot write/);
  const raw = {
    number: 11,
    title: 'Example',
    state: 'open',
    body: 'Acceptance criteria',
    labels: [{ name: 'automation:ready' }],
  };
  gh.issue = async () => gh.project(raw);
  gh.comments = async () => [];
  gh.list = async () => [];
  assert.deepEqual((await gh.issue(11)).labels, []);
  await gh.setState(11, 'ready', null);
  const item = { number: 11, claim: await captureClaim(gh, await gh.issue(11)) };
  const calls = [];
  const tested = [];
  const workspace = {
    create(i) {
      Object.assign(i, { base: 'a'.repeat(40), branch: 'codex/fixture', path: '/test' });
    },
    publish(i) {
      i.head = String(i.round).repeat(40);
      return ['src/example.ts'];
    },
    currentMain(i) {
      return i.base;
    },
    test(i) {
      tested.push(i.head);
      return i.round === 1
        ? { state: 'failed', head: i.head, failed: 'check' }
        : { state: 'passed', head: i.head, steps: settings.checks.map((c) => 'npm run ' + c) };
    },
  };
  const verdicts = ['READY', 'IMPLEMENTED', 'FIXES', 'REQUEST_CHANGES', 'FIXES', 'APPROVE'];
  await processIssue(item, await gh.issue(11), {
    gh,
    workspace,
    config: { maxRounds: 3, autoMerge: true },
    worker(stage) {
      calls.push(stage);
      return { status: verdicts.shift(), report: 'Sample report' };
    },
    refresh() {},
    save() {},
  });
  assert.deepEqual(calls, ['triage', 'implement', 'fix', 'review', 'fix', 'review']);
  assert.equal(item.status, 'reviewed');
  assert.equal(item.pr, undefined);
  assert.equal(tested.length, 3);
  assert.ok(item.handoffs.every((h) => h.local));
  assert.equal(item.handoffs.at(-1).head, item.head);
  assert.equal((await gh.issue(11)).labels[0].name, 'automation:reviewed');
});
