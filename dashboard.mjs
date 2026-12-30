import { settings, owner, name, fingerprint } from './settings.mjs';
import { scopeSnapshot } from './workflow.mjs';
import {
  architectureReview, localInbox, localReport, inbox, historyReader, inboxPage, updateInbox, questionKey, prose, publicLabel, publicReport, publicIssues, handoffView,
} from './inbox.mjs';
import { claimWriter } from './reporter.mjs';
import { client } from './local-queue.mjs';
import { createServer } from 'node:http';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Github, check } from './github.mjs';
import {
  select,
  names,
  prefix,
  readiness,
  prerequisites,
  priority,
  relatedPull,
  dependencies,
} from './issue-selector.mjs';
import { usageClient, readPower, checkPower, selectModels } from './budget-monitor.mjs';
import { archivedReviews, stoppedReview, withRebases, consumePin } from './resume-issue.mjs';
import { controlStatus, protocol } from './run-controls.mjs';
import {
  running,
  requestControl,
  commands,
  lastRun,
  pausedAttempts,
  slack,
  slackChannel,
} from './reporter.mjs';
import { issueOrder, reconcileOrder } from './issue-order.mjs';
import { options } from './options.mjs';
import { watchAnswers } from './slack-answers.mjs';
import { syncPickups } from './slack-status.mjs';
import { followProject } from './project-sync.mjs';

const dir = import.meta.dirname;
const root = settings.checkout;
const entry = resolve(dir, 'runner.mjs');
export const port = settings.port;
const routes = new Map([
  ['/', ['public/index.html', 'text/html']],
  ['/style.css', ['public/style.css', 'text/css']],
  ['/issue-order.mjs', ['issue-order.mjs', 'text/javascript']],
  ['/app.js', ['public/app.js', 'text/javascript']],
  ['/icon.svg', ['public/icon.svg', 'image/svg+xml']],
]);

export function startArgs(data) {
  const args = [];
  for (const key of ['minutes', 'battery', 'reserve', 'rounds', 'issues']) {
    check(Number.isInteger(data[key]), 'Missing or invalid ' + key);
    args.push('--' + key, String(data[key]));
  }
  check(typeof data.autoMerge === 'boolean' && typeof data.slack === 'boolean', 'Check run settings');
  if (data.order !== undefined) args.push('--order', issueOrder(data.order));
  if (!data.autoMerge) args.push('--draft-only');
  if (data.slack) args.push('--slack');
  options(args);
  return args;
}

export function launchArgs(op, data, snapshot) {
  if (op === 'resume-issue') {
    const row = snapshot?.find((i) => i.number === data.number);
    check(
      row?.state === 'review' && row.resumeHead && row.resumeHead === data.head,
      'Stopped review changed. Refresh first.',
    );
    const args = [
      ...startArgs({ ...data, issues: 1, order: undefined }),
      '--resume-issue',
      row.number + '@' + row.resumeHead,
    ];
    options(args);
    return args;
  }
  check(
    snapshot?.some((i) => i.order >= 0),
    'Queue a ready issue before starting',
  );
  return startArgs({ ...data, order: reconcileOrder(snapshot, data.order) });
}

export function cached(ms, read) {
  let next = 0,
    pending,
    saved;
  const get = async () => {
    if (Date.now() < next) return saved;
    if (!pending) {
      const loading = read()
        .then((val) => {
          if (pending !== loading) return get();
          get.set(val);
          return val;
        })
        .catch(() => {
          if (pending !== loading) return get();
          get.set(null, 10000);
          return null;
        });
      pending = loading;
    }
    return pending;
  };
  get.set = (value, ttl = ms) => {
    pending = null;
    saved = value;
    next = Date.now() + ttl;
  };
  get.invalidate = () => get.set(null, 0);
  return get;
}

const statusOf = (i) =>
  names(i)
    .find((l) => l.startsWith(prefix))
    ?.slice(prefix.length);
const paused = (state) => state === 'needs-input' || state === 'blocked';

function queueInfo(i, byNumber, attempt, pulls) {
  const state = statusOf(i);
  if (state === 'blocked' && attempt?.reviewGuard?.decision)
    return { reason: architectureReview, canRequeue: false };
  if (state === 'review' && stoppedReview(attempt, i.number)) {
    return {
      pr: attempt.pr,
      resumeHead: attempt.head,
      reason: 'Stopped during review. Resume this PR alone with fresh local checks.',
    };
  }
  if (state && state !== 'ready' && !paused(state)) return {};
  const proposed =
    state === 'ready'
      ? i
      : {
          ...i,
          labels: [
            ...i.labels.filter((l) => !state || l.name !== prefix + state),
            { name: prefix + 'ready' },
          ],
        };
  const info = readiness(proposed, byNumber);
  if (i.rebasePin) info.pr = i.rebasePin.pr;
  if (info.waitFor) {
    const dep = byNumber.get(info.waitFor);
    info.dependency = dep.title;
    info.next = prerequisites(dep, byNumber).waitFor;
  }
  const newWaitingTask = !state && info.waitFor;
  if (!newWaitingTask && !paused(state)) return info;
  const pr = pulls.find((p) => relatedPull(i.number, p))?.number || attempt?.pr;
  if (pr) return { pr, reason: 'Resume the existing pull request to preserve its review history.' };
  if (!state) return info;
  const handoff = attempt?.handoffs?.at(-1);
  const reportUrl = handoff?.local ? undefined : handoff?.url;
  if (
    attempt === null || (state === 'blocked' && !attempt) ||
    (attempt && (attempt.stage !== 'triage' || attempt.status !== state || attempt.head))
  ) {
    return { reason: 'Check the previous run and branch before resuming manually.', reportUrl };
  }
  const lastBlock =
    state === 'blocked' && !info.reason && handoff?.body?.startsWith('[Automation][Astra][BLOCKED]')
      ? handoff.body
          .split('\n')
          .slice(1)
          .join(' ')
          .trim()
          .split(/(?<=\.)\s/)[0]
          .slice(0, 220)
      : undefined;
  return { ...info, lastBlock, reportUrl, canRequeue: !info.reason || !!info.waitFor };
}

// Keep every open edge, including multiple prerequisites and paused tasks.
// The eligibility check still owns malformed, missing and uncompleted dependencies.
function openDependencies(issue, byNumber) {
  const found = new Set();
  const pending = [issue];
  while (pending.length) {
    const task = pending.pop();
    let direct;
    try {
      direct = dependencies(task.body);
    } catch {
      continue;
    }
    for (const number of direct) {
      const dep = byNumber.get(number);
      if (!dep || dep.pull_request || dep.state !== 'open' || found.has(number)) continue;
      found.add(number);
      // A missing middle row must not hide an earlier queued prerequisite.
      pending.push(dep);
    }
  }
  return [...found];
}

export function issueView(issues, attempts = new Map()) {
  if (!issues) return null;
  const byNumber = new Map(issues.map((i) => [i.number, i]));
  const pulls = issues.filter((i) => i.pull_request && i.state === 'open');
  const order = select(issues).ready.map((i) => i.number);
  return issues
    .filter((i) => i.state === 'open' && !i.pull_request && (!settings.strict || /^Epic #\d+/.test(i.body)))
    .map((i) => ({
      number: i.number,
      title: i.title,
      created_at: i.created_at,
      labels: names(i).filter((l) => !l.startsWith(prefix)),
      priority: priority(i)[0]?.slice(0, 2),
      state: statusOf(i),
      requires: openDependencies(i, byNumber),
      ...queueInfo(i, byNumber, attempts.get(i.number), pulls),
      order: order.indexOf(i.number),
    }))
    .sort((a, b) => a.order - b.order || a.priority?.localeCompare(b.priority) || a.number - b.number);
}

function queueAttempts(gh, numbers) {
  if (!gh.local) return pausedAttempts(numbers);
  return pausedAttempts(numbers, gh.dir, false, localReport, (prior, item) => {
    const record = gh.record(item.number);
    if (record.state === 'needs-input' && record.question)
      return questionKey(item) === record.question ? item : prior;
    if (item.reviewGuard?.decision) return item;
    if (prior.reviewGuard?.decision) return prior;
    return (item.reviewGuard?.generation ?? 0) > (prior.reviewGuard?.generation ?? 0) ? item : prior;
  });
}

export async function editQueue(gh, inventory, op, data, readAttempts, answer) {
  const n = data.number;
  check(Number.isSafeInteger(n) && n > 0, 'Expected an issue number');
  check(op === 'queue' || op === 'remove', 'Unknown command');
  try {
    const retry = op === 'queue' && paused(data.from);
    const waiting = op === 'queue' && Number.isSafeInteger(data.waitFor) && data.waitFor > 0;
    if (retry || waiting) inventory.invalidate();
    const all = await inventory();
    check(
      all?.some((i) => i.number === n),
      'Issue unavailable',
    );
    const pulls = retry || waiting ? await gh.list('pulls?state=open') : [];
    const current = await gh.issue(n);
    check(current.state === 'open' && !current.pull_request, 'Issue unavailable');
    const pin = op === 'remove' && !gh.local && withRebases([current])[0].rebasePin;
    const expected = op === 'remove' ? (pin ? 'review' : 'ready') : retry ? data.from : undefined;
    check(
      statusOf(current) === expected &&
        names(current).filter((l) => l.startsWith(prefix)).length === (expected ? 1 : 0),
      'Queue status changed. Refresh and try again.',
    );
    let transition;
    if (op === 'queue') {
      const history = readAttempts ?? ((numbers) => queueAttempts(gh, numbers));
      const attempt = retry ? history([n]).get(n) : undefined;
      const info = queueInfo(current, new Map(all.map((i) => [i.number, i])), attempt, pulls);
      check(!retry || info.canRequeue, info.reason);
      check(!info.reason || (waiting && info.waitFor === data.waitFor), info.reason);
      check(info.waitFor === data.waitFor, 'Dependencies changed. Refresh and try again.');
      if (answer) {
        const prompt = handoffView(attempt, attempt?.handoffs?.at(-1))?.summary;
        check(gh.local && retry && expected === 'needs-input' && !info.reason &&
          attempt?.number === n && !attempt.checkpoint && !attempt.head &&
          questionKey(attempt) === answer.question && !!prompt &&
          typeof answer.answer === 'string' && !!answer.answer && prose(answer.answer) === answer.answer,
          'Invalid clarification');
        const scope = attempt.question.scope;
        transition = {
          reply: {
            number: n, binding: fingerprint, question: answer.question, scope,
            prompt, answer: answer.answer, time: new Date().toISOString(),
          },
          async verify(fresh) {
            check(fresh.state === 'open' && !fresh.pull_request &&
              (await scopeSnapshot(gh, fresh, attempt)).hash === scope,
              'Question scope changed');
          },
        };
      }
    }
    const updated = await gh.setState(
      n,
      op === 'queue' ? 'ready' : pin ? 'blocked' : null,
      expected ?? null,
      current,
      transition,
    );
    if (pin) consumePin(n, pin.head);
    const snapshot = all.map((i) => (i.number === n ? updated : i));
    inventory.set(snapshot, 15000);
    return snapshot;
  } catch (error) {
    inventory.invalidate();
    throw error;
  }
}

export async function answerQuestion(gh, inventory, data) {
  check(gh.local && Number.isSafeInteger(data.number) && data.number > 0 &&
    typeof data.question === 'string' && /^[a-f0-9]{64}$/.test(data.question), 'Invalid question');
  const unlock = claimWriter(gh.dir);
  try {
    const message = inbox(gh.dir).messages.find((m) =>
      m.number === data.number && m.question === data.question);
    check(message, 'Question changed');
    await editQueue(gh, inventory, 'queue', { number: data.number, from: 'needs-input' }, undefined, data);
  } finally {
    unlock();
  }
}

function localControl(report, live, read) {
  if (report === undefined) return controlStatus(undefined, live, read);
  const unavailable = { mode: 'unavailable' };
  if (typeof report?.finished === 'string' && Number.isFinite(Date.parse(report.finished)))
    return controlStatus(undefined, live, read);
  // Pre-checkpoint workers accept only a sessionless Stop via the runner lock.
  if (live && Array.isArray(report?.items) && report.finished === undefined &&
      report.protocol === undefined && report.session === undefined &&
      (report.binding === undefined || localReport(report))) return controlStatus(report, live, read);
  if (!localReport(report) || report.finished !== undefined || report.protocol !== protocol ||
      typeof report.session !== 'string' ||
      !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(report.session) ||
      !['paused', 'stopped', undefined].includes(report.suspended) ||
      !Number.isFinite(report.deadline) || report.deadline <= 0 ||
      (report.suspendedAt !== undefined && !Number.isSafeInteger(report.suspendedAt))) return unavailable;
  return controlStatus(report, live, read);
}

export function localDashboard({
  gh = client(), privateView = localInbox, readRun = lastRun, isRunning = running,
  usage = usageClient, power = readPower, readCommand = commands.read, sendCommand = requestControl,
} = {}) {
  const history = historyReader(gh.dir);
  function checkpoint() {
    try {
      return readRun();
    } catch (err) {
      if (err.code === 'ENOENT') return;
      // Keep a damaged local run distinct from a missing (idle) checkpoint.
      if (privateView && err instanceof SyntaxError) return null;
      throw err;
    }
  }
  let child,
    busy = false;
  const inventory = cached(45000, async () => {
    await gh.preflight();
    const issues = await gh.issues();
    // Reconcile manual queue changes and older pickup threads without delaying the dashboard.
    let items;
    try {
      items = checkpoint()?.items;
    } catch {}
    if (settings.slack && !gh.local)
      void syncPickups(issues, items).catch(() => console.warn('Could not refresh Slack pickup markers.'));
    return issues;
  });
  const repoLabels = cached(300000, async () => {
    const all = await gh.list('labels');
    return all.map((l) => l.name).filter((name) => !name.startsWith(prefix));
  });
  let previous, attempts;
  const view = (issues) => {
    if (issues && issues !== previous) {
      attempts = queueAttempts(
        gh,
        issues.filter((i) => i.state === 'open' && paused(statusOf(i))).map((i) => i.number),
      );
      // Local delivery has no PR reviews or queued rebase pins.
      if (!gh.local) {
        const reviews = issues
          .filter((i) => i.state === 'open' && statusOf(i) === 'review')
          .map((i) => i.number);
        for (const [n, item] of archivedReviews(reviews)) attempts.set(n, item);
      }
      previous = issues;
    }
    const rows = issueView(gh.local ? issues : issues && withRebases(issues), attempts);
    return privateView && rows ? publicIssues(rows) : rows;
  };
  const queue = async () => view(await inventory());
  queue.invalidate = inventory.invalidate;
  const account = cached(60000, async () => {
    const client = await usage();
    try {
      return { left: await client.read(), models: selectModels(await client.models()) };
    } finally {
      client.close();
    }
  });
  const mac = cached(15000, power);
  const active = () => Boolean(child) || isRunning();
  const controls = (report, live) => privateView
    ? localControl(report, live, readCommand) : controlStatus(report, live, readCommand);
  const status = () => controls(checkpoint(), active());
  function launch(args) {
    check(!active(), 'Another worker is active');
    child = spawn(process.execPath, [entry, ...args], { cwd: root, detached: true, stdio: 'ignore' });
    const exited = () => {
      child = null;
      queue.invalidate();
      account.invalidate();
    };
    child.once('exit', exited);
    child.once('error', exited);
    child.unref();
  }
  return {
    invalidateQueue: inventory.invalidate,
    recover() {
      if (!settings.selfDevelopment && !active() && status().auto) launch(['--recover']);
    },
    async status() {
      const [issues, usage, power, labels] = await Promise.all([queue(), account(), mac(), repoLabels()]);
      let report = checkpoint();
      const live = active();
      const control = controls(report, live);
      if (privateView && !localReport(report)) report = undefined;
      return {
        live,
        inbox: privateView ? inboxPage(history()) : undefined,
        control,
        labels: privateView ? labels?.filter(publicLabel) : labels,
        issues,
        battery: power?.battery ?? null,
        onAC: power?.onAC === true,
        usage,
        report: report && privateView ? publicReport(report) : report && {
          started: report.started,
          deadline: report.deadline,
          finished: report.finished,
          config: report.config,
          stop: report.stop,
          slack: report.slack,
          events: report.events,
          skipped: report.skipped,
          initialPercent: report.initialPercent,
          remainingPercent: report.remainingPercent,
          items: report.items.map(
            ({
              number,
              title,
              branch,
              head,
              status,
              stage,
              round,
              pr,
              reason,
              merge,
              activity,
              lastActivity,
              checkpoint,
              handoffs,
            }) => ({
              number,
              title,
              branch,
              head,
              status,
              stage,
              round,
              pr,
              reason,
              merge,
              activity,
              lastActivity,
              checkpoint: checkpoint?.step,
              reports: handoffs?.map((h) =>
                h.local ? { title: 'Private handoff' } : { title: h.body.split('\n')[0], url: h.url },
              ),
            }),
          ),
        },
      };
    },
    async action(op, data) {
      if (['history', 'read', 'alerts', 'answer'].includes(op)) {
        check(privateView && gh.local, 'Local inbox unavailable');
        if (op === 'history') {
          check(typeof data.before === 'string' && /^[a-f0-9]{64}$/.test(data.before), 'Invalid cursor');
          return { inbox: inboxPage(history(data.version), data.before) };
        }
        if (op !== 'answer') return updateInbox(op, data, gh.dir, history);
        check(!busy && !active() && status().mode === 'idle', 'Run in progress');
        busy = true;
        try {
          await answerQuestion(gh, inventory, data);
        } finally {
          inventory.invalidate();
          busy = false;
        }
        return;
      }
      if (['stop', 'pause', 'continue', 'after'].includes(op)) {
        check(op === 'stop' || data.id, 'Missing run identifier');
        if (privateView) {
          const { mode } = status();
          check(mode !== 'unavailable', 'Inspect the saved run');
          if (mode === 'legacy') check(op === 'stop' && !data.id, 'Only Stop is available for this worker');
        }
        sendCommand(op, data.id);
        return;
      }
      if (op === 'refresh') {
        mac.invalidate();
        queue.invalidate();
        repoLabels.invalidate();
        return;
      }
      check(!busy && !active(), 'A run or update is already active');
      busy = true;
      try {
        if (op === 'resume') {
          const state = status();
          check(
            state.id && state.id === data.id && ['stopped', 'interrupted', 'paused'].includes(state.mode),
            'Saved run changed. Refresh first.',
          );
          launch(['--resume']);
          return;
        }
        if (op === 'start' || op === 'resume-issue') {
          check(status().mode === 'idle', 'Resume the saved run first');
          const snapshot = await queue();
          const args = launchArgs(op, data, snapshot);
          const usage = await account();
          check(
            usage?.left > Math.min(99, data.reserve + 5),
            'Insufficient weekly allowance or usage unavailable',
          );
          mac.invalidate();
          checkPower(await mac(), data.battery);
          if (data.slack) check(!gh.local && settings.slack, 'Configure Slack first');
          if (data.slack) await slack(slackChannel);
          check(!gh.local || op === 'start', 'PR resumption requires direct delivery');
          launch(args);
          return;
        }
        const unlock = gh.local ? claimWriter(gh.dir) : () => {};
        try {
          return { issues: view(await editQueue(gh, inventory, op, data)) };
        } finally {
          unlock();
        }
      } finally {
        busy = false;
      }
    },
  };
}

export function serverFor(adapter, listenPort = port) {
  return createServer(async (req, res) => {
    const host = req.headers.host;
    const bound = listenPort || req.socket.localPort;
    const send = (code, data, type = 'application/json') => {
      res.writeHead(code, {
        'Content-Type': type + '; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
      });
      res.end(type === 'application/json' ? JSON.stringify(data) : data);
    };
    if (
      !['127.0.0.1:' + bound, 'localhost:' + bound].includes(host) ||
      (req.headers.origin && req.headers.origin !== 'http://' + host) ||
      ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])
    )
      return send(403, { error: 'Local only' });
    try {
      if (req.method === 'GET' && routes.has(req.url)) {
        const [path, type] = routes.get(req.url);
        if (req.url === '/') {
          const local = settings.delivery === 'local';
          const bindings = {
            binding: fingerprint,
            final: local ? 'Handoff' : 'Merge',
            destination: local ? 'Local' : 'GitHub',
            repo: settings.repo,
            owner,
            name,
            mode: settings.delivery,
            localIssues: String(!!settings.localIssues),
            merge: String(!local && settings.merge),
            slack: !local && settings.slack ? '#' + settings.slack.name : 'Disabled',
            policy: settings.selfDevelopment
              ? 'Local self-development. Every revision requires human review before installation.'
              : local
                ? 'Local only. Work stays on a local branch for review.'
                : settings.merge
                  ? 'Requires Astra approval and passing checks.'
                  : 'Draft PRs only. Merging disabled by profile.',
            queue: settings.localIssues
              ? 'This profile reads local issue files only.'
              : local
                ? 'The queue is private to this checkout. GitHub is read-only.'
                : 'Queue adds automation:ready on GitHub.',
          };
          return send(
            200,
            readFileSync(resolve(dir, path), 'utf8').replace(/{{(\w+)}}/g, (_, k) => bindings[k]),
            type,
          );
        }
        return send(200, readFileSync(resolve(dir, path)), type);
      }
      if (req.headers['x-automation'] !== 'dashboard' || req.headers['x-profile'] !== fingerprint)
        return send(403, { error: 'Dashboard only' });
      if (req.method === 'GET' && req.url === '/api/status')
        return send(200, { ...(await adapter.status()), manualOrder: true });
      if (
        req.method === 'POST' &&
        /^\/api\/(start|stop|pause|after|continue|resume|resume-issue|queue|remove|refresh|history|read|alerts|answer)$/.test(req.url) &&
        req.headers.origin === 'http://' + host &&
        req.headers['content-type'] === 'application/json'
      ) {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
          check(body.length <= 2048, 'Request too large');
        }
        const result = await adapter.action(req.url.slice(5), JSON.parse(body));
        return send(200, { ok: true, ...result });
      }
      send(404, { error: 'Not found' });
    } catch (error) {
      if (localInbox || ['/api/history', '/api/read', '/api/alerts', '/api/answer'].includes(req.url))
        return send(400, { error: 'Could not confirm this change. Refresh and check the queue, scope and plain text.' });
      const msg = error.message;
      send(400, {
        error: /^(node|gh|git|codex|\/)/.test(msg)
          ? 'Command failed. Refresh and check the local runner report.'
          : msg.slice(0, 170),
      });
    }
  });
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dashboard = localDashboard();
  const server = serverFor(dashboard);
  server.listen(port, '127.0.0.1', () => {
    console.log(settings.repo + ' · ' + settings.delivery + ' · http://127.0.0.1:' + port);
    followProject('dashboard');
    try {
      dashboard.recover();
    } catch {
      console.warn('Check the saved run before resuming.');
    }
    if (settings.slack && settings.delivery === 'direct')
      server.once('close', watchAnswers({ onChange: dashboard.invalidateQueue }));
  });
}
