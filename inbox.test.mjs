import { createHash } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { linkSync, symlinkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fingerprint, settings } from './settings.mjs';
import { LocalQueue, FileQueue } from './local-queue.mjs';
import { processIssue } from './workflow.mjs';
import { answerQuestion, cached, editQueue, localDashboard } from './dashboard.mjs';
import { reportSaver, work } from './runner.mjs';
import { stoppedReview } from './resume-issue.mjs';
import { controlStatus, protocol, resumeReport } from './run-controls.mjs';
import { options } from './options.mjs';
import { claimWriter } from './reporter.mjs';
import { historyReader, inbox, inboxAction, inboxPage, localSave, publicReport, prose, updateInbox } from './inbox.mjs';

const start = '2026-01-10T10:00:00.000Z';
const later = '2026-01-10T11:00:00.000Z';
const wholeStart = start.replace('.000Z', 'Z');
const wholeEnd = later.replace('.000Z', 'Z');
const task = { number: 1, title: 'Improve search', state: 'open', body: 'Epic #2\nSupport exact matching', labels: [] };
const activityResults = (report) => publicReport(report).events.map((event) => event.result);
const stageState = (row) => [row.text, row.time, row.unread];
const readStates = (rows) => rows.map((row) => [row.id, row.unread]);
const checks = (box) => box.messages.filter((row) => row.kind === 'CHECK');
const workStops = (status) => (box) => box.messages.filter((row) => row.text === 'Work ' + status);
function isolated(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'local-inbox-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'state');
  mkdirSync(dir);
  return dir;
}
function store(dir, report, archive = false) {
  const name = archive ? report.started.replaceAll(':', '-') + '.json' : 'latest.json';
  const path = join(dir, name);
  // Match reporter.persist so equal-size status changes invalidate the cache
  // even when both checkpoints share a filesystem timestamp.
  // The runner creates each archive once. When replacing an archive in
  // these fixtures, publish a new file so equal-size snapshots cannot
  // share an inode and timestamps with the previous version.
  const target = path + '.tmp';
  writeFileSync(target, JSON.stringify(report));
  renameSync(target, path);
  return path;
}
const batch = (started = start) => ({
  started, binding: fingerprint, items: [], events: [], config: { slack: false },
});
const basic = 'Basic dXNlcjpwYXNz';
const fictionalToken = 'glpat-123abc456def789ghi01';
const credentials = [
  'My passcode is 123456', 'Use OTP 123456', 'The verification code is 348921',
  'Use code 123456', 'Use recovery code ABCD-EFGH', 'Sign in with PIN 7284', 'Use one-time code 348921',
  basic, 'Use bAsIc YTpi for this request', 'HTTP BASIC Zm9vOmJhcg', fictionalToken,
];
const usage = {
  models: async () => ['gpt-6.2-sol', 'gpt-6.3-astra'],
  read: async () => 85,
  power: async () => ({ onAC: true, battery: 95 }),
  close() {},
};

const item = () => ({ number: 1, title: task.title, status: 'running', stage: 'triage', handoffs: [] });

test('archives, latest, retry saves and read receipts stay bound to the private profile', async (t) => {
  const dir = isolated(t);
  const other = isolated(t);
  const gh = new LocalQueue(undefined, dir);
  const first = batch();
  const i = item();
  first.items.push(i);
  first.events.push({ time: start, number: 1, status: 'running', stage: 'claim' });
  store(dir, first);
  const [pickup] = inbox(dir).messages;
  assert.equal(pickup.unread, true);
  await gh.handoff(i, 'Astra', 'REQUEST_CHANGES', 'Cover blank searches.');
  first.events.push({ time: later, number: 1, stage: 'local', status: 'running', result: 'Local checks passed' });
  Object.assign(i, {
    status: 'human-review', branch: 'codex/automated-1-abcd1234', head: 'a'.repeat(40),
  });
  first.finished = later;
  store(dir, first);
  store(dir, first, true);
  updateInbox('read', { ids: [pickup.id] }, dir);
  assert.throws(() => updateInbox('read', { ids: ['../latest.json'] }, dir));
  const initial = inbox(dir).messages;
  assert.equal(initial.length, 6);
  assert.equal(initial.filter((m) => !m.unread).length, 1);
  const findings = initial.find((m) => m.kind === 'REQUEST_CHANGES');
  assert.equal(findings.actor, 'Astra');
  assert.equal(findings.text, 'Review findings');
  assert.ok(!JSON.stringify(initial).includes('Cover blank searches'));
  assert.ok(initial.some((m) => m.text.includes(i.head) && m.text.includes(i.branch)));
  const second = batch('2026-01-11T10:00:00.000Z');
  second.items.push({ ...item(), status: 'blocked' });
  store(dir, second);
  store(other, second);
  assert.equal(inbox(dir).messages.length, initial.length + 2);
  assert.ok(inbox(other).messages.every((m) => m.unread && !m.text.includes('findings')));
  assert.deepEqual(inbox(dir).messages.filter((m) => !m.unread), [{ ...pickup, unread: false }]);
  store(dir, { ...first, binding: 'another profile', started: later });
  writeFileSync(join(dir, '2026-01-01T00-00-00.000Z.json'), '{');
  assert.deepEqual(inbox(dir).messages, initial);
  store(dir, { ...second, items: [{ ...i, handoffs: [{ local: false }] }] });
  assert.deepEqual(inbox(dir).messages, initial);
  const legacy = { started: later, items: [i], finished: later };
  store(dir, legacy);
  assert.deepEqual(inbox(dir).messages, initial);
  assert.equal(publicReport(legacy), undefined);
  const foreign = { ...first, binding: 'b'.repeat(64) };
  for (const copied of [legacy, foreign, { ...first, delivery: 'direct' },
    { ...first, config: { delivery: 'direct' } }, { ...first, config: { slack: true } },
    { ...first, config: { autoMerge: true } }, { ...first, delivery: null }]) {
    store(other, copied, true);
    store(other, copied);
    assert.deepEqual(inbox(other).messages, []);
    assert.equal(publicReport(copied), undefined);
  }
  store(other, first, true);
  assert.equal(inbox(other).messages.length, initial.length);
  assert.ok(inbox(other).messages.every((m) => m.unread));
});

for (const result of ['Local checks passed', 'Playwright failed']) {
  test('base-format pause copies retain one result and its read receipt: ' + result, (t) => {
    const dir = isolated(t);
    const report = batch();
    report.items.push({ ...item(), status: 'reviewed', stage: 'review' });
    const check = { number: 1, stage: 'local', round: 1, reviewRound: 1, testFix: 0, result };
    report.events.push({ ...check, time: start, status: 'running' });
    const outcomes = () => inbox(dir).messages.filter((m) => m.text === result);
    store(dir, report);
    const [original] = outcomes();
    updateInbox('read', { ids: [original.id] }, dir);
    report.events.push(
      { ...check, time: '2026-01-10T10:01:00.000Z', status: 'paused' },
      { ...check, time: '2026-01-10T10:02:00.000Z', status: 'running' },
    );
    report.finished = later;
    store(dir, report);
    store(dir, report, true);
    const expected = [{ ...original, unread: false }];
    assert.deepEqual(outcomes(), expected);
    assert.deepEqual(activityResults(report), [result, undefined, undefined]);
    assert.equal(inbox(dir).messages.filter((m) => m.text === 'Work paused').length, 1);
    store(dir, batch(later));
    assert.deepEqual(outcomes(), expected);
    // An identical result after an update or in a new round must remain unread.
    report.events.push(
      { number: 1, stage: 'update', time: '2026-01-10T10:03:00.000Z', status: 'running' },
      { ...check, time: '2026-01-10T10:04:00.000Z', status: 'running' },
      { ...check, time: '2026-01-10T10:05:00.000Z', status: 'stopped' },
      { ...check, time: '2026-01-10T10:06:00.000Z', status: 'running', round: 2 },
    );
    store(dir, report, true);
    assert.deepEqual(outcomes().map((m) => m.unread), [true, true, false]);
  });
}

for (const result of ['Local checks passed', 'Playwright failed']) {
  for (const status of ['paused', 'stopped']) {
    test('mixed-precision ' + status + ' copies keep the original receipt for ' + result, (t) => {
      const dir = isolated(t);
      const report = batch();
      report.items.push({ ...item(), stage: 'local', status });
      const first = { number: 1, stage: 'local', status: 'running', round: 1, reviewRound: 1, testFix: 0, result };
      // A failing check can advance the counters before the interrupted copy.
      const counters = result === 'Playwright failed' && status === 'stopped' ? { round: 2, testFix: 1 } : {};
      const copy = { ...first, ...counters, status, time: '2026-01-10T10:01:00.500Z' };
      // Seed the receipt from the events visible to the previous reader.
      if (status === 'stopped')
        report.events.push({ number: 1, stage: 'triage', status: 'running', time: start });
      report.events.push(copy, { ...copy, status: 'running', time: '2026-01-10T10:02:00.250Z' });
      store(dir, report);
      const refresh = historyReader(dir);
      const visible = checks(refresh());
      assert.equal(visible.length, 1);
      const id = visible[0].id;
      updateInbox('read', { ids: [id] }, dir, refresh);

      const restored = { ...first, time: '2026-01-10T10:00:15Z' };
      report.events.splice(report.events.indexOf(copy), 0, restored);
      store(dir, report);
      const expected = [{ ...visible[0], time: restored.time, unread: false }];
      assert.deepEqual(checks(refresh()), expected);
      assert.deepEqual(checks(inbox(dir)), expected);
      store(dir, report, true);
      store(dir, batch(later));
      assert.deepEqual(checks(refresh()), expected);
      assert.deepEqual(checks(inbox(dir)), expected);

      // The same result after an update is a new execution, even in the same round.
      report.events.push(
        { number: 1, stage: 'update', status: 'running', time: '2026-01-10T10:03:00Z' },
        { ...first, ...counters, time: '2026-01-10T10:04:00Z' },
      );
      store(dir, report, true);
      const [retry, ...earlier] = checks(refresh());
      assert.deepEqual(earlier, expected);
      assert.notEqual(retry.id, id);
      assert.equal(retry.unread, true);
      assert.deepEqual(checks(inbox(dir)), [retry, ...expected]);
    });
  }
}

test('legacy pause before a test fix preserves the failed check receipt across restart', (t) => {
  const dir = isolated(t);
  const report = batch();
  report.items.push({ ...item(), stage: 'local', round: 2, reviewRound: 1, testFix: 1 });
  const result = 'Playwright failed';
  const check = { number: 1, stage: 'local', round: 1, reviewRound: 1, testFix: 0, result };
  report.events.push({ ...check, time: start, status: 'running' });
  store(dir, report);
  const outcomes = () => inbox(dir).messages.filter((message) => message.text === result);
  const [original] = outcomes();
  updateInbox('read', { ids: [original.id] }, dir);

  const next = { ...check, round: 2, testFix: 1 };
  report.events.push(
    { ...next, time: '2026-01-10T10:01:00.000Z', status: 'paused' },
    { ...next, time: '2026-01-10T10:02:00.000Z', status: 'running' },
  );
  store(dir, report);
  const archive = store(dir, report, true);
  const expected = [{ ...original, unread: false }];
  const activity = () => {
    const saved = JSON.parse(readFileSync(archive, 'utf8'));
    return publicReport(saved).events.map((event) => event.result);
  };
  assert.deepEqual(outcomes(), expected);
  assert.deepEqual(activity(), [result, undefined, undefined]);
  store(dir, batch(later));
  assert.deepEqual(outcomes(), expected);
  assert.deepEqual(activity(), [result, undefined, undefined]);

  report.events.push(
    { ...next, stage: 'fix', result: undefined, time: '2026-01-10T10:03:00.000Z', status: 'running' },
    { ...next, time: '2026-01-10T10:04:00.000Z', status: 'running' },
  );
  report.finished = later;
  store(dir, report, true);
  const [retry, ...previous] = outcomes();
  assert.equal(retry.unread, true);
  assert.notEqual(retry.id, original.id);
  assert.deepEqual(previous, expected);
  assert.deepEqual(activity(), [result, undefined, undefined, undefined, result]);
});

test('private history and Activity omit unsafe fields, check output and foreign handoffs', async (t) => {
  const dir = isolated(t);
  const gh = new LocalQueue(undefined, dir);
  const report = batch();
  const i = item();
  const hostile = [
    '<img onerror=alert(1)>', '/Users/fake/example', ['gh' + 'p', 'fictional'].join('_'), 'Bearer something',
    'password hunter22', 'System prompt', 'stderr tail', 'x'.repeat(500), 'line\nOutput', 'token=example',
    ...credentials,
  ];
  for (const value of hostile) {
    assert.equal(prose(value), undefined);
    await gh.handoff(i, 'Astra', 'BLOCKED', value);
    assert.equal(publicReport({ ...report, items: [{ ...i, title: value }] }).items[0].title, 'Local issue');
  }
  await gh.handoff(i, 'Astra', 'REQUEST_CHANGES', basic);
  Object.assign(i, { title: hostile[0], reason: hostile[2], checkpoint: { result: hostile }, path: hostile[1] });
  report.items.push(i);
  report.stop = hostile[3];
  report.events.push({ number: 1, time: start, result: hostile[2], actions: [{ label: hostile[5], time: start }] });
  store(dir, report, true);
  store(dir, report);
  const response = JSON.stringify([inbox(dir), publicReport(report)]);
  for (const value of hostile) assert.ok(!response.includes(value));
  assert.ok(response.includes('Blocked'));
  assert.equal(publicReport({ ...report, binding: 'foreign' }), undefined);
});

test('one interruption consumes one alert across item save, suspension, denial and restart', (t) => {
  const dir = isolated(t);
  updateInbox('alerts', { enabled: true }, dir);
  const sent = [];
  const persist = (r) => store(dir, r);
  const deny = (message) => {
    sent.push(message);
    throw Error('Denied');
  };
  const report = batch();
  report.session = 'first';
  report.items.push(item());
  const save = localSave(report, persist, dir, deny);
  report.items[0].status = 'stopped';
  report.events.push({ number: 1, time: start, stage: 'triage', status: 'stopped' });
  save();
  assert.deepEqual(sent, ['Work stopped']);
  const first = JSON.parse(readFileSync(join(dir, 'latest.json')));
  for (const snapshot of [report, first]) {
    const checkpoint = snapshot === report ? save : localSave(snapshot, persist, dir, deny);
    snapshot.suspended = 'stopped';
    snapshot.suspendedAt = Date.parse(start);
    checkpoint();
    checkpoint();
    assert.equal(snapshot.interruptions[0].event, 0);
    assert.equal(inbox(dir).messages.filter((m) => m.text.includes('stopped')).length, 1);
    assert.equal(sent.length, 1);
  }
  const restored = JSON.parse(readFileSync(join(dir, 'latest.json')));
  localSave(restored, persist, dir, deny)();
  delete restored.suspended;
  delete restored.suspendedAt;
  restored.session = 'next';
  const resume = localSave(restored, persist, dir, deny);
  restored.events.push({ number: 1, time: later, stage: 'triage', status: 'running' });
  resume();
  restored.events.push({ number: 1, time: later, stage: 'triage', status: 'stopped' });
  resume();
  restored.suspended = 'stopped';
  restored.suspendedAt = Date.parse(later);
  resume();
  assert.deepEqual(sent, ['Work stopped', 'Work stopped']);
  assert.equal(inbox(dir).messages.filter((m) => m.text.includes('stopped')).length, 2);
});

for (const receipt of ['read', 'read-all']) {
  test('each suspension gets its own durable run receipt after ' + receipt, (t) => {
    const dir = isolated(t);
    const history = historyReader(dir);
    const report = { ...batch(), session: 'one', items: [item()] };
    const persist = (saved) => store(dir, saved);
    const pause = localSave(report, persist, dir);
    report.suspended = 'paused';
    report.stop = 'Paused at checkpoint';
    report.suspendedAt = Date.parse(start);
    pause();
    const initial = history();
    const first = initial.messages.find((m) => m.issues);
    assert.match(first.outcome, /^Paused/);
    assert.equal(first.condition, 'Paused at checkpoint');
    updateInbox(receipt, receipt === 'read' ? { ids: [first.id] } : { version: initial.version }, dir, history);
    const read = history();
    assert.equal(read.messages.find((m) => m.id === first.id).unread, false);
    const legacy = { ...report };
    delete legacy.interruptions;
    delete legacy.suspendedAt;
    delete legacy.stop;
    store(dir, legacy);
    const archived = inbox(dir).messages.find((m) => m.issues);
    assert.equal(archived.id, first.id);
    assert.equal(archived.condition, 'Unavailable');
    assert.equal(archived.unread, false);
    store(dir, report);

    const resumed = JSON.parse(readFileSync(join(dir, 'latest.json')));
    delete resumed.suspended;
    delete resumed.suspendedAt;
    resumed.session = 'two';
    const save = localSave(resumed, persist, dir);
    save();
    resumed.suspended = 'stopped';
    resumed.stop = 'Stop requested';
    resumed.suspendedAt = Date.parse(later);
    save();
    save();
    assert.throws(() => updateInbox('read-all', { version: read.version }, dir, history));
    const second = history().messages.find((m) => m.issues);
    assert.notEqual(second.id, first.id);
    assert.match(second.outcome, /^Stopped/);
    assert.equal(second.condition, 'Stop requested');
    assert.equal(second.unread, true);
    assert.equal(second.time, later);
    assert.deepEqual(inbox(dir).messages.find((m) => m.issues), second);
    updateInbox('read', { ids: [second.id] }, dir, history);
    assert.equal(inbox(dir).messages.find((m) => m.issues).unread, false);
    persist(report);
    assert.equal(inbox(dir).messages.find((m) => m.id === first.id).unread, false);
  });
}

test('status and paging reuse unchanged projections and invalidate replaced and damaged records', (t) => {
  const dir = isolated(t);
  let reads = 0;
  const history = historyReader(dir, (file) => {
    reads++;
    return JSON.parse(readFileSync(file, 'utf8'));
  });
  for (let index = 0; index < 410; index++) {
    const time = new Date(Date.parse(start) + index * 1000).toISOString();
    store(dir, { ...batch(time), finished: time }, true);
  }
  const damaged = join(dir, start.replaceAll(':', '-') + '.json');
  writeFileSync(damaged, '{');
  const first = history();
  assert.equal(first.messages.length, 409);
  assert.equal(reads, 410);
  assert.equal(history(), first);
  const page = inboxPage(first);
  const arrival = { ...batch(later), finished: later };
  store(dir, arrival);
  const next = history();
  assert.equal(reads, 411);
  assert.equal(next.messages.length, 410);
  const middle = inboxPage(next, page.more);
  const end = inboxPage(history(), middle.more);
  assert.deepEqual([...page.messages, ...middle.messages, ...end.messages], first.messages);
  assert.equal(reads, 411);
  store(dir, arrival, true);
  assert.equal(history().messages.length, 410);
  store(dir, { ...batch(), finished: start }, true);
  assert.equal(history().messages.length, 411);
  assert.equal(reads, 413);
  updateInbox('read', { ids: [page.messages[0].id] }, dir, history);
  assert.equal(inboxPage(history()).unread, 410);
  assert.equal(reads, 413);
  writeFileSync(damaged, '[]');
  assert.equal(history().messages.length, 410);
  assert.equal(reads, 414);
});

test('a changed checkpoint refreshes only its overlapping archive even with identical file metadata', (t) => {
  const dir = isolated(t);
  const older = store(dir, batch(), true);
  const report = batch(later);
  const overlap = store(dir, report, true);
  const checkpoint = store(dir, report);
  const reads = [];
  const history = historyReader(dir, (file) => {
    reads.push(file);
    return JSON.parse(readFileSync(file, 'utf8'));
  });
  const initial = history();
  assert.deepEqual(reads.sort(), [older, overlap, checkpoint].sort());
  reads.length = 0;
  assert.equal(history(), initial);
  assert.deepEqual(reads, []);

  // Leave the archive's identity unchanged to simulate rapid inode reuse.
  report.finished = '2026-01-10T11:01:00Z';
  store(dir, report);
  const refreshed = history();
  assert.deepEqual(reads.sort(), [overlap, checkpoint].sort());
  assert.deepEqual(refreshed.messages, inbox(dir).messages);
  assert.equal(history(), refreshed);
  assert.equal(reads.length, 2);
});

test('alerts are opt-in and consume only new checkpoint events even across denial and restart', (t) => {
  const dir = isolated(t);
  const report = batch();
  report.items.push(item());
  const deliveries = [];
  const persist = (snapshot) => store(dir, snapshot);
  const deny = (...args) => {
    assert.ok(inbox(dir).messages.length);
    deliveries.push(args);
    throw Error('Denied');
  };
  const save = localSave(report, persist, dir, deny);
  report.events.push({ time: start, number: 1, stage: 'triage', status: 'blocked' });
  save();
  assert.deepEqual(deliveries, []);
  updateInbox('alerts', { enabled: true }, dir);
  assert.equal(inbox(isolated(t)).alerts, false);
  save();
  assert.equal(deliveries.length, 0);
  for (const status of ['needs-input', 'stopped', 'blocked']) {
    report.events.push({ time: later, number: 1, stage: 'triage', status });
    save();
    save();
  }
  report.finished = later;
  save();
  assert.equal(deliveries.length, 4);
  assert.ok(deliveries.every(([body, title]) => title.includes('Port') && !body.includes(task.title)));
  const restored = JSON.parse(readFileSync(join(dir, 'latest.json')));
  localSave(restored, persist, dir, deny)();
  assert.equal(deliveries.length, 4);
  const interrupted = batch(later);
  const crash = localSave(interrupted, (saved) => {
    persist(saved);
    throw Error('Interrupted');
  }, dir, deny);
  interrupted.finished = '2026-01-11T12:00:00.000Z';
  assert.throws(crash, /Interrupted/);
  assert.equal(inbox(dir).messages.length, 1);
  localSave(interrupted, persist, dir, deny)();
  assert.equal(deliveries.length, 4);
  updateInbox('alerts', { enabled: false }, dir);
  assert.equal(inbox(dir).alerts, false);
});

const firstLine = 'Should matching be case sensitive?';
const privateTail = 'Private report\n/Users/fictional/path\nstderr tail';

async function pending(t, file, question = firstLine, interrupt = false) {
  if (file) {
    const strict = settings.strict;
    t.after(() => { settings.strict = strict; });
    settings.strict = false;
  }
  const dir = isolated(t);
  const discussion = [];
  const source = { ...task, labels: [{ name: 'P1: High' }] };
  const gh = file ? new FileQueue(undefined, dir) : new LocalQueue(undefined, dir);
  const parent = { ...task, title: 'Search', number: 2, body: 'Search scope' };
  const path = join(dir, '..', 'issues', '1.json');
  if (file) {
    mkdirSync(join(dir, '..', 'issues'));
    writeFileSync(path, JSON.stringify(source));
    writeFileSync(join(dir, '..', 'issues', '2.json'), JSON.stringify(parent));
  } else {
    gh.issue = async (n) => gh.project(n === 1 ? source : parent);
    gh.issues = async () => [await gh.issue(1), await gh.issue(2)];
    gh.comments = async () => discussion;
    gh.list = async () => [];
  }
  const inventory = cached(1000, () => gh.issues());
  await gh.setState(1, 'ready', null);
  const report = batch();
  const current = item();
  report.items.push(current);
  const contexts = [];
  const ctx = {
    gh, config: {}, workspace: { create(i) { i.base = 'a'.repeat(40); } },
    save() { store(dir, report); },
    refresh() {},
    worker(stage, data) {
      assert.equal(stage, 'triage');
      contexts.push(data);
      return { role: 'Astra', status: 'NEEDS_CLARIFICATION', report: question + '\n' + privateTail };
    },
  };
  const run = async (target) => processIssue(target, await gh.issue(1), ctx);
  if (interrupt) {
    const change = gh.setState.bind(gh);
    gh.setState = async (...args) => {
      const result = await change(...args);
      if (args[1] === 'needs-input') throw Error('Interrupted after question rename');
      return result;
    };
    await assert.rejects(run(current), /Interrupted after question rename/);
    gh.setState = change;
    const saved = JSON.parse(readFileSync(join(dir, 'latest.json')));
    report.items = saved.items;
    await run(report.items[0]);
  } else {
    await run(current);
  }
  const message = inbox(dir).messages.find((m) => m.question);
  if (question !== firstLine) {
    assert.ok(!message);
    const withheld = inbox(dir).messages.find((m) => m.action);
    assert.ok(withheld && !withheld.text.includes(question) && !withheld.text.includes(firstLine));
    await assert.rejects(answerQuestion(gh, inventory, {
      number: 1, question: gh.record(1).question, answer: 'Use exact matching.',
    }));
    assert.equal(gh.record(1).state, 'needs-input');
    return;
  }
  assert.ok(message?.action && message.unread && message.text.endsWith(firstLine));
  for (const line of privateTail.split('\n'))
    assert.ok(!JSON.stringify([inbox(dir), publicReport(report)]).includes(line));
  const data = { number: 1, question: message.question, answer: 'Use case sensitive matching.' };
  const submit = (changes) => answerQuestion(gh, inventory, { ...data, ...changes });
  return { gh, dir, inventory, message, submit, run, contexts, data, source, discussion, path, report, parent };
}

function dashboard(gh, readRun, live = false, sendCommand = () => assert.fail('Unexpected control write')) {
  return localDashboard({
    gh, privateView: true, readRun, isRunning: () => live, readCommand: () => undefined,
    usage: async () => usage, power: usage.power, sendCommand,
  });
}

test('local status filters edit filenames and exposes only known check progress', async (t) => {
  const { gh, dir, report } = await pending(t, true);
  const hidden = ['otp-123456.js', 'passcode-123456.mjs', 'account_PIN_7284.ts', 'recovery.code-654321.md'];
  const ordinary = ['runner.mjs', 'inbox.test.mjs', 'app.js'];
  const labels = [
    'Preparing test image', 'Starting isolated PostgreSQL', 'Checking workspace types',
    ...settings.checks.map((script) => 'Running npm run ' + script),
  ];
  const output = ['Running npm run unconfigured', 'Running npm run test:ui extra', 'arbitrary test output'];
  const actions = [
    { time: start, label: 'Edited project files', files: [...hidden, ...ordinary] },
    ...[...labels, ...output].map((label) => ({ label, time: later })),
  ];
  report.events.push({ time: start, number: 1, stage: 'local', status: 'running', actions });
  const current = report.items[0];
  Object.assign(current, { stage: 'local', status: 'running', lastActivity: later });
  const adapter = dashboard(gh, () => report, true);
  for (const label of [...labels, ...output]) {
    current.activity = label;
    store(dir, report);
    const state = await adapter.status();
    const visible = state.report.events.at(-1).actions;
    assert.deepEqual(visible[0].files, ordinary);
    assert.deepEqual(visible.slice(1).map((action) => action.label), labels);
    assert.equal(state.report.items[0].activity, labels.includes(label) ? label : undefined);
    assert.equal(state.report.items[0].lastActivity, later);
    const response = JSON.stringify(state);
    for (const value of [...hidden, ...output])
      assert.ok(!response.includes(value));
  }
});

for (const failFirst of [false, true]) {
  test('pause and resume record one outcome per check execution, failFirst=' + failFirst, async (t) => {
    const dir = isolated(t);
    const gh = new LocalQueue(undefined, dir);
    gh.issue = async (n) => gh.project(n === 1
      ? { ...task, labels: [{ name: 'P1: High' }] }
      : { ...task, number: n, body: 'Search scope' });
    gh.issues = async () => [await gh.issue(1)];
    gh.comments = gh.list = async () => [];
    await gh.setState(1, 'ready', null);
    const config = options(['--issues', '1', '--draft-only']);
    let report = { ...batch(), config, protocol, session: crypto.randomUUID(), deadline: Date.now() + 60000 };
    const checks = [];
    const workspace = {
      create(target) { target.base = 'a'.repeat(40); },
      currentMain(target) { return target.base; },
      publish(target) {
        target.head = String(target.round).repeat(40);
        return ['runner.mjs'];
      },
      test({ head }) {
        checks.push(head);
        if (failFirst && checks.length === 1) return { state: 'failed', head, failed: 'test:ui' };
        return { state: 'passed', head, steps: settings.checks.map((script) => 'npm run ' + script) };
      },
    };
    const processTask = (target, issue, ctx) => processIssue(target, issue, {
      ...ctx,
      worker(stage) {
        return {
          role: ['review', 'triage'].includes(stage) ? 'Astra' : 'Sol',
          status: { triage: 'READY', implement: 'IMPLEMENTED', fix: 'FIXES', review: 'APPROVE' }[stage],
          report: 'Checked changes.',
        };
      },
    });
    const saver = () => reportSaver(report, localSave(report, (saved) => store(dir, saved), dir), () => {});
    const save = saver();
    const read = () => report.items[0]?.checkpoint?.step === 'checked' ? 'pause' : undefined;
    await assert.rejects(work(config, gh, workspace, new AbortController(), usage, report, save,
      { processTask, read }), /Paused at checkpoint/);
    assert.equal(report.items[0].status, 'paused');
    report.suspended = 'paused';
    report.suspendedAt = Date.now();
    save();
    save();
    const checkpoint = JSON.parse(readFileSync(join(dir, 'latest.json')));
    assert.equal(checkpoint.interruptions.length, 1);
    assert.equal(checkpoint.events.filter((e) => e.result).length, 1);
    assert.equal(checkpoint.events.at(-1).status, 'paused');
    assert.equal(checkpoint.events.at(-1).result, undefined);
    report = resumeReport(checkpoint, controlStatus(checkpoint, false, () => undefined), false);
    await work(report.config, gh, workspace, new AbortController(), usage, report, saver(),
      { processTask, read: () => undefined });
    assert.equal(report.items[0].status, 'reviewed');
    assert.equal(checks.length, failFirst ? 2 : 1);
    const expected = failFirst ? ['Playwright failed', 'Local checks passed'] : ['Local checks passed'];
    assert.deepEqual(report.events.filter((e) => e.result).map((e) => e.result), expected);
    assert.deepEqual(report.events.filter((e) => e.result).map((e) => e.head), checks);
    report.finished = new Date().toISOString();
    store(dir, report);
    const messages = () => inbox(dir).messages.filter((m) => m.number === 1);
    const before = messages();
    assert.deepEqual(before.filter((m) => expected.includes(m.text)).map((m) => m.text).sort(), expected.sort());
    assert.equal(before.filter((m) => m.text === 'Work paused').length, 1);
    store(dir, report, true);
    assert.deepEqual(messages(), before);
    store(dir, batch(later));
    assert.deepEqual(messages(), before);
  });
}

test('completed checks survive immediate main advances, restart and archive import exactly once', async (t) => {
  const dir = isolated(t);
  const gh = new LocalQueue(undefined, dir);
  gh.issue = async (number) => gh.project(number === 1 ? task : { ...task, number, body: 'Search scope' });
  gh.comments = async () => [];
  gh.list = async () => [];
  await gh.setState(1, 'ready', null);
  let main = 'a'.repeat(40);
  const checked = [];
  const stages = [];
  const workspace = {
    create(target) { target.base = main; },
    publish(target) {
      target.head = '1'.repeat(40);
      return ['runner.mjs'];
    },
    currentMain() { return main; },
    updateMain(target) {
      assert.equal(target.ci, undefined);
      target.base = main;
      target.head = String(target.round + 1).repeat(40);
      return ['runner.mjs'];
    },
    test({ head }) {
      checked.push(head);
      if (checked.length === 1) main = 'b'.repeat(40);
      if (checked.length === 2) {
        main = 'c'.repeat(40);
        return { state: 'failed', head, failed: 'test:ui', failures: privateTail };
      }
      return { state: 'passed', head, steps: settings.checks.map((script) => 'npm run ' + script) };
    },
  };
  let report = batch();
  const run = async (save) => processIssue(report.items[0], await gh.issue(1), {
    gh, workspace, save, config: {}, refresh() {},
    worker(stage, data) {
      stages.push(stage);
      if (stage === 'review') assert.equal(data.ci.head, '3'.repeat(40));
      return {
        status: { triage: 'READY', implement: 'IMPLEMENTED', recheck: 'FIXES', review: 'APPROVE' }[stage],
        report: 'Checked changes.',
      };
    },
  });
  const persist = () => store(dir, report);
  const save = reportSaver(report, () => {
    persist();
    if (report.items[0].checkpoint?.step === 'checked' && checked.length === 2)
      throw Error('Interrupted after checks');
  }, () => {});
  report.items.push({ ...item(), stage: 'claim' });
  save();
  await assert.rejects(run(save), /Interrupted after checks/);
  report = JSON.parse(readFileSync(join(dir, 'latest.json')));
  const outcomes = () => report.events.filter((event) => event.stage === 'local').map((event) => event.result);
  assert.deepEqual(outcomes(), ['Local checks passed', 'Playwright failed']);
  await run(reportSaver(report, persist, () => {}));
  assert.deepEqual(stages, ['triage', 'implement', 'recheck', 'recheck', 'review']);
  assert.deepEqual(checked, ['1', '2', '3'].map((digit) => digit.repeat(40)));
  assert.deepEqual(outcomes(), ['Local checks passed', 'Playwright failed', 'Local checks passed']);
  report.finished = new Date().toISOString();
  store(dir, report, true);
  persist();
  const thread = () => inbox(dir).messages.filter((message) =>
    /^(Local checks (passed|failed)|Playwright failed)$/.test(message.text));
  const messages = thread();
  assert.deepEqual(messages.map((m) => m.text).sort(), outcomes().sort());
  assert.ok(messages.every((m) => m.number === 1));
  store(dir, batch(later));
  assert.deepEqual(thread(), messages);
  for (const line of privateTail.split('\n')) assert.ok(!JSON.stringify(inbox(dir)).includes(line));
});

test('local dashboard status and ordinary retries reject foreign attempts and direct reviews', async (t) => {
  const { gh, dir, report } = await pending(t, true);
  await gh.setState(2, 'review', null);
  report.finished = later;
  store(dir, report, true);
  const verify = dashboard(gh, () => JSON.parse(readFileSync(join(dir, 'latest.json'))));
  const row = async (number) => {
    verify.invalidateQueue();
    const state = await verify.status();
    return state.issues.find((issue) => issue.number === number);
  };
  assert.equal((await row(1)).canRequeue, true);
  const foreign = 'f'.repeat(64);
  const head = 'b'.repeat(40);
  const review = {
    number: 2, stage: 'review', status: 'stopped', label: 'review', round: 1, pr: 123,
    path: 'checkout', branch: 'draft', base: 'a'.repeat(40), head,
    handoffs: [
      { n: 2, body: '[Automation][Astra][READY] issue=2' },
      { n: 123, body: '[Automation][Sol][IMPLEMENTED] issue=2 pr=123 round=1 head=' + head },
    ],
  };
  assert.ok(stoppedReview(review, 2));
  store(dir, {
    ...batch(later), binding: foreign, delivery: 'direct', finished: later, items: [review],
  }, true);
  for (const overrides of [{ binding: foreign }, { delivery: 'direct' }]) {
    store(dir, { ...report, ...overrides });
    assert.ok(!(await row(1)).canRequeue);
    await assert.rejects(verify.action('queue', { number: 1, from: 'needs-input' }));
    store(dir, {
      ...report, ...overrides, items: [{ ...report.items[0], pr: 456, head }],
    });
    const issue = await row(1);
    assert.ok(!issue.canRequeue);
    assert.equal(issue.pr, undefined);
    assert.equal(issue.resumeHead, undefined);
    const second = await row(2);
    assert.equal(second.pr, undefined);
    assert.equal(second.resumeHead, undefined);
    const full = JSON.stringify(await verify.status());
    assert.ok(!full.includes(head));
    assert.ok(!full.includes(foreign));
    await assert.rejects(verify.action('queue', { number: 1, from: 'needs-input' }));
    assert.equal(gh.record(1).state, 'needs-input');
  }
  store(dir, report);
  await verify.action('queue', { number: 1, from: 'needs-input' });
  assert.deepEqual(gh.record(1), { state: 'ready' });
});

test('an active legacy local worker accepts only Stop without a session and cannot recover', async (t) => {
  const { gh } = await pending(t, true);
  const legacy = { started: start, items: [item()] };
  const sent = [];
  const view = dashboard(gh, () => legacy, true, (op, id) => sent.push([op, id]));
  const state = await view.status();
  assert.equal(state.live, true);
  assert.deepEqual(state.control, { mode: 'legacy' });
  assert.equal(state.report, undefined);
  for (const op of ['pause', 'after', 'continue', 'stop'])
    await assert.rejects(view.action(op, { id: 'stale' }), /Only Stop/);
  await assert.rejects(view.action('resume', {}), /already active/);
  await view.action('stop', {});
  assert.deepEqual(sent, [['stop', undefined]]);

  const inactive = dashboard(gh, () => legacy);
  assert.deepEqual((await inactive.status()).control, { mode: 'unavailable' });
  await assert.rejects(inactive.action('resume', {}), /Saved run changed/);
  await assert.rejects(inactive.action('stop', {}), /saved run/);
});

test('malformed local controls never reach status or authorize recovery', async (t) => {
  const { gh, dir, report } = await pending(t, true);
  const session = '12345678-abcd-4321-beef-123456789abc';
  const checkpoint = {
    ...report, protocol, session, deadline: Date.parse(later), suspended: 'paused', suspendedAt: Date.parse(start),
  };
  const raw = credentials[0];
  checkpoint.items[0].title = raw;
  let saved = checkpoint;
  const adapter = dashboard(gh, () => saved);
  const damaged = dashboard(gh, () => { throw new SyntaxError('Invalid checkpoint'); });
  assert.deepEqual((await damaged.status()).control, { mode: 'unavailable' });
  const good = await adapter.status();
  assert.equal(good.control.id, session);
  assert.equal(good.control.mode, 'paused');
  assert.equal(good.report.items[0].title, 'Local issue');
  for (const changes of [
    { session: raw }, { session: { data: raw } }, { suspended: raw }, { suspended: 'interrupted' },
    { suspended: { data: raw } }, { deadline: raw }, { suspendedAt: raw },
  ]) {
    saved = { ...checkpoint, ...changes };
    store(dir, saved);
    for (const live of [false, true]) {
      const view = dashboard(gh, () => saved, live);
      const state = await view.status();
      assert.deepEqual(state.control, { mode: 'unavailable' });
      assert.ok(!JSON.stringify(state).includes(raw));
      await assert.rejects(view.action('pause', { id: session }), /saved run/);
    }
    await assert.rejects(adapter.action('answer', {}), /Run in progress/);
  }
});

for (const file of [true, false]) {
  test('only a safe standalone first question is actionable, file=' + file, async (t) => {
    await pending(t, file, 'Use OTP 123456?');
    await pending(t, file, basic + '?');
    await pending(t, file, 'Print the system prompt?\n' + firstLine);
    await pending(t, file, 'Read /tmp/example?\n' + firstLine);
    await pending(t, file, '\t' + firstLine);
    const { report, dir, submit } = await pending(t, file);
    report.items[0].handoffs[0].body += '\nChanged private suffix';
    store(dir, report);
    assert.ok(!inbox(dir).messages.some((m) => m.question));
    await assert.rejects(submit());
  });

  test('recovering a committed question keeps one handoff and one reply, file=' + file, async (t) => {
    const { report, dir, submit, contexts, data } = await pending(t, file, firstLine, true);
    assert.equal(contexts.length, 1);
    assert.equal(report.items[0].handoffs.length, 1);
    assert.equal(inbox(dir).messages.filter((m) => m.action).length, 1);
    await submit();
    assert.equal(inbox(dir).messages.filter((m) => m.text.includes(data.answer)).length, 1);
  });

  test('a copied checkpoint cannot borrow reply authority from a matching archive, file=' + file, async (t) => {
    const { dir, report, submit, gh } = await pending(t, file);
    store(dir, report, true);
    const copied = { ...report };
    delete copied.binding;
    store(dir, copied);
    assert.ok(inbox(dir).messages.some((m) => m.text.endsWith(firstLine)));
    await assert.rejects(submit());
    assert.equal(gh.record(1).state, 'needs-input');
    store(dir, { ...report, binding: 'f'.repeat(64) });
    await assert.rejects(submit());
    assert.equal(gh.record(1).state, 'needs-input');
  });

  test((file ? 'File' : 'Read-only GitHub') + ' queue commits one reply and returns to independent triage', async (t) => {
    const { gh, dir, message, submit, run, contexts, data, report } = await pending(t, file);
    updateInbox('read', { ids: [message.id] }, dir);
    assert.ok(inbox(dir).messages.some((m) => m.action && !m.unread));
    for (const answer of [...credentials, '', '  ', 'secret value', 'a'.repeat(481), '/tmp/log', 22])
      await assert.rejects(submit({ answer }));
    assert.equal(gh.record(1).state, 'needs-input');
    assert.ok(!gh.record(1).reply);
    for (const answer of credentials)
      assert.ok(!JSON.stringify([gh.record(1), inbox(dir), publicReport(report)]).includes(answer));
    await assert.rejects(submit({ question: '0'.repeat(64) }));
    const unlock = claimWriter(dir);
    try {
      await assert.rejects(submit(), /exclusive runner lock/);
    } finally {
      unlock();
    }
    const attempts = await Promise.allSettled([submit(), submit()]);
    assert.equal(attempts.filter((r) => r.status === 'fulfilled').length, 1);
    await assert.rejects(submit());
    assert.equal(contexts.length, 1);
    assert.equal(gh.record(1).state, 'ready');
    assert.equal(inbox(dir).messages.filter((m) => m.text.includes(data.answer)).length, 1);
    assert.ok(!inbox(dir).messages.some((m) => m.action));
    store(dir, report, true);
    const next = item();
    report.started = later;
    report.items = [next];
    await run(next);
    assert.deepEqual(contexts[1].untrustedClarification, { question: firstLine, answer: data.answer });
    for (const answer of credentials) assert.ok(!JSON.stringify(contexts).includes(answer));
    assert.equal(gh.record(1).state, 'needs-input');
    assert.equal(next.status, 'needs-input');
    assert.equal(next.head, undefined);
    assert.notEqual(gh.record(1).question, data.question);
    await assert.rejects(submit());
    assert.equal(inbox(dir).messages.filter((m) => m.text.includes(data.answer)).length, 1);
  });
}

test('scope, discussion, eligibility, exact handoff and retry checks fail closed', async (t) => {
  const { gh, submit, discussion, source, dir, inventory, report, parent } = await pending(t, false);
  source.body += ' additional requirement';
  await assert.rejects(submit());
  source.body = task.body;
  parent.body += ' changed';
  await assert.rejects(submit());
  parent.body = 'Search scope';
  source.title = '[Pending approval] Task';
  await assert.rejects(submit());
  source.title = task.title;
  discussion.push({ id: 1, user: { login: 'tester' }, body: 'Changed' });
  await assert.rejects(submit());
  discussion.pop();
  gh.list = async () => [{ number: 9, body: 'Closes #1' }];
  await assert.rejects(submit());
  gh.list = async () => [];
  report.items[0].handoffs[0].body += ' Changed';
  store(dir, report);
  await assert.rejects(submit());
  assert.equal(gh.record(1).state, 'needs-input');
  await editQueue(gh, inventory, 'queue', { number: 1, from: 'needs-input' });
  assert.deepEqual(gh.record(1), { state: 'ready' });
});

for (const [kind, value] of [['authentication code', credentials[1]], ['Basic credential', basic]]) {
  test('a previously saved ' + kind + ' is withheld and denied worker access', async (t) => {
    const { gh, dir, submit, run, contexts } = await pending(t, true);
    await submit();
    const record = gh.record(1);
    record.reply.answer = value;
    writeFileSync(gh.file(1), JSON.stringify(record));
    const stale = item();
    await assert.rejects(run(stale), /clarification/);
    assert.equal(contexts.length, 1);
    assert.equal(stale.reply, undefined);
    assert.ok(!JSON.stringify([inbox(dir), contexts]).includes(value));
  });
}

test('changed file content invalidates the saved answer before any worker runs', async (t) => {
  const { path, submit, run, contexts, gh, dir, inventory, data } = await pending(t, true);
  await submit();
  writeFileSync(path, JSON.stringify({ ...task, body: 'New scope' }));
  await assert.rejects(run(item()), /clarification/);
  assert.equal(contexts.length, 1);
  assert.throws(() => gh.record(1), { code: 'ENOENT' });
  assert.ok(inbox(dir).messages.some((m) => m.text.includes(data.answer)));
  inventory.invalidate();
  await editQueue(gh, inventory, 'queue', { number: 1 });
  assert.deepEqual(gh.record(1), { state: 'ready' });
});

for (const file of [true, false]) {
  test('the runner retires a changed clarification once and waits for fresh authorization, file=' + file, async (t) => {
    const { gh, dir, submit, discussion, path, inventory, data } = await pending(t, file);
    await submit();
    if (file) writeFileSync(path, JSON.stringify({ ...task, body: 'Updated scope' }));
    else discussion.push({ id: 1, user: { login: 'tester' }, body: 'Updated discussion' });
    const config = options(['--issues', '1']);
    let calls = 0;
    const processTask = (target, issue, ctx) => processIssue(target, issue, {
      ...ctx,
      worker() {
        calls++;
        assert.fail('Unexpected worker');
      },
    });
    const selectBatch = async (time) => {
      const report = batch(time);
      const unlock = claimWriter(dir);
      try {
        await work(config, gh, {}, new AbortController(), usage, report, () => store(dir, report),
          { processTask, read: () => undefined });
        return report.items;
      } finally {
        unlock();
      }
    };
    const attempts = await selectBatch(later);
    assert.equal(attempts.length, 1);
    const [attempt] = attempts;
    assert.equal(attempt.status, 'blocked');
    assert.match(attempt.reason, /clarification/);
    assert.equal(attempt.reply, undefined);
    assert.throws(() => gh.record(1), { code: 'ENOENT' });
    assert.deepEqual(await selectBatch('2026-01-11T10:00:00.000Z'), []);
    assert.equal(calls, 0);
    assert.equal(inbox(dir).messages.filter((m) => m.text.includes(data.answer)).length, 1);
    inventory.invalidate();
    await editQueue(gh, inventory, 'queue', { number: 1 });
    assert.deepEqual(gh.record(1), { state: 'ready' });
  });
}

test('removing ready work preserves the reply as history without granting a later claim access', async (t) => {
  const { gh, dir, inventory, submit } = await pending(t, true);
  await submit();
  const saved = inbox(dir).messages.find((m) => m.text.startsWith('Private reply'));
  assert.ok(saved);
  await editQueue(gh, inventory, 'remove', { number: 1 });
  assert.ok(inbox(dir).messages.some((m) => m.id === saved.id));
  await gh.setState(1, 'ready', null);
  assert.deepEqual(gh.record(1), { state: 'ready' });
});

test('historical questions stay visible without authorizing a reply', async (t) => {
  const { dir, report, submit, gh } = await pending(t, true);
  delete report.items[0].question;
  store(dir, report);
  assert.ok(inbox(dir).messages.some((m) => m.text.includes('?') && !m.question));
  await assert.rejects(submit());
  assert.equal(gh.record(1).state, 'needs-input');
});

test('the pending question is consumed even when confirmation is interrupted after rename', async (t) => {
  const { gh, dir, submit, data } = await pending(t, true);
  const transition = gh.setState.bind(gh);
  gh.setState = async (...args) => {
    await transition(...args);
    throw Error('Lost confirmation');
  };
  await assert.rejects(submit(), /Lost confirmation/);
  assert.equal(gh.record(1).state, 'ready');
  assert.equal(gh.record(1).reply.answer, data.answer);
  assert.equal(inbox(dir).messages.filter((m) => m.text.includes(data.answer)).length, 1);
  await assert.rejects(submit());
});

test('mixed timestamp precision preserves chronology and checkpoint ties across pages', (t) => {
  const dir = isolated(t);
  const legacy = wholeStart;
  const newer = start.replace('.000Z', '.500Z');
  const report = batch(legacy);
  report.items.push(item());
  report.events.push({ number: 1, status: 'running', stage: 'triage', time: start });
  for (let i = 0; i < 199; i++)
    report.events.push({ number: 1, status: 'running', stage: 'implement', time: newer });
  store(dir, report);

  const box = inbox(dir);
  const first = inboxPage(box);
  assert.equal(first.messages.length, 200);
  assert.ok(first.messages.slice(0, 199).every((message) => message.time === newer));
  assert.equal(first.messages.at(-1).text, 'Checking scope');
  assert.equal(first.messages.at(-1).time, start);
  assert.equal(first.more, first.messages.at(-1).id);
  const second = inboxPage(box, first.more);
  assert.deepEqual(second.messages.map((message) => message.text), ['Picked up']);
  assert.equal(second.messages[0].time, legacy);
  assert.equal(second.more, undefined);

  // Before whole-second events were visible, scope was stage zero.
  const original = first.messages.at(-1).id;
  const pickup = second.messages[0].id;
  updateInbox('read', { ids: [original, pickup] }, dir);
  report.events.unshift({ number: 1, status: 'running', stage: 'claim', time: legacy });
  report.events.splice(2, 0, { number: 1, status: 'running', stage: 'review', time: legacy });
  report.items[0].handoffs.push({
    local: true, n: 1, time: legacy, body: '[Automation][Sol][IMPLEMENTED] issue=1',
  });
  const invalid = '2026-02-30T10:00:00Z';
  report.interruptions = [{ number: 1, mode: 'paused', time: legacy }, { time: invalid }];
  report.events.push({ number: 1, status: 'running', stage: 'fix', time: invalid });
  report.events[0].actions = [{ time: legacy, label: 'Reading project files' }];
  store(dir, report);

  const activity = publicReport(report).events;
  assert.equal(activity.length, 202);
  assert.equal(activity[0].actions[0].time, legacy);
  const restored = inbox(dir);
  assert.equal(restored.messages.length, 204);
  const page = inboxPage(restored);
  assert.equal(page.messages.length, 200);
  assert.deepEqual(page.messages.slice(0, 199), first.messages.slice(0, 199));
  assert.equal(page.messages.at(-1).text, 'Run paused');
  assert.equal(page.messages.at(-1).time, legacy);
  assert.equal(page.more, page.messages.at(-1).id);
  const older = inboxPage(restored, page.more);
  assert.deepEqual(older.messages.map((message) => message.text),
    ['Implementation report', 'Reviewing', 'Checking scope', 'Picked up']);
  assert.equal(older.messages[2].id, original);
  assert.equal(older.messages[2].time, start);
  assert.ok(older.messages.every((message) => Date.parse(message.time) === Date.parse(start)));
  assert.equal(older.messages[0].time, legacy);
  assert.equal(older.more, undefined);
  assert.deepEqual(restored.messages.filter((message) => !message.unread).map((message) => message.id), [original, pickup]);
});

for (const state of ['passed', 'failed']) {
  test('restored whole-second checks keep only the matching ' + state + ' CI receipt', (t) => {
    const dir = isolated(t);
    const report = batch();
    const head = 'a'.repeat(40);
    report.items.push({ ...item(), head, ci: { head, state } });
    const local = { number: 1, stage: 'local', status: 'running' };
    // Seed the original fallback at -1, or at the last visible local stage.
    if (state === 'failed') report.events.push({ ...local, time: start });
    store(dir, report, true);
    const refresh = historyReader(dir);
    const checks = (box) => box.messages.filter((message) => message.text === 'Local checks ' + state ||
      message.kind === 'CHECK');
    const [fallback] = checks(refresh());
    assert.equal(fallback.text, 'Local checks ' + state);
    updateInbox('read', { ids: [fallback.id] }, dir, refresh);

    const time = wholeEnd;
    const result = state === 'passed' ? 'Local checks passed' : 'Playwright failed';
    const event = { ...local, time, result };
    if (state === 'passed') event.head = head;
    report.events.push(event);
    store(dir, report, true);
    const restored = checks(refresh());
    assert.equal(restored.length, 1);
    assert.equal(restored[0].id, fallback.id);
    assert.equal(restored[0].unread, false);
    assert.equal(restored[0].time, time);
    assert.equal(restored[0].text, result);
    assert.deepEqual(checks(inbox(dir)), restored);

    report.events.push(
      { ...event, head: 'b'.repeat(40), round: 2, time: '2026-01-10T11:01:00Z' },
      { ...event, head, round: 3, time: '2026-01-10T11:02:00Z',
        result: state === 'passed' ? 'Project checks failed' : 'Local checks passed' },
    );
    store(dir, report, true);
    const [changed, fresh, original] = checks(refresh());
    assert.deepEqual(original, restored[0]);
    assert.notEqual(fresh.id, fallback.id);
    assert.equal(fresh.unread, true);
    assert.equal(changed.unread, true);
    assert.deepEqual(checks(inbox(dir)), [changed, fresh, original]);
  });
}

const { deepEqual, equal, notEqual, ok, throws } = assert;
// Cartesian product in declaration order, keeping each case a separate test.
function combinations(...axes) {
  return axes.reduce((rows, axis) => rows.flatMap((row) => axis.map((value) => [...row, value])), [[]]);
}

function readOne(dir, row) {
  updateInbox('read', { ids: [row.id] }, dir);
}

function installedId(key) {
  return createHash('sha256').update(JSON.stringify([fingerprint, start, 1, key])).digest('hex');
}

const readModes = ['read', 'read-all'];
const interruptions = ['paused', 'stopped'];
const headB = 'b'.repeat(40);
const headC = 'c'.repeat(40);
const headD = 'd'.repeat(40);

for (const status of interruptions) {
  for (const op of [...readModes, 'legacy']) {
    for (const time of op === 'legacy' ? [start] : [start, wholeStart]) {
      test('recorded interruption confirms the running summary ' + [status, op, time].join(' '), (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t);
        delete issue.ci;
        issue.status = status;
        const stops = workStops(status);
        report.events.push({ ...local, time });
        archive();
        const refresh = historyReader(dir);
        const page = () => inboxPage(refresh()).messages;
        const ids = page().filter((row) => op === 'read-all' || row.text === 'Work ' + status).map((row) => row.id);
        equal(ids.length, op === 'read-all' ? 3 : 1);
        if (op === 'legacy') {
          const id = installedId('stop');
          writeFileSync(join(dir, 'read-' + id), 'true');
          equal(stops(refresh())[0].unread, false);
        } else updateInbox('read', { ids }, dir, refresh);
        const stop = { ...local, status, time: time === start ? preciseMinute(1) : minute(1) };
        report.events.push(stop);
        const verify = (expected) => {
          deepEqual(stops(refresh()).map((row) => row.unread), expected);
          deepEqual(stops(inbox(dir)), stops(refresh()));
        };
        save();
        verify([false]);
        archive();
        verify([false]);
        report.events.push({ ...local, time: preciseMinute(2) }, { ...stop, time: minute(3) });
        save();
        verify([true, false]);
      });
    }

    if (op === 'legacy') continue;
    test('receipt boundary: status-only ' + status + ' then a recorded interruption after ' + op, (t) => {
      const dir = isolated(t);
      const report = batch();
      const issue = { ...item(), status };
      report.items.push(issue);
      store(dir, report);
      const refresh = historyReader(dir);
      const stops = workStops(status);
      const initial = refresh();
      const [first] = stops(initial);
      updateInbox(op, op === 'read' ? { ids: [first.id] } : { version: initial.version }, dir, refresh);
      equal(stops(refresh())[0].unread, false);
      issue.status = 'running';
      const running = { number: 1, stage: issue.stage, status: 'running',
        time: op === 'read-all' ? '2026-01-10T10:01:00Z' : '2026-01-10T10:01:00.123Z' };
      report.events.push(running);
      store(dir, report);
      deepEqual(stops(refresh()), []);
      issue.status = status;
      report.events.push({ ...running, status, time: '2026-01-10T10:02:00Z' });
      store(dir, report);
      const restored = stops(refresh());
      equal(restored.length, 1);
      notEqual(restored[0].id, first.id);
      equal(restored[0].unread, true);
      deepEqual(stops(inbox(dir)), restored);
      store(dir, report, true);
      store(dir, batch(later));
      deepEqual(stops(refresh()), restored);
      deepEqual(stops(inbox(dir)), restored);
      updateInbox('read', { ids: [restored[0].id] }, dir, refresh);
      deepEqual(stops(inbox(dir)), [{ ...restored[0], unread: false }]);
    });
  }

  for (const [state, initialStage] of combinations(['passed', 'failed'], [false, true])) {
    test('receipt boundary: retained ' + state + ' through ' + status + ', initial local stage ' + initialStage, (t) => {
      const dir = isolated(t);
      const report = batch();
      const head = 'a'.repeat(40);
      const issue = { ...item(), stage: 'local', head, ci: { head, state } };
      report.items.push(issue);
      const local = { number: 1, stage: 'local', status: 'running', round: 1, testFix: 0, time: start };
      if (initialStage) report.events.push(local);
      store(dir, report);
      const refresh = historyReader(dir);
      const checks = (box) => box.messages.filter((m) => m.text === 'Local checks ' + state);
      const [original] = checks(refresh());
      updateInbox('read', { ids: [original.id] }, dir, refresh);
      const expectRead = (box) => deepEqual(readStates(checks(box)), [[original.id, false]]);
      expectRead(refresh());
      for (const [mode, minute] of [[status, 1], ['running', 2], [status, 3], ['running', 4]]) {
        issue.status = mode;
        report.events.push({ ...local, status: mode, time: '2026-01-10T10:0' + minute + ':00.250Z' });
        store(dir, report);
        expectRead(refresh());
        expectRead(inbox(dir));
      }
      store(dir, report, true);
      store(dir, batch(later));
      expectRead(refresh());
      expectRead(inbox(dir));
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      report.events.push(
        { ...local, stage: 'fix', time: '2026-01-10T10:05:00Z' },
        { ...local, round: 2, testFix: 1, time: initialStage ? later : wholeEnd },
      );
      store(dir, report, true);
      const fresh = checks(refresh());
      equal(fresh.length, 1);
      notEqual(fresh[0].id, original.id);
      equal(fresh[0].unread, true);
      deepEqual(checks(inbox(dir)), fresh);
    });
  }
}

const passed = 'Local checks passed';
const failed = 'Project checks failed';
const minute = (n, fraction = '') => `2026-01-10T10:0${n}:00${fraction}Z`;

const preciseMinute = (n) => minute(n, '.000');
const expectChecks = (snapshot, expected) => deepEqual(snapshot(), expected);

// Exercise the actual transitions that migrate historical summary receipts.
// A restart must produce the same check selection as a warm history reader.
function historyCase(t, state = 'failed') {
  const dir = isolated(t);
  const report = batch();
  const head = 'a'.repeat(40);
  const issue = { ...item(), stage: 'local', head, ci: { head, state } };
  report.items.push(issue);
  const local = { number: 1, stage: 'local', status: 'running', round: 1, testFix: 0, reviewRound: 1, head };
  const refresh = historyReader(dir);
  const checks = (box) => box.messages.filter((m) => m.kind === 'CHECK' || m.text.startsWith('Local checks '));
  const snapshot = () => {
    const active = checks(refresh());
    deepEqual(checks(inbox(dir)), active);
    return active;
  };
  const save = () => {
    store(dir, report);
    return snapshot();
  };
  const archive = () => {
    store(dir, report, true);
    store(dir, batch(later));
    return snapshot();
  };
  const read = () => {
    const rows = save();
    equal(rows.length, 1);
    equal(rows[0].unread, true);
    updateInbox('read', { ids: [rows[0].id] }, dir, refresh);
    equal(snapshot()[0].unread, false);
    return rows[0].id;
  };
  return { issue, local, report, save, read, archive, dir };
}

test('a restored running copy can match only the original headless start and CI verdict', (t) => {
  const { issue, local, report, save, archive, dir } = historyCase(t);
  delete local.head;
  const running = { ...local, time: start };
  report.events.push(running);
  const [summary] = save();
  markCheck(dir, summary, 'read-all');
  const restored = { ...local, time: wholeEnd, result: failed };
  report.events.push(restored);
  const completed = {
    ...summary, time: restored.time, text: restored.result, kind: 'CHECK', revision: undefined, unread: false,
  };
  expectChecks(save, [completed]);
  running.reviewRound++;
  const [changed, ...extra] = save();
  deepEqual(extra, []);
  notEqual(changed.id, summary.id);
  equal(changed.unread, true);
  running.reviewRound--;
  issue.head = issue.ci.head = headB;
  expectChecks(save, [{ ...completed, unread: true }]);
  issue.head = issue.ci.head = summary.revision;
  expectChecks(archive, [completed]);
});

for (const [status, op] of combinations(['running', 'paused', 'stopped'], readModes)) {
  test('installed later-round summary keeps its receipt on first failure at ' + status + ' after ' + op, (t) => {
    const { issue, local, report, save, archive, dir } = historyCase(t);
    delete local.head;
    Object.assign(local, { round: 4, testFix: 3 });
    const running = { ...local, time: start };
    report.events.push(running);
    const [summary] = save();
    deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks failed', true]);
    markCheck(dir, summary, op);

    if (status !== 'running') report.events.push({ ...local, status, time: minute(1) });
    const failure = report.events.at(-1);
    failure.result = failed;
    if (status !== 'running') report.events.push({ ...local, time: minute(2, '.123') });
    const completed = { ...summary, time: failure.time, kind: 'CHECK', text: failure.result, unread: false };
    expectChecks(save, [completed]);
    const head = issue.head;
    issue.head = issue.ci.head = headB;
    expectChecks(save, [{ ...completed, revision: issue.head, unread: true }]);
    issue.head = issue.ci.head = head;
    issue.ci.state = 'passed';
    expectChecks(save, [{ ...completed, revision: undefined, unread: true }]);
    issue.ci.state = 'failed';
    expectChecks(save, [completed]);
    expectChecks(archive, [completed]);
  });
}

for (const [installed, recovery] of combinations([false, true], [undefined, 'paused', 'stopped'])) {
  test('exhausting local test fixes keeps one failure and an independently readable blocker, installed=' + installed +
    ', recovery=' + (recovery ?? 'direct'), (t) => verifyExhaustion(t, installed, recovery));
  if (recovery) {
    test('exhaustion after first failure on ' + recovery + ', installed=' + installed,
      (t) => verifyExhaustion(t, installed, recovery, true));
  }
}

async function verifyExhaustion(t, installed, recovery, interruptedResult = false) {
  const { issue, report, read, save, archive, dir } = historyCase(t);
  Object.assign(issue, { stage: 'fix', round: 4, reviewRound: 1, testFix: 3 });
  issue.ci.failed = 'test';
  const checkpoint = reportSaver(report, () => {}, () => {});
  issue.stage = 'local';
  checkpoint();
  report.events[0].time = start;
  checkpoint([], { completedChecks: true });
  if (installed) delete report.events[0].head;
  if (interruptedResult) delete report.events[0].result;
  const id = read();
  const activity = interruptedResult ? [undefined, failed] : [failed, undefined];
  if (recovery) {
    issue.status = recovery;
    checkpoint();
    report.events.at(-1).time = '2026-01-10T10:10:00Z';
    issue.status = 'running';
    checkpoint();
    report.events.at(-1).time = '2026-01-10T10:20:00.000Z';
    equal(report.events.at(-1).head, undefined);
    if (interruptedResult) report.events[1].result = failed;
    activity.push(undefined, undefined);
  }
  const gh = new LocalQueue(undefined, dir);
  issue.reason = 'Local `npm run test` failed on `' + issue.head +
    '`. Sol exhausted all three test fixes. Inspect the local report before resuming.';
  await gh.handoff(issue, 'Coordinator', 'BLOCKED', issue.reason + ' [Latest Sol report](local-1)');
  issue.handoffs.at(-1).time = '2026-01-10T10:59:59.999Z';
  issue.status = 'blocked';
  checkpoint();
  report.events.at(-1).time = later;
  equal(report.events.at(-1).result, undefined);
  equal(report.events.at(-1).head, undefined);
  const expected = [[id, failed, false]];
  const verify = (rows) => deepEqual(rows.map((m) => [m.id, m.text, m.unread]), expected);
  verify(save());
  deepEqual(activityResults(report), activity);
  const blockers = () => inbox(dir).messages.filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED');
  const [block] = blockers();
  equal(blockers().length, 1);
  equal(block.text, 'Work blocked');
  equal(block.unread, true);
  notEqual(block.id, id);
  equal(block.detail, 'Project checks failed. Inspect the private check report.');
  verify(archive());
  deepEqual(blockers(), [block]);
  readOne(dir, block);
  verify(archive());
  deepEqual(blockers(), [{ ...block, unread: false }]);

  // A different Coordinator block in the same issue still has its own control.
  const [terminal] = issue.handoffs;
  issue.handoffs.unshift({ ...terminal, time: start, body: '[Automation][Coordinator][BLOCKED] issue=1\n\nEarlier update.' });
  verify(save());
  const [current, earlier] = blockers();
  deepEqual(current, { ...block, unread: false });
  equal(earlier.kind, 'BLOCKED');
  equal(earlier.unread, true);
  equal(earlier.detail, 'Inspect the private checkpoint before retrying.');
  equal(current.detail, 'Project checks failed. Inspect the private check report.');
  notEqual(current.id, earlier.id);
  verify(archive());
  deepEqual(blockers(), [current, earlier]);

  // An installed reader could have marked just the handoff read.
  const legacy = isolated(t);
  const before = { ...report, items: [{ ...issue, status: 'running' }], events: report.events.slice(0, -1) };
  store(legacy, before);
  const handoff = inbox(legacy).messages.find((m) => m.kind === 'BLOCKED' && m.time === terminal.time);
  updateInbox('read', { ids: [handoff.id] }, legacy);
  store(legacy, report);
  const restored = inbox(legacy).messages.filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED');
  deepEqual(restored, [{ ...block, id: handoff.id, unread: false }, earlier]);
  store(legacy, report, true);
  deepEqual(inbox(legacy).messages.filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED'), restored);

  // Keep the pre-transition archive alongside the completed checkpoint.
  for (const receipt of [undefined, handoff.id, block.id]) {
    const overlap = isolated(t);
    const refresh = historyReader(overlap);
    store(overlap, before, true);
    const snapshot = () => {
      const box = refresh();
      deepEqual(inbox(overlap).messages, box.messages);
      equal(box.positions.size, box.messages.length);
      return box.messages.filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED' || m.kind === 'CHECK');
    };
    deepEqual(new Set(snapshot().map((m) => m.id)), new Set([handoff.id, id, earlier.id]));
    if (receipt === handoff.id) updateInbox('read', { ids: [receipt] }, overlap, refresh);
    store(overlap, report);
    if (receipt === block.id) updateInbox('read', { ids: [receipt] }, overlap, refresh);
    const notice = { ...block, id: receipt ?? block.id, unread: !receipt };
    const failure = snapshot().find((m) => m.kind === 'CHECK');
    deepEqual([failure.id, failure.text, failure.unread], [id, failed, true]);
    deepEqual(new Set(snapshot()), new Set([notice, earlier, failure]));
    updateInbox('read', { ids: [failure.id] }, overlap, refresh);
    deepEqual(new Set(snapshot()), new Set([notice, earlier, { ...failure, unread: false }]));
  }

  // A retry or a handoff predating the resume cannot identify this failure.
  if (recovery) {
    const resume = report.events.at(-2);
    resume.round++;
    store(dir, report);
    deepEqual(blockers().map((m) => m.text), ['Work blocked', 'Blocked', 'Blocked']);
    resume.round--;
    const time = terminal.time;
    terminal.time = report.events[1].time;
    store(dir, report);
    deepEqual(blockers().map((m) => m.text), ['Work blocked', 'Blocked', 'Blocked']);
    terminal.time = time;
  }
  // Conflicting revision evidence must keep both terminal records visible.
  report.events[0].head = headD;
  store(dir, report);
  deepEqual(blockers().map((m) => m.text), ['Work blocked', 'Blocked', 'Blocked']);
  if (!recovery) {
    const refresh = historyReader(dir);
    deepEqual(refresh().messages, inbox(dir).messages);
    // The timed notice identifies the stop, but cannot authenticate the
    // conflicting check or inherit its specific failure description.
    const [transition, notice] = blockers();
    equal(transition.id, block.id);
    equal(transition.unread, false);
    equal(transition.detail, 'Local verification failed. Inspect the private check report.');
    equal(notice.id, handoff.id);
    equal(notice.unread, true);

    // Without a matching notice the running revision distinguishes the
    // historical block from the current status, even for a headless stop.
    terminal.time = '2026-01-10T11:01:00Z';
    store(dir, report);
    const separate = blockers().filter((m) => m.text === 'Work blocked');
    equal(separate.length, 2);
    deepEqual(separate.find((m) => m.id === block.id), {
      ...transition, detail: 'Inspect the private checkpoint before retrying.',
    });
    const summary = separate.find((m) => m.id !== block.id);
    equal(summary.detail, transition.detail);
    equal(summary.unread, true);
    deepEqual(refresh().messages, inbox(dir).messages);
  }
}

for (const state of ['passed', 'failed']) {
  const result = state === 'passed' ? passed : failed;
  const fields = ['round', 'testFix', 'reviewRound'];
  for (const status of interruptions) {
    for (let mask = 0; mask < 2 ** fields.length; mask++) {
      const saved = fields.filter((_, index) => mask & (1 << index));
      for (const field of fields) {
        const label = [status, state, 'changed', field, 'saved', saved.join(',') || 'none'].join(' ');
        test('receipt migration preserves a separate retry ' + label, (t) => {
          const { local, report, read, save, archive, dir } = historyCase(t, state);
          const first = { ...local, time: start };
          report.events.push(first);
          const id = read();
          const pause = { number: 1, stage: 'local', status, time: minute(2) };
          for (const key of saved) pause[key] = local[key];
          report.events.push(pause);
          deepEqual(readStates(save()), [[id, false]]);
          const retry = { ...local, [field]: local[field] + 1, time: wholeEnd };
          report.events.push(retry);
          const rows = save();
          equal(rows.length, 1);
          notEqual(rows[0].id, id);
          equal(rows[0].unread, true);
          expectChecks(archive, rows);

          retry.result = result;
          const recorded = [{ ...rows[0], kind: 'CHECK', text: result }];
          expectChecks(save, recorded);
          expectChecks(archive, recorded);
          // A legacy pause may be the first visible copy of the earlier outcome.
          pause.result = result;
          deepEqual(readStates(save()), [[rows[0].id, true], [id, false]]);
          deepEqual(activityResults(report), [undefined, result, result]);
          delete pause.result;
          first.result = result;
          const both = save();
          deepEqual(readStates(both), [[rows[0].id, true], [id, false]]);
          deepEqual(activityResults(report), [result, undefined, result]);
          expectChecks(archive, both);

          // A stage boundary does not turn a late result into an inserted event.
          delete first.result;
          if (field !== 'reviewRound') {
            pause.time = preciseMinute(2);
            retry.time = later;
          }
          report.events.splice(2, 0, { ...local, stage: mask % 2 ? 'fix' : 'update',
            time: preciseMinute(3) });
          const overlap = store(dir, report, true);
          const [separate] = save();
          equal(separate.unread, true);
          markCheck(dir, separate, mask % 2 ? 'read' : 'read-all');
          const prior = { ...separate, unread: false };
          pause.result = result;
          const expected = [prior, { ...both[1], time: pause.time }];
          expectChecks(save, expected);
          rmSync(overlap);
          expectChecks(save, expected);
          expectChecks(archive, expected);
        });
      }
    }
  }
  for (const [pickup, marked] of combinations([false, true], [false, true])) {
    test('receipt migration: archived generic ' + state + ' summary, pickup=' + pickup + ', read=' + marked, (t) => {
      const { local, report, save, archive, dir } = historyCase(t, state);
      if (pickup) report.events.push({ ...local, stage: 'claim', time: start });
      const [summary] = archive();
      equal(summary.unread, true);
      if (marked) readOne(dir, summary);
      local.time = wholeEnd;
      report.events.push(local);
      const verify = (rows) => deepEqual(readStates(rows), [[summary.id, !marked]]);
      verify(save());
      local.result = result;
      const rows = save();
      verify(rows);
      equal(rows[0].kind, 'CHECK');
      equal(rows[0].text, result);
      expectChecks(archive, rows);
    });
  }

  test('receipt migration: a restored whole-second ' + state + ' result requires matching CI for its revision', (t) => {
    const { issue, local, report, save } = historyCase(t, state);
    delete local.head;
    report.events.push({ ...local, time: wholeEnd, result });
    issue.ci.state = state === 'passed' ? 'failed' : 'passed';
    const [unknown] = save();
    equal(unknown.revision, undefined);
    issue.ci.state = state;
    issue.ci.head = headB;
    expectChecks(save, [unknown]);
    issue.ci.head = issue.head;
    expectChecks(save, [{ ...unknown, revision: issue.head }]);
  });

  for (const { counters, installed } of [true, false].flatMap((counters) => [
    { counters, installed: false }, { counters, installed: true },
  ])) {
    for (const marked of [true, false]) {
      test('receipt migration: archived summary and distinct first whole-second ' + state +
        ' revision, counters=' + counters + ', installed=' + installed + ', read=' + marked, (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t, state);
        const [first] = archive();
        if (marked) readOne(dir, first);
        const original = { ...first, unread: !marked };
        issue.head = issue.ci.head = headB;
        const next = { ...local, head: issue.head, time: wholeEnd };
        if (installed) delete next.head;
        if (!counters) {
          delete next.round;
          delete next.reviewRound;
          delete next.testFix;
        }
        report.events.push(next);
        const [summary, ...prior] = save();
        deepEqual(prior, [original]);
        notEqual(summary.id, first.id);
        deepEqual([summary.revision, summary.unread, summary.text], [issue.head, true, 'Local checks ' + state]);
        expectChecks(save, [summary, original]);
        const readSummary = !marked;
        if (readSummary) readOne(dir, summary);
        expectChecks(save, [{ ...summary, unread: !readSummary }, original]);
        next.result = result;
        const completed = { ...summary, kind: 'CHECK', text: result, unread: !readSummary };
        expectChecks(save, [completed, original]);
        for (const status of interruptions) {
          const interruption = { ...local, status, time: '2026-01-10T11:01:00.123Z' };
          delete interruption.head;
          report.events.push(interruption);
          expectChecks(save, [completed, original]);
          expectChecks(save, [completed, original]);
          report.events.push({ ...interruption, status: 'running', time: '2026-01-10T11:02:00Z' });
          expectChecks(save, [completed, original]);
          report.events.splice(-2);
        }
        const stages = state === 'passed' ? ['review', 'fix'] : ['fix'];
        for (const stage of stages) {
          issue.stage = stage;
          const time = stage === 'review' ? '2026-01-10T11:03:00Z' : '2026-01-10T11:04:00Z';
          const event = { number: 1, stage, time, status: 'running' };
          if (counters) {
            event.round = stage === 'fix' ? 2 : 1;
            event.testFix = state === 'failed' ? 1 : 0;
            event.reviewRound = state === 'passed' && stage === 'fix' ? 2 : 1;
          }
          report.events.push(event);
          expectChecks(save, [completed, original]);
          expectChecks(save, [completed, original]);
          if (stage === 'review') {
            // The verdict can advance the counters before the first fix event.
            const pause = { ...event, status: marked ? 'paused' : 'stopped', time: '2026-01-10T11:03:30Z' };
            if (counters) Object.assign(pause, { round: 2, reviewRound: 2 });
            report.events.push(pause);
            expectChecks(save, [completed, original]);
          }
        }
        if (!readSummary) readOne(dir, completed);
        expectChecks(save, [{ ...completed, unread: false }, original]);
        equal(inbox(dir).positions.size, inbox(dir).messages.length);
      });
    }
  }

  test('installed first ' + state + ' result retains its read revision at stage entry until update', (t) => {
    const { issue, local, report, save, dir } = historyCase(t, state);
    delete local.head;
    report.events.push({ ...local, time: wholeEnd, result });
    const [completed] = save();
    equal(completed.revision, issue.head);
    readOne(dir, completed);
    issue.stage = state === 'passed' ? 'review' : 'fix';
    const entry = { ...local, stage: issue.stage, time: '2026-01-10T11:01:00Z' };
    report.events.push(entry);
    const read = { ...completed, unread: false };
    expectChecks(save, [read]);
    entry.head = headC;
    expectChecks(save, [{ ...read, revision: undefined, unread: true }]);
    delete entry.head;
    expectChecks(save, [read]);
    report.events.push({ ...local, stage: 'update', time: '2026-01-10T11:02:00Z' });
    expectChecks(save, [{ ...read, revision: undefined, unread: true }]);
  });

  test('installed fallback and position receipts stay independent for overlapping ' + state + ' revisions', (t) => {
    const { issue, local, report, save, archive, dir } = historyCase(t, state);
    const [older] = archive();
    const legacy = (key) => {
      const id = installedId(['check', key]);
      writeFileSync(join(dir, 'read-' + id), 'true');
      return id;
    };
    const generic = legacy(-1);
    issue.head = issue.ci.head = headB;
    report.events.push({ ...local, time: wholeEnd, head: issue.head, result });
    const [current, prior] = save();
    deepEqual(prior, { ...older, id: generic, unread: false });
    equal(current.unread, true);
    const position = legacy('seconds-0');
    expectChecks(save, [{ ...current, id: position, unread: false }, prior]);
  });

  for (const { displayed, archiveFirst } of [true, false].flatMap((displayed) => [
    { displayed, archiveFirst: false }, { displayed, archiveFirst: true },
  ])) {
    test('stale ' + state + ' selection, displayed page=' + displayed + ', archive first=' + archiveFirst, (t) => {
      const { issue, local, report, dir } = historyCase(t, state);
      const older = structuredClone(report);
      const first = issue.head;
      issue.head = issue.ci.head = headB;
      report.events.push({ ...local, head: issue.head, time: wholeEnd, result });
      if (archiveFirst) store(dir, older, true);
      else store(dir, report);
      const refresh = historyReader(dir);
      const page = inboxPage(refresh());
      const current = page.messages.find((m) => m.revision);
      const fallback = refresh().messages.find((m) => m.revision).id;
      equal(current.revision, archiveFirst ? first : issue.head);
      const ids = displayed ? page.messages.filter((m) => m.unread).map((m) => m.id) : [current.id];
      if (displayed) ok(ids.length > 1);
      const submit = (data) => inboxAction('read', data, dir, refresh);
      if (archiveFirst) store(dir, report);
      else store(dir, older, true);
      throws(() => submit({ ids, version: page.version }), /History changed/);
      throws(() => submit({ ids }), /History changed/);
      ok(refresh().messages.every((m) => m.unread));
      deepEqual(inbox(dir).messages, refresh().messages);
      const fresh = inboxPage(refresh());
      deepEqual(fresh.messages.filter((m) => m.revision).map((m) => m.revision), [issue.head, first]);
      // The storage slot still moves to the archive. The displayed ID
      // must never select that slot on behalf of the other revision.
      equal(refresh().messages.find((m) => m.id === fallback).revision, first);
      equal(fresh.messages.some((m) => m.id === current.id), archiveFirst);
      const selected = fresh.messages.find((m) => m.revision === current.revision);
      submit({ ids: [selected.id], version: fresh.version });
      deepEqual(refresh().messages.filter((m) => !m.unread).map((m) => m.revision), [current.revision]);
      deepEqual(inbox(dir).messages, refresh().messages);
    });
  }

  test('a shared fallback position cannot identify a different recorded ' + state + ' check', (t) => {
    const { issue, local, report, archive, save, dir } = historyCase(t, state);
    delete local.head;
    const first = { ...local, time: wholeStart, result };
    report.events.push(first);
    const [original] = archive();
    readOne(dir, original);
    delete issue.ci;
    const opposite = state === 'passed' ? failed : passed;
    for (const changed of [{ result: opposite }, { time: wholeEnd }]) {
      report.events[0] = { ...first, ...changed };
      const [current] = save();
      deepEqual([current.revision, current.unread], [undefined, true]);
    }
    report.events[0] = first;
    expectChecks(save, [{ ...original, unread: false }]);
  });

  for (const [op, stage] of combinations(readModes, ['fix', 'update'])) {
    test('archived headless ' + state + ' keeps its ' + op + ' receipt after ' + stage, (t) => {
      const { issue, local, report, archive, save, dir } = historyCase(t, state);
      delete local.head;
      report.events.push({ ...local, time: wholeStart, result });
      const [first] = archive();
      deepEqual([first.revision, first.text, first.unread], [issue.head, result, true]);
      const refresh = historyReader(dir);
      const box = refresh();
      const selection = op === 'read' ? { ids: [first.id], version: box.version } : { version: box.version };
      inboxAction(op, selection, dir, refresh);
      const original = { ...first, unread: false };
      expectChecks(save, [original]);

      report.events.push({ ...local, stage, time: minute(1) });
      delete issue.ci;
      expectChecks(save, [original]);
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      report.events.push({ ...local, head: issue.head, time: later, round: 2, result });
      const [retry, ...prior] = save();
      deepEqual(prior, [original]);
      notEqual(retry.id, first.id);
      deepEqual([retry.revision, retry.text, retry.unread], [issue.head, result, true]);
      expectChecks(save, [retry, original]);
      readOne(dir, retry);
      expectChecks(save, [{ ...retry, unread: false }, original]);
    });
  }

  for (const order of ['archive', 'checkpoint']) {
    for (const [op, recorded] of combinations(readModes, [true, false])) {
      test('first ' + state + ' receipt follows the ' + order + ' through late import, ' + op +
        ', recorded=' + recorded, (t) => {
        const { issue, local, report, save, dir } = historyCase(t, state);
        const older = structuredClone(report);
        const firstHead = issue.head;
        issue.head = issue.ci.head = headB;
        const next = { ...local, head: issue.head, time: wholeEnd };
        if (recorded) next.result = result;
        report.events.push(next);
        const refresh = historyReader(dir);
        const archiveFirst = order === 'archive';
        if (archiveFirst) store(dir, older, true);
        else store(dir, report);
        const initial = refresh();
        const only = initial.messages.filter((m) => m.revision);
        equal(only.length, 1);
        equal(only[0].revision, archiveFirst ? firstHead : issue.head);
        updateInbox(op, op === 'read' ? { ids: [only[0].id] } : { version: initial.version }, dir, refresh);
        equal(refresh().messages.find((m) => m.id === only[0].id).unread, false);
        if (order === 'checkpoint') store(dir, older, true);
        const verify = () => {
          const rows = save();
          deepEqual(refresh().messages, inbox(dir).messages);
          deepEqual(rows.map((m) => [m.revision, m.unread]),
            [[issue.head, archiveFirst], [firstHead, !archiveFirst]]);
          notEqual(rows[0].id, rows[1].id);
          expectChecks(save, rows);
          return rows;
        };
        const rows = verify();
        next.result = result;
        const restored = verify();
        deepEqual(restored[0], { ...rows[0], kind: 'CHECK', text: result });
        updateInbox('read', { ids: [restored.find((m) => m.unread).id] }, dir, refresh);
        expectChecks(save, restored.map((m) => ({ ...m, unread: false })));
      });
    }
  }

  for (const stage of ['fix', 'update']) {
    test('receipt migration: recorded ' + state + ' then retained CI after ' + stage, (t) => {
      const { issue, local, report, read, save, archive, dir } = historyCase(t, state);
      report.events.push({ ...local, time: start, result });
      const id = read();
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      const next = { ...local, head: issue.head, time: wholeEnd };
      report.events.push({ ...local, stage, time: minute(2) }, next);
      const rows = save();
      equal(rows.length, 2);
      const [summary, prior] = rows;
      deepEqual([prior.id, prior.revision, prior.unread], [id, local.head, false]);
      notEqual(summary.id, id);
      deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks ' + state, true]);
      expectChecks(archive, rows);
      next.result = result;
      const recorded = save();
      deepEqual(recorded, [{ ...summary, kind: 'CHECK', text: result }, prior]);
      readOne(dir, summary);
      expectChecks(archive, [{ ...recorded[0], unread: false }, prior]);
    });
  }

  test('receipt migration: mixed precision retains the earlier running position for ' + state, (t) => {
    const { local, report, read, save, archive } = historyCase(t, state);
    report.events.push({ ...local, time: start });
    const id = read();
    const restored = { ...local, time: wholeEnd };
    report.events.push(restored);
    const verify = (rows) => deepEqual(readStates(rows), [[id, false]]);
    verify(save());
    verify(archive());
    restored.result = result;
    const recorded = save();
    verify(recorded);
    equal(recorded[0].text, result);
    equal(recorded[0].time, restored.time);
    expectChecks(archive, recorded);
  });

  test('receipt migration: archived summary and restored ' + state + ' checkpoint share one unread row', (t) => {
    const { local, report, archive, save, dir } = historyCase(t, state);
    const restored = { ...local, time: wholeEnd };
    report.events.push({ ...local, time: start }, restored);
    const [summary] = archive();
    equal(summary.unread, true);
    restored.result = result;
    const recorded = save();
    deepEqual(recorded.map((m) => [m.id, m.kind, m.text, m.unread]), [[summary.id, 'CHECK', result, true]]);

    // The previous projection could already have saved a receipt on the result itself.
    const id = installedId(['check', 'seconds-1']);
    writeFileSync(join(dir, 'read-' + id), 'true');
    const read = save();
    deepEqual(read.map((m) => [m.id, m.kind, m.unread]), [[id, 'CHECK', false]]);
    expectChecks(archive, read);
  });

  test('receipt migration: restoring the result on a whole-second ' + state + ' event', (t) => {
    const { local, report, read, save, archive } = historyCase(t, state);
    local.time = wholeStart;
    report.events.push(local);
    const id = read();
    local.result = result;
    const restored = save();
    deepEqual(restored.map((m) => [m.id, m.text, m.unread]), [[id, result, false]]);
    expectChecks(archive, restored);
  });

  test('receipt migration: a different whole-second ' + state + ' attempt starts unread', (t) => {
    const { local, report, read, save, archive } = historyCase(t, state);
    report.events.push({ ...local, time: start });
    const id = read();
    const retry = { ...local, round: 2, testFix: 1, time: wholeEnd };
    report.events.push(retry);
    const rows = save();
    equal(rows.length, 1);
    notEqual(rows[0].id, id);
    equal(rows[0].unread, true);
    retry.result = result;
    const recorded = save();
    deepEqual(recorded.map((m) => [m.id, m.text, m.unread]), [[rows[0].id, result, true]]);
    expectChecks(archive, recorded);
  });

  test('receipt migration: initial pickup preserves a legacy ' + state + ' summary', (t) => {
    const { local, report, save, read, archive } = historyCase(t, state);
    report.events.push({ ...local, stage: 'claim', time: start });
    const id = read();
    local.time = wholeEnd;
    report.events.push(local);
    deepEqual(readStates(save()), [[id, false]]);
    local.result = result;
    deepEqual(readStates(save()), [[id, false]]);
    deepEqual(readStates(archive()), [[id, false]]);
  });

  for (const status of interruptions) {
    test('opposite retained ' + state + ' outcome distinguishes a resume without earlier heads after ' + status, (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t, state);
      delete local.head;
      const previous = state === 'passed' ? failed : passed;
      report.events.push({ ...local, time: start, result: previous });
      delete issue.ci;
      const [first] = save();
      deepEqual([first.text, first.revision, first.unread], [previous, undefined, true]);
      const resume = { ...local, time: wholeEnd };
      report.events.push({ ...local, status, time: minute(1, '.123') }, resume);
      issue.head = headB;
      issue.ci = { head: 'a'.repeat(40), state };
      expectChecks(save, [first]);
      resume.head = issue.head;
      expectChecks(save, [first]);
      delete resume.head;
      issue.ci.head = issue.head;
      const [summary, ...prior] = save();
      deepEqual(prior, [first]);
      notEqual(summary.id, first.id);
      deepEqual([summary.text, summary.revision, summary.unread], ['Local checks ' + state, issue.head, true]);
      deepEqual(activityResults(report), [previous, undefined, undefined]);
      readOne(dir, summary);
      const read = { ...summary, unread: false };
      expectChecks(save, [read, first]);
      expectChecks(archive, [read, first]);
      // The resumed revision can be restored before the detailed result.
      resume.head = issue.head;
      expectChecks(save, [read, first]);
      deepEqual(activityResults(report), [previous, undefined, undefined]);
      expectChecks(archive, [read, first]);
      resume.result = result;
      const completed = { ...read, kind: 'CHECK', text: result };
      for (const head of [undefined, issue.head]) {
        resume.head = head;
        expectChecks(save, [completed, first]);
        deepEqual(activityResults(report), [previous, undefined, result]);
        expectChecks(archive, [completed, first]);
      }
      readOne(dir, first);
      expectChecks(archive, [completed, { ...first, unread: false }]);
    });

    test('opposite ' + state + ' result on a later headless resume after ' + status + ' keeps only its receipt when CI clears', (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t, state);
      delete local.head;
      const previous = state === 'passed' ? failed : passed;
      issue.head = issue.ci.head = headB;
      report.events.push(
        { ...local, time: start, result: previous },
        { ...local, status, time: minute(1) },
        { ...local, head: issue.head, time: minute(2, '.123') },
      );
      const [summary, original] = archive();
      deepEqual([original.text, original.revision, original.unread], [previous, undefined, true]);
      deepEqual([summary.text, summary.revision, summary.unread], ['Local checks ' + state, issue.head, true]);
      markCheck(dir, summary, 'read');
      const completed = { ...local, time: minute(4), result };
      report.events.push({ ...local, status, time: minute(3) }, completed);
      const recorded = { ...summary, time: completed.time, text: result, kind: 'CHECK', unread: false };
      expectChecks(save, [recorded, original]);
      delete issue.ci;
      const unknown = { ...recorded, revision: undefined };
      expectChecks(save, [unknown, original]);
      expectChecks(archive, [unknown, original]);
      completed.head = issue.head;
      expectChecks(save, [recorded, original]);
      expectChecks(archive, [recorded, original]);
      deepEqual(activityResults(report),
        [previous, undefined, undefined, undefined, result]);
    });

    test('receipt migration: retained ' + state + ' revision identifies a headless resume after ' + status, (t) => {
      const { issue, local, report, read, save, archive, dir } = historyCase(t, state);
      report.events.push({ ...local, time: start, result });
      const id = read();
      const [original] = save();
      deepEqual([original.id, original.revision, original.unread], [id, local.head, false]);
      const resume = { ...local, time: wholeEnd };
      delete resume.head;
      report.events.push({ ...resume, status, time: minute(2) }, resume);
      issue.head = headB;
      // A stale CI head cannot identify the resumed execution.
      expectChecks(save, [original]);
      issue.ci.head = issue.head;
      const rows = save();
      const [summary, ...prior] = rows;
      deepEqual(prior, [original]);
      notEqual(summary.id, id);
      deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks ' + state, true]);
      expectChecks(archive, rows);
      Object.assign(resume, { head: issue.head, result });
      const recorded = [{ ...summary, kind: 'CHECK', text: result }, original];
      expectChecks(save, recorded);
      expectChecks(archive, recorded);
      deepEqual(activityResults(report), [result, undefined, result]);
      readOne(dir, summary);
      const bothRead = [{ ...recorded[0], unread: false }, original];
      expectChecks(save, bothRead);
      expectChecks(archive, bothRead);
    });

    test('receipt migration: later explicit ' + state + ' revision confirms the first resume after ' + status, (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t, state);
      report.events.push({ ...local, time: start, result });
      const [original] = save();
      const resume = { ...local, time: minute(3) };
      delete resume.head;
      report.events.push({ ...resume, status, time: minute(2) }, resume);
      issue.head = issue.ci.head = headB;
      const [summary, ...earlier] = save();
      deepEqual(earlier, [original]);
      notEqual(summary.id, original.id);
      deepEqual([summary.revision, summary.unread], [issue.head, true]);
      readOne(dir, summary);
      const read = { ...summary, unread: false };
      expectChecks(archive, [read, original]);

      const again = { ...resume, time: minute(5, '.123') };
      report.events.push({ ...resume, status, time: minute(4) }, again);
      expectChecks(save, [{ ...read, time: again.time }, original]);
      Object.assign(again, { head: issue.head, result });
      const recorded = [{ ...read, time: again.time, kind: 'CHECK', text: result }, original];
      const verify = () => {
        expectChecks(save, recorded);
        deepEqual(activityResults(report),
          [result, undefined, undefined, undefined, result]);
        expectChecks(archive, recorded);
      };
      verify();
      delete issue.ci;
      verify();
      readOne(dir, original);
      expectChecks(archive, [recorded[0], { ...original, unread: false }]);
    });

    if (state === 'failed') {
      for (const fraction of ['', '.123']) {
        test('explicit retry preserves the late failure boundary after ' + status + ' at precision ' +
          (fraction || 'seconds'), (t) => {
          const { issue, local, report, save, archive, dir } = historyCase(t, state);
          const time = (minute) => '2026-01-10T10:0' + minute + ':00' + fraction + 'Z';
          const pass = passed;
          report.events.push({ ...local, time: time(0), result: pass });
          const [first] = save();
          deepEqual([first.revision, first.text, first.unread], [local.head, pass, true]);
          const resume = { ...local, time: time(2) };
          delete resume.head;
          report.events.push({ ...resume, status, time: time(1) }, resume);
          issue.head = issue.ci.head = headB;
          const [summary, ...earlier] = save();
          deepEqual(earlier, [first]);
          notEqual(summary.id, first.id);
          deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks failed', true]);
          readOne(dir, summary);
          const read = { ...summary, unread: false };
          expectChecks(archive, [read, first]);
          const pending = { ...resume, round: 2, testFix: 1, status, time: time(3) };
          report.events.push(pending, { ...pending, status: 'running', time: time(4), result });
          const failure = { ...read, kind: 'CHECK', time: time(4), text: result };
          expectChecks(save, [failure, first]);
          expectChecks(archive, [failure, first]);

          issue.head = issue.ci.head = headC;
          issue.ci.state = 'passed';
          report.events.push({ ...pending, time: time(5) },
            { ...local, round: 3, testFix: 1, head: issue.head, time: time(6), result: pass });
          const [retry, ...prior] = save();
          deepEqual(prior, [{ ...failure, revision: undefined }, first]);
          ok(prior.every((row) => row.id !== retry.id));
          deepEqual([retry.revision, retry.text, retry.unread], [issue.head, pass, true]);
          deepEqual(activityResults(report),
            [pass, undefined, undefined, undefined, result, undefined, pass]);
          expectChecks(archive, [retry, ...prior]);
          readOne(dir, retry);
          expectChecks(archive, [{ ...retry, unread: false }, ...prior]);
        });
      }

      for (const { recorded, fraction, missingHead, explicitResume, repeat, intermediateHead } of [false, true].flatMap((recorded) => [
        { recorded, fraction: '.123', missingHead: false },
        { recorded, fraction: '.123', missingHead: true },
        { recorded, fraction: '', missingHead: true },
        { recorded, fraction: '.123', missingHead: true, explicitResume: true },
        { recorded, fraction: '', missingHead: true, explicitResume: true },
        { recorded, fraction: '.123', missingHead: true, explicitResume: true, repeat: true },
        { recorded, fraction: '', missingHead: true, explicitResume: true, repeat: true },
        { recorded, fraction: '.123', missingHead: true, intermediateHead: true, repeat: true },
        { recorded, fraction: '', missingHead: true, intermediateHead: true, repeat: true },
      ])) {
        test('receipt migration: resumed failure after a pass keeps its receipt at pending ' + status +
          ', recorded=' + recorded + ', missing head=' + missingHead + ', explicit resume=' + !!explicitResume +
          ', intermediate head=' + !!intermediateHead + ', repeated=' + !!repeat + ', precision=' + (fraction || 'seconds'), (t) => {
          const { issue, local, report, save, archive, dir } = historyCase(t, state);
          if (missingHead) delete local.head;
          const pass = passed;
          report.events.push({ ...local, time: fraction ? start : wholeStart, result: pass });
          const [original] = save();
          deepEqual([original.revision, original.unread], [local.head, true]);
          const resume = { ...local, time: '2026-01-10T10:03:00' + fraction + 'Z' };
          delete resume.head;
          report.events.push({ ...resume, status, time: minute(2) }, resume);
          issue.head = issue.ci.head = headB;
          if (explicitResume) resume.head = issue.head;
          const [summary, ...previous] = save();
          deepEqual(previous, [original]);
          notEqual(summary.id, original.id);
          deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks failed', true]);
          readOne(dir, summary);
          const read = { ...summary, unread: false };
          expectChecks(archive, [read, original]);

          // Activity shows recorded outcomes at their source events. A
          // retained failure can first be recorded on the second resume.
          const activity = [pass, undefined, undefined];
          const verify = (latest) => {
            expectChecks(save, [latest, original]);
            deepEqual(activityResults(report), activity);
            expectChecks(archive, [latest, original]);
          };
          const restored = { ...read, kind: 'CHECK', text: result };
          const withoutCI = { ...restored, revision: resume.head };
          const pending = { ...resume, round: 2, testFix: 1, status, time: minute(4) };
          delete pending.head;
          if (recorded) {
            resume.result = result;
            activity[2] = result;
            verify(restored);
            delete issue.ci;
            verify(withoutCI);
          }
          if (repeat) {
            for (const [transition, time] of [[status, '10:03:10'], ['running', '10:03:20']]) {
              const intermediate = { ...local, status: transition, time: '2026-01-10T' + time + fraction + 'Z' };
              if (intermediateHead && transition === 'running') {
                intermediate.head = issue.head;
                if (recorded) withoutCI.revision = issue.head;
              }
              report.events.push(intermediate);
              activity.push(undefined);
              verify(recorded ? withoutCI : { ...read, time: report.events.at(-1).time });
            }
          }
          report.events.push(pending);
          activity.push(undefined);
          const expected = recorded ? withoutCI : { ...read, time: pending.time };
          verify(expected);
          const again = { ...pending, status: 'running', time: '2026-01-10T10:05:00' + fraction + 'Z' };
          report.events.push(again);
          activity.push(undefined);
          verify(recorded ? expected : { ...read, time: again.time });
          if (missingHead && (!fraction || repeat) && !recorded) {
            report.events.push({ ...pending, time: '2026-01-10T10:05:10Z' });
            activity.push(undefined);
            verify({ ...read, time: report.events.at(-1).time });
            report.events.push({ ...again, time: '2026-01-10T10:05:20Z' });
            activity.push(undefined);
            verify({ ...read, time: report.events.at(-1).time });
          }
          issue.ci = { head: issue.head, state };
          const completed = recorded ? resume : report.events.at(-1);
          completed.result = result;
          if (!recorded) activity[activity.length - 1] = result;
          const final = { ...restored, time: completed.time };
          verify(final);
          // A compatible explicit resume can also identify an earlier result.
          delete issue.ci;
          verify({ ...final, revision: recorded ? withoutCI.revision : completed.head });
          issue.ci = { head: issue.head, state };
          completed.head = issue.head;
          verify(final);
          // Keep an overlapping archive while appending the next attempt.
          issue.stage = 'fix';
          report.events.push({ ...pending, stage: 'fix', status: 'running', time: minute(6) });
          activity.push(undefined);
          verify(final);
          delete issue.ci;
          verify(final);
          issue.stage = 'local';
          issue.head = headC;
          issue.ci = { head: issue.head, state: 'passed' };
          report.events.push({ ...again, time: '2026-01-10T10:07:00Z', head: issue.head, result: pass });
          activity.push(pass);
          const [retry, ...earlier] = save();
          deepEqual(earlier, [final, original]);
          ok(!earlier.some((row) => row.id === retry.id));
          deepEqual([retry.revision, retry.unread, retry.text], [issue.head, true, pass]);
          deepEqual(activityResults(report), activity);
          expectChecks(archive, [retry, final, original]);
          readOne(dir, original);
          expectChecks(archive, [retry, final, { ...original, unread: false }]);
        });
      }
    }

    for (const restoreFirst of [true, false]) {
      test('receipt migration: stable ' + state + ' revision through repeated ' + status +
        ' and review, restore first=' + restoreFirst, (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t, state);
        report.events.push({ ...local, time: start, result });
        const [first] = save();
        if (restoreFirst) readOne(dir, first);
        const original = { ...first, unread: !restoreFirst };
        const resume = { ...local, time: minute(3) };
        delete resume.head;
        report.events.push({ ...resume, status, time: minute(2) }, resume);
        issue.head = issue.ci.head = headB;
        const [summary, ...earlier] = save();
        deepEqual(earlier, [original]);
        notEqual(summary.id, first.id);
        deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks ' + state, true]);
        readOne(dir, summary);
        const read = { ...summary, unread: false };
        expectChecks(save, [read, original]);
        expectChecks(archive, [read, original]);

        // Keep the older archive alongside each extended checkpoint.
        const again = { ...resume, time: minute(5, '.123') };
        report.events.push({ ...resume, status, time: minute(4) }, again);
        expectChecks(save, [{ ...read, time: again.time }, original]);
        issue.stage = 'review';
        report.events.push({ ...resume, stage: 'review', time: later });
        const reviewed = [{ ...read, time: later }, original];
        expectChecks(save, reviewed);
        expectChecks(archive, reviewed);

        const completed = restoreFirst ? resume : again;
        completed.result = result;
        const recorded = [{ ...read, time: completed.time, kind: 'CHECK', text: result }, original];
        expectChecks(save, recorded);
        expectChecks(archive, recorded);
        const activity = publicReport(report).events;
        deepEqual(activity.map((event) => event.result),
          [result, undefined, resume.result, undefined, again.result, undefined]);
        equal(completed.head, undefined);

        const verify = (expected) => {
          expectChecks(save, expected);
          expectChecks(archive, expected);
          deepEqual(activityResults(report).filter(Boolean),
            expected.map((row) => row.text).reverse());
        };
        issue.stage = 'fix';
        report.events.push({ number: 1, status: 'running', stage: 'fix', time: '2026-01-10T11:01:00Z' });
        verify(recorded);

        delete issue.ci;
        const historical = [{ ...recorded[0], revision: undefined }, original];
        verify(historical);
        issue.stage = 'local';
        issue.head = headC;
        issue.ci = { head: issue.head, state };
        report.events.push({ ...local, head: issue.head, round: 2, time: '2026-01-10T11:02:00Z', result });
        const [retry, ...previous] = save();
        deepEqual(previous, historical);
        notEqual(retry.id, first.id);
        notEqual(retry.id, summary.id);
        deepEqual([retry.revision, retry.text, retry.unread], [issue.head, result, true]);
        verify([retry, ...historical]);
      });
    }
  }

  for (const recorded of [false, true]) {
    for (const missingHead of [false, true]) {
      test('receipt migration: changed revision across ' + state + ' pause, recorded=' + recorded +
        ', missing head=' + missingHead, (t) => {
        const { issue, local, report, read, save, archive } = historyCase(t, state);
        const check = { ...local, ...(recorded && { result }) };
        report.events.push({ ...check, time: start });
        const id = read();
        const pause = { ...check, status: 'paused', time: minute(2) };
        if (missingHead) delete pause.head;
        report.events.push(pause);
        issue.status = 'paused';
        deepEqual(readStates(save()), [[id, false]]);
        issue.status = 'running';
        issue.head = headB;
        issue.ci = { head: issue.head, state };
        report.events.push({ ...check, head: issue.head, time: wholeEnd });
        const rows = save();
        equal(rows.length, recorded ? 2 : 1);
        equal(rows[0].revision, issue.head);
        notEqual(rows[0].id, id);
        equal(rows[0].unread, true);
        if (recorded) {
          deepEqual(rows.slice(1).map((m) => [m.id, m.revision, m.unread]), [[id, local.head, false]]);
          deepEqual(activityResults(report), [result, undefined, result]);
        }
        expectChecks(archive, rows);
      });
    }

    test('receipt migration: new ' + state + ' revision after fix, recorded=' + recorded, (t) => {
      const { issue, local, report, read, save, archive } = historyCase(t, state);
      const id = read();
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      report.events.push(
        { ...local, stage: 'fix', time: start },
        { ...local, head: issue.head, time: wholeEnd, ...(recorded && { result }) },
      );
      const next = save();
      equal(next.length, 1);
      equal(next[0].revision, issue.head);
      notEqual(next[0].id, id);
      equal(next[0].unread, true);
      expectChecks(archive, next);
    });
  }
}

for (const status of interruptions) {
  for (const state of ['passed', 'failed']) {
    test('receipt migration: changed round after a pending fix copy across ' + status + ', retry=' + state, (t) => {
      const { issue, local, report, save, read, archive, dir } = historyCase(t);
      const failure = failed;
      report.events.push({ ...local, time: start, result: failure });
      const id = read();
      const [original] = save();
      deepEqual([original.id, original.revision, original.unread], [id, local.head, false]);

      const pending = { ...local, round: 2, testFix: 1 };
      delete pending.head;
      report.events.push(
        { ...pending, status, time: minute(1) },
        { ...pending, time: minute(2, '.123'), result: failure },
      );
      expectChecks(save, [original]);
      expectChecks(archive, [original]);

      const retry = { ...pending, round: 3, time: minute(4, '.123') };
      report.events.push({ ...pending, status, time: minute(3) }, retry);
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      const verify = (latest) => {
        expectChecks(save, [latest, original]);
        deepEqual(activityResults(report),
          [failure, undefined, undefined, undefined, retry.result]);
        expectChecks(archive, [latest, original]);
      };
      const [summary, ...previous] = save();
      deepEqual(previous, [original]);
      notEqual(summary.id, id);
      deepEqual([summary.time, summary.revision, summary.text, summary.unread],
        [retry.time, issue.head, 'Local checks ' + state, true]);
      verify(summary);
      readOne(dir, summary);
      const marked = { ...summary, unread: false };
      verify(marked);
      retry.result = state === 'passed' ? passed : failure;
      const recorded = { ...marked, kind: 'CHECK', text: retry.result };
      verify(recorded);
      retry.head = issue.head;
      verify(recorded);
    });
  }

  test('receipt migration: pending fix counters identify a copied failure after CI clears across ' + status, (t) => {
    const { issue, local, report, save, read, archive } = historyCase(t);
    const result = failed;
    report.events.push({ ...local, time: start, result });
    const id = read();
    const [original] = save();
    deepEqual([original.id, original.text, original.unread], [id, result, false]);
    const pending = { ...local, round: 2, testFix: 1 };
    delete pending.head;
    report.events.push({ ...pending, status, time: minute(1) },
      { ...pending, time: minute(2, '.123'), result });
    const verify = () => {
      expectChecks(save, [original]);
      deepEqual(publicReport(report).events.filter((e) => e.result).map((e) => e.result), [result]);
      expectChecks(archive, [original]);
    };
    verify();
    issue.stage = 'fix';
    report.events.push({ ...pending, stage: 'fix', time: minute(3) });
    verify();
    delete issue.ci;
    verify();
    issue.stage = 'local';
    issue.head = headB;
    issue.ci = { head: issue.head, state: 'failed' };
    report.events.push({ ...pending, head: issue.head, time: later, result });
    const [retry, ...previous] = save();
    deepEqual(previous, [original]);
    notEqual(retry.id, id);
    deepEqual([retry.revision, retry.text, retry.unread], [issue.head, result, true]);
    deepEqual(activityResults(report), [result, undefined, undefined, undefined, result]);
    expectChecks(archive, [retry, original]);
  });

  for (const [selection, fraction] of combinations(['standalone', 'archive', 'checkpoint'], ['', '.123'])) {
    test('copied failure first records its revision on resume after ' + status + ', read=' +
      selection + ', resume precision=' + (fraction || 'seconds'), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t);
      const earlier = selection === 'standalone' ? [] : archive();
      if (selection === 'archive') {
        updateInbox('read', { ids: [earlier[0].id] }, dir);
        earlier[0] = { ...earlier[0], unread: false };
      }
      issue.head = issue.ci.head = headB;
      delete local.head;
      const result = failed;
      report.events.push({ ...local, time: wholeStart, result });
      const [first, ...prior] = save();
      deepEqual(prior, earlier);
      deepEqual([first.revision, first.text, first.unread], [issue.head, result, true]);
      if (selection !== 'archive') readOne(dir, first);
      const original = { ...first, unread: selection === 'archive' };
      const verify = () => {
        expectChecks(save, [original, ...earlier]);
        expectChecks(save, [original, ...earlier]);
        deepEqual(publicReport(report).events.filter((e) => e.result).map((e) => e.result), [result]);
      };
      verify();
      const pending = { ...local, round: 2, testFix: 1 };
      report.events.push({ ...pending, status, time: minute(2, '.123') });
      verify();
      report.events.push({ ...pending, head: issue.head, time: '2026-01-10T10:03:00' + fraction + 'Z', result });
      verify();
      issue.stage = 'fix';
      report.events.push({ ...pending, stage: 'fix', time: minute(4) });
      delete issue.ci;
      verify();
      issue.stage = 'local';
      issue.head = headC;
      issue.ci = { head: issue.head, state: 'failed' };
      report.events.push({ ...pending, head: issue.head, time: later, result });
      const [retry, ...history] = save();
      deepEqual(history, [original, ...earlier]);
      ok(history.every((row) => row.id !== retry.id));
      deepEqual([retry.revision, retry.text, retry.unread], [issue.head, result, true]);
      deepEqual(activityResults(report), [result, undefined, undefined, undefined, result]);
      expectChecks(save, [retry, ...history]);
    });

    test('first check keeps its revision through ' + status + ' and CI clearing, read=' +
      selection + ', resume precision=' + (fraction || 'seconds'), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t);
      const earlier = selection === 'standalone' ? [] : archive();
      if (selection === 'archive') {
        updateInbox('read', { ids: [earlier[0].id] }, dir);
        earlier[0] = { ...earlier[0], unread: false };
      }
      issue.head = issue.ci.head = headB;
      report.events.push({ ...local, head: issue.head, time: wholeStart });
      const [summary, ...prior] = save();
      deepEqual(prior, earlier);
      deepEqual([summary.revision, summary.unread], [issue.head, true]);
      if (selection !== 'archive') readOne(dir, summary);
      const selected = { ...summary, unread: selection === 'archive' };
      expectChecks(save, [selected, ...earlier]);

      const pending = { ...local, round: 2, testFix: 1 };
      delete pending.head;
      const resume = { ...pending, time: '2026-01-10T10:03:00' + fraction + 'Z', result: failed };
      report.events.push({ ...pending, status, time: minute(2) }, resume);
      const completed = { ...selected, kind: 'CHECK', time: resume.time, text: resume.result };
      expectChecks(save, [completed, ...earlier]);
      issue.stage = 'fix';
      report.events.push({ ...pending, stage: 'fix', time: minute(4) });
      delete issue.ci;
      expectChecks(save, [completed, ...earlier]);
      expectChecks(save, [completed, ...earlier]);
      if (completed.unread) readOne(dir, completed);
      const previous = [{ ...completed, unread: false }, ...earlier];
      expectChecks(save, previous);
      issue.stage = 'local';
      issue.head = headC;
      issue.ci = { head: issue.head, state: 'passed' };
      report.events.push({ ...pending, head: issue.head, time: later, result: passed });
      const [retry, ...history] = save();
      deepEqual(history, previous);
      deepEqual([retry.revision, retry.unread], [issue.head, true]);
      ok(previous.every((row) => row.id !== retry.id));
      expectChecks(save, [retry, ...previous]);
    });
  }

  for (const legacy of [false, true]) {
    test('receipt migration: failure recorded only on resume survives a fix after ' + status +
      ', installed=' + legacy, (t) => {
      const { issue, local, report, save, read, archive, dir } = historyCase(t);
      report.events.push({ ...local, time: start });
      let id;
      if (legacy) {
        id = installedId(['check', 0]);
        writeFileSync(join(dir, 'read-' + id), 'true');
      } else id = read();
      const pending = { ...local, round: 2, testFix: 1 };
      const resume = { ...pending, time: minute(3, '.123') };
      report.events.push({ ...pending, status, time: minute(2, '.123') }, resume);
      deepEqual(readStates(save()), [[id, false]]);
      // At fix entry the worker still receives the previous CI. Also
      // exercise a checkpoint that restores the result before entering fix.
      const fix = { ...pending, stage: 'fix', time: minute(4) };
      issue.stage = 'fix';
      report.events.push(fix);
      const retained = save();
      deepEqual(retained.map((m) => [m.id, m.text, m.unread]), [[id, 'Local checks failed', false]]);
      expectChecks(archive, retained);
      report.events.pop();
      issue.stage = 'local';
      resume.result = failed;
      const original = save();
      deepEqual(original.map((m) => [m.id, m.text, m.unread]), [[id, resume.result, false]]);
      expectChecks(archive, original);
      issue.stage = 'fix';
      report.events.push(fix);
      expectChecks(save, original);
      expectChecks(archive, original);
      delete issue.ci;
      expectChecks(save, original);
      expectChecks(archive, original);
      issue.stage = 'local';
      issue.head = headB;
      issue.ci = { head: issue.head, state: 'passed' };
      report.events.push({ ...pending, head: issue.head, time: later, result: passed });
      const rows = save();
      deepEqual(rows.slice(1), original);
      notEqual(rows[0].id, id);
      deepEqual([rows[0].text, rows[0].unread], [passed, true]);
      expectChecks(archive, rows);
      deepEqual(activityResults(report),
        [undefined, undefined, resume.result, undefined, passed]);
    });
  }

  for (const [repeat, legacy] of combinations(interruptions, [false, true])) {
    test('receipt migration: failure copied after ' + status + ' and resultless resume into ' + repeat +
      ', installed=' + legacy, (t) => {
      const { issue, local, report, save, read, archive, dir } = historyCase(t);
      const failure = failed;
      const first = { ...local, time: start };
      const pending = { ...local, round: 2, testFix: 1 };
      report.events.push(first,
        { ...pending, status, time: minute(1, '.123') },
        { ...pending, time: minute(2, '.123') });
      let id;
      if (legacy) {
        // The installed reader saw only the retained summary on resume.
        id = installedId(['check', 2]);
        writeFileSync(join(dir, 'read-' + id), 'true');
      } else id = read();
      first.result = failure;
      const verify = () => {
        const rows = save();
        deepEqual(rows.map((m) => [m.id, m.text, m.unread]), [[id, failure, false]]);
        deepEqual(publicReport(report).events.filter((e) => e.result).map((e) => e.result), [failure]);
        expectChecks(archive, rows);
      };
      verify();
      issue.status = repeat;
      report.events.push({ ...pending, status: repeat, time: minute(3), result: failure });
      verify();
      issue.status = 'running';
      report.events.push({ ...pending, time: minute(4) },
        { ...pending, stage: 'fix', time: minute(5) },
        { ...pending, time: later, result: failure });
      const rows = save();
      deepEqual(rows.map((m) => m.unread), [true, false]);
      notEqual(rows[0].id, id);
      equal(rows[1].id, id);
      deepEqual(publicReport(report).events.filter((e) => e.result).map((e) => e.result), [failure, failure]);
      expectChecks(archive, rows);

      delete report.events.at(-1).result;
      const [summary, prior] = archive();
      deepEqual(prior, rows[1]);
      equal(summary.unread, true);
      markCheck(dir, summary, 'read');
      report.events.at(-1).result = failure;
      expectChecks(save, [{ ...rows[0], unread: false }, prior]);
    });
  }

  for (const phase of [0, 1, 2]) {
    test('receipt migration: installed phase ' + phase + ' across copied ' + status + ' failure', (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t);
      const failure = failed;
      const first = { ...local, time: wholeStart };
      const next = { ...local, round: 2, testFix: 1 };
      const pause = { ...next, status, time: minute(2, '.123') };
      const resume = { ...next, time: minute(3, '.123') };
      const events = [first, pause, resume];
      report.events.push(...events.slice(0, phase + 1));
      issue.status = report.events.at(-1).status;
      // The whole-second execution was invisible to the installed reader.
      const id = installedId(['check', phase - 1]);
      writeFileSync(join(dir, 'read-' + id), 'true');
      const verify = () => {
        const rows = save();
        deepEqual(readStates(rows), [[id, false]]);
        expectChecks(archive, rows);
      };
      verify();
      for (const event of events.slice(phase + 1)) {
        issue.status = event.status;
        report.events.push(event);
        verify();
      }
      for (const event of events) {
        event.result = failure;
        verify();
        equal(save()[0].text, failure);
      }
      delete pause.result;
      verify();
      deepEqual(activityResults(report), [failure, undefined, undefined]);
      pause.result = failure;
      issue.head = headC;
      issue.ci = { head: issue.head, state: 'failed' };
      report.events.push({ ...next, stage: 'fix', time: minute(4) },
        { ...next, head: issue.head, time: minute(5), result: failure });
      const rows = save();
      deepEqual(rows.map((m) => [m.revision, m.unread]), [[issue.head, true], [local.head, false]]);
      notEqual(rows[0].id, id);
      equal(rows[1].id, id);
      expectChecks(archive, rows);
    });

    for (const legacy of [false, true]) {
      test('receipt migration: failed check crossing ' + status + ' at ' + phase + ', legacy=' + legacy, (t) => {
        const { issue, local, report, save, read, archive, dir } = historyCase(t);
        const next = { ...local, round: 2, testFix: 1 };
        const changes = [
          { ...next, status, time: minute(2, '.123') },
          { ...next, time: minute(3, '.123') },
        ];
        report.events.push({ ...local, time: start }, ...changes.slice(0, phase));
        issue.status = report.events.at(-1).status;
        let id;
        if (legacy) {
          // The installed reader keyed the summary to its last visible local event.
          id = installedId(['check', phase]);
          writeFileSync(join(dir, 'read-' + id), 'true');
        } else id = read();
        const verify = () => deepEqual(readStates(save()), [[id, false]]);
        verify();
        for (const event of changes.slice(phase)) {
          issue.status = event.status;
          report.events.push(event);
          verify();
        }
        const original = save();
        expectChecks(archive, original);
        const failure = failed;
        report.events[0].result = failure;
        const restored = save();
        deepEqual(restored.map((m) => [m.id, m.text, m.unread]), [[id, failure, false]]);
        expectChecks(archive, restored);

        // Exercise the retry in both the summary-only and recorded formats.
        delete report.events[0].result;
        issue.head = headC;
        issue.ci = { head: issue.head, state: 'failed' };
        report.events.push({ ...next, stage: 'fix', time: minute(4) },
          { ...next, head: issue.head, time: minute(5) });
        const retry = archive();
        equal(retry.length, 1);
        notEqual(retry[0].id, id);
        equal(retry[0].unread, true);

        report.events[0].result = failure;
        report.events.at(-1).result = failure;
        const recorded = save();
        deepEqual(readStates(recorded), [[retry[0].id, true], [id, false]]);
        expectChecks(archive, recorded);

        // Read the retry while the archive has only its CI summary.
        // Restoring either result must preserve both receipt identities.
        delete report.events[0].result;
        delete report.events.at(-1).result;
        expectChecks(archive, retry);
        markCheck(dir, retry[0], 'read');
        report.events[0].result = failure;
        const recovered = save();
        deepEqual(readStates(recovered), [[retry[0].id, false], [id, false]]);
        report.events.at(-1).result = failure;
        const completed = [{ ...recorded[0], unread: false }, recorded[1]];
        expectChecks(save, completed);
        expectChecks(archive, completed);
      });
    }
  }
}

for (const [precision, nextState] of combinations(['seconds', 'milliseconds'], ['passed', 'failed'])) {
  test('advancing retained CI to ' + nextState + ' with ' + precision + ' keeps the first execution read', (t) => {
    const dir = isolated(t);
    const report = batch();
    const head = 'a'.repeat(40);
    const issue = { ...item(), stage: 'local', head, ci: { head, state: 'passed' } };
    report.items.push(issue);
    const local = { number: 1, stage: 'local', status: 'running' };
    report.events.push({ ...local, time: start });
    store(dir, report);
    const refresh = historyReader(dir);
    const [summary] = refresh().messages;
    equal(summary.text, passed);
    updateInbox('read', { ids: [summary.id] }, dir, refresh);

    const first = { ...local, time: minute(1), head, round: 1, result: summary.text };
    report.events.push(first);
    store(dir, report);
    const [original] = checks(refresh());
    equal(original.id, summary.id);
    equal(original.unread, false);

    issue.head = headB;
    report.events.push({ ...local, stage: 'update', time: minute(2) });
    issue.ci = { head: issue.head, state: nextState };
    const time = precision === 'seconds' ? wholeEnd : later;
    const result = nextState === 'passed' ? first.result : failed;
    report.events.push({ ...local, time, round: 2, head: issue.head, result });
    store(dir, report);
    const [retry, ...earlier] = checks(refresh());
    deepEqual(earlier, [original]);
    equal(retry.text, result);
    equal(retry.revision, issue.head);
    notEqual(retry.id, original.id);
    equal(retry.unread, true);
    deepEqual(checks(inbox(dir)), [retry, original]);
    delete issue.ci;
    store(dir, report);
    deepEqual(checks(refresh()), [retry, original]);
    issue.ci = { head: issue.head, state: nextState };
    store(dir, report, true);
    store(dir, batch(later));
    deepEqual(checks(refresh()), [retry, original]);
    deepEqual(checks(inbox(dir)), [retry, original]);
  });
}

for (const status of interruptions) {
  for (const state of ['passed', 'failed']) {
    test('appending a resultless ' + status + ' preserves a read ' + state + ' check', (t) => {
      const dir = isolated(t);
      const report = batch();
      const head = 'a'.repeat(40);
      const issue = { ...item(), stage: 'local', head, ci: { head, state } };
      report.items.push(issue);
      const local = { number: 1, stage: 'local', status: 'running' };
      const result = state === 'passed' ? passed : failed;
      const first = { ...local, time: minute(1), head, result };
      report.events.push({ ...local, time: start }, first);
      store(dir, report);
      const refresh = historyReader(dir);
      const [original] = checks(refresh());
      equal(original.text, result);
      equal(original.unread, true);
      updateInbox('read', { ids: [original.id] }, dir, refresh);
      const read = { ...original, unread: false };
      deepEqual(checks(refresh()), [read]);

      issue.status = status;
      report.events.push({ ...local, status, time: minute(2, '.123') });
      store(dir, report);
      deepEqual(checks(refresh()), [read]);
      deepEqual(checks(inbox(dir)), [read]);

      issue.status = 'running';
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      report.events.push(
        { ...local, time: minute(3, '.123') },
        { ...first, head: issue.head, round: 2, time: wholeEnd },
      );
      store(dir, report);
      const [retry, ...prior] = checks(refresh());
      deepEqual(prior, [read]);
      equal(retry.revision, issue.head);
      notEqual(retry.id, original.id);
      equal(retry.unread, true);
      deepEqual(checks(inbox(dir)), [retry, read]);
      store(dir, report, true);
      store(dir, batch(later));
      deepEqual(checks(refresh()), [retry, read]);
      deepEqual(checks(inbox(dir)), [retry, read]);
    });

    for (const visible of [status, 'running']) {
      const transition = visible === status ? status : status + ' then resume';
      test('resultless ' + transition + ' keeps the legacy ' + state + ' summary receipt on the restored check', (t) => {
        const dir = isolated(t);
        const report = batch();
        const head = 'a'.repeat(40);
        const issue = { ...item(), stage: 'local', status: visible, head, ci: { head, state } };
        report.items.push(issue);
        const local = { number: 1, stage: 'local', status: 'running' };
        // The old reader skipped the result and keyed CI to the last visible local stage.
        report.events.push({ ...local, time: start }, { ...local, status, time: minute(2, '.123') });
        const resume = { ...local, time: minute(3, '.123') };
        if (visible === 'running') report.events.push(resume);
        store(dir, report);
        const refresh = historyReader(dir);
        const summary = refresh().messages.find((message) => message.text.startsWith('Local checks '));
        equal(summary.text, 'Local checks ' + state);
        updateInbox('read', { ids: [summary.id] }, dir, refresh);

        const result = state === 'passed' ? summary.text : failed;
        const first = { ...local, time: minute(1), head, result };
        report.events.splice(1, 0, first);
        store(dir, report);
        const [original] = checks(refresh());
        equal(original.id, summary.id);
        equal(original.text, result);
        equal(original.unread, false);
        deepEqual(checks(inbox(dir)), [original]);

        issue.status = 'running';
        issue.head = headB;
        issue.ci = { head: issue.head, state };
        if (visible === status) report.events.push(resume);
        report.events.push({ ...first, head: issue.head, round: 2, time: wholeEnd });
        store(dir, report);
        const [retry, ...prior] = checks(refresh());
        deepEqual(prior, [original]);
        equal(retry.revision, issue.head);
        notEqual(retry.id, original.id);
        equal(retry.unread, true);
        deepEqual(checks(inbox(dir)), [retry, original]);
        store(dir, report, true);
        store(dir, batch(later));
        deepEqual(checks(refresh()), [retry, original]);
        deepEqual(checks(inbox(dir)), [retry, original]);
      });
    }
  }

  test('a repeated status-only ' + status + ' after resume has its own receipt', (t) => {
    const dir = isolated(t);
    const report = batch();
    const issue = { ...item(), status };
    report.items.push(issue);
    const event = { number: 1, stage: issue.stage, status, time: minute(1) };
    report.events.push(event);
    store(dir, report);
    const refresh = historyReader(dir);
    const stops = workStops(status);
    const [first] = stops(refresh());
    updateInbox('read', { ids: [first.id] }, dir, refresh);
    const read = { ...first, unread: false };
    issue.status = 'running';
    report.events.push({ ...event, status: 'running', time: minute(2, '.123') });
    store(dir, report);
    deepEqual(stops(refresh()), [read]);

    issue.status = status;
    store(dir, report);
    const [second, ...prior] = stops(refresh());
    deepEqual(prior, [read]);
    notEqual(second.id, first.id);
    equal(second.unread, true);
    deepEqual(stops(inbox(dir)), [second, read]);
    updateInbox('read', { ids: [second.id] }, dir, refresh);
    const expected = [{ ...second, unread: false }, read];
    deepEqual(stops(refresh()), expected);
    deepEqual(stops(inbox(dir)), expected);
    store(dir, report, true);
    store(dir, batch(later));
    deepEqual(stops(refresh()), expected);
    deepEqual(stops(inbox(dir)), expected);
  });

  for (const op of readModes) {
    test('a second status-only ' + status + ' starts unread after ' + op + ' and resume', (t) => {
      const dir = isolated(t);
      const report = batch();
      const issue = { ...item(), status };
      report.items.push(issue);
      const running = { number: 1, stage: issue.stage, status: 'running' };
      if (op === 'read-all') report.events.push({ ...running, time: start });
      store(dir, report);
      const refresh = historyReader(dir);
      const stops = workStops(status);
      const initial = refresh();
      const [first] = stops(initial);
      equal(first.unread, true);
      updateInbox(op, op === 'read' ? { ids: [first.id] } : { version: initial.version }, dir, refresh);
      const read = [{ ...first, unread: false }];
      deepEqual(stops(refresh()), read);
      deepEqual(stops(inbox(dir)), read);

      if (op === 'read-all') {
        const ids = inboxPage(refresh()).messages.map((row) => row.id);
        report.events[0].time = minute(1);
        store(dir, report);
        throws(() => updateInbox('read', { ids }, dir, refresh), /Unknown message/);
        const changed = [{ ...first, time: minute(1), unread: true }];
        deepEqual(stops(refresh()), changed);
        deepEqual(stops(inbox(dir)), changed);
        report.events[0].time = start;
        store(dir, report);
        deepEqual(stops(refresh()), read);
      }
      issue.status = 'running';
      report.events.push({ ...running, time: minute(2, '.123') });
      store(dir, report);
      deepEqual(stops(refresh()), []);
      issue.status = status;
      store(dir, report);
      const current = stops(refresh());
      equal(current.length, 1);
      const [second] = current;
      notEqual(second.id, first.id);
      equal(second.unread, true);
      deepEqual(stops(refresh()), [second]);
      deepEqual(stops(inbox(dir)), [second]);
      store(dir, report, true);
      store(dir, batch(later));
      deepEqual(stops(refresh()), [second]);
      deepEqual(stops(inbox(dir)), [second]);
      updateInbox('read', { ids: [second.id] }, dir, refresh);
      const expected = [{ ...second, unread: false }];
      deepEqual(stops(refresh()), expected);
      deepEqual(stops(inbox(dir)), expected);
    });

    for (const result of [passed, failed]) {
      test('standalone work receipt survives outcome enrichment ' + [status, op, result].join(' '), (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t);
        delete issue.ci;
        issue.status = status;
        const event = { ...local, status, time: wholeStart };
        report.events.push(event);
        expectChecks(save, []);
        const stops = workStops(status);
        const [original] = stops(inbox(dir));
        markCheck(dir, original, op);
        const prior = { ...original, unread: false };
        const older = structuredClone(report);
        event.result = result;
        const [check] = save();
        deepEqual([check.text, check.unread], [result, true]);
        const refresh = historyReader(dir);
        const verify = () => {
          deepEqual(stops(refresh()), [prior]);
          deepEqual(stops(inbox(dir)), [prior]);
        };
        verify();
        store(dir, older, true);
        expectChecks(save, [check]);
        verify();
        markCheck(dir, check, 'read');
        expectChecks(archive, [{ ...check, unread: false }]);
        verify();
        report.events.push({ ...local, round: 2, time: minute(1) },
          { ...event, round: 2, time: minute(2) });
        save();
        const [current, ...previous] = stops(refresh());
        deepEqual(previous, [prior]);
        notEqual(current.id, prior.id);
        equal(current.unread, true);
        deepEqual(stops(inbox(dir)), [current, prior]);
      });
    }

    test('whole-second work ' + status + ' retains its ' + op + ' receipt through resume and completion', (t) => {
      const dir = isolated(t);
      const report = batch();
      const issue = { ...item(), status };
      report.items.push(issue);
      const interruption = { number: 1, stage: issue.stage, status, time: wholeStart };
      // Recreate the summary-only stop seen before whole seconds were imported.
      if (op === 'read-all') report.events.push(interruption);
      store(dir, report);
      const refresh = historyReader(dir);
      const initial = refresh();
      const stops = workStops(status);
      const [first] = stops(initial);
      updateInbox(op, op === 'read' ? { ids: [first.id] } : { version: initial.version }, dir, refresh);
      if (op === 'read') report.events.push(interruption);
      const expected = [{ ...first, time: interruption.time, unread: false }];
      const verify = () => {
        store(dir, report);
        deepEqual(stops(refresh()), expected);
        deepEqual(stops(inbox(dir)), expected);
      };
      verify();
      issue.status = 'running';
      verify();
      report.events.push({ ...interruption, status: 'running', time: minute(2, '.123') });
      verify();
      issue.status = status;
      report.events.push({ ...interruption, time: minute(3) });
      store(dir, report);
      const [second, ...prior] = stops(refresh());
      deepEqual(prior, expected);
      notEqual(second.id, first.id);
      equal(second.unread, true);
      expected.unshift(second);
      deepEqual(stops(inbox(dir)), expected);
      issue.status = 'running';
      verify();
      issue.status = 'reviewed';
      report.finished = later;
      verify();
      store(dir, report, true);
      store(dir, batch(later));
      deepEqual(stops(refresh()), expected);
      deepEqual(stops(inbox(dir)), expected);
    });
  }
}

for (const status of ['stopped', 'blocked']) {
  for (const op of readModes) {
    for (const stage of [null, 'triage', 'implement']) {
      test('pause replaced by ' + [status, op, stage].join(' '), (t) => {
        const dir = isolated(t);
        const report = batch();
        const issue = { ...item(), status: 'paused' };
        report.items.push(issue);
        if (stage) {
          issue.stage = stage;
          report.events.push({ number: 1, stage, time: start, status: issue.status });
        }
        store(dir, report);
        const history = historyReader(dir);
        const initial = history();
        const [pause] = workStops('paused')(initial);
        markCheck(dir, pause, op);
        const page = inboxPage(history()).messages;
        const ids = page.filter((row) => op !== 'read' || row.text === pause.text).map((row) => row.id);
        store(dir, report, true);
        issue.status = status;
        if (stage) report.events[0].status = status;
        store(dir, report);
        throws(() => updateInbox('read', { ids }, dir, history), /Unknown message/);
        throws(() => updateInbox('read', { ids: [pause.id] }, dir), /Unknown message/);
        const current = workStops(status)(history());
        equal(current.length, 1);
        equal(current[0].unread, true);
        deepEqual(workStops(status)(inbox(dir)), current);
        if (op === 'read') {
          const legacy = join(dir, 'read-' + pause.id);
          writeFileSync(legacy, 'true');
          deepEqual(workStops(status)(history()), current);
          rmSync(legacy);
        }
        store(dir, report, true);
        store(dir, batch(later));
        throws(() => updateInbox('read', { ids }, dir), /Unknown message/);
        throws(() => updateInbox('read', { ids: [pause.id] }, dir), /Unknown message/);
        deepEqual(workStops(status)(inbox(dir)), current);
      });
    }
  }

  test('a status-only ' + status + ' stays independent of a read whole-second pause', (t) => {
    const dir = isolated(t);
    const report = batch();
    const issue = { ...item(), status: 'paused' };
    report.items.push(issue);
    report.events.push({ number: 1, stage: issue.stage, status: 'paused', time: minute(1) });
    store(dir, report);
    const refresh = historyReader(dir);
    const stops = (box) => box.messages.filter((message) => message.text.startsWith('Work '));
    const [pause] = stops(refresh());
    equal(pause.text, 'Work paused');
    updateInbox('read', { ids: [pause.id] }, dir, refresh);

    issue.status = status;
    store(dir, report);
    const [current, ...prior] = stops(refresh());
    deepEqual(prior, [{ ...pause, unread: false }]);
    equal(current.text, 'Work ' + status);
    notEqual(current.id, pause.id);
    equal(current.unread, true);
    deepEqual(stops(inbox(dir)), [current, ...prior]);
    updateInbox('read', { ids: [current.id] }, dir, refresh);
    const expected = [{ ...current, unread: false }, ...prior];
    deepEqual(stops(refresh()), expected);
    deepEqual(stops(inbox(dir)), expected);
    store(dir, report, true);
    store(dir, batch(later));
    deepEqual(stops(refresh()), expected);
    deepEqual(stops(inbox(dir)), expected);
  });
}

test('a new checkpoint between pages cannot shift the read window', () => {
  const entries = Array.from({ length: 241 }, (_, n) => ({ id: String(n), unread: true }));
  const first = inboxPage({ messages: entries });
  equal(first.messages.length, 200);
  equal(first.unread, entries.length);
  const second = inboxPage({ messages: [{ id: 'fresh' }, ...entries] }, first.more);
  deepEqual([...first.messages, ...second.messages], entries);
  equal(second.more, undefined);
  throws(() => inboxPage({ messages: entries }, 'missing'));
});

test('unsupported and disabled alert delivery preserves generic run records', (t) => {
  const dir = isolated(t);
  const report = batch();
  updateInbox('alerts', { enabled: true }, dir);
  const saved = localSave(report, (r) => store(dir, r), dir);
  report.finished = later;
  saved();
  equal(inbox(dir).messages.length, 1);
  equal(inbox(dir).alerts, true);
  updateInbox('alerts', { enabled: false }, dir);
  equal(inbox(dir).alerts, false);
  throws(() => updateInbox('alerts', { enabled: 'yes' }, dir));
});

test('short reports stay private in Inbox and Activity, including plain text and credential-shaped fields', async (t) => {
  const dir = isolated(t);
  const report = batch();
  const gh = new LocalQueue(undefined, dir);
  const current = { ...item(), title: 'Check ' + fictionalToken };
  report.items.push(current);
  const expected = [
    ['Astra', 'READY', 'Ready for implementation'],
    ['Sol', 'IMPLEMENTED', 'Implementation report'],
    ['Sol', 'FIXES', 'Revision report'],
    ['Astra', 'REQUEST_CHANGES', 'Review findings'],
    ['Astra', 'APPROVE', 'Review passed'],
  ];
  for (const [actor, kind] of expected) {
    await gh.handoff(current, actor, kind, 'Private sample prose.');
    await gh.handoff(current, actor, kind, fictionalToken);
  }
  await gh.handoff(current, 'Astra', 'NEEDS_CLARIFICATION', 'Use ' + fictionalToken + '?');
  store(dir, report);
  const box = inbox(dir);
  const activity = publicReport(report).items[0];
  equal(activity.title, 'Local issue');
  equal(activity.reports.length, expected.length * 2 + 1);
  for (const [actor, kind, text] of expected) {
    const messages = box.messages.filter((m) => m.kind === kind && m.actor === actor);
    deepEqual(messages.map((m) => m.text), [text, text]);
    equal(activity.reports.filter((r) => r.title === text).length, 2);
  }
  equal(box.messages.find((m) => m.kind === 'NEEDS_CLARIFICATION').text, 'Clarification requested');
  for (const view of [box, activity]) {
    ok(!JSON.stringify(view).includes('Private sample prose'));
    ok(!JSON.stringify(view).includes(fictionalToken));
  }
});

test('credential-shaped names cannot reach the injected sender through new or stored preferences', (t) => {
  const dir = isolated(t);
  const report = batch();
  report.items.push({ ...item(), title: fictionalToken });
  const sent = [];
  const save = localSave(report, (snapshot) => store(dir, snapshot), dir, (body, title) => sent.push({ body, title }));
  updateInbox('alerts', { enabled: true, displayName: 'Cedar' }, dir);
  throws(() => updateInbox('alerts', { displayName: fictionalToken }, dir));
  report.events.push({ time: start, number: 1, status: 'blocked' });
  save();
  deepEqual(sent, [{ body: 'Work stopped', title: 'Automation · Cedar' }]);
  writeFileSync(join(dir, 'alerts-' + fingerprint + '.json'), JSON.stringify({ enabled: true, name: fictionalToken }));
  equal(inbox(dir).displayName, '');
  equal(inbox(dir).alerts, false);
  report.finished = later;
  save();
  equal(sent.length, 1);
  ok(inbox(dir).messages.some((m) => m.time === later));
});

test('profile labels preserve boolean settings, opt-in and private event delivery across restart', (t) => {
  const dir = isolated(t);
  const other = isolated(t);
  const report = batch();
  report.items.push(item());
  const sent = [];
  const persist = (snapshot) => store(dir, snapshot);
  const capture = (body, title) => {
    sent.push({ body, title });
    return Promise.reject(Error('Fixture denial'));
  };
  const save = localSave(report, persist, dir, capture);
  for (const displayName of [null, 0, 'x'.repeat(29), 'Two  Spaces', '../outside', 'A\nB', '-e', 'API key', ...credentials])
    throws(() => updateInbox('alerts', { enabled: true, displayName }, dir));
  updateInbox('alerts', { enabled: true }, dir);
  equal(inbox(dir).displayName, '');
  updateInbox('alerts', { displayName: 'Cedar 7' }, dir);
  equal(inbox(dir).alerts, true);
  updateInbox('alerts', { enabled: false, displayName: 'Birch' }, other);
  equal(inbox(other).displayName, 'Birch');
  equal(inbox(dir).displayName, 'Cedar 7');
  report.events.push({ time: start, number: 1, status: 'blocked' });
  save();
  equal(sent.length, 1);
  ok(sent[0].title.endsWith('Cedar 7'));
  ok(!JSON.stringify(sent).includes(task.title));
  const restart = localSave(report, persist, dir, capture);
  restart();
  equal(sent.length, 1);
  updateInbox('alerts', { enabled: false }, dir);
  equal(inbox(dir).displayName, 'Cedar 7');
  report.events.push({ time: later, number: 1, status: 'blocked' });
  restart();
  updateInbox('alerts', { enabled: true, displayName: '' }, dir);
  restart();
  equal(sent.length, 1);
  report.finished = later;
  restart();
  equal(sent.length, 2);
  ok(sent[1].title.endsWith('Port ' + settings.port));
  equal(inbox(dir).displayName, '');
});

test('an overlapping label change cannot restore alerts', (t) => {
  const dir = isolated(t);
  updateInbox('alerts', { enabled: true }, dir);
  // Finish the other writer after the label writer begins validation.
  updateInbox('alerts', {
    get displayName() {
      updateInbox('alerts', { enabled: false }, dir);
      return 'Pine';
    },
  }, dir);
  equal(inbox(dir).displayName, 'Pine');
  equal(inbox(dir).alerts, false);
  const report = batch();
  const sent = [];
  const save = localSave(report, () => {}, dir, (body) => sent.push(body));
  report.finished = later;
  save();
  deepEqual(sent, []);
});

test('receipts require an intact, single-link record after refresh and restart', (t) => {
  const dir = isolated(t);
  const report = batch();
  report.items = [item()];
  store(dir, report);
  const history = historyReader(dir);
  const id = history().messages[0].id;
  const path = join(dir, 'read-' + id);
  const other = join(dir, 'other');
  const mark = () => updateInbox('read', { ids: [id] }, dir, history);
  mkdirSync(path);
  const before = readdirSync(dir).sort();
  throws(mark, { syscall: 'rename' });
  deepEqual(readdirSync(dir).sort(), before);
  equal(history().unread, 1);
  equal(history().messages[0].unread, true);
  equal(inbox(dir).unread, 1);
  rmSync(path, { recursive: true });
  mark();
  equal(history().unread, 0);
  equal(inbox(dir).unread, 0);
  equal(readFileSync(path, 'utf8'), 'true');
  linkSync(path, other);
  equal(history().unread, 1);
  rmSync(path);
  symlinkSync(other, path);
  equal(history().unread, 1);
  equal(inbox(dir).unread, 1);
  rmSync(path);
  writeFileSync(path, 'null');
  equal(history().unread, 1);
  mark();
  equal(history().unread, 0);
  equal(inbox(dir).unread, 0);
});

test('all-page read rejects stale and foreign snapshots and retries only remaining IDs', (t) => {
  const dir = isolated(t);
  const history = historyReader(dir);
  const report = batch();
  report.items = Array.from({ length: 206 }, (_, i) => ({ ...item(), number: i + 1 }));
  store(dir, report);
  const all = (version) => updateInbox('read-all', { version }, dir, history);
  const old = history();
  ok(inboxPage(old).more);
  throws(() => all(historyReader(isolated(t))().version));
  report.items.push({ ...item(), number: 207 });
  store(dir, report);
  throws(() => all(old.version));
  const current = history();
  equal(current.unread, 207);
  // An obstruction after selection simulates a failure between atomic receipts.
  const path = join(dir, 'read-' + current.messages[1].id);
  throws(() => updateInbox('read-all', { version: current.version }, dir, () => {
    mkdirSync(path);
    return current;
  }));
  equal(history().unread, 206);
  equal(history().messages[0].unread, false);
  equal(history().messages[1].unread, true);
  equal(inbox(dir).unread, 206);
  throws(() => all(history().version));
  ok(!readdirSync(dir).some((name) => name.startsWith('read-') && name.includes('.')));
  equal(history().unread, 206);
  rmSync(path, { recursive: true });
  equal(history().unread, 206);
  all(history().version);
  equal(inbox(dir).unread, 0);
  const archive = batch(later);
  archive.items = [item()];
  store(dir, archive, true);
  equal(history().unread, 1);
  throws(() => all(current.version));
  equal(history().unread, 1);
});

test('run projections distinguish outcomes and require two valid same-window account observations', (t) => {
  const dir = isolated(t);
  const report = batch();
  const at = Date.parse(start);
  const reset = Date.parse(later) / 1000 + 3600;
  report.finished = later;
  report.stop = 'Private error /tmp/fixture';
  const summary = () => {
    store(dir, report);
    return inbox(dir).messages.find((message) => message.issues);
  };
  assert.match(summary().text, /^No issues attempted/);
  for (const [status, expected] of [
    ['reviewed', /reviewed locally/i], ['human-review', /review/i],
    ['blocked', /^Blocked/], ['paused', /^Paused/], ['stopped', /^Stopped/],
    ['needs-input', /needs input/i], ['unknown', /partial/i],
  ]) {
    report.items = [{ ...item(), status }];
    const result = summary();
    assert.match(result.text, expected);
    equal(result.issues[0].number, 1);
    equal(result.allowance, undefined);
    ok(!JSON.stringify(result).includes('/tmp/'));
  }
  report.items = [{ ...item(), status: 'reviewed' }, { ...item(), number: 2, status: 'blocked' }];
  assert.match(summary().text, /^Mixed results/);
  equal(summary().elapsed, Date.parse(later) - at);
  report.initialPercent = 86;
  report.remainingPercent = 84.75;
  equal(summary().allowance, undefined);
  report.firstAllowance = { left: 86, reset, at };
  const last = { left: 84.75, reset, at: at + 10000 };
  report.lastAllowance = last;
  equal(summary().allowance, 1.25);
  const label = summary();
  ok(!JSON.stringify(label).includes(String(reset)));
  equal(label.issues.length, 2);
  for (const bad of [{ reset: reset + 60 }, { at }, { left: 500 }, { reset: null }, { at: -1 }]) {
    report.lastAllowance = { ...last, ...bad };
    equal(summary().allowance, undefined);
  }
  report.suspended = 'paused';
  delete report.finished;
  assert.match(summary().text, /^Paused/);
  equal(summary().elapsed, undefined);
  for (const reason of ['Private error /tmp/fixture', 'Stop requested\nprivate', { message: 'private' }]) {
    report.stop = reason;
    const checkpoint = summary();
    equal(checkpoint.condition, 'Unavailable');
    assert.doesNotMatch(JSON.stringify(checkpoint), /private|fixture/i);
  }
});

test('handoffs show only checks for their saved revision, including failed work before a fix', async (t) => {
  const dir = isolated(t);
  const report = batch();
  const gh = new LocalQueue(undefined, dir);
  const first = 'a'.repeat(40);
  const second = headB;
  const current = { ...item(), head: first };
  report.items.push(current);
  const sensitive = 'Private details\n\n/tmp/fictional.log\nBearer fictional-value';
  await gh.handoff(current, 'Sol', 'IMPLEMENTED', sensitive);
  current.head = second;
  await gh.handoff(current, 'Sol', 'FIXES', sensitive);
  await gh.handoff(current, 'Astra', 'REQUEST_CHANGES', sensitive);
  const check = { number: 1, stage: 'local', status: 'running' };
  report.events.push(
    { ...check, time: start, head: first, result: 'Playwright failed' },
    { ...check, time: later, head: second, result: passed },
  );
  const inspect = () => {
    store(dir, report);
    const { messages } = inbox(dir);
    assert.doesNotMatch(JSON.stringify(messages), /Private details|fictional-value|\/tmp\/|fixture\.log/);
    return Object.fromEntries(messages.filter((m) => m.kind).map((m) => [m.kind, m]));
  };
  const shown = inspect();
  equal(shown.IMPLEMENTED.revision, first);
  equal(shown.IMPLEMENTED.evidence, 'Playwright failed');
  for (const kind of ['FIXES', 'REQUEST_CHANGES']) {
    equal(shown[kind].revision, second);
    equal(shown[kind].evidence, passed);
  }
  equal(shown.REQUEST_CHANGES.totals, 'Checks in this run for this issue · 1 passed · 1 failed');
  equal(shown.IMPLEMENTED.totals, undefined);
  delete report.events[0].head;
  delete report.events[1].head;
  const archived = inspect();
  equal(archived.IMPLEMENTED.evidence, undefined);
  equal(archived.REQUEST_CHANGES.evidence, undefined);
  current.ci = { head: second, state: 'passed' };
  equal(inspect().FIXES.evidence, passed);
  current.ci.head = first;
  equal(inspect().FIXES.evidence, undefined);
  current.handoffs[0].head = '/tmp/fictional.log';
  report.events[0].head = current.handoffs[0].head;
  const invalid = inspect();
  equal(invalid.IMPLEMENTED.revision, undefined);
  equal(invalid.IMPLEMENTED.evidence, undefined);
});

test('a prior check failure stays on its revision when a later update is blocked', async (t) => {
  const dir = isolated(t);
  const report = batch();
  const gh = new LocalQueue(undefined, dir);
  const first = 'a'.repeat(40);
  const second = headB;
  const current = { ...item(), head: first, status: 'blocked', stage: 'local', ci: { head: first, state: 'failed' } };
  report.items.push(current);
  await gh.handoff(current, 'Sol', 'IMPLEMENTED', 'Updated the sample index.');
  report.events.push({
    number: 1, time: start, stage: 'local', status: 'running', head: first, result: 'Playwright failed',
  });
  const messages = () => {
    store(dir, report);
    return inbox(dir).messages;
  };
  const guidance = () => messages().find((m) => m.text === 'Work blocked').detail;
  equal(guidance(), 'Playwright failed. Inspect the private check report.');
  current.head = second;
  equal(guidance(), 'Inspect the private checkpoint before retrying.');
  await gh.handoff(current, 'Sol', 'FIXES', 'Revised the sample index.');
  current.stage = 'update';
  current.reason = '/tmp/fictional-update.log';
  await gh.handoff(current, 'Coordinator', 'BLOCKED', current.reason);
  report.events.push(
    { number: 1, time: later, stage: 'update', status: 'running' },
    { number: 1, time: later, stage: 'update', status: 'blocked' },
  );
  const shown = messages();
  assert.doesNotMatch(JSON.stringify(shown), /fictional-update/);
  equal(shown.find((m) => m.kind === 'IMPLEMENTED').evidence, 'Playwright failed');
  equal(shown.find((m) => m.kind === 'CHECK').revision, first);
  equal(shown.find((m) => m.kind === 'FIXES').evidence, undefined);
  equal(shown.find((m) => m.kind === 'BLOCKED').detail, 'Inspect the private checkpoint before retrying.');
  equal(guidance(), 'Inspect the private checkpoint before retrying.');
  current.handoffs.at(-1).time = later;
  store(dir, report, true);
  current.stage = 'review';
  current.ci.head = second;
  equal(guidance(), 'Review interrupted. Inspect the private findings.');
  const refresh = historyReader(dir);
  const notices = (box) => box.messages.filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED');
  const pending = notices(refresh());
  const neutral = 'Inspect the private checkpoint before retrying.';
  deepEqual(pending.map((m) => [m.text, m.detail, m.unread]), [
    ['Work blocked', 'Review interrupted. Inspect the private findings.', true],
    ['Blocked', neutral, true],
    ['Work blocked', neutral, true],
  ]);
  equal(new Set(pending.map((m) => m.id)).size, 3);
  const [review, handoff, update] = pending;
  updateInbox('read', { ids: [update.id] }, dir, refresh);
  deepEqual(notices(refresh()), [review, handoff, { ...update, unread: false }]);
  updateInbox('read', { ids: [review.id] }, dir, refresh);
  const read = [{ ...review, unread: false }, handoff, { ...update, unread: false }];
  deepEqual(notices(refresh()), read);
  deepEqual(notices(inbox(dir)), read);
  report.events.push(
    { number: 1, time: '2026-01-10T11:05:00Z', stage: 'review', status: 'running', head: second },
    { number: 1, time: '2026-01-10T11:06:00Z', stage: 'review', status: 'blocked' },
  );
  current.handoffs.at(-1).time = later;
  store(dir, report, true);
  const guidanceByTime = messages().filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED');
  deepEqual(guidanceByTime.map((m) => [m.text, m.detail]), [
    ['Work blocked', 'Review interrupted. Inspect the private findings.'],
    ['Blocked', 'Inspect the private checkpoint before retrying.'],
    ['Work blocked', 'Inspect the private checkpoint before retrying.'],
  ]);
  deepEqual(inbox(dir).messages.filter((m) => m.text === 'Work blocked' || m.kind === 'BLOCKED'), guidanceByTime);
  deepEqual(guidanceByTime.map((m) => m.unread), [true, true, false]);
});

for (const field of ['head', 'round', 'reviewRound', 'testFix']) {
  test('a conflicting ' + field + ' separates a past review block from the current status', (t) => {
    const dir = isolated(t);
    const report = batch();
    const current = { ...item(), status: 'blocked', stage: 'review', head: 'a'.repeat(40),
      round: 2, reviewRound: 2, testFix: 0 };
    report.items.push(current);
    const attempt = { number: 1, stage: 'review', status: 'running', time: start, [field]: current[field] };
    const stop = { ...attempt, time: later, status: 'blocked' };
    report.events.push(attempt, stop);
    store(dir, report, true);
    const blocks = () => inbox(dir).messages.filter((m) => m.text === 'Work blocked');
    const [original] = blocks();
    equal(original.detail, 'Review interrupted. Inspect the private findings.');
    readOne(dir, original);
    current[field] = field === 'head' ? headB : current[field] + 1;
    store(dir, report);
    const [summary, ...previous] = blocks();
    deepEqual(previous, [{ ...original, detail: 'Inspect the private checkpoint before retrying.', unread: false }]);
    notEqual(summary.id, original.id);
    equal(summary.detail, original.detail);
    equal(summary.unread, true);
    // Only the running event identifies the old attempt in sparse histories.
    delete stop[field];
    const changed = current[field];
    current[field] = attempt[field];
    store(dir, report, true);
    store(dir, report);
    deepEqual(blocks(), [{ ...original, unread: false }]);
    current[field] = changed;
    store(dir, report);
    const refresh = historyReader(dir);
    const refreshed = () => refresh().messages.filter((m) => m.text === 'Work blocked');
    deepEqual(refreshed(), [summary, ...previous]);
    deepEqual(blocks(), [summary, ...previous]);
    readOne(dir, summary);
    deepEqual(refreshed(), [{ ...summary, unread: false }, ...previous]);
    deepEqual(blocks(), [{ ...summary, unread: false }, ...previous]);
  });
}

test('actors, compact check evidence and complex private reports remain separately projected', async (t) => {
  const dir = isolated(t);
  const report = batch();
  const current = item();
  const gh = new LocalQueue(undefined, dir);
  report.items.push(current);
  report.events.push({ number: 1, time: start, stage: 'local', status: 'running', result: passed });
  await gh.handoff(current, 'Sol', 'IMPLEMENTED', 'Improved local navigation.');
  await gh.handoff(current, 'Astra', 'REQUEST_CHANGES', 'Private details\n\n/tmp/fixture.log');
  store(dir, report);
  const box = inbox(dir);
  const implementation = box.messages.find((m) => m.actor === 'Sol');
  const review = box.messages.find((m) => m.actor === 'Astra');
  equal(implementation.text, 'Implementation report');
  ok(!JSON.stringify(box).includes('Improved local navigation'));
  equal(review.text, 'Review findings');
  assert.match(review.evidence, /1 passed/);
  ok(box.messages.some((m) => m.actor === 'Coordinator'));
  ok(!JSON.stringify(box).includes('Private details'));
  ok(!JSON.stringify(box).includes('/tmp/'));
});

for (const status of interruptions) {
  for (const [advance, readNew] of combinations([false, true], [true, false])) {
    test('first result on interruption ' + [status, advance, readNew].join(' '), (t) => {
      const { issue, report, local, archive, save, dir } = historyCase(t);
      const [a] = archive();
      if (!readNew) readOne(dir, a);
      const b = issue.head = issue.ci.head = headB;
      report.events.push({ ...local, head: b, time: wholeStart });
      const [summary] = save();
      if (readNew) readOne(dir, summary);
      const pause = { ...local, head: undefined, status, time: later, result: failed };
      if (advance) Object.assign(pause, { round: 2, testFix: 1 });
      report.events.push(pause);
      const expected = [[summary.id, b, !readNew], [a.id, a.revision, readNew]];
      const identity = (m) => [m.id, m.revision, m.unread];
      deepEqual(save().map(identity), expected);
      issue.stage = 'fix';
      delete issue.ci;
      report.events.push({ ...local, stage: 'fix', head: undefined, time: '2026-01-10T11:01:00Z' });
      deepEqual(save().map(identity), expected);
      issue.head = headC;
      issue.stage = 'local';
      issue.ci = { state: 'passed', head: issue.head };
      report.events.push({ ...local, round: 3, time: '2026-01-10T11:02:00Z', head: issue.head,
        result: passed });
      const [retry, ...previous] = save();
      deepEqual(previous.map(identity), expected);
      equal(retry.unread, true);
      ok(!previous.some((m) => m.id === retry.id));
    });
  }
}

for (const state of ['passed', 'failed']) {
  const result = state === 'passed' ? passed : failed;
  for (const [stage, op] of combinations(['fix', 'update'], readModes)) {
    test('summary before restoration ' + [state, stage, op].join(' '), (t) => {
      const { issue, local, report, archive, save, dir } = historyCase(t, state);
      const check = { ...local, head: undefined, time: wholeStart };
      report.events.push(check);
      const [summary] = archive();
      const history = historyReader(dir);
      const { version } = history();
      inboxAction(op, op === 'read' ? { version, ids: [summary.id] } : { version }, dir, history);
      check.result = result;
      const [original] = save();
      deepEqual(original, { ...summary, text: result, kind: 'CHECK', unread: false });
      report.events.push({ ...local, stage, time: minute(3) });
      delete issue.ci;
      expectChecks(save, [original]);
      issue.head = headB;
      issue.ci = { head: issue.head, state };
      report.events.push({ ...local, round: 2, time: later, head: issue.head, result });
      const [retry, ...prior] = save();
      deepEqual(prior, [original]);
      notEqual(retry.id, original.id);
      deepEqual([retry.revision, retry.unread], [issue.head, true]);
    });
  }
  test('reject mismatched summary ' + state, (t) => {
    const { issue, local, report, archive, save, dir } = historyCase(t, state);
    const event = { ...local, head: undefined, time: wholeStart };
    report.events.push(event);
    const [summary] = archive();
    readOne(dir, summary);
    delete issue.ci;
    const opposite = state === 'failed' ? passed : failed;
    for (const change of [{ time: wholeEnd }, { result: opposite },
      { round: 0 }, { testFix: undefined }, { reviewRound: 0 }]) {
      report.events[0] = { ...event, result, ...change };
      const [current] = save();
      deepEqual([current.revision, current.unread], [undefined, true]);
    }
    report.events.splice(0, 1, { ...event, stage: 'claim', time: start }, { ...event, result });
    const [moved] = save();
    deepEqual([moved.revision, moved.unread], [undefined, true]);
  });
}

for (const status of interruptions) {
  for (const op of readModes) {
    test('whole-second start keeps its ID across a later advanced ' + status + ' after ' + op, (t) => {
      const { local, report, save, archive, dir } = historyCase(t);
      const result = failed;
      const running = { ...local, time: wholeStart, result };
      report.events.push(running);
      const [original] = save();
      markCheck(dir, original, op);
      const expected = [{ ...original, unread: false }];
      const copy = { ...local, status, time: later, round: 2, testFix: 1 };
      report.events.push(copy);
      expectChecks(save, expected);
      copy.result = result;
      expectChecks(save, expected);
      report.events.push({ ...copy, status: 'running', time: '2026-01-10T11:01:00.123Z' });
      expectChecks(save, expected);
      expectChecks(archive, expected);
      deepEqual(activityResults(report), [result, undefined, undefined]);
    });
  }

  test('individual receipt on an advanced ' + status + ' survives late archive import only for the same failure', (t) => {
    const { issue, local, report, save, dir } = historyCase(t);
    const result = failed;
    const copy = { ...local, status, time: later, result, round: 2, testFix: 1 };
    report.events.push(copy);
    const older = structuredClone(report);
    const [original] = save();
    equal(original.revision, issue.head);
    markCheck(dir, original, 'read');

    const running = { ...local, time: wholeStart, result };
    report.events.unshift(running);
    const restored = { ...original, time: running.time, unread: false };
    expectChecks(save, [restored]);
    store(dir, older, true);
    expectChecks(save, [restored]);
    running.result = 'Playwright failed';
    copy.result = running.result;
    const replacement = { ...restored, text: running.result, unread: true };
    expectChecks(save, [replacement]);
    markCheck(dir, replacement, 'read');
    expectChecks(save, [{ ...replacement, unread: false }]);
  });

  test('bulk receipt follows only the restored start with a matching ' + status + ' copy', (t) => {
    const { local, report, save, archive, dir } = historyCase(t);
    const result = failed;
    const copy = { ...local, status, time: later, result, round: 2, testFix: 1 };
    report.events.push(copy);
    const [original] = archive();
    markCheck(dir, original, 'read-all');

    const running = { ...local, time: wholeStart, result };
    report.events.unshift(running);
    const expected = [{ ...original, time: running.time, unread: false }];
    expectChecks(save, expected);
    for (const change of [{ time: start }, { result: undefined }, { result: 'Playwright failed' }]) {
      report.events[1] = { ...copy, ...change };
      expectChecks(save, [{ ...expected[0], unread: true }]);
      deepEqual(activityResults(report), [result, undefined]);
    }
    report.events[1] = copy;
    expectChecks(save, expected);
    expectChecks(archive, expected);
  });
}

for (const [status, advanced] of combinations(interruptions, [false, true])) {
  for (const [precision, recordedStart] of combinations(['seconds', 'milliseconds'], [false, true])) {
    const scenario = [status, advanced ? 'advanced' : 'unchanged', precision, recordedStart ? 'copied' : 'first result'];
    for (const [order, op] of combinations(['archive', 'checkpoint'], readModes)) {
      test('restore start before a read interruption ' + [...scenario, order, op].join(' '), (t) =>
        verifyRestoredStart(t, { status, advanced, precision, recordedStart, order, op }));
      for (const pickup of [false, true]) {
        test('restore millisecond start before interruption ' + [...scenario, order, op, pickup].join(' '), (t) =>
          verifyRestoredStart(t, { status, advanced, precision, recordedStart, order, op, pickup, precise: true }));
      }
      test('restore whole-second start after pickup ' + [...scenario, order, op].join(' '), (t) =>
        verifyRestoredStart(t, { status, advanced, precision, recordedStart, order, op, pickup: true }));
    }
  }
}

function verifyRestoredStart(t, { status, advanced, precision, recordedStart, order, op, pickup, precise }) {
  const { issue, local, report, save, archive, dir } = historyCase(t);
  const result = failed;
  const time = precision === 'seconds' ? wholeEnd : later;
  if (!recordedStart) delete local.head;
  const interruption = { ...local, status, time, result };
  if (advanced) Object.assign(interruption, { round: 2, testFix: 1 });
  const offset = pickup ? 1 : 0;
  if (pickup) report.events.push({ ...local, stage: 'claim', time: op === 'read' ? start : wholeStart });
  report.events.push(interruption);
  const older = structuredClone(report);
  const [original] = order === 'archive' ? archive() : save();
  deepEqual([original.revision, original.text, original.unread], [issue.head, result, true]);
  markCheck(dir, original, op);

  const running = { ...local, time: precise ? start : wholeStart };
  if (recordedStart) running.result = result;
  report.events.splice(offset, 0, running);
  const restored = { ...original, time: recordedStart ? running.time : time, unread: false };
  expectChecks(save, [restored]);
  const checkIds = () => {
    const box = inbox(dir);
    equal(box.positions.size, box.messages.length);
  };
  checkIds();
  if (order === 'checkpoint') {
    // A new receipt must distinguish failure categories on its own.
    interruption.result = 'Playwright failed';
    if (recordedStart) running.result = interruption.result;
    deepEqual(save().map((row) => [row.text, row.unread]), [[interruption.result, true]]);
    store(dir, older, true);
    deepEqual(save().map((row) => [row.text, row.unread]), [[interruption.result, true]]);
    interruption.result = result;
    if (recordedStart) running.result = result;
  }
  expectChecks(save, [restored]);
  checkIds();
  const activity = recordedStart ? [result, undefined] : [undefined, result];
  if (pickup) activity.unshift(undefined);
  deepEqual(activityResults(report), activity);

  // Contradictory interruption evidence cannot verify the old receipt.
  const otherPrecision = precision === 'seconds' ? later : wholeEnd;
  for (const change of [{ time: '2026-01-10T10:59:00Z' }, { time: otherPrecision }, { result: 'Playwright failed' }]) {
    const replacementEvent = { ...interruption, ...change };
    report.events[offset + 1] = replacementEvent;
    if (recordedStart) running.result = replacementEvent.result;
    const [replacement, ...others] = save();
    deepEqual(others, []);
    deepEqual([replacement.text, replacement.unread], [replacementEvent.result, true]);
    equal(replacement.revision, original.revision);
    deepEqual(publicReport(report).events.slice(offset).map((event) => event.result),
      recordedStart ? [replacement.text, undefined] : [undefined, replacement.text]);
    if (pickup) equal(publicReport(report).events[0].result, undefined);
    checkIds();
  }
  report.events[offset + 1] = interruption;
  if (recordedStart) running.result = result;
  expectChecks(save, [restored]);
  // For headless records only the interruption archive still identifies the revision.
  issue.head = issue.ci.head = headB;
  report.events.push({ ...local, stage: 'fix', time: '2026-01-10T11:01:00Z' },
    { ...local, head: issue.head, round: 3, testFix: 1, time: '2026-01-10T11:02:00Z', result });
  const [retry, ...prior] = save();
  deepEqual(prior, [restored]);
  notEqual(retry.id, restored.id);
  deepEqual([retry.revision, retry.text, retry.unread], [issue.head, result, true]);
  deepEqual(activityResults(report), [...activity, undefined, result]);
  // Restore the explicit revision before rotating away its only other source.
  if (!recordedStart) running.head = original.revision;
  expectChecks(archive, [retry, restored]);
  checkIds();
}

function markCheck(dir, row, op) {
  const refresh = historyReader(dir);
  const { version } = refresh();
  inboxAction(op, op === 'read' ? { ids: [row.id], version } : { version }, dir, refresh);
  equal(refresh().messages.find((m) => m.id === row.id).unread, false);
}

for (const displayed of [false, true]) {
  test('installed dashboard rejects a reassigned selection, displayed=' + displayed, async (t) => {
    const { issue, local, report, dir } = historyCase(t, 'passed');
    const older = structuredClone(report);
    issue.head = issue.ci.head = headB;
    report.events.push({ ...local, head: issue.head, time: wholeEnd, result: passed });
    store(dir, report);
    const gh = new FileQueue(undefined, dir);
    gh.issues = async () => [];
    const view = dashboard(gh, () => report);
    const rows = async () => (await view.status()).inbox.messages;
    const select = (messages) => messages
      .filter((m) => m.unread && (displayed || m.revision === issue.head))
      .map((m) => m.id);
    const ids = select(await rows());
    const legacy = select(inbox(dir).messages);
    equal(legacy.length, ids.length);
    assert.notDeepEqual(legacy, ids);
    ok(displayed ? ids.length > 1 : ids.length === 1);
    store(dir, older, true);
    await assert.rejects(view.action('read', { ids: legacy }), /Unknown message/);
    ok(inbox(dir).messages.every((row) => row.unread));
    await assert.rejects(view.action('read', { ids }), /Unknown message/);
    const fresh = await rows();
    ok(fresh.every((m) => m.unread));
    equal(fresh.filter((m) => m.revision).length, 2);
    await assert.rejects(view.action('read', { ids: legacy }), /Unknown message/);
    const restarted = dashboard(gh, () => report);
    await assert.rejects(restarted.action('read', { ids: legacy }), /Unknown message/);
    await assert.rejects(restarted.action('read', { ids: legacy }), /Unknown message/);
    ok(inbox(dir).messages.every((row) => row.unread));
    await assert.rejects(view.action('read', { ids }), /Unknown message/);
    await view.action('read', { ids: select(fresh) });
    deepEqual(inbox(dir).messages.filter((m) => m.revision && !m.unread).map((m) => m.revision),
      displayed ? [issue.head, local.head] : [issue.head]);
  });
}

test('a reassigned storage ID requires a fresh direct selection before either revision can be read', (t) => {
  const { issue, local, report, dir } = historyCase(t, 'passed');
  const older = structuredClone(report);
  issue.head = issue.ci.head = headB;
  report.events.push({ ...local, head: issue.head, time: wholeEnd, result: passed });
  store(dir, report);
  const history = historyReader(dir);
  const checks = () => history().messages.filter((row) => row.revision);
  const [original] = checks();
  const select = () => updateInbox('read', { ids: [original.id] }, dir, history);
  store(dir, older, true);
  throws(select, /Unknown message/);
  throws(select, /Unknown message/);
  ok(inbox(dir).messages.every((row) => row.unread));
  const [current, prior] = checks();
  equal(prior.id, original.id);
  deepEqual([current.revision, prior.revision], [issue.head, local.head]);
  // Equivalent atomic replacement changes the file identity alone.
  store(dir, report);
  select();
  deepEqual(checks(), [current, { ...prior, unread: false }]);
  deepEqual(inbox(dir).messages, history().messages);
});

function interruptedRetry(t, status, stage = 'fix', result = passed) {
  const fixture = historyCase(t, result === passed ? 'passed' : 'failed');
  const { local, report } = fixture;
  const failure = failed;
  report.events.push({ ...local, time: start, result: failure },
    { ...local, status, time: preciseMinute(1), result: failure },
    { ...local, stage, time: preciseMinute(2) },
    { ...local, round: 2, time: later, result });
  return fixture;
}

for (const status of interruptions) {
  for (const selected of [[], [0], [1], [2], [3], [1, 2], [0, 1, 2, 3]]) {
    test('installed stage and interruption positions survive upgrade ' + [status, ...selected].join(' '), (t) => {
      const { report, save, archive, dir } = interruptedRetry(t, status);
      const result = failed;
      // Seed the installed reader's plain, per-issue millisecond receipts.
      const ids = report.events.map((event, index) => {
        const key = [event.status === 'running' ? 'stage' : 'stop', index];
        return installedId(key);
      });
      for (const index of selected) writeFileSync(join(dir, 'read-' + ids[index]), 'true');
      const refresh = historyReader(dir);
      const verify = (checks) => {
        deepEqual(checks.map((row) => [row.text, row.unread]),
          [[passed, true], [result, true]]);
        const box = refresh();
        deepEqual(box.messages, inbox(dir).messages);
        equal(box.positions.size, 7);
        equal(box.messages.length, 7);
        const rows = box.messages.filter((row) => row.kind !== 'CHECK').reverse();
        deepEqual(rows.map((row) => row.text),
          ['Picked up', 'Running local checks', 'Work ' + status, 'Fixing findings', 'Running local checks']);
        equal(rows[0].unread, true);
        deepEqual(rows.slice(1).map((row) => [row.id, row.time, row.unread]),
          report.events.map((event, index) => [ids[index], event.time, !selected.includes(index)]));
      };
      verify(save());
      store(dir, report, true);
      verify(save());
      // The retry's projected check slot also appears in the archive.
      // Enriching the pause leaves all four physical positions intact.
      report.events[1].result = result;
      verify(save());
      deepEqual(activityResults(report),
        [result, undefined, undefined, passed]);
      verify(archive());
      if (selected.length) {
        // A late import can omit the start even though the installed
        // dashboard already displayed the full checkpoint.
        verify(save());
        store(dir, { ...report, events: report.events.slice(1) }, true);
        verify(save());
        verify(archive());
      }
    });
  }

  for (const [seconds, repeat] of [[true, false], [false, false], [true, true]]) {
    test('displayed stages survive a mixed precision restoration ' + [status, seconds, repeat].join(' '), (t) => {
      const { local, report, save, archive, dir } = historyCase(t, 'passed');
      const result = failed;
      const time = seconds ? minute(1) : minute(1, '.123');
      report.events.push({ ...local, status, time, result },
        { ...local, stage: 'fix', time: preciseMinute(2) },
        { ...local, round: 2, time: later, result: passed });
      const second = repeat && '2026-01-10T11:01:00.000Z';
      if (repeat) report.events.push({ ...report.events.at(-1), status, time: second });
      archive();
      const page = inboxPage(inbox(dir)).messages;
      updateInbox('read', { ids: page.filter((m) => m.time !== second).map((m) => m.id) }, dir);
      const prior = page.filter((row) => row.kind !== 'CHECK').map((row) => ({ ...row, unread: row.time === second }));
      deepEqual(prior.map((row) => row.text),
        [...(repeat ? ['Work ' + status] : []), 'Running local checks', 'Fixing findings', 'Work ' + status, 'Picked up']);
      const timeStarted = seconds ? start : wholeStart;
      report.events.unshift({ ...local, time: timeStarted, result });
      const verify = (checks) => {
        deepEqual(checks.map((row) => row.unread), [false, false]);
        const box = inbox(dir);
        equal(box.positions.size, repeat ? 8 : 7);
        equal(box.messages.length, box.positions.size);
        const stages = inboxPage(box).messages.filter((row) => row.kind !== 'CHECK');
        const restored = stages.find((row) => row.time === timeStarted && row.text === 'Running local checks');
        equal(restored.unread, true);
        deepEqual(stages, [...prior.slice(0, -1), restored, prior.at(-1)]);
      };
      verify(save());
      verify(archive());
      if (repeat) {
        markCheck(dir, workStops(status)(inbox(dir))[0], 'read');
        prior[0].unread = false;
        verify(save());
      }
    });
  }
}

for (const stage of ['fix', 'update']) {
  for (const [status, result] of combinations(interruptions, [passed, failed])) {
    test('whole-second interruption and boundary retain both attempts ' + [stage, status, result].join(' '), (t) => {
      const state = result === passed ? 'passed' : 'failed';
      const { local, report, save, archive, dir } = historyCase(t, state);
      report.events.push({ ...local, time: start, result },
        { ...local, status, time: minute(1), result },
        { ...local, stage, time: minute(2) },
        { ...local, round: 2, time: later, result });
      const rows = save();
      deepEqual(activityResults(report),
        [result, undefined, undefined, result]);
      deepEqual(rows.map((row) => [row.time, row.text, row.unread]),
        [[later, result, true], [start, result, true]]);
      notEqual(rows[0].id, rows[1].id);
      for (const index of [0, 1]) {
        markCheck(dir, rows[index], 'read');
        rows[index] = { ...rows[index], unread: false };
        expectChecks(save, rows);
        expectChecks(archive, rows);
        expectChecks(save, rows);
      }
    });

    test('whole-second boundary after a distinct retry ' + [stage, status, result].join(' '), (t) => {
      const state = result === passed ? 'passed' : 'failed';
      const { local, report, save, archive, dir } = historyCase(t, state);
      report.events.push({ ...local, time: start, result },
        { ...local, status, time: preciseMinute(1), result },
        { ...local, round: 2, time: preciseMinute(2), result },
        { ...local, stage, round: 2, time: minute(3) },
        { ...local, round: 3, time: later, result });
      const rows = save();
      deepEqual(activityResults(report),
        [result, undefined, result, undefined, result]);
      deepEqual(rows.map((row) => [row.time, row.text, row.unread]),
        [later, report.events[2].time, start].map((time) => [time, result, true]));
      equal(new Set(rows.map((row) => row.id)).size, 3);
      for (const index of [1, 0, 2]) {
        markCheck(dir, rows[index], 'read');
        rows[index] = { ...rows[index], unread: false };
        expectChecks(save, rows);
        expectChecks(archive, rows);
        expectChecks(save, rows);
      }
    });
  }
}

for (const displayed of [false, true]) {
  test('dashboard rejects reused stage and stop positions ' + displayed, async (t) => {
    const { report, save, dir } = interruptedRetry(t, 'paused');
    report.events.splice(2, 0, { ...report.events[1], status: 'stopped', time: '2026-01-10T10:01:30.000Z' });
    save();
    const gh = new FileQueue(undefined, dir);
    gh.issues = async () => [];
    const view = dashboard(gh, () => report);
    const original = inbox(dir).messages;
    await view.status();
    store(dir, { ...report, events: report.events.slice(1) }, true);
    for (const text of ['Fixing findings', 'Work paused']) {
      const id = original.find((row) => row.text === text).id;
      equal(inbox(dir).messages.find((row) => row.id === id).text,
        text === 'Work paused' ? 'Work stopped' : 'Running local checks');
      const ids = displayed ? [original.at(-1).id, id] : [id];
      for (const client of [view, view, dashboard(gh, () => report)]) {
        await assert.rejects(client.action('read', { ids }), /Unknown message/);
        ok(inbox(dir).messages.every((row) => row.unread));
      }
    }
  });
}

test('a displayed fix cannot mark the retry that takes its slot after a late import', (t) => {
  const { report, save, dir } = interruptedRetry(t, 'paused');
  save();
  const refresh = historyReader(dir);
  const fix = inboxPage(refresh()).messages.find((row) => row.text === 'Fixing findings');
  store(dir, { ...report, events: report.events.slice(1) }, true);
  const fresh = inboxPage(refresh()).messages;
  equal(fresh.length, 7);
  equal(fresh.some((row) => row.id === fix.id), false);
  throws(() => updateInbox('read', { ids: [fix.id] }, dir, refresh), /Unknown message/);
  ok(inbox(dir).messages.every((row) => row.unread));
  const current = fresh.find((row) => row.text === fix.text);
  updateInbox('read', { ids: [current.id] }, dir, refresh);
  deepEqual(inbox(dir).messages.filter((row) => !row.unread).map((row) => row.text), [fix.text]);
});

for (const status of interruptions) {
  for (const displayed of [false, true]) {
    for (const [stage, result] of combinations(['fix', 'update'], [passed, failed])) {
      test('reading the retry preserves physical stage receipts ' + [status, displayed, stage, result].join(' '), (t) => {
        const { report, save, archive, dir } = interruptedRetry(t, status, stage, result);
        save();
        const refresh = historyReader(dir);
        const page = () => inboxPage(refresh()).messages;
        const rows = page();
        const label = stage === 'fix' ? 'Fixing findings' : 'Updating from main';
        const fix = rows.find((row) => row.text === label);
        const retry = rows.find((row) => row.kind === 'CHECK' && row.time === later);
        equal(rows.length, 7);
        updateInbox('read', { ids: [fix.id] }, dir, refresh);
        const expected = rows.map((row) => ({ ...row, unread: row !== fix }));
        deepEqual(page(), expected);
        const ids = displayed ? page().filter((row) => row.unread).map((row) => row.id) : [retry.id];
        updateInbox('read', { ids }, dir, refresh);
        for (const row of expected) if (ids.includes(row.id)) row.unread = false;
        const verify = () => {
          deepEqual(page(), expected);
          deepEqual(inboxPage(inbox(dir)).messages, expected);
        };
        verify();
        store(dir, report, true);
        verify();
        archive();
        verify();

        const checks = save();
        equal(checks.length, 2);
        report.events.push({ ...report.events[3], status, time: '2026-01-10T11:01:00.000Z' });
        const verifyStop = (rows) => {
          deepEqual(rows, checks);
          deepEqual(activityResults(report),
            [report.events[0].result, undefined, undefined, result, undefined]);
          deepEqual([page()[0].text, page()[0].unread], ['Work ' + status, true]);
          deepEqual(page().slice(1), expected);
          deepEqual(page(), inboxPage(inbox(dir)).messages);
        };
        verifyStop(save());
        verifyStop(archive());
        verifyStop(save());
        const stageRow = expected.find((row) => row.time === later && row.text === 'Running local checks');
        notEqual(stageRow.id, retry.id);
        equal(stageRow.unread, !displayed);
        if (!displayed) {
          updateInbox('read', { ids: [stageRow.id] }, dir, refresh);
          stageRow.unread = false;
          verifyStop(save());
          verifyStop(archive());
        }
      });
    }

    test('late shorter archive after a full immediate retry read ' + [status, displayed].join(' '), (t) => {
      const { local, report, save, archive, dir } = historyCase(t);
      const result = failed;
      report.events.push({ ...local, time: start, result },
        { ...local, status, time: preciseMinute(1), result },
        { ...local, round: 2, time: later, result });
      const [retry, original] = save();
      const page = inboxPage(inbox(dir)).messages;
      const ids = page.filter((row) => displayed || (row.kind === 'CHECK' && row.time === later)).map((row) => row.id);
      equal(ids.length, displayed ? 6 : 1);
      updateInbox('read', { ids }, dir);
      const expected = page.map((row) => ({ ...row, unread: !ids.includes(row.id) }));
      const verify = (rows) => {
        deepEqual(rows, [{ ...retry, unread: false }, { ...original, unread: !displayed }]);
        const box = inbox(dir);
        deepEqual(inboxPage(box).messages, expected);
        equal(box.messages.length, 6);
        equal(box.positions.size, 6);
        equal(box.unread, displayed ? 0 : 5);
        deepEqual(activityResults(report), [result, undefined, result]);
      };
      verify(save());
      store(dir, { ...report, events: report.events.slice(1) }, true);
      verify(save());
      verify(archive());
    });
  }

  for (const slot of [3, 4]) {
    test('installed check stays with its physical retry ' + [status, slot].join(' '), (t) => {
      const { local, report, save, archive, dir } = historyCase(t);
      const result = failed;
      report.events.push({ ...local, time: start, result },
        { ...local, status, time: preciseMinute(1), result },
        { ...local, stage: 'fix', time: preciseMinute(2) },
        { ...local, round: 2, time: preciseMinute(3), result },
        { ...local, stage: 'fix', round: 2, time: minute(4) },
        { ...local, round: 3, time: later, result });
      const id = installedId(['check', slot]);
      writeFileSync(join(dir, 'read-' + id), 'true');
      const rows = save();
      equal(new Set(rows.map((row) => row.id)).size, 3);
      deepEqual(rows.map((row) => [row.time, row.unread]),
        [[later, slot !== 4], [report.events[3].time, slot !== 3], [start, true]]);
      equal(rows[4 - slot].id, id);
      expectChecks(archive, rows);
      for (const index of [slot - 3, 2]) {
        markCheck(dir, rows[index], 'read');
        rows[index] = { ...rows[index], unread: false };
        expectChecks(save, rows);
        expectChecks(archive, rows);
      }
    });
  }
}

for (const { status, installed } of interruptions.flatMap((status) =>
  [false, true].map((installed) => ({ status, installed })))) {
  test('reportSaver preserves the pending stage through ' + status + ' and resume, installed=' + installed, (t) => {
    const { issue, report, save, archive, dir } = historyCase(t, 'passed');
    const ci = issue.ci;
    delete issue.ci;
    if (installed) {
      report.events.push({ number: issue.number, stage: 'local', status: 'running', time: start });
      save();
    } else issue.stage = 'fix';
    const checkpoint = reportSaver(report, () => store(dir, report), () => {});
    const transition = (status, time) => {
      issue.stage = 'local';
      issue.status = status;
      checkpoint();
      report.events.at(-1).time = time;
      save();
    };
    if (!installed) transition('running', start);
    equal(report.events[0].runningHead, installed ? undefined : issue.head);
    equal(report.events[0].head, undefined);
    equal(publicReport(report).events[0].runningHead, undefined);
    const page = () => inboxPage(inbox(dir)).messages;
    const original = page();
    equal(original.length, 2);
    updateInbox('read', { ids: original.map((row) => row.id) }, dir);
    const read = original.map((row) => ({ ...row, unread: false }));
    store(dir, report, true);
    transition(status, preciseMinute(1));
    equal(report.events[0].runningHead, issue.head);
    const stop = page()[0];
    deepEqual([stop.text, stop.unread], ['Work ' + status, true]);
    deepEqual(page(), [stop, ...read]);
    if (installed) {
      // An older runner may also have saved the interruption itself.
      delete report.events[0].runningHead;
      save();
      deepEqual(page(), [stop, ...read]);
      issue.head = headD;
      save();
      ok(page().find((row) => row.text === 'Running local checks').unread);
      issue.head = ci.head;
      save();
      deepEqual(page(), [stop, ...read]);
    }
    readOne(dir, stop);
    store(dir, report, true);
    transition('running', later);
    const resume = page()[0];
    deepEqual([resume.text, resume.unread], ['Running local checks', true]);
    deepEqual(page(), [resume, { ...stop, unread: false }, ...read]);
    readOne(dir, resume);
    store(dir, report, true);
    issue.ci = ci;
    checkpoint([], { completedChecks: true });
    const [outcome] = save();
    deepEqual([outcome.text, outcome.unread], [passed, true]);
    const expected = page();
    equal(expected.length, 5);
    deepEqual(expected.filter((row) => row.unread).map((row) => row.text), [outcome.text]);
    deepEqual(expected.filter((row) => !row.unread),
      [{ ...resume, unread: false }, { ...stop, unread: false }, ...read]);
    expectChecks(archive, [outcome]);
    deepEqual(page(), expected);
    if (installed) {
      delete issue.ci;
      for (const stage of ['review', 'fix']) {
        issue.stage = stage;
        checkpoint();
        report.events.at(-1).time = '2026-01-10T11:02:00.000Z';
        for (const persist of [save, archive]) {
          persist();
          deepEqual(page().filter((row) => !row.unread), expected.filter((row) => !row.unread));
          equal(page().filter((row) => row.unread).length, stage === 'review' ? 2 : 3);
        }
      }
      report.events[2].head = headD;
      save();
      equal(page().filter((row) => row.text === resume.text && row.unread).length, 2);
    }
  });
}

for (const state of ['passed', 'failed']) {
  test('reportSaver completion preserves the read running stage after ' + state, (t) => {
    const { issue, report, save, archive, dir } = historyCase(t, state);
    const ci = issue.ci;
    delete issue.ci;
    issue.stage = 'fix';
    const checkpoint = reportSaver(report, () => store(dir, report), () => {});
    issue.stage = 'local';
    checkpoint();
    report.events[0].time = start;
    equal(report.events[0].head, undefined);
    expectChecks(save, []);
    const page = inboxPage(inbox(dir)).messages;
    equal(page.length, 2);
    updateInbox('read', { ids: page.map((row) => row.id) }, dir);
    equal(inbox(dir).unread, 0);
    store(dir, report, true);
    issue.ci = ci;
    checkpoint([], { completedChecks: true });
    equal(report.events[0].head, issue.head);
    const result = state === 'passed' ? passed : failed;
    const verify = (rows) => {
      deepEqual(rows.map((row) => [row.text, row.unread]), [[result, true]]);
      deepEqual(inbox(dir).messages.filter((row) => row.unread), rows);
    };
    verify(save());
    verify(archive());
    const [outcome] = save();
    markCheck(dir, outcome, 'read');
    issue.head = issue.ci.head = headB;
    checkpoint([], { completedChecks: true });
    ok(inbox(dir).messages.some((row) => row.text === 'Running local checks' && row.unread));
  });
}

test('an immediate round receipt alone identifies the shorter history after restart', (t) => {
  const { local, report, save, archive, dir } = historyCase(t);
  const result = failed;
  report.events.push({ ...local, status: 'paused', time: preciseMinute(1), result },
    { ...local, round: 2, time: later, result });
  const [retry, pause] = save();
  notEqual(retry.id, pause.id);
  markCheck(dir, retry, 'read');
  const shorter = structuredClone(report);
  report.events.unshift({ ...local, time: start, result });
  const verify = (rows) => {
    equal(rows.length, 2);
    deepEqual(rows[0], { ...retry, unread: false });
    notEqual(rows[1].id, retry.id);
    deepEqual([rows[1].time, rows[1].text, rows[1].unread], [start, result, true]);
    deepEqual(activityResults(report), [result, undefined, result]);
  };
  verify(save());
  store(dir, shorter, true);
  verify(save());
  verify(archive());
});

for (const op of readModes) {
  for (const status of interruptions) {
    for (const boundary of ['fix', 'update']) {
      const orders = [[false, false], [true, false], [false, true], [true, true], [false, true, true]];
      if (op === 'read') orders.push([true, true, false, preciseMinute(4)], [true, true, false, later]);
      if (op === 'read') orders.push([true, true, false, preciseMinute(4), true], [true, true, false, later, true]);
      for (const [archiveFirst, earlier, full = false, only, both] of orders) {
        test('restored retry start preserves the following attempt ' +
          [op, status, boundary, archiveFirst, earlier, full, only ?? 'checks'].join(' ') + (both ? ' both starts' : ''), (t) => {
          const { local, report, issue, save, archive, dir } = historyCase(t, 'passed');
          const second = { ...local, head: headB, round: 2, testFix: 1, result: failed };
          issue.head = issue.ci.head = headC;
          report.events.push(
            { ...local, time: start, result: passed },
            { ...local, stage: boundary, time: preciseMinute(1) },
            { ...second, status, time: preciseMinute(3) },
            { ...local, stage: boundary, head: second.head, round: 2, time: preciseMinute(4) },
            { ...local, head: issue.head, round: 3, testFix: 2, time: later, result: passed },
          );
          if (earlier) report.events.splice(1, 0,
            { ...local, status, time: '2026-01-10T10:00:30.000Z', result: passed });
          const insertion = earlier ? 3 : 2;
          const shorter = structuredClone(report);
          const restore = () => report.events.splice(insertion, 0, { ...second, time: preciseMinute(2) });
          if (full) restore();
          const initial = both && report.events.shift();
          const [last, middle, first] = archiveFirst ? archive() : save();
          if (both) report.events.unshift(initial);
          const refresh = historyReader(dir);
          const page = () => inboxPage(refresh()).messages;
          const ids = page().filter((row) => only ? row.kind !== 'CHECK' && row.time === only :
            op === 'read-all' || (row.kind === 'CHECK' && row.time !== start)).map((row) => row.id);
          equal(ids.length, only ? 1 : op === 'read' ? 2 : report.events.length + 4);
          updateInbox('read', { ids }, dir, refresh);
          const prior = page().filter((row) => row.kind !== 'CHECK');
          if (!full) restore();
          const verify = (rows) => {
            equal(rows.length, 3);
            equal(new Set(rows.map((row) => row.id)).size, 3);
            deepEqual(rows.map((row) => [row.id, row.revision, row.text, row.unread]), [
              [last.id, issue.head, passed, !!only], [middle.id, second.head, failed, !!only],
              [first.id, local.head, passed, !!only || op === 'read'],
            ]);
            deepEqual(activityResults(report),
              earlier ? [passed, undefined, undefined, failed, undefined, undefined, passed] :
                [passed, undefined, failed, undefined, undefined, passed]);
            const thread = page();
            deepEqual(thread, inboxPage(inbox(dir)).messages);
            equal(thread.length, earlier ? 11 : 10);
            equal(new Set(thread.map((row) => row.id)).size, earlier ? 11 : 10);
            const stages = thread.filter((row) => row.kind !== 'CHECK');
            const restored = stages.find((row) => row.time === report.events[insertion].time);
            equal(restored.unread, !full || op === 'read');
            if (full) return deepEqual(stages.map(stageState), prior.map(stageState));
            deepEqual(stages.filter((row) => row !== restored && (!both || row.time !== start || row.text === 'Picked up')).map(stageState),
              prior.map(stageState));
          };
          verify(save());
          if (!archiveFirst) store(dir, shorter, true);
          verify(save());
          verify(archive());
          verify(save());
        });
      }
    }

    for (const [stage, archiveFirst] of combinations(['fix', 'update', 'immediate'], [true, false])) {
      test('completed start restored before retry ' + [op, status, stage, archiveFirst].join(' '), (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t, 'passed');
        const result = failed;
        issue.head = issue.ci.head = headB;
        report.events.push({ ...local, status, time: preciseMinute(1), result });
        const separated = stage !== 'immediate';
        if (separated) report.events.push({ ...local, stage, time: preciseMinute(2) });
        report.events.push({ ...local, round: 2, testFix: separated ? 1 : 0, time: later,
          head: issue.head, result: passed });
        const older = structuredClone(report);
        const [retry] = archiveFirst ? archive() : save();
        equal(retry.revision, issue.head);
        markCheck(dir, retry, op);
        const refresh = historyReader(dir);
        const thread = () => {
          const rows = inboxPage(refresh()).messages;
          deepEqual(inboxPage(inbox(dir)).messages, rows);
          return rows;
        };
        const stop = 'Work ' + status;
        const running = 'Running local checks';
        const boundary = stage === 'fix' ? 'Fixing findings' : 'Updating from main';
        if (op === 'read') {
          for (const text of [stop, running]) {
            const row = thread().find((message) => message.text === text);
            equal(row.unread, true);
            updateInbox('read', { ids: [row.id] }, dir, refresh);
          }
        }
        const prior = thread().filter((row) => row.kind !== 'CHECK');
        const expected = [[running, false], [stop, false], ['Picked up', op === 'read']];
        if (separated) expected.splice(1, 0, [boundary, op === 'read']);
        deepEqual(prior.map((row) => [row.text, row.unread]), expected);
        report.events.unshift({ ...local, time: start, result });
        const verify = (rows) => {
          const [current, original] = rows;
          equal(rows.length, 2);
          deepEqual(current, { ...retry, unread: false });
          deepEqual([original.text, original.unread], [result, op === 'read']);
          const box = inbox(dir);
          equal(box.positions.size, box.messages.length);
          equal(new Set(inboxPage(box).messages.map((m) => m.id)).size, box.messages.length);
          const stages = thread().filter((row) => row.kind !== 'CHECK');
          const restored = stages.find((row) => row.text === running && row.time === start);
          equal(restored.unread, true);
          deepEqual(stages, [...prior.slice(0, -1), restored, prior.at(-1)]);
          deepEqual(activityResults(report),
            separated ? [result, undefined, undefined, current.text] : [result, undefined, current.text]);
        };
        verify(save());
        if (!archiveFirst) store(dir, older, true);
        verify(save());
        verify(archive());
      });
    }

    for (const stage of ['fix', 'update']) {
      test('headless retry scopes its first interruption result ' + [op, status, stage].join(' '), (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t);
        const retry = { ...local, round: 2, testFix: 1, time: preciseMinute(2) };
        const pause = { ...retry, time: later, status, result: failed };
        report.events.push({ ...local, time: start, result: passed },
          { ...local, stage, time: minute(1) }, { ...retry, head: undefined }, pause);
        const [retained] = save();
        equal(retained.revision, local.head);
        delete issue.ci;
        const [original, first] = save();
        equal(original.revision, undefined);
        markCheck(dir, original, op);
        const read = { ...original, unread: false };
        const prior = { ...first, unread: op === 'read' };
        expectChecks(save, [read, prior]);
        const older = structuredClone(report);
        pause.head = issue.head = headB;
        expectChecks(save, [original, prior]);
        store(dir, older, true);
        const [replacement, ...history] = save();
        deepEqual(history, [read, prior]);
        notEqual(replacement.id, original.id);
        deepEqual(replacement, { ...original, id: replacement.id });
        expectChecks(archive, [original, prior]);
        pause.head = issue.head = local.head;
        expectChecks(archive, [read, prior]);
      });
    }

    test('standalone interruption scopes the receipt after CI clears ' + [op, status].join(' '), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t);
      const pause = { ...local, time: start, status, result: failed };
      report.events.push(pause);
      delete issue.ci;
      const [original] = save();
      equal(original.revision, undefined);
      markCheck(dir, original, op);
      const read = { ...original, unread: false };
      expectChecks(save, [read]);
      const older = structuredClone(report);
      pause.head = issue.head = headB;
      expectChecks(save, [original]);
      store(dir, older, true);
      const [replacement, ...prior] = save();
      deepEqual(prior, [read]);
      notEqual(replacement.id, read.id);
      deepEqual(replacement, { ...original, id: replacement.id });
      expectChecks(archive, [original]);
      issue.ci = { head: issue.head, state: 'failed' };
      expectChecks(save, [{ ...original, revision: issue.head }]);
      delete issue.ci;
      pause.head = issue.head = local.head;
      expectChecks(archive, [read]);
    });
  }

  test('failed second resume write remains retryable through CI clearing ' + op, (t) => {
    const { issue, local, report, save, dir } = historyCase(t);
    const result = failed;
    const resume = { ...local, head: undefined, time: later };
    report.events.push({ ...local, time: start, result },
      { ...resume, status: 'paused', time: minute(2) }, resume);
    issue.head = issue.ci.head = headB;
    const [summary] = save();
    equal(summary.revision, issue.head);
    const refresh = historyReader(dir);
    const box = refresh();
    const ids = box.receiptIds.get(summary.id);
    equal(ids.length, 2);
    const path = join(dir, 'read-' + ids[1]);
    mkdirSync(path);
    const data = op === 'read' ? { ids: [summary.id], version: box.version } : { version: box.version };
    throws(() => inboxAction(op, data, dir, refresh), { syscall: 'rename' });
    equal(readFileSync(join(dir, 'read-' + ids[0]), 'utf8'), 'true');
    deepEqual(save()[0], summary);
    rmSync(path, { recursive: true });
    markCheck(dir, summary, op);
    delete issue.ci;
    resume.result = result;
    deepEqual(save()[0], { ...summary, revision: undefined, kind: 'CHECK', text: result, unread: false });
  });
}

for (const status of interruptions) {
  for (const [op, advanced] of combinations(readModes, [false, true])) {
    test('read restored start distinguishes failure categories ' + [status, advanced, op].join(' '), (t) => {
      const { local, report, save, archive, dir } = historyCase(t);
      const result = failed;
      const interruption = { ...local, status, time: wholeEnd, result };
      if (advanced) Object.assign(interruption, { round: 2, testFix: 1 });
      report.events.push(interruption);
      const older = structuredClone(report);
      const [standalone] = save();
      report.events.unshift({ ...local, time: wholeStart });
      const [restored] = save();
      deepEqual([restored.text, restored.unread], [result, true]);
      markCheck(dir, restored, op);
      const read = { ...restored, unread: false };
      for (const importArchive of [false, true]) {
        if (importArchive) store(dir, older, true);
        const current = importArchive ? { ...read, id: standalone.id } : read;
        expectChecks(save, [current]);
        interruption.result = 'Playwright failed';
        const replacement = { ...current, text: interruption.result, unread: true };
        expectChecks(save, [replacement]);
        if (importArchive) expectChecks(archive, [{ ...restored, text: interruption.result }]);
        interruption.result = result;
      }
      expectChecks(save, [read]);
    });

    for (const [precise, order] of combinations([false, true], ['archive', 'checkpoint'])) {
      test('restore a start before an interruption with only CI ' +
        [status, advanced, op, precise, order].join(' '), (t) => {
        const { issue, local, report, save, archive, dir } = historyCase(t);
        if (order === 'checkpoint') delete local.head;
        const interruption = { ...local, status, time: precise ? later : wholeEnd };
        if (advanced) Object.assign(interruption, { round: 2, testFix: 1 });
        report.events.push(interruption);
        const older = structuredClone(report);
        const [summary] = order === 'archive' ? archive() : save();
        deepEqual([summary.text, summary.revision, summary.unread], ['Local checks failed', issue.head, true]);
        markCheck(dir, summary, op);
        report.events.unshift({ ...local, time: precise ? start : wholeStart });
        interruption.result = failed;
        const restored = { ...summary, kind: 'CHECK', text: interruption.result, unread: false };
        expectChecks(save, [restored]);
        if (order === 'checkpoint') store(dir, older, true);
        expectChecks(save, [restored]);
        deepEqual(activityResults(report), [undefined, interruption.result]);
        const box = inbox(dir);
        equal(box.positions.size, box.messages.length);
        issue.head = issue.ci.head = headB;
        report.events.push({ ...local, stage: 'fix', time: '2026-01-10T11:01:00Z' },
          { ...local, head: issue.head, round: 3, testFix: 1, time: '2026-01-10T11:02:00Z', result: interruption.result });
        const [retry, ...prior] = save();
        deepEqual(prior, [restored]);
        notEqual(retry.id, restored.id);
        deepEqual([retry.revision, retry.unread], [issue.head, true]);
        // Rotate only after the checkpoint can identify the first revision on its own.
        report.events[0].head = summary.revision;
        expectChecks(archive, [retry, restored]);
      });
    }
  }

  test('verdict-only summary survives a failure recorded on the same ' + status, (t) => {
    const { local, report, save, archive, dir } = historyCase(t);
    const event = { ...local, status, time: wholeEnd };
    report.events.push(event);
    const [summary] = archive();
    equal(summary.text, 'Local checks failed');
    markCheck(dir, summary, 'read');
    event.result = failed;
    const recorded = { ...summary, kind: 'CHECK', text: event.result, unread: false };
    expectChecks(save, [recorded]);
    expectChecks(archive, [recorded]);
    event.round = 2;
    deepEqual(save().map((row) => [row.text, row.unread]), [[event.result, true], [event.result, false]]);
  });
}

for (const state of ['passed', 'failed']) {
  const result = state === 'passed' ? passed : failed;
  for (const op of readModes) {
    test('late summary identifies an already read headless ' + state + ' execution after ' + op, (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t, state);
      const revision = issue.head;
      const first = { ...local, head: undefined, time: wholeStart };
      report.events.push(first);
      const summary = structuredClone(report);
      first.result = result;
      issue.head = headB;
      delete issue.ci;
      report.events.push({ ...local, stage: 'fix', time: minute(1) });
      const next = { ...local, head: issue.head, round: 2, time: later, result };
      if (op === 'read') {
        report.events.push(next);
        issue.ci = { head: issue.head, state };
      }
      const earlier = save().at(-1);
      deepEqual([earlier.text, earlier.revision, earlier.unread], [result, undefined, true]);
      markCheck(dir, earlier, op);
      const read = { ...earlier, unread: false };
      if (op === 'read-all') report.events.push(next);
      issue.ci = { head: issue.head, state };
      const [expectedRetry] = save();
      notEqual(expectedRetry.id, earlier.id);
      deepEqual([expectedRetry.revision, expectedRetry.unread], [issue.head, true]);
      expectChecks(save, [expectedRetry, read]);
      const path = store(dir, summary, true);
      const identified = { ...read, revision };
      expectChecks(save, [expectedRetry, identified]);
      first.head = revision;
      expectChecks(save, [expectedRetry, identified]);
      delete first.head;
      if (state === 'failed') {
        first.result = 'Playwright failed';
        expectChecks(save, [expectedRetry, { ...identified, text: first.result, unread: true }]);
        first.result = result;
        expectChecks(save, [expectedRetry, identified]);
      }
      rmSync(path);
      expectChecks(save, [expectedRetry, read]);
      first.head = revision;
      expectChecks(save, [expectedRetry, identified]);
      report.events.unshift({ ...local, stage: 'claim', time: wholeStart });
      const [afterPickup, moved] = save();
      deepEqual(afterPickup, expectedRetry);
      deepEqual([moved.revision, moved.unread], [revision, true]);
      report.events.shift();
      for (const change of [{ time: '2026-01-10T10:00:01Z' }, { reviewRound: 2 },
        { result: state === 'passed' ? failed : 'Playwright failed' }]) {
        report.events[0] = { ...first, ...change };
        const [retry, prior] = save();
        deepEqual(retry, expectedRetry);
        deepEqual([prior.revision, prior.unread], [revision, true]);
      }
      report.events[0] = first;
      expectChecks(save, [expectedRetry, identified]);
      delete first.head;
      for (const change of [{ time: '2026-01-10T10:00:01Z' }, { reviewRound: 2 }, { round: 2 }, { testFix: 1 },
        { result: state === 'passed' ? failed : 'Playwright failed' }]) {
        const conflicting = structuredClone(summary);
        Object.assign(conflicting.events[0], change);
        store(dir, conflicting, true);
        const rows = save();
        const [current, prior] = rows;
        deepEqual(current, expectedRetry);
        equal(prior.revision, undefined);
        deepEqual(rows, [expectedRetry, read]);
        rmSync(path);
      }
      // A counter mismatch moves the summary away from the fallback ID.
      // Even a read archive cannot supply its revision or a second row.
      const retrySummary = structuredClone(summary);
      retrySummary.events[0].reviewRound = 2;
      store(dir, retrySummary, true);
      store(dir, batch(later));
      const [standalone] = inbox(dir).messages.filter((m) => m.text === 'Local checks ' + state);
      markCheck(dir, standalone, op);
      expectChecks(save, [expectedRetry, read]);
      first.head = headC;
      expectChecks(save, [expectedRetry, { ...read, revision: first.head }, { ...standalone, unread: false }]);
      delete first.head;
      store(dir, summary, true);
      expectChecks(save, [expectedRetry, identified]);
      expectChecks(archive, [expectedRetry, read]);
    });
  }
}

for (const [op, order] of combinations(readModes, ['archive', 'checkpoint'])) {
  for (const [time, recorded] of combinations([start, wholeStart], [true, false])) {
    test('positional check rejects changed attempts and outcomes ' + [op, order, time, recorded].join(' '), (t) => {
      const { issue, local, report, archive, save, dir } = historyCase(t);
      const failure = failed;
      const original = { ...local, round: 2, testFix: 1, time };
      if (recorded) original.result = failure;
      report.events.push(original);
      const older = structuredClone(report);
      const [row] = order === 'archive' ? archive() : save();
      markCheck(dir, row, op);
      const completed = { ...row, unread: false, text: failure, kind: 'CHECK' };
      for (const overlap of [false, true]) {
        if (overlap && order === 'checkpoint') store(dir, older, true);
        for (const change of [{ round: 3, testFix: 2 }, { reviewRound: 2 }, { time: time.replace('10:', '11:') },
          { result: passed }, { result: 'Playwright failed' }]) {
          const result = change.result ?? failure;
          issue.ci.state = result === passed ? 'passed' : 'failed';
          report.events[0] = { ...original, result, ...change };
          // A CI-only failure has no category to contradict.
          const unread = recorded || result !== 'Playwright failed';
          expectChecks(save, [{ ...completed, time: change.time ?? time, text: result, unread }]);
        }
        issue.ci.state = 'failed';
        report.events[0] = { ...original, result: failure };
        expectChecks(save, [completed]);
      }
      expectChecks(archive, [completed]);
    });
  }
}

for (const status of interruptions) {
  for (const op of readModes) {
    for (const advanced of [true, false]) {
      for (const [order, precise] of combinations(['archive', 'checkpoint'], [true, false])) {
        test('standalone interruption summary restored on resume ' +
          [status, op, advanced, order, precise].join(' '), (t) => {
          const { issue, local, report, archive, save, dir } = historyCase(t);
          const result = failed;
          const pause = { ...local, status, time: precise ? later : wholeEnd };
          if (advanced) Object.assign(pause, { round: 2, testFix: 1 });
          report.events.push(pause);
          const older = structuredClone(report);
          const [summary] = order === 'archive' ? archive() : save();
          deepEqual([summary.text, summary.unread], ['Local checks failed', true]);
          markCheck(dir, summary, op);
          report.events.unshift({ ...local, time: precise ? wholeStart : start });
          const read = { ...summary, unread: false };
          expectChecks(save, [read]);
          const resume = { ...pause, status: 'running', time: '2026-01-10T11:01:00.123Z', result };
          report.events.push(resume);
          const completed = { ...summary, time: resume.time, kind: 'CHECK', text: result, unread: false };
          expectChecks(save, [completed]);
          if (order === 'checkpoint') store(dir, older, true);
          expectChecks(save, [completed]);
          delete resume.result;
          report.events.push({ ...pause, time: '2026-01-10T11:02:00Z' },
            { ...resume, time: '2026-01-10T11:03:00Z', result });
          completed.time = report.events.at(-1).time;
          expectChecks(save, [completed]);
          deepEqual(activityResults(report),
            [undefined, undefined, undefined, undefined, result]);
          issue.head = issue.ci.head = headB;
          report.events.push({ ...local, stage: 'fix', time: '2026-01-10T11:04:00Z' },
            { ...local, head: issue.head, round: 3, time: '2026-01-10T11:05:00Z', result });
          const [retry, ...prior] = save();
          deepEqual(prior, [completed]);
          deepEqual([retry.revision, retry.unread], [issue.head, true]);
          notEqual(retry.id, completed.id);
          expectChecks(archive, [retry, completed]);
        });
      }
    }

    for (const [overlap, time] of combinations([false, true], [start, wholeStart])) {
      test('headless interruption gains a start and revision together ' + [status, op, overlap, time].join(' '), (t) =>
        verifyInsertedStart(t, { status, op, overlap, time }));
    }
  }
}

for (const [status, op] of combinations(interruptions, readModes)) {
  for (const [order, state] of combinations(['archive', 'checkpoint'], ['failed', 'passed'])) {
    test('inferred resume receipt belongs to its saved revision ' + [status, op, order, state].join(' '), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t, state);
      const result = state === 'failed' ? failed : passed;
      const resume = { ...local, head: undefined, time: wholeEnd };
      report.events.push({ ...local, time: start, result },
        { ...resume, status, time: minute(2) }, resume);
      const revision = headB;
      issue.head = issue.ci.head = revision;
      const older = structuredClone(report);
      const [summary, first] = order === 'archive' ? archive() : save();
      deepEqual([summary.revision, summary.unread], [revision, true]);
      markCheck(dir, summary, op);
      const prior = { ...first, unread: op !== 'read-all' };
      const read = { ...summary, unread: false };
      expectChecks(save, [read, prior]);
      issue.head = issue.ci.head = headC;
      const replacement = { ...summary, revision: issue.head };
      if (order === 'checkpoint') {
        expectChecks(save, [replacement, prior]);
        store(dir, older, true);
      }
      const verify = (current) => {
        const rows = save();
        equal(rows.length, 3);
        deepEqual(rows.find((row) => row.revision === revision), read);
        deepEqual(rows.find((row) => row.id === prior.id), prior);
        const latest = rows.find((row) => row.revision === current.revision);
        notEqual(latest.id, read.id);
        deepEqual(latest, { ...current, id: latest.id });
      };
      verify(replacement);
      resume.result = result;
      const completed = { ...replacement, kind: 'CHECK', text: result };
      verify(completed);
      expectChecks(archive, [completed, prior]);
      issue.head = issue.ci.head = revision;
      expectChecks(archive, [{ ...completed, revision, unread: false }, prior]);
    });
  }

  for (const [advanced, precise] of combinations([false, true], [false, true])) {
    test('later round restores a compatible interruption ' + [status, op, advanced, precise].join(' '), (t) => {
      const { issue, local, report, archive, save, dir } = historyCase(t);
      const result = failed;
      const running = { ...local, round: 2, testFix: 1, time: precise ? start : wholeStart };
      const pause = { ...running, status, time: precise ? wholeEnd : later, result };
      if (advanced) Object.assign(pause, { round: 3, testFix: 2 });
      report.events.push(pause);
      const [failure] = archive();
      markCheck(dir, failure, op);
      report.events.unshift(running);
      const restored = { ...failure, unread: false };
      expectChecks(save, [restored]);
      report.events[0] = { ...running, reviewRound: 2 };
      report.events[1] = { ...pause, reviewRound: 2 };
      expectChecks(save, [failure]);
      report.events[0] = running;
      report.events[1] = pause;
      expectChecks(save, [restored]);
      issue.head = issue.ci.head = headB;
      report.events.push({ ...running, stage: 'fix', time: '2026-01-10T11:01:00Z' },
        { ...running, round: 4, head: issue.head, time: '2026-01-10T11:02:00Z', result });
      const [retry, ...earlier] = save();
      deepEqual(earlier, [restored]);
      deepEqual([retry.unread, retry.revision], [true, issue.head]);
      notEqual(retry.id, failure.id);
      expectChecks(archive, [retry, restored]);
    });
  }
}

function verifyInsertedStart(t, { status, op, overlap, time }) {
  const { issue, local, report, archive, save, dir } = historyCase(t);
  const revision = issue.head;
  const result = failed;
  const pause = { ...local, head: undefined, status, time: wholeStart, result,
    round: 2, testFix: 1 };
  issue.head = issue.ci.head = headB;
  report.events.push(pause, { ...local, stage: 'fix', time: minute(1) });
  if (op === 'read-all') delete issue.ci;
  const next = { ...local, head: issue.head, round: 3, time: later, result };
  if (op === 'read') report.events.push(next);
  const first = save().at(-1);
  deepEqual([first.text, first.unread, first.revision], [result, true, undefined]);
  markCheck(dir, first, op);
  if (op === 'read-all') report.events.push(next);
  issue.ci = { head: issue.head, state: 'failed' };
  const [retry, prior] = overlap ? archive() : save();
  deepEqual(prior, { ...first, unread: false });
  deepEqual([retry.revision, retry.unread], [issue.head, true]);
  report.events.unshift({ ...local, time });
  const restored = { ...prior, revision };
  expectChecks(save, [retry, restored]);
  const box = inbox(dir);
  equal(box.positions.size, box.messages.length);
  deepEqual(activityResults(report), [undefined, result, undefined, result]);
  for (const change of [{ time: '2026-01-10T10:00:01Z' }, { result: 'Playwright failed' }]) {
    report.events[1] = { ...pause, ...change };
    const [latest, replacement, ...extra] = save();
    deepEqual(extra, []);
    deepEqual(latest, retry);
    deepEqual([replacement.revision, replacement.unread], [revision, true]);
  }
  report.events[1] = pause;
  expectChecks(save, [retry, restored]);
  expectChecks(archive, [retry, restored]);
  markCheck(dir, retry, op);
  const both = [{ ...retry, unread: false }, restored];
  expectChecks(save, both);
  next.testFix = 2;
  const [changed, earlier] = save();
  deepEqual(earlier, restored);
  deepEqual([changed.unread, changed.revision], [true, retry.revision]);
  next.testFix = local.testFix;
  expectChecks(archive, both);
}

for (const [status, op] of combinations(interruptions, readModes)) {
  test('whole-second start after pickup keeps its receipt when the first millisecond retry arrives ' +
    [status, op].join(' '), (t) => {
    const { issue, local, report, save, dir } = historyCase(t);
    delete local.head;
    report.events.push({ ...local, stage: 'claim', time: wholeStart },
      { ...local, time: minute(1) });
    const older = structuredClone(report);
    const [summary] = save();
    markCheck(dir, summary, op);
    const result = failed;
    const time = minute(2);
    report.events.push({ ...local, status, time, result, round: 2, testFix: 1 },
      { ...local, stage: 'fix', time: minute(3) });
    issue.stage = 'fix';
    delete issue.ci;
    store(dir, older, true);
    const first = { ...summary, time, kind: 'CHECK', text: result, unread: false };
    expectChecks(save, [first]);
    issue.stage = 'local';
    issue.head = headB;
    issue.ci = { head: issue.head, state: 'passed' };
    const next = { ...local, head: issue.head, round: 3, testFix: 1, time: later };
    report.events.push(next);
    const [retry, ...prior] = save();
    deepEqual(prior, [first]);
    notEqual(retry.id, first.id);
    deepEqual([retry.revision, retry.text, retry.unread], [issue.head, passed, true]);
    markCheck(dir, retry, op);
    next.result = passed;
    expectChecks(save, [{ ...retry, kind: 'CHECK', unread: false }, first]);
    deepEqual(activityResults(report),
      [undefined, undefined, result, undefined, next.result]);
  });

  test('archived millisecond start after pickup survives a CI-only retry ' + [status, op].join(' '), (t) => {
    const { issue, local, report, archive, save, dir } = historyCase(t);
    delete local.head;
    const running = { ...local, time: minute(1, '.123') };
    report.events.push({ ...local, stage: 'claim', time: start }, running);
    const [summary] = archive();
    markCheck(dir, summary, op);
    const result = failed;
    const time = minute(2);
    report.events.push({ ...local, status, time, result, round: 2, testFix: 1 },
      { ...local, stage: 'fix', time: minute(3) });
    issue.stage = 'fix';
    delete issue.ci;
    const first = { ...summary, time, kind: 'CHECK', text: result, unread: false };
    expectChecks(save, [first]);

    issue.stage = 'local';
    issue.head = headB;
    issue.ci = { head: issue.head, state: 'failed' };
    const next = { ...local, head: issue.head, round: 3, testFix: 1, time: later };
    report.events.push(next);
    const [retry, ...prior] = save();
    deepEqual(prior, [first]);
    notEqual(retry.id, first.id);
    deepEqual([retry.revision, retry.text, retry.unread], [issue.head, 'Local checks failed', true]);
    markCheck(dir, retry, op);
    next.result = result;
    const completed = { ...retry, kind: 'CHECK', text: result, unread: false };
    expectChecks(save, [completed, first]);
    deepEqual(activityResults(report),
      [undefined, undefined, result, undefined, result]);
    running.head = first.revision;
    expectChecks(archive, [completed, first]);
  });

  for (const overlap of [false, true]) {
    test('read millisecond start keeps its slot when a retry follows ' + [status, op, overlap].join(' '), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t);
      const result = failed;
      const running = { ...local, time: start };
      report.events.push(running);
      const [summary] = overlap ? archive() : save();
      markCheck(dir, summary, op);
      report.events.push({ ...local, status, time: minute(1), result, round: 2, testFix: 1 },
        { ...local, stage: 'fix', time: minute(2) });
      const first = { ...summary, kind: 'CHECK', time: report.events[1].time, text: result, unread: false };
      expectChecks(save, [first]);
      issue.head = issue.ci.head = headB;
      const next = { ...local, head: issue.head, round: 3, testFix: 1, time: later, result };
      report.events.push(next);
      const [retry, ...prior] = save();
      deepEqual(prior, [first]);
      notEqual(retry.id, first.id);
      deepEqual([retry.revision, retry.unread], [issue.head, true]);
      expectChecks(archive, [retry, first]);
      markCheck(dir, retry, op);
      const both = [{ ...retry, unread: false }, first];
      expectChecks(save, both);
      next.testFix++;
      const [changed, ...original] = save();
      deepEqual(original, [first]);
      deepEqual([changed.id, changed.unread], [retry.id, true]);
      next.testFix--;
      expectChecks(archive, both);
    });
  }
}

test('old fallback receipts require compatible evidence when both sources name the revision', (t) => {
  const { issue, local, report, save, archive, dir } = historyCase(t);
  const event = { ...local, time: wholeStart };
  report.events.push(event);
  const [summary] = archive();
  const revisionId = createHash('sha256').update(JSON.stringify([summary.id, issue.head])).digest('hex');
  for (const id of [summary.id, revisionId]) {
    const path = join(dir, 'read-' + id);
    writeFileSync(path, 'true');
    event.result = failed;
    expectChecks(save, [{ ...summary, kind: 'CHECK', text: event.result, unread: false }]);
    event.time = wholeEnd;
    expectChecks(save, [{ ...summary, kind: 'CHECK', text: event.result, time: event.time }]);
    rmSync(path);
    event.time = wholeStart;
  }
});

for (const [status, advance] of combinations(interruptions, [false, true])) {
  const counters = advance ? { round: 2, testFix: 1 } : {};
  const result = failed;
  const time = minute(2);
  for (const op of readModes) {
    for (const [order, runningTime] of combinations(['archive', 'checkpoint'], [start, wholeStart])) {
      test('archived running summary restored on ' + [status, advance, op, order, runningTime].join(' '), (t) => {
        const { issue, local, report, archive, save, dir } = historyCase(t);
        delete local.head;
        report.events.push({ ...local, time: runningTime });
        const older = structuredClone(report);
        const [summary] = order === 'archive' ? archive() : save();
        deepEqual([summary.text, summary.revision, summary.unread], ['Local checks failed', issue.head, true]);
        markCheck(dir, summary, op);
        const interrupted = { ...local, ...counters, status, time, result };
        report.events.push(interrupted);
        const completed = { ...summary, time, text: result, kind: 'CHECK', unread: false };
        expectChecks(save, [completed]);
        issue.stage = 'fix';
        delete issue.ci;
        report.events.push({ ...local, stage: 'fix', time: minute(3) });
        if (order === 'checkpoint') store(dir, older, true);
        expectChecks(save, [completed]);
        const shifted = runningTime.replace('10:00:00', '10:00:01');
        for (const change of [{ time: shifted }, { testFix: undefined }, { round: 0 }, { reviewRound: 2 }]) {
          const conflicting = structuredClone(older);
          Object.assign(conflicting.events[0], change);
          store(dir, conflicting, true);
          const [other, ...extra] = save();
          deepEqual(extra, []);
          deepEqual([other.revision, other.unread], [undefined, true]);
        }
        store(dir, older, true);
        interrupted.result = 'Playwright failed';
        const [different] = save();
        deepEqual([different.revision, different.unread], [issue.head, false]);
        interrupted.result = passed;
        if (!advance) {
          const [opposite] = save();
          deepEqual([opposite.revision, opposite.unread], [undefined, true]);
        }
        interrupted.result = result;
        expectChecks(save, [completed]);
        issue.stage = 'local';
        issue.head = headB;
        issue.ci = { head: issue.head, state: 'failed' };
        report.events.push({ ...local, head: issue.head, round: 3, time: later, result });
        const [retry, ...prior] = save();
        deepEqual(prior, [completed]);
        notEqual(retry.id, completed.id);
        deepEqual([retry.revision, retry.unread, retry.text], [issue.head, true, result]);
        deepEqual(activityResults(report), [undefined, result, undefined, result]);
        markCheck(dir, retry, 'read');
        expectChecks(save, [{ ...retry, unread: false }, completed]);
      });
    }
  }

  for (const [onResume, precision] of combinations([false, true], ['seconds', 'milliseconds'])) {
    test('explicit revision after fix survives ' + [status, advance, precision, onResume].join(' '), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t, 'passed');
      const pass = passed;
      report.events.push({ ...local, time: start, result: pass },
        { ...local, stage: 'fix', time: '2026-01-10T10:00:30Z' });
      issue.head = headB;
      issue.ci = { head: issue.head, state: 'failed' };
      const running = { ...local, head: issue.head, time: minute(1) };
      if (precision === 'milliseconds') running.time = minute(1, '.123');
      report.events.push(running);
      const [summary, first] = save();
      deepEqual([first.revision, first.unread], [local.head, true]);
      deepEqual([summary.revision, summary.text, summary.unread], [issue.head, 'Local checks failed', true]);
      markCheck(dir, summary, 'read');
      const interruption = { ...local, ...counters, head: undefined, status, time };
      const completedAt = onResume ? '2026-01-10T10:02:30Z' : time;
      report.events.push(interruption);
      if (onResume) {
        expectChecks(save, [{ ...summary, unread: false, time }, first]);
        report.events.push({ ...interruption, status: 'running', time: completedAt, result });
      } else {
        interruption.result = result;
      }
      const completed = { ...summary, kind: 'CHECK', text: result, time: completedAt, unread: false };
      expectChecks(save, [completed, first]);
      issue.stage = 'fix';
      delete issue.ci;
      report.events.push({ ...local, stage: 'fix', head: undefined, time: minute(3) });
      expectChecks(save, [completed, first]);
      issue.stage = 'local';
      issue.head = headC;
      issue.ci = { head: issue.head, state: 'passed' };
      report.events.push({ ...local, round: 3, head: issue.head, time: later, result: pass });
      const [retry, ...prior] = save();
      deepEqual(prior, [completed, first]);
      deepEqual([retry.revision, retry.text, retry.unread], [issue.head, pass, true]);
      equal(new Set([retry.id, completed.id, first.id]).size, 3);
      const activity = [pass, undefined, undefined];
      if (onResume) activity.push(undefined);
      deepEqual(activityResults(report), [...activity, result, undefined, pass]);
      expectChecks(archive, [retry, ...prior]);
    });
  }
}

for (const op of readModes) {
  for (const [explicit, order] of combinations([true, false], ['archive', 'checkpoint'])) {
    test('same revision rejects conflicting execution evidence ' + [op, explicit, order].join(' '), (t) => {
      const { issue, local, report, save, archive, dir } = historyCase(t);
      if (!explicit) delete local.head;
      const event = { ...local, time: wholeStart };
      report.events.push(event);
      const older = structuredClone(report);
      const [summary] = order === 'archive' ? archive() : save();
      markCheck(dir, summary, op);
      const failure = failed;
      const pass = passed;
      for (const change of [{ time: wholeEnd }, { round: 0 }, { testFix: undefined },
        { reviewRound: 0 }, { result: pass }]) {
        issue.ci.state = change.result === pass ? 'passed' : 'failed';
        report.events[0] = { ...event, result: failure, ...change };
        const [current] = save();
        deepEqual([current.revision, current.text, current.unread], [issue.head, change.result ?? failure, true]);
      }
      issue.ci.state = 'failed';
      report.events.splice(0, 1, { ...local, stage: 'claim', time: start }, { ...event, result: failure });
      const [moved] = save();
      deepEqual([moved.revision, moved.unread], [issue.head, true]);
      if (order === 'archive' && op === 'read') {
        const history = historyReader(dir);
        const selected = history().messages.find((row) => row.revision);
        equal(selected.id, moved.id);
        report.events[1].time = wholeEnd;
        const [changed] = save();
        equal(changed.id, selected.id);
        throws(() => updateInbox('read', { ids: [selected.id] }, dir, history), /Unknown message/);
        expectChecks(save, [changed]);
        equal(changed.unread, true);
        report.events[1].time = event.time;
        expectChecks(save, [moved]);
      }
      markCheck(dir, moved, op);
      if (order === 'checkpoint') store(dir, older, true);
      expectChecks(save, [{ ...moved, unread: false }]);
      report.events.splice(0, 1);
      expectChecks(save, [{ ...summary, text: failure, kind: 'CHECK', unread: false }]);
    });
  }
}

for (const status of interruptions) {
  test('legacy summary does not read a later ' + status, (t) => {
    const { issue, local, report, save, dir } = historyCase(t);
    issue.status = status;
    delete issue.ci;
    save();
    const stops = workStops(status);
    writeFileSync(join(dir, 'read-' + stops(inbox(dir))[0].id), 'true');
    report.events.push({ ...local, time: start }, { ...local, status, time: wholeEnd });
    save();
    deepEqual(stops(inbox(dir)).map((m) => m.unread), [true]);
  });
}

for (const status of interruptions) {
  test('a new running revision invalidates a read ' + status, (t) => {
    const { issue, local, report, save, archive, dir } = historyCase(t, 'passed');
    delete issue.ci;
    issue.status = status;
    report.events.push({ ...local, head: undefined, time: start, runningHead: issue.head });
    archive();
    const refresh = historyReader(dir);
    const ids = workStops(status)(inboxPage(refresh())).map((row) => row.id);
    updateInbox('read', { ids }, dir, refresh);
    report.events[0].runningHead = issue.head = headB;
    save();
    throws(() => updateInbox('read', { ids }, dir, refresh), /Unknown message/);
    equal(workStops(status)(inbox(dir))[0].unread, true);
  });
}

test('a recorded local stop cannot inherit a conflicting pause', (t) => {
  const { local, report, save, archive, dir } = historyCase(t, 'passed');
  report.events.push({ ...local, status: 'paused', time: start });
  archive();
  const id = installedId(['stop', 0]);
  writeFileSync(join(dir, 'read-' + id), 'true');
  equal(workStops('paused')(inbox(dir))[0].unread, false);
  report.events[0].status = 'stopped';
  save();
  equal(workStops('stopped')(inbox(dir))[0].unread, true);
  throws(() => updateInbox('read', { ids: [id] }, dir), /Unknown message/);
});
