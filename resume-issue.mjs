import { owner, name } from './settings.mjs';
import { account, check, verifyComment, verifyTarget, web } from './github.mjs';
import { names, prefix, eligibility, relatedPull } from './issue-selector.mjs';
import { scopeSnapshot } from './workflow.mjs';
import { mkdirSync, readFileSync, writeFileSync, unlinkSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { home, pausedAttempts } from './reporter.mjs';

const sha = /^[0-9a-f]{40}$/;
export function stoppedReview(item, n) {
  return (
    item?.status === 'stopped' &&
    item.stage === 'review' &&
    item.label === 'review' &&
    hasSolRevision(item, n)
  );
}

function hasSolRevision(item, n) {
  if (
    !item ||
    item.number !== n ||
    item.checkpoint ||
    item.merge ||
    item.workerPid ||
    !item.path ||
    !item.branch ||
    !Number.isSafeInteger(item.pr) ||
    item.pr <= 0 ||
    !sha.test(item.base) ||
    !sha.test(item.head) ||
    !Number.isSafeInteger(item.round) ||
    item.round < 1 ||
    !Array.isArray(item.handoffs)
  )
    return false;
  const latest = item.handoffs.filter((h) => h.n === item.pr).at(item.status === 'blocked' ? -2 : -1);
  const role = item.round === 1 ? 'IMPLEMENTED' : 'FIXES';
  return (
    item.handoffs[0]?.n === n &&
    item.handoffs[0]?.body?.split('\n')[0] === '[Automation][Astra][READY] issue=' + n &&
    latest?.n === item.pr &&
    latest.body?.split('\n')[0] ===
      '[Automation][Sol][' +
        role +
        '] issue=' +
        n +
        ' pr=' +
        item.pr +
        ' round=' +
        item.round +
        ' head=' +
        item.head
  );
}

export function archivedReviews(numbers) {
  return pausedAttempts(numbers, undefined, true);
}

// Old reports have no scope digest. Require evidence of the original claim and
// unchanged discussion before taking a new snapshot. Never reuse a test verdict.
export async function prepareReview(gh, workspace, n, head, read = archivedReviews) {
  const saved = read([n]).get(n);
  check(stoppedReview(saved, n) && saved.head === head, 'Stopped review changed. Refresh the queue.');
  return verifyArchive(gh, workspace, structuredClone(saved), 'review');
}

export async function prepareRebase(gh, workspace, n, head, pin, read = pausedAttempts) {
  const saved = read([n]).get(n);
  const last = saved?.handoffs?.at(-1);
  check(
    saved?.status === 'blocked' &&
      saved.label === 'blocked' &&
      saved.stage === 'update' &&
      saved.conflicts?.length &&
      hasSolRevision(saved, n) &&
      last.n === saved.pr &&
      last.body.startsWith(
        '[Automation][Coordinator][BLOCKED] issue=' + n + '\n\nMain has merge conflicts.',
      ) &&
      last.body.endsWith('head ' + saved.head + '.') &&
      sha.test(head) &&
      head !== saved.head,
    'Expected a conflict-blocked draft with a new commit',
  );
  const prior = {
    head: saved.head,
    base: saved.base,
    sol: saved.handoffs.findLast((h) => h.n === saved.pr && h.body.startsWith('[Automation][Sol]')).url,
    rebased: true,
  };
  const base = pin ? pin.base : (await gh.pr(saved.pr)).base.sha;
  check(
    sha.test(base) &&
      (!pin || (pin.number === n && pin.pr === saved.pr && pin.head === head && pin.oldHead === saved.head)),
    'Queued revision changed',
  );
  const item = await verifyArchive(
    gh,
    workspace,
    { ...structuredClone(saved), base, head },
    pin ? 'review' : 'blocked',
    prior,
  );
  check(!pin || item.checkpoint.scope === pin.scope, 'Scope changed after queuing the rebase');
  check(
    (await workspace.git(item.path, 'show', '-s', '--format=%P', head)) === base,
    'Expected one rebased commit on the verified base',
  );
  const main = await workspace.currentMain(item);
  check(pin || main === base, 'Rebase onto current main before queuing');
  item.round++;
  item.status = 'running';
  item.stage = 'claim';
  item.label = 'review';
  delete item.conflicts;
  return item;
}

async function verifyArchive(gh, workspace, item, state, prior) {
  const n = item.number;
  const issue = await gh.issue(n);
  check(
    issue.number === n &&
      issue.title === item.title &&
      names(issue)
        .filter((l) => l.startsWith(prefix))
        .join() ===
        prefix + state,
    'Issue or automation status changed',
  );
  const proposed = {
    ...issue,
    labels: issue.labels.map((l) => (l.name === prefix + state ? { name: prefix + 'ready' } : l)),
  };
  const why = eligibility(proposed, new Map((await gh.issues()).map((i) => [i.number, i])));
  check(!why, why);
  const pr = await gh.pr(item.pr);
  verifyTarget(pr, item);
  check(pr.draft && item.prUrl === web + '/pull/' + item.pr, 'Expected the original draft PR');
  const pulls = (await gh.list('pulls?state=open')).filter((p) => relatedPull(n, p));
  check(pulls.length === 1 && pulls[0].number === item.pr, 'Missing or competing pull request');
  await gh.verifyDiscussion(item, false);
  const comments = await gh.comments(n);
  const own = item.handoffs.filter((h) => h.n === n);
  for (const h of own)
    verifyComment(
      comments.find((c) => c.id === h.id),
      h.body,
    );
  const cutoff = Date.parse(comments.find((c) => c.id === own[0].id).created_at);
  const events = await gh.list('issues/' + n + '/events');
  const ready = events
    .filter((e) => ['labeled', 'unlabeled'].includes(e.event) && e.label?.name === prefix + 'ready')
    .slice(-2);
  check(
    ready.length === 2 &&
      ready[0].event === 'labeled' &&
      ready[1].event === 'unlabeled' &&
      ready.every((e) => e.actor?.login === account && Date.parse(e.created_at) <= cutoff),
    'Cannot verify original queue authorization',
  );
  const allowed = [prefix + 'running', prefix + 'review'];
  if (prior) {
    allowed.push(prefix + 'blocked');
    const last = events.findLast((e) => e.event === 'labeled' && e.label?.name?.startsWith(prefix));
    check(
      last?.label.name === prefix + state && last.actor?.login === account,
      'Unexpected rebase authorization',
    );
  }
  check(
    events.every(
      (e) =>
        Date.parse(e.created_at) < cutoff ||
        (!['closed', 'reopened', 'renamed', 'comment_deleted'].includes(e.event) &&
          (!['labeled', 'unlabeled'].includes(e.event) ||
            (e.actor?.login === account && allowed.includes(e.label?.name)))),
    ),
    'Issue history changed since triage',
  );
  const result = await gh.api(
    'graphql',
    'POST',
    {
      query: `query($number:Int!){repository(owner:"${owner}", name:"${name}"){issue(number:$number){lastEditedAt updatedAt}}}`,
      variables: { number: n },
    },
    true,
  );
  const current = result.data?.repository?.issue;
  check(
    !result.errors &&
      current &&
      current.updatedAt === issue.updated_at &&
      (current.lastEditedAt === null || Date.parse(current.lastEditedAt) < cutoff),
    'Issue changed since triage',
  );
  const { hash } = await scopeSnapshot(gh, issue, item, cutoff);
  item.checkpoint = {
    step: prior ? 'recheck' : 'local',
    ...(prior && { prior }),
    authorized: true,
    scope: hash,
    sol: prior?.sol ?? item.handoffs.findLast((h) => h.n === item.pr).url,
    decision: own[0].url,
  };
  await workspace.verifyRecovery(item);
  await workspace.git(item.path, 'merge-base', '--is-ancestor', item.base, item.head);
  item.checkpoint.paths = await workspace.validateDiff(item, item.base, item.head);
  item.stage = 'local';
  item.reviewRound = 1;
  item.testFix = 0;
  delete item.ci;
  delete item.reason;
  delete item.activity;
  delete item.lastActivity;
  return item;
}

// A review label alone never authorizes pickup. Only this Mac knows the
// exact draft and revision that the operator explicitly requeued.
const queueDir = join(home, 'queued-rebases');
function pinFile(n, dir) {
  check(Number.isSafeInteger(n) && n > 0, 'Expected an issue number');
  return join(dir, n + '.json');
}
function pinnedDraft(n, dir) {
  let pin;
  try {
    pin = JSON.parse(readFileSync(pinFile(n, dir), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  check(
    pin.number === n &&
      Number.isSafeInteger(pin.pr) &&
      pin.pr > 0 &&
      [pin.head, pin.base, pin.oldHead].every((s) => sha.test(s)) &&
      /^[0-9a-f]{64}$/.test(pin.scope),
    'Invalid queued draft for #' + n,
  );
  return pin;
}
export function withRebases(issues, dir = queueDir) {
  return issues.map((i) => {
    if (
      i.state !== 'open' ||
      i.pull_request ||
      names(i)
        .filter((l) => l.startsWith(prefix))
        .join() !==
        prefix + 'review'
    )
      return i;
    const pin = pinnedDraft(i.number, dir);
    if (!pin) return i;
    return {
      ...i,
      rebasePin: pin,
      labels: i.labels.map((l) => (l.name === prefix + 'review' ? { name: prefix + 'ready' } : l)),
    };
  });
}
export async function queueRebase(gh, workspace, n, head, dir = queueDir, read = pausedAttempts) {
  const item = await prepareRebase(gh, workspace, n, head, undefined, read);
  const pin = {
    number: n,
    pr: item.pr,
    head,
    base: item.base,
    oldHead: item.checkpoint.prior.head,
    scope: item.checkpoint.scope,
  };
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = pinFile(n, dir);
  const temp = path + '.' + crypto.randomUUID();
  writeFileSync(temp, JSON.stringify(pin), { mode: 0o600, flag: 'wx' });
  renameSync(temp, path);
  await gh.setState(n, 'review', 'blocked');
  return pin;
}
export function consumePin(n, head, dir = queueDir) {
  if (pinnedDraft(n, dir)?.head === head) unlinkSync(pinFile(n, dir));
}
