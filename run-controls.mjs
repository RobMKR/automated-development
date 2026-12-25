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
  const cmd = read(id);
  if (live)
    return {
      id,
      mode:
        cmd === 'pause' ? 'pausing' : cmd === 'after' ? 'draining' : cmd === 'stop' ? 'stopping' : 'running',
    };
  const mode = report.suspended || (cmd === 'stop' ? 'stopped' : cmd === 'pause' ? 'paused' : 'interrupted');
  const remaining = report.deadline - (report.suspendedAt ?? now);
  return {
    id,
    mode,
    number: unfinished(report)?.number,
    auto: mode === 'interrupted' && remaining > 0 && !report.recoveryInProgress,
    remaining: Math.max(0, remaining),
    after: cmd === 'after',
  };
}

// Only trusted options are restored. A checkpoint cannot supply executable paths,
// worker model names, environment values or arbitrary CLI flags.
export function restoredConfig(c) {
  check(typeof c.autoMerge === 'boolean' && typeof c.slack === 'boolean', 'Invalid recovery settings');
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
  return options(args);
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
  delete report.stop;
  delete report.suspended;
  delete report.suspendedAt;
  return report;
}

export function gate(report, control, read) {
  function boundary(between = false) {
    control.signal.throwIfAborted();
    const action = read(report.session);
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
