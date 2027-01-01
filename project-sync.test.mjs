import test, { after } from 'node:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import { boardStatus, inventory, observe, syncProject as sync } from './project-sync.mjs';
import { Github, repo } from './github.mjs';

const root = mkdtempSync(join(tmpdir(), 'automation-moves-'));
after(() => rmSync(root, { recursive: true, force: true }));
const syncProject = (gh, active, apply = false) => sync(gh, active, apply, gh.dir);
const task = (n, flag) => ({
  number: n,
  id: 'i' + n,
  title: 'Test',
  body: 'Epic #4',
  state: 'open',
  labels: [{ name: 'P1: High' }, ...(flag ? [{ name: 'automation:' + flag }] : [])],
});

test('changes follow the live stage, clarification, completion and queue dependencies', () => {
  const t = task(1, 'running');
  for (const [stage, expected] of Object.entries({
    triage: 'Scope review',
    implement: 'In development',
    fix: 'In development',
    update: 'In development',
    recheck: 'In development',
    local: 'Testing',
    review: 'Code review',
    merge: 'Code review',
  })) {
    assert.equal(boardStatus(t, new Map(), { number: 1, status: 'running', stage }), expected);
  }
  assert.equal(boardStatus(t, new Map(), { number: 2, status: 'running', stage: 'local' }), 'Blocked');
  assert.equal(boardStatus(task(2, 'needs-input')), 'Needs input');
  assert.equal(boardStatus(task(2, 'blocked')), 'Blocked');
  assert.equal(boardStatus(task(2)), 'Backlog');
  const child = task(2, 'ready');
  child.body += '\nDepends on #1';
  const issues = new Map([[1, t]]);
  assert.equal(boardStatus(child, issues), 'Blocked');
  Object.assign(t, { state: 'closed', state_reason: 'not_planned' });
  assert.equal(boardStatus(t), 'Not planned');
  assert.equal(boardStatus(child, issues), 'Blocked');
  t.state_reason = 'completed';
  assert.equal(boardStatus(t), 'Done');
  assert.equal(boardStatus(child, issues), 'Ready for development');
  child.labels.push({ name: 'automation:running' });
  assert.equal(boardStatus(child, issues), undefined);
});

function fixture() {
  const fields = ['Priority', 'Status'].map((name, i) => ({
    name,
    id: name,
    options: [{ id: 'o' + i, name: i ? 'Backlog' : 'P1' }],
  }));
  const end = { hasNextPage: false, endCursor: null };
  const t = task(1);
  const card = {
    id: 'card',
    isArchived: false,
    content: { id: t.id, number: 1, repository: { nameWithOwner: repo } },
    status: { name: 'Backlog' },
  };
  const p = {
    id: 'PVT_testBoard',
    closed: false,
    public: false,
    viewerCanUpdate: true,
    workflows: { nodes: [{ number: 9, enabled: false }] },
    fields: { nodes: fields },
    items: { nodes: [card], pageInfo: end },
  };
  const r = {
    id: 'R_testRepo',
    nameWithOwner: repo,
    isPrivate: true,
    issues: { nodes: [{ ...t, labels: { nodes: t.labels }, state: 'OPEN' }], pageInfo: end },
  };
  const data = { viewer: { login: 'test-owner', id: 'owner' }, user: { projectV2: p }, repository: r };
  const writes = [];
  const gh = {
    dir: mkdtempSync(join(root, 'test-')),
    async api(path, method, { query, variables }, global) {
      assert.equal(path, 'graphql');
      assert.equal(method, 'POST');
      assert.equal(global, true);
      if (query.startsWith('query ')) return { data };
      writes.push(variables);
      if (variables.input) {
        assert.match(query, /addProjectV2ItemById/);
        return { data: { addProjectV2ItemById: { item: card } } };
      }
      assert.match(query, /updateProjectV2ItemFieldValue/);
      return { data: { a0: { projectV2Item: { id: 'card' } } } };
    },
  };
  return { p, r, card, gh, writes, data };
}

test('preview and repeated sync avoid writes, only the correct Automation item is updated', async () => {
  const { gh, card, writes, p } = fixture();
  p.items.nodes.push(
    { id: 'other', content: { id: card.content.id, repository: { nameWithOwner: 'different/repo' } } },
    { content: {} },
  );
  assert.equal((await syncProject(gh)).changes, 1);
  assert.equal(writes.length, 0);
  await syncProject(gh, undefined, true);
  assert.deepEqual(writes, [
    { v0: { projectId: p.id, itemId: 'card', fieldId: 'Priority', value: { singleSelectOptionId: 'o0' } } },
  ]);
  card.priority = { name: 'P1' };
  assert.equal((await syncProject(gh, undefined, true)).changes, 0);
  assert.equal(writes.length, 1);
  card.isArchived = true;
  card.priority = null;
  assert.equal((await syncProject(gh, undefined, true)).changes, 0);
  p.items.nodes = [];
  await syncProject(gh, undefined, true);
  assert.deepEqual(writes.at(-1), { input: { projectId: p.id, contentId: 'i1' } });
});

test('refuse changes for other accounts, public projects, unsafe workflows or incomplete reads', async () => {
  for (const edit of [
    (x) => (x.data.viewer.login = 'wrong'),
    (x) => (x.p.public = true),
    (x) => (x.p.closed = true),
    (x) => (x.r.isPrivate = false),
    (x) => (x.p.workflows.nodes[0].enabled = true),
    (x) => (x.p.id = 'other'),
    (x) => (x.gh.api = async () => ({ errors: [{}] })),
  ]) {
    const f = fixture();
    edit(f);
    await assert.rejects(syncProject(f.gh, undefined, true));
    assert.equal(f.writes.length, 0);
  }
});

test('independent issue and card cursors include results after item 100', async () => {
  const { data, p, r } = fixture();
  const more = { hasNextPage: true, endCursor: 'next' };
  r.issues.pageInfo = more;
  let pages = 0;
  const board = await inventory({
    api: async (_path, _method, { variables }) => {
      if (++pages === 1) return { data };
      assert.equal(variables.readCards, false);
      assert.equal(variables.issues, 'next');
      r.issues.nodes = [{ ...r.issues.nodes[0], number: 101, id: 'i101' }];
      r.issues.pageInfo = { hasNextPage: false };
      delete p.items;
      return { data };
    },
  });
  assert.deepEqual([...board.issues.keys()], [1, 101]);
  assert.equal(board.cards.size, 1);
});

test('observer yields to active workers, retries outages and never logs private error details', async () => {
  const logs = [];
  let t = 0,
    attempts = 0;
  await observe('dashboard', 321, {
    isAlive: () => t < 140000,
    isRunning: () => t < 10000,
    item: () => undefined,
    now: () => t,
    wait: async (ms) => {
      t += ms;
    },
    record: (r) => logs.push(r),
    sync: async () => {
      assert.ok(t >= 10000);
      if (++attempts === 1) throw Error('sensitive');
      return { changes: 0 };
    },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(
    logs.map((r) => r.ok),
    [false, true],
  );
  assert.doesNotMatch(JSON.stringify(logs), /sensitive/);
});

test('worker observer follows stage changes and reconciles once on exit', async () => {
  const seen = [];
  let n = 0;
  await observe('worker', 321, {
    isAlive: () => n < 3,
    item: () => ({ number: 80, stage: ['triage', 'triage', 'implement', 'finished'][n] }),
    wait: async () => {
      n++;
    },
    now: () => n * 5000,
    record: () => {},
    sync: async (i) => {
      seen.push(i.stage);
      return { changes: 0 };
    },
  });
  assert.deepEqual(seen, ['triage', 'implement', 'finished']);
});

function moved() {
  const f = fixture();
  const { gh, card, p, r, data } = f;
  const time = Date.now() - 30000;
  const name = 'Ready for development';
  const optionId = 'ready';
  p.fields.nodes[1].options.push(
    { name, id: optionId },
    { name: 'Blocked', id: 'blocked' },
    { name: 'Needs input', id: 'input' },
  );
  card.priority = { name: 'P1' };
  card.status = { name, optionId, updatedAt: new Date(time).toISOString() };
  writeFileSync(join(gh.dir, 'since'), String(time - 10000));
  const issue = r.issues.nodes[0];
  const event = {
    __typename: 'ProjectV2ItemStatusChangedEvent',
    project: { id: p.id },
    previousStatus: 'Backlog',
    status: name,
    actor: { ...data.viewer, __typename: 'User' },
    wasAutomated: false,
    createdAt: new Date(time + 2000).toISOString(),
  };
  const events = [event];
  const response = {
    viewer: data.viewer,
    node: { ...card, project: p },
    repository: { ...r, issue: { ...issue, timelineItems: { nodes: events } } },
  };
  const api = gh.api;
  gh.api = async (...args) => {
    if (args[2].query.startsWith('query AutomationMove')) {
      assert.deepEqual(args[2].variables, { n: 1, card: 'card' });
      return { data: response };
    }
    return api(...args);
  };
  gh.list = async (path) => {
    assert.equal(path, 'pulls?state=open');
    return [];
  };
  gh.issue = async (n) => ({
    ...issue,
    id: 77,
    node_id: issue.id,
    labels: issue.labels.nodes,
    state: 'open',
    number: n,
  });
  const labels = [];
  gh.setState = async (n, state, expected, current) => {
    assert.deepEqual([n, state, expected], [1, 'ready', null]);
    assert.deepEqual(current, await gh.issue(n));
    labels.push(n);
    issue.labels.nodes.push({ name: 'automation:ready' });
    return gh.issue(n);
  };
  return { ...f, issue, event, events, labels, response, time };
}

test('verified owner move previews, queues once and cannot replay after removal or restart', async () => {
  const { gh, issue, labels, writes, card } = moved();
  assert.equal((await syncProject(gh)).requests[0].result, 'would queue');
  assert.deepEqual(labels, []);
  assert.equal((await syncProject(gh, null, true)).requests[0].result, 'queued');
  assert.deepEqual(writes, []);
  await syncProject(gh, null, true);
  issue.labels.nodes.pop();
  await syncProject(gh, null, true);
  assert.deepEqual(labels, [1]);
  assert.equal(writes.at(-1).v0.value.singleSelectOptionId, 'o1');
  assert.equal(card.status.optionId, 'ready');
});

test('existing cards, bots, other accounts, stale and conflicted moves cannot approve work', async () => {
  for (const edit of [
    (f) => rmSync(join(f.gh.dir, 'since')),
    (f) => (f.event.actor.login = 'someone'),
    (f) => (f.event.actor.id = 'other'),
    (f) => (f.event.actor.__typename = 'Bot'),
    (f) => (f.event.wasAutomated = true),
    (f) => (f.event.previousStatus = null),
    (f) => (f.event.project.id = 'other'),
    (f) => f.events.push({ ...f.event, actor: null }),
    (f) =>
      f.events.push({
        __typename: 'UnlabeledEvent',
        createdAt: f.card.status.updatedAt,
        label: { name: 'automation:ready' },
      }),
    (f) => (f.issue.title = '[Epic] Parent'),
    (f) => (f.issue.title = '[Pending approval] Decision'),
    (f) => f.issue.labels.nodes.push({ name: 'automation:needs-input' }),
    (f) => f.issue.labels.nodes.push({ name: 'automation:blocked' }),
    (f) => (f.issue.body += '\nDepends on #99'),
    (f) => (f.gh.list = async () => [{ title: 'Fix #1' }]),
    (f) => (f.response.node.status = { name: 'Backlog' }),
    (f) => (f.card.isArchived = true),
    (f) => (f.gh.issue = async () => ({ ...task(1, 'running'), node_id: 'i1' })),
  ]) {
    const f = moved();
    edit(f);
    await syncProject(f.gh, null, true);
    assert.deepEqual(f.labels, [], String(edit));
  }
});

test('a delayed event keeps the owner move intact until GitHub returns its actor', async () => {
  const { gh, events, event, writes, labels } = moved();
  events.pop();
  assert.equal((await syncProject(gh, null, true)).pending, 1);
  assert.deepEqual(writes, []);
  events.push(event);
  await syncProject(gh, null, true);
  assert.deepEqual(labels, [1]);
});

test('a single open dependency queues as waiting and remains blocked', async () => {
  const { gh, r, issue, writes, labels } = moved();
  issue.body += '\nDepends on #2';
  const dep = { ...task(2), state: 'OPEN', labels: { nodes: [] } };
  r.issues.nodes.push(dep);
  const result = await syncProject(gh, null, true);
  assert.deepEqual(labels, [1]);
  assert.equal(result.counts.Blocked, 1);
  assert.equal(writes.at(-1).v0.value.singleSelectOptionId, 'blocked');
});

test('the mirror cannot authorize itself when a ready label disappears between polls', async () => {
  const { gh, issue, card, labels, writes } = moved();
  const status = card.status;
  card.status = { name: 'Backlog' };
  issue.labels.nodes.push({ name: 'automation:ready' });
  const api = gh.api;
  gh.api = async (...args) => {
    const result = await api(...args);
    if (result.data.a0) result.data.a0.projectV2Item.status = status;
    return result;
  };
  await syncProject(gh, null, true);
  assert.equal(writes[0].v0.value.singleSelectOptionId, 'ready');
  card.status = status;
  issue.labels.nodes.pop();
  await syncProject(gh, null, true);
  assert.deepEqual(labels, []);
  assert.equal(writes[1].v0.value.singleSelectOptionId, 'o1');
});

test('Project Ready cards and owner moves cannot bypass a native cross-repository blocker', async () => {
  for (const queued of [false, true]) {
    const { gh, issue, labels, writes } = moved();
    if (queued) issue.labels.nodes.push({ name: 'automation:ready' });
    const read = gh.issue;
    gh.issue = async n => ({
      ...await read(n), blockerEvidence: [{ ref: 'example/mobile#1', id: 'M1', native: true, completed: false }],
    });
    const result = await syncProject(gh, null, true);
    assert.deepEqual(labels, []);
    if (queued) assert.equal(result.counts.Blocked, 1);
    assert.equal(writes.at(-1).v0.value.singleSelectOptionId, queued ? 'blocked' : 'o1');
  }
});

test('one Project refresh shares the external lookup budget across all queued cards', async () => {
  const { gh, issue, r, p, card } = moved();
  issue.labels.nodes.push({ name: 'automation:ready' });
  for (const n of [2, 3]) {
    r.issues.nodes.push({ ...issue, id: 'i' + n, number: n });
    p.items.nodes.push({ ...card, id: 'card' + n, content: { ...card.content, id: 'i' + n, number: n } });
  }
  let reads = 0;
  const api = gh.api;
  gh.issue = Github.prototype.issue;
  gh.api = async (path, ...args) => {
    if (path === 'graphql') return api(path, ...args);
    const number = Number(path.split('/').at(-1));
    if (path.startsWith('repos/')) {
      reads++;
      return { number, node_id: 'm' + number, state: 'closed', state_reason: 'completed',
        repository_url: 'https://api.github.com/repos/example/mobile' };
    }
    const refs = number === 3 ? [11] : Array.from({ length: 10 }, (_, i) => i + 1);
    return { ...task(number, 'ready'), node_id: 'i' + number, repository_url: 'https://api.github.com/repos/' + repo,
      issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 0 },
      body: 'Epic #4\nBlocked by ' + refs.map(i => 'example/mobile#' + i).join(', ') };
  };
  const result = await syncProject(gh);
  assert.equal(reads, 10);
  assert.equal(result.counts.Blocked, 1);
  assert.equal(result.counts['Ready for development'], 2);
});
