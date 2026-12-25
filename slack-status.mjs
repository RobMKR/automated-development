import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check, web } from './github.mjs';
import { names, prefix } from './issue-selector.mjs';
import { slackChannel, slackTeam, home, verifiedSlack } from './reporter.mjs';

const dir = join(home, 'pickups');
const emoji = {
  running: 'gear',
  'needs-input': 'hourglass_flowing_sand',
  ready: 'inbox_tray',
  blocked: 'no_entry',
  stopped: 'octagonal_sign',
  draft: 'memo',
  done: 'white_check_mark',
};

function pickupPath(folder, parent) {
  check(/^\d{10}\.\d{6}$/.test(parent), 'Invalid pickup timestamp');
  return join(folder, parent + '.json');
}

export function trackPickup(number, parent, folder = dir) {
  check(Number.isSafeInteger(number) && number > 0, 'Invalid pickup issue');
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(pickupPath(folder, parent), JSON.stringify({ number, parent }), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
}

export function issueStatus(issue, item) {
  if (issue.state === 'closed') return issue.state_reason === 'completed' ? 'done' : 'stopped';
  const states = names(issue).filter((l) => l.startsWith(prefix));
  if (states.length > 1) return; // A label change is in progress.
  const state = states[0]?.slice(prefix.length);
  if (state === 'ready' || state === 'needs-input') return state;
  if (['stopped', 'paused'].includes(item?.status) && ['running', 'review', 'blocked'].includes(state))
    return 'stopped';
  if (state === 'blocked') return 'blocked';
  if (state === 'review' && item?.status === 'draft') return 'draft';
  if (state === 'running' || state === 'review') return 'running';
  return 'stopped';
}

// Prefer the first thread even if older runner versions started additional threads.
// If verification fails, let the caller report the error rather than fork the discussion.
export async function originalPickup(number, folder = dir, request) {
  let files;
  try {
    files = readdirSync(folder);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  for (const file of files.filter((f) => /^\d{10}\.\d{6}\.json$/.test(f)).sort()) {
    const record = JSON.parse(readFileSync(join(folder, file), 'utf8'));
    if (record.number !== number) continue;
    check(file === record.parent + '.json', 'Mismatched pickup');
    await readPickup(record, request);
    return record.parent;
  }
}

// Never reuse or update a reply, a human post, another bot's message or another issue's pickup.
async function readPickup({ number, parent }, request) {
  check(
    Number.isSafeInteger(number) && number > 0 && /^\d{10}\.\d{6}$/.test(parent),
    'Invalid pickup status',
  );
  const channel = slackChannel;
  const { api, auth } = await verifiedSlack(channel, request);
  const result = await api('conversations.replies', { channel, ts: parent, limit: 1 });
  const root = result.messages?.[0];
  const lead = 'Picked up <' + web + '/issues/' + number + '|#' + number + '>';
  const struck = root?.text?.startsWith('~') && root.text.endsWith('~');
  const text = struck ? root.text.slice(1, -1) : root?.text;
  check(
    root?.ts === parent &&
      (!root.thread_ts || root.thread_ts === parent) &&
      auth.user_id &&
      root.user === auth.user_id &&
      root.bot_id === auth.bot_id &&
      (!root.team || root.team === slackTeam) &&
      (text === lead || text?.startsWith(lead + ' · ')) &&
      !/[<>@~\r\n]/.test(text.slice(lead.length)),
    'Unverified pickup message',
  );
  return { channel, api, auth, root, struck, text };
}

export async function markPickup(record, next, request) {
  check(Object.hasOwn(emoji, next), 'Invalid pickup status');
  const { parent, status } = record;
  const { channel, api, auth, root, struck, text } = await readPickup(record, request);
  const target = emoji[next];
  const mine = new Set(
    (root.reactions ?? []).filter((r) => r.users?.includes(auth.user_id)).map((r) => r.name),
  );
  if (!mine.has(target)) await api('reactions.add', { channel, timestamp: parent, name: target });
  // Slack can truncate the users list. Remove only the bot's own previous status.
  if (Object.hasOwn(emoji, status)) mine.add(emoji[status]);
  for (const name of mine) {
    if (name !== target && Object.values(emoji).includes(name))
      await api('reactions.remove', { channel, timestamp: parent, name });
  }
  if (struck !== (next === 'done')) {
    const updated = await api('chat.update', {
      channel,
      ts: parent,
      text: next === 'done' ? '~' + text + '~' : text,
      mrkdwn: true,
      unfurl_links: false,
      unfurl_media: false,
    });
    check(updated.channel === channel && updated.ts === parent, 'Slack edit not confirmed');
  }
}

const active = new Map();
export function setPickup(number, parent, next, folder = dir, request) {
  const path = pickupPath(folder, parent);
  const task = (active.get(path) ?? Promise.resolve())
    .catch(() => {})
    .then(async () => {
      const record = JSON.parse(readFileSync(path, 'utf8'));
      check(record.number === number && record.parent === parent, 'Mismatched pickup');
      if (record.status === next) return;
      await markPickup(record, next, request);
      const tmp = path + '.' + process.pid;
      writeFileSync(tmp, JSON.stringify({ ...record, status: next }), { mode: 0o600 });
      renameSync(tmp, path);
    });
  active.set(path, task);
  return task.finally(() => {
    if (active.get(path) === task) active.delete(path);
  });
}

export async function syncPickups(issues, items = [], folder = dir, request) {
  let files;
  try {
    files = readdirSync(folder);
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  const byNumber = new Map(issues.filter((i) => !i.pull_request).map((i) => [i.number, i]));
  let failed = false;
  for (const f of files.filter((f) => /^\d{10}\.\d{6}\.json$/.test(f))) {
    try {
      const { number, parent, status } = JSON.parse(readFileSync(join(folder, f), 'utf8'));
      const issue = byNumber.get(number);
      if (!issue || f !== parent + '.json') continue;
      const next = issueStatus(
        issue,
        items.find((i) => i.number === number),
      );
      if (next && next !== status) await setPickup(number, parent, next, folder, request);
    } catch {
      failed = true;
    }
  }
  if (failed) throw Error('Some pickup reactions could not be synchronized');
}
