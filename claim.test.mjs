import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cached, editQueue } from './dashboard.mjs';
import { Github, account } from './github.mjs';
import { LocalQueue } from './local-queue.mjs';
import { eligibility, prefix } from './issue-selector.mjs';
import { options } from './options.mjs';
import { work } from './runner.mjs';
import { captureClaim, processIssue, scopeSnapshot } from './workflow.mjs';

const label = (state) => ({ name: prefix + state });
const clone = (value) => JSON.parse(JSON.stringify(value));

// Use the real selector, checkpoint, label writes and reconciliation against
// in-memory GitHub data. No worker, network, checkout or credential access.
function fixture(body = 'Epic #2\nDepends on #3') {
  const task = {
    number: 1, node_id: 'I_task', title: 'Example', body, state: 'open',
    labels: [{ name: 'P1' }, label('ready')],
  };
  const epic = { number: 2, title: 'Parent', body: '', state: 'open', labels: [] };
  const dependency = { ...epic, number: 3, state: 'closed', state_reason: 'completed' };
  const issues = new Map([[1, task], [2, epic], [3, dependency]]);
  const events = [], pulls = [], comments = [], writes = [], actions = [];
  function event(action, state, login = account) {
    events.push({ id: events.length + 1, actor: { login }, label: label(state), event: action });
  }
  event('labeled', 'ready');
  const gh = new Github();
  gh.issues = async () => clone([...issues.values()]);
  gh.issue = async (n) => clone(issues.get(n));
  gh.comments = async (n) => clone(comments.filter((c) => c.n === n));
  gh.list = async (path) => {
    if (path === 'issues/1/events') return clone(events);
    assert.equal(path, 'pulls?state=open');
    return clone(pulls);
  };
  gh.api = async (path, method, data) => {
    if (method === 'POST') {
      assert.equal(path, 'issues/1/labels');
      assert.deepEqual(data.labels, [prefix + 'running']);
      task.labels.push(label('running'));
      event('labeled', 'running');
    } else {
      assert.equal(method, 'DELETE');
      assert.equal(path, 'issues/1/labels/automation%3Aready');
      task.labels = task.labels.filter((l) => l.name !== prefix + 'ready');
      event('unlabeled', 'ready');
    }
    writes.push(method);
  };
  const config = options(['--issues', '1', '--draft-only']);
  const usage = {
    models: async () => ['gpt-6.2-sol', 'gpt-6.3-astra'], read: async () => 90,
    power: async () => ({ onAC: true, battery: 100 }),
  };
  const workspace = { create() { actions.push('create'); } };
  const worker = (stage) => {
    actions.push(stage);
    throw Error('fixture reached worker boundary');
  };
  const run = (report, save) => work(config, gh, workspace, new AbortController(), usage, report, save, {
    read: () => undefined,
    processTask: (item, issue, ctx) => processIssue(item, issue, { ...ctx, worker }),
  });
  async function selected() {
    const report = { items: [] };
    await assert.rejects(run(report, () => {
      if (report.items.length) throw Error('crash after pickup');
    }), /crash after pickup/);
    assert.equal(report.items.length, 1);
    assert.equal(report.items[0].checkpoint, undefined);
    return clone(report);
  }
  async function interrupt(after) {
    const [item] = (await selected()).items;
    let saved;
    const save = () => {
      saved = clone(item);
      if (!after && item.checkpoint.transition) throw Error('crash');
    };
    const api = gh.api;
    gh.api = async (...args) => {
      await api(...args);
      if (writes.length === after) throw Error('crash');
    };
    await assert.rejects(processIssue(item, await gh.issue(1), { gh, save, worker, workspace }), /crash/);
    gh.api = api;
    assert.equal(saved.checkpoint.transition.to, 'running');
    return saved;
  }
  const resume = async (item) => processIssue(item, await gh.issue(1), { gh, save() {}, worker, workspace });
  return { task, epic, dependency, issues, events, event, comments, pulls, writes, actions,
    gh, run, selected, interrupt, resume, workspace };
}

test('an explicit dependency on the epic must remain completed, even when its state stays closed', async () => {
  const f = fixture('Epic #3\nDepends on #3');
  const report = await f.selected();
  for (const state of ['not_planned', 'reopened']) {
    f.dependency.state_reason = state;
    if (state === 'reopened') f.dependency.state = 'open';
    assert.match(eligibility(f.task, f.issues), /Unfinished dependency #3/);
    await assert.rejects(f.run(clone(report), () => {}), /Unfinished dependency #3/);
  }
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.writes, []);
  f.task.body = 'Epic #3';
  await scopeSnapshot(f.gh, f.task, { handoffs: [] });
});

for (const [scenario, change, reason] of [
  ['missing binding', (f, item) => delete item.claim, /changed claim/],
  ['legacy issue digest', (f, item) => item.claim = item.claim.issue, /changed claim/],
  ['closed task', (f) => f.task.state = 'closed', /changed claim/],
  ['replacement issue', (f) => f.task.node_id = 'I_other', /changed claim/],
  ['approval gate', (f) => f.task.title = '[Pending approval] Example', /changed claim/],
  ['priority change', (f) => f.task.labels[0].name = 'P2', /changed claim/],
  ['extra status', (f) => f.task.labels.push(label('review')), /Queue status/],
  ['missing label', (f) => f.task.labels.pop(), /Queue status/],
  ['another actor', (f) => { f.event('unlabeled', 'ready'); f.event('labeled', 'ready', 'other'); }, /Queue label/],
  ['new owner approval', (f) => { f.event('unlabeled', 'ready'); f.event('labeled', 'ready'); }, /authorization changed/],
  ['discussion', (f) => f.comments.push({ n: 1, id: 8, body: 'changed', user: { login: 'j' } }), /changed claim/],
  ['parent changes', (f) => f.epic.body = 'New scope', /changed claim/],
  ['prerequisite changes', (f) => f.dependency.title = 'New scope', /changed claim/],
  ['reopened prerequisite', (f) => f.dependency.state = 'open', /Unfinished dependency/],
  ['pull as prerequisite', (f) => f.dependency.pull_request = {}, /Unfinished dependency/],
  ['competing pull', (f) => f.pulls.push({ number: 9, title: 'Fix #1' }), /Existing related PR/],
]) test('first saved pickup refuses ' + scenario + ' before writes or work', async () => {
  const f = fixture();
  const report = await f.selected();
  change(f, report.items[0]);
  await assert.rejects(f.run(report, () => {}), reason);
  assert.deepEqual(f.actions, []);
  assert.deepEqual(f.writes, []);
});

for (const after of [0, 1, 2]) {
  test('claim resumes once after ' + after + ' GitHub writes', async () => {
    const f = fixture();
    const saved = await f.interrupt(after);
    await assert.rejects(f.resume(saved), /fixture reached worker boundary/);
    assert.deepEqual(f.writes, ['POST', 'DELETE']);
    assert.deepEqual(f.actions, ['create', 'triage']);
  });
  test('an interrupted transition cannot reuse stale authority after ' + after + ' writes', async () => {
    const f = fixture();
    const saved = await f.interrupt(after);
    f.events.at(-1).actor.login = 'someone-else';
    await assert.rejects(f.resume(saved), /Queue label/);
    assert.equal(f.writes.length, after);
    assert.deepEqual(f.actions, []);
  });
}

test('a changed prerequisite blocks even the cleanup of a half-written transition', async () => {
  const f = fixture();
  const saved = await f.interrupt(1);
  f.dependency.state = 'open';
  await assert.rejects(f.resume(saved), /Unfinished dependency/);
  assert.deepEqual(f.writes, ['POST']);
  assert.deepEqual(f.actions, []);
});

for (const from of ['blocked', 'needs-input']) {
  test('owner dashboard retry from ' + from + ' remains authorized through triage', async () => {
    const f = fixture();
    f.task.labels[1] = label(from);
    f.events.length = 0;
    f.event('labeled', from);
    const api = f.gh.api;
    f.gh.api = async (path, method, body) => {
      if (method === 'POST') {
        assert.equal(path, 'issues/1/labels');
        assert.deepEqual(body.labels, [prefix + 'ready']);
        f.task.labels.push(label('ready'));
        f.event('labeled', 'ready');
      } else {
        assert.equal(method, 'DELETE');
        assert.equal(path, 'issues/1/labels/automation%3A' + from);
        f.task.labels.splice(1, 1);
        f.event('unlabeled', from);
      }
    };
    const history = new Map([[1, { number: 1, stage: 'triage', status: from }]]);
    await editQueue(f.gh, cached(1000, f.gh.issues), 'queue', { number: 1, from }, () => history);
    f.gh.api = api;
    const report = await f.selected();
    const cleanup = f.events.at(-1);
    cleanup.actor.login = 'other';
    await assert.rejects(f.resume(clone(report.items[0])), /Queue label/);
    cleanup.actor.login = account;
    f.event('unlabeled', from);
    await assert.rejects(f.resume(clone(report.items[0])), /Queue label/);
    f.events.pop();
    assert.deepEqual(f.writes, []);
    await assert.rejects(f.resume(report.items[0]), /fixture reached worker boundary/);
    assert.deepEqual(f.actions, ['create', 'triage']);
  });
}

test('check again after writing Running and immediately before triage', async () => {
  for (const duringCreate of [false, true]) {
    const f = fixture();
    const report = await f.selected();
    const set = f.gh.setState.bind(f.gh);
    f.gh.setState = async (...args) => {
      await set(...args);
      if (!duringCreate) f.dependency.state = 'open';
    };
    f.workspace.create = () => {
      f.actions.push('create');
      f.pulls.push({ number: 7, title: 'Fix #1' });
    };
    await assert.rejects(f.run(report, () => {}), duringCreate ? /Existing related PR/ : /Unfinished dependency/);
    assert.deepEqual(f.writes, ['POST', 'DELETE']);
    assert.equal(report.items[0].checkpoint.step, duringCreate ? 'triage' : 'claim');
    assert.deepEqual(f.actions, duringCreate ? ['create'] : []);
  }
});

test('local queue replacement revokes the selection and a valid atomic rename resumes once', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'claim-test-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  const f = fixture();
  const gh = new LocalQueue(undefined, dir);
  gh.issue = async (n) => gh.project(await f.gh.issue(n));
  gh.comments = gh.list = async () => [];
  // An old Ready entry is usable without rewriting it during selection.
  writeFileSync(gh.file(1), JSON.stringify({ state: 'ready' }));
  const pick = async () => ({ number: 1, claim: await captureClaim(gh, await gh.issue(1)) });
  const legacy = await pick();
  assert.deepEqual(gh.record(1), { state: 'ready' });
  await gh.setState(1, null, 'ready');
  await gh.setState(1, 'ready', null);
  const stale = await pick();
  await gh.setState(1, null, 'ready');
  await gh.setState(1, 'ready', null);
  const calls = [];
  const ctx = { gh, workspace: f.workspace, save() {}, worker(stage) { calls.push(stage); throw Error('boundary'); } };
  const run = async (item) => processIssue(item, await gh.issue(1), ctx);
  await assert.rejects(run(legacy), /authorization changed/);
  await assert.rejects(run(stale), /authorization changed/);
  assert.deepEqual(f.actions, []);
  assert.equal(gh.record(1).state, 'ready');
  const current = await pick();
  const set = gh.setState.bind(gh);
  gh.setState = async (...args) => { await set(...args); throw Error('rename complete'); };
  await assert.rejects(run(current), /rename complete/);
  gh.setState = set;
  await assert.rejects(run(clone(current)), /boundary/);
  assert.deepEqual(f.actions, ['create']);
  assert.deepEqual(calls, ['triage']);
});

test('a refused pickup is recorded once and the next eligible task can proceed', async () => {
  const f = fixture();
  const second = { ...f.task, number: 4, node_id: 'I_second' };
  f.gh.issues = async () => clone([f.task, second, f.epic, f.dependency]);
  f.events[0].actor.login = 'other';
  const list = f.gh.list;
  f.gh.list = async (path) => path === 'issues/4/events'
    ? [{ id: 2, actor: { login: account }, label: label('ready'), event: 'labeled' }]
    : list(path);
  const config = options(['--issues', '2', '--order', 'priority-desc,date-desc:1,4', '--draft-only']);
  const report = { items: [] };
  const usage = {
    models: async () => ['gpt-6.2-sol', 'gpt-6.3-astra'], read: async () => 90,
    power: async () => ({ onAC: true, battery: 100 }),
  };
  const simulate = () => work(config, f.gh, {}, new AbortController(), usage, report, () => {}, {
    read: () => undefined,
    processTask(item) { assert.equal(item.number, 4); item.status = 'reviewed'; },
  });
  assert.equal(await simulate(), 'Issue limit reached');
  assert.deepEqual(report.items.map((item) => item.number), [4]);
  assert.deepEqual(report.skipped.map((row) => row.number), [1]);
  assert.match(report.skipped[0].reason, /owner/);
  assert.equal(await simulate(), 'Issue limit reached');
  assert.equal(report.skipped.length, 1);
  assert.deepEqual(f.writes, []);
});

test('a lookup failure stops selection without marking a refusal', async () => {
  const f = fixture();
  f.gh.list = async () => { throw Error('service unavailable'); };
  const report = { items: [] };
  await assert.rejects(f.run(report, () => {}), /service unavailable/);
  assert.deepEqual([report.items, report.skipped, f.actions, f.writes], [[], [], [], []]);
});

test('competing PRs include punctuation, local URLs and qualified local references only', async () => {
  const f = fixture();
  const report = await f.selected();
  for (const body of [
    'Fixes (#1)', 'Fixes test-owner/sample-app#1', 'Fixes TEST-owner/Sample-App#1.',
    'See [task](https://github.com/test-owner/sample-app/issues/1#issuecomment-8)',
  ]) {
    f.pulls.splice(0, 1, { number: 10, body });
    await assert.rejects(f.resume(clone(report.items[0])), /Existing related PR/, body);
    assert.deepEqual(f.writes, []);
  }
  f.pulls.splice(0, 1, { number: 10,
    body: 'Other: test-owner/other#1, https://github.com/other/sample-app/issues/1, (#11)' });
  await assert.rejects(f.resume(clone(report.items[0])), /fixture reached worker boundary/);
  assert.deepEqual(f.actions, ['create', 'triage']);
});
