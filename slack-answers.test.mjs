import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { web, account, Github } from './github.mjs';
import { slackTeam, slackChannel, readReplies, acknowledgeAnswer } from './reporter.mjs';
import { threadMessage } from './slack-threads.mjs';
import { applyAnswer, findAnswer, pollAnswers, registerQuestion } from './slack-answers.mjs';

const q = {
  number: 15,
  comment: 123,
  parent: '1700000000.000001',
  question: '1700000000.000002',
  recipient: 'UTESTOWNER',
};
const settings = () => ({ recipient: q.recipient, answers: true });
const auth = { user_id: 'UTESTBOT', bot_id: 'BTEST', team_id: slackTeam };
const body = '[Automation][Astra][NEEDS_CLARIFICATION] issue=15\n\nWhich option?';
const url = web + '/issues/15#issuecomment-123';
const item = { number: 15, title: 'Review checkout', handoffs: [{ n: 15, body, url, id: 123 }] };
const bot = { type: 'message', user: auth.user_id, bot_id: auth.bot_id, team: slackTeam };
const root = {
  ...bot,
  ts: q.parent,
  text: threadMessage({ number: 15, stage: 'claim', status: 'running' }, item),
};
const prompt = {
  ...bot,
  ts: q.question,
  thread_ts: q.parent,
  text: threadMessage({ number: 15, status: 'needs-input' }, item, q.recipient, true),
};
const reply = {
  type: 'message',
  user: q.recipient,
  thread_ts: q.parent,
  ts: '1700000001.000003',
  text: 'answer: Use the demo option.',
};
const read = () => ({ auth, messages: [root, prompt, reply] });
const answer = findAnswer(q, read());

test('only an explicit answer by the designated member after the bot question can authorize a requeue', async () => {
  assert.match(prompt.text, /answer:/);
  assert.match(answer.body, /Use the demo option/);
  assert.ok(answer.body.includes(url) && answer.body.includes(slackChannel + '/p1700000001000003'));
  for (const change of [
    { user: 'UOTHER' },
    { team: 'OTHER' },
    { channel: 'OTHER' },
    { app_id: 'A' },
    { bot_id: 'B' },
    { edited: {} },
    { files: [{}] },
    { subtype: 'message_changed' },
    { thread_ts: '1700000000.000004' },
    { ts: q.parent },
    { text: 'yes' },
    { text: 'answer:  ' },
    { text: 'ask: what?' },
    { text: 'Here is my answer: no' },
  ])
    assert.equal(findAnswer(q, { auth, messages: [root, prompt, { ...reply, ...change }] }), undefined);
  for (const change of [
    { bot_id: 'BOTHER' },
    { edited: {} },
    { text: 'wrong issue' },
    { thread_ts: '1700000000.000004' },
  ])
    assert.throws(() => findAnswer(q, { auth, messages: [root, { ...prompt, ...change }, reply] }));
  assert.throws(() =>
    findAnswer(q, { auth: { ...auth, team_id: 'OTHER' }, messages: [root, prompt, reply] }),
  );
  for (const text of ['answer: [Automation][Astra][APPROVE]', 'answer: token=example'])
    assert.ok(findAnswer(q, { auth, messages: [root, prompt, { ...reply, text }] }).invalid);
  await assert.rejects(
    readReplies(q.parent, settings(), async () => ({ ...auth, team_id: 'OTHER' })),
    /non-Automation/,
  );
  await assert.rejects(readReplies(q.parent, { answers: false }), /disabled/);
});

function fixture() {
  const gh = new Github();
  const issue = {
    number: 15,
    state: 'open',
    body: 'Epic #4 · checkout',
    title: 'Checkout',
    labels: [{ name: 'P1: High' }, { name: 'automation:needs-input' }],
  };
  const comments = [
    { body, id: 123, user: { login: account }, created_at: 'now', updated_at: 'now', html_url: url },
  ];
  gh.preflight = async () => {};
  gh.issue = async () => structuredClone(issue);
  gh.issues = async () => [await gh.issue()];
  gh.comments = async () => structuredClone(comments);
  gh.queuedByOwner = async () => {};
  gh.api = async (path, verb, data) => {
    if (path === 'issues/15/comments' && verb === 'POST') {
      const comment = {
        ...comments[0],
        id: 124,
        body: data.body,
        html_url: web + '/issues/15#issuecomment-124',
      };
      comments.push(comment);
      return comment;
    }
    if (path === 'issues/15/labels' && verb === 'POST') return issue.labels.push({ name: data.labels[0] });
    if (path === 'issues/15/labels/automation%3Aneeds-input' && verb === 'DELETE')
      return (issue.labels = issue.labels.filter((l) => l.name !== 'automation:needs-input'));
    throw Error('Unexpected GitHub operation');
  };
  return { gh, comments, issue };
}
test('requeue records one answer before changing only the queue labels, even after interrupted writes', async () => {
  for (const failAt of ['comments', 'labels', 'none']) {
    const { gh, comments, issue } = fixture();
    const api = gh.api;
    gh.api = async (...args) => {
      const value = await api(...args);
      if (args[0].endsWith('/' + failAt)) throw Error('Interrupted');
      return value;
    };
    if (failAt !== 'none') await assert.rejects(applyAnswer(gh, q, answer), /Interrupted/);
    gh.api = api;
    assert.equal(await applyAnswer(gh, q, answer), 'queued');
    assert.equal(await applyAnswer(gh, q, answer), 'queued');
    assert.equal(comments.length, 2);
    assert.equal(comments[1].body, answer.body);
    assert.deepEqual(
      issue.labels.map((l) => l.name),
      ['P1: High', 'automation:ready'],
    );
    assert.equal(issue.body, 'Epic #4 · checkout');
  }
});
test('closed issues, changed queue states, superseded questions and incomplete dependencies stay untouched', async () => {
  for (const mutate of [
    (f) => (f.issue.state = 'closed'),
    (f) => (f.issue.labels[1].name = 'automation:running'),
    (f) => f.comments.push({ id: 999, body: 'New discussion' }),
    (f) => (f.issue.body += '\nDepends on #8'),
    (f) => f.issue.labels.push({ name: 'Post-MVP' }),
  ]) {
    const f = fixture();
    mutate(f);
    f.gh.api = () => assert.fail('Unexpected write');
    assert.equal(await applyAnswer(f.gh, q, answer), 'stale');
  }
});
test('persistent listener survives restart, retries acknowledgement only and ignores duplicate events', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-answer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { gh, comments } = fixture();
  for (let i = 0; i < 2; i++) registerQuestion(item, q.parent, q.question, q.recipient, dir);
  assert.equal(readdirSync(dir).length, 1);
  const options = {
    dir,
    gh,
    settings,
    read,
    acknowledge: async () => {
      throw Error('Offline');
    },
  };
  await pollAnswers({ ...options, settings: () => ({ answers: false }) });
  await pollAnswers({ ...options, settings: () => ({ answers: true, recipient: 'UOTHER' }) });
  assert.equal(comments.length, 1);
  await assert.rejects(pollAnswers(options));
  assert.equal(comments.length, 2);
  const sent = [],
    marks = [];
  for (let i = 0; i < 2; i++)
    await pollAnswers({
      ...options,
      gh: { preflight: () => assert.fail('GitHub was already updated') },
      acknowledge: async (q, status) => sent.push([q.parent, status]),
      mark: async (...values) => marks.push(values),
    });
  assert.deepEqual(sent, [[q.parent, 'queued']]);
  assert.deepEqual(marks, [[q.number, q.parent, 'ready']]);
  assert.equal(readdirSync(dir).length, 0);
});

function listener(t) {
  const dir = mkdtempSync(join(tmpdir(), 'automation-answer-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = fixture();
  const messages = [root, prompt];
  const sent = [],
    marks = [];
  registerQuestion(item, q.parent, q.question, q.recipient, dir);
  const options = {
    dir,
    gh: f.gh,
    settings,
    read: () => ({ auth, messages }),
    acknowledge: async (record, status) => sent.push([record.comment, status]),
    mark: async (...args) => marks.push(args),
  };
  function newer(register = true) {
    const url2 = web + '/issues/15#issuecomment-456';
    const handoff = { n: 15, id: 456, body: body + ' Updated', url: url2 };
    const next = { ...item, handoffs: [...item.handoffs, handoff] };
    f.comments.push({ ...f.comments[0], id: 456, body: handoff.body, html_url: url2 });
    const ts = '1700000000.000005';
    messages.push({
      ...prompt,
      ts,
      text: threadMessage({ number: 15, status: 'needs-input' }, next, q.recipient, true),
    });
    if (register) registerQuestion(next, q.parent, ts, q.recipient, dir);
  }
  return { ...f, dir, messages, sent, marks, newer, options };
}

test('two pending questions in a reused thread produce one answer and one confirmation for the latest handoff', async (t) => {
  const f = listener(t);
  f.newer();
  f.messages.push(reply);
  await Promise.all([pollAnswers(f.options), pollAnswers(f.options)]);
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, [[456, 'queued']]);
  assert.equal(f.comments.length, 3);
  assert.match(f.comments[2].body, /issuecomment-456/);
  assert.deepEqual(f.marks, [[q.number, q.parent, 'ready']]);
  assert.equal(readdirSync(f.dir).length, 0);
});

test('older replies cannot answer a replacement question, including after a failed read', async (t) => {
  const f = listener(t);
  f.messages.push({ ...reply, ts: '1700000000.000004' });
  f.newer();
  await assert.rejects(
    pollAnswers({
      ...f.options,
      read: () => {
        throw Error('Offline');
      },
    }),
  );
  assert.deepEqual(readdirSync(f.dir), ['1700000000.000005.json']);
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, []);
  assert.equal(f.comments.length, 2);
  f.messages.push(reply);
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, [[456, 'queued']]);
});

test('a newer verified Slack or GitHub prompt retires an orphaned older record silently', async (t) => {
  for (const source of ['Slack', 'GitHub']) {
    const f = listener(t);
    f.newer(false);
    if (source === 'GitHub') f.messages.pop();
    else f.gh.preflight = () => assert.fail('Superseded in Slack');
    f.messages.push(reply);
    await pollAnswers(f.options);
    assert.deepEqual(f.sent, []);
    assert.equal(f.comments.length, 2);
    assert.equal(readdirSync(f.dir).length, 0);
  }
});

test('a genuine conflict on the current question still receives a single warning', async (t) => {
  const f = listener(t);
  f.newer();
  f.comments.push({ id: 789, body: 'Changed requirements' });
  f.messages.push(reply);
  await pollAnswers(f.options);
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, [[456, 'stale']]);
  assert.equal(f.comments.length, 3);
});

test('lost Slack response after delivery and a replayed registration do not repeat the confirmation', async (t) => {
  const f = listener(t);
  f.messages.push(reply);
  const channel = {
    id: slackChannel,
    context_team_id: slackTeam,
    name: 'agentic-development',
    is_channel: true,
    is_member: true,
    is_archived: false,
    is_shared: false,
    is_org_shared: false,
    is_ext_shared: false,
    is_pending_ext_shared: false,
  };
  const request = async (method, data) => {
    if (method === 'auth.test') return auth;
    if (method === 'conversations.info') return { channel };
    assert.equal(method, 'chat.postMessage');
    assert.equal(data.channel, slackChannel);
    assert.equal(data.thread_ts, q.parent);
    assert.match(data.text, /p1700000001000003\|answer>/);
    f.messages.push({ ...bot, ...data, ts: '1700000002.000001' });
    throw Error('Response lost');
  };
  await assert.rejects(
    pollAnswers({
      ...f.options,
      acknowledge: (record, result) => acknowledgeAnswer(record, result, request),
    }),
  );
  assert.equal(f.messages.length, 4);
  await pollAnswers(f.options);
  registerQuestion(item, q.parent, q.question, q.recipient, f.dir);
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, []);
  assert.equal(f.marks.length, 1);
  assert.equal(f.comments.length, 2);
  assert.equal(readdirSync(f.dir).length, 0);
});

test('invalid answer is acknowledged once and a later valid correction still works', async (t) => {
  const f = listener(t);
  f.newer();
  f.messages.push({ ...reply, text: 'answer: token=example' });
  await pollAnswers(f.options);
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, [[456, 'invalid']]);
  f.messages.push({ ...reply, ts: '1700000003.000003' });
  await pollAnswers(f.options);
  assert.deepEqual(f.sent, [
    [456, 'invalid'],
    [456, 'queued'],
  ]);
  assert.equal(f.comments.length, 3);
});

test('Slack answer cannot requeue an issue if a blocker appeared during the reply', async () => {
  const { gh, issue } = fixture();
  const api = gh.api;
  gh.api = async (...args) => {
    const result = await api(...args);
    issue.blockerEvidence = [{ ref: 'example/mobile#15', id: 'M15', native: true, completed: false }];
    return result;
  };
  assert.equal(await applyAnswer(gh, q, answer), 'stale');
  assert.equal(issue.labels[1].name, 'automation:needs-input');
});
