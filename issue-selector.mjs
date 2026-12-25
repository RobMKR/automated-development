import { settings } from './settings.mjs';
import { compareIssues } from './issue-order.mjs';
export const labels = {
  ready: ['0E8A16', 'Owner approved this task for automated development'],
  running: ['1D76DB', 'Automated implementation in progress'],
  review: ['8250DF', 'Awaiting automated review or checks'],
  'needs-input': ['FBCA04', 'Needs clarification from Owner'],
  blocked: ['B60205', 'Automation stopped. Inspect report before retrying'],
};
export const prefix = 'automation:';
export const names = (i) => i.labels.map((x) => x.name);
export const priority = (i) => names(i).filter((n) => /^P[1-3](?:: |$)/.test(n));

export const relatedPull = (n, p) =>
  p.head?.ref?.startsWith('codex/automated-' + n + '-') ||
  new RegExp('(?:^|\\s)#' + n + '(?![0-9])').test(p.title + ' ' + p.body);

export function dependencies(body) {
  const ids = new Set();
  for (const line of (body ?? '').split('\n')) {
    const match = line.match(/^\s*(?:-\s*)?\**Depends on\b\s*:?\s*([^.;\n]+)/i);
    if (!match) continue;
    const numbers = match[1].match(/#\d+/g);
    if (!numbers) throw Error('Unreadable dependency');
    for (const number of numbers) ids.add(Number(number.slice(1)));
  }
  return [...ids];
}

function taskReason(issue) {
  if (!issue || issue.state !== 'open' || issue.pull_request) return 'Not an open task';
  if (!names(issue).includes(prefix + 'ready')) return 'Not queued';
  if (names(issue).filter((x) => x.startsWith(prefix)).length !== 1)
    return 'Another automation status is present';
  if (priority(issue).length > 1 || (settings.strict && !priority(issue).length))
    return 'Assign exactly one priority label (P1, P2 or P3)';
  if (/^\[Epic\]/i.test(issue.title)) return 'Queue an individual task from this epic';
  if (/^\[Decision\]/i.test(issue.title)) return 'A product decision is needed first';
  if (
    names(issue).includes('Post-MVP') ||
    /^\[Deferred\]/i.test(issue.title) ||
    /\*\*Post-MVP/i.test(issue.body)
  )
    return 'Deferred until after the MVP';
  if (
    /^\[Pending approval\]/i.test(issue.title) ||
    /\*\*(?:Requires approval|Needs a product decision|Owner proposal pending)/i.test(issue.body)
  )
    return 'Waiting for product approval';
  if (settings.strict && !/^Epic #\d+\b/.test(issue.body)) return 'Missing parent epic';
  return null;
}

export function readiness(issue, byNumber) {
  const reason = taskReason(issue);
  return reason ? { reason } : prerequisites(issue, byNumber);
}

export function prerequisites(issue, byNumber) {
  const open = [];
  try {
    for (const n of dependencies(issue.body)) {
      const dep = byNumber.get(n);
      if (
        !dep ||
        dep.pull_request ||
        n === issue.number ||
        (dep.state !== 'open' && !(dep.state === 'closed' && dep.state_reason === 'completed'))
      )
        return { reason: 'Unfinished dependency #' + n };
      if (dep.state === 'open') open.push(n);
    }
  } catch (err) {
    return { reason: err.message };
  }
  if (!open.length) return { reason: null };
  return {
    reason: 'Unfinished dependency ' + open.map((n) => '#' + n).join(', '),
    waitFor: open.length === 1 ? open[0] : undefined,
  };
}

export function eligibility(issue, byNumber) {
  return readiness(issue, byNumber).reason;
}

export function select(issues, attempted = new Set(), order) {
  const all = new Map(issues.map((i) => [i.number, i]));
  const queued = issues.filter(
    (i) =>
      !i.pull_request &&
      i.state === 'open' &&
      names(i).includes(prefix + 'ready') &&
      !attempted.has(i.number),
  );
  const skipped = [],
    ready = [];
  for (const item of queued) {
    const reason = eligibility(item, all);
    if (reason) skipped.push({ number: item.number, reason });
    else ready.push(item);
  }
  const compare = compareIssues(order);
  const key = (issue) => ({
    number: issue.number,
    created_at: issue.created_at,
    priority: priority(issue)[0],
  });
  ready.sort((a, b) => compare(key(a), key(b)));
  return { ready, skipped };
}
