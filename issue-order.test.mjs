import test from 'node:test';
import assert from 'node:assert/strict';
import { issueView, startArgs } from './dashboard.mjs';
import { compareIssues, defaultOrder, queueLayout, reconcileOrder } from './issue-order.mjs';
import { options } from './options.mjs';
import { select } from './issue-selector.mjs';

const issue = (number, p, day, hour = 10) => ({
  number,
  title: 'Task ' + number,
  body: 'Epic #4',
  state: 'open',
  created_at: '2026-12-' + day + 'T' + hour + ':00:00Z',
  labels: [{ name: 'P' + p + ': Task' }, { name: 'automation:ready' }, { name: 'bug' }],
});
const issues = [issue(1, 2, 22), issue(2, 1, 22, 16), issue(3, 3, 20), issue(4, 1, 21), issue(5, 2, 22, 11)];
const settings = {
  minutes: 90,
  issues: 3,
  rounds: 2,
  battery: 25,
  reserve: 30,
  autoMerge: true,
  slack: false,
};
const numbers = (items) => items.map((i) => i.number);
test('picker, queue preview and runner use the same creation timestamps and urgency in both directions', () => {
  const view = issueView(issues);
  assert.deepEqual(view[0].labels, ['P1: Task', 'bug']);
  for (const [order, expected] of [
    [defaultOrder, [4, 2, 1, 5, 3]],
    ['priority-asc,date-desc', [2, 4, 5, 1, 3]],
    ['priority-desc,date-asc', [3, 1, 5, 4, 2]],
    ['priority-desc,date-desc', [3, 5, 1, 2, 4]],
    ['date-asc,priority-asc', [3, 4, 2, 1, 5]],
    ['date-asc,priority-desc', [3, 4, 1, 5, 2]],
    ['date-desc,priority-asc', [2, 5, 1, 4, 3]],
    ['date-desc,priority-desc', [5, 1, 2, 4, 3]],
  ]) {
    const config = options(startArgs({ ...settings, order }));
    assert.equal(config.order, order);
    assert.deepEqual(numbers([...view].sort(compareIssues(order))), expected);
    assert.deepEqual(numbers(select(issues, new Set(), config.order).ready), expected);
  }
});
test('filters never authorize work and invalid sort options cannot be injected', () => {
  const blocked = issue(6, 1, 20);
  blocked.labels.push({ name: 'Post-MVP' });
  const unqueued = issue(7, 1, 21);
  unqueued.labels.splice(1, 1);
  const result = select([...issues, blocked, unqueued], new Set([4]), defaultOrder);
  assert.deepEqual(numbers(result.ready), [2, 1, 5, 3]);
  assert.deepEqual(numbers(result.skipped), [6]);
  for (const order of [
    'priority-asc,priority-desc',
    'date-desc',
    '--slack',
    'date-asc,priority-asc extra',
    null,
    {},
  ])
    assert.throws(() => startArgs({ ...settings, order }));
});

test('manual order reaches the runner but never skips eligibility or dependencies', () => {
  const order = defaultOrder + ':32,30,85,80,91,92';
  const config = options(startArgs({ ...settings, order }));
  assert.equal(config.order, order);
  const batch = [80, 30, 32, 85, 91, 92].map((n) => issue(n, 1, 22));
  const [terms, quote, revise, accept, unqueued, blocked] = batch;
  accept.body += '\nDepends on #80';
  quote.body += '\nDepends on #85';
  revise.body += '\nDepends on #85';
  unqueued.labels.splice(1, 1);
  blocked.labels.push({ name: 'Post-MVP' });
  const ready = (attempted) => numbers(select(batch, attempted, config.order).ready);
  assert.deepEqual(ready(), [80]);
  Object.assign(terms, { state: 'closed', state_reason: 'completed' });
  assert.deepEqual(ready(), [85]);
  Object.assign(accept, { state: 'closed', state_reason: 'completed' });
  assert.deepEqual(ready(), [32, 30]);
  batch.push(issue(99, 2, 22), issue(98, 1, 21));
  assert.deepEqual(ready(new Set([32])), [30, 98, 99]);
});

test('reject malformed, duplicate or oversized manual lists before starting', () => {
  for (const suffix of ['0', '1,1', '1,', '1:4', '2 -v', '-1', '123456789', '1,02', '1,'.repeat(920) + '3']) {
    assert.throws(() => startArgs({ ...settings, order: defaultOrder + ':' + suffix }));
  }
});

test('automatic sorting, manual sorting and saved rankings respect each dependency', () => {
  const batch = [80, 85, 30, 32].map((n) => issue(n, n === 80 ? 3 : 1, 22));
  batch[1].body += '\nDepends on #80';
  batch[2].body += '\nDepends on #85';
  batch[3].body += '\nDepends on #85';
  const view = issueView(batch);
  for (const order of [defaultOrder, defaultOrder + ':30,85,80,32', 'date-desc,priority-desc:32,30,80,85']) {
    const { ids, limits, cycle } = queueLayout(view, order);
    assert.equal(cycle, false);
    assert.deepEqual(ids, order.startsWith('date') ? [80, 85, 32, 30] : [80, 85, 30, 32]);
    assert.deepEqual(limits.get(80), { min: 0, max: 0 });
    assert.deepEqual(limits.get(85), { min: 1, max: 1 });
    assert.deepEqual(limits.get(30), { min: 2, max: 3 });
    assert.deepEqual(limits.get(32), { min: 2, max: 3 });
  }
  assert.equal(reconcileOrder(view, defaultOrder + ':30,85,80,32'), defaultOrder + ':80,85,30,32');
  assert.equal(reconcileOrder(view, defaultOrder + ':32,30'), defaultOrder + ':80,85,32,30');
  batch[1].labels = batch[1].labels.filter((l) => l.name !== 'automation:ready');
  assert.deepEqual(queueLayout(issueView(batch), defaultOrder + ':32,30,80').ids, [80, 32, 30]);
});

test('multiple prerequisites bound moves in both directions and cycles stay visible', () => {
  const batch = [1, 2, 3, 4, 5].map((n) => issue(n, 1, 22));
  batch[3].body += '\nDepends on #1, #3';
  const order = defaultOrder + ':1,2,3,4,5';
  const { ids, limits } = queueLayout(issueView(batch), order);
  assert.deepEqual(ids, [1, 2, 3, 4, 5]);
  assert.deepEqual(limits.get(1), { min: 0, max: 2 });
  assert.deepEqual(limits.get(3), { min: 0, max: 2 });
  assert.deepEqual(limits.get(4), { min: 3, max: 4 });
  assert.deepEqual(limits.get(2), { min: 0, max: 4 });
  Object.assign(batch[2], { state: 'closed', state_reason: 'completed' });
  assert.equal(queueLayout(issueView(batch), order).limits.get(4).min, 1);
  batch[0].body += '\nDepends on #4';
  const cycle = queueLayout(issueView(batch), order);
  assert.ok(cycle.cycle);
  assert.deepEqual([...cycle.ids].sort(), [1, 2, 4, 5]);
  assert.equal(reconcileOrder(issueView(batch), order), defaultOrder);
});
