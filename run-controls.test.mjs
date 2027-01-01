import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gate, protocol, intentFile, controlStatus, resumeReport, unfinished } from './run-controls.mjs';
import { options } from './options.mjs';
import { settings } from './settings.mjs';
import { restoredConfig } from './run-controls.mjs';
const config = options([
  '--minutes',
  '90',
  '--battery',
  '25',
  '--draft-only',
  '--reserve',
  '30',
  '--issues',
  '2',
  '--rounds',
  '2',
  '--order',
  'priority-desc,date-desc:3,1',
]);
const now = Date.now();
function saved() {
  return {
    config: { ...config },
    session: '55555555-1234-4321-a234-000000000001',
    protocol,
    deadline: now + 50000,
    items: [
      { number: 3, status: 'merged' },
      { number: 1, checkpoint: { step: 'review' }, status: 'running', testFix: 2 },
    ],
  };
}
test('control requests are scoped to a run and stop after issue never interrupts the current stage', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-ctrl-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const io = intentFile(dir);
  const r = saved();
  const ctrl = new AbortController();
  const boundary = gate(r, ctrl, io.read);
  io.write(crypto.randomUUID(), 'stop');
  assert.equal(boundary(true), false);
  io.write(r.session, 'after');
  assert.equal(boundary(), false);
  assert.equal(boundary(true), true);
  assert.equal(controlStatus(r, true, io.read).mode, 'draining');
  io.write(r.session, 'continue');
  assert.equal(boundary(true), false);
  io.write(r.session, 'pause');
  assert.equal(ctrl.signal.aborted, false);
  assert.throws(() => boundary(), /Paused at checkpoint/);
  assert.equal(ctrl.signal.aborted, true);
});
test('only unfinished crash sessions can restart automatically, never paused, stopped, legacy or expired runs', () => {
  const r = saved();
  assert.equal(controlStatus(r, false, () => undefined, now).auto, true);
  assert.equal(controlStatus(r, true, () => undefined).mode, 'running');
  for (const cmd of ['stop', 'pause']) {
    const state = controlStatus(r, false, () => cmd, now);
    assert.equal(state.auto, false);
    assert.throws(() => resumeReport(r, state, true), /Automatic restart/);
  }
  for (const suspended of ['paused', 'stopped']) {
    const sample = { ...r, suspended, suspendedAt: now };
    const state = controlStatus(sample, false, () => undefined, now + 9000000);
    assert.equal(state.mode, suspended);
    assert.equal(state.auto, false);
    assert.equal(state.remaining, 50000);
  }
  assert.equal(controlStatus(r, false, () => undefined, now + 9000000).auto, false);
  assert.equal(controlStatus({ ...r, recoveryInProgress: true }, false, () => undefined, now).auto, false);
  assert.equal(controlStatus({ ...r, finished: 'done' }, false, () => undefined).mode, 'idle');
  assert.equal(controlStatus({}, true, () => undefined).mode, 'legacy');
  assert.equal(controlStatus({}, false, () => undefined).mode, 'idle');
});
test('recovery preserves the issue limit, order, reserve, draft mode, counters and remaining runtime', () => {
  const r = saved();
  const state = controlStatus(r, false, () => 'after', now);
  assert.equal(state.after, true);
  const resumed = resumeReport(r, state, true, now);
  assert.deepEqual(resumed.config, config);
  assert.equal(resumed.items.length, config.maxIssues);
  assert.equal(unfinished(resumed).number, 1);
  assert.equal(unfinished(resumed).testFix, 2);
  assert.equal(resumed.deadline, now + 50000);
  assert.notEqual(resumed.session, state.id);
  assert.throws(() => resumeReport(resumed, state, false), /No suspended/);
  const invalid = saved();
  invalid.config.stopAtPercent = 0;
  assert.throws(() => resumeReport(invalid, state, false), /Invalid/);
});
test('control CLI flags are mutually exclusive', () => {
  for (const mode of ['pause', 'after', 'continue', 'stop', 'resume']) {
    assert.equal(options(['--' + mode]).mode, mode);
    assert.throws(() => options(['--' + mode, '--init']));
  }
});

import { work } from './runner.mjs';
import { captureClaim } from './workflow.mjs';
const task = (number) => ({
  number,
  title: 'Task ' + number,
  state: 'open',
  body: 'Epic #4',
  labels: [{ name: 'automation:ready' }, { name: 'P1: High' }],
});
function batch(settings = {}) {
  const report = { ...saved(), items: [] };
  const ctrl = new AbortController();
  const usage = {
    models: async () => ['gpt-6.2-sol', 'gpt-6.3-astra'],
    read: async () => 75,
    power: async () => ({ onAC: true, battery: 5 }),
    ...settings,
  };
  const gh = {
    issues: async () => [task(1), task(3)], issue: async (n) => task(n),
    queuedByOwner: async () => 'github:1', comments: async () => [],
  };
  const run = (processTask, read = () => undefined) =>
    work(config, gh, {}, ctrl, usage, report, () => {}, { processTask, read });
  return { report, ctrl, gh, run };
}
test('stop after issue completes the current issue and never picks its successor', async () => {
  const { report, run } = batch();
  let action;
  const result = await run(
    async (item, issue, { boundary }) => {
      action = 'after';
      assert.equal(boundary(), false);
      item.status = 'merged';
    },
    () => action,
  );
  assert.equal(result, 'Stopped after issue');
  assert.deepEqual(
    report.items.map((i) => [i.number, i.status]),
    [[3, 'merged']],
  );
});
test('resume goes to the saved worktree before queue selection even at the issue cap', async () => {
  const { report, run, gh } = batch();
  report.items = saved().items;
  gh.issues = async () => assert.fail('should not select');
  const result = await run(async (item, issue) => {
    assert.equal(issue.number, 1);
    assert.equal(item.testFix, 2);
    delete item.checkpoint;
    item.status = 'merged';
  });
  assert.equal(result, 'Issue limit reached');
  assert.equal(report.items.length, 2);
});
test('an interruption before first scope capture cannot adopt a closed or changed claim', async () => {
  for (const edit of [{ state: 'closed' }, { title: 'Different task' }, { body: 'Changed scope' }]) {
    const { report, run, gh } = batch();
    report.items.push({ number: 1, status: 'running', stage: 'claim', claim: await captureClaim(gh, task(1)) });
    gh.issue = async () => ({ ...task(1), ...edit });
    await assert.rejects(
      run(() => assert.fail('must not run')),
      /changed claim/,
    );
  }
});
test('a requested pause unwinds at a boundary, preserving the task and blockers', async () => {
  const { report, run } = batch();
  let action;
  await assert.rejects(
    run(
      async (item, issue, { boundary }) => {
        action = 'pause';
        item.checkpoint = { step: 'local' };
        boundary();
      },
      () => action,
    ),
    /Paused at checkpoint/,
  );
  assert.equal(unfinished(report).status, 'paused');
  assert.equal(unfinished(report).checkpoint.step, 'local');
});
test('a budget stop before recovery cannot start work', async () => {
  const { report, run } = batch({ read: async () => 30 });
  report.items = saved().items;
  await assert.rejects(
    run(() => assert.fail('must not run')),
    /reserve/,
  );
  assert.equal(unfinished(report).testFix, 2);
});

test('non-live runner commands reach preflight without a report or a live account', () => {
  // Run the CLI entry point with fixture settings. Stop at the first service boundary.
  const preload = `
    import { Github } from '${new URL('./github.mjs', import.meta.url)}';
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    Github.prototype.preflight = async () => { throw Error('fixture preflight reached'); };
  `;
  for (const args of [['--doctor'], ['--init'], ['--plan'], ['--queue', '3'],
    ['--queue-rebase', '3@' + 'a'.repeat(40)]]) {
    const result = spawnSync(process.execPath, [
      '--import', 'data:text/javascript,' + encodeURIComponent(preload), 'runner.mjs', ...args,
    ], { cwd: import.meta.dirname, encoding: 'utf8', env: { NODE_TEST_CONTEXT: 'child-v8' } });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /fixture preflight reached/, args[0] + ' ' + result.stderr);
  }
});

test('self-development cannot start or resume below the weekly reserve floor', (t) => {
  const lower = options(['--reserve', '20']);
  settings.selfDevelopment = true;
  t.after(() => { delete settings.selfDevelopment; });
  assert.throws(() => options(['--reserve', '29']), /reserve/);
  assert.throws(() => restoredConfig(lower), /reserve/);
  assert.equal(restoredConfig(config).stopAtPercent, 30);
});
