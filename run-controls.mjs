import { createHash } from 'node:crypto';
import { fingerprint, settings } from './settings.mjs';
import { localReport } from './inbox.mjs';
import { identified, validId } from './message-ids.mjs';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { options } from './options.mjs';
import { check } from './github.mjs';

export const protocol = 1;
const minute = 60000;
export function intentFile(dir) {
  const path = join(dir, 'control.json');
  return {
    read(id) {
      try {
        const cmd = JSON.parse(readFileSync(path, 'utf8'));
        if (cmd.id === id) return cmd.action;
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    },
    write(id, action) {
      check(id && ['pause', 'after', 'continue', 'stop'].includes(action), 'Invalid run command');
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
  check(action === undefined || ['stop', 'pause', 'after', 'continue'].includes(action), 'Invalid saved command');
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
    auto: mode === 'interrupted' && report.suspendedAt === undefined && remaining > 0 && !report.recoveryInProgress,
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

function validItem(item, last, config) {
  if (!Number.isSafeInteger(item?.number) || item.number <= 0 ||
      (config.resumeIssue && item.number !== config.resumeIssue)) return false;
  if (item.status === 'paused' && item.checkpoint === undefined) return false;
  if (item.testFix !== undefined && (!Number.isSafeInteger(item.testFix) || item.testFix < 0 || item.testFix > 3))
    return false;
  if (item.reviewRound !== undefined && (!Number.isSafeInteger(item.reviewRound) ||
      item.reviewRound < 1 || item.reviewRound > config.maxRounds)) return false;
  if (item.checkpoint !== undefined) {
    const step = item.checkpoint?.step;
    if (!last || !steps.has(step) || (terminal.has(item.status) && item.status !== 'blocked')) return false;
    if ((step === 'merge' || step === 'merged') && !config.autoMerge) return false;
    if (step === 'draft' && settings.delivery !== 'direct') return false;
    if (step === 'local-report' && settings.delivery !== 'local') return false;
  }
  return terminal.has(item.status) || (last && ['running', 'stopped', 'paused'].includes(item.status));
}

// Dashboard and runner share the same admission rules. A missing file is
// idle. A malformed report must never be treated as a missing file.
export function checkpointStatus(report, live, read, now = Date.now()) {
  if (report === undefined) return controlStatus(undefined, live, read, now);
  check(report && timestamp(report.started) && Array.isArray(report.items), 'Invalid saved run');
  const start = Date.parse(report.started);
  identified(report);
  if (report.finished !== undefined) {
    // Completed history can belong to an older binding. It is never resumed.
    check(timestamp(report.finished) && Date.parse(report.finished) >= start && Date.parse(report.finished) <= now &&
      report.suspended === undefined && report.suspendedAt === undefined &&
      report.items.every(i => terminal.has(i?.status) && i.checkpoint === undefined),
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
  check(Array.isArray(report.skipped) && report.skipped.every(row => Number.isSafeInteger(row?.number)) &&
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
