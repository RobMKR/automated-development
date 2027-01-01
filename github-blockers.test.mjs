import test from 'node:test';
import assert from 'node:assert/strict';
import { Github, repo } from './github.mjs';
import { LocalQueue } from './local-queue.mjs';
import { dependencies, select } from './issue-selector.mjs';
import { editQueue, issueView } from './dashboard.mjs';
import { captureClaim, processIssue, scopeSnapshot } from './workflow.mjs';

const other = 'example/mobile';
const task = (number, body = 'Epic #2') => ({
  number, node_id: 'I_' + number, title: 'Example', body, state: 'open',
  labels: [{ name: 'P1' }, { name: 'automation:ready' }],
  repository_url: 'https://api.github.com/repos/' + repo,
  issue_dependencies_summary: { blocked_by: 0, total_blocked_by: 0 },
});
const foreign = (number) => ({
  ...task(number), repository_url: 'https://api.github.com/repos/' + other,
  node_id: 'M_' + number, body: 'Foreign private body', title: 'Foreign private title',
});
const done = row => ({ ...row, state: 'closed', state_reason: 'completed' });

function fixture(text = '', native = [], local = []) {
  const gh = new Github();
  const current = task(1, 'Epic #2\n' + text);
  const parent = { ...task(2), labels: [] };
  const rows = [current, parent, ...local];
  const requests = [], writes = [];
  const external = new Map();
  const sync = () => {
    current.issue_dependencies_summary = {
      blocked_by: native.filter(row => row.state === 'open').length, total_blocked_by: native.length,
    };
  };
  sync();
  gh.api = async (path, method = 'GET', body, global = false) => {
    requests.push(path);
    if (method !== 'GET') { writes.push(path); throw Error('unexpected write'); }
    if (global && external.has(path)) return structuredClone(external.get(path));
    if (path.startsWith('issues?state=all&')) return structuredClone(rows);
    if (path.startsWith('issues/1/dependencies/blocked_by?')) {
      const start = (Number(path.split('page=').at(-1)) - 1) * 100;
      return structuredClone(native.slice(start, start + 100));
    }
    if (path.startsWith('pulls?')) return [];
    const row = rows.find(i => path === 'issues/' + i.number);
    if (!row) throw Error('private transport detail');
    return structuredClone(row);
  };
  gh.comments = async () => [];
  gh.queuedByOwner = async () => 'github:123';
  return { gh, current, native, sync, rows, external, requests, writes };
}

test('Blocked by supports local, qualified, emphasized and combined declarations without weakening Depends on', () => {
  assert.deepEqual(dependencies('**Blocked by** ' + repo.toUpperCase() + '#33, Example/Mobile#33, #34.\r\n' +
    '- __Blocked by:__ #34 and example/mobile#35\nDepends on #40'), [33, other + '#33', 34, other + '#35', 40]);
  assert.deepEqual(dependencies('* **Blocked by #3, #4**. Related to #8'), [3, 4]);
  assert.deepEqual(dependencies('This is blocked by #3.'), []);
  for (const line of ['Blocked by', 'Blocked by #3,', 'Blocked by #3\n and org/repo#4',
    'Blocked by org/repo#0', 'Blocked by owner/../repo#3', 'Blocked by #4 or #5',
    'Blocked by https://github.com/org/repo/issues/3', 'Depends on org/repo#4',
    'Blocked by #4, org/repo#9007199254740992', 'Blocked by #3\n org/repo#4'])
    assert.throws(() => dependencies(line), /Invalid dependency/, line);
});

test('native-only blockers affect the picker, queue order, selection and claim even without declarations', async () => {
  const dep = { ...task(3), labels: [] };
  const { gh, native, rows, sync } = fixture('', [dep], [dep]);
  const issues = await gh.issues();
  assert.equal(select(issues).ready.length, 0);
  const row = issueView(issues).find(i => i.number === 1);
  assert.deepEqual(row.requires, [3]);
  assert.equal(row.waitFor, 3);
  assert.equal(row.order, -1);
  await assert.rejects(captureClaim(gh, issues[0]), /Unfinished dependency #3/);
  native[0] = done(dep);
  sync();
  assert.equal(select(await gh.issues()).ready.length, 0);
  rows[2] = done(dep);
  assert.equal(select(await gh.issues()).ready.length, 1);
  rows[2].node_id = 'replacement';
  assert.equal(select(await gh.issues()).ready.length, 0);
  await assert.rejects(captureClaim(gh, await gh.issue(1)), /Unfinished/);
});

test('native and declared blockers form a union and a local completion cannot satisfy another repository', async () => {
  const dep = done(task(3));
  const f = fixture('**Blocked by** ' + repo + '#3, example/mobile#3', [dep, foreign(3), foreign(4)], [dep]);
  const issues = await f.gh.issues();
  const row = issueView(issues).find(i => i.number === 1);
  assert.equal(row.reason, 'Waiting for example/mobile#3, example/mobile#4');
  assert.equal(row.waitFor, undefined);
  assert.ok(!JSON.stringify(issues).includes('Foreign private'));
  assert.ok(!f.requests.some(path => path.startsWith('repos/')));
  f.native[1] = done(f.native[1]);
  f.native[2] = done(f.native[2]);
  f.sync();
  assert.equal(select(await f.gh.issues()).ready.length, 1);
  const { data } = await scopeSnapshot(f.gh, await f.gh.issue(1), { handoffs: [] });
  assert.deepEqual(data.related.map(i => i.number), [2, 3]);
  assert.ok(!JSON.stringify(data).includes('Foreign private'));
});

test('text-only foreign blockers use fresh GETs, validate target identity and require completed closure', async () => {
  const f = fixture('Blocked by: example/mobile#9');
  const path = 'repos/example/mobile/issues/9';
  for (const invalid of [undefined, foreign(9), done(foreign(8)), done(task(9)),
    { ...done(foreign(9)), state_reason: 'not_planned' }, { ...done(foreign(9)), pull_request: {} }]) {
    f.external.set(path, invalid);
    const rows = await f.gh.issues();
    assert.equal(select(rows).ready.length, 0);
    assert.doesNotMatch(issueView(rows).find(i => i.number === 1).reason, /private transport/);
    await assert.rejects(captureClaim(f.gh, rows[0]), /dependency|blockers/);
  }
  f.external.set(path, done(foreign(9)));
  assert.equal(select(await f.gh.issues()).ready.length, 1);
  assert.deepEqual(f.writes, []);
});

test('incomplete, hidden, conflicting and paginated native evidence fails closed', async () => {
  const f = fixture('', [foreign(3)]);
  assert.equal(select(f.rows).ready.length, 0);
  f.native.length = 0;
  assert.match(select(await f.gh.issues()).skipped[0].reason, /Cannot verify/);
  f.native.push(done(foreign(3)));
  assert.match(select(await f.gh.issues()).skipped[0].reason, /Cannot verify/);
  f.native.push(done(foreign(3)));
  f.sync();
  assert.match(select(await f.gh.issues()).skipped[0].reason, /Cannot verify/);
  f.native.length = 0;
  for (let n = 1; n <= 100; n++) f.native.push(done(foreign(n)));
  f.native.push(foreign(101));
  f.sync();
  assert.match(select(await f.gh.issues()).skipped[0].reason, /mobile#101/);
  assert.ok(f.requests.some(p => p.endsWith('&page=2')));
  delete f.current.issue_dependencies_summary;
  assert.match(select(await f.gh.issues()).skipped[0].reason, /mobile#101/);
});

test('fresh dependency inspection rejects a stale queue click before a write', async () => {
  const f = fixture();
  f.current.labels.pop();
  const old = await f.gh.issues();
  f.native.push(foreign(3));
  f.sync();
  const inventory = Object.assign(async () => old, { invalidate() {} });
  await assert.rejects(editQueue(f.gh, inventory, 'queue', { number: 1 }), /Waiting for example/);
  assert.deepEqual(f.writes, []);
});

test('changed, reopened or removed native blockers invalidate interrupted claims before any work', async () => {
  for (const replacement of [foreign(3), done(foreign(4)), null]) {
    const f = fixture('', [done(foreign(3))]);
    const claim = await captureClaim(f.gh, await f.gh.issue(1));
    f.native.splice(0, 1, ...replacement ? [replacement] : []);
    f.sync();
    const item = { number: 1, claim, checkpoint: { step: 'claim' } };
    await assert.rejects(processIssue(item, await f.gh.issue(1), {
      gh: f.gh, workspace: { create: () => assert.fail('worktree') }, worker: () => assert.fail('worker'),
    }), /Unfinished dependency|changed claim/);
    assert.deepEqual(f.writes, []);
  }
});

test('local delivery retains GitHub blockers while projecting its own queue labels', async () => {
  const f = fixture('', [foreign(5)]);
  const gh = new LocalQueue();
  gh.api = f.gh.api;
  gh.record = () => ({ state: 'ready' });
  assert.match(issueView(await gh.issues()).find(i => i.number === 1).reason, /mobile#5/);
  assert.deepEqual(f.writes, []);
});

test('a twelve-issue queue leaves only the four independent tasks eligible', async () => {
  const edges = new Map([
    [34, [33]], [36, [33, 34, 35, '108', '109']], [37, [36]], [38, [36]],
    [41, [33, 34]], [42, [39, 40]], [43, [42, 41, '110', 35]], [44, [42]],
  ]);
  const gh = new Github();
  const rows = Array.from({ length: 12 }, (_, i) => {
    const issue = task(33 + i);
    const deps = edges.get(issue.number) ?? [];
    if (deps.length) issue.body += '\n**Blocked by** ' +
      deps.map(n => (typeof n === 'string' ? other : repo) + '#' + n).join(', ');
    issue.issue_dependencies_summary = { blocked_by: deps.length, total_blocked_by: deps.length };
    return issue;
  });
  gh.api = async path => {
    if (path.startsWith('issues?state=all&')) return structuredClone(rows);
    const n = Number(path.match(/^issues\/(\d+)\/dependencies\/blocked_by\?/)[1]);
    return edges.get(n).map(ref => typeof ref === 'string' ? foreign(Number(ref)) : task(ref));
  };
  const issues = await gh.issues();
  const expected = [33, 35, 39, 40];
  const { ready, skipped } = select(issues);
  assert.deepEqual(ready.map(i => i.number), expected);
  assert.equal(skipped.length, 8);
  const view = issueView(issues);
  assert.deepEqual(view.filter(i => i.order >= 0).map(i => i.number), expected);
  assert.deepEqual(view.find(i => i.number === 44).requires, [42, 39, 40]);
  assert.match(view.find(i => i.number === 36).reason, /mobile#108.*mobile#109/);
});

test('malformed wrapped foreign references never authorize a partial completed list', async () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    for (const tail of ['and example/mobile #4', 'or example/mobile# 4', '- example / mobile #4',
      'and /org/repo/issues/4', 'or issue /org/repo/pull/4', 'and issues/mobile#4', 'or/mobile#4', 'and issue/mobile#4', 'and/mobile#4']) {
      assert.throws(() => dependencies('Depends on #3' + newline + tail), /Invalid dependency/);
      const f = fixture('Blocked by #3' + newline + tail, [], [done(task(3))]);
      const rows = await f.gh.issues();
      assert.equal(select(rows).ready.length, 0);
      assert.match(issueView(rows).find(i => i.number === 1).reason, /Invalid dependency/);
      await assert.rejects(captureClaim(f.gh, rows[0]), /Invalid dependency/);
      assert.deepEqual(f.writes, []);
    }
  }
});

test('a transferred local dependency cannot provide completion or foreign context', async () => {
  const f = fixture('Blocked by ' + repo + '#3', [], [done(task(3))]);
  const issue = (await f.gh.issues())[0];
  assert.equal(select(f.rows).ready.length, 1);
  const claim = await captureClaim(f.gh, issue);
  for (const replacement of [done(foreign(3)), done(task(5))]) {
    const api = f.gh.api;
    f.gh.api = async (path, ...args) => path === 'issues/3' ? replacement : api(path, ...args);
    f.gh.comments = async n => { assert.notEqual(n, 3); return []; };
    await assert.rejects(captureClaim(f.gh, issue), /repository or number/);
    await assert.rejects(processIssue({ number: 1, claim }, issue, { gh: f.gh }), /repository or number/);
    assert.deepEqual(f.writes, []);
  }
  f.rows[2] = done(foreign(3));
  await assert.rejects(f.gh.issues(), /repository or number/);
});

test('text-only external lookups share an inventory budget including failures, never stale authorization', async () => {
  const f = fixture('Blocked by example/mobile#1');
  for (let n = 1; n <= 15; n++) {
    f.rows.push(task(20 + n, 'Epic #2\nBlocked by example/mobile#' + n));
    if (n !== 1) f.external.set('repos/example/mobile/issues/' + n, done(foreign(n)));
  }
  const snapshot = await f.gh.issues();
  const calls = f.requests.filter(p => p.startsWith('repos/'));
  assert.equal(calls.length, 10);
  assert.equal(new Set(calls).size, 10);
  assert.equal(select(snapshot).ready.length, 9);
  assert.ok(select(snapshot).skipped.some(i => i.number === 35 && /Cannot verify/.test(i.reason)));
  f.external.set('repos/example/mobile/issues/2', foreign(2));
  assert.equal(select([await f.gh.issue(22)]).ready.length, 0);
});
