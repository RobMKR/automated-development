import { requireClaim } from './check.mjs';
import { questionKey, prose } from './inbox.mjs';
import { fingerprint, settings } from './settings.mjs';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { check, web, verifyTarget, verifyComment, passedLocally } from './github.mjs';
import { names, prefix, requiredIssues, blockerState, priority, relatedPull, taskReason, completedDependency } from './issue-selector.mjs';

import { blockerContext, HistoryConflict, openGuard, recordReview, reviewFindings, stopReason, stopReview } from './review-guard.mjs';

const maxTestFixes = 3;
const record = (i) => ({
  number: i.number,
  ...(i.blockerEvidence && { blockers: digest(i.blockerEvidence) }),
  ...(i.blockersUnavailable && { blockersUnavailable: true }),
  ...(i.continues !== undefined && { continues: i.continues }),
  title: i.title,
  body: i.body,
  state: i.state,
  labels: names(i)
    .filter((l) => !l.startsWith(prefix))
    .sort(),
});
const comment = (c) => ({
  id: c.id,
  login: c.user.login,
  body: c.body,
  url: c.html_url,
  updated: c.updated_at,
});
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function context(gh, issue, cutoff) {
  const parent = Number(issue.body?.match(/^Epic #(\d+)/)?.[1]);
  const related = [];
  const required = new Set(requiredIssues(issue));
  for (const ref of required) {
    const proof = blockerState(issue, ref);
    if (typeof ref === 'string') {
      requireClaim(proof?.completed, 'Unfinished dependency ' + ref);
      required.delete(ref);
    } else if (proof) requireClaim(proof.completed, 'Unfinished dependency #' + ref);
  }
  for (const n of new Set([parent, ...required].filter(Boolean))) {
    const i = await gh.issue(n);
    if (required.has(n))
      requireClaim(completedDependency(issue.number, n, i) &&
        (!blockerState(issue, n) || blockerState(issue, n).id === i.node_id), 'Unfinished dependency #' + n);
    requireClaim(i?.number === n && !i.pull_request, 'Invalid related issue #' + n);
    if (cutoff) check(Date.parse(i.updated_at) < cutoff, `Related issue #${n} changed since triage`);
    related.push({ ...record(i), comments: (await gh.comments(n)).map(comment) });
  }
  return { issue: record(issue), comments: (await gh.comments(issue.number)).map(comment), related };
}

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const claimDigest = (issue) => digest([issue.node_id, issue.id, issue.created_at, record(issue)]);

export async function scopeSnapshot(gh, issue, item, cutoff) {
  const data = await context(gh, issue, cutoff);
  const recordedIds = new Set(item.handoffs.filter((h) => !h.local && h.n === issue.number).map((h) => h.id));
  data.comments = data.comments.filter((c) => !recordedIds.has(c.id));
  if (cutoff)
    check(
      [...data.comments, ...data.related.flatMap((i) => i.comments)].every(
        (c) => Date.parse(c.updated) < cutoff,
      ),
      'Discussion changed since triage',
    );
  return { data, hash: digest(data) };
}

// Persist the whole selection before the first durable pickup event. Never
// reconstruct a missing binding from whatever happens to be Ready on resume.
export async function captureClaim(gh, issue) {
  const reason = taskReason(issue);
  requireClaim(!reason, reason);
  const authorization = await gh.queuedByOwner(issue.number);
  check(typeof authorization === 'string' && authorization, 'Missing queue authorization');
  const { hash } = await scopeSnapshot(gh, issue, { handoffs: [] });
  return { issue: claimDigest(issue), scope: hash, authorization };
}

// File-based review limits can refuse a pickup while it is still Ready.
// These refusals own the same authorization as a Ready -> Running transition.
function refusingClaim(gh, item) {
  const step = item.checkpoint.step;
  return gh.localIssues && (step === 'guard-rejected' || (step === 'architecture' && !item.path));
}

async function verifyClaim(gh, item, issue, hash) {
  const { number, claim, checkpoint: cp } = item;
  check(issue.number === number && claim?.issue === claimDigest(issue) && claim.scope === hash,
    'Missing or changed claim. Inspect the saved run.');
  const refusing = refusingClaim(gh, item);
  const target = refusing ? 'blocked' : 'running';
  const flags = names(issue).filter((name) => name.startsWith(prefix)).sort();
  const phase = same(flags, [prefix + 'ready']) ? 'ready'
    : same(flags, [prefix + target]) ? target
    : !gh.local && same(flags, [prefix + 'ready', prefix + 'running']) ? 'both' : null;
  if (cp.transition) {
    check((cp.step === 'claim' || refusing) && cp.transition.from === 'ready' && cp.transition.to === target &&
      cp.transition.authorization === claim.authorization && (!item.label || item.label === 'ready') &&
      phase, 'Invalid interrupted claim');
  } else {
    check(phase && phase === (item.label ?? 'ready') && phase !== 'both' &&
      (cp.step !== 'triage' || phase === 'running'), 'Queue status changed before claim');
  }
  // Only a verified transition may stand in for the original Ready label.
  const labels = issue.labels.filter((label) => !label.name.startsWith(prefix));
  const reason = taskReason({ ...issue, labels: [...labels, { name: prefix + 'ready' }] });
  requireClaim(!reason, reason);
  check(claim.authorization && await gh.queuedByOwner(number, phase) === claim.authorization,
    'Queue authorization changed before claim');
  return phase;
}

async function recheckClaim(gh, item) {
  const issue = await gh.issue(item.number);
  const { hash } = await scopeSnapshot(gh, issue, item);
  const pulls = await gh.list('pulls?state=open');
  check(!pulls.some((p) => relatedPull(item.number, p) || (item.branch && p.head?.ref === item.branch)),
    'Existing related PR before claim');
  return verifyClaim(gh, item, issue, hash);
}

// Each step records its next operation before yielding. A restart never
// derives authority from a board position, a branch name or a stage label.
export async function processIssue(item, issue, ctx) {
  const { gh, workspace, save, config, worker, refresh, boundary = () => {} } = ctx;
  const n = item.number;
  const recovering = !!item.checkpoint;
  const cp = (item.checkpoint ??= { step: 'claim' });
  const pickup = cp.step === 'claim' || cp.step === 'triage' || refusingClaim(gh, item);
  item.handoffs ??= [];
  item.priority = priority(issue)[0];
  item.url = gh.localIssues ? 'local issue #' + n : web + '/issues/' + n;
  const next = (step) => {
    cp.step = step;
    save();
  };
  const state = async (target) => {
    if (item.label === target) return;
    cp.transition = { from: item.label ?? 'ready', to: target };
    const takingClaim = cp.transition.from === 'ready' && (cp.step === 'claim' || refusingClaim(gh, item));
    if (takingClaim) cp.transition.authorization = item.claim.authorization;
    if (target === 'needs-input' && gh.local) cp.transition.question = questionKey(item);
    save();
    if (takingClaim) check(await recheckClaim(gh, item) === 'ready', 'Queue changed before claim');
    await gh.setState(n, target, cp.transition.from, undefined, cp.transition);
    item.label = target;
    delete cp.transition;
    save();
  };
  const post = async (role, status, body) => {
    if (gh.local) return gh.handoff(item, role, status, body, recovering);
    const message = gh.message(item, role, status, body);
    const sent = item.handoffs.find((h) => h.n === message.n && h.body === message.body);
    if (sent) return sent.url;
    cp.post = message;
    save();
    const url = await gh.handoff(item, role, status, body);
    delete cp.post;
    save();
    return url;
  };

  if (recovering) {
    if (cp.post) {
      await gh.reconcilePost(item, cp.post);
      delete cp.post;
      save();
    }
    if (cp.transition && !pickup) {
      item.label = await gh.reconcileLabel(n, cp.transition);
      delete cp.transition;
      save();
    }
    if (item.pr && ['merge', 'merged'].includes(cp.step)) {
      const live = await gh.pr(item.pr);
      if (live.merged) {
        check(
          live.head.sha === item.head &&
            live.base.ref === 'main' &&
            live.merge_commit_sha &&
            passedLocally(item),
          'Verify interrupted merge',
        );
        item.merge = live.merge_commit_sha;
        next('merged');
      }
    }
  }

  const finalize = async () => {
    const merged = await gh.pr(item.pr);
    check(
      merged.merged && merged.head.sha === item.head && merged.merge_commit_sha === item.merge,
      'Merge verification required',
    );
    const tip = (await gh.api('commits/main')).sha;
    if (tip !== item.merge) {
      const comparison = await gh.api('compare/' + item.merge + '...' + tip);
      check(comparison.merge_base_commit?.sha === item.merge, 'Confirm resulting commit on main');
    }
    await workspace.sync(item);
    check((await gh.issue(n)).state === 'closed', 'Merge succeeded but issue is still open');
    await post(
      'Coordinator',
      'MERGED',
      '[Squash commit](' +
        web +
        '/commit/' +
        item.merge +
        ') · Local checks passed. Reviewed in ' +
        item.reviewRound +
        ' round(s).',
    );
    await state(null);
    item.status = 'merged';
    delete item.checkpoint;
    save();
  };
  if (cp.step === 'merged') return finalize();

  const { data, hash } = await scopeSnapshot(gh, issue, item);
  check(!cp.scope || cp.scope === hash, 'Scope, prerequisites or discussion changed since checkpoint');
  let claiming = false;
  if (pickup) {
    const fresh = await gh.issue(n);
    check(same(record(fresh), data.issue), 'Issue changed before claim');
    const phase = await verifyClaim(gh, item, fresh, hash);
    claiming = phase === 'ready';
  }
  if (gh.local && claiming && gh.record) {
    const { reply } = gh.record(n);
    check(!reply || reply.binding === fingerprint, 'Private clarification belongs to another profile');
    item.reply = reply;
  }
  if (item.reply) {
    const reply = item.reply;
    const valid =
      gh.local && reply.binding === fingerprint && reply.number === n && reply.scope === hash &&
      typeof reply.prompt === 'string' && !!reply.prompt && prose(reply.prompt, 499) === reply.prompt &&
      typeof reply.answer === 'string' && !!reply.answer && prose(reply.answer) === reply.answer;
    if (!valid) {
      delete item.reply;
      // Under the runner's writer lock, cancel only an unclaimed Ready entry.
      // Normal removal archives the reply and requires a fresh explicit queue.
      if (gh.local && claiming)
        await gh.setState(n, null, 'ready', undefined, { authorization: item.claim.authorization });
      throw Error('Private clarification no longer matches the original scope');
    }
  }
  cp.scope = hash;
  const existing = (await gh.list('pulls?state=open')).filter(
    (p) => relatedPull(n, p) || (p.head?.ref === item.branch && item.branch),
  );
  if (!item.pr && cp.step === 'draft' && existing.length === 1) {
    const p = existing[0];
    verifyTarget(p, { ...item, pr: p.number });
    check(p.draft, 'Unexpected PR state');
    item.pr = p.number;
    item.prUrl = p.html_url;
    save();
  }
  check(
    existing.every((p) => item.pr && p.number === item.pr),
    'Existing related PR ' +
      existing.map((p) => p.html_url).join(' ') +
      '. Resume manually to preserve review history',
  );
  if (pickup && cp.transition) {
    await recheckClaim(gh, item);
    item.label = await gh.reconcileLabel(n, cp.transition);
    delete cp.transition;
    save();
  }
  if (!pickup && !cp.authorized) await gh.queuedByOwner(n);
  cp.authorized = true;
  const scope = async () => {
    const current = await gh.issue(n);
    check(
      same(record(current), data.issue) &&
        same(
          names(current).filter((l) => l.startsWith(prefix)),
          [prefix + item.label],
        ),
      'Issue changed or removed from queue',
    );
    const comments = await gh.comments(n);
    const own = item.handoffs.filter((h) => !h.local && h.n === n);
    for (const h of own)
      verifyComment(
        comments.find((c) => c.id === h.id),
        h.body,
      );
    check(
      same(comments.filter((c) => !own.some((h) => h.id === c.id)).map(comment), data.comments),
      'Issue discussion changed. Fresh triage required',
    );
  };

  const related = async () => {
    const latest = await context(gh, await gh.issue(n));
    check(same(latest.related, data.related) && latest.issue.blockers === data.issue.blockers,
      'Parent or prerequisite changed');
  };
  if (recovering) {
    if (item.label) await scope();
    if (item.workerPid) {
      try {
        process.kill(item.workerPid, 0);
        throw Error('Previous worker is still running');
      } catch (e) {
        if (e.code !== 'ESRCH') throw e;
      }
      delete item.workerPid;
    }
    if (item.path) await workspace.verifyRecovery(item);
    if (item.pr) {
      const pr = await gh.pr(item.pr);
      verifyTarget(pr, cp.push && pr.head.sha === cp.push.head ? { ...item, head: cp.push.head } : item);
      check(pr.draft || cp.step === 'merge', 'Draft changed outside the workflow');
      await gh.verifyDiscussion(item, cp.step === 'merge');
    }
  }
  // Do not let the runner publish a blocker or retire a transition if we
  // lose authority between changing labels and starting the first worker.
  if (!pickup) ctx.onVerified?.();
  let guard;
  if (gh.localIssues) {
    if (cp.step !== 'guard-rejected') {
      try {
        guard = openGuard(gh.dir, item, issue, config, ctx.earlier);
      } catch (error) {
        // Storage failures belong to the run. Preserve the claim and leave
        // this and all other ready issues untouched until an explicit resume.
        if (!(error instanceof HistoryConflict)) {
          ctx.suspend?.(error);
          throw error;
        }
        if (!claiming) throw error;
        // Persist the refusal before changing the verified ready label.
        // Recovery must finish this transition without retrying admission.
        cp.refusal = error.message;
        next('guard-rejected');
      }
    }
    if (cp.step === 'guard-rejected') {
      await recheckClaim(gh, item);
      item.reason = cp.refusal;
      await post('Coordinator', 'BLOCKED', 'Inspect local review history before retrying.');
      await state('blocked');
      item.status = 'blocked';
      delete item.checkpoint;
      save();
      return;
    }
  }
  const escalate = (reason) => {
    cp.emitArchitecture = !guard.decision;
    item.reason = stopReview(guard, reason, item);
    next('architecture');
  };
  const ask = async (stage, extra = {}) => {
    item.stage = stage;
    item.activity = null;
    save([], { beginExecution: true });
    if (stage === 'triage') {
      await recheckClaim(gh, item);
      ctx.onVerified?.();
    } else await scope();
    const inherited = guard?.open.length && ['implement', 'fix', 'review'].includes(stage)
      ? blockerContext(guard) : undefined;
    // Reserve the invocation in the checkpoint before starting any process.
    if (guard) {
      guard.calls++;
      if (stage === 'fix' || (stage === 'implement' && guard.requests)) guard.fixes++;
      save();
    }
    const started = Date.now();
    const result = await worker(
      stage,
      {
        ...data,
        ...(stage === 'triage' && item.reply
          ? { untrustedClarification: { question: item.reply.prompt, answer: item.reply.answer } }
          : {}),
        base: item.base,
        head: item.head,
        round: item.round,
        handoffs: item.handoffs,
        ...(guard && stage === 'review' && { openBlockers: guard.open.map(({ key }) => key) }),
        ...(inherited && { untrustedBlockers: inherited }),
        ...extra,
        ...(recovering && ['implement', 'fix'].includes(stage)
          ? { resume: 'Inspect and continue partial edits in this worktree. Preserve unrelated work.' }
          : {}),
      },
      item.path,
    );
    if (guard) guard.workerMs += Math.max(0, Date.now() - started);
    item.activity = null;
    await scope();
    if (result.status === 'BLOCKED') {
      item.reason = result.report;
      await post(result.role, 'BLOCKED', result.report);
      throw Error('Worker blocked');
    }
    return result;
  };
  const stores = async (stage, step, extra) => {
    const result = await ask(stage, extra);
    // Validate worker-supplied evidence before writing it into a checkpoint.
    if (guard && stage === 'review') reviewFindings(result);
    cp.result = result;
    next(step);
  };
  const updateIfNeeded = async (fixAfterUpdate = false) => {
    if (gh.local) {
      if ((await workspace.currentMain(item)) === item.base) return false;
      await scope();
      await related();
      cp.prior = { head: item.head, base: item.base, sol: cp.sol };
      if (fixAfterUpdate) cp.pendingFix = true;
      item.stage = 'update';
      item.ci = undefined;
      next('update');
      return true;
    }
    for (let retry = 0; ; retry++) {
      const pr = await gh.pr(item.pr);
      verifyTarget(pr, item);
      check(pr.draft || cp.step === 'merge', 'Draft was changed outside the workflow');
      const tip = await workspace.currentMain(item);
      if (tip === item.base) {
        if (pr.base.sha === tip) return false;
        check(retry < 4, 'GitHub PR base does not match remote main');
        await wait(1000, undefined, { signal: gh.signal });
        continue;
      }
      await refresh(false);
      await scope();
      await related();
      await gh.verifyDiscussion(item, false);
      if (!pr.draft) await gh.draft(pr);
      cp.prior = { head: item.head, base: item.base, sol: cp.sol };
      item.stage = 'update';
      item.activity = null;
      item.ci = undefined;
      next('update');
      return true;
    }
  };
  for (;;) {
    // Keep the GitHub handoff and its associated state transition together.
    if (['triage', 'code', 'local', 'checked', 'review', 'merge', 'update', 'recheck'].includes(cp.step))
      boundary();
    if (guard && cp.step !== 'architecture') {
      const reserved = cp.step === 'update' && (cp.updateReserved || cp.push);
      const reason = stopReason(guard, reserved ? 'recheck' : cp.step);
      if (reason) escalate(reason);
    }
    switch (cp.step) {
      case 'architecture': {
        check(guard?.decision && guard.stop, 'Missing review stop');
        if (refusingClaim(gh, item)) await recheckClaim(gh, item);
        item.reason = stopReview(guard, guard.stop, item);
        if (cp.emitArchitecture) await post('Coordinator', 'BLOCKED', item.reason);
        await state('blocked');
        item.status = 'blocked';
        delete item.checkpoint;
        save();
        return;
      }
      case 'claim':
        ctx.onClaimPending?.();
        await state('running');
        await recheckClaim(gh, item);
        if (!item.path) await workspace.create(item);
        next('triage');
        break;
      case 'triage':
        await stores('triage', 'decision');
        break;
      case 'decision': {
        const a = cp.result;
        cp.decision = await post('Astra', a.status, a.report);
        if (a.status === 'NEEDS_CLARIFICATION') {
          item.reason = a.report;
          if (gh.local) item.question ??= { scope: cp.scope, nonce: crypto.randomUUID() };
          await state('needs-input');
          item.status = 'needs-input';
          delete item.checkpoint;
          save();
          return;
        }
        check(a.status === 'READY', 'No Astra readiness verdict');
        if (guard) guard.scopes.push({ number: n, scope: cp.scope, base: item.base, acceptance: a.report });
        await post(
          'Sol',
          'STARTED',
          'Working on `' + item.branch + '` from [Astra’s scope](' + cp.decision + ').',
        );
        cp.previous = cp.decision;
        item.reviewRound = 1;
        item.testFix = 0;
        item.round = 1;
        next('code');
        break;
      }
      case 'code':
        await state('running');
        await stores(item.round > 1 ? 'fix' : 'implement', 'publish', {
          previous: cp.previous,
          ci: item.ci,
          testFix: item.testFix,
          reviewRound: item.reviewRound,
        });
        break;
      case 'publish': {
        const result = cp.result;
        check(result.status === (item.round > 1 ? 'FIXES' : 'IMPLEMENTED'), 'Missing Sol report');
        await refresh(false);
        await scope();
        if (item.pr) {
          const pr = await gh.pr(item.pr);
          verifyTarget(pr, cp.push && pr.head.sha === cp.push.head ? { ...item, head: cp.push.head } : item);
          check(pr.draft, 'Draft was changed outside the workflow');
          await gh.verifyDiscussion(item, false);
        }
        cp.paths = await workspace.publish(item, save);
        delete cp.push;
        item.ci = undefined;
        if (gh.local) {
          next('local-report');
          break;
        }
        if (!item.pr) {
          item.prTitle = '#' + n + ' — ' + issue.title.replaceAll('@', '＠').slice(0, 150);
          item.prBody =
            'Closes #' +
            n +
            '\n\n[Approved scope](' +
            cp.decision +
            ')\n\n' +
            result.report +
            '\n\nThe coordinator runs isolated local checks on each revision. See the review below for test results and remaining risks.';
        }
        next('draft');
        break;
      }
      case 'local-report':
        cp.sol = await post('Sol', cp.result.status, cp.result.report);
        await state('review');
        next('local');
        break;
      case 'draft': {
        if (!item.pr) {
          const pr = await gh.api('pulls', 'POST', {
            title: item.prTitle,
            body: item.prBody,
            head: item.branch,
            base: 'main',
            draft: true,
          });
          item.pr = pr.number;
          item.prUrl = pr.html_url;
          save();
        }
        const actual = await gh.pr(item.pr);
        verifyTarget(actual, item);
        check(actual.draft, 'Draft was changed outside the workflow');
        cp.sol = await post(
          'Sol',
          cp.result.status,
          '[Previous handoff](' +
            cp.previous +
            ')\n\n' +
            cp.result.report +
            '\n\nCoordinator verified the staged diff with `git diff --cached --check`. Local verification follows on this commit.',
        );
        if (item.round === 1)
          await post('Coordinator', 'NOTE', '[Draft PR](' + item.prUrl + ') · [Sol report](' + cp.sol + ')');
        await state('review');
        next('local');
        break;
      }
      case 'update':
        if (guard && !cp.updateReserved && !cp.push) {
          cp.updateReserved = true;
          guard.updates++;
          save();
        }
        cp.paths = await workspace.updateMain(item, save);
        delete cp.updateReserved;
        delete cp.push;
        item.round++;
        next('recheck');
        break;
      case 'recheck': {
        if (!gh.local) {
          const updated = await gh.pr(item.pr);
          verifyTarget(updated, item);
          check(updated.draft, 'Expected a draft after updating main');
        }
        await stores('recheck', 'rechecked', { prior: cp.prior, paths: cp.paths });
        break;
      }
      case 'rechecked':
        check(cp.result.status === 'FIXES', 'Missing Sol verification of updated branch');
        cp.sol = await post(
          'Sol',
          'FIXES',
          '[Previous Sol report](' +
            cp.prior.sol +
            (cp.prior.rebased ? ')\n\nVerified manual rebase onto `' : ')\n\nMerged main at `') +
            item.base +
            (cp.prior.rebased ? '` from `' : '` into `') +
            cp.prior.head +
            '`. Earlier checks and approvals do not apply to this revision.\n\n' +
            cp.result.report,
        );
        // A read-only recheck cannot satisfy an outstanding change request.
        if (cp.pendingFix) {
          delete cp.pendingFix;
          next('code');
        } else next('local');
        break;
      case 'local':
        if (await updateIfNeeded()) break;
        item.stage = 'local';
        item.ci = undefined;
        save([], { beginExecution: true });
        item.ci = await workspace.test(item, config.checkMinutes, (activity) => {
          item.activity = activity;
          item.lastActivity = new Date().toISOString();
          save();
        });
        item.activity = null;
        check(item.ci.head === item.head, 'Local results refer to a different commit');
        if (guard) {
          const { head, steps = [], failed } = item.ci;
          guard.tested = { head, steps, ...(failed && { failed }) };
        }
        // Only this invocation completed checks. Later saves of the checkpoint
        // (including a pause and resume) must not emit the same outcome.
        cp.step = 'checked';
        save([], { completedChecks: true });
        break;
      case 'checked': {
        if (await updateIfNeeded()) break;
        check(item.ci.head === item.head, 'Local results refer to a different commit');
        if (passedLocally(item)) {
          next('review');
          break;
        }
        check(
          item.ci.state === 'failed' && settings.checks.includes(item.ci.failed),
          'Incomplete local verification',
        );
        const failure = 'Local `npm run ' + item.ci.failed + '` failed on `' + item.head + '`. ';
        const limit = guard && stopReason(guard, 'code');
        if (guard && (item.testFix >= maxTestFixes || limit)) {
          escalate(limit ?? 'Test fix limit reached');
          break;
        }
        if (item.testFix >= maxTestFixes) {
          item.reason =
            failure + 'Sol exhausted all three test fixes. Inspect the local report before resuming.';
          await post('Coordinator', 'BLOCKED', item.reason + ' [Latest Sol report](' + cp.sol + ')');
          throw Error(item.reason);
        }
        await scope();
        await related();
        if (!gh.local) await gh.verifyDiscussion(item, false);
        cp.previous = await post(
          'Coordinator',
          'NOTE',
          failure +
            '[Sol report](' +
            cp.sol +
            '). Returning to Sol for test fix ' +
            (item.testFix + 1) +
            ' of ' +
            maxTestFixes +
            ' before Astra review.',
        );
        item.testFix++;
        item.round++;
        next('code');
        break;
      }
      case 'review':
        check(passedLocally(item), 'Missing passing local tests');
        if (await updateIfNeeded()) break;
        delete cp.reviewRecorded;
        await stores('review', 'verdict', { paths: cp.paths, ci: item.ci, sol: cp.sol });
        break;
      case 'verdict': {
        const review = cp.result;
        // Count requests against the revision Astra actually inspected even
        // when main advanced during review. Never accept stale approval.
        const countBeforeUpdate = guard && review.status === 'REQUEST_CHANGES';
        if (!countBeforeUpdate && await updateIfNeeded()) break;
        check(passedLocally(item), 'Missing passing local tests');
        const findings = guard && reviewFindings(review);
        cp.previous = await post(
          'Astra',
          review.status,
          '[Sol report](' +
            cp.sol +
            ') · Passed locally. ' +
            item.ci.steps.join(', ') +
            '.\n\n' +
            review.report,
        );
        if (guard && !cp.reviewRecorded) {
          recordReview(guard, item, review, findings);
          cp.reviewRecorded = true;
          const reason = stopReason(guard, countBeforeUpdate ? 'code' : 'verdict');
          if (reason) {
            escalate(reason);
            break;
          }
        }
        if (review.status === 'REQUEST_CHANGES') {
          if (!guard) check(item.reviewRound < config.maxRounds, 'Review round limit reached');
          item.reviewRound++;
          item.testFix = 0;
          if (countBeforeUpdate && await updateIfNeeded(true)) break;
          item.round++;
          next('code');
          break;
        }
        check(review.status === 'APPROVE', 'Astra did not approve');
        if (gh.local) {
          await scope();
          await related();
          const status = settings.selfDevelopment ? 'human-review' : 'reviewed';
          await state(status);
          item.status = status;
          if (settings.selfDevelopment)
            item.reason =
              'Human approval required before installation. The running coordinator is unchanged.';
          delete item.checkpoint;
          save();
          return;
        }
        if (!config.autoMerge) {
          item.status = 'draft';
          delete item.checkpoint;
          save();
          return;
        }
        next('merge');
        break;
      }
      case 'merge': {
        if (await updateIfNeeded()) break;
        item.stage = 'merge';
        save();
        await refresh(false);
        await scope();
        if ((await gh.pr(item.pr)).draft) {
          const pr = await gh.verifyGate(item, false);
          if (!pr) {
            check(await updateIfNeeded(), 'PR base changed during approval');
            break;
          }
          await gh.ready(pr);
        }
        await scope();
        await related();
        await refresh(false);
        if (await updateIfNeeded()) break;
        const final = await gh.verifyGate(item, true);
        if (await updateIfNeeded()) break;
        check(final, 'PR base changed during merge');
        let m;
        try {
          m = await gh.api('pulls/' + item.pr + '/merge', 'PUT', { sha: item.head, merge_method: 'squash' });
          check(m.merged && m.sha, 'GitHub declined merge');
        } catch (error) {
          const live = await gh.pr(item.pr);
          if (live.merged && live.head.sha === item.head && live.merge_commit_sha)
            m = { sha: live.merge_commit_sha };
          else if (live.state === 'open' && (await updateIfNeeded())) break;
          else throw error;
        }
        item.merge = m.sha;
        next('merged');
        break;
      }
      case 'merged':
        return finalize();
      default:
        throw Error('Unknown checkpoint. Inspect the worktree before resuming.');
    }
  }
}
