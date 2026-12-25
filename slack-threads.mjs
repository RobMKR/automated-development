import { setTimeout as wait } from 'node:timers/promises';
import { web, check } from './github.mjs';

const stages = {
  triage: 'Astra is reviewing the requirements.',
  implement: 'Astra accepted the scope. Sol is implementing it.',
  update: 'Main advanced. Checking for conflicts and updating the existing PR.',
  recheck: 'Sol is verifying the update from main. Fresh local checks and Astra review follow.',
  local: 'Running local checks in Docker.',
  review: 'Astra is reviewing the code and check results.',
  fix: 'Astra requested changes. Sol is working on the fixes.',
  merge: 'Astra approved the changes. Checking the merge requirements.',
};
const outcomes = {
  merged: 'Merged into main.',
  draft: 'Astra approved the changes. The PR remains a draft.',
  paused: 'Paused at a checkpoint. Resume from the dashboard to continue this issue.',
  stopped: 'The run stopped before this issue was completed.',
  blocked: 'Work is blocked. Check the GitHub discussion and local Activity tab.',
};

// Only a short, plain question or title can leave the runner. Never forward arbitrary reports or logs.
function preview(value, limit) {
  if (
    !value ||
    value.length > limit ||
    /[<>@\x00-\x1f\x7f]|:\/\/|www\.|\w+\.\w{2,}|xox\w-|gh[pousr]_|github_pat_|[\w-]{36,}|\b(?:token|secret|password|api[_ -]?key|authorization)\b/i.test(
      value,
    )
  )
    return '';
  return value.replaceAll('&', '&amp;').replace(/[*~`]/g, '');
}

export function threadMessage(event, item, recipient, answers = false) {
  const { number, stage, status, round } = event;
  check(Number.isSafeInteger(number) && number > 0 && number === item.number, 'Invalid issue number');
  const url = web + '/issues/' + number;
  if (status === 'running' && stage === 'claim') {
    const title = preview(item.title, 160);
    return 'Picked up <' + url + '|#' + number + '>' + (title ? ' · ' + title : '');
  }
  if (status === 'needs-input') {
    const header = '[Automation][Astra][NEEDS_CLARIFICATION] issue=' + number + '\n\n';
    const note = item.handoffs?.findLast((h) => h.n === number && h.body.startsWith(header));
    check(note && Number.isSafeInteger(note.id) && note.id > 0, 'Missing clarification handoff');
    const question = note.body
      .slice(header.length)
      .split('\n')
      .map((line) =>
        line
          .trim()
          .replace(/^[*\s-]+|[*\s]+$/g, '')
          .replace(/^Owner,\s*/i, ''),
      )
      .find((line) => line.endsWith('?'));
    const excerpt = preview(question, 500);
    const ping = /^U[A-Z0-9]{8,20}$/.test(recipient) ? '<@' + recipient + '> ' : '';
    return (
      ping +
      'Astra needs your input on #' +
      number +
      '.\n' +
      (excerpt ? excerpt[0].toUpperCase() + excerpt.slice(1) + '\n' : '') +
      '<' +
      url +
      '#issuecomment-' +
      note.id +
      (answers
        ? '|Full question>. Reply here with `answer: your decision` to save it on GitHub and requeue automatically.'
        : '|Reply on GitHub>, then requeue the issue in the dashboard.')
    );
  }
  let text = status === 'running' ? stages[stage] : outcomes[status];
  if (status === 'running' && stage === 'fix' && event.testFix)
    text = 'Local checks failed. Sol is working on test fix ' + event.testFix + ' of 3 before review.';
  if (status === 'blocked' && item.conflict)
    text = 'Merge conflict with main. The PR is unchanged. Check local Activity for the affected files.';
  if (status === 'running' && stage === 'review' && ['passed', 'failed'].includes(item.ciState))
    text = 'Local checks ' + item.ciState + '. ' + text;
  check(typeof text === 'string', 'Unknown workflow status');
  const pr =
    Number.isSafeInteger(item.pr) && item.pr > 0
      ? ' <' + web + '/pull/' + item.pr + '|PR #' + item.pr + '>'
      : '';
  const review = event.reviewRound ?? round;
  return text + (Number.isSafeInteger(review) && review > 1 ? ' Round ' + review + '.' : '') + pr;
}

// One instance per run. Serialize posts without delaying workers or re-posting on activity polls.
export function slackThreads(send, interval = 1100) {
  const parents = new Map(),
    seen = new Set();
  let pending = Promise.resolve(),
    next = 0,
    failed = 0;
  return {
    enqueue(event, item) {
      const { number, stage, status, round } = event;
      const key = [number, stage, status, round].join('/');
      if (seen.has(key)) return;
      seen.add(key);
      const snapshot = {
        number: item.number,
        title: item.title,
        pr: item.pr,
        ciState: item.ci?.state,
        conflict: Boolean(item.conflicts),
        handoffs: item.handoffs?.slice(),
      };
      pending = pending
        .then(async () => {
          const root = stage === 'claim' && status === 'running';
          const parent = parents.get(number);
          check(root ? !parent : !!parent, 'Missing or duplicate issue thread');
          if (next > Date.now()) await wait(next - Date.now());
          next = Date.now() + interval;
          const ts = await send(event, snapshot, parent);
          if (root) {
            check(typeof ts === 'string' && /^\d+\.\d+$/.test(ts), 'Invalid Slack parent');
            parents.set(number, ts);
          }
        })
        .catch(() => {
          failed++;
        });
    },
    async flush() {
      await pending;
      if (next > Date.now()) await wait(next - Date.now());
      return failed;
    },
  };
}
