import { randomUUID } from 'node:crypto';
import { check } from './github.mjs';

export const validId = (value) => typeof value === 'string' &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);

export const newLocalRun = () => ({ messageVersion: 1, runId: randomUUID() });

// Never upgrade an old report on read or resume. A partial or unknown format
// cannot fall back to position-based receipts.
export function identified(report) {
  if (report.messageVersion === undefined && report.runId === undefined) return false;
  check(report.messageVersion === 1 && validId(report.runId), 'Invalid local message identity');
  return true;
}

export const archivePattern = /^\d{4}-\d\d-\d\dT[\d.-]+Z(?:\.[a-f0-9-]{36})?\.json$/;
export function archiveName(report) {
  const suffix = identified(report) ? '.' + report.runId : '';
  const name = report.started.replaceAll(':', '-') + suffix + '.json';
  check(archivePattern.test(name), 'Invalid local report name');
  return name;
}

// A pause can arrive in two writes, first the item and then the batch.
// Link by the original event ID even when earlier events are restored later.
export function checkpointMessages(report, event) {
  const item = report.items.at(-1);
  if (event?.alertConsumed) event = undefined;
  if (event && ['needs-input', 'blocked', 'stopped'].includes(event.status)) event.alertConsumed = true;
  if (event && ['paused', 'stopped', 'blocked'].includes(event.status)) {
    event.interruption = report.session;
    report.lastInterruption = { session: report.session, messageId: event.messageId,
      status: event.status, attemptId: event.attemptId };
  }
  const previous = report.lastInterruption;
  // An earlier block in this batch cannot stand in for a later failure.
  const sameInterruption = previous && previous.session === report.session &&
    previous.attemptId === item?.attemptId && previous.messageId === report.events?.at(-1)?.messageId;
  const alerts = [];
  if (event?.status === 'needs-input') alerts.push('Clarification requested');
  if (['stopped', 'blocked'].includes(event?.status)) alerts.push('Work stopped');
  if (report.suspended) {
    const interruptions = report.interruptions ??= [];
    if (!interruptions.some((record) => record.session === report.session)) {
      const linked = sameInterruption && previous.status === report.suspended;
      interruptions.push({
        session: report.session, mode: report.suspended,
        time: new Date(report.suspendedAt).toISOString(),
        number: item?.number, attemptId: item?.attemptId,
        messageId: linked ? previous.messageId : randomUUID(),
      });
      if (!linked && report.suspended === 'stopped') alerts.push('Work stopped');
    }
  }
  if (report.finished && !report.summaryId) {
    report.summaryId = randomUUID();
    if (!(report.failedRun && sameInterruption && previous.status === 'stopped'))
      alerts.push(report.failedRun ? 'Run stopped' : 'Batch complete');
  }
  return alerts;
}
