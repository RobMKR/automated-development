import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fingerprint } from './settings.mjs';
import { options } from './options.mjs';
import { reportSaver } from './runner.mjs';
import { controlStatus, protocol, resumeReport } from './run-controls.mjs';
import { pausedAttempts, persist } from './reporter.mjs';
import { LocalQueue } from './local-queue.mjs';
import { archiveName, newLocalRun, validId } from './message-ids.mjs';
import { historyReader, inbox, inboxPage, localReport, localSave, publicReport, updateInbox } from './inbox.mjs';

const time = '2026-01-20T12:00:00.000Z';
const head = 'a'.repeat(40);
const run = () => ({
  ...newLocalRun(), started: time, items: [], events: [], session: crypto.randomUUID(), protocol,
  binding: fingerprint, config: options(['--draft-only', '--reserve', '30']), deadline: Date.parse(time) + 60000,
});
const issue = () => ({ number: 7, title: 'Search', stage: 'claim', status: 'running', handoffs: [] });
const directory = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'local-ids-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};
const load = (dir) => JSON.parse(readFileSync(join(dir, 'latest.json')));
const put = (dir, report, file = 'latest.json') => writeFileSync(join(dir, file), JSON.stringify(report));
const read = (dir, ...ids) => updateInbox('read', { ids }, dir);
const ids = (dir) => inbox(dir).messages.map((m) => m.id).sort();
const saver = (dir, report, send = () => {}, after = () => {}) =>
  reportSaver(report, localSave(report, (r) => persist(r, dir), dir, send), after);
function start(dir, report = run()) {
  const save = saver(dir, report);
  const item = issue();
  report.items.push(item);
  save();
  return { save, item, report };
}
function checkLocal(item, save, sha = head) {
  Object.assign(item, { stage: 'local', head: sha });
  save([], { beginExecution: true });
  item.ci = { head: sha, state: 'passed' };
  save([], { completedChecks: true });
}

test('the first write owns the run, attempt, check and result before publication', (t) => {
  const dir = directory(t);
  const report = run();
  const published = [];
  const save = saver(dir, report, undefined, (_, event) => {
    assert.equal(load(dir).events.at(-1).messageId, event.messageId);
    published.push(event.messageId);
  });
  const item = issue();
  report.items.push(item);
  save();
  item.head = head;
  item.stage = 'local';
  save([], { beginExecution: true });
  const initial = inbox(dir).messages;
  read(dir, ...initial.map((m) => m.id));
  item.ci = { head, state: 'passed' };
  save([], { completedChecks: true });
  const saved = load(dir);
  const unique = [saved.runId, saved.items[0].attemptId, ...published, saved.events[1].resultId];
  assert.ok(unique.every(validId));
  assert.equal(new Set(unique).size, 5);
  assert.equal(saved.messageVersion, 1);
  save([], { completedChecks: true });
  save();
  assert.equal(load(dir).events[1].resultId, unique.at(-1));
  assert.deepEqual(inbox(dir).messages.filter((m) => m.unread).map((m) => m.text), ['Local checks passed']);
  const visible = JSON.stringify([publicReport(saved), inboxPage(inbox(dir))]);
  for (const id of unique) assert.ok(!visible.includes(id));
});

test('restoring two earlier starts, rotating latest and cold imports preserve every receipt', async (t) => {
  const dir = directory(t);
  const { report, item, save } = start(dir);
  checkLocal(item, save);
  const gh = new LocalQueue(undefined, dir);
  await gh.handoff(item, 'Astra', 'REQUEST_CHANGES', 'Cover blank searches.');
  save();
  const selected = ids(dir);
  assert.equal(selected.length, 4);
  read(dir, ...selected);
  const prior = structuredClone(report);
  const starts = ['triage', 'implement'].map((stage) => ({
    ...report.events[0], time, stage, messageId: crypto.randomUUID(),
  }));
  report.events.splice(1, 0, ...starts);
  report.events.at(-1).round = 88;
  report.events.at(-1).time = time.replace('.000Z', 'Z');
  item.handoffs[0].body += ' Additional evidence.';
  item.title = 'Improved search';
  save();
  assert.equal(inbox(dir).unread, 2);
  report.finished = time;
  item.status = 'human-review';
  save();
  save();
  const finished = load(dir);
  assert.ok(validId(finished.summaryId));
  assert.deepEqual(JSON.parse(readFileSync(join(dir, archiveName(finished)))), finished);
  assert.equal(ids(dir).length, 8);
  put(dir, prior);
  const history = historyReader(dir);
  assert.equal(history().messages.length, 8);
  assert.equal(history().unread, 4);
  persist(run(), dir);
  assert.deepEqual(history().messages.filter((m) => !m.unread).map((m) => m.id).sort(), selected);
  assert.deepEqual(inbox(dir).messages, history().messages);
  assert.equal(pausedAttempts([7], dir, false, localReport).get(7).attemptId, item.attemptId);
});

test('identical retries and a new revision get separate starts and receipts at one timestamp', (t) => {
  const dir = directory(t);
  const { report, item, save } = start(dir);
  checkLocal(item, save);
  read(dir, ...ids(dir));
  checkLocal(item, save);
  checkLocal(item, save, 'b'.repeat(40));
  for (const e of report.events) e.time = time;
  save();
  const box = inbox(dir);
  assert.equal(box.messages.length, 7);
  assert.equal(box.unread, 4);
  assert.equal(box.messages.filter((m) => m.text === 'Local checks passed' && m.unread).length, 2);
  assert.equal(publicReport(report).events.filter((e) => e.result).length, 3);
  assert.equal(new Set(ids(dir)).size, 7);
});

test('resume preserves identity and a second interruption at the same instant stays unread', (t) => {
  const dir = directory(t);
  let { report, item, save } = start(dir);
  const original = { session: report.session, run: report.runId, attempt: item.attemptId };
  const stop = () => {
    item.status = 'stopped';
    save();
    report.suspended = 'stopped';
    report.suspendedAt = Date.parse(time);
    save();
    save();
    assert.equal(report.interruptions.at(-1).messageId, report.events.at(-1).messageId);
  };
  stop();
  assert.equal(ids(dir).length, 2);
  const selected = ids(dir);
  read(dir, ...selected);
  report = load(dir);
  report = resumeReport(report, controlStatus(report, false, () => undefined), false, Date.parse(time));
  item = report.items[0];
  assert.notEqual(report.session, original.session);
  assert.equal(report.runId, original.run);
  assert.equal(item.attemptId, original.attempt);
  save = saver(dir, report);
  item.status = 'running';
  save([], { restoring: true });
  stop();
  const box = inbox(dir);
  assert.equal(report.interruptions.length, 2);
  assert.equal(box.messages.filter((m) => m.text === 'Work stopped').length, 2);
  assert.equal(box.unread, 1);
  assert.deepEqual(box.messages.filter((m) => !m.unread).map((m) => m.id).sort(), selected);
});

test('a batch interruption without an item has its own saved ID', (t) => {
  const dir = directory(t);
  const report = run();
  const save = saver(dir, report);
  report.suspended = 'paused';
  report.suspendedAt = Date.parse(time);
  save();
  const [id] = ids(dir);
  read(dir, id);
  saver(dir, load(dir))();
  assert.deepEqual(ids(dir), [id]);
  assert.equal(inbox(dir).unread, 0);
  assert.equal(inbox(dir).messages[0].text, 'Run paused');
});

test('same-start runs survive archive rotation and profile isolation', (t) => {
  const dir = directory(t), other = directory(t);
  const one = start(dir);
  one.report.finished = time;
  one.save();
  const first = ids(dir);
  read(dir, ...first);
  const two = start(dir);
  two.report.finished = time;
  two.save();
  assert.notEqual(archiveName(one.report), archiveName(two.report));
  persist(run(), dir);
  assert.equal(ids(dir).length, 4);
  assert.equal(inbox(dir).unread, 2);
  persist(one.report, other);
  assert.equal(inbox(other).unread, 2);
  put(other, { ...two.report, binding: 'another-profile' });
  assert.deepEqual(ids(other), first);
  assert.throws(() => read(other, ...ids(dir)), /Unknown message/);
  assert.equal(inbox(other).unread, 2);
});

test('a selection cannot claim a replacement owner or consume a concurrent arrival', (t) => {
  const dir = directory(t);
  const { report, item, save } = start(dir);
  const history = historyReader(dir);
  const [first] = history().messages;
  checkLocal(item, save);
  updateInbox('read', { ids: [first.id] }, dir, history);
  assert.equal(history().unread, 2);
  const selected = history().messages.find((m) => m.text === 'Local checks passed');
  const valid = history().messages.find((m) => m.text === 'Running local checks');
  const snapshot = inboxPage(history());
  const confirm = updateInbox('read', { prepare: snapshot.version, count: 2 }, dir, history);
  const old = structuredClone(report);
  report.events.at(-1).resultId = crypto.randomUUID();
  save();
  assert.throws(() => updateInbox('read', confirm, dir, history), /Unknown message/);
  assert.ok(history().messages[history().positions.get(valid.id)].unread);
  for (const ids of [[valid.id, selected.id], [valid.id, valid.id], [valid.id, '../latest.json']])
    assert.throws(() => updateInbox('read', { ids }, dir, history), /Unknown message/);
  assert.equal(history().unread, 2);
  // Two valid copies disagree on the owner of a source. Neither copy
  // can authorize a single or a bulk read.
  put(dir, old, archiveName(old));
  const beforeConflict = history();
  const conflicting = updateInbox('read', { prepare: beforeConflict.version, count: beforeConflict.unread }, dir, history);
  const moved = structuredClone(report);
  moved.items[0].attemptId = crypto.randomUUID();
  for (const e of moved.events) e.attemptId = moved.items[0].attemptId;
  put(dir, moved);
  assert.throws(() => updateInbox('read', conflicting, dir, history), /Unknown message/);
  assert.throws(() => updateInbox('read', { ids: [valid.id] }, dir, history), /Unknown message/);
  assert.ok(!history().positions.has(first.id));
  rmSync(join(dir, archiveName(old)));
  assert.ok(inbox(dir).messages.every((m) => m.unread));
  assert.throws(() => read(dir, first.id), /Unknown message/);
});

test('a crash after the durable write never replays alerts, even if history grows at the front', (t) => {
  const dir = directory(t);
  updateInbox('alerts', { enabled: true }, dir);
  const { report, item } = start(dir);
  const sent = [];
  const crash = reportSaver(report, localSave(report, (r) => {
    persist(r, dir);
    throw Error('after save');
  }, dir, (text) => sent.push(text)), () => assert.fail('premature publication'));
  item.status = 'blocked';
  assert.throws(crash, /after save/);
  const saved = load(dir);
  assert.ok(validId(saved.events.at(-1).messageId));
  const save = saver(dir, saved, (text) => {
    assert.ok(validId(load(dir).summaryId));
    sent.push(text);
  });
  save();
  saved.events.unshift({ ...saved.events[0], stage: 'triage', messageId: crypto.randomUUID() });
  save();
  assert.deepEqual(sent, []);
  saved.finished = time;
  save();
  save();
  saver(dir, load(dir), (text) => sent.push(text))();
  assert.deepEqual(sent, ['Batch complete']);
  assert.equal(inbox(dir).messages.filter((m) => m.text === 'Work blocked').length, 1);
});

test('old and new messages coexist without sharing receipts or rewriting the older report', (t) => {
  const dir = directory(t);
  const legacy = {
    binding: fingerprint, started: time, items: [issue()],
    events: [{ number: 7, time, stage: 'claim', status: 'running' }],
  };
  const file = archiveName(legacy);
  put(dir, legacy, file);
  const [old] = ids(dir);
  read(dir, old);
  const { report } = start(dir);
  const box = inbox(dir);
  assert.equal(box.unread, 1);
  assert.equal(box.messages.length, 2);
  assert.equal(box.messages.find((m) => !m.unread).id, old);
  assert.equal(readFileSync(join(dir, file), 'utf8'), JSON.stringify(legacy));
  const fresh = box.messages.find((m) => m.unread).id;
  for (const broken of [{ ...report, messageVersion: 2 }, { ...report, runId: undefined },
    { ...report, events: [{ ...report.events[0], messageId: 'invalid' }] }]) {
    put(dir, broken);
    assert.deepEqual(ids(dir), [old]);
    assert.throws(() => read(dir, fresh), /Unknown message/);
  }
  put(dir, report);
  assert.equal(inbox(dir).unread, 1);
});

test('denied delivery and a repeated event do not consume a later alert', (t) => {
  const dir = directory(t);
  updateInbox('alerts', { enabled: true }, dir);
  const { report, item } = start(dir);
  const sent = [];
  const checkpoint = localSave(report, (r) => persist(r, dir), dir, (message) => {
    sent.push(message);
    throw Error('denied');
  });
  const save = reportSaver(report, checkpoint, () => {});
  item.status = 'stopped';
  save();
  checkpoint(report.events.at(-1));
  report.suspended = 'stopped';
  report.suspendedAt = Date.parse(time);
  save();
  const saved = load(dir);
  const resumed = resumeReport(saved, controlStatus(saved, false, () => undefined), false);
  const next = saver(dir, resumed, (message) => sent.push(message));
  resumed.items[0].status = 'running';
  next([], { restoring: true });
  resumed.items[0].status = 'stopped';
  next();
  assert.deepEqual(sent, ['Work stopped', 'Work stopped']);
  assert.equal(inbox(dir).messages.filter((m) => m.text === 'Work stopped').length, 2);
});

test('a blocked issue does not suppress a subsequent batch failure', (t) => {
  const dir = directory(t);
  updateInbox('alerts', { enabled: true }, dir);
  const report = run();
  const sent = [];
  const save = saver(dir, report, (text) => sent.push(text));
  report.items.push({ ...issue(), status: 'blocked' });
  save();
  report.items.push({ ...issue(), number: 8 });
  save();
  report.items[1].status = 'human-review';
  save();
  report.failedRun = true;
  report.finished = time;
  save();
  save();
  saver(dir, load(dir), (text) => sent.push(text))();
  assert.deepEqual(sent, ['Work stopped', 'Run stopped']);
});
