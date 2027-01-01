import { mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { Github, check, cleanReport, web, verifyComment } from './github.mjs';
import { eligibility, names, prefix } from './issue-selector.mjs';
import { originalPickup, trackPickup, setPickup } from './slack-status.mjs';
import {
  home,
  readSlackSettings,
  sendThread,
  readReplies,
  acknowledgeAnswer,
  answerUrl,
  slackChannel,
  slackTeam,
} from './reporter.mjs';

const directory = join(home, 'clarifications');
const timestamp = (t) => typeof t === 'string' && /^\d{10}\.\d{6}$/.test(t);
const header = (n) => '[Automation][Astra][NEEDS_CLARIFICATION] issue=' + n + '\n\n';

// Only register a question after the verified bot and GitHub both acknowledged it.
export function registerQuestion(item, parent, question, recipient, dir = directory) {
  const n = item.number;
  const note = item.handoffs.findLast((h) => h.n === n && h.body.startsWith(header(n)));
  check(
    Number.isSafeInteger(n) &&
      n > 0 &&
      Number.isSafeInteger(note?.id) &&
      note.url === web + '/issues/' + n + '#issuecomment-' + note.id &&
      timestamp(parent) &&
      timestamp(question) &&
      question > parent &&
      recipient,
    'Unverified clarification',
  );
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const path = join(dir, question + '.json');
  try {
    writeFileSync(path, JSON.stringify({ number: n, comment: note.id, parent, question, recipient }), {
      flag: 'wx',
      mode: 0o600,
    });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
}
export async function postUpdate(
  event,
  item,
  parent,
  { folder, request, settings = readSlackSettings() } = {},
) {
  const claim = event.stage === 'claim' && event.status === 'running';
  check(event.number === item.number && claim === !parent, 'Invalid Slack event');
  const existing = claim && (await originalPickup(item.number, folder, request));
  const ts = existing || (await sendThread(event, item, parent, request, settings));
  if (event.status === 'needs-input' && settings.answers)
    registerQuestion(item, parent, ts, settings.recipient);
  // A failed reaction must never lose the parent timestamp or suppress later replies.
  try {
    if (claim && !existing) trackPickup(item.number, ts, folder);
    if (!parent || event.status !== 'running')
      await setPickup(
        item.number,
        parent ?? ts,
        event.status === 'merged' ? 'done' : event.status === 'paused' ? 'stopped' : event.status,
        folder,
        request,
      );
  } catch {
    console.warn('Could not mark Slack pickup for #' + item.number);
  }
  return ts;
}

function inspectThread(q, { auth, messages }) {
  const issue = web + '/issues/' + q.number;
  const bot = (m) =>
    m &&
    m.bot_id === auth.bot_id &&
    m.user === auth.user_id &&
    !m.edited &&
    (!m.team || m.team === slackTeam);
  const root = messages.find((m) => m.ts === q.parent);
  const prompt = messages.find((m) => m.ts === q.question && m.thread_ts === q.parent);
  check(
    auth.team_id === slackTeam &&
      auth.user_id &&
      auth.bot_id &&
      bot(root) &&
      bot(prompt) &&
      root.text.includes(issue + '|') &&
      prompt.text.includes(issue + '#issuecomment-' + q.comment + '|') &&
      prompt.text.includes('<@' + q.recipient + '>'),
    'Clarification thread changed',
  );
  const later = messages.filter(
    (m) => bot(m) && m.thread_ts === q.parent && timestamp(m.ts) && m.ts > q.question,
  );
  return {
    superseded: later.some(
      (m) =>
        m.text?.includes('Astra needs your input on #' + q.number + '.') &&
        m.text.includes(issue + '#issuecomment-') &&
        m.text.includes('|Full question>'),
    ),
    acknowledged: (ts) =>
      ts && later.some((m) => m.ts > ts && m.text?.includes('<' + answerUrl(ts) + '|answer>')),
  };
}

export function findAnswer(q, thread) {
  if (inspectThread(q, thread).superseded) return;
  return firstAnswer(q, thread.messages);
}

function firstAnswer(q, messages) {
  const issue = web + '/issues/' + q.number;
  const reply = messages.find(
    (m) =>
      (!q.ignoreThrough || m.ts > q.ignoreThrough) &&
      m.type === 'message' &&
      !m.subtype &&
      !m.bot_id &&
      !m.app_id &&
      !m.edited &&
      !m.files?.length &&
      (!m.team || m.team === slackTeam) &&
      (!m.channel || m.channel === slackChannel) &&
      m.user === q.recipient &&
      m.thread_ts === q.parent &&
      timestamp(m.ts) &&
      m.ts > q.question &&
      /^answer:\s*\S/i.test(m.text),
  );
  if (!reply) return;
  const text = reply.text.slice(7).trim();
  if (
    text.length > 4000 ||
    /[\x00-\x08\x0b-\x1f]|xox\w-|sk-proj-|(?:secret|token)\s*[:=]|-----BEGIN/i.test(text)
  )
    return { invalid: true, ts: reply.ts };
  try {
    const answer = cleanReport(text);
    const source = answerUrl(reply.ts);
    return {
      ts: reply.ts,
      body:
        'Owner’s answer to [Astra’s clarification](' +
        issue +
        '#issuecomment-' +
        q.comment +
        ') · [Slack reply](' +
        source +
        ')\n\n' +
        answer
          .split('\n')
          .map((line) => '    ' + line)
          .join('\n'),
    };
  } catch {
    return { invalid: true, ts: reply.ts };
  }
}

// Record the answer as a comment. Never replace the original scope or turn a reply into a review verdict.
export async function applyAnswer(gh, q, answer) {
  const n = q.number;
  check(Number.isSafeInteger(n) && n > 0 && Number.isSafeInteger(q.comment), 'Invalid GitHub question');
  if (answer.invalid) return 'invalid';
  await gh.preflight();
  const issue = await gh.issue(n);
  const comments = await gh.comments(n);
  // GitHub may already have the next handoff while its Slack post is still in flight.
  const prior = comments.findIndex((c) => c.id === q.comment);
  const replacement = prior >= 0 && comments.slice(prior + 1).findLast((c) => c.body?.startsWith(header(n)));
  if (replacement) {
    try {
      verifyComment(replacement, replacement.body);
      return 'superseded';
    } catch {
      return 'stale';
    }
  }
  const last = comments.at(-1);
  const saved = last?.body === answer.body;
  const prompt = comments.at(saved ? -2 : -1);
  if (
    issue.state !== 'open' ||
    issue.pull_request ||
    prompt?.id !== q.comment ||
    !prompt.body.startsWith(header(n))
  )
    return 'stale';
  verifyComment(prompt, prompt.body);
  if (saved) verifyComment(last, answer.body);
  const states = names(issue).filter((l) => l.startsWith(prefix));
  const ready = prefix + 'ready',
    waiting = prefix + 'needs-input';
  if (saved && states.length === 1 && states.includes(ready)) return 'queued';
  const partial = saved && states.length === 2 && states.includes(ready) && states.includes(waiting);
  if (!partial && (states.length !== 1 || !states.includes(waiting))) return 'stale';
  const byNumber = new Map((await gh.issues()).map((i) => [i.number, i]));
  if (
    eligibility(
      { ...issue, labels: [...issue.labels.filter((l) => !l.name.startsWith(prefix)), { name: ready }] },
      byNumber,
    )
  )
    return 'stale';
  const path = 'issues/' + n;
  if (!saved) {
    const created = await gh.api(path + '/comments', 'POST', { body: answer.body });
    verifyComment(created, answer.body);
  }
  const confirmed = (await gh.comments(n)).at(-1);
  if (confirmed?.body !== answer.body) return 'stale';
  verifyComment(confirmed, answer.body);
  const current = await gh.issue(n);
  if (
    current.state !== 'open' ||
    current.blockersUnavailable ||
    JSON.stringify(current.blockerEvidence) !== JSON.stringify(issue.blockerEvidence) ||
    current.body !== issue.body ||
    current.title !== issue.title ||
    names(current).sort().join('\n') !== names(issue).sort().join('\n')
  )
    return 'stale';
  if (partial) {
    await gh.queuedByOwner(n);
    await gh.api(path + '/labels/' + encodeURIComponent(waiting), 'DELETE');
    const after = names(await gh.issue(n)).filter((l) => l.startsWith(prefix));
    check(after.length === 1 && after[0] === ready, 'Check requeue state');
  } else await gh.setState(n, 'ready', 'needs-input', current);
  return 'queued';
}

function update(path, q) {
  const tmp = path + '.tmp';
  writeFileSync(tmp, JSON.stringify(q), { mode: 0o600 });
  renameSync(tmp, path);
}

// The dashboard is the sole poller. Coalesce overlapping refreshes for the same inbox.
const polling = new Map();
export function pollAnswers(options = {}) {
  const dir = options.dir ?? directory;
  if (!polling.has(dir))
    polling.set(
      dir,
      processInbox(options).finally(() => polling.delete(dir)),
    );
  return polling.get(dir);
}

// Process newest first, including files left by older dashboard versions.
// Retire older records before handling the latest question for each issue.
function currentQuestions(dir, files) {
  const newest = new Map();
  let failed = false;
  for (const file of files.sort().reverse()) {
    const path = join(dir, file);
    let q;
    try {
      q = JSON.parse(readFileSync(path, 'utf8'));
    } catch {
      failed = true;
      continue;
    }
    if (
      !Number.isSafeInteger(q?.number) ||
      q.number <= 0 ||
      !Number.isSafeInteger(q.comment) ||
      q.comment <= 0 ||
      !timestamp(q.parent) ||
      q.question + '.json' !== file ||
      q.question <= q.parent ||
      !q.recipient
    )
      continue;
    if (newest.has(q.number)) unlinkSync(path);
    else newest.set(q.number, { path, q });
  }
  return { questions: newest.values(), failed };
}

async function processInbox({
  dir = directory,
  settings = readSlackSettings,
  read = readReplies,
  gh = new Github(),
  acknowledge = acknowledgeAnswer,
  mark = setPickup,
  onChange = () => {},
} = {}) {
  let files;
  try {
    files = readdirSync(dir).filter((f) => /^\d{10}\.\d{6}\.json$/.test(f));
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (!files.length) return;
  const cfg = settings();
  if (!cfg.answers || !cfg.recipient) return;
  let { questions, failed } = currentQuestions(dir, files);
  for (const { path, q } of questions) {
    if (q.recipient !== cfg.recipient) continue;
    try {
      const thread = await read(q.parent, cfg);
      const history = inspectThread(q, thread);
      if (history.superseded) {
        unlinkSync(path);
        continue;
      }
      if (!q.result) {
        const answer = firstAnswer(q, thread.messages);
        if (!answer) continue;
        q.answerTs = answer.ts;
        if (history.acknowledged(answer.ts)) {
          if (answer.invalid) update(path, { ...q, ignoreThrough: answer.ts });
          else unlinkSync(path);
          continue;
        }
        q.result = await applyAnswer(gh, q, answer);
        if (q.result === 'superseded') {
          unlinkSync(path);
          continue;
        }
        if (answer.invalid) q.ignoreThrough = answer.ts;
        update(path, q);
        onChange();
      }
      // Slack can accept the post even if the response never reaches the Mac.
      if (!history.acknowledged(q.answerTs)) await acknowledge(q, q.result);
      if (q.result === 'queued') {
        try {
          await mark(q.number, q.parent, 'ready');
        } catch {
          console.warn('Could not mark requeued Slack pickup for #' + q.number);
        }
      }
      if (q.result === 'invalid') {
        delete q.result;
        delete q.answerTs;
        update(path, q);
      } else unlinkSync(path);
    } catch {
      failed = true;
    }
  }
  if (failed) throw Error('Check Automation Slack answers, GitHub access and channels:history');
}

// The manually started dashboard owns polling. Never start a development run from Slack.
export function watchAnswers(options = {}) {
  let timer,
    closed = false;
  async function tick() {
    try {
      await pollAnswers(options);
    } catch {
      console.warn('Slack answer check incomplete. Retrying in 30 seconds.');
    }
    if (!closed) timer = setTimeout(tick, 30000);
  }
  void tick();
  return () => {
    closed = true;
    clearTimeout(timer);
  };
}
