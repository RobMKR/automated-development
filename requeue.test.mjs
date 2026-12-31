import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cached, editQueue, issueView } from './dashboard.mjs';
import { pausedAttempts } from './reporter.mjs';
import { select } from './issue-selector.mjs';

const issue = (number, state, depends = '') => ({
  number,
  title: 'Task ' + number,
  state: 'open',
  body: 'Epic #5\n' + depends,
  labels: [{ name: 'P1: High' }, ...(state ? [{ name: 'automation:' + state }] : [])],
});
const completed = { state: 'closed', state_reason: 'completed' };
function fixture(from) {
  const task = issue(32, from, 'Depends on #25, #85');
  const dep = issue(85, null, 'Depends on #80');
  const issues = [task, dep, issue(80), { ...issue(25), ...completed }];
  const attempt = { number: 32, stage: 'triage', status: from };
  const attempts = new Map([[32, attempt]]);
  const inventory = cached(45000, async () => structuredClone(issues));
  const writes = [],
    pulls = [];
  const gh = {
    issue: async () => task,
    list: async (path) => {
      assert.equal(path, 'pulls?state=open');
      return pulls;
    },
    async setState(n, next, expected, current) {
      assert.equal(current, task);
      writes.push([n, next, expected]);
      task.labels = issue(n, next).labels;
      return task;
    },
  };
  const data = { number: 32, from, waitFor: 85 };
  const edit = (args = data, op = 'queue') => editQueue(gh, inventory, op, args, () => attempts);
  const row = () => issueView(issues, attempts).find((i) => i.number === 32);
  return { issues, inventory, task, dep, attempt, attempts, writes, pulls, data, edit, row };
}

for (const from of ['needs-input', 'blocked']) {
  test(from + ' can wait explicitly, with no runnable work until completion', async () => {
    const { row, edit, writes, issues, dep } = fixture(from);
    assert.equal(row().canRequeue, true);
    assert.equal(row().waitFor, 85);
    assert.equal(row().next, 80);
    await assert.rejects(edit({ number: 32, from }), /dependency #85/);
    await edit();
    assert.deepEqual(writes, [[32, 'ready', from]]);
    assert.equal(row().order, -1);
    assert.equal(row().state, 'ready');
    assert.equal(select(issues).ready.length, 0);
    Object.assign(dep, { state: 'closed', state_reason: 'not_planned' });
    assert.equal(select(issues).ready.length, 0);
    Object.assign(dep, completed);
    assert.equal(row().order, 0);
    assert.equal(select(issues).ready[0].number, 32);
  });
  test(from + ' can requeue normally when prerequisites are complete', async () => {
    const { dep, edit, row } = fixture(from);
    Object.assign(dep, completed);
    assert.equal(row().waitFor, undefined);
    await edit({ number: 32, from });
    assert.equal(row().order, 0);
  });
}
test('a malformed dependency cannot authorize requeue even with a matching wait target', async () => {
  for (const list of ['#85; #80', '#85\nand #80', '#85\r\n, #80', '#85\r; other/repo#80']) {
    const f = fixture('blocked');
    f.task.body = 'Epic #5\nDepends on ' + list;
    assert.equal(f.row().canRequeue, false);
    await assert.rejects(f.edit(), /Invalid dependency/);
    assert.deepEqual(f.writes, []);
  }
});
test('waiting entries can be removed without a run', async () => {
  const { edit, row, writes } = fixture('blocked');
  await edit();
  await edit({ number: 32 }, 'remove');
  assert.equal(row().state, undefined);
  assert.deepEqual(writes.at(-1), [32, null, 'ready']);
});
test('rejects stale snapshots, wrong labels, missing history and unsafe retries without writing', async () => {
  for (const change of [
    (f) => Object.assign(f.dep, completed),
    (f) => Object.assign(f.dep, { state: 'closed', state_reason: 'not_planned' }),
    (f) => f.issues.splice(1, 1),
    (f) => f.task.labels.push({ name: 'automation:review' }),
    (f) => f.task.labels.push({ name: 'Post-MVP' }),
    (f) => (f.task.title = '[Pending approval] Task'),
    (f) => (f.task.body += ', #80'),
    (f) => (f.task.body = 'Epic #5\nDepends on #80'),
    (f) => (f.data.from = 'needs-input'),
    (f) => delete f.data.from,
    (f) => f.attempts.clear(),
    (f) => (f.attempt.stage = 'implement'),
    (f) => (f.attempt.head = 'abc'),
    (f) => (f.attempt.pr = 123),
    (f) => f.pulls.push({ number: 123, head: { ref: 'codex/automated-32-abc' } }),
  ]) {
    const f = fixture('blocked');
    await f.inventory();
    change(f);
    await assert.rejects(f.edit());
    assert.deepEqual(f.writes, []);
  }
});
test('shows prior PR and avoids duplicate work when it is linked by body', () => {
  const f = fixture('blocked');
  f.issues.push({ number: 128, state: 'open', pull_request: {}, body: 'Closes #32' });
  assert.equal(f.row().pr, 128);
  assert.ok(!f.row().canRequeue);
});
test('an older triage report is used only until superseded by a newer attempt', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const save = (name, items) => writeFileSync(join(dir, name + '.json'), JSON.stringify({ items }));
  const { attempt } = fixture('blocked');
  save('2026-12-24T16-04-03.992Z', [attempt]);
  save('latest', [{ number: 33 }]);
  assert.deepEqual(pausedAttempts([32], dir).get(32), attempt);
  save('latest', [{ ...attempt, pr: 123 }]);
  assert.equal(pausedAttempts([32], dir).get(32).pr, 123);
});

test('newer checkpoints and incomplete runs hide older stopped reviews', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'review-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const items = [{ number: 85, status: 'stopped' }];
  writeFileSync(join(dir, '2026-12-24T16-04-03.992Z.json'), JSON.stringify({ items, finished: 'then' }));
  const candidate = () => pausedAttempts([85], dir, true).get(85);
  assert.deepEqual(candidate(), items[0]);
  for (const report of [{ items }, { items, protocol: 1, finished: 'later' }]) {
    writeFileSync(join(dir, 'latest.json'), JSON.stringify(report));
    assert.equal(candidate(), undefined);
  }
});

test('a blocker omitted from the dependency list is still visible from the prior handoff', () => {
  const f = fixture('blocked');
  f.task.body = 'Epic #5\nDepends on #25';
  f.attempt.handoffs = [
    { body: '[Automation][Astra][BLOCKED] issue=32\n\nRequires #85 first. Extra details.' },
  ];
  assert.equal(f.row().lastBlock, 'Requires #85 first.');
  assert.equal(f.row().canRequeue, true);
});

test('one batch unlocks each level only after the prior issue completes', async () => {
  const issues = [
    issue(30, 'ready', 'Depends on #85'),
    issue(32, 'ready', 'Depends on #85'),
    issue(85, null, 'Depends on #80'),
    issue(80),
  ];
  const inventory = cached(45000, async () => structuredClone(issues));
  const get = (n) => issues.find((i) => i.number === n);
  const gh = {
    issue: async (n) => get(n),
    list: async () => [],
    async setState(n, next, expected) {
      assert.equal(expected, null);
      get(n).labels.push({ name: 'automation:' + next });
      return get(n);
    },
  };
  const add = (data) => editQueue(gh, inventory, 'queue', data);
  await assert.rejects(add({ number: 85 }), /dependency #80/);
  await add({ number: 85, waitFor: 80 });
  assert.deepEqual(select(issues).ready, []);
  await add({ number: 80 });
  const attempted = new Set();
  const ready = () => select(issues, attempted).ready.map((i) => i.number);
  for (const [number, expected] of [
    [80, [80]],
    [85, [85]],
    [30, [30, 32]],
    [32, [32]],
  ]) {
    assert.deepEqual(ready(), expected);
    attempted.add(number);
    assert.deepEqual(ready(), expected.slice(1));
    Object.assign(get(number), completed);
  }
  assert.deepEqual(ready(), []);
});

test('new waiting tasks require a fresh matching prerequisite, no related PR and normal scope checks', async () => {
  for (const change of [
    (f) => Object.assign(f.dep, completed),
    (f) => f.pulls.push({ number: 99, body: 'Closes #32' }),
    (f) => f.task.labels.push({ name: 'Post-MVP' }),
    (f) => f.task.labels.push({ name: 'automation:running' }),
    (f) => (f.task.body += ', #80'),
    (f) => (f.data.waitFor = 80),
    (f) => (f.data.waitFor = '85'),
  ]) {
    const f = fixture(undefined);
    await f.inventory();
    change(f);
    await assert.rejects(f.edit());
    assert.deepEqual(f.writes, []);
  }
});
