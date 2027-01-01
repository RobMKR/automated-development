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

export function relatedPull(n, p) {
  if (p.head?.ref?.startsWith('codex/automated-' + n + '-')) return true;
  // Repository names are validated at setup. A dot is the only regex
  // metacharacter in the allowed owner/name alphabet.
  const repo = settings.repo.replaceAll('.', '\\.');
  const reference = new RegExp(
    '(?:^|[^a-z0-9_./-])(?:(?:' + repo + ')?#|https?://github\\.com/' + repo + '/issues/)' + n + '(?![0-9])',
    'i',
  );
  return reference.test(p.title + ' ' + p.body);
}

// Validate the whole list before extracting IDs. A valid prefix never makes
// an ambiguous declaration safe to use for selection or claim recovery.
const localList = /^#[1-9]\d*(?:\s*,\s*#[1-9]\d*)*(?:(?:\s*,)?\s+and\s+#[1-9]\d*)?$/i;
const repository = '[a-z0-9][a-z0-9-]{0,38}/[a-z0-9_.-]{1,100}';
const qualified = new RegExp('(' + repository + ')#([1-9]\\d*)', 'gi');
const token = new RegExp('(' + repository + ')?#([1-9]\\d*)', 'gi');
const invalidDependency = 'Invalid dependency list. Use "Depends on #12, #13".';

// A wrapped list is ambiguous. Reject it instead of checking only the first
// line. Ordinary prose, headings and a new "Depends on" line are independent.
function continuesDependency(line) {
  // Ignore emphasis only when looking for ambiguous continuations. Actual
  // declarations below must have balanced delimiters.
  const text = line.replace(/[*_`]/g, '').trim();
  if (/^[,;]/.test(text)) return true;
  // An owner can itself be named "and", "or" or "issues". Test each
  // interpretation instead of discarding part of a repository name.
  const tail = text.replace(/^(?:(?:and|or)\b|&)\s*/i, '');
  const ref = tail === text ? tail : tail.replace(/^issues?\b\s*/i, '');
  if (ref !== text && (!ref || ref.startsWith('#'))) return true;
  return [text, tail, ref].some(candidate => {
    if (/^(?:[^\s/#]+\s*\/\s*[^\s/#]+\s*)?#\s*\d/.test(candidate.replace(/^[[(<]+/, ''))) return true;
    // Check the destination of a descriptive link, including relative paths.
    const path = candidate.replace(/^\[[^\]]*\]\(\s*/, '').replace(/^[(<]+/, '');
    return /^(?:\S*\/)?(?:issues|pull)\/\d/i.test(path);
  });
}

export function dependencies(body) {
  const ids = new Set();
  let afterDeclaration = false;
  for (const raw of (body ?? '').split(/\r\n?|\n/)) {
    const line = raw.trim().replace(/^(?:-\s*|[+*]\s+)/, '');
    if (afterDeclaration && continuesDependency(line))
      throw Error('Invalid dependency continuation. Repeat "Depends on" on each line.');
    const blocked = /^[*_]*blocked\s+by(?=\b|_)/i.test(line);
    afterDeclaration = blocked || /^[*_]*depends\s+on(?=\b|_)/i.test(line);
    if (!afterDeclaration) continue;
    const declaration = line
      .replace(/^(\*{1,2}|_{1,2})((?:depends\s+on|blocked\s+by)\b.*)\1(?=\.|$|\s+related to\s)/i, '$2')
      .replace(/^(\*{1,2}|_{1,2})((?:depends\s+on|blocked\s+by):?)\1/i, '$2')
      .replace(/^(?:depends\s+on|blocked\s+by)\b\s*:?/i, '')
      .trim()
      .replace(/\.$/, '');
    if (!blocked && declaration.includes('/'))
      throw Error('Invalid dependency. Use local issue numbers without repository names or URLs.');
    const lists = declaration.split(/\.\s+related to\s+/i);
    if (lists.length > 2 || !lists.every(list =>
      localList.test(blocked ? list.replace(qualified, '#$2') : list))) throw Error(invalidDependency);
    for (const [, repo, digits] of lists[0].matchAll(token)) {
      const number = Number(digits);
      if (!Number.isSafeInteger(number) || (repo && /\/(?:\.|\.\.)$|\.git$/i.test(repo))) throw Error(invalidDependency);
      ids.add(reference(repo, number));
    }
  }
  return [...ids];
}

export function reference(repo, number) {
  return !repo || repo.toLowerCase() === settings.repo.toLowerCase()
    ? number : repo.toLowerCase() + '#' + number;
}

export function requiredIssues(issue) {
  const declared = dependencies(issue.body);
  const proof = issue.blockerEvidence;
  const summary = issue.issue_dependencies_summary;
  if (issue.blockersUnavailable || (!proof && summary !== undefined &&
      (summary?.total_blocked_by !== 0 || summary?.blocked_by !== 0)))
    throw Error('Cannot verify GitHub blockers. Refresh before pickup.');
  return [...new Set([...declared, ...(proof ?? []).map(row => row.ref)])];
}

export function blockerState(issue, ref) {
  return issue.blockerEvidence?.find(row => row.ref === ref);
}

export function taskReason(issue) {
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

export function completedDependency(task, number, dependency) {
  return number !== task && dependency?.number === number && !dependency.pull_request &&
    dependency.state === 'closed' && dependency.state_reason === 'completed';
}

export function prerequisites(issue, byNumber) {
  const open = [], remote = [];
  try {
    for (const n of requiredIssues(issue)) {
      const evidence = blockerState(issue, n);
      if (typeof n === 'string') {
        if (!evidence?.completed) remote.push(n);
        continue;
      }
      const dep = byNumber.get(n);
      if (completedDependency(issue.number, n, dep) && (!evidence ||
          (evidence.completed && evidence.id === dep.node_id))) continue;
      if (n === issue.number || dep?.number !== n || dep.pull_request || dep.state !== 'open')
        return { reason: 'Unfinished dependency #' + n };
      open.push(n);
    }
  } catch (err) {
    return { reason: err.message };
  }
  if (remote.length) return {
    reason: 'Waiting for ' + [...open.map(n => '#' + n), ...remote].join(', '),
  };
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
