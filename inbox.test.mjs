import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fingerprint, settings } from './settings.mjs';
import { LocalQueue, FileQueue } from './local-queue.mjs';
import { captureClaim, processIssue } from './workflow.mjs';
import { answerQuestion, cached, editQueue, localDashboard } from './dashboard.mjs';
import { reportSaver, work } from './runner.mjs';
import { stoppedReview } from './resume-issue.mjs';
import { controlStatus, protocol, resumeReport } from './run-controls.mjs';
import { options } from './options.mjs';
import { claimWriter } from './reporter.mjs';
import { archiveName, newLocalRun } from './message-ids.mjs';
import { historyReader, inbox, inboxPage, localSave, publicReport, prose, updateInbox } from './inbox.mjs';

const start = '2026-01-10T10:00:00.000Z';
const later = '2026-01-10T11:00:00.000Z';
const task = { number: 1, title: 'Improve search', state: 'open', body: 'Epic #2\nSupport exact matching', labels: [] };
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
  writeFileSync(path, JSON.stringify(report));
  return path;
}
const batch = (started = start) => ({
  started, binding: fingerprint, items: [], events: [], config: { slack: false },
});
const basic = 'Basic dXNlcjpwYXNz';
const credentials = [
  'The pass—phrase is ochre', 'The access-key is plum', 'My privatekey is rose',
  'The pass phrase is blue meadow.', 'The pass-phrase is quiet hills.', 'Use this PASS  PHRASE today.',
  'My pass word is amber', 'Use seed-phrase copper', 'The recoveryphrase is teal',
  'My passcode is 123456', 'Use OTP 123456', 'The verification code is 348921',
  'Use code 123456', 'Use recovery code ABCD-EFGH', 'Sign in with PIN 7284', 'Use one-time code 348921',
  basic, 'Use bAsIc YTpi for this request', 'HTTP BASIC Zm9vOmJhcg',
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
  assert.equal(initial.find((m) => m.actor === 'Astra').text, 'Review findings');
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
    assert.deepEqual(publicReport(report).events.map((e) => e.result), [result, undefined, undefined]);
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

test('Inbox and Activity withhold plain reports even when a review has linked checks', async (t) => {
  const dir = isolated(t);
  const gh = new LocalQueue(undefined, dir);
  const report = batch();
  const i = item();
  report.items.push(i);
  i.head = 'c'.repeat(40);
  const evidence = '[Sol report](local-1) · Passed locally. npm test.';
  const details = ['The pass phrase is blue meadow.', 'Use the green envelope.', 'Keep this off the dashboard.'];
  for (const detail of details) {
    await gh.handoff(i, 'Sol', 'IMPLEMENTED', detail);
    await gh.handoff(i, 'Astra', 'REQUEST_CHANGES', detail);
    await gh.handoff(i, 'Astra', 'REQUEST_CHANGES', evidence + '\n\n' + detail);
    await gh.handoff(i, 'Astra', 'APPROVE', evidence + '\n\n' + detail);
    await gh.handoff(i, 'Sol', 'FIXES', detail);
    await gh.handoff(i, 'Astra', 'READY', detail);
  }
  store(dir, report);
  const page = inboxPage(inbox(dir));
  const activity = publicReport(report);
  const reports = page.messages.filter((m) => ['Sol', 'Astra'].includes(m.actor));
  assert.equal(reports.length, details.length * 6);
  assert.deepEqual(activity.items[0].reports.map((r) => r.title), details.flatMap(() => [
    'Implementation report', 'Review findings', 'Review findings', 'Automated approval',
    'Revision report', 'Ready for implementation',
  ]));
  assert.equal(page.messages.filter((m) => m.outcome === 'Changes requested · 1 local check passed').length, details.length);
  assert.equal(page.messages.filter((m) => m.outcome === 'Automated approval · 1 local check passed').length, details.length);
  for (const response of [page, activity]) {
    const serialized = JSON.stringify(response);
    for (const detail of details) assert.ok(!serialized.includes(detail));
    assert.doesNotMatch(serialized, /blue meadow|green envelope|off the dashboard|local-1|npm test/i);
  }
});

test('legacy threads show supported roles, outcomes and safe evidence only', async (t) => {
  const dir = isolated(t);
  const gh = new LocalQueue(undefined, dir);
  const report = batch();
  const task = item();
  report.items.push(task);
  task.head = 'a'.repeat(40);
  await gh.handoff(task, 'Sol', 'IMPLEMENTED', 'Added exact matching.');
  await gh.handoff(task, 'Astra', 'REQUEST_CHANGES',
    '[Sol report](local-1) · Passed locally. npm run test, npm run test:ui.\n\nHandle empty results.');
  await gh.handoff(task, 'Astra', 'APPROVE', 'Private report\n\n/fictional/source');
  await gh.handoff(task, 'Coordinator', 'BLOCKED', 'Private finding');
  await gh.handoff(task, 'Sol', 'APPROVE', 'Conflicting attribution');
  task.head = 'b'.repeat(40);
  await gh.handoff(task, 'Astra', 'REQUEST_CHANGES',
    '[Sol report](local-1) · Passed locally. npm run test.\n\nUnrelated revision.');
  delete task.head;
  await gh.handoff(task, 'Sol', 'FIXES', 'Raw report\n\nSystem prompt');
  await gh.handoff(task, 'Astra', 'REQUEST_CHANGES', 'Bearer fictional');
  for (const h of task.handoffs) h.time = start;
  task.handoffs.at(-1).head = '/fictional/revision';
  store(dir, report, true);
  const page = inboxPage(inbox(dir));
  const implementation = page.messages.find((m) => m.actor === 'Sol' && m.revision);
  assert.equal(implementation.revision, 'a'.repeat(40));
  assert.match(implementation.outcome, /Implementation submitted.*aaaaaaaa/);
  assert.equal(implementation.text, 'Implementation report');
  const review = page.messages.find((m) => m.actor === 'Astra' && m.revision === implementation.revision &&
    m.text === 'Review findings');
  assert.equal(review.actor, 'Astra');
  assert.equal(review.outcome, 'Changes requested · 2 local checks passed');
  const stale = page.messages.find((m) => m.revision === 'b'.repeat(40));
  assert.equal(stale.outcome, 'Changes requested');
  assert.ok(!stale.text.includes('Unrelated revision'));
  assert.ok(page.messages.some((m) => m.outcome === 'Automated approval'));
  assert.ok(page.messages.some((m) => m.actor === 'Coordinator' && m.text === 'Blocked'));
  assert.ok(page.messages.some((m) => !m.actor && m.text === 'Local update'));
  assert.ok(page.messages.some((m) => m.actor === 'Sol' && !m.revision && m.outcome === 'Revision submitted'));
  const response = JSON.stringify([page, publicReport(report)]);
  assert.doesNotMatch(response, /Added exact matching|Handle empty results/);
  assert.doesNotMatch(response, /\[Automation\]|local-1|npm run|private finding|Bearer|fictional|system prompt|raw report|conflicting attribution|install/i);
});

test('confirmed unread snapshot covers legacy archives, excludes arrivals and rejects replay and foreign readers', (t) => {
  const dir = isolated(t);
  const other = isolated(t);
  for (let i = 0; i < 205; i++) {
    const time = new Date(Date.parse(start) + i * 1000).toISOString();
    const report = { ...batch(time), finished: time };
    store(dir, report, true);
    store(other, report, true);
  }
  const history = historyReader(dir);
  const read = (data) => updateInbox('read', data, dir, history);
  const box = inboxPage(history());
  assert.equal(box.messages.length, 200);
  assert.equal(box.unread, 205);
  assert.throws(() => read({ prepare: box.version, count: 200 }));
  assert.throws(() => read({ prepare: 'stale', count: 205 }));
  assert.throws(() => read({ prepare: box.version, count: 205, ids: [] }));
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  const expired = read({ prepare: box.version, count: box.unread });
  now += 120001;
  assert.throws(() => read(expired));
  assert.throws(() => read({ selection: expired.selection, count: '205' }));
  assert.equal(history().unread, 205);
  const selected = read({ prepare: box.version, count: box.unread });
  assert.deepEqual(Object.keys(selected).sort(), ['count', 'selection']);
  assert.ok(JSON.stringify(selected).length < 128);
  assert.equal(history().unread, 205);
  assert.throws(() => read({ ...selected, count: 204 }));
  assert.throws(() => updateInbox('read', selected, other, history));
  assert.throws(() => updateInbox('read', selected, other, historyReader(other)));
  const arrival = { ...batch(later), finished: later };
  store(dir, arrival);
  // The second dashboard opens a new snapshot and saves one overlapping receipt.
  updateInbox('read', { ids: [box.messages[0].id] }, dir);
  assert.equal(history().unread, 205);
  assert.throws(() => read({ prepare: box.version, count: 205 }));
  read(selected);
  assert.throws(() => read(selected));
  assert.equal(inbox(other).unread, 205);
  const latest = inbox(dir);
  assert.equal(latest.unread, 1);
  assert.equal(latest.messages.find((m) => m.unread).time, later);
  assert.ok(!latest.messages.at(-1).unread);
  // A separate reader sees the same unread message but owns a different version.
  assert.throws(() => read({ prepare: latest.version, count: 1 }), /Refresh Inbox/);
  const refreshed = inboxPage(history());
  assert.equal(refreshed.unread, 1);
  const last = read({ prepare: refreshed.version, count: refreshed.unread });
  assert.equal(last.count, 1);
  read(last);
  assert.equal(inbox(dir).unread, 0);
});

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

function assertFreshReady({ approvalId, ...record }) {
  assert.match(approvalId, /^[0-9a-f-]{36}$/);
  assert.deepEqual(record, { state: 'ready' });
}

const firstLine = 'Should matching be case sensitive?';
const privateTail = 'Private report\n/Users/fictional/path\nstderr tail';

async function pending(t, file, question = firstLine, interrupt = false, stable = false) {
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
  if (stable) Object.assign(report, newLocalRun(), { session: crypto.randomUUID() });
  const current = item();
  report.items.push(current);
  const contexts = [];
  const ctx = {
    gh, config: {}, workspace: { create(i) { i.base = 'a'.repeat(40); } },
    save: stable ? reportSaver(report, localSave(report, (r) => store(dir, r), dir), () => {})
      : () => store(dir, report),
    refresh() {},
    worker(stage, data) {
      assert.equal(stage, 'triage');
      contexts.push(data);
      return { role: 'Astra', status: 'NEEDS_CLARIFICATION', report: question + '\n' + privateTail };
    },
  };
  const run = async (target) => {
    const issue = await gh.issue(1);
    target.claim ??= await captureClaim(gh, issue);
    return processIssue(target, issue, ctx);
  };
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

for (const stable of [false, true]) for (const failFirst of [false, true]) {
  test('pause and resume record one outcome per check execution, stable=' + stable + ', failFirst=' + failFirst, async (t) => {
    const dir = isolated(t);
    const gh = new LocalQueue(undefined, dir);
    gh.issue = async (n) => gh.project(n === 1
      ? { ...task, labels: [{ name: 'P1: High' }] }
      : { ...task, number: n, body: 'Search scope' });
    gh.issues = async () => [await gh.issue(1)];
    gh.comments = gh.list = async () => [];
    await gh.setState(1, 'ready', null);
    const config = options(['--issues', '1', '--draft-only']);
    let report = { ...batch(), ...(stable && newLocalRun()), config, protocol,
      session: crypto.randomUUID(), deadline: Date.now() + 60000 };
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
    report.finished = new Date().toISOString();
    store(dir, report);
    const messages = () => inbox(dir).messages.filter((m) => m.number === 1);
    const before = messages();
    assert.deepEqual(before.filter((m) => expected.includes(m.text)).map((m) => m.text).sort(), expected.sort());
    assert.equal(before.filter((m) => m.text === 'Work paused').length, 1);
    if (stable) assert.equal(before.filter((m) => m.text === 'Running local checks').length, checks.length);
    store(dir, report, true);
    assert.deepEqual(messages(), before);
    store(dir, batch(later));
    assert.deepEqual(messages(), before);
  });
}

test('completed checks survive immediate main advances, restart and archive import exactly once', async (t) => {
  const dir = isolated(t);
  const gh = new LocalQueue(undefined, dir);
  gh.issue = async (number) => gh.project(number === 1 ? { ...task, labels: [{ name: 'P1' }] } : { ...task, number, body: 'Search scope' });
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
  report.items.push({ ...item(), stage: 'claim', claim: await captureClaim(gh, await gh.issue(1)) });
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
  assertFreshReady(gh.record(1));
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
    ...report, protocol, session, skipped: [], config: options(['--draft-only']),
    deadline: Date.parse(later), suspended: 'paused', suspendedAt: Date.parse(start),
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
    await pending(t, file, 'Is the pass phrase blue meadow?\n' + firstLine);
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

  test('a saved question and reply keep distinct permanent IDs through recovery and claim, file=' + file, async (t) => {
    const { dir, report, gh, message, submit, contexts } = await pending(t, file, firstLine, true, true);
    assert.equal(contexts.length, 1);
    assert.equal(report.items[0].handoffs.length, 1);
    const source = report.items[0].handoffs[0].messageId;
    assert.ok(source);
    updateInbox('read', { ids: [message.id] }, dir);
    assert.equal(inbox(dir).pending, 1);
    assert.equal(inbox(dir).messages.find((m) => m.action).unread, false);
    await submit();
    const reply = gh.record(1).reply;
    assert.ok(reply.messageId && source !== reply.messageId);
    const saved = inbox(dir).messages.find((m) => m.text.startsWith('Private reply'));
    assert.ok(saved.unread && saved.id !== message.id);
    assert.equal(inbox(dir).pending, 0);
    updateInbox('read', { ids: [saved.id] }, dir);
    store(dir, report, true);
    const next = { ...batch(later), ...newLocalRun(), session: crypto.randomUUID() };
    const save = reportSaver(next, localSave(next, (r) => store(dir, r), dir), () => {});
    next.items.push({ ...item(), reply });
    save();
    for (const stage of ['ready', 'running']) {
      if (stage === 'running')
        await gh.setState(1, 'running', 'ready', undefined, { authorization: await gh.queuedByOwner(1) });
      const replies = inbox(dir).messages.filter((m) => m.text.startsWith('Private reply'));
      assert.deepEqual(replies, [{ ...saved, title: task.title, unread: false }]);
    }
    assert.equal(inbox(dir).messages.filter((m) => m.id === message.id).length, 1);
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
  assertFreshReady(gh.record(1));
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
  assertFreshReady(gh.record(1));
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
    assertFreshReady(gh.record(1));
  });
}

test('removing ready work preserves the reply as history without granting a later claim access', async (t) => {
  const { gh, dir, inventory, submit } = await pending(t, true);
  await submit();
  const saved = inbox(dir).messages.find((m) => m.text.startsWith('Private reply'));
  assert.ok(saved);
  assert.equal(saved.actor, 'Operator');
  await editQueue(gh, inventory, 'remove', { number: 1 });
  assert.ok(inbox(dir).messages.some((m) => m.id === saved.id));
  await gh.setState(1, 'ready', null);
  assertFreshReady(gh.record(1));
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

test('a new checkpoint between pages cannot shift the read window', () => {
  const entries = Array.from({ length: 241 }, (_, n) => ({ id: String(n), unread: true }));
  const first = inboxPage({ messages: entries });
  assert.equal(first.messages.length, 200);
  assert.equal(first.unread, entries.length);
  const second = inboxPage({ messages: [{ id: 'fresh' }, ...entries] }, first.more);
  assert.deepEqual([...first.messages, ...second.messages], entries);
  assert.equal(second.more, undefined);
  assert.throws(() => inboxPage({ messages: entries }, 'missing'));
});

test('unsupported and disabled alert delivery preserves generic run records', (t) => {
  const dir = isolated(t);
  const report = batch();
  updateInbox('alerts', { enabled: true }, dir);
  const saved = localSave(report, (r) => store(dir, r), dir);
  report.finished = later;
  saved();
  assert.equal(inbox(dir).messages.length, 1);
  assert.equal(inbox(dir).alerts, true);
  updateInbox('alerts', { enabled: false }, dir);
  assert.equal(inbox(dir).alerts, false);
  assert.throws(() => updateInbox('alerts', { enabled: 'yes' }, dir));
});

for (const file of [false, true]) {
  test('a tied archive cannot hide the current verified question, file=' + file, async (t) => {
    const { dir, gh, submit, report } = await pending(t, file, firstLine, false, true);
    report.runId = '10000000-0000-4000-b000-000000000000';
    report.finished = later;
    const previous = structuredClone(report);
    previous.runId = 'f0000000-0000-4000-b000-000000000000';
    previous.items[0].question.nonce = crypto.randomUUID();
    previous.items[0].attemptId = crypto.randomUUID();
    for (const h of previous.items[0].handoffs) h.messageId = crypto.randomUUID();
    for (const event of previous.events) {
      event.attemptId = previous.items[0].attemptId;
      event.messageId = crypto.randomUUID();
    }
    for (const r of [report, previous]) writeFileSync(join(dir, archiveName(r)), JSON.stringify(r));
    store(dir, batch(later));
    await submit();
    assert.equal(gh.record(1).state, 'ready');
  });

  test('a foreign private reply survives claim and removal attempts, file=' + file, async (t) => {
    const { gh, submit, run, contexts } = await pending(t, file);
    await submit();
    const record = gh.record(1);
    record.reply.binding = 'f'.repeat(64);
    writeFileSync(gh.file(1), JSON.stringify(record));
    await assert.rejects(run(item()));
    await assert.rejects(gh.setState(1, null, 'ready'));
    assert.deepEqual(gh.record(1), record);
    assert.equal(contexts.length, 1);
  });
}
