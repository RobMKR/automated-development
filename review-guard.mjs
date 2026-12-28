// The private checkpoint is the source of truth. A resume changes the control
// session, but never the change identity or the cost of previous dispatches.
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { archivePattern } from './message-ids.mjs';
import { fingerprint } from './settings.mjs';
import { architectureReview, localReport, readPrivateRecord } from './inbox.mjs';
import { check, cleanReport } from './github.mjs';

export const limits = Object.freeze({ requests: 3, fixes: 4, updates: 2, calls: 12, attempts: 2 });

function previousChange(dir, issue) {
  const target = issue.continues ?? issue.number;
  // Each successor carries the whole chain, so even a second successor
  // pointing to the original issue sees the most recent budget.
  const entries = readdirSync(dir);
  const files = entries.filter((name) => archivePattern.test(name));
  files.sort();
  if (entries.includes('latest.json')) files.push('latest.json');
  for (const name of files.reverse()) {
    const report = readPrivateRecord(join(dir, name));
    check(Array.isArray(report.items), 'Inspect unreadable local review history');
    for (const prior of report.items.slice().reverse()) {
      const guard = prior.reviewGuard;
      if (guard === undefined) continue;
      check(Array.isArray(guard?.issues), 'Inspect invalid review budget');
      if (!guard.issues.includes(target) && !guard.issues.includes(issue.number)) continue;
      check(localReport(report) && guard.binding === fingerprint, 'Review history belongs to another profile');
      check(guard.issues.includes(target), 'Cannot change review lineage');
      return guard;
    }
  }
  check(!issue.continues, 'Missing guarded predecessor. Inspect local review history.');
}

function valid(g) {
  return g?.version === 1 && g.binding === fingerprint && typeof g.changeId === 'string' &&
    /^[0-9a-f-]{36}$/.test(g.changeId) && Number.isFinite(g.started) && Array.isArray(g.issues) &&
    g.issues.length && g.issues.every((n) => Number.isSafeInteger(n) && n > 0) &&
    [g.calls, g.fixes, g.updates, g.requests, g.workerMs].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    Number.isInteger(g.roundLimit) && g.roundLimit > 0 && g.roundLimit <= limits.requests &&
    g.calls <= limits.calls && g.fixes <= Math.min(g.calls, limits.fixes) && g.updates <= limits.updates &&
    Array.isArray(g.open) && g.open.every((entry) => typeof entry?.key === 'string' &&
      Number.isSafeInteger(entry.firstFix) && entry.firstFix >= 0 && entry.firstFix <= g.fixes) &&
    Array.isArray(g.scopes) && Array.isArray(g.history) && g.history.length <= g.calls &&
    g.history.filter((entry) => entry?.verdict === 'REQUEST_CHANGES').length === g.requests &&
    (!g.decision || (g.stop && g.decision.reason === g.stop && g.issues.includes(g.decision.issue)));
}

export function openGuard(dir, item, issue, config) {
  const resumed = item.reviewGuard !== undefined;
  const prior = resumed ? item.reviewGuard : previousChange(dir, issue);
  if (prior !== undefined) {
    check(valid(prior), 'Inspect invalid review budget');
    check(!resumed || prior.issues.includes(issue.number), 'Checkpoint belongs to another issue');
    check(!issue.continues || prior.issues.includes(issue.continues), 'Cannot change review lineage');
  }
  const guard = prior ?? {
    version: 1, binding: fingerprint, changeId: crypto.randomUUID(), issues: [issue.number],
    calls: 0, fixes: 0, updates: 0, requests: 0, workerMs: 0, roundLimit: limits.requests,
    started: Date.now(), scopes: [], open: [], history: [],
  };
  // An older in-flight implementation has no reliable dispatch ledger.
  if (!resumed && item.checkpoint.step !== 'claim') guard.stop = 'Untracked in-flight work';
  if (!guard.issues.includes(issue.number)) guard.issues.push(issue.number);
  guard.roundLimit = Math.min(guard.roundLimit, config.maxRounds ?? limits.requests);
  item.reviewGuard = guard;
  return guard;
}

// Check before dispatch, including when resuming directly at a worker step.
// A dispatch reserved before a crash still counts. A saved verdict is
// processed without dispatching a second worker.
export function stopReason(g, step) {
  if (g.stop) return g.stop;
  if (g.requests >= g.roundLimit) return 'Review round limit reached';
  if (step === 'update' && g.updates >= limits.updates) return 'Main update limit reached';
  if (['triage', 'code', 'review', 'recheck', 'update'].includes(step) && g.calls >= limits.calls)
    return 'Worker call limit reached';
  if (step === 'code' && g.fixes >= limits.fixes) return 'Total fix limit reached';
}

// Finding numbers and report prose can change. Astra supplies stable keys
// for the acceptance criterion and failing scenario across revisions.
export function reviewFindings(review) {
  const value = review.blockers;
  check(['APPROVE', 'REQUEST_CHANGES'].includes(review.status), 'Missing review verdict');
  check(Array.isArray(value) && value.length <= 32, 'Invalid review findings');
  const keys = new Set();
  check(review.status !== 'APPROVE' || !value.length, 'Approval has unresolved blockers');
  return value.map(({ criterion, scenario, evidence }) => {
    for (const part of [criterion, scenario])
      check(typeof part === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(part), 'Invalid review finding key');
    const key = criterion + '/' + scenario;
    check(!keys.has(key), 'Duplicate review finding');
    keys.add(key);
    check(typeof evidence === 'string' && evidence.length <= 500, 'Invalid review evidence');
    return { key, evidence: cleanReport(evidence) };
  });
}

export function recordReview(g, item, review, findings) {
  const requested = review.status === 'REQUEST_CHANGES';
  const keys = findings.map(({ key }) => key);
  const prior = new Map(g.open.map((entry) => [entry.key, entry]));
  const missing = requested && !keys.length;
  const resolved = missing ? [] : [...prior.keys()].filter((key) => !keys.includes(key));
  if (!missing) {
    g.open = findings.map(({ key, evidence }) => ({
      key, evidence, firstFix: prior.get(key)?.firstFix ?? g.fixes,
    }));
  }
  if (requested) g.requests++;
  if (g.open.some(({ firstFix }) => g.fixes - firstFix >= limits.attempts))
    g.stop = 'Same blocker after two fixes';
  g.history.push({
    number: item.number, head: item.head, verdict: review.status, checks: item.ci.steps,
    findings, resolved, handoff: item.handoffs.at(-1).url,
  });
  if (missing) g.stop = 'Missing blocker evidence';
}

export function stopReview(g, reason, item) {
  g.stop ??= reason;
  const tested = g.tested;
  g.decision ??= {
    reason: g.stop, issue: item.number, elapsedMs: Math.max(0, Date.now() - g.started),
    ...(tested && { lastTested: tested.head, checks: tested.steps }),
    ...(tested?.failed && { failed: tested.failed }),
    next: 'Reassess the design or split the scope. Record the decision and obtain approval for a new budget.',
  };
  return architectureReview + '. ' + g.stop + '. ' + g.decision.next;
}
