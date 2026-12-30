import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { Workspace } from './workspace.mjs';
import { settings } from './settings.mjs';

async function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'automation-base-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (cwd, ...args) =>
    execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const remote = join(root, 'remote.git');
  const main = join(root, 'repo');
  const path = join(root, 'worker');
  git(root, 'init', '--bare', '-b', 'main', remote);
  git(root, 'clone', remote, main);
  const local = (...args) => git(main, ...args);
  local('config', 'user.name', 'Test');
  local('config', 'user.email', 'test@example.test');
  local('config', 'commit.gpgSign', 'false');
  const push = (file, body) => {
    writeFileSync(join(main, file), body);
    local('add', file);
    local('commit', '-m', 'Update main');
    local('push', 'origin', 'main');
    return local('rev-parse', 'HEAD');
  };
  const base = push('PLAN.md', 'original\n');
  const item = { number: 88, round: 1, branch: 'codex/test', path, base };
  local('worktree', 'add', '-b', item.branch, path, base);
  const workspace = new Workspace(main);
  writeFileSync(join(path, 'PLAN.md'), 'Sol work\n');
  await workspace.publish(item);
  item.ci = { head: item.head, state: 'passed' };
  return { item, workspace, push, local, worker: (...args) => git(path, ...args) };
}

test('real Git merges repeated advances into one PR branch and checks only the PR delta', async (t) => {
  const { item, workspace, push, local, worker } = await setup(t);
  for (const file of ['package-lock.json', 'README.md']) {
    const previous = item.head;
    const tip = push(file, 'change from main\n');
    assert.equal(await workspace.currentMain(item), tip);
    assert.deepEqual(await workspace.updateMain(item), ['PLAN.md']);
    assert.equal(item.base, tip);
    assert.equal(item.ci, undefined);
    assert.equal(worker('show', 'HEAD:PLAN.md'), 'Sol work');
    assert.equal(worker('show', 'HEAD:' + file), 'change from main');
    assert.equal(worker('log', '-1', '--format=%P'), previous + ' ' + tip);
    assert.equal(local('rev-parse', 'origin/' + item.branch), item.head);
    assert.equal(worker('status', '--porcelain'), '');
    assert.equal(local('rev-parse', 'HEAD'), tip);
  }
});
test('a true conflict leaves the worker, index and remote PR untouched', async (t) => {
  const { item, workspace, push, local, worker } = await setup(t);
  const head = item.head;
  push('PLAN.md', 'conflicting change\n');
  await assert.rejects(workspace.updateMain(item), /Merge conflict with main in PLAN.md/);
  assert.deepEqual(item.conflicts, ['PLAN.md']);
  assert.equal(worker('rev-parse', 'HEAD'), head);
  assert.equal(local('rev-parse', 'origin/' + item.branch), head);
  assert.equal(worker('status', '--porcelain'), '');
  assert.equal(worker('show', 'HEAD:PLAN.md'), 'Sol work');
});
test('uncommitted changes and outside pushes never get overwritten', async (t) => {
  const { item, workspace, push, local, worker } = await setup(t);
  const head = item.head;
  push('README.md', 'new main\n');
  writeFileSync(join(item.path, 'PLAN.md'), 'unsaved\n');
  await assert.rejects(workspace.updateMain(item), /Uncommitted/);
  assert.match(worker('diff'), /unsaved/);
  local('push', 'origin', '--delete', item.branch);
  await assert.rejects(workspace.currentMain(item), /Remote PR branch changed/);
  assert.equal(worker('rev-parse', 'HEAD'), head);
});

test('every stage uses the assigned skill from the verified base, ignoring worktree changes', async (t) => {
  const { mkdirSync } = await import('node:fs');
  const { roleInstructions } = await import('./worker.mjs');
  const { item, local, push } = await setup(t);
  const root = local('rev-parse', '--show-toplevel');
  const roles = ['automation-sol-code', 'automation-astra-review'];
  const pathFor = (role) => '.agents/skills/' + role + '/SKILL.md';
  for (const role of roles) {
    for (const dir of [root, item.path]) mkdirSync(join(dir, '.agents/skills', role), { recursive: true });
    push(pathFor(role), '---\nname: ' + role + '\n---\nbase instructions for ' + role);
    writeFileSync(join(item.path, pathFor(role)), 'uncommitted substitute');
  }
  const base = local('rev-parse', 'HEAD');
  for (const stage of ['implement', 'fix', 'recheck', 'triage', 'review']) {
    const role = roles[stage === 'triage' || stage === 'review' ? 1 : 0];
    const prompt = await roleInstructions(stage, base, item.path);
    assert.ok(prompt.includes('base instructions for ' + role));
    assert.ok(!prompt.includes('uncommitted substitute'));
  }
  await assert.rejects(roleInstructions('triage', item.base, item.path));
  await assert.rejects(roleInstructions('implement', 'HEAD', item.path), /verified skill base/);
});

test('recover an interrupted push against the original branch without a duplicate commit', async (t) => {
  const { item, workspace, worker } = await setup(t);
  const before = item.head;
  item.checkpoint = { step: 'publish' };
  writeFileSync(join(item.path, 'PLAN.md'), 'fix after review\n');
  const push = workspace.push.bind(workspace);
  workspace.push = async () => {
    throw Error('Stop now');
  };
  await assert.rejects(
    workspace.publish(item, () => {}),
    /Stop now/,
  );
  const expected = worker('rev-parse', 'HEAD');
  assert.notEqual(expected, before);
  assert.equal(item.head, before);
  const snapshot = structuredClone(item);
  workspace.push = push;
  await workspace.publish(item, () => {});
  assert.equal(item.head, expected);
  assert.equal(worker('rev-parse', 'HEAD'), expected);
  workspace.push = async () => assert.fail('no duplicate push');
  await workspace.publish(snapshot, () => {});
  assert.equal(snapshot.head, expected);
});

test('a second local commit resumes without a remote branch or duplicate commit', async (t) => {
  const before = settings.delivery;
  t.after(() => {
    settings.delivery = before;
  });
  settings.delivery = 'local';
  const { item, workspace, worker, local } = await setup(t);
  const previous = item.head;
  item.round++;
  item.checkpoint = { step: 'publish' };
  writeFileSync(join(item.path, 'PLAN.md'), 'local fix\n');
  await assert.rejects(
    workspace.publish(item, () => {
      throw Error('Simulated crash');
    }),
    /crash/,
  );
  const pending = worker('rev-parse', 'HEAD');
  assert.notEqual(pending, previous);
  assert.equal(item.head, previous);
  assert.deepEqual(await workspace.publish(item, () => {}), ['PLAN.md']);
  assert.equal(item.head, pending);
  assert.equal(item.ci, undefined);
  assert.equal(worker('rev-parse', 'HEAD^'), previous);
  assert.equal(local('ls-remote', 'origin', 'refs/heads/' + item.branch), '');
  worker('push', 'origin', 'HEAD');
  await assert.rejects(workspace.publish(item), /Unexpected remote/);
});

test('recovery checks the registered checkout, preserves partial Sol work and refuses outside changes', async (t) => {
  const { item, workspace, local, worker } = await setup(t);
  const tmp = mkdtempSync(join(tmpdir(), 'automation-home-'));
  const saved = process.env.HOME;
  process.env.HOME = tmp;
  t.after(() => {
    process.env.HOME = saved;
    rmSync(tmp, { force: true, recursive: true });
  });
  const id = 'automated-88-abcdef01';
  worker('branch', '-m', 'codex/' + id);
  worker('push', 'origin', 'HEAD');
  item.branch = 'codex/' + id;
  const path = join(tmp, '.codex', 'worktrees', id, 'sample-app');
  const { mkdirSync } = await import('node:fs');
  mkdirSync(join(tmp, '.codex', 'worktrees', id), { recursive: true });
  local('worktree', 'move', item.path, path);
  item.path = path;
  item.checkpoint = { step: 'review' };
  await workspace.verifyRecovery(item);
  writeFileSync(join(path, 'PLAN.md'), 'incomplete edit');
  await assert.rejects(workspace.verifyRecovery(item), /Unexpected worktree/);
  item.checkpoint.step = 'code';
  await workspace.verifyRecovery(item);
  local('push', 'origin', '--delete', item.branch);
  await assert.rejects(workspace.verifyRecovery(item), /Remote branch changed/);
});
