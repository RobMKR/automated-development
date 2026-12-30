import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstatSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fingerprint, fixture, settings, stateDir } from './settings.mjs';
import { check } from './check.mjs';
import { issueOrder } from './issue-order.mjs';
import { archiveName, archivePattern, checkpointMessages, identified, validId } from './message-ids.mjs';

export const localInbox = settings.delivery === 'local' && !settings.slack;
const digest = (...parts) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const issueNumber = (n) => Number.isSafeInteger(n) && n > 0;
const timestamp = (s) =>
  typeof s === 'string' && Number.isFinite(Date.parse(s)) && new Date(s).toISOString() === s;
const outcomes = new Map([
  ['READY', 'Ready for implementation'],
  ['STARTED', 'Implementation started'],
  ['IMPLEMENTED', 'Implementation report'],
  ['FIXES', 'Revision report'],
  ['REQUEST_CHANGES', 'Review findings'],
  ['APPROVE', 'Automated approval'],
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
export const architectureReview = 'Architecture review required';
const stops = new Set([architectureReview, 'Queue exhausted', 'Issue limit reached', 'Stopped after issue', 'Stop requested']);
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
  // Short HTTP Basic values can consist entirely of permitted letters and digits.
  if (/\bbasic +[a-z0-9]{4,}\b/i.test(value)) return;
  if (/\b(?:pass[ -]?(?:codes?|words?|keys?)|otp|totp|hotp|mfa|2fa|pin(?:s|[ -]?codes?)?|cvv|cvc|seed phrase|recovery phrase)\b/i.test(value)) return;
  if (/\b(?:one[ -]?time|verification|login|security|access|recovery|backup|auth(?:entication)?|reset|confirmation|sms|sign[ -]?in)[ -]?(?:codes?|pins?|passwords?)\b/i.test(value)) return;
  if (/\b(?:code|otp|pin|passcode)[ -]*(?:is[ -]*)?#?\d{4,8}\b/i.test(value)) return;
  if (/\b(?:password|passphrase|pwd|bearer|auth(?:orization)?|credentials?|cookie|secret\w*|tokens?|api[ -]?key|private key|access key|prompt\w*|instructions?|system|developer|stdout|stderr|logs?|trace\w*|exception|stack|failure tail|output|command|environment|ignore previous|BEGIN|error|failed|debug|npm|sudo|ssh|curl)\b|[a-z0-9]{24}|\d{10}|\b(?:gh[pousr]|sk|xox\w|AKIA)[-\w]{4}|\w+\.\w{2,}\b/i.test(value)) return;
  return value.trim();
}

// A role is meaningful only for outcomes that the workflow assigns to it.
const authors = new Map([
  ['Sol', new Set(['STARTED', 'IMPLEMENTED', 'FIXES', 'BLOCKED'])],
  ['Astra', new Set(['READY', 'NEEDS_CLARIFICATION', 'REQUEST_CHANGES', 'APPROVE', 'BLOCKED'])],
  ['Coordinator', new Set(['NOTE', 'BLOCKED'])],
]);

function handoffFields(view, h) {
  if (!view.actor) return {};
  const revision = safeHead(h.head);
  const fields = { actor: view.actor, revision };
  if (view.kind === 'APPROVE') fields.outcome = 'Automated approval';
  if (view.kind === 'REQUEST_CHANGES') fields.outcome = 'Changes requested';
  if (['IMPLEMENTED', 'FIXES'].includes(view.kind)) {
    fields.outcome = view.kind === 'FIXES' ? 'Revision submitted' : 'Implementation submitted';
    if (revision) fields.outcome += ' · ' + revision.slice(0, 8);
  }
  if (view.checks) {
    const unit = view.checks === 1 ? ' local check' : ' local checks';
    fields.outcome += ' · ' + view.checks + unit + ' passed';
  }
  return fields;
}

export function handoffView(item, h) {
  if (h?.local !== true || h.n !== item.number || typeof h.body !== 'string') return;
  if (h.body.length > 16384) return;
  const [header, ...lines] = h.body.split('\n\n');
  const match = /^\[Automation\]\[(Astra|Sol|Coordinator)\]\[([A-Z_]+)\] issue=(\d+)$/.exec(header);
  if (!match || Number(match[3]) !== item.number || !outcomes.has(match[2])) return;
  const kind = match[2];
  const actor = authors.get(match[1])?.has(kind) ? match[1] : undefined;
  if (!actor) return { kind, text: kind === 'BLOCKED' ? 'Blocked' : 'Local update' };
  let detail = lines.join('\n\n');
  let checks;
  if (['REQUEST_CHANGES', 'APPROVE'].includes(kind)) {
    // Count complete structured local steps without exposing the command list.
    const evidence = /^\[Sol report\]\(local-([1-9]\d{0,6})\) · Passed locally\. (.+)\.$/.exec(lines[0]);
    const steps = evidence?.[2].split(', ');
    const source = evidence && item.handoffs?.[Number(evidence[1]) - 1];
    if (steps?.length <= 32 && steps.every((step) => /^npm (?:test|run [a-z0-9:_-]+)$/i.test(step)) &&
        safeHead(h.head) && source?.head === h.head && source.n === item.number && source.local === true &&
        source.url === 'local-' + evidence[1] && item.handoffs.indexOf(source) < item.handoffs.indexOf(h) &&
        typeof source.body === 'string' && ['IMPLEMENTED', 'FIXES'].some((status) =>
          source.body.startsWith('[Automation][Sol][' + status + '] issue=' + item.number + '\n\n'))) {
      checks = steps.length;
      detail = lines.slice(1).join('\n\n');
    }
  }
  // Only the standalone first question is displayable. The queue key below
  // still commits to every byte of the original handoff, including the tail.
  let summary;
  if (kind === 'BLOCKED' && match[1] === 'Coordinator' && item.reviewGuard?.decision)
    return { kind, actor, text: architectureReview };
  if (kind === 'NEEDS_CLARIFICATION') {
    const first = detail.split(/\r?\n/, 1)[0].replace(/^ +| +$/g, '');
    if (first.endsWith('?') && /\p{L}/u.test(first)) summary = prose(first, 499);
  } else if (['REQUEST_CHANGES', 'READY', 'IMPLEMENTED', 'FIXES'].includes(kind)) {
    summary = prose(detail);
  }
  return { kind, actor, checks, summary, text: outcomes.get(kind) + (summary ? ' · ' + summary : '') };
}

export function questionKey(item) {
  const h = item.handoffs?.at(-1);
  if (typeof h?.body !== 'string' || !h.body.startsWith('[Automation][Astra]') ||
      handoffView(item, h)?.kind !== 'NEEDS_CLARIFICATION' ||
      !/^[a-f0-9]{64}$/.test(item.question?.scope) ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(item.question?.nonce)) return;
  return digest(fingerprint, item.number, item.question, h);
}

export { read as readPrivateRecord };
function read(path) {
  const stat = lstatSync(path);
  check(stat.isFile() && stat.size <= 32 * 1024 * 1024, 'Invalid private record');
  return JSON.parse(readFileSync(path, 'utf8'));
}

function write(path, value) {
  const temp = path + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  renameSync(temp, path);
}

const preference = (dir) => join(dir, 'alerts-' + fingerprint + '.json');
function enabled(dir) {
  try {
    return read(preference(dir)) === true;
  } catch {
    return false;
  }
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
  const deliver = (alerts) => {
    if (!alerts.length || !enabled(dir)) return;
    for (const message of alerts) {
      try {
        Promise.resolve(send(message, 'Automation · Port ' + settings.port)).catch(() => {});
      } catch {
        // Delivery is optional. The checkpoint already owns this event.
      }
    }
  };
  if (identified(report)) {
    // Only a transition created by the live saver can request a notification.
    // Loading history, even out of order, never enqueues a delivery.
    return (event) => {
      const alerts = checkpointMessages(report, event);
      persist(report);
      deliver(alerts);
    };
  }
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
      };
      if (stopped) interruption.event = events.length - 1;
      const history = report.interruptions ??= [];
      if (history.at(-1)?.time !== interruption.time || history.at(-1)?.event !== interruption.event)
        history.push(interruption);
      if (report.suspended === 'stopped' && !stopped) alerts.push('Work stopped');
    }
    if (report.finished && !finished && !(report.failedRun && stopped))
      alerts.push(report.failedRun ? 'Run stopped' : 'Batch complete');
    persist(report);
    cursor = events.length;
    suspended = report.suspended;
    finished = report.finished;
    deliver(alerts);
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

// Earlier runners copied ci onto each transition through a local pause.
// Keep the first event's original index so its read receipt still applies.
function checkOutcome(events, index) {
  const event = events[index];
  if (!results.has(event.result)) return;
  const prior = events[index - 1];
  if (event.stage !== 'local' || prior?.stage !== 'local' || event.number !== prior.number ||
      event.result !== prior.result || event.reviewRound !== prior.reviewRound)
    return event.result;

  const interrupted = ['paused', 'stopped'].includes(event.status);
  const sameAttempt = event.round === prior.round && event.testFix === prior.testFix;
  if (sameAttempt && (interrupted || ['paused', 'stopped'].includes(prior.status))) return;
  // A failed check advances both counters before the fix stage starts.
  // A pause at that boundary still carries the previous execution's result.
  if (interrupted && prior.status === 'running' && event.result !== 'Local checks passed' &&
      Number.isSafeInteger(prior.round) && Number.isSafeInteger(prior.testFix) &&
      event.round === prior.round + 1 && event.testFix === prior.testFix + 1) return;
  return event.result;
}

function projectLegacy(report, add) {
  const { started, items, events = [] } = report;
  if (!date(started) || !Array.isArray(events) || !Array.isArray(report.interruptions ?? []) ||
      (report.finished && !date(report.finished))) return;
  const batch = (id, time, text) => add({ id: digest(fingerprint, started, id), time, text });
  for (const item of items) {
    const { number, status } = item;
    const title = prose(item.title) || 'Local issue';
    const history = events.filter((e) => e?.number === number && timestamp(e.time));
    const push = (key, time, text, extra) =>
      add({ id: digest(fingerprint, started, number, key), number, title, time, text, ...extra });
    const reply = item.reply;
    if (reply?.binding === fingerprint && reply.number === number && timestamp(reply.time)) addReply(add, number, reply, title);
    if (!history.some((e) => e.stage === 'claim' && e.status === 'running')) push('pickup', started, 'Picked up');
    history.forEach((event, index) => {
      if (event.status === 'running' && stages.has(event.stage))
        push(['stage', index], event.time, stages.get(event.stage));
      const outcome = checkOutcome(history, index);
      if (outcome) push(['check', index], event.time, outcome);
      if (['blocked', 'stopped', 'paused'].includes(event.status))
        push(['stop', index], event.time, 'Work ' + event.status);
    });
    const end = history.at(-1)?.time || started;
    if (item.ci?.head && item.ci.head === item.head && !history.some((e) => e.result)) {
      if (['passed', 'failed'].includes(item.ci.state)) push(['check', history.findLastIndex((event) => event.stage === 'local')], end,
          'Local checks ' + item.ci.state);
    }
    if (status === 'needs-input' && !(item.handoffs ?? []).some((h) =>
      handoffView(item, h)?.kind === 'NEEDS_CLARIFICATION')) {
      push('legacy-question', end, 'Clarification requested · See the private report', {
        clarification: true,
      });
    }
    for (const [index, h] of (item.handoffs ?? []).entries()) {
      const view = handoffView(item, h);
      if (!view) continue;
      const question = view.kind === 'NEEDS_CLARIFICATION';
      const key = question && item.status === 'needs-input' && item.stage === 'triage' && !item.head &&
        h === item.handoffs.at(-1) && report.binding === fingerprint && questionKey(item);
      push(['handoff', index, digest(h.body)], timestamp(h.time) ? h.time : end, view.text, {
        ...handoffFields(view, h),
        clarification: question,
        key: key && !item.checkpoint ? key : undefined,
        answerable: !!view.summary,
      });
    }
    if (['reviewed', 'human-review'].includes(status))
      push('handoff', end, (status === 'reviewed' ? 'Reviewed locally' : 'Human review required') +
        [safeBranch(item), safeHead(item.head)].filter(Boolean).map((v) => ' · ' + v).join(''));
    if (['blocked', 'paused', 'stopped'].includes(status) && !history.some((e) => e.status === status))
      push('stop', end, 'Work ' + status);
  }
  for (const [index, stop] of (report.interruptions ?? []).entries()) {
    if (!timestamp(stop?.time) || events[stop.event]?.interruption) continue;
    const text = stop.mode === 'paused' ? 'Run paused' : 'Run stopped';
    if (issueNumber(stop.number) && items.some((i) => i.number === stop.number))
      add({ id: digest(fingerprint, started, stop.number, 'interrupt', index),
        number: stop.number, title: 'Local issue', text, time: stop.time });
    else batch(['interrupt', index], stop.time, text);
  }
  if (date(report.finished)) {
    batch('summary', report.finished, summaryText(report));
  } else if (report.suspended && !report.interruptions?.length) {
    batch('suspended', started, report.suspended === 'paused' ? 'Run paused' : 'Run stopped');
  }
}

function summaryText({ items, stop }) {
  const count = (state) => items.filter((i) => i.status === state).length;
  return stopLabel(stop) + ' · ' + items.length + ' attempted · ' +
    (count('reviewed') + count('human-review')) + ' reviewed · ' + count('needs-input') +
    ' questions · ' + count('blocked') + ' blocked';
}

// The dashboard uses an opaque, owner-bound ID for paging, selection and
// receipts. The separate source key detects an ID reused by two owners.
function emit(add, id, owner, fields) {
  if (!validId(id) || !date(fields.time)) return;
  const source = digest(fingerprint, 'v1', id);
  add({ source, id: digest(source, owner), ...fields, time: new Date(fields.time).toISOString() });
}

function projectIdentified(report, add) {
  const { items, events = [], runId } = report;
  const attempts = new Map();
  for (const item of items) {
    if (!validId(item.attemptId) || attempts.has(item.attemptId)) throw Error('Invalid attempt');
    attempts.set(item.attemptId, item);
  }
  const publish = (item, id, kind, time, text, extra) => {
    const owner = [runId, item?.attemptId, item?.number, kind];
    const issue = item && { number: item.number, title: prose(item.title) || 'Local issue' };
    emit(add, id, owner, { ...issue, time, text, ...extra });
  };
  for (const event of events) {
    const item = attempts.get(event.attemptId);
    if (!item || item.number !== event.number) continue;
    const { stage, status, time, messageId, result, resultId } = event;
    if (status === 'running' && stages.has(stage)) {
      publish(item, messageId, ['stage', stage, safeHead(event.head)], time, stages.get(stage));
      if (stage === 'local' && results.has(result) && validId(messageId))
        publish(item, resultId, ['result', messageId, safeHead(event.head)], time, result);
    } else if (['blocked', 'stopped', 'paused'].includes(status)) {
      publish(item, messageId, status, time, 'Work ' + status);
    } else if (['reviewed', 'human-review'].includes(status)) {
      const title = status === 'reviewed' ? 'Reviewed locally' : 'Human review required';
      publish(item, messageId, [status, safeHead(event.head)], time, title +
        [safeBranch(item), safeHead(event.head)].filter(Boolean).map((v) => ' · ' + v).join(''));
    }
  }
  for (const item of items) {
    const { number, reply } = item;
    if (reply?.binding === fingerprint && reply.number === number && timestamp(reply.time))
      addReply(add, number, reply, prose(item.title) || 'Local issue');
    for (const h of item.handoffs ?? []) {
      const view = handoffView(item, h);
      if (!view) continue;
      const question = view.kind === 'NEEDS_CLARIFICATION';
      const pending = question && item.status === 'needs-input' && item.stage === 'triage' &&
        !item.head && !item.checkpoint && h === item.handoffs.at(-1);
      publish(item, h.messageId, ['handoff', view.kind, safeHead(h.head)], h.time, view.text, {
        ...handoffFields(view, h),
        clarification: question, key: pending ? questionKey(item) : undefined, answerable: !!view.summary,
      });
    }
  }
  for (const entry of report.interruptions ?? []) {
    const item = attempts.get(entry.attemptId);
    if ((entry.attemptId !== undefined && !item) || item?.number !== entry.number ||
        !['paused', 'stopped'].includes(entry.mode)) continue;
    publish(item, entry.messageId, entry.mode, entry.time, (item ? 'Work ' : 'Run ') + entry.mode);
  }
  if (report.finished) publish(undefined, report.summaryId, 'summary', report.finished, summaryText(report));
}

function addReply(add, number, reply, title) {
  if (typeof reply.question !== 'string' || !/^[a-f0-9]{64}$/.test(reply.question)) return;
  const fields = { actor: 'Operator', number, title, time: reply.time,
    text: 'Private reply · ' + (prose(reply.answer) || 'Saved for triage') };
  // A reply belongs to the question. Its queue record and the next run can
  // coexist, and neither the next run nor its attempt owns a second message.
  if (reply.messageVersion === 1) emit(add, reply.messageId, ['reply', number, reply.question], fields);
  else if (reply.messageVersion === undefined && reply.messageId === undefined)
    add({ ...fields, id: digest(fingerprint, number, reply.question) });
}

// Cache only safe projections, scoped to one dashboard. Validate file identity
// on status, including atomic replacements and repairs to damaged archives.
export function historyReader(dir = stateDir, load = read) {
  const cache = new Map();
  let snapshot;
  const selections = new Map();
  function history(version) {
    // A page request continues a validated status snapshot. Submission always
    // checks the fresh private checkpoint and queue under the writer lock.
    if (version && snapshot?.version === version) return snapshot;
    const files = readdirSync(dir).sort();
    const records = files.filter((file) =>
      archivePattern.test(file) || /^(?:latest|issue-[1-9]\d*|reply-[a-f0-9]{64})\.json$/.test(file));
    const present = new Set(files);
    let changed = !snapshot;
    for (const file of cache.keys()) {
      if (!present.has(file)) {
        cache.delete(file);
        changed = true;
      }
    }
    for (const file of records) {
      const path = join(dir, file);
      try {
        const stat = lstatSync(path, { bigint: true });
        const identity = [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
        if (cache.get(file)?.identity === identity) continue;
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
            if (reply?.binding === fingerprint && issueNumber(reply.number) && timestamp(reply.time) &&
                (number === reply.number || file === 'reply-' + reply.question + '.json'))
              addReply(add, reply.number, reply, 'Local issue');
          } else if (localReport(record) && date(record.started) &&
              (file === 'latest.json' || archiveName(record) === file ||
               file === record.started.replaceAll(':', '-') + '.json')) {
            if (identified(record)) projectIdentified(record, add);
            else projectLegacy(record, add);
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
    const receipts = files.filter((file) => file.startsWith('read-')).join(',');
    const alerts = enabled(dir);
    if (!changed && snapshot.receipts === receipts && snapshot.alerts === alerts) return snapshot;
    snapshot = assemble(cache, records, present, alerts, receipts);
    return snapshot;
  }

  // Keep membership private and specific to this reader. A status poll in
  // another tab can replace the page snapshot while confirmation is open.
  history.readAll = (request, target) => {
    check(target === dir && Number.isSafeInteger(request.count) && request.count > 0,
      'Invalid selection');
    const box = history();
    if (request.prepare !== undefined) {
      check(request.prepare === box.version && request.count === box.unread, 'Refresh Inbox');
      const selection = randomUUID();
      const ids = box.messages.filter((m) => m.unread).map((m) => m.id);
      if (selections.size >= 8) selections.delete(selections.keys().next().value);
      selections.set(selection, { ids, expires: Date.now() + 120000 });
      return { selection, count: ids.length };
    }
    const saved = selections.get(request.selection);
    check(saved && saved.expires > Date.now() && saved.ids.length === request.count, 'Refresh Inbox');
    selections.delete(request.selection);
    saveReceipts(dir, box, saved.ids);
  };
  return history;
}

export function inbox(dir = stateDir) {
  return historyReader(dir)();
}

function assemble(cache, records, seen, alerts, receipts) {
  const messages = new Map();
  const queue = new Map();
  const owners = new Map();
  for (const file of records) {
    const entry = cache.get(file);
    if (!entry) continue;
    if (entry.queue) queue.set(entry.queue.number, entry.queue);
    for (const { source, ...message } of entry.messages) {
      if (source) {
        // An archive and checkpoint may enrich the same message. Quarantine
        // both copies if their immutable ownership disagrees.
        if (owners.has(source) && owners.get(source) !== message.id) {
          messages.delete(owners.get(source));
          owners.set(source, null);
          continue;
        }
        owners.set(source, message.id);
      }
      messages.set(message.id, message);
    }
  }
  // Every source appends in checkpoint order. Reverse ties for old handoffs
  // that only have the timestamp of their surrounding stage.
  const entries = [...messages.values()].reverse().sort((a, b) => b.time.localeCompare(a.time));
  const active = new Set();
  const visible = entries.map(({ clarification, key, answerable, ...message }) => {
    if (message.text === stages.get('claim') || results.has(message.text)) message.actor = 'Coordinator';
    if (clarification) {
      message.clarification = true;
      const current = queue.get(message.number);
      const pending = current?.state === 'needs-input' && (!current.question || current.question === key);
      message.action = pending && !active.has(message.number);
      if (message.action && answerable && key && current.question === key) message.question = key;
      if (message.action) active.add(message.number);
    }
    message.unread = !seen.has('read-' + message.id);
    return message;
  });
  return {
    version: randomUUID(), alerts, receipts, messages: visible,
    positions: new Map(visible.map((m, index) => [m.id, index])),
    unread: visible.filter((m) => m.unread).length,
    pending: active.size,
  };
}

// Poll only a bounded window. Counts include the entire profile. The cursor
// identifies the last displayed entry so a concurrent pickup cannot shift a page.
export function inboxPage(box, before) {
  const { messages, alerts } = box;
  const start = before === undefined ? 0 : (box.positions?.get(before) ?? messages.findIndex((m) => m.id === before)) + 1;
  check(before === undefined || start > 0, 'History changed');
  const page = messages.slice(start, start + 200);
  return {
    alerts,
    version: box.version,
    messages: page,
    more: start + page.length < messages.length ? page.at(-1).id : undefined,
    unread: box.unread ?? messages.filter((m) => m.unread).length,
    pending: box.pending ?? messages.filter((m) => m.action).length,
  };
}

export function updateInbox(op, data, dir = stateDir, history = historyReader(dir)) {
  if (op === 'history') {
    check(typeof data.before === 'string' && /^[a-f0-9]{64}$/.test(data.before), 'Invalid cursor');
    return { inbox: inboxPage(history(data.version), data.before) };
  }
  if (op === 'alerts') {
    check(typeof data.enabled === 'boolean', 'Expected a preference');
    write(preference(dir), data.enabled);
    return;
  }
  check(op === 'read' && data && typeof data === 'object' && !Array.isArray(data), 'Expected a read selection');
  if (Object.hasOwn(data, 'prepare') || Object.hasOwn(data, 'selection')) {
    check(Object.keys(data).length === 2 && Object.hasOwn(data, 'count'), 'Invalid selection');
    return history.readAll(data, dir);
  }
  check(Array.isArray(data.ids) && data.ids.length && data.ids.length <= 25, 'Expected displayed messages');
  saveReceipts(dir, history(), data.ids);
}

function saveReceipts(dir, box, ids) {
  check(new Set(ids).size === ids.length, 'Unknown message');
  for (const id of ids) check(typeof id === 'string' && box.positions.has(id), 'Unknown message');
  // Validate the entire owner-bound set before the first atomic rename.
  // Concurrent or previously interrupted reads can already have receipts.
  for (const id of ids) {
    if (box.messages[box.positions.get(id)].unread) write(join(dir, 'read-' + id), true);
  }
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
const date = (value) => {
  if (typeof value !== 'string') return;
  const utc = value.replace(/(T\d\d:\d\d:\d\d)Z$/, '$1.000Z');
  return timestamp(utc) ? value : undefined;
};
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
    events: (report.events ?? []).filter((e) => issueNumber(e?.number) && timestamp(e.time)).map((e, index, events) => ({
      time: e.time, number: e.number, stage: stageName(e.stage), status: statusName(e.status),
      heartbeat: date(e.heartbeat), result: report.messageVersion === 1
        ? (validId(e.resultId) && results.has(e.result) ? e.result : undefined)
        : checkOutcome(events, index),
      round: numeric(e.round), reviewRound: numeric(e.reviewRound), testFix: numeric(e.testFix),
      actions: (Array.isArray(e.actions) ? e.actions : []).filter((a) => timestamp(a?.time) && activityLabel(a.label)).slice(-8)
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
          item.status === 'blocked' ? (item.reviewGuard?.decision ? architectureReview : 'Work blocked') :
          item.status === 'human-review' ? 'Human review required before installation.' : undefined,
        activity: activityLabel(item.activity), lastActivity: date(item.lastActivity),
        reports: reports.map(({ text }) => ({ title: text })),
      };
    }),
  };
}
