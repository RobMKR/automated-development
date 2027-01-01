import { createHash } from 'node:crypto';
import { fingerprint, settings } from './settings.mjs';
import { localReport } from './inbox.mjs';
import { identified, validId } from './message-ids.mjs';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { options } from './options.mjs';
import { check, passedLocally } from './github.mjs';
import { stoppedReview } from './review-snapshot.mjs';

export const protocol = 1;
const minute = 60000;
const actions = new Set(['stop', 'pause', 'after', 'continue']);
export function intentFile(dir) {
  const path = join(dir, 'control.json');
  return {
    read(id) {
      try {
        const cmd = JSON.parse(readFileSync(path, 'utf8'));
        check(validId(cmd?.id) && actions.has(cmd.action), 'Invalid saved command');
        if (cmd.id === id) return cmd.action;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    },
    write(id, action) {
      check(validId(id) && actions.has(action), 'Invalid run command');
      const tmp = path + '.' + process.pid;
      writeFileSync(tmp, JSON.stringify({ id, action }), { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

export function controlStatus(report, live, read, now = Date.now()) {
  if (report?.protocol !== protocol || report.finished) return { mode: live ? 'legacy' : 'idle' };
  const id = report.session;
  const action = read(id);
  check(action === undefined || actions.has(action), 'Invalid saved command');
  const cmd = action ?? (report.stopAfterIssue ? 'after' : undefined);
  if (live)
    return {
      id,
      mode:
        cmd === 'pause' ? 'pausing' : cmd === 'after' ? 'draining' : cmd === 'stop' ? 'stopping' : 'running',
    };
  // A crash may separate an item's stop from the batch suspension write.
  const last = report.items.at(-1)?.status;
  const pending = ['paused', 'stopped'].includes(last) ? last : undefined;
  const mode = report.suspended || pending || (cmd === 'stop' ? 'stopped' : cmd === 'pause' ? 'paused' : 'interrupted');
  const frozen = report.suspended === 'paused' || report.suspended === 'stopped';
  const remaining = report.deadline - (frozen ? report.suspendedAt : now);
  return {
    id,
    mode,
    number: unfinished(report)?.number,
    auto: !settings.selfDevelopment && mode === 'interrupted' && report.suspendedAt === undefined &&
      remaining > 0 && !report.recoveryInProgress,
    // Bind the display to the persisted snapshot, pending command and expiry
    // boundary. A ticking positive remainder must not invalidate a click.
    version: createHash('sha256').update(JSON.stringify([report, cmd, remaining <= 0])).digest('hex'),
    remaining: Math.max(0, remaining),
    after: cmd === 'after',
  };
}

// Only trusted options are restored. A checkpoint cannot supply executable paths,
// worker model names, environment values or arbitrary CLI flags.
export function restoredConfig(c) {
  check(c && typeof c.autoMerge === 'boolean' && typeof c.slack === 'boolean' &&
    [c.maxHours, c.maxIssues, c.maxRounds, c.stopAtPercent, c.batteryPercent].every(Number.isFinite) &&
    typeof c.order === 'string', 'Invalid recovery settings');
  check(!c.autoMerge || (settings.delivery === 'direct' && settings.merge), 'Merge is unavailable');
  check(!c.slack || (settings.delivery === 'direct' && settings.slack), 'Slack is unavailable');
  check(c.delivery === undefined || c.delivery === settings.delivery, 'Saved delivery changed');
  check(c.queue === undefined && c.rebaseIssue === undefined && c.rebaseHead === undefined &&
    (c.resumeIssue === undefined
      ? c.mode === 'run' && c.resumeHead === undefined
      : c.mode === 'resume-issue' && settings.delivery === 'direct' && c.maxIssues === 1 &&
        Number.isSafeInteger(c.resumeIssue) && typeof c.resumeHead === 'string'), 'Invalid saved run mode');
  const args = [
    '--battery',
    String(c.batteryPercent),
    '--reserve',
    String(c.stopAtPercent),
    '--issues',
    String(c.maxIssues),
    '--rounds',
    String(c.maxRounds),
    '--order',
    c.order,
  ];
  const mins = c.maxHours * 60;
  if (Math.abs(mins - Math.round(mins)) < 1e-8) args.push('--minutes', String(Math.round(mins)));
  else args.push('--hours', String(c.maxHours));
  if (c.resumeIssue !== undefined) args.push('--resume-issue', c.resumeIssue + '@' + c.resumeHead);
  if (!c.autoMerge) args.push('--draft-only');
  if (c.slack) args.push('--slack');
  const restored = options(args);
  check(restored.startAbovePercent === c.startAbovePercent, 'Invalid saved reserve');
  return restored;
}

function timestamp(value) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

const terminal = new Set(['blocked', 'needs-input', 'draft', 'merged', 'reviewed', 'human-review']);
const steps = new Set([
  'guard-rejected', 'architecture', 'claim', 'triage', 'decision', 'code', 'publish', 'local-report',
  'draft', 'update', 'recheck', 'rechecked', 'local', 'checked', 'review', 'verdict', 'merge', 'merged',
]);

const hash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const revision = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const present = value => typeof value === 'string' && value.length > 0;
const validHandoffs = item => item.handoffs === undefined ||
  (Array.isArray(item.handoffs) && item.handoffs.every(h => present(h?.body)));

// Check static evidence before the session switch. Live issue, workspace,
// permission and PR checks still belong to the individual workflow steps.
function validPending(item, config) {
  const cp = item.checkpoint;
  const step = cp === undefined ? 'claim' : cp?.step;
  if (!steps.has(step)) return false;
  const refusal = step === 'guard-rejected' || (step === 'architecture' && !item.path);
  if ((refusal || step === 'architecture') && !settings.localIssues) return false;
  if (step === 'claim' || step === 'triage' || refusal) {
    const claim = item.claim;
    if (!hash(claim?.issue) || !hash(claim.scope) || !present(claim.authorization) ||
        (cp?.scope !== undefined && cp.scope !== claim.scope)) return false;
    if (cp?.transition && (cp.transition.from !== 'ready' ||
        cp.transition.to !== (refusal ? 'blocked' : 'running') ||
        cp.transition.authorization !== claim.authorization)) return false;
    if (step === 'claim') return item.stage === 'claim';
    if (refusal) return true;
  }
  if (cp.authorized !== true || !hash(cp.scope) || !present(item.path) ||
      !present(item.branch) || !revision(item.base)) return false;
  if (step === 'triage' || step === 'architecture') return true;
  const result = cp.result;
  if (['decision', 'publish', 'draft', 'local-report', 'rechecked', 'verdict'].includes(step) &&
      !present(result?.report)) return false;
  if (step === 'decision') return ['READY', 'NEEDS_CLARIFICATION'].includes(result.status);
  if (step === 'verdict' && !['APPROVE', 'REQUEST_CHANGES'].includes(result.status)) return false;
  if (step === 'rechecked' && result.status !== 'FIXES') return false;
  if (!Number.isSafeInteger(item.round) || item.round < 1 ||
      item.reviewRound === undefined || item.testFix === undefined) return false;
  if (['publish', 'draft', 'local-report'].includes(step) &&
      result.status !== (item.round > 1 ? 'FIXES' : 'IMPLEMENTED')) return false;
  if (step === 'code' || step === 'publish') return true;
  if (!revision(item.head)) return false;
  if (step === 'draft') return settings.delivery === 'direct';
  if (step === 'local-report') return settings.delivery === 'local';
  if (settings.delivery === 'direct' && (!Number.isSafeInteger(item.pr) || item.pr <= 0)) return false;
  if (['update', 'recheck', 'rechecked'].includes(step) && !revision(cp.prior?.head)) return false;
  if (step === 'checked' && item.ci?.head !== item.head) return false;
  if (['review', 'verdict', 'merge', 'merged'].includes(step) && !passedLocally(item)) return false;
  if (step === 'merge' || step === 'merged')
    return config.autoMerge && cp.result?.status === 'APPROVE' && (step !== 'merged' || revision(item.merge));
  return true;
}

function validItem(item, last, config) {
  if (!Number.isSafeInteger(item?.number) || item.number <= 0 ||
      (config.resumeIssue && item.number !== config.resumeIssue)) return false;
  if (item.status === 'paused' && item.checkpoint === undefined) return false;
  if (item.testFix !== undefined && (!Number.isSafeInteger(item.testFix) || item.testFix < 0 || item.testFix > 3))
    return false;
  if (item.reviewRound !== undefined && (!Number.isSafeInteger(item.reviewRound) ||
      item.reviewRound < 1 || item.reviewRound > config.maxRounds)) return false;
  if (!validHandoffs(item)) return false;
  if (terminal.has(item.status) && item.checkpoint === undefined) return true;
  return last && ['running', 'stopped', 'paused', 'blocked'].includes(item.status) &&
    validPending(item, config);
}

// Dashboard and runner share the same admission rules. A missing file is
// idle. A malformed report must never be treated as a missing file.
export function checkpointStatus(report, live, read, now = Date.now()) {
  // Even a new session will poll the same control file. Reject damage now,
  // while a well-formed command belonging to an older session is harmless.
  if (report === undefined || report?.finished !== undefined) read(undefined);
  if (report === undefined) return controlStatus(undefined, live, read, now);
  check(report && timestamp(report.started) && Array.isArray(report.items), 'Invalid saved run');
  const start = Date.parse(report.started);
  identified(report);
  if (report.finished !== undefined) {
    // Completed history can belong to an older binding. It is never resumed.
    check(timestamp(report.finished) && Date.parse(report.finished) >= start && Date.parse(report.finished) <= now &&
      report.suspended === undefined && report.suspendedAt === undefined &&
      report.items.every(i => Number.isSafeInteger(i?.number) && i.number > 0 &&
        i.checkpoint === undefined && validHandoffs(i) &&
        (terminal.has(i.status) || (report.protocol === undefined && report.session === undefined &&
          stoppedReview(i, i.number)))),
      'Invalid finished checkpoint');
    return controlStatus(undefined, live, read, now);
  }
  check(report.protocol === protocol, 'Incompatible checkpoint. Inspect the saved run.');
  check(report.binding === fingerprint, 'Restore the saved profile before resuming');
  check(validId(report.session) && start <= now && Number.isFinite(report.deadline) &&
    report.deadline > start && (report.delivery === undefined || report.delivery === settings.delivery) &&
    [report.stopAfterIssue, report.recoveryInProgress].every(v => v === undefined || typeof v === 'boolean'),
    'Invalid saved session');
  const paused = ['paused', 'stopped'].includes(report.suspended);
  check(paused
    ? Number.isSafeInteger(report.suspendedAt) && report.suspendedAt >= start && report.suspendedAt <= now
    : report.suspended === undefined && report.suspendedAt === undefined, 'Invalid suspension time');
  const config = restoredConfig(report.config);
  check(report.deadline - (paused ? report.suspendedAt : now) <= config.maxHours * 3600000 + 1000,
    'Invalid remaining runtime');
  check(settings.delivery !== 'local' || localReport(report), 'Invalid local checkpoint');
  check(Array.isArray(report.skipped) && report.skipped.every(row => Number.isSafeInteger(row?.number) &&
      row.number > 0 && (row.claimRefused === undefined || row.claimRefused === true)) &&
    (report.events === undefined || Array.isArray(report.events)) &&
    report.items.length <= config.maxIssues &&
    report.items.every((item, index) => validItem(item, index === report.items.length - 1, config)),
    'Invalid saved items');
  const attempted = [...report.items, ...report.skipped.filter(row => row.claimRefused)];
  check(attempted.length <= config.maxIssues && new Set(attempted.map(row => row.number)).size === attempted.length,
    'Invalid saved issue attempts');
  return controlStatus(report, live, read, now);
}

export function checkpointKey(state) {
  check(validId(state.id) && /^[a-f0-9]{64}$/.test(state.version) &&
    ['paused', 'stopped', 'interrupted'].includes(state.mode), 'No suspended run to resume');
  return state.id + ':' + state.version;
}

export function resumeReport(report, state, automatic, now = Date.now()) {
  check(
    report?.protocol === protocol &&
      !report.finished &&
      state.id === report.session &&
      ['paused', 'stopped', 'interrupted'].includes(state.mode),
    'No suspended run to resume',
  );
  check(!automatic || state.auto, 'Automatic restart unavailable');
  const config = restoredConfig(report.config);
  const cap = config.maxHours * 60 * minute;
  check(Number.isFinite(state.remaining) && state.remaining <= cap + 1000, 'Invalid remaining runtime');
  // A fresh, explicit Resume is required to renew an expired wall-time limit.
  report.deadline = now + (state.remaining || cap);
  report.config = config;
  report.session = crypto.randomUUID();
  report.recoveryInProgress = automatic;
  // Carry this intent in the same atomic write as the new session. A crash
  // before that write leaves the old control file valid for the old session.
  report.stopAfterIssue = state.after;
  delete report.stop;
  delete report.suspended;
  delete report.suspendedAt;
  return report;
}

export function gate(report, control, read) {
  function boundary(between = false) {
    control.signal.throwIfAborted();
    const action = read(report.session) ?? (report.stopAfterIssue ? 'after' : undefined);
    if (action === 'stop' || action === 'pause') {
      control.abort(Error(action === 'pause' ? 'Paused at checkpoint' : 'Stop requested'));
      control.signal.throwIfAborted();
    }
    return between && action === 'after';
  }
  return boundary;
}

export function unfinished(report) {
  const last = report.items.at(-1);
  return last && (last.checkpoint || last.status === 'running' || last.status === 'stopped')
    ? last
    : undefined;
}
