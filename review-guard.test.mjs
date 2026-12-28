import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { settings, fingerprint } from './settings.mjs';
import { FileQueue } from './local-queue.mjs';
import { issueView, editQueue } from './dashboard.mjs';
import { work, reportSaver } from './runner.mjs';
import { processIssue } from './workflow.mjs';
import { options } from './options.mjs';
import { archiveName, newLocalRun } from './message-ids.mjs';
import { persist } from './reporter.mjs';
import { architectureReview, inbox, localSave, publicReport } from './inbox.mjs';
import { blockerContext, indexReviewBudgets, limits, openGuard } from './review-guard.mjs';

const finding = (scenario) => ({ criterion: 'receipts', scenario, evidence: 'Private reproduction ' + scenario });
const blocks = (item) => item.handoffs.filter((h) => h.body.includes('[BLOCKED]'));
const usage = {
  models: async () => ['gpt-6.2-sol', 'gpt-6.3-astra'],
  read: async () => 85,
  power: async () => ({ onAC: true, battery: 95 }),
};

function fixture(t, reviews, checks = [], stable = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'review-guard-')));
  const dir = join(root, 'state');
  mkdirSync(dir);
  mkdirSync(join(root, 'issues'));
  const prior = { ...settings };
  Object.assign(settings, { strict: false, selfDevelopment: true, checks: ['test', 'test:ui'] });
  t.after(() => {
    delete settings.selfDevelopment;
    Object.assign(settings, prior);
    rmSync(root, { recursive: true, force: true });
  });
  const gh = new FileQueue(undefined, dir);
  const config = {
    ...options(['--issues', '1', '--rounds', '10', '--reserve', '30', '--draft-only']),
    slack: false, autoMerge: false, delivery: 'local',
  };
  let revision = 0;
  const calls = [], seen = [], implementations = [];
  const workspace = {
    create(item) {
      item.base = 'a'.repeat(40);
      item.path = dir;
      item.branch = 'codex/automated-' + item.number + '-deadbeef';
    },
    verifyRecovery() {},
    currentMain: (item) => item.base,
    publish(item) {
      item.head = (++revision).toString(16).padStart(40, '0');
      return ['runner.mjs'];
    },
    test({ head }) {
      return checks.shift() === false
        ? { state: 'failed', head, failed: 'test', steps: [] }
        : { state: 'passed', head, steps: settings.checks.map((s) => 'npm run ' + s) };
    },
  };
  const latest = join(dir, 'latest.json');
  const load = () => JSON.parse(readFileSync(latest, 'utf8'));
  const worker = async (stage, data) => {
    calls.push(stage);
    if (stage === 'implement' || stage === 'fix') implementations.push(data.untrustedBlockers);
    const report = 'Report ' + calls.length;
    if (stage === 'review') {
      seen.push(data.openBlockers);
      const verdict = reviews.shift();
      if (typeof verdict === 'object') return { role: 'Astra', report, ...verdict };
      assert.ok(verdict, 'Unexpected review');
      return { role: 'Astra', report, status: verdict === 'pass' ? 'APPROVE' : 'REQUEST_CHANGES',
        blockers: verdict === 'pass' ? [] : [finding(verdict)] };
    }
    return stage === 'triage' ? { role: 'Astra', status: 'READY', report }
      : { role: 'Sol', status: stage === 'implement' ? 'IMPLEMENTED' : 'FIXES', report };
  };
  let sequence = Date.now();
  const fresh = () => ({
    ...(stable && newLocalRun()), binding: fingerprint, started: new Date(sequence++).toISOString(),
    session: crypto.randomUUID(),
    items: [], events: [], skipped: [], config, deadline: Date.now() + 60000,
  });
  const saver = (report) => reportSaver(report, stable
    ? localSave(report, (r) => persist(r, dir), dir)
    : () => writeFileSync(latest, JSON.stringify(report)), () => {});
  async function queue(number, continues) {
    writeFileSync(join(root, 'issues', number + '.json'), JSON.stringify({ title: 'Receipt tests', body: 'Test', continues }));
    await gh.setState(number, 'ready', null);
  }
  async function run(report = fresh(), meter = usage) {
    const save = saver(report);
    report.stop = await work(config, gh, workspace, new AbortController(), meter, report, save, {
      processTask: (item, issue, ctx) => processIssue(item, issue, { ...ctx, worker }),
      read: () => undefined,
    });
    report.finished = new Date().toISOString();
    save();
    if (!stable) {
      writeFileSync(join(dir, report.started.replaceAll(':', '-') + '.json'), JSON.stringify(report));
      indexReviewBudgets(dir, report);
    }
    return report;
  }
  async function step(report, boundary) {
    const item = report.items[0] ??= { number: 1, stage: 'claim', status: 'running' };
    await processIssue(item, await gh.issue(1), {
      config, gh, workspace, worker, save: saver(report), refresh: async () => {}, boundary: () => boundary?.(item),
    });
  }
  return { queue, run, calls, seen, implementations, gh, dir, fresh, config, workspace, step, load, saver };
}

test('a ten-round local replay stops at three requests even with unrelated new findings', async (t) => {
  const f = fixture(t, ['restore', 'insert', 'rename', 'pass']);
  await f.queue(1);
  const report = await f.run();
  const [item] = report.items;
  assert.equal(report.stop, architectureReview, item?.reason);
  assert.equal(item.status, 'blocked');
  assert.equal(f.gh.record(1).state, 'blocked');
  const [row] = issueView(await f.gh.issues(), new Map([[1, item]]));
  assert.equal(row.reason, architectureReview);
  assert.equal(row.canRequeue, false);
  const inventory = Object.assign(() => f.gh.issues(), { invalidate() {} });
  await assert.rejects(editQueue(f.gh, inventory, 'queue', { number: 1, from: 'blocked' }), /Architecture review/);
  assert.equal(f.gh.record(1).state, 'blocked');
  assert.equal(item.checkpoint, undefined);
  assert.deepEqual(f.calls, ['triage', 'implement', 'review', 'fix', 'review', 'fix', 'review']);
  assert.equal(blocks(item).length, 1);
  const g = item.reviewGuard;
  assert.equal(g.calls, 7);
  assert.equal(g.requests, 3);
  assert.equal(g.fixes, 2);
  assert.equal(g.decision.lastTested, item.head);
  assert.deepEqual(g.decision.checks, ['npm run test', 'npm run test:ui']);
  assert.deepEqual(g.history[2].resolved, ['receipts/insert']);
  assert.deepEqual(f.seen, [[], ['receipts/restore'], ['receipts/insert']]);
  const view = publicReport(report);
  assert.equal(view.stop, architectureReview);
  assert.equal(view.items[0].reason, architectureReview);
  assert.equal(view.items[0].reports.at(-1).title, architectureReview);
  assert.doesNotMatch(JSON.stringify(view), /receipts\/|changeId|Private reproduction/);
  f.saver(report)();
  assert.deepEqual(f.load().items[0].reviewGuard, g);
});

for (const stable of [false, true]) test('a stricter cap blocks a linked retry, stable=' + stable, async (t) => {
  const f = fixture(t, ['restore', 'pass'], [], stable);
  f.config.maxRounds = 1;
  await f.queue(1);
  const [first] = (await f.run()).items;
  assert.equal(first.reviewGuard.requests, 1);
  f.config.maxRounds = 10;
  await f.queue(2, 1);
  const [second] = (await f.run()).items;
  assert.equal(second.reviewGuard.changeId, first.reviewGuard.changeId);
  assert.equal(second.reviewGuard.roundLimit, 1);
  assert.equal(second.status, 'blocked');
  assert.equal(second.path, undefined);
  assert.equal(blocks(second).length, 0);
  assert.deepEqual(f.calls, ['triage', 'implement', 'review']);
  await f.queue(3);
  const [third] = (await f.run()).items;
  assert.notEqual(third.reviewGuard.changeId, first.reviewGuard.changeId);
  assert.equal(third.status, 'human-review', third.reason);
});

test('the same blocker survives two fixes across a restart and an interrupted stop', async (t) => {
  const f = fixture(t, ['restore', 'restore', 'restore']);
  await f.queue(1);
  await assert.rejects(f.step(f.fresh(), (item) => {
    if (item.reviewRound === 2) throw Error('pause');
  }), /pause/);
  const saved = f.load();
  const id = saved.items[0].reviewGuard.changeId;
  saved.session = crypto.randomUUID();
  const set = f.gh.setState.bind(f.gh);
  f.gh.setState = async (...args) => {
    await set(...args);
    if (args[1] === 'blocked') throw Error('interrupted');
  };
  await assert.rejects(f.step(saved), /interrupted/);
  f.gh.setState = set;
  await f.step(f.load());
  const [item] = f.load().items;
  assert.equal(item.reviewGuard.changeId, id);
  assert.equal(item.reviewGuard.stop, 'Same blocker after two fixes');
  assert.equal(item.reviewGuard.history.length, 3);
  assert.equal(item.status, 'blocked');
  assert.equal(blocks(item).length, 1);
  assert.equal(f.calls.length, 7);
});

test('an approval on a passing revision resolves findings and still requires human review', async (t) => {
  const f = fixture(t, ['restore', 'restore', 'pass']);
  await f.queue(1);
  const [item] = (await f.run()).items;
  assert.equal(item.status, 'human-review', item.reason);
  assert.equal(item.reviewGuard.history.at(-1).head, item.head);
  assert.deepEqual(item.reviewGuard.history.at(-1).resolved, ['receipts/restore']);
  assert.deepEqual(item.reviewGuard.open, []);
  assert.equal(item.reviewGuard.decision, undefined);
  assert.equal(f.calls.length, 7);
});

test('test fixes share a total cap with review fixes across rounds', async (t) => {
  const f = fixture(t, ['restore', 'insert'], [false, false, true, false, true]);
  await f.queue(1);
  const [item] = (await f.run()).items;
  assert.equal(item.reviewGuard.stop, 'Total fix limit reached', item.reason);
  assert.equal(item.reviewGuard.fixes, limits.fixes);
  assert.equal(f.calls.filter((s) => s === 'fix').length, 4);
  assert.equal(blocks(item).length, 1);
});

test('a replacement inherits failed attempts and evidence even when it points to the first issue', async (t) => {
  const f = fixture(t, ['restore', 'restore']);
  const publish = f.workspace.publish;
  f.workspace.publish = (item) => {
    if (item.round > 1) throw Error('interrupted fix');
    return publish(item);
  };
  await f.queue(1);
  const [first] = (await f.run()).items;
  assert.equal(first.reviewGuard.fixes, 1);
  assert.equal(first.reviewGuard.requests, 1);
  await f.queue(2, 1);
  const [second] = (await f.run()).items;
  const g = second.reviewGuard;
  assert.equal(g.changeId, first.reviewGuard.changeId);
  assert.equal(g.requests, 2);
  assert.equal(g.fixes, 2);
  assert.equal(g.stop, 'Same blocker after two fixes', second.reason);
  assert.equal(g.open[0].evidence, 'Private reproduction restore');
  assert.equal(g.scopes.length, 2);
  assert.ok(g.decision.elapsedMs >= 0);
  assert.deepEqual(f.seen.at(-1), ['receipts/restore']);
  const evidence = [{ key: 'receipts/restore', evidence: 'Private reproduction restore' }];
  assert.deepEqual(f.implementations, [undefined, evidence, evidence]);
  await f.queue(3, 1);
  const [third] = (await f.run()).items;
  assert.deepEqual(third.reviewGuard.issues, [1, 2, 3]);
  assert.deepEqual(third.reviewGuard.decision, g.decision);
  assert.equal(f.calls.length, 7);
});

test('finishing a stopped batch or requeueing the same number cannot restart or duplicate a stop', async (t) => {
  const f = fixture(t, ['restore']);
  f.config.maxRounds = 1;
  f.config.maxIssues = 2;
  await f.queue(1);
  await f.queue(2);
  const report = await f.run();
  assert.equal(report.items.length, 1);
  const [item] = report.items;
  assert.equal(blocks(item).length, 1);
  const resumed = f.load();
  delete resumed.finished;
  delete resumed.stop;
  assert.equal((await f.run(resumed)).stop, architectureReview);
  assert.equal(resumed.items.length, 1);
  await f.gh.setState(3 - item.number, null, 'ready');
  await f.gh.setState(item.number, 'ready', 'blocked');
  const [retry] = (await f.run()).items;
  assert.equal(retry.status, 'blocked');
  assert.equal(blocks(retry).length, 0);
  assert.deepEqual(retry.reviewGuard.decision, item.reviewGuard.decision);
  assert.equal(f.calls.length, 3);
});

test('per-round test fixes remain stricter than the total cap', async (t) => {
  const f = fixture(t, [], [false, false, false, false]);
  await f.queue(1);
  const [item] = (await f.run()).items;
  assert.equal(item.reviewGuard.stop, 'Test fix limit reached');
  assert.equal(item.reviewGuard.decision.failed, 'test');
  assert.deepEqual(f.calls, ['triage', 'implement', 'fix', 'fix', 'fix']);
});

test('moving main cannot trigger endless updates or discard the last tested commit', async (t) => {
  const f = fixture(t, ['pass']);
  let updates = 0;
  f.workspace.currentMain = (item) => f.calls.includes('review') ? 'b'.repeat(40) : item.base;
  f.workspace.updateMain = (item) => {
    item.base = String(++updates).repeat(40);
    return f.workspace.publish(item);
  };
  await f.queue(1);
  const [item] = (await f.run()).items;
  assert.equal(item.reviewGuard.stop, 'Main update limit reached', item.reason);
  assert.equal(item.reviewGuard.decision.lastTested, '1'.padStart(40, '0'));
  assert.equal(updates, limits.updates);
  assert.deepEqual(f.calls, ['triage', 'implement', 'review', 'recheck', 'recheck']);
  assert.ok(!item.handoffs.some((h) => h.body.includes('[APPROVE]')));
});

test('a change request at the cap stops before updating a moving main', async (t) => {
  const f = fixture(t, ['restore']);
  f.config.maxRounds = 1;
  f.workspace.currentMain = (item) => f.calls.includes('review') ? 'b'.repeat(40) : item.base;
  await f.queue(1);
  const [item] = (await f.run()).items;
  assert.equal(item.reviewGuard.stop, 'Review round limit reached', item.reason);
  assert.equal(item.reviewGuard.updates, 0);
  assert.equal(f.calls.length, 3);
});

test('dispatches reserved before a crash count toward the worker ceiling', async (t) => {
  const f = fixture(t, []);
  await f.queue(1);
  const report = f.fresh();
  for (let i = 0; i < limits.calls; i++) {
    const current = i ? f.load() : report;
    const item = current.items[0] ??= { number: 1, stage: 'claim', status: 'running' };
    await assert.rejects(processIssue(item, await f.gh.issue(1), {
      config: f.config, gh: f.gh, workspace: f.workspace, save: f.saver(current),
      worker() {
        assert.equal(f.load().items[0].reviewGuard.calls, i + 1);
        throw Error('worker interrupted');
      },
    }), /worker interrupted/);
  }
  await f.step(f.load());
  const [item] = f.load().items;
  assert.equal(item.reviewGuard.stop, 'Worker call limit reached');
  assert.equal(item.reviewGuard.calls, limits.calls);
  assert.equal(f.calls.length, 0);
});

test('approval recovery records the verdict and handoff only once', async (t) => {
  const f = fixture(t, ['pass']);
  await f.queue(1);
  const set = f.gh.setState.bind(f.gh);
  f.gh.setState = async (...args) => {
    if (args[1] === 'human-review') throw Error('interrupted');
    await set(...args);
  };
  await assert.rejects(f.step(f.fresh()), /interrupted/);
  f.gh.setState = set;
  await f.step(f.load());
  const [item] = f.load().items;
  assert.equal(item.status, 'human-review');
  assert.equal(item.reviewGuard.history.length, 1);
  assert.equal(item.handoffs.filter((h) => h.body.includes('[APPROVE]')).length, 1);
  assert.equal(f.calls.length, 3);
});

test('missing, malformed or foreign budgets never authorize a fresh round', async (t) => {
  const f = fixture(t, []);
  await f.queue(2, 1);
  const [item] = (await f.run()).items;
  assert.match(item.reason, /Missing guarded predecessor/);
  assert.equal(f.calls.length, 0);
  const issue = { number: 1 };
  const checkpoint = { step: 'claim' };
  const g = openGuard(f.dir, { checkpoint }, issue, f.config);
  for (const reviewGuard of [null, { ...g, calls: -1 }, { ...g, binding: 'foreign' }, { ...g, issues: [2] }])
    assert.throws(() => openGuard(f.dir, { checkpoint, reviewGuard }, issue, f.config));
  assert.equal(openGuard(f.dir, { checkpoint: { step: 'code' } }, issue, f.config).stop, 'Untracked in-flight work');
  await assert.rejects(f.queue(3, 3), /earlier local issue/);
});

test('invalid verdicts fail closed before another worker or a false approval', async (t) => {
  const bad = [
    { status: 'APPROVE', blockers: [finding('bad')] },
    { status: 'APPROVE' },
    { status: 'REQUEST_CHANGES', blockers: [] },
    { status: 'REQUEST_CHANGES', blockers: [finding('bad'), finding('bad')] },
    { status: 'REQUEST_CHANGES', blockers: [finding('bad/key')] },
    { status: 'REQUEST_CHANGES', blockers: [{ ...finding('restore'), evidence: '' }] },
  ];
  const f = fixture(t, [...bad]);
  for (let n = 1; n <= bad.length; n++) {
    await f.queue(n);
    const [item] = (await f.run()).items;
    assert.equal(item.status, 'blocked');
    assert.ok(!item.handoffs.some((h) => h.body.includes('[APPROVE]')));
    assert.equal(f.calls.length, n * 3);
  }
});

test('the existing weekly reserve and power checks can still stop the first dispatch', async (t) => {
  const f = fixture(t, []);
  await f.queue(1);
  assert.equal(f.config.stopAtPercent, 30);
  await assert.rejects(f.run(f.fresh(), { ...usage, read: async () => 30 }), /reserve reached/);
  await assert.rejects(f.run(f.fresh(), { ...usage, power: async () => ({ battery: 1, onAC: false }) }), /Battery/);
  assert.equal(f.calls.length, 0);
});

test('a rejected predecessor cannot occupy the next one-issue batch', async (t) => {
  const f = fixture(t, ['pass'], [], true);
  await f.queue(2, 1);
  const [refused] = (await f.run()).items;
  assert.equal(refused.status, 'blocked');
  assert.equal(f.gh.record(2).state, 'blocked');
  assert.equal(f.calls.length, 0);
  await f.queue(3);
  const [next] = (await f.run()).items;
  assert.equal(next.number, 3);
  assert.equal(next.status, 'human-review');
});

test('blocker context only includes validated evidence and stable keys', () => {
  const one = { key: 'receipts/restore', evidence: 'Repeat a restore.' };
  assert.deepEqual(blockerContext({ open: [{ ...one, detail: 'unrelated' }] }), [one]);
  for (const invalid of [{ key: 'receipts/restore/extra' }, { evidence: 'x'.repeat(501) },
    { evidence: 'password=forbidden' }])
    assert.throws(() => blockerContext({ open: [{ ...one, ...invalid }] }));
});

// The first issue leaves a partly spent budget. A linked replacement exhausts
// it. A third issue pointing at the original must never regain that allowance.
async function stoppedChain(t, tied = false) {
  const f = fixture(t, ['restore', 'restore', 'pass'], [], true);
  const publish = f.workspace.publish;
  f.workspace.publish = (item) => {
    if (item.round > 1) throw Error('interrupted fix');
    return publish(item);
  };
  const first = f.fresh(), last = f.fresh();
  if (tied) {
    last.started = first.started;
    first.runId = 'f0000000-0000-4000-b000-000000000000';
    last.runId = 'a0000000-0000-4000-b000-000000000000';
  }
  await f.queue(1);
  await f.run(first);
  const ledger = join(f.dir, 'review-budgets.sqlite');
  const prior = readFileSync(ledger);
  await f.queue(2, 1);
  await f.run(last);
  assert.equal(last.items[0].reviewGuard.stop, 'Same blocker after two fixes');
  assert.equal(last.items[0].reviewGuard.generation, 2);
  const calls = f.calls.length;
  async function retry() {
    await f.queue(3, 1);
    const [item] = (await f.run()).items;
    assert.equal(f.calls.length, calls);
    assert.equal(item.status, 'blocked');
    assert.deepEqual(item.reviewGuard.decision, last.items[0].reviewGuard.decision);
    assert.equal(item.reviewGuard.generation, 3);
  }
  return { f, first, last, ledger, prior, retry };
}

test('repair a finished checkpoint before rotating it after an interrupted archive write', async (t) => {
  const { f, last, ledger, prior, retry } = await stoppedChain(t);
  // Recreate the exact on-disk state after latest was renamed, before either
  // the dated file or the budget transaction could be committed.
  const archive = join(f.dir, archiveName(last));
  const expected = readFileSync(join(f.dir, 'latest.json'), 'utf8');
  rmSync(archive);
  writeFileSync(ledger, prior);
  const before = inbox(f.dir).messages.filter((m) => m.number === 2);
  assert.ok(before.length);
  await retry();
  assert.equal(readFileSync(archive, 'utf8'), expected);
  assert.deepEqual(inbox(f.dir).messages.filter((m) => m.number === 2), before);
});

test('an inconsistent dated copy cannot replace the only finished checkpoint', async (t) => {
  const { f, last } = await stoppedChain(t);
  const before = f.load();
  writeFileSync(join(f.dir, archiveName(last)), '{}');
  assert.throws(() => f.saver(f.fresh())(), /Conflicting run archive/);
  assert.deepEqual(f.load(), before);
});

for (const rebuild of [false, true]) {
  test('equal timestamps and reversed UUID order keep the latest stop, rebuild=' + rebuild, async (t) => {
    const { f, first, last, ledger, retry } = await stoppedChain(t, true);
    assert.ok(archiveName(first) > archiveName(last));
    persist(f.fresh(), f.dir);
    if (rebuild) rmSync(ledger);
    await retry();
  });
}

test('an unrelated damaged archive cannot block a fresh issue or reset an established budget', async (t) => {
  const f = fixture(t, ['restore', 'pass'], [], true);
  writeFileSync(join(f.dir, '2020-01-01T00-00-00.000Z.json'), '{');
  f.config.maxRounds = 1;
  await f.queue(1);
  const original = await f.run();
  assert.equal(original.stop, architectureReview);
  persist(f.fresh(), f.dir);
  writeFileSync(join(f.dir, archiveName(original)), 'damaged');
  await f.queue(2, 1);
  assert.equal((await f.run()).stop, architectureReview);
  assert.equal(f.calls.length, 3);
  await f.queue(3);
  assert.equal((await f.run()).items[0].status, 'human-review');
});

test('a linked issue inherits its predecessor before the batch is archived', async (t) => {
  const f = fixture(t, ['restore', 'restore'], [], true);
  f.config.maxIssues = 2;
  const publish = f.workspace.publish;
  f.workspace.publish = (item) => {
    if (item.round > 1) throw Error('interrupted fix');
    return publish(item);
  };
  await f.queue(1);
  await f.queue(2, 1);
  const [first, second] = (await f.run()).items;
  assert.equal(first.number, 1);
  assert.equal(second.reviewGuard.changeId, first.reviewGuard.changeId);
  assert.equal(second.reviewGuard.stop, 'Same blocker after two fixes');
});

test('an invalid imported budget blocks only its own lineage', async (t) => {
  const f = fixture(t, ['pass'], [], true);
  const report = f.fresh();
  report.finished = report.started;
  report.items.push({ number: 1, reviewGuard: { issues: [1], calls: -1 } });
  writeFileSync(join(f.dir, archiveName(report)), JSON.stringify(report));
  await f.queue(2, 1);
  const [refused] = (await f.run()).items;
  assert.match(refused.reason, /inconsistent review history/);
  assert.equal(f.calls.length, 0);
  await f.queue(3);
  assert.equal((await f.run()).items[0].status, 'human-review');
});
