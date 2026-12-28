// The private checkpoint is the source of truth. A resume changes the control
// session, but never the change identity or the cost of previous dispatches.
import { existsSync, lstatSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { archivePattern, validId } from './message-ids.mjs';
import { fingerprint } from './settings.mjs';
import { architectureReview, localReport, readPrivateRecord } from './inbox.mjs';
import { check, cleanReport } from './github.mjs';

export const limits = Object.freeze({ requests: 3, fixes: 4, updates: 2, calls: 12, attempts: 2 });

// The runner holds the profile writer lock. Index completed attempts in a
// separate transaction so all issue aliases advance together. The checkpoint
// still owns an in-flight attempt, including outstanding dispatch reservations.
function ledger(dir, action) {
  const path = join(dir, 'review-budgets.sqlite');
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  if (!existsSync(path)) writeFileSync(path, '', { mode: 0o600, flag: 'wx' });
  const file = lstatSync(path);
  check(file.isFile() && file.uid === process.getuid() && (file.mode & 0o077) === 0,
    'Inspect permissions on the private review index');
  const db = new DatabaseSync(path);
  try {
    db.exec('BEGIN IMMEDIATE');
    const version = db.prepare('PRAGMA user_version').get().user_version;
    check(version === 0 || version === 1, 'Unknown review index version');
    if (!version) {
      db.exec(`CREATE TABLE budgets (id TEXT PRIMARY KEY, snapshot TEXT NOT NULL);
        CREATE TABLE members (issue INTEGER PRIMARY KEY, id TEXT NOT NULL);
        CREATE TABLE uncertain (issue INTEGER PRIMARY KEY);
        PRAGMA user_version = 1;`);
      // One-time import of older guarded runs. A broken inbox archive alone
      // cannot establish a predecessor or authorize a replacement.
      const files = readdirSync(dir);
      for (const file of files.filter((name) => archivePattern.test(name))) {
        let report;
        try {
          report = readPrivateRecord(join(dir, file));
        } catch (error) {
          if (error instanceof SyntaxError || error.message === 'Invalid private record') continue;
          throw error;
        }
        if (!Array.isArray(report?.items)) continue;
        const attributable = localReport(report);
        for (const item of report.items) {
          if (!Number.isSafeInteger(item?.number)) continue;
          const guard = item.reviewGuard;
          if (guard === undefined) continue;
          if (attributable && valid(guard) && guard.issues.includes(item.number) && report.finished) {
            try {
              storeGuard(db, guard);
              continue;
            } catch (error) {
              if (!(error instanceof HistoryConflict)) throw error;
            }
          }
          // Quarantine only identifiable members of a damaged lineage.
          const mark = db.prepare('INSERT OR IGNORE INTO uncertain VALUES (?)');
          mark.run(item.number);
          if (Array.isArray(guard?.issues))
            for (const n of guard.issues) if (Number.isSafeInteger(n) && n > 0) mark.run(n);
        }
      }
      // A missing index and a missing final report must not expose an
      // earlier allowance. These independent markers contain no evidence.
      for (const file of files.filter((name) => /^review-[a-f0-9-]{36}\.json$/.test(name))) {
        const mark = readPrivateRecord(join(dir, file));
        check(Array.isArray(mark.issues) && Number.isSafeInteger(mark.generation), 'Invalid review marker');
        const row = db.prepare('SELECT snapshot FROM budgets WHERE id = ?').get(file.slice(7, -5));
        if (!row || (JSON.parse(row.snapshot).generation ?? 0) < mark.generation) {
          const exclude = db.prepare('INSERT OR IGNORE INTO uncertain VALUES (?)');
          for (const n of mark.issues) exclude.run(n);
        }
      }
    }
    const value = action(db);
    db.exec('COMMIT');
    return value;
  } finally {
    db.close();
  }
}

export class HistoryConflict extends Error {}

function requireHistory(condition, message) {
  if (!condition) throw new HistoryConflict(message);
}

function storeGuard(db, guard) {
  check(valid(guard), 'Inspect invalid review budget');
  const prior = db.prepare('SELECT snapshot FROM budgets WHERE id = ?').get(guard.changeId);
  const saved = prior && JSON.parse(prior.snapshot);
  // Import order and wall clocks carry no authority. Earlier reports lack a
  // generation, so retain the stricter counters and any terminal decision.
  const aliases = db.prepare('INSERT OR IGNORE INTO members VALUES (?, ?)');
  const member = db.prepare('SELECT id FROM members WHERE issue = ?');
  for (const n of guard.issues) {
    aliases.run(n, guard.changeId);
    if (member.get(n).id !== guard.changeId) throw new HistoryConflict('Conflicting local review history');
  }
  let snapshot = guard;
  if (saved) {
    check(valid(saved), 'Inspect invalid saved budget');
    const older = (guard.generation ?? 0) < (saved.generation ?? 0);
    if (saved.decision || (!guard.decision && (older ||
        (!guard.generation && saved.calls > guard.calls)))) snapshot = saved;
    if (snapshot === guard && !older && guard.generation) {
      if (guard.calls < saved.calls || guard.fixes < saved.fixes ||
          guard.requests < saved.requests || guard.updates < saved.updates)
        throw new HistoryConflict('Review budget would move backwards');
    }
    snapshot = { ...snapshot,
      issues: [...new Set([...saved.issues, ...guard.issues])],
      roundLimit: Math.min(saved.roundLimit, guard.roundLimit),
      generation: Math.max(saved.generation ?? 0, guard.generation ?? 0),
    };
  }
  db.prepare('INSERT OR REPLACE INTO budgets VALUES (?, ?)').run(guard.changeId, JSON.stringify(snapshot));
  return snapshot;
}

export function indexReviewBudgets(dir, report) {
  if (!report.finished || !report.items?.some((item) => item.reviewGuard)) return;
  // Rotating an already finished foreign checkpoint preserves its archive.
  // Its issue numbers remain unavailable to this profile during import.
  if (report.binding !== fingerprint) return;
  check(localReport(report), 'Review history belongs to another profile');
  ledger(dir, (db) => {
    for (const item of report.items) {
      if (!item.reviewGuard) continue;
      const { changeId, generation = 0, issues } = storeGuard(db, item.reviewGuard);
      const path = join(dir, 'review-' + changeId + '.json');
      const temp = path + '.' + crypto.randomUUID();
      writeFileSync(temp, JSON.stringify({ generation, issues }), { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temp, path);
    }
  });
}

function previousChange(dir, issue, earlier) {
  const target = issue.continues ?? issue.number;
  const prior = ledger(dir, (db) => {
    // Earlier items in this same batch may not have a dated archive yet.
    for (const item of earlier) if (item.reviewGuard) storeGuard(db, item.reviewGuard);
    const uncertain = db.prepare(`SELECT 1 FROM uncertain LEFT JOIN members USING (issue)
      WHERE issue IN (?, ?) OR id IN (SELECT id FROM members WHERE issue IN (?, ?)) LIMIT 1`);
    requireHistory(!uncertain.get(issue.number, target, issue.number, target), 'Inspect inconsistent review history');
    const rows = db.prepare(`SELECT DISTINCT snapshot FROM members JOIN budgets USING (id)
      WHERE issue IN (?, ?)`).all(issue.number, target);
    requireHistory(rows.length <= 1, 'Cannot change review lineage');
    return rows.length ? JSON.parse(rows[0].snapshot) : undefined;
  });
  requireHistory(prior || !issue.continues, 'Missing guarded predecessor. Inspect local review history.');
  return prior;
}

function valid(g) {
  return g?.version === 1 && g.binding === fingerprint && validId(g.changeId) && Number.isFinite(g.started) && Array.isArray(g.issues) &&
    (g.generation === undefined || (Number.isSafeInteger(g.generation) && g.generation >= 0)) &&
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

export function openGuard(dir, item, issue, config, earlier = []) {
  const resumed = item.reviewGuard !== undefined;
  const prior = resumed ? item.reviewGuard : previousChange(dir, issue, earlier);
  if (prior !== undefined) {
    requireHistory(valid(prior), 'Inspect invalid review budget');
    requireHistory(!resumed || prior.issues.includes(issue.number), 'Checkpoint belongs to another issue');
    requireHistory(!issue.continues || prior.issues.includes(issue.continues), 'Cannot change review lineage');
  }
  const guard = prior ?? {
    version: 1, binding: fingerprint, changeId: crypto.randomUUID(), issues: [issue.number],
    calls: 0, fixes: 0, updates: 0, requests: 0, workerMs: 0, roundLimit: limits.requests,
    started: Date.now(), scopes: [], open: [], history: [],
  };
  // An older in-flight implementation has no reliable dispatch ledger.
  if (!resumed && item.checkpoint.step !== 'claim') guard.stop = 'Untracked in-flight work';
  if (!resumed) guard.generation = (guard.generation ?? 0) + 1;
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
    // Escaping issue-closing phrases can expand the original example.
    // Keep stored examples within the same limit on the next dispatch.
    return { key, evidence: cleanReport(evidence).slice(0, 500) };
  });
}

// Do not forward arbitrary checkpoint fields to the implementation worker.
// Apply the same size, credential and key checks as on the original verdict.
export function blockerContext(guard) {
  const blockers = guard.open.map(({ key, evidence }) => {
    const [criterion, scenario, ...extra] = key.split('/');
    check(!extra.length, 'Invalid saved blocker');
    return { criterion, scenario, evidence };
  });
  return reviewFindings({ status: 'REQUEST_CHANGES', blockers });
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
