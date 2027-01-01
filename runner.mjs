import { identified, newLocalRun } from './message-ids.mjs';
import { architectureReview, localInbox, localSave } from './inbox.mjs';
import { ClaimRefused } from './check.mjs';
import { client } from './local-queue.mjs';
import { settings, fingerprint } from './settings.mjs';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { options, help } from './options.mjs';
import { usageClient, readPower, selectModels, monitor } from './budget-monitor.mjs';
import { Github, check, web } from './github.mjs';
import { Workspace } from './workspace.mjs';
import { prepareReview, prepareRebase, queueRebase, withRebases, consumePin } from './resume-issue.mjs';
import { captureClaim, claimDigest, processIssue } from './workflow.mjs';
import { recordActivity, worker } from './worker.mjs';
import { names, prefix, eligibility, select } from './issue-selector.mjs';
import { checkpointKey, checkpointStatus, gate, protocol, resumeReport, unfinished } from './run-controls.mjs';
import {
  acquire,
  claimWriter,
  home,
  commands,
  lastRun,
  requestControl,
  persist,
  latest,
  summary,
  slack,
  slackChannel,
} from './reporter.mjs';
import { slackThreads } from './slack-threads.mjs';
import { postUpdate } from './slack-answers.mjs';
import { followProject } from './project-sync.mjs';

const root = settings.checkout;
const info = (msg) => console.log(new Date().toISOString(), msg);
const reason = (err) =>
  String(err.message)
    .replace(/https?:\/\/\S+@/g, '[redacted]@')
    .slice(0, 600);
async function queue(gh, n) {
  const issues = await gh.issues();
  const target = await gh.issue(n);
  const states = names(target).filter((l) => l.startsWith(prefix));
  check(
    states.length === 0 || (states.length === 1 && states[0] === prefix + 'needs-input'),
    'Inspect existing status and any branch or PR before requeueing',
  );
  const issue = {
    ...target,
    labels: [...target.labels.filter((l) => !l.name.startsWith(prefix)), { name: prefix + 'ready' }],
  };
  const why = eligibility(issue, new Map(issues.map((i) => [i.number, i])));
  check(!why, why);
  await gh.setState(n, 'ready', states.length ? 'needs-input' : null);
  info('Queued ' + (gh.localIssues ? 'local issue #' + n : web + '/issues/' + n));
}

export async function work(
  config,
  gh,
  workspace,
  control,
  usage,
  report,
  save,
  { processTask = processIssue, read = commands.read } = {},
) {
  // Recovery can land just after the final blocked checkpoint was saved.
  if (gh.localIssues && !unfinished(report) && report.items.some((item) => item.reviewGuard?.decision))
    return architectureReview;
  const models = selectModels(await usage.models());
  report.models = models;
  const budget = monitor(usage, config, control, report, save);
  const refused = (report.skipped ?? []).filter((row) => row.claimRefused);
  const attempted = new Set([...report.items, ...refused].map((i) => i.number));
  const boundary = gate(report, control, read);
  let pending = unfinished(report);
  try {
    const refresh = budget.refresh;
    const invoke = async (stage, data, cwd) => {
      const current = report.items.at(-1);
      try {
        return await worker(stage, data, {
          onSpawn(pid) {
            current.workerPid = pid;
            save();
          },
          models,
          signal: control.signal,
          minutes: config.stageMinutes,
          cwd,
          refresh,
          update: (label, files) => {
            const item = report.items.at(-1);
            item.activity = label;
            item.lastActivity = new Date().toISOString();
            save(files);
          },
        });
      } finally {
        delete current.workerPid;
        save();
      }
    };
    if (config.resumeIssue)
      check(
        config.maxIssues === 1 && report.items.length === 1 && report.items[0].number === config.resumeIssue,
        'Missing selected review',
      );
    while (pending || attempted.size < config.maxIssues) {
      if (!pending && boundary(true)) return 'Stopped after issue';
      await refresh(Boolean(config.resumeIssue && pending?.status === 'stopped'));
      let issue, item;
      let recovering = !!pending;
      if (pending) {
        item = pending;
        issue = await gh.issue(item.number);
        if (['claim', 'triage'].includes(item.checkpoint?.step ?? 'claim'))
          check(
            item.claim?.issue === claimDigest(issue) && item.claim.scope && item.claim.authorization,
            'Missing or changed claim. Inspect the saved run.',
          );
        item.status = 'running';
        delete item.reason;
        item.activity = null;
        pending = undefined;
      } else {
        const { ready, skipped } = select(withRebases(await gh.issues()), attempted, config.order);
        report.skipped = [...refused, ...skipped];
        if (!ready.length) return 'Queue exhausted';
        await refresh(true);
        if (boundary(true)) return 'Stopped after issue';
        issue = ready[0];
        attempted.add(issue.number);
        if (issue.rebasePin) {
          item = await prepareRebase(gh, workspace, issue.number, issue.rebasePin.head, issue.rebasePin);
          issue = await gh.issue(item.number);
          if (boundary(true)) return 'Stopped after issue';
          recovering = true;
        } else {
          let claim;
          try {
            claim = await captureClaim(gh, issue);
          } catch (error) {
            control.signal.throwIfAborted();
            if (!(error instanceof ClaimRefused)) throw error;
            const row = { number: issue.number, reason: error.message, claimRefused: true };
            refused.push(row);
            report.skipped.push(row);
            save();
            continue;
          }
          if (boundary(true)) return 'Stopped after issue';
          item = { number: issue.number, title: issue.title, status: 'running', stage: 'claim', claim };
        }
        report.items.push(item);
      }
      save([], { restoring: recovering });
      // The durable checkpoint now owns recovery, even if the process exits before Sol starts.
      if (item.stage === 'claim' && item.checkpoint?.prior?.rebased) consumePin(item.number, item.head);
      let verified = !recovering;
      try {
        await processTask(item, issue, {
          config,
          gh,
          workspace,
          worker: invoke,
          earlier: gh.localIssues ? report.items.slice(0, -1) : undefined,
          suspend: (error) => control.abort(error),
          refresh,
          save,
          boundary,
          onClaimPending() {
            verified = false;
          },
          onVerified() {
            verified = true;
          },
        });
      } catch (err) {
        item.reason ??= reason(control.signal.reason ?? err);
        if (!item.merge)
          item.status =
            control.signal.reason?.message === 'Paused at checkpoint'
              ? 'paused'
              : control.signal.aborted
                ? 'stopped'
                : 'blocked';
        if (!control.signal.aborted && !item.merge && verified) delete item.checkpoint;
        save();
        if (control.signal.aborted) throw control.signal.reason;
        if (item.merge || !verified) throw err;
        if (['running', 'review'].includes(item.label)) {
          if (!item.handoffs.at(-1)?.body.split('\n')[0].includes('[BLOCKED]')) {
            await gh.handoff(
              item,
              'Coordinator',
              'BLOCKED',
              (item.conflicts
                ? 'Main has merge conflicts. The PR branch was left unchanged. See the local report for files to resolve.'
                : 'Stopped during ' + item.stage + '. Inspect the local run report before resuming.') +
                (item.pr
                  ? ' [PR](' + item.prUrl + '), round ' + item.round + ', head ' + item.head + '.'
                  : ''),
            );
          }
          await gh.setState(item.number, 'blocked', item.label);
          item.label = 'blocked';
        }
      }
      report.recoveryInProgress = false;
      save();
      if (gh.localIssues && item.reviewGuard?.decision) return architectureReview;
      if (boundary(true)) return 'Stopped after issue';
    }
    return 'Issue limit reached';
  } finally {
    budget.close();
  }
}

export function reportSaver(report, checkpoint, onStage) {
  const stable = identified(report);
  const stage = (item) => item && '#' + item.number + ' ' + item.stage + ' ' + item.status;
  let last = stage(report?.items.at(-1));
  return function save(files = [], {
    completedChecks = false, restored = false, restoring = false, beginExecution = false,
  } = {}) {
    const item = report.items.at(-1);
    if (stable && item) item.attemptId ??= crypto.randomUUID();
    // Record the outcome as soon as checks complete. A main update clears
    // the verification evidence before saving the next stage.
    const prior = report.events?.at(-1);
    if (completedChecks && item?.ci && prior?.stage === 'local' && prior.status === 'running' &&
        prior.number === item.number && item.ci.head === item.head) {
      if (stable) {
        check(prior.attemptId === item.attemptId && prior.head === item.head, 'Check result has a different owner');
        prior.resultId ??= crypto.randomUUID();
      }
      prior.result =
        item.ci.state === 'passed'
          ? 'Local checks passed'
          : item.ci.failed === 'check:docs'
            ? 'Issue documentation failed'
            : item.ci.failed === 'test:ui'
              ? 'Playwright failed'
              : 'Project checks failed';
    }
    const message = stage(item);
    // Inserting the stopped draft restores its baseline. Work reports the
    // transition to running after the first durable checkpoint.
    if (restored || (stable && restoring)) last = message;
    // Re-entering an execution is a retry even when its stage and clock
    // match. Heartbeats and repeated saves only enrich the original event.
    const retry = stable && item && (prior?.attemptId !== item.attemptId ||
      (beginExecution && (prior.status !== 'running' || prior.executing || prior.head !== item.head)));
    let event;
    if (message && (last !== message || retry)) {
      last = message;
      event = {
        ...(stable && { attemptId: item.attemptId, messageId: crypto.randomUUID(), head: item.head }),
        time: new Date().toISOString(),
        number: item.number,
        stage: item.stage,
        status: item.status,
        round: item.round,
        reviewRound: item.reviewRound,
        testFix: item.testFix,
      };
      (report.events ??= []).push(event);
      if (!stable) onStage(message, event, item);
    }
    if (stable && beginExecution) report.events.at(-1).executing = true;
    if (!stable || (!report.finished && report.events?.at(-1)?.status === item?.status))
      recordActivity(report.events?.at(-1), item, files);
    if (stable) {
      checkpoint(event);
      if (event) onStage(message, event, item);
    } else checkpoint();
  };
}

export async function restoreReview({ gh, workspace, config, signal, report, save, read }) {
  const item = await prepareReview(gh, workspace, config.resumeIssue, config.resumeHead, read);
  signal.throwIfAborted();
  report.items.push(item);
  save([], { restored: true });
}

// The caller owns the writer lock until the first save and throughout the
// batch. Never derive the requested version from this second read.
export function checkLaunch(config, prior, read = commands.read, now = Date.now()) {
  const { mode } = config;
  check(!settings.selfDevelopment || mode !== 'recover', 'Self-development requires explicit Resume');
  const state = checkpointStatus(prior, false, read, now);
  if (mode === 'resume' || mode === 'recover') {
    check(checkpointKey(state) === config.expectedCheckpoint, 'Saved run changed. Refresh first.');
    const report = resumeReport(prior, state, mode === 'recover', now);
    delete report.failedRun;
    return report;
  }
  check(state.mode === 'idle', 'Resume the saved run first');
  check(mode === 'run' || mode === 'resume-issue', 'Invalid launch mode');
  check(!config.slack || (settings.delivery === 'direct' && settings.slack), 'Slack is unavailable');
  return {
    binding: fingerprint,
    ...(localInbox && newLocalRun()),
    protocol,
    session: crypto.randomUUID(),
    started: new Date(now).toISOString(),
    deadline: now + config.maxHours * 3600000,
    config,
    items: [],
    skipped: [],
  };
}

// Keep admission and the first atomic save separate from batch error handling.
// A failed launch must never finalize or overwrite the previous session.
export function beginLaunch(config, control, onStage) {
  let report;
  const release = acquire(control, () => report?.session);
  try {
    report = checkLaunch(config, lastRun());
    const checkpoint = localInbox ? localSave(report, persist) : () => persist(report);
    const save = reportSaver(report, checkpoint, onStage);
    save();
    return { report, save, release };
  } catch (error) {
    release();
    throw error;
  }
}

async function main(config) {
  if (config.mode === 'help') return console.log(help);
  if (config.mode === 'report') return console.log(summary(latest()));
  if (['stop', 'pause', 'after', 'continue'].includes(config.mode)) return requestControl(config.mode);
  check(process.platform === 'darwin', 'This local runner requires macOS');
  check(process.versions.node.split('.')[0] === '24', 'Use Node 24');
  const control = new AbortController();
  const { signal } = control;
  const gh = client(signal);
  if (gh.local)
    check(
      !config.slack && !config.resumeIssue && !config.rebaseIssue,
      'GitHub delivery required for Slack and PR recovery',
    );
  const workspace = new Workspace(root, signal);
  const live = ['run', 'resume', 'recover', 'resume-issue'].includes(config.mode);
  let usage, awake, timer, threads;
  const { report, save, release } = live
    ? beginLaunch(config, control, (message, event, item) => {
        info(message);
        threads?.enqueue(event, item);
      })
    : { release: () => {} };
  if (live) config = report.config;
  const halt = () => {
    if (report?.session) commands.write(report.session, 'stop');
    control.abort(Error('Stop requested'));
  };
  process.on('SIGINT', halt);
  process.on('SIGTERM', halt);
  try {
    if (live) {
      timer = setTimeout(
        () => control.abort(Error('Maximum runtime reached')),
        Math.max(1, report.deadline - Date.now()),
      );
      info(
        'Limits: ' +
          config.maxHours * 60 +
          ' min, battery ' +
          config.batteryPercent +
          '% when unplugged, weekly remaining ' +
          config.stopAtPercent +
          '%, new work above ' +
          config.startAbovePercent +
          '%, ' +
          config.maxIssues +
          ' issues, ' +
          config.maxRounds +
          ' rounds, ' +
          (gh.local ? 'local only' : config.autoMerge ? 'merge' : 'draft only') +
          ', Slack ' +
          (config.slack ? 'configured Slack channel' : 'off'),
      );
    }
    await gh.preflight();
    if (config.mode === 'init') {
      await gh.init();
      return info('Automation labels verified');
    }
    if (config.mode !== 'doctor' || !gh.local) await gh.requireLabels();
    if (config.mode === 'queue') {
      const unlock = gh.local ? claimWriter(home) : () => {};
      try {
        return await queue(gh, config.queue);
      } finally {
        unlock();
      }
    }
    if (config.mode === 'plan') {
      const plan = select(withRebases(await gh.issues()), new Set(), config.order);
      return console.log({
        ready: plan.ready.map((i) => '#' + i.number + ' ' + i.title),
        skipped: plan.skipped,
      });
    }
    await workspace.preflight();
    if (config.mode === 'queue-rebase') {
      const pin = await queueRebase(gh, workspace, config.rebaseIssue, config.rebaseHead);
      return info('Queued #' + pin.number + ' on existing PR #' + pin.pr + ' at ' + pin.head);
    }
    if (config.resumeIssue && !report.items.length) {
      info('Verifying stopped review for #' + config.resumeIssue);
      await restoreReview({ gh, workspace, config, signal, report, save });
    }
    usage = await usageClient(signal);
    usage.power = () => readPower(signal);
    if (config.slack) {
      await slack(slackChannel);
      if (live) report.slack = 'verified';
      if (live) {
        threads = slackThreads(postUpdate);
        const current = unfinished(report);
        if (current) threads.enqueue({ stage: 'claim', status: 'running', number: current.number }, current);
      }
    }
    if (config.mode === 'doctor') {
      info(
        (settings.localIssues
          ? 'Local issues and main verified. '
          : gh.local
            ? 'GitHub reads and remote verified. '
            : 'GitHub, labels and remote verified. ') + JSON.stringify(selectModels(await usage.models())),
      );
      const { battery, onAC } = await usage.power();
      const source = onAC ? 'AC power' : 'battery limit active';
      info(`Weekly remaining ${await usage.read()}%, battery ${battery}% (${source})`);
      if (config.slack) info('Automation Slack channel verified. No message sent.');
      return;
    }
    awake = spawn('/usr/bin/caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' });
    awake.on('error', (err) => control.abort(err));
    followProject('worker');
    report.stop = await work(config, gh, workspace, control, usage, report, save);
  } catch (err) {
    if (!live) throw err;
    report.stop = reason(signal.reason ?? err);
    if (localInbox) report.failedRun = true;
    if (signal.reason?.message !== 'Paused at checkpoint') process.exitCode = 1;
    if (unfinished(report) || signal.reason?.message === 'Paused at checkpoint') {
      report.suspended = signal.reason?.message === 'Paused at checkpoint' ? 'paused' : 'stopped';
      report.suspendedAt = Date.now();
      save();
    }
  } finally {
    clearTimeout(timer);
    usage?.close();
    awake?.kill();
    try {
      if (live) {
        if (threads && report.slack === 'verified') {
          if (!report.items.length) report.slack = 'No tasks attempted, no message sent';
          else
            try {
              const failed = await threads.flush();
              await slack(slackChannel, report);
              report.slack = failed
                ? 'Summary sent. Unconfirmed Slack updates: ' + failed + '. Check Activity for questions.'
                : 'Sent to configured Slack channel';
            } catch {
              report.slack =
                'Delivery unconfirmed. Check the runner .env and Automation channel before retrying.';
              process.exitCode = 1;
            }
        }
        if (!report.suspended) report.finished = new Date().toISOString();
        save();
        console.log(summary(report));
      }
    } finally {
      release();
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href)
  try {
    await main(options(process.argv.slice(2)));
  } catch (err) {
    console.error(reason(err));
    process.exitCode = 1;
  }
