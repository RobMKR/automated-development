import { indexReviewBudgets } from './review-guard.mjs';
import { archiveName, archivePattern } from './message-ids.mjs';
import { settings, stateDir } from './settings.mjs';
import {
  readdirSync,
  linkSync,
  lstatSync,
  mkdirSync,
  writeFileSync,
  renameSync,
  readFileSync,
  existsSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { constants, openSync, closeSync, fstatSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { claimWriter, withControlLock } from './writer.mjs';
import { check, web } from './github.mjs';
import { controlStatus, intentFile, protocol } from './run-controls.mjs';
import { threadMessage } from './slack-threads.mjs';

export { claimWriter };
export const home = stateDir;
const envFile = join(home, '.env');
const envHint = envFile;

export function provisionEnv(path = envFile) {
  try {
    writeFileSync(path, 'SLACK_BOT_TOKEN=\n', { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
  }
}

// Parse privately so workers, the dashboard UI and child processes never inherit the token.
export function readSlackSettings(path = envFile) {
  let fd, settings;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 16384)
      throw Error();
    settings = parseEnv(readFileSync(fd, 'utf8'));
  } catch {
    throw Error('Check that ' + envHint + ' is a private file owned by you (chmod 600).');
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  const { SLACK_BOT_TOKEN: token, SLACK_NOTIFY_USER_ID: recipient } = settings;
  check(/^xoxb-[\w-]+$/.test(token), 'Set SLACK_BOT_TOKEN in ' + envHint + ' or turn off Report to Slack.');
  check(!recipient || /^U[A-Z0-9]{8,20}$/.test(recipient), 'Check SLACK_NOTIFY_USER_ID in ' + envHint);
  const answers = settings.SLACK_ANSWERS === 'true';
  check(!answers || recipient, 'Set SLACK_NOTIFY_USER_ID for Slack answers');
  return { token, recipient, answers };
}
const file = join(home, 'latest.json');
const lock = join(home, 'runner.lock');
const stopFile = join(home, 'stop');
export function running() {
  if (!existsSync(lock)) return false;
  const pid = Number(readFileSync(lock, 'utf8'));
  check(Number.isSafeInteger(pid) && pid > 1, 'Invalid runner lock');
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    if (e.code === 'ESRCH') return false;
    throw e;
  }
}
export const commands = intentFile(home);
export function lastRun() {
  try {
    return latest();
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
export function requestControl(action, id) {
  return withControlLock(home, () => sendControl(action, id));
}
function sendControl(action, id) {
  check(running(), 'No active local run');
  const report = latest();
  if (report.protocol !== protocol) {
    check(action === 'stop' && !id, 'This worker predates checkpoints. New controls apply on the next run.');
    writeFileSync(stopFile, 'stop', { mode: 0o600 });
    return;
  }
  const state = controlStatus(report, true, commands.read);
  check(
    state.id && (!id || id === state.id) && state.mode !== 'stopping',
    'Run changed. Refresh the dashboard.',
  );
  commands.write(state.id, action);
}
// SQLite releases the exclusive lock even on a crash. Keep the PID marker for
// controls and compatibility with existing dashboard processes.
export function acquire(control, current = () => undefined, initialize = () => {}) {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const unlock = claimWriter(home);
  try {
    withControlLock(home, () => {
      check(!running(), 'Another Automation run is active');
      if (existsSync(lock)) unlinkSync(lock);
      if (existsSync(stopFile)) unlinkSync(stopFile);
      initialize();
      // Publish the PID only when controls can target the new session.
      const temp = lock + '.' + crypto.randomUUID();
      try {
        writeFileSync(temp, String(process.pid), { flag: 'wx', mode: 0o600, flush: true });
        linkSync(temp, lock);
      } finally {
        if (existsSync(temp)) unlinkSync(temp);
      }
    });
  } catch (error) {
    unlock();
    throw error;
  }
  const timer = setInterval(() => {
    try {
      if (existsSync(stopFile) || commands.read(current()) === 'stop') control.abort(Error('Stop requested'));
    } catch {
      control.abort(Error('Unable to read run controls. Inspect the saved command.'));
    }
  }, 1000);
  return () => {
    clearInterval(timer);
    try {
      if (readFileSync(lock, 'utf8') === String(process.pid)) unlinkSync(lock);
    } finally {
      unlock();
    }
  };
}
// Publish complete archives without ever overwriting a different snapshot.
// Both this path and recovery run under the existing exclusive writer lock.
function archiveFinished(dir, report, snapshot) {
  const archive = join(dir, archiveName(report));
  if (!existsSync(archive)) {
    const temp = archive + '.' + crypto.randomUUID();
    try {
      writeFileSync(temp, snapshot, { flag: 'wx', mode: 0o600, flush: true });
      linkSync(temp, archive);
    } finally {
      if (existsSync(temp)) unlinkSync(temp);
    }
  } else {
    check(lstatSync(archive).isFile() && readFileSync(archive, 'utf8') === snapshot,
      'Conflicting run archive. Inspect the finished checkpoint before continuing.');
  }
  indexReviewBudgets(dir, report);
}

const initialized = new WeakMap();
export function persist(report, dir = home) {
  const target = join(dir, 'latest.json');
  // A crash can leave a finished checkpoint as the only copy. Repair it
  // before the first write of a new session, even if the budget index failed.
  const first = initialized.get(report) !== target;
  if (first) {
    if (existsSync(target)) {
      const snapshot = readFileSync(target, 'utf8');
      const prior = JSON.parse(snapshot);
      if (prior.finished) archiveFinished(dir, prior, snapshot);
    }
  }
  const temp = target + '.' + process.pid;
  const snapshot = JSON.stringify(report, null, 2) + '\n';
  writeFileSync(temp, snapshot, { mode: 0o600, flush: first || !!report.finished });
  renameSync(temp, target);
  if (first) initialized.set(report, target);
  if (report.finished) archiveFinished(dir, report, snapshot);
}
export function latest() {
  return JSON.parse(readFileSync(file, 'utf8'));
}
// A newer batch may have replaced latest.json since an issue was paused.
export function pausedAttempts(numbers, dir = home, legacyOnly = false, acceptReport = () => true, tiedAttempt) {
  const pending = new Set(numbers);
  const attempts = new Map();
  if (!pending.size || !existsSync(dir)) return attempts;
  const archives = readdirSync(dir)
    .filter((name) => archivePattern.test(name))
    .sort()
    .reverse();
  // Only a verified local queue record can distinguish tied questions.
  // Never replace latest.json or look through an incompatible newer copy.
  const tied = new Set();
  let stamp;
  for (const name of ['latest.json', ...archives]) {
    const group = name.slice(0, 24);
    if (stamp !== group) tied.clear();
    stamp = group;
    if (!pending.size && !tied.size) break;
    const path = join(dir, name);
    if (!existsSync(path)) continue;
    try {
      const report = JSON.parse(readFileSync(path, 'utf8'));
      for (const item of report.items) {
        if (!pending.delete(item.number)) {
          if (tied.has(item.number)) {
            const prior = attempts.get(item.number);
            attempts.set(item.number, prior && acceptReport(report) ? tiedAttempt(prior, item) : null);
          }
          continue;
        }
        if (tiedAttempt && name !== 'latest.json') tied.add(item.number);
        // Distinguish an incompatible newer attempt from no history at all.
        // Neither its details nor a superseded attempt can authorize a retry.
        if (!acceptReport(report)) attempts.set(item.number, null);
        else if (!legacyOnly || (report.protocol === undefined && report.finished))
          attempts.set(item.number, item);
      }
    } catch {
      // Unknown history must not authorize a retry from an older report.
      for (const n of tied) attempts.set(n, null);
      break;
    }
  }
  return attempts;
}

export function summary(report) {
  const lines = [
    'Automated Development · ' + (report.stop ?? 'running'),
    'Weekly remaining ' +
      (report.remainingPercent ?? '?') +
      '% · Mac battery ' +
      (report.batteryPercent ?? '?') +
      '%',
  ];
  for (const item of report.items) {
    lines.push(
      '#' + item.number + ' ' + item.status + ' ' + (item.prUrl || item.url) + ' ' + (item.merge ?? ''),
    );
    if (item.reason) lines.push(item.reason);
    if (item.path) lines.push(item.path);
    if (item.sync) lines.push(...item.sync);
  }
  for (const s of report.skipped) lines.push('#' + s.number + ' skipped · ' + s.reason);
  if (report.slack) lines.push('Slack: ' + report.slack);
  return lines.join('\n') + '\n' + file;
}

// Do not accept a workspace, webhook URL, bot token or Slack host from issue content.
export const slackChannel = settings.slack?.channel;
export const slackTeam = settings.slack?.team;
export function checkChannel(channel, id) {
  check(
    id === slackChannel &&
      channel?.id === id &&
      channel.name === settings.slack?.name &&
      channel.context_team_id === slackTeam &&
      channel.is_channel === true &&
      channel.is_member === true &&
      channel.is_archived === false &&
      ['is_shared', 'is_org_shared', 'is_ext_shared', 'is_pending_ext_shared'].every(
        (k) => channel[k] === false,
      ) &&
      [channel.shared_team_ids, channel.connected_team_ids, channel.pending_connected_team_ids].every(
        (list) => list === undefined || (Array.isArray(list) && list.every((t) => t === slackTeam)),
      ),
    'Slack destination is not a verified, unshared Automation channel',
  );
}
export function slackText(report) {
  const lines = [settings.repo + ' · run complete'];
  for (const status of ['merged', 'draft', 'needs-input', 'blocked', 'stopped']) {
    const items = report.items.filter((x) => x.status === status);
    if (items.length)
      lines.push(
        status +
          ' (' +
          items.length +
          ') ' +
          items
            .slice(0, 12)
            .map((i) =>
              Number.isSafeInteger(i.number)
                ? web +
                  '/issues/' +
                  i.number +
                  (Number.isSafeInteger(i.pr) ? ' ' + web + '/pull/' + i.pr : '')
                : '',
            )
            .join(' '),
      );
  }
  lines.push(report.skipped.length + ' skipped');
  return lines.join('\n').slice(0, 3600);
}
export async function slack(channel, report, api) {
  return deliver(channel, report && { text: slackText(report), mrkdwn: false }, api);
}
export async function sendThread(event, item, parent, api, settings = readSlackSettings()) {
  const root = event.stage === 'claim' && event.status === 'running';
  check(root ? parent === undefined : /^\d+\.\d+$/.test(parent), 'Invalid Slack thread');
  return deliver(
    slackChannel,
    {
      text: threadMessage(event, item, settings.recipient, settings.answers),
      mrkdwn: true,
      ...(root ? {} : { thread_ts: parent, reply_broadcast: false }),
    },
    api ?? ((method, data) => slackApi(method, data, settings.token)),
  );
}
export async function verifiedSlack(channel, api) {
  check(slackChannel && slackTeam && channel === slackChannel, 'Configure the exact Slack destination');
  if (!api) {
    const { token } = readSlackSettings();
    api = (method, data) => slackApi(method, data, token);
  }
  const auth = await api('auth.test', {});
  check(auth.team_id === slackTeam && auth.bot_id, 'Refusing non-Automation Slack credentials');
  checkChannel((await api('conversations.info', { channel })).channel, channel);
  return { api, auth };
}
export async function readReplies(parent, settings, request) {
  check(/^\d+\.\d+$/.test(parent) && settings.answers && settings.recipient, 'Slack answers disabled');
  const { api, auth } = await verifiedSlack(
    slackChannel,
    request ?? ((method, data) => slackApi(method, data, settings.token)),
  );
  const messages = [];
  let cursor,
    pages = 0;
  do {
    const page = await api('conversations.replies', {
      channel: slackChannel,
      ts: parent,
      limit: 100,
      ...(cursor ? { cursor } : {}),
    });
    messages.push(...page.messages);
    cursor = page.response_metadata?.next_cursor;
    check(!page.has_more || cursor, 'Incomplete Slack thread');
    check(++pages <= 20 && messages.length <= 1000, 'Long Slack thread requires manual review');
  } while (cursor);
  return { auth, messages };
}
export function answerUrl(ts) {
  check(/^\d{10}\.\d{6}$/.test(ts), 'Invalid Slack answer timestamp');
  return (
    'https://' + settings.slack.workspace + '.slack.com/archives/' + slackChannel + '/p' + ts.replace('.', '')
  );
}

export async function acknowledgeAnswer({ parent, number, answerTs }, result, request) {
  check(/^\d+\.\d+$/.test(parent) && Number.isSafeInteger(number), 'Invalid Slack acknowledgement');
  const link = '<' + web + '/issues/' + number + '|#' + number + '>';
  const answer = answerTs ? '<' + answerUrl(answerTs) + '|answer>' : 'answer';
  const text =
    result === 'queued'
      ? 'Saved your ' + answer + ' on ' + link + ' and requeued it for Astra. No new run was started.'
      : result === 'invalid'
        ? 'I couldn’t save that ' +
          answer +
          '. Send a new `answer:` reply without credentials or workflow headers, up to 4,000 characters.'
        : 'I couldn’t requeue ' +
          link +
          ' from that ' +
          answer +
          '. Check the latest GitHub discussion and queue status.';
  return deliver(slackChannel, { text, thread_ts: parent, reply_broadcast: false, mrkdwn: true }, request);
}
async function deliver(channel, message, request) {
  const { api } = await verifiedSlack(channel, request);
  if (!message) return;
  const result = await api('chat.postMessage', {
    channel,
    ...message,
    unfurl_links: false,
    unfurl_media: false,
  });
  check(result.channel === channel && result.ts, 'Slack acknowledgement missing');
  return result.ts;
}
async function slackApi(method, data, token) {
  const read = ['auth.test', 'conversations.info', 'conversations.replies'].includes(method);
  const url = 'https://slack.com/api/' + method;
  const res = await fetch(read ? url + '?' + new URLSearchParams(data) : url, {
    method: read ? 'GET' : 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json; charset=utf-8' },
    body: read ? undefined : JSON.stringify(data),
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  const obj = await res.json();
  if (
    res.ok &&
    ((method === 'reactions.add' && obj.error === 'already_reacted') ||
      (method === 'reactions.remove' && obj.error === 'no_reaction'))
  )
    return { ok: true };
  check(res.ok && obj.ok === true, 'Slack refused ' + method);
  return obj;
}
