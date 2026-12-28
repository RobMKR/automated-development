import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstatSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprint, fixture, settings, stateDir } from './settings.mjs';
import { readPrivate as read } from './private-storage.mjs';
import { check } from './validation.mjs';
import { issueOrder } from './issue-order.mjs';

export const localInbox = settings.delivery === 'local' && !settings.slack;
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const issueNumber = (n) => Number.isSafeInteger(n) && n > 0;
const date = (value) => {
  if (typeof value !== 'string') return;
  const utc = value.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z');
  if (Number.isFinite(Date.parse(utc)) && new Date(utc).toISOString() === utc) return value;
};
const outcomes = new Map([
  ['READY', 'Ready for implementation'],
  ['STARTED', 'Implementation started'],
  ['IMPLEMENTED', 'Implementation report'],
  ['FIXES', 'Revision report'],
  ['REQUEST_CHANGES', 'Review findings'],
  ['APPROVE', 'Review passed'],
  ['BLOCKED', 'Blocked'],
  ['NEEDS_CLARIFICATION', 'Clarification requested'],
  ['NOTE', 'Coordinator update'],
]);
const stages = new Map([
  ['claim', 'Picked up'], ['triage', 'Checking scope'], ['implement', 'Implementing'],
  ['local', 'Running local checks'], ['review', 'Reviewing'], ['fix', 'Fixing findings'],
  ['update', 'Updating from main'], ['recheck', 'Rechecking revision'],
]);

const results = new Set([
  'Local checks passed', 'Issue documentation failed', 'Playwright failed', 'Project checks failed',
]);
const interruptions = new Set(['blocked', 'stopped', 'paused']);
const stops = new Set([
  'Queue exhausted', 'Issue limit reached', 'Stopped after issue', 'Stop requested', 'Paused at checkpoint',
]);
export const stopLabel = (reason) => stops.has(reason) ? reason : 'Run stopped';
export const safeHead = (s) => typeof s === 'string' && /^[a-f0-9]{40}$/.test(s) ? s : undefined;
export const safeBranch = (item) =>
  typeof item.branch === 'string' &&
  item.branch.startsWith('codex/automated-' + item.number + '-') &&
  /^codex\/automated-\d+-[a-f0-9]{8}$/.test(item.branch) ? item.branch : undefined;

// Only short, plain prose. Reject the whole field, including any unsafe suffix.
export function prose(value, max = 480) {
  if (typeof value !== 'string' || value.length > max || !value.trim() ||
      value.normalize('NFKC') !== value) return;
  if (!/^[\p{L}\p{M}\p{N} .,?!#'’“”"()–—-]+$/u.test(value)) return;
  // Credential prefixes can survive the character and length restrictions.
  if (/(?:glpat|gloas|glrt|glcbt|gldt|glft|glagent|glimt|glptt|glsoat|glrtr|glwt|github-pat|pypi|hf)-[a-z0-9-]+/i.test(value)) return;
  if (/\bbasic +[a-z0-9]{4,}\b/i.test(value)) return;
  if (/\b(?:pass[ -]?(?:codes?|words?|keys?)|otp|totp|hotp|mfa|2fa|pin(?:s|[ -]?codes?)?|cvv|cvc|seed phrase|recovery phrase)\b/i.test(value)) return;
  if (/\b(?:one[ -]?time|verification|login|security|access|recovery|backup|auth(?:entication)?|reset|confirmation|sms|sign[ -]?in)[ -]?(?:codes?|pins?|passwords?)\b/i.test(value)) return;
  if (/\b(?:code|otp|pin|passcode)[ -]*(?:is[ -]*)?#?\d{4,8}\b/i.test(value)) return;
  if (/\b(?:password|passphrase|pwd|bearer|auth(?:orization)?|credentials?|cookie|secret\w*|tokens?|api[ -]?key|private key|access key|prompt\w*|instructions?|system|developer|stdout|stderr|logs?|trace\w*|exception|stack|failure tail|output|command|environment|ignore previous|BEGIN|error|failed|debug|npm|sudo|ssh|curl)\b|[a-z0-9]{24}|\d{10}|\b(?:gh[pousr]|sk|xox\w|AKIA)[-\w]{4}|\w+\.\w{2,}\b/i.test(value)) return;
  return value.trim();
}

export function handoffView(item, h) {
  if (!h?.local || h.n !== item.number || typeof h.body !== 'string') return;
  if (h.body.length > 16384) return;
  const [header, ...lines] = h.body.split('\n\n');
  const match = /^\[Automation\]\[(Astra|Sol|Coordinator)\]\[([A-Z_]+)\] issue=(\d+)$/.exec(header);
  if (!match || Number(match[3]) !== item.number || !outcomes.has(match[2])) return;
  const kind = match[2];
  // Reports use fixed outcomes. History attaches revision and check evidence
  // from structured records, even when the report looks like plain prose.
  // Only the standalone first question is displayable. The queue key below
  // still commits to every byte of the original handoff, including the tail.
  let summary;
  if (kind === 'NEEDS_CLARIFICATION') {
    const first = (lines[0] ?? '').split(/\r?\n/, 1)[0].replace(/^ +| +$/g, '');
    if (first.endsWith('?') && /\p{L}/u.test(first)) summary = prose(first, 499);
  }
  return { actor: match[1], kind, summary, text: outcomes.get(kind) + (summary ? ' · ' + summary : '') };
}

export function questionKey(item) {
  const h = item.handoffs?.at(-1);
  if (typeof h?.body !== 'string' || !h.body.startsWith('[Automation][Astra]') ||
      handoffView(item, h)?.kind !== 'NEEDS_CLARIFICATION' ||
      !/^[a-f0-9]{64}$/.test(item.question?.scope) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.question?.nonce)) return;
  return digest(fingerprint, item.number, item.question, h);
}

function write(path, value) {
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  try {
    renameSync(temp, path);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // Preserve the original write failure if the directory also changed.
    }
    throw error;
  }
}

const preference = (dir) => join(dir, 'alerts-' + fingerprint + '.json');
const labelFile = (dir) => join(dir, 'label-' + fingerprint + '.json');
function validName(value) {
  return typeof value === 'string' && value.length <= 28 &&
    (value === '' || (!/\b(?:api key|token|password|basic|private|secret|auth|key|code|pin|otp|bearer|credential)\b/i.test(value) &&
      /^[A-Za-z][A-Za-z0-9]*(?:[ -][A-Za-z0-9]+)*$/.test(value) && !!prose(value)));
}

function preferences(dir) {
  try {
    const path = preference(dir);
    const value = lstatSync(path, { throwIfNoEntry: false }) ? read(path) : false;
    const enabled = typeof value === 'boolean' ? value : value?.enabled;
    const legacy = typeof value === 'boolean' ? '' : value?.name;
    const name = lstatSync(labelFile(dir), { throwIfNoEntry: false }) ? read(labelFile(dir)) : legacy;
    if (typeof enabled === 'boolean' && validName(legacy) && validName(name)) return { enabled, name };
  } catch {
    // Missing or damaged preferences default to private, silent delivery.
  }
  return { enabled: false, name: '' };
}

const script = `on run argv
display notification (item 1 of argv) with title (item 2 of argv)
end run`;
function notify(message, title) {
  if (fixture || process.platform !== 'darwin') return;
  const child = spawn('/usr/bin/osascript', ['-e', script, '--', message, title], {
    stdio: 'ignore', env: {}, timeout: 5000,
  });
  child.on('error', () => {});
}

// A saved cursor consumes the attempt even on denial or process death.
// Seed it from the checkpoint on resume, never from imported history.
export function localSave(report, persist, dir = stateDir, send = notify) {
  let cursor = report.events?.length ?? 0;
  let suspended = report.suspended;
  let finished = report.finished;
  return () => {
    const alerts = [];
    const events = report.events ?? [];
    for (const event of events.slice(cursor)) {
      if (event.status === 'needs-input') alerts.push('Clarification requested');
      if (['blocked', 'stopped'].includes(event.status)) {
        // The runner saves the item before the outer catch saves suspension.
        // The session changes on Resume, even if no new stage was reached.
        event.interruption = report.session ?? report.started;
        alerts.push('Work stopped');
      }
    }
    const last = events.at(-1);
    const stopped = !!last?.interruption && last.interruption === (report.session ?? report.started);
    if (report.suspended && !suspended) {
      const interruption = {
        time: new Date(report.suspendedAt).toISOString(),
        number: report.items.at(-1)?.number,
        mode: report.suspended,
        session: report.session,
      };
      if (stopped) interruption.event = events.length - 1;
      const history = report.interruptions ??= [];
      if (history.at(-1)?.session !== interruption.session ||
          history.at(-1)?.time !== interruption.time || history.at(-1)?.event !== interruption.event)
        history.push(interruption);
      if (report.suspended === 'stopped' && !stopped) alerts.push('Work stopped');
    }
    if (report.finished && !finished && !(report.failedRun && stopped))
      alerts.push(report.failedRun ? 'Run stopped' : 'Batch complete');
    persist(report);
    cursor = events.length;
    suspended = report.suspended;
    finished = report.finished;
    const preference = alerts.length && preferences(dir);
    if (preference?.enabled) {
      for (const message of alerts) {
        try {
          Promise.resolve(send(message, 'Automation · ' + (preference.name || 'Port ' + settings.port))).catch(() => {});
        } catch {
          // Delivery is optional. The checkpoint already owns this event.
        }
      }
    }
  };
}

export function localReport(report) {
  return report?.binding === fingerprint &&
    [report.delivery, report.config?.delivery].every((mode) => mode === undefined || mode === 'local') &&
    [report.config?.slack, report.slack, report.config?.autoMerge].every((flag) =>
      flag === undefined || flag === false) && Array.isArray(report.items) &&
    report.items.every((i) => issueNumber(i?.number) && !i.pr && !i.prUrl &&
      Array.isArray(i.handoffs ?? []) && !i.handoffs?.some((h) => h?.local !== true));
}

const isLocalInterruption = (status) => status === 'paused' || status === 'stopped';
const separateExecution = Symbol('separate local execution');
const inferredHead = Symbol('inferred local revision');

// A failed check advances both counters before the fix begins. An
// interruption at this boundary is still part of the failed execution.
function pendingFix(prior, event) {
  return prior?.status === 'running' && isLocalInterruption(event.status) &&
    Number.isSafeInteger(prior.round) && Number.isSafeInteger(prior.testFix) &&
    event.round === prior.round + 1 && event.testFix === prior.testFix + 1;
}

function sameCheck(prior, event, failed) {
  const changed = (field) => prior[field] != null && event[field] != null && prior[field] !== event[field];
  if (changed('head') || changed('reviewRound')) return false;
  return (!changed('round') && !changed('testFix')) || (failed && pendingFix(prior, event));
}

// A pause, resume or terminal block can omit part of the attempt. Carry
// known fields forward only after checking the new evidence for conflicts.
function continuedCheck(prior, event, failed, restored = false) {
  if (prior?.stage !== 'local' || event.stage !== 'local' || prior.number !== event.number) return;
  if (event[separateExecution]) return;
  const resume = event.status === 'running' && isLocalInterruption(prior.status);
  const blocked = event.status === 'blocked' && !event.result;
  if (!resume && !blocked && !isLocalInterruption(event.status) && !restored) return;
  if (!sameCheck(prior, event, failed)) return;
  const continuation = attemptFields(prior, event);
  continuation.result = event.result || prior.result;
  return continuation;
}

function attemptFields(prior, event) {
  return {
    ...event,
    head: event.head ?? prior.head,
    round: event.round ?? prior.round,
    testFix: event.testFix ?? prior.testFix,
    reviewRound: event.reviewRound ?? prior.reviewRound,
  };
}

function retainedChecks(item) {
  const head = safeHead(item.head);
  if (head && item.ci?.head === head && ['passed', 'failed'].includes(item.ci.state)) return item.ci;
}

// Resolve the revision before collapsing copied outcomes or assigning receipts.
// CI still describes the previous run during fix entry. Only a subsequent
// local run can claim it for a different sequence of checks.
function checkHistory(events, items) {
  const retained = new Map(items.map((item) => [item.number, retainedChecks(item)]));
  const checks = new Map(items.map((item) => [item.number, {}]));
  function opposite(check, state) {
    return check.recorded && state && (check.recorded === 'Local checks passed') !== (state === 'passed');
  }
  function resolve(check, revision, state) {
    const { start, head, completed } = check;
    if (start === undefined) return;
    // With no baseline head, a resultless resume is only a candidate.
    // Assign it a separate receipt once the outcomes distinguish it.
    if (!head && !completed && !opposite(check, state)) return;
    if (revision && revision !== head) {
      const resumed = { ...events[start], head: revision, [inferredHead]: true };
      // A missing earlier head would otherwise match any revision during
      // receipt assignment, even after opposite outcomes proved a boundary.
      if (!head) resumed[separateExecution] = true;
      events[start] = resumed;
    } else if (!revision && completed) {
      // A second recorded run after a resultless interruption can still
      // establish a boundary, but cannot prove the missing revision.
      events[start] = { ...events[start], [separateExecution]: true };
    }
  }
  events.forEach((event, index) => {
    let check = checks.get(event.number);
    if (!check || event.stage === 'review') return;
    if (event.stage !== 'local') {
      check.closed = true;
      return;
    }
    const head = safeHead(event.head);
    // A headless resume can be a different revision. Its own outcome
    // determines whether both counters can advance before the fix.
    const ci = retained.get(event.number);
    const recordedFailure = check.recorded && check.recorded !== 'Local checks passed';
    let failed = check.resumed && ci && ci.head !== check.head ? ci.state === 'failed' : recordedFailure;
    if (results.has(check.resumed?.result)) {
      failed = check.resumed.result !== 'Local checks passed';
    } else if (pendingFix(check.resumed, event)) {
      // The outcome may first be recorded after this interruption. Match it
      // before splitting the attempt, even if a later fix has replaced CI.
      failed = resumedState(events, index, failed ? 'failed' : undefined) === 'failed';
    }
    const running = event.status === 'running';
    const recorded = results.has(event.result) ? event.result : undefined;
    let state = head && ci?.head === head ? ci.state : undefined;
    if (recorded) state = recorded === 'Local checks passed' ? 'passed' : 'failed';
    if (check.closed || event.head != null) {
      // Only a compatible resume can supply the missing revision. Finalize
      // a completed attempt even when the new revision belongs to a retry.
      const confirms = !check.closed && head && continuedCheck(check.resumed, event, failed);
      // A revision can precede the result on the first or a later resume.
      // Resolve the earliest compatible resume before replacing its state.
      const firstResume = !check.resumed && running && isLocalInterruption(check.previous?.status);
      if (!check.closed && !check.head && head && check.recorded && !recorded && (confirms || firstResume)) {
        state = resumedState(events, index, state);
      }
      resolve(check, confirms ? head : undefined, confirms ? state : undefined);
      if (!check.closed && !check.head && head && firstResume && opposite(check, state)) {
        event = { ...event, [separateExecution]: true };
        events[index] = event;
      }
      checks.set(event.number, { head, previous: event, recorded });
      return;
    }
    if (!check.head) {
      // Keep the first resultless resume available for a late outcome,
      // including after fix entry has cleared or replaced the saved CI.
      if (!check.resumed && running && recorded &&
          (!isLocalInterruption(check.previous?.status) || !opposite(check, state))) {
        check.recorded = recorded;
        check.previous = event;
        return;
      }
      if (!check.recorded && !check.resumed) return;
    }
    if (check.resumed) {
      const continuation = continuedCheck(check.resumed, event, failed);
      if (continuation) {
        check.resumed = continuation;
      } else {
        // The earlier attempt can no longer own the current CI. Keep its
        // known revision for comparison, but start inference afresh.
        resolve(check);
        check = { head: check.head };
        checks.set(event.number, check);
      }
    }
    if (check.start === undefined && running) {
      check.start = index;
      check.resumed = event;
    }
    if (running && check.recorded && recorded && isLocalInterruption(check.previous?.status) &&
        (check.head || opposite(check, state))) {
      check.completed = true;
    } else if (!running && (event.result || (recordedFailure && pendingFix(check.previous, event)))) {
      // A pending fix can explain a copy of an earlier failure. It cannot
      // explain a failure on a new attempt when the earlier check passed.
      check.recorded = undefined;
    }
    check.previous = event;
  });
  for (const [number, ci] of retained) resolve(checks.get(number), ci?.head, ci?.state);
  return events;
}

// Earlier runners copied CI onto interruptions. A resultless transition
// between copies must not erase the original outcome or emit it again.
function checkOutcomes(events) {
  let prior;
  return events.map((event) => {
    const outcome = results.has(event.result) ? event.result : undefined;
    const previous = results.has(prior?.result) ? prior.result : undefined;
    const result = previous ?? outcome;
    const failed = result && result !== 'Local checks passed';
    // Both counters advance before the fix runs. A different failure label
    // there cannot establish a second execution or verify a receipt copy.
    const pendingFailure = failed && outcome?.endsWith('failed') && pendingFix(prior, event);
    const next = (!previous || !event.result || previous === outcome || pendingFailure) &&
      continuedCheck(prior, event, failed);
    prior = next || event;
    return next && previous ? undefined : outcome;
  });
}

function retryCounters(event) {
  return event.round > 1 || event.reviewRound > 1 || event.testFix > 0;
}

// A legacy -1 receipt means no local stage was visible. Initial pickup and
// planning can precede the hidden check, but a retry cannot inherit that ID.
function firstCheckKey(prefix, event, position) {
  const fallback = typeof position === 'string' || (!prefix.length && isLocalInterruption(event.status));
  return fallback && !retryCounters(event) &&
    prefix.every((prior) => !prior.head || !event.head || prior.head === event.head) ? -1 : position;
}

// A saved failure may first appear on resume. Look only within the
// interrupted attempt: a later fix can clear CI or replace it with a pass.
function resumedState(history, index, retainedState, outcomes) {
  let prior = history[index];
  let pending = false;
  for (let i = index + 1; i < history.length; i++) {
    // Unchanged pauses can precede the one counter advance for this failure.
    const advance = !pending && pendingFix(prior, history[i]);
    prior = continuedCheck(prior, history[i], advance);
    if (!prior) return history[i].stage === 'fix' ? retainedState : undefined;
    if (advance) pending = true;
    // Revision inference runs before duplicate outcomes have been collapsed.
    const result = outcomes ? outcomes[i] : prior.result;
    if (!results.has(result)) continue;
    if (result !== 'Local checks passed') return 'failed';
    // A pass cannot explain the pending-fix counter advance.
    return pending ? undefined : 'passed';
  }
  return retainedState;
}

// A retained summary and the result that fills it in must have the same
// primary ID before archive and checkpoint rows merge. The installed reader
// skipped whole seconds and moved a summary to the last visible local event.
function checkReceipts(history, outcomes, receiptKeys, retainedCI) {
  const recorded = new Map();
  const starts = [];
  let nextStart;
  let receipt = { key: -1, aliases: [] };
  let previous;
  let last = -1;
  let milliseconds = 0;
  for (let index = 0; index < history.length; index++) {
    const event = history[index];
    const position = receiptKeys[index];
    if (typeof receiptKeys[index - 1] === 'number') milliseconds++;
    if (event.stage !== 'local') continue;
    const outcome = outcomes[index];
    const restored = event.status === 'running' && typeof position === 'string' &&
      (outcome || Number.isInteger(receiptKeys[index - 1]));
    const result = receipt.result ?? outcome;
    const failed = result ? result !== 'Local checks passed' :
      pendingFix(previous, event) && resumedState(history, index, retainedCI?.state, outcomes) === 'failed';
    const continuation = last === index - 1 && (!receipt.result || !outcome) &&
      continuedCheck(previous, event, failed, restored);
    if (!continuation) {
      if (starts.length) nextStart ??= index;
      const prefix = previous ? undefined : history.slice(0, index);
      const first = prefix?.every((prior) => ['claim', 'triage', 'implement'].includes(prior.stage));
      const key = first ? firstCheckKey(prefix, event, position) : position;
      receipt = { key, aliases: [], startIndex: index, milliseconds, prefix: first ? prefix : undefined };
    }
    if (position !== receipt.key) receipt.aliases.push(position);
    if (outcome) receipt.result = outcome;
    // Keep explicit evidence for every attempt, even when a headless
    // retry has no installed first-check position or retained CI.
    if (isLocalInterruption(event.status)) receipt.interruptionHead ??= safeHead(event.head);
    const start = history[receipt.startIndex];
    if (continuation && index === receipt.startIndex + 1 && isLocalInterruption(event.status) &&
        start.status === 'running') {
      starts.push(receipt);
      // Replay the standalone interruption without the restored start.
      // Whole seconds count all preceding events, milliseconds only the
      // preceding millisecond events. Neither count includes the new start.
      const seconds = 'seconds-' + receipt.startIndex;
      const precise = typeof position === 'number';
      const standalone = (slot) => receipt.prefix ? firstCheckKey(receipt.prefix, event, slot) : slot;
      receipt.copyKey = standalone(precise ? receipt.milliseconds : seconds);
      receipt.alternateCopyKey = standalone(precise ? seconds : receipt.milliseconds);
      receipt.interruption = event;
    }
    // A recorded start identifies later headless results. When opposite
    // outcomes alone split a resume from a headless check, its position
    // identifies the receipt but cannot establish a later result's head.
    if (continuation?.head != null) {
      const explicitStart = start.status === 'running' && !start[inferredHead] &&
        !start[separateExecution] && start.head === continuation.head;
      if (receipt.key === -1 || continuation.head === retainedCI?.head || explicitStart)
        receipt.revision = continuation.head;
      if (outcome && isLocalInterruption(event.status)) receipt.revision ??= previous.head;
    }
    if (outcome) {
      // A legacy whole-second result appended to a running start can
      // match a read summary without proving the revision of either event.
      if (restored && continuation && receipt.prefix && index === receipt.startIndex + 1 &&
          start.status === 'running' && continuation.head == null && receipt.key !== -1) {
        receipt.restoredResult = true;
        if (retainedCI && (outcome === 'Local checks passed') === (retainedCI.state === 'passed'))
          receipt.summaryHead = retainedCI.head;
      }
      recorded.set(index, receipt);
    }
    previous = continuation || event;
    last = index;
  }
  // Installed runners omitted the first result's head. Review and fix entry
  // still carry this CI until the revision changes. An update or another
  // execution ends the inference, even when the next outcome is identical.
  if (retainedCI && receipt.prefix && !receipt.restoredResult && receipt.result &&
      (previous.head == null || previous.head === retainedCI.head) &&
      (receipt.result === 'Local checks passed') === (retainedCI.state === 'passed') &&
      history.slice(last + 1).every((event) =>
        (event.stage === 'review' || event.stage === 'fix') &&
        (event.head == null || event.head === retainedCI.head))) {
    receipt.revision = retainedCI.head;
  }
  // Retained CI describes only the latest execution. A fix or update
  // followed by another local attempt can leave earlier results intact.
  const summary = receipt.result || (!previous && outcomes.some(Boolean)) ? undefined : receipt;
  return { recorded, summary, starts, nextStart: nextStart ?? history.length };
}

function allowanceChange(report, start, end) {
  const first = report.firstAllowance;
  const last = report.lastAllowance;
  if (![first, last].every((sample) => Number.isSafeInteger(sample?.at) &&
      Number.isSafeInteger(sample.reset) && sample.reset * 1000 > end &&
      sample.reset * 1000 <= sample.at + 7 * 86400000 &&
      Number.isFinite(sample.left) && sample.left >= 0 && sample.left <= 100) ||
      first.reset !== last.reset || first.at < start || first.at >= last.at || last.at > end ||
      first.left !== report.initialPercent || last.left !== report.remainingPercent ||
      first.left < last.left) return;
  return Math.round((first.left - last.left) * 100) / 100;
}

const states = new Map([
  ['reviewed', ['Reviewed locally', 'Inspect the local revision']],
  ['human-review', ['Awaiting human review', 'Review the candidate before installation']],
  ['needs-input', ['Needs input', 'Check pending questions in Issues']],
  ['blocked', ['Blocked', 'Inspect the private report before retrying']],
  ['paused', ['Paused', 'Check the saved run before resuming']],
  ['stopped', ['Stopped', 'Inspect the last checkpoint']],
]);

function runView(report, time) {
  const { items } = report;
  const counts = new Map();
  for (const { status } of items) {
    const key = states.has(status) ? status : 'incomplete';
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let [result, next] = states.get(items[0]?.status) ?? ['Partial run', 'Inspect the private report'];
  if (!items.length) [result, next] = ['No issues attempted', 'Check queue eligibility'];
  if (counts.size > 1) [result, next] = ['Mixed results', 'Check pending questions and blockers first'];
  if (report.failedRun && !counts.has('blocked') && counts.size <= 1) [result, next] = states.get('stopped');
  if (report.suspended) [result, next] = states.get(report.suspended === 'paused' ? 'paused' : 'stopped');
  const start = Date.parse(report.started);
  const end = Date.parse(time);
  const totals = [...counts].map(([key, count]) =>
    count + ' ' + (states.get(key)?.[0] || 'Incomplete').toLowerCase());
  return {
    text: [result, next, items.length + ' attempted', ...totals].join(' · '),
    started: report.started,
    condition: stops.has(report.stop) ? stopLabel(report.stop) : 'Unavailable',
    elapsed: end >= start ? end - start : undefined,
    allowance: allowanceChange(report, start, end),
    issues: items.slice(0, 100).map((item) => ({
      number: item.number, result: states.get(item.status)?.[0] || 'Incomplete',
    })),
  };
}

function checkEvidence(checks) {
  if (!checks.length) return;
  const passed = checks.filter((value) => value === 'Local checks passed').length;
  return 'Checks in this run for this issue · ' + passed + ' passed · ' + (checks.length - passed) + ' failed';
}

// A compatible interruption can report the outcome later. Compare the
// execution starts while displaying the result at its own recorded time.
function checkIdentity(event, position, outcome) {
  if (event?.stage !== 'local') return;
  return digest(position, event.time, event.status, event.round, event.reviewRound, event.testFix, outcome);
}

function matchesRecordedCheck(earlier, identity, summaryIdentity) {
  return earlier?.checkIdentity && (earlier.checkIdentity === identity ||
    (earlier.kind !== 'CHECK' && earlier.checkIdentity === summaryIdentity));
}

function readExecution(seen, verdict, identity, summary) {
  return (identity && seen.has('read-' + digest(verdict, identity))) ||
    (summary && seen.has('read-' + digest(verdict, summary)));
}

function recordedFailure(attempt) {
  return results.has(attempt?.result) && attempt.result.endsWith('failed');
}

const checkpointGuidance = 'Inspect the private checkpoint before retrying.';

function matchesAttempt(item, event) {
  return event.stage === item.stage && (event.head == null || event.head === item.head) &&
    sameCheck(event, item, false);
}

function blocker(item, history, failure) {
  if (item.stage === 'local' && safeHead(item.head) && item.ci?.head === item.head && item.ci.state === 'failed') {
    const attempt = history.findLast((event) => event.status === 'running');
    const reason = failure ?? (attempt && matchesAttempt(item, attempt) && attempt.head === item.head &&
      recordedFailure(attempt) ? attempt.result : 'Local verification failed');
    return reason + '. Inspect the private check report.';
  }
  if (item.stage === 'review') return 'Review interrupted. Inspect the private findings.';
  if (item.stage === 'triage') return 'Scope blocked. Inspect the private triage report.';
  return checkpointGuidance;
}

// A worker can report a block before the transition and the Coordinator
// can post one afterwards. Only the last handoff in this attempt can match.
function currentBlock(item, history, handoff) {
  const attempt = history.findLast((event) => event.status === 'running');
  return attempt && matchesAttempt(item, attempt) && handoff === item.handoffs.at(-1) &&
    date(handoff.time) && Date.parse(handoff.time) >= Date.parse(attempt.time) &&
    (handoff.head == null || handoff.head === item.head);
}

// The workflow posts exhaustion immediately before the runner saves the
// block. Match only that last local handoff within the terminal attempt.
function exhaustionNotice(item, history) {
  const stop = history.at(-1);
  const attempt = history.at(-2);
  const last = item.handoffs?.at(-1);
  if (item.status !== 'blocked' || item.stage !== 'local' || retainedChecks(item)?.state !== 'failed' ||
      stop?.status !== 'blocked' || stop.stage !== 'local' || attempt?.status !== 'running' ||
      attempt.stage !== 'local' || last?.head !== item.head || (stop.head != null && stop.head !== item.head) ||
      !date(last.time) || Date.parse(last.time) < Date.parse(attempt.time) || Date.parse(last.time) > Date.parse(stop.time))
    return;
  const view = handoffView(item, last);
  if (view?.actor !== 'Coordinator' || view.kind !== 'BLOCKED' ||
      !last.body.includes('failed on `' + item.head + '`. Sol exhausted all three test fixes.')) return;
  return last;
}

function exhaustionFailure(history, notice, recorded) {
  if (!notice) return;
  // Use the same execution as Inbox and Activity. The first failure can
  // occur on a pause, followed by a resultless recovery and terminal block.
  const index = history.findLastIndex((event, i) => recorded.has(i));
  const receipt = recorded.get(index);
  if (!receipt || !recordedFailure(history[index])) return;
  let completed = history[receipt.startIndex];
  if (completed.status !== 'running') return;
  for (let i = receipt.startIndex + 1; i < history.length; i++) {
    const event = history[i];
    if (event.result && event.result !== receipt.result) return;
    completed = continuedCheck(completed, event, false);
    if (!completed) return;
  }
  if (completed.head != null && completed.head !== notice.head) return;
  return completed.result;
}

function project(report, add) {
  if (!localReport(report)) return;
  const { started, items, events = [] } = report;
  if (!date(started) || started.length > 24 || !Array.isArray(events) || !Array.isArray(report.interruptions ?? []) ||
      (report.finished && !date(report.finished))) return;
  const run = digest(fingerprint, started, 'run');
  const batch = (id, time, text, extra) =>
    add({ id: digest(fingerprint, started, id), run, actor: 'Coordinator', time, text, ...extra });
  for (const item of items) {
    const { number, status } = item;
    const title = prose(item.title, 180) || 'Local issue';
    const history = checkHistory(events.filter((e) => e?.number === number && date(e.time)), [item]);
    // Receipts used per-issue positions after excluding whole-second events.
    // Keep those positions and the fallback pickup, stop and check identities.
    const millisecondEvents = [];
    const receiptKeys = history.map((event, index) => {
      if (!event.time.includes('.')) return 'seconds-' + index;
      const key = millisecondEvents.length;
      millisecondEvents.push(event);
      return key;
    });
    const messageId = (key) => digest(fingerprint, started, number, key);
    // A first start can move between the fallback and its event key
    // when retry counters change. Locate overlapping summaries
    // independently of the receipt ID, without treating attempts as equal.
    const firstStartSlot = (receipt) => {
      if (!receipt?.prefix) return;
      const start = history[receipt.startIndex];
      if (start.status === 'running')
        return messageId(['local-start', receipt.startIndex, start.time]);
    };
    const push = (key, time, text, extra) => {
      // A status-only stop can later acquire a recorded event. Scope new
      // receipts to its status while retaining the installed storage slot.
      const statusKey = key === 'stop' ? digest(text) : undefined;
      add({ id: messageId(key), run, actor: 'Coordinator', number, title, time, text,
        statusKey, eventKey: statusKey, ...extra });
    };
    const outcomes = checkOutcomes(history);
    const revisions = new Map();
    const totals = checkEvidence(outcomes.filter(Boolean));
    // Older event streams lack heads. Only the retained CI record can
    // identify a checked revision in those archives, never the event order.
    const current = safeHead(item.head);
    const retainedCI = retainedChecks(item);
    const retained = retainedCI && 'Local checks ' + retainedCI.state;
    const checks = checkReceipts(history, outcomes, receiptKeys, retainedCI);
    // With several interruptions, a compatible pair alone cannot tell
    // which attempt acquired a start. Resolve those slots in archive order.
    const multiple = checks.starts.length > 1;
    const candidates = new Set(checks.starts.map((attempt) => attempt.startIndex));
    const first = multiple ? undefined : checks.starts[0];
    const restoredIndex = first?.startIndex;
    // Consider both histories even for an immediate new-round attempt.
    // Without a separating stage, require evidence of the shorter history
    // before moving a retry. Adding an outcome alone cannot move it.
    const boundary = restoredIndex != null && !isLocalInterruption(history[checks.nextStart]?.status) &&
      history.slice(restoredIndex + 2, checks.nextStart).some((event) => event.stage === 'fix' || event.stage === 'update');
    const shiftedStart = (index) => restoredIndex != null && index >= checks.nextStart;
    // Only an inserted millisecond event shifts later millisecond slots.
    // The numeric fallback -1 can also identify a whole-second start.
    const insertedMillisecond = restoredIndex != null && typeof receiptKeys[restoredIndex] === 'number';
    const withoutStart = (index) => {
      const key = receiptKeys[index];
      if (restoredIndex == null || index <= restoredIndex) return key;
      if (typeof key === 'string') return 'seconds-' + (index - 1);
      return insertedMillisecond ? key - 1 : key;
    };
    // Reserve the first execution before projecting any later one. Its
    // standalone copy can own a seconds key or the numeric fallback -1.
    const reserved = insertedMillisecond && first.copyKey !== first.key &&
      [...checks.recorded.values(), checks.summary].some((later) =>
        later && shiftedStart(later.startIndex) && withoutStart(later.startIndex) === first.key);
    const checkId = (slot) => messageId(['check', slot]);
    // A resultless first attempt can leave only the retry's CI summary
    // visible. Its position still depends on the original resume slots.
    const initialAliases = restoredIndex != null ? first.aliases.map(checkId) : [];
    const executionFields = (receipt, outcome, offset = 0, preciseOffset = 0) => {
      if (!receipt) return {};
      const { startIndex, interruption, copyKey, alternateCopyKey } = receipt;
      const start = history[startIndex];
      const recorded = typeof outcome === 'string';
      const passed = recorded ? outcome === 'Local checks passed' : outcome;
      const shifted = shiftedStart(startIndex);
      const position = startIndex - (shifted ? 1 : offset);
      let key = shifted ? withoutStart(startIndex) : receipt.key;
      if (offset && key !== -1)
        key = typeof key === 'number' ? key - preciseOffset : 'seconds-' + position;
      if (receipt === first && reserved) key = copyKey;
      return {
        alignment: multiple && !offset ? {
          index: startIndex,
          project: (count, precise) => executionFields(receipt, outcome, count, precise),
        } : undefined,
        id: checkId(key),
        requireShorter: shifted && (!first.prefix || !boundary || (reserved && first.copyKey === -1)),
        initialAliases: shifted ? initialAliases : undefined,
        installedId: shifted || offset || key !== receipt.key ? checkId(receipt.key) : undefined,
        installedIdentity: shifted || offset ? checkIdentity(start, startIndex, outcome) : undefined,
        installedSummary: (shifted || offset) && recorded ? checkIdentity(start, startIndex, passed) : undefined,
        summaryIds: receipt.aliases.map(checkId),
        genericCheck: true,
        startSlot: firstStartSlot(receipt),
        interrupted: isLocalInterruption(start?.status),
        // An interruption can contradict a receipt even when it cannot
        // establish the revision shown in Activity or on a handoff.
        interruptionHead: receipt.interruptionHead,
        copyId: copyKey != null ? checkId(offset ? key : copyKey) : undefined,
        alternateCopyId: alternateCopyKey != null && alternateCopyKey !== copyKey ? checkId(alternateCopyKey) : undefined,
        copyIdentity: recorded && interruption?.result === outcome ? checkIdentity(interruption, position, outcome) : undefined,
        copySummaryIdentity: interruption && (!interruption.result || interruption.result === outcome)
          ? checkIdentity(interruption, position, passed) : undefined,
        summaryIdentity: recorded ? checkIdentity(start, position, passed) : undefined,
        checkIdentity: checkIdentity(start, position, outcome),
      };
    };
    if (retained) revisions.set(current, retained);
    const notice = exhaustionNotice(item, history);
    const failure = exhaustionFailure(history, notice, checks.recorded);
    const blocked = status === 'blocked' ? blocker(item, history, failure) : undefined;
    const interrupted = interruptions.has(status);
    const running = interrupted ? history.findLastIndex((event) => event.status === 'running') : -1;
    const recorded = interrupted ? history.findLastIndex((event) => event.status === status) : -1;
    // A status can describe a later attempt even when the last recorded
    // transition also says blocked. Missing fields alone cannot prove a retry.
    const transition = blocked && recorded > running ? history[recorded] : undefined;
    // Runner transitions can omit fields recorded at the start of the stage.
    // Never borrow evidence across another stage or an incompatible attempt.
    const attempt = history[running];
    const recordedStop = transition && attempt && recorded === running + 1 &&
      attempt.stage === transition.stage && sameCheck(attempt, transition, false)
      ? attemptFields(attempt, transition) : transition;
    // The timed exhaustion notice identifies the blocked revision even if
    // the preceding check disagrees. Only a verified failure can merge rows.
    const stopEvent = notice && transition && transition.head == null
      ? { ...recordedStop, head: notice.head } : recordedStop;
    const changedStage = stopEvent?.stage != null && item.stage != null && stopEvent.stage !== item.stage;
    const differentBlock = stopEvent && (changedStage || !sameCheck(stopEvent, item, false));
    const summaryStop = (index, status) => ['stop', 'summary', status,
      restoredIndex != null && index > restoredIndex ? index - 1 : index];
    const boundaryKey = (event, status) => digest(status, event.time, event.stage, event.round,
      event.reviewRound, event.testFix, safeHead(event.head) ?? safeHead(event.runningHead));
    const reply = item.reply;
    if (reply?.binding === fingerprint && reply.number === number && date(reply.time)) addReply(add, number, reply, title);
    const claim = (e) => e.stage === 'claim' && e.status === 'running';
    const pickup = millisecondEvents.some(claim) ? -1 : history.findIndex(claim);
    if (!history.some(claim)) push('pickup', started, 'Picked up');
    // The generic receipt belongs only to an interruption before any
    // running boundary. A later whole-second event needs its own identity,
    // even if a previous status-only interruption left no event behind.
    const stop = history.findIndex((event) => event.status === 'running' || interruptions.has(event.status));
    const firstStop = history[stop];
    // The installed reader used a single status receipt. Only the first
    // visible running boundary can claim it, and only in the absence of
    // contradictory archived evidence.
    const legacyStop = (index, status) => index === stop && typeof receiptKeys[index] === 'number'
      ? { id: messageId('stop'), owner: boundaryKey(history[index], status) } : undefined;
    // Filling in a result does not insert a running boundary.
    const originalStop = firstStop && interruptions.has(firstStop.status) &&
      typeof receiptKeys[stop] === 'string' ? stop : -1;
    // Keep installed positions by default. A matching earlier projection
    // or event receipt can establish that the start was actually inserted.
    const localBoundary = history.findIndex((event) => event.stage === 'local');
    // Installed starts lack runningHead. Walk back from each evidenced
    // resume so a later stage or CI clear cannot erase its predecessor's
    // receipt. Only the open attempt can use the item's current head.
    const runningHeads = new Map();
    let following;
    for (let index = history.length - 1; localBoundary >= 0 && index >= localBoundary; index--) {
      const event = history[index];
      if (event.stage !== 'local' || (event.status !== 'running' && !isLocalInterruption(event.status))) {
        following = undefined;
        continue;
      }
      const known = event.head ?? event.runningHead;
      const attempt = { ...event, head: known };
      const resume = following && continuedCheck(attempt, following, false);
      const pending = index === history.length - 1 && matchesAttempt(item, event) &&
        (item.status === 'running' || isLocalInterruption(item.status));
      const inferred = resume?.head ?? (pending ? current : undefined);
      const head = known ?? (event.result ? undefined : inferred);
      if (event.status === 'running') runningHeads.set(index, safeHead(head));
      following = { ...(resume || attempt), status: event.status, head };
    }
    const pushEvent = (index, key, shorterKey, text, extra) => {
      const event = history[index];
      const early = localBoundary < 0 || index < localBoundary;
      if (early && !interruptions.has(event.status)) return push(key, event.time, text, extra);
      // Completion supplies the checked revision. An interrupted stage
      // retains its starting revision even after a later retry or update.
      const evidence = early && extra?.predecessor ? attemptFields(history[index - 1], event) : event;
      const eventKey = digest(event.time, event.stage, event.status, evidence.round, evidence.reviewRound, evidence.testFix,
        safeHead(evidence.head) ?? runningHeads.get(index));
      if (early) return push(key, event.time, text, {
        ...extra, eventKey, earlyStop: key !== 'stop',
      });
      push(key, event.time, text, {
        alignment: multiple ? { index, slot: receiptKeys[index], messageId, type: key[0],
          candidate: candidates.has(index) } : undefined,
        ...extra, eventKey, summarySlot: shorterKey === 'stop',
        shorterId: shorterKey == null ? undefined : messageId(shorterKey),
      });
    };
    history.forEach((event, index) => {
      const key = receiptKeys[index];
      if (event.status === 'running' && stages.has(event.stage)) {
        // A whole-second interruption leaves its millisecond slot free
        // for the next stage in the shorter history.
        const extra = index === restoredIndex && insertedMillisecond && typeof receiptKeys[index + 1] === 'string';
        const shorter = extra ? ['stage', 'restored', key] : ['stage', withoutStart(index)];
        if (index === pickup) push('pickup', event.time, stages.get(event.stage));
        else pushEvent(index, ['stage', key], index >= restoredIndex ? shorter : undefined, stages.get(event.stage));
      }
      const outcome = outcomes[index];
      if (outcome) {
        const receipt = checks.recorded.get(index);
        // A pause can carry the first result. Use the revision already
        // verified for this attempt, never an unrelated interruption head.
        const revision = event.stage === 'local'
          ? safeHead((event.status === 'running' ? event.head : undefined) ?? receipt?.revision) : undefined;
        if (revision) revisions.set(revision, outcome);
        const { key, startIndex } = receipt ?? { key: receiptKeys[index] };
        const start = history[startIndex];
        push(['check', key], event.time, outcome, {
          kind: 'CHECK', revision, ...executionFields(receipt, outcome),
          summaryHead: !revision && !start?.[inferredHead] && start?.[separateExecution]
            ? safeHead(start.head) : receipt?.summaryHead,
          // An earlier CI label on a resume after a recorded check can
          // disappear when the opposite verdict alone separates the runs.
          uncertainResume: !!start?.[separateExecution] || isLocalInterruption(history[startIndex - 1]?.status),
        });
      }
      if (interruptions.has(event.status)) {
        const terminal = event === history.at(-1);
        const guidance = terminal && stopEvent && matchesAttempt(item, stopEvent) ? blocked : checkpointGuidance;
        const standalone = restoredIndex === 0 && index === 1 && typeof key === 'string';
        const shorter = standalone ? 'stop' : ['stop', withoutStart(index)];
        const prior = history[index - 1];
        const boundary = prior?.status === 'running' && prior.stage === event.stage &&
          sameCheck({ ...prior, head: safeHead(prior.head) ?? safeHead(prior.runningHead) }, event, false);
        pushEvent(index, index === originalStop ? 'stop' : ['stop', key],
          index > restoredIndex ? shorter : undefined, 'Work ' + event.status, {
          recordedStop: true,
          legacyStop: boundary && typeof key === 'number' ? legacyStop(index - 1, event.status) : undefined,
          predecessor: boundary ? { id: messageId(summaryStop(index - 1, event.status)),
            key: boundaryKey(prior, event.status) } : undefined,
          detail: event.status === 'blocked' ? guidance : undefined,
          summaryIds: failure && terminal
            ? [messageId(['handoff', item.handoffs.length - 1, digest(notice.body)])] : undefined,
        });
      }
    });
    const end = history.at(-1)?.time || started;
    if (retained && checks.summary) {
      const { key, startIndex } = checks.summary;
      const start = history[startIndex];
      push(['check', key], end, retained, {
        revision: current,
        // A resultless resume inferred after an earlier outcome can lose
        // its CI label at fix entry. Its saved event has no head of its own.
        inferredResume: !!start?.[inferredHead] && checks.recorded.size > 0,
        ...executionFields(checks.summary, retainedCI.state === 'passed'),
      });
    }
    if (status === 'needs-input' && !(item.handoffs ?? []).some((h) =>
      handoffView(item, h)?.kind === 'NEEDS_CLARIFICATION')) {
      push('legacy-question', end, 'Clarification requested · See the private report', {
        clarification: true,
      });
    }
    for (const [index, h] of (item.handoffs ?? []).entries()) {
      if (failure && h === notice) continue;
      const view = handoffView(item, h);
      if (!view) continue;
      const question = view.kind === 'NEEDS_CLARIFICATION';
      const reportKind = ['IMPLEMENTED', 'FIXES', 'REQUEST_CHANGES', 'APPROVE'].includes(view.kind);
      const revision = reportKind ? safeHead(h.head) : undefined;
      const aggregate = reportKind && h === item.handoffs.at(-1) ? totals : undefined;
      const key = question && item.status === 'needs-input' && item.stage === 'triage' && !item.head &&
        h === item.handoffs.at(-1) && report.binding === fingerprint && questionKey(item);
      push(['handoff', index, digest(h.body)], date(h.time) ?? end, view.text, {
        actor: view.actor, kind: view.kind,
        revision,
        evidence: revision ? revisions.get(revision) : aggregate,
        totals: revision ? aggregate : undefined,
        detail: view.kind === 'BLOCKED'
          ? (blocked && currentBlock(item, history, h) ? blocked : checkpointGuidance) : undefined,
        clarification: question,
        key: key && !item.checkpoint ? key : undefined,
        answerable: !!view.summary,
      });
    }
    if (['reviewed', 'human-review'].includes(status))
      push('handoff', end, (status === 'reviewed' ? 'Reviewed locally' : 'Human review required') +
        [safeBranch(item), safeHead(item.head)].filter(Boolean).map((v) => ' · ' + v).join(''));
    if (interrupted && (recorded < 0 || recorded < running || differentBlock)) {
      // Status-only interruptions leave no event when work resumes.
      // Use the latest running boundary even if no earlier stop was saved.
      let key = originalStop < 0 ? 'stop' : ['stop', 'summary', status];
      // A summary belongs to the running boundary regardless of timestamp
      // precision. Bind the exact time to the receipt and selection below.
      if (running >= 0) key = summaryStop(running, status);
      if (differentBlock) key = ['stop', 'summary', status, withoutStart(recorded), item.stage,
        item.round, item.reviewRound, item.testFix, safeHead(item.head)];
      const attempt = history[running];
      const eventKey = attempt ? boundaryKey(attempt, status) : digest('Work ' + status);
      push(key, end, 'Work ' + status, { detail: blocked, eventKey,
        legacyStop: !differentBlock && attempt && matchesAttempt(item, attempt) ? legacyStop(running, status) : undefined });
    }
  }
  for (const [index, stop] of (report.interruptions ?? []).entries()) {
    if (!date(stop?.time) || events[stop.event]?.interruption) continue;
    const text = stop.mode === 'paused' ? 'Run paused' : 'Run stopped';
    if (issueNumber(stop.number) && items.some((i) => i.number === stop.number))
      add({ id: digest(fingerprint, started, stop.number, 'interrupt', index),
        run, number: stop.number, title: 'Local issue', text, time: stop.time });
    else batch(['interrupt', index], stop.time, text);
  }
  if (date(report.finished)) {
    const summary = runView(report, report.finished);
    batch('summary', report.finished, summary.text, summary);
  } else if (report.suspended) {
    const saved = Number.isSafeInteger(report.suspendedAt) && report.suspendedAt >= Date.parse(started) &&
      report.suspendedAt <= 8640000000000000;
    const time = saved ? new Date(report.suspendedAt).toISOString() : started;
    const summary = runView(report, time);
    // Old interruptions can lack a wall-clock end. Preserve their original receipt.
    if (!saved) delete summary.elapsed;
    if (report.interruptions?.length) {
      // The stop receipt belongs to the interruption. Keep a separate run
      // index entry so the saved batch is also reachable in Runs.
      summary.outcome = summary.text;
      summary.text = 'Saved checkpoint';
    }
    // The first checkpoint owns the original ID, including pre-history saves.
    // The append-only interruption index survives retries, reloads and resume.
    const count = (report.interruptions?.length ?? 0) + (report.legacyCheckpoint ? 1 : 0);
    batch(count > 1 ? ['suspended', count] : 'suspended', time, summary.text, summary);
  }
}

function addReply(add, number, reply, title) {
  if (typeof reply.question !== 'string' || !/^[a-f0-9]{64}$/.test(reply.question)) return;
  add({
    number, title, id: digest(fingerprint, number, reply.question), time: reply.time,
    actor: 'Operator', text: 'Private reply · ' + (prose(reply.answer) || 'Saved for triage'),
  });
}

// Cache only safe projections, scoped to one dashboard. Validate file identity
// on status, including atomic replacements and repairs to damaged archives.
export function historyReader(dir = stateDir, load = read) {
  const cache = new Map();
  const verified = new Map();
  let snapshot;
  function refresh(version) {
    // A page request continues a validated status snapshot. Submission always
    // checks the fresh private checkpoint and queue under the writer lock.
    if (version && snapshot?.version === version) return snapshot;
    check(lstatSync(dir).isDirectory(), 'Invalid history directory');
    const files = readdirSync(dir).sort();
    const records = files.filter((file) =>
      /^(?:\d{4}-\d\d-\d\dT[\d.-]+Z|latest|issue-[1-9]\d*|reply-[a-f0-9]{64})\.json$/.test(file));
    const present = new Set(files);
    let changed = !snapshot;
    for (const file of cache.keys()) {
      if (!present.has(file)) {
        cache.delete(file);
        changed = true;
      }
    }
    // Load latest before dated reports, but still assemble in archive order.
    // A removed and reimported summary can reuse its inode, size and both
    // timestamps within one filesystem tick. Refresh the overlapping report
    // with a changed checkpoint before comparing execution evidence.
    let refreshArchive;
    for (const file of records.toReversed()) {
      const path = join(dir, file);
      try {
        const stat = lstatSync(path, { bigint: true });
        const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
        if (file !== refreshArchive && cache.get(file)?.identity === identity) continue;
        changed = true;
        const entry = { identity, messages: [] };
        cache.set(file, entry);
        try {
          const record = load(path);
          const number = Number(/^issue-([1-9]\d*)\.json$/.exec(file)?.[1]);
          const add = (message) => entry.messages.push(message);
          if (issueNumber(number) || file.startsWith('reply-')) {
            if (issueNumber(number))
              entry.queue = {
                number,
                state: record.state,
                question: typeof record.question === 'string' && /^[a-f0-9]{64}$/.test(record.question)
                  ? record.question : undefined,
              };
            const { reply } = record;
            if (reply?.binding === fingerprint && issueNumber(reply.number) && date(reply.time) &&
                (number === reply.number || file === 'reply-' + reply.question + '.json'))
              addReply(add, reply.number, reply, 'Local issue');
          } else if (file === 'latest.json' || record.started.replaceAll(':', '-') + '.json' === file) {
            if (file === 'latest.json' && date(record.started))
              refreshArchive = record.started.replaceAll(':', '-') + '.json';
            project(record, add);
          }
        } catch {
          // Cache a damaged record as empty until it changes.
          entry.messages = [];
          delete entry.queue;
        }
      } catch {
        // The runner can rename a queue record during enumeration.
        cache.delete(file);
        changed = true;
      }
    }
    // A blocked rename can leave a directory or a link at the expected
    // path. Only the single-link JSON true written by write() is a receipt.
    for (const file of verified.keys()) if (!present.has(file)) verified.delete(file);
    const seen = new Set();
    for (const file of files) {
      if (!/^read-[a-f0-9]{64}$/.test(file)) continue;
      const path = join(dir, file);
      try {
        const stat = lstatSync(path, { bigint: true });
        if (stat.isFile() && stat.nlink === 1n && stat.size === 4n) {
          const identity = [stat.dev, stat.ino, stat.mtimeNs, stat.ctimeNs].join('/');
          if (verified.get(file) === identity || read(path) === true) {
            verified.set(file, identity);
            seen.add(file);
            continue;
          }
        }
      } catch {
        // Invalid or missing evidence leaves this entry unread.
      }
      verified.delete(file);
    }
    const receipts = [...seen].join(',');
    const { enabled: alerts, name } = preferences(dir);
    if (!changed && snapshot.receipts === receipts && snapshot.alerts === alerts && snapshot.displayName === name) return snapshot;
    snapshot = assemble(cache, records, seen, alerts, receipts);
    snapshot.displayName = name;
    return snapshot;
  }
  // A direct reader can select storage IDs from its last snapshot. Keep
  // the execution binding across equivalent atomic file replacements.
  function history(version) {
    const box = refresh(version);
    history.displayed = box.storageSelections;
    return box;
  }
  history.refresh = refresh;
  return history;
}

export function inbox(dir = stateDir) {
  return historyReader(dir)();
}

function knownExecution(messages, seen, row, id, identity, summary) {
  const previous = messages.get(id);
  const head = row.revision ?? row.interruptionHead;
  const slot = head ? digest(id, head) : id;
  return (previous && previous.receiptHead === head && matchesRecordedCheck(previous, identity, summary)) ||
    readExecution(seen, digest(slot, row.text === 'Local checks passed'), identity, summary);
}

// Compare each compatible pair with the standalone interruption at its
// original slot. Only a matching event or execution can remove a start
// from the position count. Earlier unchanged pairs consume both slots.
function alignAttempts(rows, messages, seen) {
  if (!rows.some((row) => row.alignment)) return rows;
  const issues = new Map();
  for (const row of rows) {
    if (!row.alignment) continue;
    if (!issues.has(row.number)) issues.set(row.number, { events: new Map(), checks: new Map(), offsets: [] });
    const issue = issues.get(row.number);
    const { index, project } = row.alignment;
    (project ? issue.checks : issue.events).set(index, row);
  }
  const slot = ({ index, slot }, count, precise) =>
    typeof slot === 'number' ? slot - precise : 'seconds-' + (index - count);
  for (const { events, checks, offsets } of issues.values()) {
    let count = 0;
    let precise = 0;
    let retainedMillis;
    // A downstream receipt at the fully compacted slot proves that
    // every preceding candidate affecting its position was inserted.
    let candidates = 0;
    let preciseCandidates = 0;
    let confirmed = -1;
    let confirmedPrecise = -1;
    for (const [index, { alignment, eventKey }] of events) {
      const exact = typeof alignment.slot === 'number';
      if ((exact ? preciseCandidates : candidates) > 1) {
        const key = slot(alignment, candidates, preciseCandidates);
        const id = alignment.messageId([alignment.type, key]);
        if (seen.has('read-' + digest(id, eventKey))) {
          if (exact) confirmedPrecise = index;
          else confirmed = index;
        }
      }
      if (alignment.candidate) {
        candidates++;
        if (exact) preciseCandidates++;
      }
    }
    for (const [index, stage] of events) {
      offsets[index] = { count, precise };
      // A single interrupted start can already have projected the retry
      // one slot earlier. Appending a second stop does not insert a stage.
      // Match the retry itself before applying that check-only offset.
      const check = checks.get(index);
      if (check && retainedMillis != null) {
        const prior = check.alignment.project(count + 1, precise + Number(retainedMillis));
        if (knownExecution(messages, seen, check, prior.id, prior.checkIdentity, prior.summaryIdentity))
          offsets[index].execution = prior;
      }
      if (!stage.alignment.candidate) continue;
      const stop = events.get(index + 1);
      if (!stop) continue;
      const { messageId } = stage.alignment;
      const millis = typeof stage.alignment.slot === 'number';
      const stopSlot = slot(stop.alignment, count + 1, precise + Number(millis));
      const stopId = messageId(index === 0 && typeof stopSlot === 'string' ? 'stop' : ['stop', stopSlot]);
      const matchesStop = messages.get(stopId)?.eventKey === stop.eventKey ||
        seen.has('read-' + digest(stopId, stop.eventKey));
      const copy = count ? check?.alignment.project(count, precise) : check;
      const matchesCopy = copy && knownExecution(messages, seen, check, copy.copyId,
        copy.copyIdentity, copy.copySummaryIdentity);
      // After rotation a later stage may own the only surviving receipt.
      // Stop at the next candidate so its offset cannot move this pair.
      let downstream = false;
      for (let next = index + 2; events.has(next); next++) {
        const row = events.get(next);
        const key = slot(row.alignment, count + 1, precise + Number(millis));
        const id = messageId([row.alignment.type, key]);
        downstream = id !== row.id && seen.has('read-' + digest(id, row.eventKey));
        if (downstream || row.alignment.candidate) break;
      }
      const compact = index < confirmed || (millis && index < confirmedPrecise);
      if (!matchesStop && !matchesCopy && !downstream && !compact) {
        retainedMillis ??= millis;
        continue;
      }
      offsets[index].inserted = true;
      offsets[index].compact = compact;
      count++;
      if (millis) precise++;
    }
    // Summary-only checks need a position even without a stage message.
    for (const index of checks.keys()) offsets[index] ??= { count, precise };
  }
  return rows.map(({ alignment, ...row }) => {
    if (!alignment) return row;
    const { index, project, messageId, type } = alignment;
    const { count, precise, inserted, execution, compact } = issues.get(row.number).offsets[index];
    // The running stage shares this index but owns a separate receipt.
    if (project) {
      if (!execution && !count) return compact ? { ...row, useCopyId: true } : row;
      return { ...row, ...(execution ?? project(count, precise)) };
    }
    if (!count && !inserted) return row;
    const key = slot(alignment, count, precise);
    const standalone = type === 'stop' && key === 'seconds-0';
    const id = messageId(standalone ? 'stop' : inserted ? [type, 'restored', key] : [type, key]);
    return { ...row, id, physicalId: row.id };
  });
}

// Resolve the issue's positions before merging any rows. Otherwise the
// restored start itself can obscure the archive evidence for a later retry.
function historyPositions(rows, messages, seen) {
  const shorter = new Set();
  const shorterChecks = new Set();
  const keepPositions = new Set();
  const requireShorter = new Set();
  const overlapping = [];
  const archivedEvents = [];
  const physicalEvents = new Set();
  const eventSlots = new Set(rows.filter((row) => row.eventKey).map((row) => row.id));
  for (const row of rows) {
    if (row.shorterId && (seen.has('read-' + row.id) || seen.has('read-' + digest(row.id, row.eventKey))))
      physicalEvents.add(row.number);
    if (row.shorterId && row.shorterId !== row.id) {
      // Neither a generic status receipt nor an occupied slot proves a missing start.
      if (messages.get(row.shorterId)?.eventKey === row.eventKey)
        archivedEvents.push(row);
      if (seen.has('read-' + digest(row.shorterId, row.eventKey)) ||
          (!row.summarySlot && !eventSlots.has(row.shorterId) && seen.has('read-' + row.shorterId)))
        shorter.add(row.number);
    }
    if (!row.installedId) continue;
    if (row.requireShorter) requireShorter.add(row.number);
    // Reserve all installed slots together. Shifting a later retry can
    // otherwise give it the plain positional receipt of an earlier retry.
    if (seen.has('read-' + row.installedId) || row.initialAliases?.some((id) => seen.has('read-' + id)))
      keepPositions.add(row.number);
    const prior = messages.get(row.installedId);
    const passed = row.text === 'Local checks passed';
    // The first running start can already have a receipt or an archived
    // summary at the slot needed by the shorter history's first retry.
    if (row.copyId === row.id && row.installedId !== row.id) {
      const slot = row.revision ? digest(row.installedId, row.revision) : row.installedId;
      if (prior?.startSlot || matchesRecordedCheck(prior, row.checkIdentity, row.summaryIdentity) ||
          (!prior && readExecution(seen, digest(slot, passed), row.checkIdentity, row.summaryIdentity)))
        keepPositions.add(row.number);
    }
    if (!row.installedIdentity) continue;
    // Match the same retry at either position, even after CI has cleared.
    const head = row.revision ?? row.interruptionHead;
    if (knownExecution(messages, seen, row, row.installedId, row.installedIdentity, row.installedSummary))
      keepPositions.add(row.number);
    // A check receipt can come from this very projection. Only event
    // evidence above can move the stages and interruptions as well.
    if (knownExecution(messages, seen, row, row.id, row.checkIdentity, row.summaryIdentity)) {
      shorterChecks.add(row.number);
      const archived = messages.get(row.id);
      if (archived && archived.receiptHead === head &&
          matchesRecordedCheck(archived, row.checkIdentity, row.summaryIdentity))
        overlapping.push(row);
    }
  }
  // A shorter archive alone cannot move a thread already read at its
  // full positions. Retain explicit shorter event receipts if present.
  for (const row of archivedEvents) {
    if ((physicalEvents.has(row.number) || keepPositions.has(row.number)) && !shorter.has(row.number))
      messages.delete(row.shorterId);
    else shorter.add(row.number);
  }
  for (const number of requireShorter)
    if (!shorter.has(number) && !shorterChecks.has(number)) keepPositions.add(number);
  // A read at the full position can predate the shorter archive. Remove
  // only verified copies, before another retry can reuse an archive slot.
  for (const row of overlapping) if (keepPositions.has(row.number)) messages.delete(row.id);
  return { shorter, keepPositions };
}

function assemble(cache, records, seen, alerts, receipts) {
  const messages = new Map();
  const ambiguous = new Set();
  const stopOwners = new Map();
  const summaries = new Map();
  const queue = new Map();
  for (const file of records) {
    const entry = cache.get(file);
    if (!entry) continue;
    if (entry.queue) queue.set(entry.queue.number, entry.queue);
    const rows = alignAttempts(entry.messages, messages, seen);
    const { shorter, keepPositions } = historyPositions(rows, messages, seen);
    for (let message of rows) {
      if (!message.genericCheck) {
        if (message.shorterId && shorter.has(message.number))
          message = { ...message, physicalId: message.id, id: message.shorterId };
        // A shorter import can assign the old fix slot to a retry, or
        // reuse a stop slot for another interruption. A stored receipt
        // can establish ownership, but a bare selection cannot.
        if (message.physicalId) ambiguous.add(message.physicalId);
        const previous = messages.get(message.id);
        const alias = message.legacyStop;
        if (alias) {
          const prior = stopOwners.get(alias.id);
          stopOwners.set(alias.id, prior === undefined || prior === alias.owner ? alias.owner : null);
        }
        if (previous && ((message.recordedStop && message.eventKey !== previous.eventKey) ||
            (previous.statusKey && message.statusKey && previous.statusKey !== message.statusKey)))
          message = { ...message, conflict: true };
        if (message.statusKey || (message.eventKey && previous && previous.eventKey !== message.eventKey))
          ambiguous.add(message.id);
        messages.set(message.id, message);
        continue;
      }
      if (message.installedId && keepPositions.has(message.number)) {
        message = {
          ...message,
          id: message.installedId,
          checkIdentity: message.installedIdentity ?? message.checkIdentity,
          summaryIdentity: message.installedSummary ?? message.summaryIdentity,
          installedId: undefined,
        };
      }
      let displacedSummary = false;
      if (message.startSlot) {
        const summary = summaries.get(message.startSlot);
        if (message.kind !== 'CHECK') {
          summaries.set(message.startSlot, message);
        } else if (summary && summary.id !== message.id &&
            (!message.revision || message.revision === summary.revision)) {
          // The result replaces the contradictory CI row at this position.
          // Only the checkpoint can establish its revision and receipt.
          messages.delete(summary.id);
          displacedSummary = true;
        }
      }
      const archived = messages.get(message.id);
      const copy = messages.get(message.copyId);
      const interrupted = copy?.interrupted ? copy : undefined;
      // Changing timestamp precision moves a standalone interruption between
      // two position keys. Supersede its row on the same known revision,
      // but never use the other position to infer a revision or read state.
      const alternate = messages.get(message.alternateCopyId);
      const changedPrecision = alternate?.interrupted && message.revision && alternate.revision === message.revision;
      if (changedPrecision) messages.delete(message.alternateCopyId);
      const original = interrupted ?? archived;
      // The checkpoint can repeat an installed result after CI has moved
      // to another revision. Match the start or the verified interruption.
      const sameStart = matchesRecordedCheck(archived, message.checkIdentity, message.summaryIdentity);
      const sameCopy = matchesRecordedCheck(interrupted, message.copyIdentity, message.copySummaryIdentity);
      if (!message.revision && !message.uncertainResume && original?.revision &&
          (!message.interruptionHead || message.interruptionHead === original.revision) && (interrupted ? sameCopy : sameStart))
        message = { ...message, revision: original.revision };
      // At the original slot a headless archive can be superseded even
      // when its evidence conflicts. Only matching evidence supplies a read.
      const receiptHead = message.revision ?? message.interruptionHead;
      const restoredCopy = interrupted?.checkIdentity &&
        (!interrupted.receiptHead || interrupted.receiptHead === receiptHead);
      if (interrupted?.checkIdentity) {
        if (restoredCopy) messages.delete(message.copyId);
        if (!restoredCopy || !sameCopy)
          message = { ...message, summaryIds: message.summaryIds.filter((id) => id !== message.copyId) };
      }
      const distinctRevision = archived?.receiptHead && receiptHead && archived.receiptHead !== receiptHead;
      const conflict = displacedSummary || changedPrecision || (restoredCopy && !sameCopy) ||
        (!distinctRevision && archived?.checkIdentity && message.checkIdentity &&
          !sameStart && !(archived === interrupted && sameCopy));
      // A legacy position or revision receipt cannot distinguish two
      // incompatible attempts. Keep the checkpoint row but ignore those
      // aliases when the archive supplies contradictory evidence.
      const revisionId = receiptHead ? digest(message.id, receiptHead) : message.id;
      const id = distinctRevision ? revisionId : message.id;
      // A pre-upgrade page could have shown either execution in this
      // slot. Migrate stored receipts separately from authorizing writes.
      if (distinctRevision || conflict) ambiguous.add(message.id);
      // Merge the interruption evidence even when a full-position retry
      // establishes that the running start already owned its display ID.
      const useCopyId = (restoredCopy || message.useCopyId) && !keepPositions.has(message.number);
      messages.set(id, { ...message, id, revisionId, receiptHead, conflict, useCopyId });
    }
  }
  // An older archive can still contain the handoff paired by exhaustionFailure
  // in a completed checkpoint. Keep its receipt alias on the transition only.
  for (const message of messages.values()) {
    const prior = message.predecessor;
    if (prior && messages.get(prior.id)?.eventKey === prior.key) messages.delete(prior.id);
    for (const alias of message.summaryIds ?? []) {
      if (messages.get(alias)?.kind === 'BLOCKED') messages.delete(alias);
    }
  }
  // Every source appends in checkpoint order. Reverse ties for old handoffs
  // that only have the timestamp of their surrounding stage.
  const entries = [...messages.values()].reverse().sort((a, b) => Date.parse(b.time) - Date.parse(a.time));
  const active = new Set();
  const receiptIds = new Map();
  const selections = new Map();
  const visible = entries.map(({ clarification, key, answerable, summaryIds, genericCheck, checkIdentity,
    interrupted, summaryIdentity, copyId, alternateCopyId, copyIdentity, useCopyId, revisionId, conflict,
    copySummaryIdentity, startSlot, summaryHead, inferredResume, uncertainResume, installedId,
    installedIdentity, installedSummary, initialAliases, interruptionHead, receiptHead,
    requireShorter, statusKey, eventKey, summarySlot, shorterId, physicalId, alignment, predecessor, earlyStop,
    legacyStop, recordedStop, ...message }) => {
    message.actor ??= 'Coordinator';
    if (clarification) {
      const current = queue.get(message.number);
      const pending = current?.state === 'needs-input' && (!current.question || current.question === key);
      message.action = pending && !active.has(message.number);
      if (message.action && answerable && key && current.question === key) message.question = key;
      if (message.action) active.add(message.number);
    }
    // Scope writes before either source arrives. A CI-only summary has
    // just a verdict until the first local event becomes visible.
    let receiptId = message.id;
    // New stage and interruption writes carry event evidence. Bare
    // installed receipts continue to apply at their original positions.
    if (eventKey) receiptId = digest(message.id, eventKey);
    let resumeReceipt;
    let marked = eventKey && (seen.has('read-' + receiptId) ||
      (legacyStop && !conflict && !messages.has(legacyStop.id) && stopOwners.get(legacyStop.id) === legacyStop.owner &&
        seen.has('read-' + legacyStop.id)) ||
      (predecessor && seen.has('read-' + digest(predecessor.id, predecessor.key))) ||
      (statusKey && seen.has('read-' + digest(message.id, statusKey))) ||
      (physicalId && seen.has('read-' + digest(physicalId, eventKey))));
    let copyRead = false;
    if (genericCheck) {
      const passed = message.text === 'Local checks passed';
      const verdictId = digest(revisionId, passed);
      receiptId = checkIdentity ? digest(verdictId, checkIdentity) : verdictId;
      const readCompatible = (verdict, identity, summary) =>
        readExecution(seen, verdict, identity, !conflict && summary);
      marked = checkIdentity ? readCompatible(verdictId, checkIdentity, summaryIdentity) : seen.has('read-' + receiptId);
      if (installedId && !conflict && message.id !== revisionId) {
        const previousVerdict = digest(digest(installedId, receiptHead), passed);
        marked ||= readCompatible(previousVerdict, installedIdentity ?? checkIdentity, installedSummary ?? summaryIdentity);
      }
      // A saved CI revision scopes the summary even when absent from the
      // event. Only a later result with no surviving revision may consult
      // its recovery receipt. A different known revision must start fresh.
      if (inferredResume && checkIdentity && message.id !== revisionId)
        resumeReceipt = digest('headless-resume', message.id, passed, checkIdentity);
      if (uncertainResume && !receiptHead && summaryIdentity && !conflict)
        marked ||= seen.has('read-' + digest('headless-resume', message.id, passed, summaryIdentity));
      if (copyIdentity || copySummaryIdentity) {
        const copyRevision = receiptHead ? digest(copyId, receiptHead) : copyId;
        copyRead = readCompatible(digest(copyRevision, passed), copyIdentity, copySummaryIdentity);
        if (message.revision && message.id !== revisionId && !conflict)
          copyRead ||= readCompatible(digest(copyId, passed), copyIdentity, copySummaryIdentity);
        marked ||= copyRead;
      }
      // A checkpoint or an archive may supply the missing revision. Match
      // only the exact recorded execution in its original position. A row
      // split off by a revision conflict cannot claim that shared position.
      if (checkIdentity && (!receiptHead || message.id !== revisionId)) {
        const headless = digest(message.id, passed);
        if ((!conflict || !receiptHead) && !inferredResume)
          marked ||= readCompatible(headless, checkIdentity, summaryIdentity);
        if (summaryHead && !conflict) {
          const initialVerdict = digest(digest(message.id, summaryHead), passed);
          marked ||= readCompatible(initialVerdict, checkIdentity, summaryIdentity);
        }
        // Earlier candidates added the category after hashing the verdict.
        if (!interrupted && !conflict)
          marked ||= seen.has('read-' + digest(digest(headless, summaryIdentity), message.text));
      }
      marked ||= !conflict && (seen.has('read-' + revisionId) || seen.has('read-' + verdictId));
    }
    if (installedId && !conflict && seen.has('read-' + installedId) && !messages.has(installedId))
      message.id = installedId;
    if (!conflict && !marked && !seen.has('read-' + message.id) && summaryIds)
      message.id = summaryIds.find((id) => !messages.has(id) && seen.has('read-' + id)) ?? message.id;
    message.unread = !marked && (conflict || !seen.has('read-' + message.id));
    // Pre-check stop slots have no alignment history. Accept installed
    // receipts above, but expose only the event-bound ID for new reads.
    if (earlyStop) message.id = receiptId;
    // A counter advance alone cannot tell which row was visible first.
    // Preserve installed summary and resume IDs unless an interruption
    // actually owned the row. Writes still target the running start.
    if (copyId && (useCopyId || copyRead) && !messages.has(copyId) && !seen.has('read-' + message.id))
      message.id = copyId;
    // The installed dashboard submits bare IDs. A positional ID can move
    // to an imported archive, so bind its page cursor and selection to the
    // execution as well. Keep storage IDs for installed receipt migration.
    if (genericCheck || eventKey) selections.set(message.id, digest('selection', message.id, receiptId));
    // Commit recovery evidence first. Only the primary receipt hides this
    // row, so a failed final rename always leaves a retryable selection.
    if (message.unread && receiptId !== message.id)
      receiptIds.set(message.id, resumeReceipt ? [resumeReceipt, receiptId] : [receiptId]);
    return message;
  });
  const pagePositions = new Map(visible.map((m, index) => [selections.get(m.id) ?? m.id, index]));
  const storageSelections = new Map();
  for (const id of ambiguous) {
    if (selections.has(id)) storageSelections.set(id, selections.get(id));
  }
  return {
    version: randomUUID(), alerts, receipts, messages: visible, receiptIds, selections, pagePositions,
    ambiguous, storageSelections,
    positions: new Map(visible.map((m, index) => [m.id, index])),
    unread: visible.filter((m) => m.unread).length,
    pending: active.size,
  };
}

// Poll only a bounded window. Counts include the entire profile. The cursor
// identifies the last displayed entry so a concurrent pickup cannot shift a page.
export function inboxPage(box, before) {
  const { messages, alerts } = box;
  const start = before === undefined ? 0 : (box.pagePositions?.get(before) ?? messages.findIndex((m) => m.id === before)) + 1;
  check(before === undefined || start > 0, 'History changed');
  // Dashboard pages expose execution-bound IDs. A page refresh cannot
  // authorize a bare slot left open in a pre-upgrade browser tab.
  box.storageSelections?.clear();
  const page = messages.slice(start, start + 200).map((message) => {
    const id = box.selections?.get(message.id);
    return id ? { ...message, id } : message;
  });
  return {
    alerts, displayName: box.displayName,
    version: box.version,
    messages: page,
    more: start + page.length < messages.length ? page.at(-1).id : undefined,
    unread: box.unread ?? messages.filter((m) => m.unread).length,
    pending: box.pending ?? messages.filter((m) => m.action).length,
  };
}

export function inboxAction(op, data, dir, history) {
  check(data && typeof data === 'object' && !Array.isArray(data), 'Expected an object');
  if (op === 'history') {
    check(Object.keys(data).every((key) => ['version', 'before'].includes(key)) &&
      (data.version === undefined || typeof data.version === 'string'), 'Invalid history selection');
    check(typeof data.before === 'string' && /^[a-f0-9]{64}$/.test(data.before), 'Invalid cursor');
    return { inbox: inboxPage(history(data.version), data.before) };
  }
  // Clients using this action also bind the entire selection to its snapshot.
  if (op === 'read') check(Object.hasOwn(data, 'version') && typeof data.version === 'string', 'History changed');
  return updateInbox(op, data, dir, history);
}

export function updateInbox(op, data, dir = stateDir, history = historyReader(dir)) {
  if (op === 'alerts') {
    check(Object.keys(data).every((key) => ['displayName', 'enabled'].includes(key)), 'Invalid preference');
    const enabled = Object.hasOwn(data, 'enabled');
    const label = Object.hasOwn(data, 'displayName');
    const { enabled: optIn, displayName } = data;
    check((enabled || label) && (!enabled || typeof optIn === 'boolean') && (!label || validName(displayName)),
      'Invalid local preference');
    // Label edits never rewrite the opt-in. Retain older inline labels
    // until a separate label record supersedes them.
    if (label && optIn !== false) write(labelFile(dir), displayName);
    if (enabled) {
      const name = label || lstatSync(labelFile(dir), { throwIfNoEntry: false }) ? '' : preferences(dir).name;
      write(preference(dir), name ? { enabled: optIn, name } : optIn);
    }
    if (label && optIn === false) write(labelFile(dir), displayName);
    return;
  }
  function mark(box, message) {
    if (message.unread) {
      for (const id of box.receiptIds.get(message.id) ?? [message.id])
        write(join(dir, 'read-' + id), true);
    }
  }
  // Refreshing under the writer lock must not itself issue a selection.
  const refresh = history.refresh ?? history;
  if (op === 'read-all') {
    // Never continue a cached page for a write. Check the whole selection
    // before creating any receipts, then commit only those immutable IDs.
    const box = refresh();
    check(typeof data.version === 'string' && box.version === data.version &&
      Object.keys(data).length === 1, 'History changed');
    for (const message of box.messages) mark(box, message);
    return;
  }
  check(op === 'read' && Object.keys(data).every((key) => ['ids', 'version'].includes(key)) &&
    Array.isArray(data.ids) && data.ids.length && data.ids.length <= 25,
    'Expected displayed messages');
  const box = refresh();
  if (Object.hasOwn(data, 'version')) check(data.version === box.version, 'History changed');
  const displayed = history.displayed;
  const positions = Array.from(data.ids, (id) => {
    if (box.pagePositions.has(id)) return box.pagePositions.get(id);
    if (box.ambiguous.has(id)) {
      const selection = box.selections.get(id);
      if (!selection || displayed?.get(id) !== selection) return;
    }
    return box.positions.get(id);
  });
  check(positions.every(Number.isInteger), 'Unknown message');
  for (const position of positions) mark(box, box.messages[position]);
}

// Local Activity uses the same allowlists as history. Never spread a checkpoint,
// worker response, command failure or handoff into the dashboard response.
const activities = new Set([
  'Working on the task', 'File edit failed', 'Edited project files', 'Editing project files',
  'Command returned a nonzero exit code', 'Checking syntax and types', 'Checking the implementation',
  'Inspecting the Git changes', 'Searching the codebase', 'Reading project files', 'Inspecting the project',
  'Preparing test image', 'Starting isolated PostgreSQL', 'Checking workspace types',
]);
for (const script of settings.checks) {
  if (/^[a-z0-9][a-z0-9:_-]*$/i.test(script) && prose(script.replace(/[:_]/g, ' ')))
    activities.add('Running npm run ' + script);
}
const activityLabel = (label) => activities.has(label) ? label : undefined;

function publicFile(path) {
  if (typeof path !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,100}\.(?:[cm]?[jt]sx?|css|html|md)$/i.test(path))
    return false;
  // Treat filename separators as word boundaries for the shared credential screen.
  return !/secret|token|credential|key|private|password/i.test(path) &&
    !!prose(path.slice(0, path.lastIndexOf('.')).replace(/[_.]/g, ' '));
}
const numeric = (value) => Number.isFinite(value) ? value : undefined;
const stageName = (stage) => stages.has(stage) ? stage : 'claim';
const statusName = (status) =>
  ['running', 'needs-input', 'paused', 'blocked', 'stopped', 'reviewed', 'human-review'].includes(status)
    ? status : 'unknown';

export const publicLabel = (label) =>
  typeof label === 'string' && (/^P[1-3]: (?:High|Medium|Low)$/.test(label) || !!prose(label));

export function publicIssues(rows) {
  return rows.map((row) => ({
    number: row.number, order: row.order, priority: row.priority, state: row.state,
    created_at: date(row.created_at), requires: row.requires.filter(issueNumber),
    waitFor: row.waitFor, next: row.next, canRequeue: row.canRequeue,
    pr: numeric(row.pr), resumeHead: safeHead(row.resumeHead),
    title: prose(row.title) || 'Local issue',
    dependency: prose(row.dependency),
    lastBlock: row.lastBlock ? 'Blocked during triage' : undefined,
    labels: row.labels.filter(publicLabel),
    reason: row.reason ? prose(row.reason) || 'Inspect queue eligibility' : undefined,
  }));
}

function publicOrder(value) {
  try {
    return issueOrder(value);
  } catch {
    return undefined;
  }
}

export function publicReport(report) {
  if (!localReport(report) || !date(report.started) || !Array.isArray(report.events ?? [])) return;
  const config = report.config ?? {};
  const events = checkHistory((report.events ?? []).filter((event) =>
    issueNumber(event?.number) && date(event.time)), report.items);
  const outcomes = checkOutcomes(events);
  return {
    started: date(report.started), deadline: numeric(report.deadline), finished: date(report.finished),
    config: {
      maxHours: numeric(config.maxHours), maxIssues: numeric(config.maxIssues),
      maxRounds: numeric(config.maxRounds), batteryPercent: numeric(config.batteryPercent),
      stopAtPercent: numeric(config.stopAtPercent), slack: false, autoMerge: false,
      order: publicOrder(config.order),
    },
    stop: report.stop && stopLabel(report.stop),
    initialPercent: numeric(report.initialPercent), remainingPercent: numeric(report.remainingPercent),
    events: events.map((e, index) => ({
      time: e.time, number: e.number, stage: stageName(e.stage), status: statusName(e.status),
      heartbeat: date(e.heartbeat), result: outcomes[index],
      round: numeric(e.round), reviewRound: numeric(e.reviewRound), testFix: numeric(e.testFix),
      actions: (Array.isArray(e.actions) ? e.actions : []).filter((a) => date(a?.time) && activityLabel(a.label)).slice(-8)
        .map((a) => ({
          time: a.time,
          label: a.label,
          files: Array.isArray(a.files) ? a.files.filter(publicFile).slice(0, 8) : [],
        })),
    })),
    items: report.items.filter((i) => issueNumber(i.number)).map((item) => {
      const reports = (item.handoffs ?? []).map((h) => handoffView(item, h)).filter(Boolean);
      const last = reports.at(-1);
      return {
        number: item.number, title: prose(item.title) || 'Local issue',
        branch: safeBranch(item), head: safeHead(item.head),
        status: statusName(item.status), stage: stageName(item.stage), round: numeric(item.round),
        reason: item.status === 'needs-input' ? last?.text :
          item.status === 'blocked' ? 'Work blocked' :
          item.status === 'human-review' ? 'Human review required before installation.' : undefined,
        activity: activityLabel(item.activity), lastActivity: date(item.lastActivity),
        reports: reports.map(({ text }) => ({ title: text })),
      };
    }),
  };
}
