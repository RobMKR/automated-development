import { withBlockers } from './github-blockers.mjs';
import { settings } from './settings.mjs';
import { check, requireClaim } from './check.mjs';
import { run, ghBin } from './process.mjs';
import { labels, names, prefix } from './issue-selector.mjs';

export const repo = settings.repo;
export const web = 'https://github.com/' + repo;
export const account = settings.account;
export { check };
export function cleanReport(text) {
  check(typeof text === 'string' && text.trim() && text.length < 13000, 'Invalid report size');
  check(
    !/\[Automation\]|-----BEGIN|gh[pousr]_|github_pat_|postgres(?:ql)?:\/\/|(?:api[_-]?key|password|authorization)\s*[:=]\s*\S{6}/i.test(
      text,
    ),
    'Worker report requires private inspection',
  );
  // Prevent mentions, command-like comments and accidental issue closure from model output.
  return text
    .trim()
    .replaceAll('@', '＠')
    .replace(/^(\s*)\//gm, '$1／')
    .replace(/\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s*(?=#|https?:)/gi, 'references ');
}

export function verifyComment(c, body) {
  check(
    c?.user?.login === account &&
      c.body === body &&
      c.created_at === c.updated_at &&
      c.html_url?.startsWith(web + '/') &&
      c.id,
    'Missing or edited GitHub handoff',
  );
  return c;
}

export function passedLocally(item) {
  return (
    item.ci?.state === 'passed' &&
    item.ci.head === item.head &&
    item.ci.steps?.join(',') === settings.checks.map((s) => 'npm run ' + s).join(',')
  );
}

export function verifyTarget(pr, item) {
  check(
    pr?.state === 'open' &&
      !pr.merged &&
      pr.base.ref === 'main' &&
      pr.head.repo?.full_name === repo &&
      pr.base.repo?.full_name === repo &&
      pr.head.ref === item.branch &&
      pr.head.sha === item.head &&
      pr.number === item.pr &&
      pr.user.login === account &&
      pr.body === item.prBody &&
      pr.title === item.prTitle,
    'PR scope, head or base changed. Fresh review required',
  );
}

export function verifyPR(pr, item) {
  verifyTarget(pr, item);
  check(pr.base.sha === item.base, 'PR base changed. Fresh review required');
}

// GitHub may redirect reads after an issue transfer. Never accept or pass
// content from a different repository, even if its issue number matches.
function localIssue(row, number) {
  check(Number.isSafeInteger(number) && number > 0 && row?.number === number &&
    row.repository_url?.toLowerCase() === 'https://api.github.com/repos/' + repo.toLowerCase(),
    'GitHub issue repository or number changed');
  return row;
}

export class Github {
  constructor(signal) {
    this.signal = signal;
  }
  async api(path, method = 'GET', body, global = false) {
    check(!settings.localIssues, 'GitHub disabled for local issues');
    check(settings.delivery === 'direct' || method === 'GET', 'Local mode blocks GitHub writes');
    const args = [
      'api',
      '--hostname',
      'github.com',
      '--method',
      method,
      global ? path : 'repos/' + repo + (path ? '/' + path : ''),
    ];
    if (body) args.push('--input', '-');
    const str = await run(ghBin, args, { signal: this.signal, input: body && JSON.stringify(body) });
    return str ? JSON.parse(str) : null;
  }
  async list(path, field) {
    const all = [];
    for (let page = 1; page <= 50; page++) {
      const data = await this.api(path + (path.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      const rows = field ? data[field] : data;
      check(Array.isArray(rows), 'Invalid GitHub page');
      all.push(...rows);
      if (rows.length < 100) return all;
    }
    throw Error('Incomplete GitHub pagination');
  }
  async preflight() {
    const user = await this.api('user', 'GET', null, true);
    check(user.login === account, 'Expected GitHub login ' + account);
    const r = await this.api('');
    check(
      r.full_name === repo &&
        r.node_id === settings.node &&
        r.private === settings.private &&
        r.default_branch === 'main' &&
        r.permissions?.push &&
        (!settings.merge || r.allow_squash_merge !== false) &&
        !r.archived,
      'Check private repository, push access and squash settings',
    );
  }
  async init() {
    const current = await this.list('labels');
    for (const [key, [color, description]] of Object.entries(labels)) {
      if (!current.some((l) => l.name === prefix + key))
        await this.api('labels', 'POST', { name: prefix + key, color, description });
    }
    await this.requireLabels();
  }
  async requireLabels() {
    const all = await this.list('labels');
    check(
      Object.keys(labels).every((k) => all.some((l) => l.name === prefix + k)),
      'Run with --init to install automation labels',
    );
  }
  async issue(n, lookups) {
    return withBlockers(this, localIssue(await this.api('issues/' + n), n), lookups);
  }
  async issues() {
    const issues = await this.list('issues?state=all');
    const lookups = new Map();
    for (const [index, issue] of issues.entries()) {
      localIssue(issue, issue.number);
      issues[index] = await withBlockers(this, issue, lookups);
    }
    return issues;
  }
  comments(n) {
    return this.list('issues/' + n + '/comments');
  }
  pr(n) {
    return this.api('pulls/' + n);
  }
  async setState(n, next, expected, previous, { lookups } = {}) {
    const current = names(previous ?? (await this.issue(n))).filter((l) => l.startsWith(prefix));
    check(
      current.length === (expected ? 1 : 0) && (!expected || current[0] === prefix + expected),
      'Queue status changed',
    );
    const url = 'issues/' + n + '/labels';
    if (next) await this.api(url, 'POST', { labels: [prefix + next] });
    if (expected && expected !== next)
      await this.api(url + '/' + encodeURIComponent(prefix + expected), 'DELETE');
    const verified = await this.issue(n, lookups);
    const after = names(verified).filter((l) => l.startsWith(prefix));
    check(
      after.length === (next ? 1 : 0) && (!next || after[0] === prefix + next),
      'Label verification failed',
    );
    return verified;
  }
  // A claim can survive a crash on either side of the two GitHub writes.
  // Only the original Ready event and our own ordered transition authorize it.
  async queuedByOwner(n, phase = 'ready') {
    const events = (await this.list('issues/' + n + '/events')).filter(
      (e) => ['labeled', 'unlabeled'].includes(e.event) && e.label?.name?.startsWith(prefix),
    );
    const start = events.findLastIndex((e) => e.event === 'labeled' && e.label.name === prefix + 'ready');
    const expected = ['labeled:ready'];
    // Dashboard retries remove the prior status immediately after adding Ready.
    const cleanup = events[start + 1];
    const prior = cleanup?.label.name.slice(prefix.length);
    if (cleanup?.event === 'unlabeled' && ['needs-input', 'blocked'].includes(prior))
      expected.push('unlabeled:' + prior);
    if (phase !== 'ready') expected.push('labeled:running');
    if (phase === 'running') expected.push('unlabeled:ready');
    const tail = events.slice(start);
    requireClaim(
      start >= 0 && tail.length === expected.length && tail.every((event, index) =>
        event.actor?.login === account &&
        event.event + ':' + event.label.name.slice(prefix.length) === expected[index]),
      'Queue label must be applied by the owner and the claim transition must match',
    );
    const event = tail[0];
    check(event.node_id || Number.isSafeInteger(event.id), 'Missing queue event identity');
    return 'github:' + (event.node_id || event.id);
  }
  message(item, role, status, report) {
    const onPr =
      ['IMPLEMENTED', 'REQUEST_CHANGES', 'FIXES', 'APPROVE', 'MERGED'].includes(status) ||
      (status === 'BLOCKED' && item.pr);
    const n = onPr ? item.pr : item.number;
    let header = '[Automation][' + role + '][' + status + '] issue=' + item.number;
    if (onPr && status !== 'BLOCKED')
      header += ' pr=' + item.pr + (status === 'MERGED' ? '' : ' round=' + item.round) + ' head=' + item.head;
    const body = header + '\n\n' + report;
    return { n, body };
  }
  async reconcilePost(item, { n, body }) {
    const matches = (await this.comments(n)).filter(
      (c) => c.body === body && c.user.login === account && !item.handoffs.some((h) => h.id === c.id),
    );
    check(matches.length <= 1, 'Multiple matching handoffs');
    if (matches.length) {
      const c = verifyComment(matches[0], body);
      item.handoffs.push({ id: c.id, body, author: account, url: c.html_url, n });
    }
  }
  async reconcileLabel(n, { from, to }) {
    const flags = names(await this.issue(n))
      .filter((l) => l.startsWith(prefix))
      .map((l) => l.slice(prefix.length));
    if (flags.length === 2 && flags.includes(from) && flags.includes(to)) {
      await this.api('issues/' + n + '/labels/' + encodeURIComponent(prefix + from), 'DELETE');
      const final = names(await this.issue(n)).filter((l) => l.startsWith(prefix));
      check(final.length === 1 && final[0] === prefix + to, 'Unconfirmed label transition');
      return to;
    }
    const label = flags[0] ?? null;
    check(flags.length <= 1 && (label === from || label === to), 'Queue status changed during recovery');
    return label;
  }
  async handoff(item, role, status, report) {
    const { n, body } = this.message(item, role, status, report);
    const url = 'issues/' + n + '/comments';
    let c;
    try {
      c = await this.api(url, 'POST', { body });
    } catch (error) {
      const found = (await this.comments(n)).filter((c) => c.body === body && c.user.login === account);
      if (found.length !== 1) throw error;
      c = found[0];
    }
    const saved = verifyComment(await this.api('issues/comments/' + c.id), body);
    check(saved.html_url === c.html_url, 'Comment permalink mismatch');
    item.handoffs.push({ id: c.id, body, author: account, url: c.html_url, n });
    return saved.html_url;
  }
  async ready(pr) {
    const q =
      'mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}';
    const res = await this.api('graphql', 'POST', { query: q, variables: { id: pr.node_id } }, true);
    check(res.data?.markPullRequestReadyForReview?.pullRequest?.isDraft === false, 'Unable to mark PR ready');
  }
  async draft(pr) {
    const query =
      'mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{isDraft}}}';
    const res = await this.api('graphql', 'POST', { query, variables: { id: pr.node_id } }, true);
    check(res.data?.convertPullRequestToDraft?.pullRequest?.isDraft === true, 'Unable to restore draft PR');
  }
  async verifyDiscussion(item, requireApproval) {
    const comments = await this.comments(item.pr);
    const expected = item.handoffs.filter((c) => c.n === item.pr);
    if (requireApproval) verifyVerdict(item, expected, comments);
    else verifyHistory(expected, comments);
    check(
      !(await this.list('pulls/' + item.pr + '/reviews')).length &&
        !(await this.list('pulls/' + item.pr + '/comments')).length,
      'External PR review requires manual inspection',
    );
  }
  async verifyGate(item, ready) {
    await this.verifyDiscussion(item, true);
    check(passedLocally(item), 'Local checks did not pass on this commit');
    const pr = await this.pr(item.pr);
    verifyTarget(pr, item);
    check(pr.draft === !ready, 'Draft was changed outside the workflow');
    if (pr.base.sha !== item.base) return null;
    check(
      pr.mergeable === true && (!ready || ['clean', 'unstable'].includes(pr.mergeable_state)),
      'PR is not cleanly mergeable or has unmet requirements',
    );
    return pr;
  }
}

function verifyHistory(expected, comments) {
  check(expected.length === comments.length, 'Unexpected PR discussion');
  for (const [i, c] of comments.entries()) {
    verifyComment(c, expected[i].body);
    check(c.id === expected[i].id && c.html_url === expected[i].url, 'Handoff provenance changed');
  }
}

export function verifyVerdict(item, expected, comments) {
  check(expected.length >= 2, 'Missing Sol or Astra handoff');
  verifyHistory(expected, comments);
  const pair =
    ' issue=' + item.number + ' pr=' + item.pr + ' round=' + item.round + ' head=' + item.head + '\n\n';
  check(
    comments
      .at(-2)
      .body.startsWith('[Automation][Sol][' + (item.round === 1 ? 'IMPLEMENTED' : 'FIXES') + ']' + pair) &&
      comments.at(-1).body.startsWith('[Automation][Astra][APPROVE]' + pair),
    'Missing current Sol report or Astra approval',
  );
}
