import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { web } from './github.mjs';
import { slackTeam, slackChannel } from './reporter.mjs';
import { postUpdate } from './slack-answers.mjs';
import { slackThreads } from './slack-threads.mjs';
import { trackPickup, setPickup, syncPickups, markPickup, issueStatus } from './slack-status.mjs';

const number = 15,
  parent = '1700000000.000001';
const text = 'Picked up <' + web + '/issues/15|#15> · Billing details';
const auth = { bot_id: 'BBOT', user_id: 'UBOT', team_id: slackTeam };
const channel = {
  name: 'agentic-development',
  id: slackChannel,
  context_team_id: slackTeam,
  is_member: true,
  is_channel: true,
  is_archived: false,
  is_org_shared: false,
  is_ext_shared: false,
  is_shared: false,
  is_pending_ext_shared: false,
};
const issue = (state) => ({ number, state: 'open', labels: [{ name: 'automation:' + state }] });
function fixture(t) {
  const folder = mkdtempSync(join(tmpdir(), 'pickups-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const root = {
    ts: parent,
    user: auth.user_id,
    bot_id: auth.bot_id,
    text,
    team: slackTeam,
    reactions: [
      { name: 'eyes', users: ['UBOT'] },
      { name: 'memo', users: ['UOTHER'] },
    ],
  };
  const writes = [];
  const api = async (method, data) => {
    if (method === 'auth.test') return auth;
    assert.equal(data.channel, slackChannel);
    if (method === 'conversations.info') return { channel };
    if (method === 'conversations.replies') {
      assert.equal(data.ts, parent);
      return { messages: [root] };
    }
    writes.push([method, data.name ?? data.text]);
    if (method === 'chat.update') {
      assert.equal(data.ts, parent);
      assert.equal(data.mrkdwn, true);
      root.text = data.text;
      return { channel: slackChannel, ts: parent };
    }
    assert.equal(data.timestamp, parent);
    if (method === 'reactions.add') root.reactions.push({ name: data.name, users: ['UBOT'] });
    else if (method === 'reactions.remove')
      root.reactions = root.reactions.filter((r) => r.name !== data.name);
    else assert.fail(method);
    return { ok: true };
  };
  trackPickup(number, parent, folder);
  return { root, writes, api, folder };
}

test('a new run resumes the oldest verified pickup and sends no second top-level message', async (t) => {
  const { api, folder, root } = fixture(t);
  trackPickup(17, '1699999999.000002', folder);
  trackPickup(number, '1700000002.000002', folder);
  const posts = [];
  const request = async (method, data) => {
    if (method !== 'chat.postMessage') return api(method, data);
    posts.push(data);
    return { channel: slackChannel, ts: '1700000003.000003' };
  };
  const send = (event, item, ts) => postUpdate(event, item, ts, { folder, request, settings: {} });
  const attempt = async () => {
    const threads = slackThreads(send, 0);
    for (const stage of ['claim', 'triage'])
      threads.enqueue({ stage, status: 'running', number }, { number, title: 'Updated title' });
    return threads.flush();
  };
  await setPickup(number, parent, 'ready', folder, api);
  assert.equal(await attempt(), 0);
  assert.equal(root.reactions.at(-1).name, 'gear');
  assert.equal(await attempt(), 0);
  assert.deepEqual(
    posts.map((p) => [p.thread_ts, p.reply_broadcast]),
    [
      [parent, false],
      [parent, false],
    ],
  );
  root.bot_id = 'BOTHER';
  assert.equal(await attempt(), 2);
  assert.equal(posts.length, 2);
});

test('first pickup persists the bot timestamp for a fresh process', async (t) => {
  const { api, folder } = fixture(t);
  const fresh = join(folder, 'new');
  let posts = 0;
  const request = async (method, data) => {
    if (method !== 'chat.postMessage') return api(method, data);
    assert.equal(data.thread_ts, undefined);
    posts++;
    return { channel: slackChannel, ts: parent };
  };
  for (let i = 0; i < 2; i++)
    assert.equal(
      await postUpdate({ number, stage: 'claim', status: 'running' }, { number }, undefined, {
        folder: fresh,
        request,
        settings: {},
      }),
      parent,
    );
  assert.equal(posts, 1);
});

test('pickup changes from active to waiting to requeued without editing the post or removing human reactions', async (t) => {
  const { root, api, folder, writes } = fixture(t);
  for (const state of ['running', 'needs-input', 'ready', 'ready'])
    await setPickup(number, parent, state, folder, api);
  assert.deepEqual(writes, [
    ['reactions.add', 'gear'],
    ['reactions.add', 'hourglass_flowing_sand'],
    ['reactions.remove', 'gear'],
    ['reactions.add', 'inbox_tray'],
    ['reactions.remove', 'hourglass_flowing_sand'],
  ]);
  assert.equal(root.text, text);
  assert.deepEqual(
    root.reactions.map((r) => r.name),
    ['eyes', 'memo', 'inbox_tray'],
  );
});

test('only completed work gets a check and strikethrough, including on earlier attempts, and reopening restores text', async (t) => {
  const { root, api, folder, writes } = fixture(t);
  const sync = (i, items = []) => syncPickups([i], items, folder, api);
  await sync(issue('blocked'));
  await sync(issue('review'), [{ number, status: 'draft' }]);
  await sync({ number, state: 'closed', state_reason: 'not_planned' });
  assert.equal(root.text, text);
  assert.equal(
    writes.some(([, name]) => name === 'white_check_mark'),
    false,
  );
  const done = { number, state: 'closed', state_reason: 'completed' };
  await sync(done);
  await sync(done);
  assert.equal(root.text, '~' + text + '~');
  assert.equal(writes.filter(([method]) => method === 'chat.update').length, 1);
  assert.equal(root.reactions.at(-1).name, 'white_check_mark');
  await sync(issue('ready'));
  assert.equal(root.text, text);
  assert.equal(root.reactions.at(-1).name, 'inbox_tray');
  assert.equal(
    issueStatus({ labels: [...issue('ready').labels, ...issue('needs-input').labels] }),
    undefined,
  );
});

test('status updates reject wrong bot, foreign channel, replies and unrelated pickups', async (t) => {
  for (const change of [
    { bot_id: 'BOTHER' },
    { user: 'UOTHER' },
    { team: 'OTHER' },
    { thread_ts: '1700000000.000002' },
    { text: text.replace('15', '16') },
    { text: 'Other message' },
  ]) {
    const { root, writes, api } = fixture(t);
    Object.assign(root, change);
    await assert.rejects(markPickup({ number, parent }, 'done', api), /Unverified/);
    assert.deepEqual(writes, []);
  }
  await assert.rejects(
    markPickup({ number, parent }, 'done', async () => ({ ...auth, team_id: 'OTHER' })),
    /non-Automation/,
  );
  await assert.rejects(
    markPickup({ number, parent }, 'done', async (method) =>
      method === 'auth.test' ? auth : { channel: { ...channel, is_shared: true } },
    ),
    /unshared/,
  );
});

test('a failed edit retries without duplicating the check or the parent', async (t) => {
  const { root, api, folder, writes } = fixture(t);
  const offline = (method, data) => {
    if (method === 'chat.update') throw Error('offline');
    return api(method, data);
  };
  await assert.rejects(setPickup(number, parent, 'done', folder, offline), /offline/);
  await setPickup(number, parent, 'done', folder, api);
  assert.equal(root.text, '~' + text + '~');
  assert.deepEqual(
    writes.map(([method]) => method),
    ['reactions.add', 'chat.update'],
  );
});
