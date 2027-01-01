import { compareIssues, defaultOrder, issueOrder, queueLayout, reconcileOrder } from '/issue-order.mjs';
const icons = {
  question: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M9 9a3 3 0 1 1 5 2l-2 2v1M12 17v.2',
  blocked: 'M12 3L2 21h20zM12 9v5M12 17v.2',
  approved: 'M12 2l8 3v6c0 5-3 8-8 11-5-3-8-6-8-11V5zM8 11l3 3 5-6',
  receipt: 'M4 12l5 5L20 6',
  stack: 'M3 6h18v4H3zM3 14h18v4H3z',
  bolt: 'M14 2L4 14h7l-1 8 10-13h-7z',
  terminal: 'M4 6l6 6-6 6m9 0h7',
  external: 'M7 17L17 7M7 7H17V17',
  refresh: 'M20 11a8 8 0 1 0-2 6M20 4v7h-7',
  search: 'M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 1 1 13 0M15.5 15.5L21 21',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  test: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M8 12l3 3 5-6',
  review: 'M4 3h16v14h-9l-5 4v-4H4zM8 8h8M8 12h5',
  merge:
    'M5 7a2 2 0 1 0 0-4 2 2 0 0 0 0 4v10a2 2 0 1 0 0 4 2 2 0 0 0 0-4M6 7C8 12 15 8 18 15v2a2 2 0 1 0 0 4 2 2 0 0 0 0-4',
  meter: 'M3 18a10 10 0 1 1 18 0H3M12 14l5-6',
  battery: 'M2 6h17v12H2zM22 10v4M6 10v4M10 10v4M14 10v4',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0M12 7v5l3 2',
  plus: 'M12 5v14M5 12h14',
  sliders: 'M3 6h4m4 0h10M7 4h4v4H7zM3 17h10m4 0h4M13 15h4v4h-4z',
  play: 'M6 4l13 8-13 8z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  finish: 'M5 21V4h14l-4 5 4 5H5',
  stop: 'M5 5h14v14H5z',
  close: 'M5 5l14 14M19 5L5 19',
};
function drawIcon(icon, name) {
  icon.innerHTML =
    '<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' +
    icons[name] +
    '"/></svg>';
}
for (const icon of document.querySelectorAll('i')) drawIcon(icon, icon.dataset.icon);
function mailIcon(name) {
  const icon = el('i');
  drawIcon(icon, name);
  return icon;
}
const $ = (id) => document.getElementById(id);
const keys = {
  minutes: 'minutes',
  issues: 'issues',
  rounds: 'rounds',
  reserve: 'reserve',
  battery: 'batteryLimit',
  slack: 'slack',
  autoMerge: 'autoMerge',
};
const cfg = () =>
  Object.fromEntries(
    Object.entries(keys).map(([key, id]) => [
      key,
      $(id).type === 'checkbox' ? $(id).checked : Number($(id).value),
    ]),
  );
const stages = {
  claim: [0, 'Checking the queue', 'git'],
  triage: [0, 'Astra is checking scope', 'astra'],
  implement: [1, 'Sol is implementing', 'sol'],
  fix: [1, 'Sol is fixing review findings', 'sol'],
  update: [1, 'Updating the PR from main', 'git'],
  recheck: [1, 'Sol is verifying the update from main', 'sol'],
  CI: [2, 'GitHub checks are running', 'checks'],
  local: [2, 'Running local tests', 'checks'],
  review: [3, 'Astra is reviewing', 'astra'],
  merge: [4, 'Verifying and merging', 'git'],
};
const repo = 'https://github.com/' + document.body.dataset.repo + '/';
const localIssues = document.body.dataset.localIssues === 'true';
const viewing = document.body.dataset.offline === 'true';
if (localIssues) {
  document.querySelector('a.repo').removeAttribute('href');
  $('reserve').min = '30';
}
const storageKey = (key) => document.body.dataset.repo + ':' + document.body.dataset.mode + ':' + key;
let data = {},
  tab = viewing ? 'inbox' : 'queue',
  inboxVisit = 0,
  reloadRequired = false,
  revision = 0,
  busy = false,
  lastList = '',
  timer,
  connected = false;
const button = (label, fn) => {
  const b = el('button', label);
  b.type = 'button';
  b.onclick = fn;
  return b;
};
function el(tag, text, cls) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text) node.textContent = text;
  return node;
}
function link(label, url) {
  const a = el('a', label);
  if (!viewing && !localIssues && url.startsWith(repo)) {
    a.href = url;
    a.target = '_blank';
    a.rel = 'noreferrer';
  }
  return a;
}
function alertUser(msg) {
  $('message').hidden = !msg;
  $('message').textContent = msg;
}
class ConnectionLost extends Error {}
class ViewerChanged extends Error {}

async function api(path, body) {
  const headers = { 'X-Automation': 'dashboard', 'X-Profile': document.body.dataset.binding };
  headers['X-View'] = viewing ? 'offline' : 'connected';
  const req = { headers, signal: AbortSignal.timeout(125000) };
  if (body) {
    headers['Content-Type'] = 'application/json';
    req.method = 'POST';
    req.body = JSON.stringify(body);
  }
  let res, text;
  try {
    res = await fetch('/api/' + path, req);
    text = await res.text();
  } catch (error) {
    throw new ConnectionLost(error.message);
  }
  if (viewing && res.status === 403) throw new ViewerChanged();
  const json = JSON.parse(text);
  if (!res.ok) {
    const error = Error(json.error || 'Request failed');
    if (viewing && path === 'history' && res.status === 400) error.code = json.code;
    throw error;
  }
  return json;
}
// Serialize writes. Keep the picker and settings responsive while GitHub verifies each change.
const edits = new Map();
const queueErrors = new Map();
let writes = Promise.resolve();
function displayIssues() {
  const active = activeItem();
  const rows = data.issues?.map((i) => {
    if (active?.number === i.number) return { ...i, state: 'running', order: -1 };
    const edit = edits.get(i.number);
    return !edit
      ? i
      : {
          ...i,
          state: edit === 'queue' ? 'ready' : undefined,
          order: edit === 'queue' && !i.reason ? Number.MAX_SAFE_INTEGER : -1,
        };
  });
  const ranked = (rows || []).filter((i) => i.order >= 0).sort(compareIssues(activeOrder()));
  const order = new Map(ranked.map((i, index) => [i.number, index]));
  return rows?.map((i) => (order.has(i.number) ? { ...i, order: order.get(i.number) } : i));
}
function queueEdit(path, body) {
  const { number } = body;
  if (edits.has(number) || busy || data.live) return;
  revision++;
  queueErrors.delete(number);
  edits.set(number, path);
  switchTab('queue');
  alertUser('');
  render();
  writes = writes.then(async () => {
    let failure;
    try {
      const result = await api(path, body);
      if (!Array.isArray(result.issues)) throw Error('Missing updated queue');
      data.issues = result.issues;
    } catch (error) {
      failure = error;
      queueErrors.set(number, error.message);
      alertUser('Could not confirm #' + number + '. ' + error.message);
    } finally {
      edits.delete(number);
      revision++;
      render();
      if (!edits.size) {
        clearTimeout(timer);
        timer = setTimeout(load, failure ? 0 : 2500);
      }
    }
  });
}
async function action(path, body = {}) {
  if (reloadRequired || (viewing && !['alerts', 'read'].includes(path))) return;
  if (busy) return;
  if (path === 'queue' || path === 'remove') return queueEdit(path, body);
  if (edits.size && path !== 'stop') return;
  const reading = path === 'read' && $('messages').contains(document.activeElement);
  const visit = inboxVisit;
  revision++;
  busy = true;
  if (path === 'alerts') pendingAlerts = body.enabled;
  alertUser('');
  controls();
  list();
  try {
    const result = await api(path, body);
    if (path === 'read' && body.prepare) {
      // A modal under a hidden Inbox would make the entire dashboard inert.
      if (visit !== inboxVisit || $('mail').hidden) return;
      const { selection, count } = result;
      if (!selection || count !== body.count) throw Error('Refresh Inbox and select again.');
      $('readTitle').textContent = 'Mark ' + count + ' unread ' + (count === 1 ? 'message' : 'messages') + ' read?';
      $('commitReads').onclick = () => {
        $('confirmReads').close();
        action('read', { selection, count });
      };
      $('confirmReads').showModal();
    }
    if (path === 'alerts' && data.inbox) data.inbox.alerts = body.enabled;
    if (path === 'answer') {
      replyDrafts.delete(body.question);
      if ($('reply').dataset.key === body.question) $('answer').value = '';
    }
    if (path === 'start' || path === 'resume' || path === 'resume-issue') switchTab('log');
  } catch (err) {
    if (err instanceof ViewerChanged) return requireReload();
    alertUser(path === 'read' ? 'Read update unconfirmed. Refresh and check the remaining unread count.' : err.message);
  } finally {
    pendingAlerts = undefined;
    busy = false;
    controls();
    list();
    await load();
    if (visit === inboxVisit && document.activeElement === document.body && tab === 'inbox') {
      if (reading) $('threadTitle').focus();
      else if (path === 'read' && !body.ids && !$('confirmReads').open) focusReadControl();
    }
  }
}
function queueCounts(issues) {
  const queued = issues?.filter((i) => i.state === 'ready') ?? [];
  const ready = queued.filter((i) => i.order >= 0).length;
  const waiting = queued.length - ready;
  return { total: queued.length, ready, waiting, breakdown: ready + ' ready · ' + waiting + ' waiting' };
}
const canResume = () => !data.live && ['paused', 'stopped', 'interrupted'].includes(data.control?.mode);
function runControls() {
  const { live, control: c } = data;
  const mode = c?.mode ?? (live ? 'legacy' : 'idle');
  const pending = ['pausing', 'draining'].includes(mode);
  const show = {
    start: !live && !canResume(),
    resume: canResume(),
    stop: live,
    pause: live && mode === 'running',
    after: live && mode === 'running',
    continue: live && pending,
  };
  for (const [id, visible] of Object.entries(show)) {
    $(id).hidden = !visible;
    $(id).disabled = !connected || busy || mode === 'stopping' || mode === 'unavailable';
  }
  const issue = c?.number ? ' #' + c.number : '';
  const notice =
    {
      pausing: 'Pause requested. The current stage will finish before the worker saves and exits.',
      draining: 'Stopping after this issue. Review and merge settings still apply. No next issue will start.',
      stopping: 'Stopping now. Waiting for local processes to exit.',
      unavailable: 'Inspect the saved run before using run controls.',
      legacy:
        'This worker or dashboard predates checkpoints. Restart the dashboard after this batch to use the new controls.',
      paused: 'Paused at a checkpoint.',
      stopped: 'Stopped. Unfinished work is preserved.',
      interrupted: 'The previous run was interrupted.',
    }[mode] || '';
  const renewal = c?.remaining === 0 ? ' Resume starts a fresh time allowance.' : '';
  $('runNotice').hidden = !notice;
  $('runNotice').textContent =
    notice +
    (canResume()
      ? ' Resume' +
        issue +
        ' with the saved settings.' +
        renewal +
        (c.after ? ' Stop after issue is still on.' : '')
      : '');
}
function controls() {
  if (viewing) return;
  const { live, battery, usage } = data;
  const issues = displayIssues();
  const limits = cfg(),
    above = Math.min(99, limits.reserve + 5);
  const { total, ready, waiting, breakdown } = queueCounts(issues);
  const left = live ? (data.report?.remainingPercent ?? usage?.left) : usage?.left;
  $('count').textContent = total;
  $('count').title = breakdown;
  $('slackSetup').hidden = !limits.slack;
  $('buffer').textContent = 'New work starts above ' + above + '% remaining. Usage can lag during a task.';
  runControls();
  $('add').disabled = busy || live || !issues || !connected;
  $('refresh').classList.toggle('busy', busy);
  $('refresh').disabled = busy || edits.size > 0;
  $('saving').hidden = !edits.size;
  $('saving').textContent = Array.from(
    edits,
    ([n, op]) => (op === 'queue' ? 'Adding' : 'Removing') + ' #' + n + '…',
  ).join(' ');
  $('reset').disabled = busy || live || canResume();
  document.querySelector('fieldset').disabled = !!live || busy || canResume();
  const hint = !connected
    ? 'Waiting for the local service.'
    : edits.size
      ? 'Saving the queue…'
      : busy
        ? 'Updating…'
        : live
          ? 'Running with locked settings.'
          : !issues
            ? 'GitHub unavailable. Refresh to retry.'
            : !ready
              ? waiting
                ? 'No issues ready. Check the waiting issues in the queue.'
                : issues.some((i) => i.resumeHead)
                  ? 'Use Resume on a stopped issue to run it alone.'
                  : 'Add an issue to start a run.'
              : !Number.isFinite(left) || !Number.isFinite(battery)
                ? 'Usage or battery unavailable.'
                : left <= above
                  ? 'Weekly allowance below the start threshold.'
                  : data.onAC !== true && battery <= limits.battery
                    ? 'Battery at the stop threshold.'
                    : '';
  $('start').title = hint;
  $('hint').textContent =
    (canResume() && 'Resume uses the saved settings and queue order.') ||
    hint ||
    [
      breakdown,
      'Max ' + limits.issues,
      document.body.dataset.mode === 'local'
        ? 'Local only'
        : limits.autoMerge
          ? 'Auto-merge on'
          : 'Drafts only',
    ]
      .filter(Boolean)
      .join(' · ');
  $('start').disabled = !!hint || canResume() || data.control?.mode === 'unavailable';
}
function setForm(values) {
  for (const [key, id] of Object.entries(keys))
    if (values[key] !== undefined) {
      if ($(id).type === 'checkbox') $(id).checked = values[key];
      else $(id).value = values[key];
    }
}
const pipeline = document.querySelector('.pipeline');
const duration = (seconds, short = false) => {
  const value = Math.max(0, Math.floor(seconds));
  const parts = [Math.floor(value / 3600), Math.floor(value / 60) % 60, value % 60];
  return parts
    .slice(short && !parts[0] ? 1 : 0)
    .map((x) => String(x).padStart(2, '0'))
    .join(':');
};
const stamp = (time) => new Date(time).toLocaleTimeString('en-GB', { hour12: false });
let snapshotAt = Date.now(),
  focusKey = '';
let feedKey = '',
  observed = [],
  lastFeed = '';
function liveWork(item, event, now, last) {
  $('liveWork').hidden = !item;
  if (!item) return;
  const key = [data.report.started, item.number, item.stage, item.round].join('/');
  if (key !== feedKey) {
    feedKey = key;
    observed = [];
  }
  const actor =
    { astra: 'Astra', sol: 'Sol', checks: 'Local checks', git: 'GitHub' }[stages[item.stage]?.[2]] ||
    'Runner';
  const age = (time) => Math.max(0, Math.floor((now - Date.parse(time)) / 1000));
  const since = (time) =>
    age(time) < 2 ? 'just now' : age(time) < 60 ? age(time) + 's ago' : duration(age(time), true) + ' ago';
  const quiet = last && age(last) >= 120;
  const stale = event?.heartbeat && age(event.heartbeat) >= 90;
  const health = !connected
    ? 'Offline'
    : stale
      ? 'Heartbeat overdue'
      : quiet
        ? 'Quiet for 2+ min'
        : 'Recent activity';
  if ($('workHealth').textContent !== health) $('workHealth').textContent = health;
  $('workHealth').classList.toggle('quiet', !!(quiet || stale || !connected));
  $('workTitle').textContent = actor + ' · recent actions';
  $('workTiming').textContent = !connected
    ? 'Showing the last snapshot.'
    : [
        last ? 'Last action ' + since(last) : 'Waiting for first action',
        event?.heartbeat
          ? 'Runner heartbeat ' + since(event.heartbeat)
          : 'Dashboard updated ' + since(snapshotAt),
      ].join(' · ');
  // Older runners send only the last action, so collect observed changes while the tab is open.
  if (last && item.activity && observed.at(-1)?.time !== last) {
    observed.push({ time: last, label: item.activity });
    if (observed.length > 5) observed.shift();
  }
  const actions = event?.actions?.length ? event.actions : observed;
  const stampKey = key + JSON.stringify(actions);
  if (lastFeed === stampKey) return;
  lastFeed = stampKey;
  const rows = [];
  for (const a of [...actions].reverse()) {
    const row = el('li');
    row.append(el('time', stamp(a.time)), el('span', a.label));
    if (a.files?.length) row.append(el('code', a.files.join(' · ')));
    rows.push(row);
    if (rows.length === 4) break;
  }
  $('workFeed').replaceChildren(...rows);
}
function activeItem() {
  const item = data.report?.items?.at(-1);
  return data.live && !data.report?.finished && item?.status === 'running' ? item : null;
}
function meter(id, value, total, limit) {
  const bar = $(id + 'bar');
  const valid = Number.isFinite(value) && total > 0;
  bar.value = valid ? Math.max(0, Math.min(100, (100 * value) / total)) : 0;
  bar.classList.toggle('low', valid && value <= limit);
  bar.parentElement.classList.toggle('unknown', !valid);
  if (Number.isFinite(limit))
    bar.parentElement.style.setProperty('--limit', Math.min(100, Math.max(0, limit)) + '%');
  else bar.parentElement.style.removeProperty('--limit');
}
function tick() {
  const { live, report: r } = data,
    item = activeItem(),
    limits = cfg();
  const now = connected ? Date.now() : snapshotAt;
  const seconds =
    r?.deadline && (live || canResume() || r.finished)
      ? Math.max(
          0,
          r.config.maxHours * 3600 -
            (canResume()
              ? data.control.remaining
              : r.deadline - (r.finished ? Date.parse(r.finished) : now)) /
              1000,
        )
      : r?.started && (r.finished || live)
        ? Math.max(0, ((r.finished ? Date.parse(r.finished) : now) - Date.parse(r.started)) / 1000)
        : 0;
  const cap = r?.config?.maxHours * 3600 || limits.minutes * 60;
  const max = r?.config?.maxIssues ?? limits.issues;
  const attempted = r?.items?.length ?? 0;
  $('time').textContent = r && !live && !r.finished && !canResume() ? '—' : duration(seconds);
  $('maxtime').textContent = (live ? 'Limit ' : r ? 'Last run · limit ' : 'Limit ') + duration(cap);
  $('attempts').textContent = attempted + ' / ' + max;
  $('maxattempts').textContent = r
    ? r.items.filter((i) =>
        document.body.dataset.mode === 'local'
          ? ['reviewed', 'human-review'].includes(i.status)
          : i.status === 'merged',
      ).length +
      (document.body.dataset.mode === 'local' ? ' reviewed · ' : ' merged · ') +
      r.items.filter((i) => i.status === 'blocked').length +
      ' blocked'
    : 'Per run';
  meter('time', seconds, cap);
  meter('attempt', attempted, max);
  const events = item ? (r.events || []).filter((e) => e.number === item.number) : [];
  const times = [];
  for (let j = 0; j < events.length; j++) {
    const e = events[j],
      index = stages[e.stage]?.[0];
    if (index == null || e.status !== 'running' || (e.round && item.round && e.round !== item.round))
      continue;
    const end = events[j + 1] ? Date.parse(events[j + 1].time) : now;
    times[index] = (times[index] || 0) + Math.max(0, (end - Date.parse(e.time)) / 1000);
  }
  for (const [i, node] of [...$('stages').querySelectorAll('time')].entries())
    node.textContent = Number.isFinite(times[i]) ? duration(times[i], true) : '--:--';
  const last = item?.activity && item.lastActivity ? item.lastActivity : events.at(-1)?.time;
  liveWork(item, events.at(-1), now, last);
  const ago = last ? Math.max(0, Math.floor((now - Date.parse(last)) / 1000)) : 0;
  $('last').textContent =
    last && connected ? (ago < 2 ? 'just now' : ago < 60 ? ago + 's ago' : duration(ago, true) + ' ago') : '';
  $('last').title = last ? stamp(last) : '';
}
function render() {
  for (const id of ['autoMerge', 'slack']) {
    const enabled =
      id === 'autoMerge'
        ? document.body.dataset.merge === 'true'
        : document.body.dataset.slack !== 'Disabled';
    $(id).disabled = !enabled;
    if (!enabled) $(id).checked = false;
  }
  const { live, usage, battery, report: r } = data;
  // Repair stale rankings only after confirmed inventory changes.
  if (!live && data.issues && !edits.size && queueOrder.includes(':')) {
    const order = reconcileOrder(data.issues, queueOrder);
    if (order !== queueOrder) {
      queueOrder = order;
      try {
        localStorage.setItem(storageKey('order'), order);
      } catch {}
    }
  }
  const current = activeItem();
  const issues = displayIssues();
  const next = issues?.filter((i) => i.order >= 0).sort((a, b) => a.order - b.order)[0];
  const verifying = live && r?.config?.resumeIssue && !r.items.length ? r.config.resumeIssue : null;
  const [step, activity, agent] = stages[current?.stage] || [-1, 'Preparing the next step', 'idle'];
  const lastRun = !live && r?.started;
  const stateTitle = {
    paused: 'Paused',
    interrupted: 'Interrupted',
    stopped: 'Stopped',
    pausing: 'Pausing',
    draining: 'Finishing issue',
    stopping: 'Stopping',
  }[data.control?.mode];
  const label = !connected
    ? 'Offline'
    : stateTitle || (live ? 'Running' : next ? 'Ready' : lastRun ? 'Idle' : 'Standby');
  const focus =
    current || (canResume() ? r?.items?.find((i) => i.number === data.control.number) : !live && next);
  const checks =
    current &&
    r.events?.findLast(
      (e) =>
        e.number === current.number &&
        e.stage === 'local' &&
        e.round === current.round &&
        e.status === 'running',
    );
  const newKey = JSON.stringify([
    label,
    verifying,
    focus?.number,
    focus?.title,
    current?.stage,
    current?.pr,
    current?.round,
    checks?.result,
    r?.stop,
  ]);
  if (newKey !== focusKey) {
    focusKey = newKey;
    $('state').textContent = label;
    $('state').classList.toggle('live', connected && !!live);
    pipeline.dataset.agent = agent;
    pipeline.classList.toggle('active', !!current);
    $('refs').replaceChildren();
    if (focus) $('refs').append(link('#' + focus.number, repo + 'issues/' + focus.number));
    if (focus?.pr) $('refs').append(link('PR #' + focus.pr, repo + 'pull/' + focus.pr));
    const updates =
      current &&
      r.events?.filter((e) => e.number === current.number && e.stage === 'recheck' && e.status === 'running')
        .length;
    const revision =
      current &&
      r.events?.findLast(
        (e) => e.number === current.number && e.round === current.round && e.status === 'running',
      );
    const testFix = current?.stage === 'fix' && revision?.testFix;
    $('round').textContent = current?.round
      ? 'Round ' +
        (revision?.reviewRound ?? current.round - (updates || 0)) +
        ' / ' +
        r.config.maxRounds +
        (testFix
          ? ' · Test fix ' + testFix + ' / 3'
          : updates || revision?.testFix
            ? ' · Revision ' + current.round
            : '')
      : live
        ? 'Issue ' + (r?.items?.length || 1)
        : lastRun
          ? 'Last run · ' + stamp(r.started)
          : '';
    $('task').textContent = canResume()
      ? focus
        ? 'Resume #' + focus.number
        : 'Resume saved run'
      : live
        ? verifying
          ? 'Verifying stopped review #' + verifying
          : testFix
            ? 'Sol is fixing failed local checks'
            : activity
        : next
          ? 'Next in queue'
          : r?.finished
            ? 'Run ended'
            : lastRun
              ? 'Run interrupted'
              : 'Ready when you are';
    $('detail').textContent = focus
      ? focus.title
      : live
        ? verifying
          ? 'Checking the original draft, handoffs and worktree.'
          : 'Checking the queue and run limits.'
        : r?.stop ||
          (localIssues
            ? 'Add a local issue to start the workflow.'
            : 'Add a GitHub issue to start the workflow.');
    const local = document.body.dataset.mode === 'local';
    for (const [i, li] of [...$('stages').children].entries()) {
      li.className = step === i ? 'current' : step > i ? 'done' : '';
      if (i === 2 && step > i && checks?.result?.endsWith('failed')) {
        li.className = 'failed';
        li.title = checks.result;
      } else li.removeAttribute('title');
      if (step === i) li.setAttribute('aria-current', 'step');
      else li.removeAttribute('aria-current');
      li.querySelector('small').textContent =
        i === 2
          ? current?.stage === 'CI'
            ? 'GitHub CI'
            : 'Local'
          : i === 1 && current?.stage === 'update'
            ? 'Git'
            : ['Astra', 'Sol', '', 'Astra', local ? 'Local' : 'GitHub'][i];
      li.querySelector('b').textContent =
        li.className === 'failed'
          ? 'Failed'
          : i === 1 && current?.stage === 'fix'
            ? 'Fix'
            : i === 1 && ['update', 'recheck'].includes(current?.stage)
              ? 'Update'
              : ['Scope', 'Build', 'Checks', 'Review', local ? 'Handoff' : 'Merge'][i];
    }
  }
  $('progress').textContent =
    current?.activity ||
    {
      claim: 'Checking issue eligibility',
      triage: 'Reviewing requirements',
      implement: 'Working in the issue branch',
      fix: 'Checking the failure and applying fixes',
      update: 'Checking for merge conflicts',
      recheck: 'Verifying the combined changes',
      CI: 'Waiting for GitHub Actions',
      local: 'Running isolated tests',
      review: 'Inspecting changes and test results',
      merge: 'Verifying the approved commit',
    }[current?.stage] ||
    (live
      ? 'Checking limits and queue'
      : r?.stop
        ? 'Last run · ' + r.stop
        : next
          ? 'Waiting for start'
          : 'No active run');
  if ((live || canResume()) && r?.config) {
    const c = r.config;
    setForm({
      minutes: Math.round(c.maxHours * 60),
      issues: c.maxIssues,
      rounds: c.maxRounds,
      battery: c.batteryPercent,
      reserve: c.stopAtPercent,
      autoMerge: c.autoMerge,
      slack: c.slack,
    });
  }
  const limits = cfg();
  for (const [id, value, limit] of [
    ['usage', live ? (r?.remainingPercent ?? usage?.left) : usage?.left, limits.reserve],
    ['battery', battery, data.onAC ? undefined : limits.battery],
  ]) {
    $(id).textContent = Number.isFinite(value) ? value + '%' : '—';
    meter(id, value, 100, limit);
  }
  $('usageInfo').textContent = 'Remaining · ' + limits.reserve + '% reserve';
  $('batteryInfo').textContent = data.onAC
    ? 'AC power · Limit paused'
    : 'Stop at ' + limits.battery + '%' + (data.onAC === false ? ' on battery' : '');
  $('attentionCount').textContent = issues?.filter((i) => i.state === 'needs-input').length ?? 0;
  $('attention').classList.toggle('waiting', Number($('attentionCount').textContent) > 0);
  if (usage?.models) $('models').textContent = usage.models.Astra + '  /  ' + usage.models.Sol;
  tick();
  controls();
  list();
}
function empty(head, detail) {
  const node = el('div', null, 'empty');
  node.append(el('b', head), el('p', detail));
  return node;
}
const labels = {
  'needs-input': 'Needs input',
  ready: 'Queued',
  running: 'Running',
  review: 'Review',
  draft: 'Draft',
  reviewed: 'Reviewed locally',
  'human-review': 'Human review required',
  paused: 'Paused',
  stopped: 'Stopped',
  blocked: 'Blocked',
  merged: 'Merged',
};
function issueRow(i, control, attention = false) {
  const row = el('div', null, 'row issue'),
    body = el('div');
  const item = data.report?.items?.find((t) => t.number === i.number);
  const title = link(i.title, repo + 'issues/' + i.number);
  title.prepend(el('span', '#' + i.number + ' ', 'number'));
  body.append(title);
  if (attention && item?.reason) {
    const question = data.inbox ? item.reason :
      item.reason
        .split('\n')
        .find((l) => l.includes('?'))
        ?.replaceAll('*', '') || 'Review the latest question on GitHub.';
    body.append(el('small', question));
    const h = item.reports?.find((h) => h.title.includes('NEEDS_CLARIFICATION'));
    if (h?.url && !i.reportUrl) body.append(link('Open question ↗', h.url));
  }
  if (i.waitFor) {
    const note = el('small', 'Waiting for ');
    note.append(link('#' + i.waitFor + ' · ' + i.dependency, repo + 'issues/' + i.waitFor));
    if (i.next) note.append(' · Requires ', link('#' + i.next, repo + 'issues/' + i.next));
    body.append(note);
  } else if (i.reason) body.append(el('small', i.reason));
  else if (i.lastBlock) body.append(el('small', 'Last blocker · ' + i.lastBlock));
  if (['blocked', 'needs-input'].includes(i.state) && i.canRequeue === undefined && !i.reason)
    body.append(el('small', 'Restart the dashboard server and reload to enable Requeue.'));
  if (i.reportUrl) body.append(link('Astra’s comment ↗', i.reportUrl));
  const pr = i.pr || (i.state === 'blocked' && item?.pr);
  if (pr) body.append(link('View PR #' + pr + ' ↗', repo + 'pull/' + pr));
  if (queueErrors.has(i.number)) {
    const error = el('small', queueErrors.get(i.number), 'queue-error');
    error.setAttribute('role', 'alert');
    body.append(error);
  }
  row.append(el('span', i.priority || '—', 'badge ' + i.priority), body);
  if (i.state) {
    const waiting = i.state === 'ready' && i.order < 0;
    const label = i.resumeHead && !data.live ? 'Stopped' : waiting ? 'Waiting' : labels[i.state] || i.state;
    row.append(
      el('span', edits.has(i.number) ? 'Saving…' : label, 'status ' + (waiting ? 'waiting' : i.state)),
    );
  }
  if (control) row.append(control);
  return row;
}
// Manual order is a browser preference, like the two automatic sort keys.
// Only the runner selects work, using the saved order and fresh eligibility checks.
let drag;
function saveOrder(order) {
  try {
    localStorage.setItem(storageKey('order'), issueOrder(order));
  } catch {
    alertUser('Could not save queue order. Check browser storage and queue size.');
    return false;
  }
  queueOrder = order;
  render();
  return true;
}
$('autoOrder').onclick = () => {
  if (saveOrder(queueOrder.split(':')[0])) $('queue').focus({ preventScroll: true });
};
function moveIssue(ids, from, to) {
  if (data.live || busy || edits.size || !connected || from === to || to < 0 || to >= ids.length) return;
  const { limits, cycle } = queueLayout(data.issues, queueOrder);
  const bound = limits.get(ids[from]);
  if (cycle || !bound || to < bound.min || to > bound.max) return;
  const next = [...ids];
  const [id] = next.splice(from, 1);
  next.splice(to, 0, id);
  if (!saveOrder(queueOrder.split(':')[0] + ':' + next.join(','))) return;
  $('orderNotice').textContent = 'Moved #' + id + ' to position ' + (to + 1) + ' of ' + ids.length;
  const handle = $('items').querySelector('[data-move="' + id + '"]');
  handle?.focus({ preventScroll: true });
  handle?.closest('.issue').scrollIntoView({ block: 'nearest' });
}
function addHandle(row, id, ids, { min, max }) {
  const from = ids.indexOf(id);
  let suppressClick = false;
  const handle = button('', () => {
    // A click or tap offers the same move without dragging.
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const previous = $('positionPicker');
    const close = row.contains(previous);
    previous?.remove();
    if (close) return;
    const select = el('select');
    select.id = 'positionPicker';
    select.setAttribute('aria-label', 'Position of #' + id);
    for (let i = min; i <= max; i++) select.add(new Option('Position ' + (i + 1), i, false, i === from));
    select.onchange = () => moveIssue(ids, from, Number(select.value));
    select.onkeydown = (e) => {
      if (e.key === 'Escape') {
        select.remove();
        handle.focus();
      }
    };
    row.querySelector('div').append(select);
    select.focus();
  });
  handle.className = 'grip';
  handle.dataset.move = id;
  handle.title = 'Drag to reorder, click to choose a position or use ↑ ↓ Home End';
  handle.setAttribute('aria-label', 'Move #' + id + ', position ' + (from + 1) + ' of ' + ids.length);
  if (min === max) {
    handle.disabled = true;
    handle.title = 'Position fixed by dependencies';
    handle.setAttribute('aria-label', '#' + id + ' fixed at position ' + (from + 1) + ' by dependencies');
    row.prepend(handle);
    return;
  }
  handle.title += ' · Positions ' + (min + 1) + '–' + (max + 1);
  handle.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Home End');
  handle.onkeydown = (e) => {
    if (drag) return;
    suppressClick = false;
    const to = { ArrowUp: from - 1, ArrowDown: from + 1, Home: min, End: max }[e.key];
    if (typeof to === 'number') {
      e.preventDefault();
      moveIssue(ids, from, to);
    }
  };
  handle.onpointerdown = (e) => {
    if (e.button !== 0 || !e.isPrimary || drag) return;
    suppressClick = false;
    const list = $('items');
    const rows = [...list.querySelectorAll('.grip')].map((h) => h.closest('.issue'));
    handle.setPointerCapture(e.pointerId);
    drag = {
      handle,
      pointer: e.pointerId,
      min,
      max,
      from,
      to: from,
      rows,
      boxes: rows.map((r) => r.getBoundingClientRect()),
      scroll: list.scrollTop + window.scrollY,
      start: e.clientY,
      y: e.clientY,
    };
  };
  handle.onpointermove = (e) => {
    if (drag?.pointer !== e.pointerId) return;
    drag.y = e.clientY;
    if (!drag.moving && Math.abs(drag.y - drag.start) >= 4) {
      drag.moving = true;
      suppressClick = true;
      row.classList.add('dragging');
      previewMove();
    }
  };
  handle.onpointerup = (e) => {
    if (drag?.pointer !== e.pointerId) return;
    suppressClick = drag.moving;
    if (drag.moving) {
      cancelAnimationFrame(drag.frame);
      drag.y = e.clientY;
      previewMove();
    }
    const { moving, to } = drag;
    cancelMove();
    if (moving) moveIssue(ids, from, to);
  };
  handle.onlostpointercapture = handle.onpointercancel = (e) => {
    if (drag?.pointer === e.pointerId) cancelMove();
  };
  row.prepend(handle);
}
function previewMove() {
  const { boxes, rows, from, y, start, scroll, min, max } = drag;
  const list = $('items');
  const bounds = list.getBoundingClientRect();
  const top = Math.max(0, bounds.top);
  const bottom = Math.min(innerHeight, bounds.bottom);
  const speed = y < top + 24 ? -10 : y > bottom - 24 ? 10 : 0;
  if (speed) {
    const before = list.scrollTop;
    list.scrollTop += speed;
    if (before === list.scrollTop && (y < 32 || y > innerHeight - 32)) window.scrollBy(0, speed);
  }
  const delta = Math.max(
    boxes[min].top - boxes[from].top,
    Math.min(boxes[max].bottom - boxes[from].bottom, y - start + list.scrollTop + window.scrollY - scroll),
  );
  const box = boxes[from];
  // Rows have different heights. Cross each neighbour with the leading edge.
  drag.to = from;
  boxes.forEach((b, i) => {
    const midpoint = b.top + b.height / 2;
    if (i < from && box.top + delta <= midpoint) drag.to--;
    if (i > from && box.bottom + delta >= midpoint) drag.to++;
  });
  rows.forEach((r, i) => {
    let offset = 0;
    if (i === from) offset = delta;
    else if (i < from && i >= drag.to) offset = box.height;
    else if (i > from && i <= drag.to) offset = -box.height;
    r.style.transform = 'translateY(' + offset + 'px)';
  });
  drag.frame = requestAnimationFrame(previewMove);
}
function cancelMove() {
  if (!drag) return;
  const { frame, rows, handle, pointer } = drag;
  drag = null;
  cancelAnimationFrame(frame);
  if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  for (const row of rows) {
    row.style.transform = '';
    row.classList.remove('dragging');
  }
}
window.addEventListener('blur', cancelMove);
window.addEventListener('resize', cancelMove);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') cancelMove();
});

function resumeButton(issue) {
  const b = button('Resume', () => {
    if (!$('settings').reportValidity()) return;
    const settings = cfg();
    const mode = settings.autoMerge ? 'Merge after checks and approval.' : 'Leave the PR in draft.';
    if (
      confirm(
        'Resume only #' +
          issue.number +
          ' on PR #' +
          issue.pr +
          '?\nRun fresh local checks with the current limits. ' +
          mode +
          (settings.slack ? ' Report to Slack.' : ''),
      )
    )
      action('resume-issue', { ...settings, issues: 1, number: issue.number, head: issue.resumeHead });
  });
  b.setAttribute('aria-label', 'Resume #' + issue.number);
  return b;
}

let thread, batches = false, onlyUnread = false, offset = 0, mailKey, selectedQuestion;
const mailDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function openThread(number) {
  thread = number;
  selectedQuestion = undefined;
  offset = 0;
  renderInbox(false);
  $(number ? 'threadTitle' : 'mailSearch').focus();
}
// A partial page cannot tell us that an older question has been answered.
// Keep drafts in this tab only and restore them only for the verified key.
const replyDrafts = new Map();
$('answer').oninput = () => {
  const { key } = $('reply').dataset;
  if (!key) return;
  const text = $('answer').value;
  for (const [prior, draft] of replyDrafts)
    if (draft.number === thread && prior !== key) replyDrafts.delete(prior);
  if (text) replyDrafts.set(key, { text, number: thread });
  else replyDrafts.delete(key);
};
let extraHistory = 0;
$('moreHistory').onclick = () => {
  extraHistory++;
  $('moreHistory').disabled = true;
  load();
};
let pendingAlerts;
function replaceMailRows(container, rows) {
  const focused = container.contains(document.activeElement) && document.activeElement.dataset.mailKey;
  const expanded = new Set(Array.from(container.querySelectorAll('details[open]'), (d) => d.dataset.id));
  container.replaceChildren(...rows);
  for (const d of container.querySelectorAll('details')) d.open = expanded.has(d.dataset.id);
  if (focused) {
    const target = Array.from(container.querySelectorAll('[data-mail-key]'))
      .find((node) => node.dataset.mailKey === focused);
    if (target && !target.disabled) target.focus();
    else if (document.activeElement === document.body)
      $(container.id === 'messages' ? 'threadTitle' : 'mailSearch').focus();
  }
}
const inboxQuery = () => $('mailSearch').value.toLowerCase().trim();
function matchesInbox(m, query) {
  return (!onlyUnread || m.unread) &&
    [m.number && '#' + m.number, m.title, m.actor, m.outcome, m.text, m.revision].join(' ').toLowerCase().includes(query);
}
function messageRow(m, writable) {
  const row = el('article');
  const time = el('time', mailDate.format(new Date(m.time)));
  time.dateTime = m.time;
  const meta = el('div', '', 'messageMeta');
  if (m.actor) meta.append(el('b', m.actor));
  meta.append(time);
  if (m.action) meta.append(el('strong', 'Needs input'));

  const body = el('div');
  const [label, ...parts] = m.text.split(' · ');
  const headline = m.outcome || label;
  const tone = m.action || m.clarification ? 'question'
    : /blocked|failed|stopped|Architecture review/i.test(label) ? 'blocked'
    : headline.startsWith('Automated approval') ? 'approved'
    : label === 'Local checks passed' ? 'passed'
    : m.outcome?.startsWith('Changes requested') || /review/i.test(label) ? 'review' : 'update';
  row.className = tone;
  meta.prepend(mailIcon({ passed: 'test', update: 'terminal' }[tone] || tone));
  row.append(meta, body);
  const detail = parts.join(' · ');
  const supporting = detail.length > 112 || (detail && /^(Reviewed locally|Human review required)$/.test(label));
  const summary = el('p', headline);
  if (detail && !supporting) summary.append(document.createTextNode(' · ' + detail));
  body.append(summary);
  if (tone === 'approved') body.append(el('small', 'Installation requires human approval.'));
  if (m.revision || supporting) {
    const details = el('details');
    details.dataset.id = m.id;
    const toggle = el('summary', m.revision ? 'Full revision' : 'Show details');
    toggle.dataset.mailKey = 'details-' + m.id;
    toggle.dataset.messageId = m.id;
    details.append(toggle);
    if (supporting) details.append(el('p', detail));
    if (m.revision) details.append(el('code', m.revision));
    body.append(details);
  }
  if (m.unread) {
    const read = button('', () => action('read', { ids: [m.id] }));
    read.append(mailIcon('receipt'));
    read.className = 'receipt';
    read.title = 'Unread · Mark read';
    read.setAttribute('aria-label', 'Mark read · ' + headline + ' · ' + time.textContent);
    read.dataset.mailKey = 'read-' + m.id;
    read.dataset.messageId = m.id;
    read.disabled = !writable;
    row.append(read);
  }
  return row;
}

function renderInbox(keepPosition = true) {
  const box = data.inbox;
  $('inbox').hidden = !box;
  $('items').hidden = tab === 'inbox' && !!box;
  $('mail').hidden = !$('items').hidden;
  if (!box) return;
  const unread = box.unread ?? box.messages.filter((m) => m.unread).length;
  $('unread').textContent = unread;
  $('inbox').setAttribute('aria-label', 'Inbox · ' + unread + ' unread');
  if (tab !== 'inbox') return;
  const caughtUp = onlyUnread && unread === 0;
  $('moreHistory').hidden = !box.more || caughtUp;
  $('moreHistory').disabled = !connected || busy || !!edits.size;
  $('alerts').checked = pendingAlerts ?? box.alerts;
  $('alerts').disabled = !connected || busy || !!edits.size;
  $('threads').setAttribute('aria-pressed', String(!batches));
  $('batches').setAttribute('aria-pressed', String(batches));
  const query = inboxQuery();
  const active = box.messages.filter((m) => m.action);
  const writable = connected && !busy && !edits.size;
  $('readAll').disabled = !writable || !unread || !box.version;
  $('readAll').textContent = 'Mark all read (' + unread + ')…';
  $('readAll').onclick = () => action('read', { prepare: box.version, count: unread });
  $('commitReads').disabled = !writable;
  $('onlyUnread').setAttribute('aria-pressed', String(onlyUnread));
  const idle = writable && !data.live && data.control?.mode === 'idle';
  // A pagination cursor can change on a heartbeat without changing any row.
  const key = JSON.stringify([box.messages, unread, box.pending, !!box.more, thread, batches, query,
    onlyUnread, offset, connected, reloadRequired, writable, idle]);
  if (mailKey === key) return;
  mailKey = key;
  $('mailStatus').textContent = unread + ' unread · ' + (box.pending ?? active.length) + ' need input' +
    (connected ? '' : reloadRequired ? ' · Reload required' : viewing ? ' · Localhost disconnected' : ' · Offline');
  $('threadsList').hidden = !!thread || batches;
  $('conversation').hidden = !$('threadsList').hidden;
  const matches = (m) => matchesInbox(m, query);
  const emptyMatch = caughtUp ? 'All caught up. Turn off Unread only to see read questions.'
    : box.more ? 'No matches in loaded history. Load earlier history to keep looking.' : '';
  const groups = new Map();
  for (const m of box.messages) {
    if (!m.number) continue;
    if (!groups.has(m.number)) groups.set(m.number, []);
    groups.get(m.number).push(m);
  }
  const caption = (m) => '#' + m.number + ' · ' + m.title;
  if (!batches && !thread) {
    const rows = [];
    for (const [n, group] of groups) {
      if (!group.some(matches)) continue;
      const count = group.filter((m) => m.unread).length;
      const row = button(caption(group[0]), () => openThread(n));
      row.dataset.mailKey = 'issue-' + n;
      row.append(el('small', mailDate.format(new Date(group[0].time)) +
        (count ? ' · ' + count + ' unread' : '') + (group.some((m) => m.action) ? ' · Needs input' : '')));
      rows.push(row);
    }
    const empty = emptyMatch || (viewing && !box.messages.length && !query
      ? 'No saved messages yet. History will appear here after a local run.'
      : 'No matching issues');
    replaceMailRows($('threadsList'), rows.length ? rows : [el('p', empty)]);
    return;
  }
  const history = batches
    ? box.messages.filter((m) => !m.number && matches(m))
    : (groups.get(thread) || []).filter(matches);
  $('backMail').hidden = batches;
  const issue = groups.get(thread)?.[0];
  $('threadTitle').textContent = batches ? 'Run summaries' : issue ? caption(issue) : 'Issue unavailable';
  if (offset && offset >= history.length) offset = Math.max(0, Math.floor((history.length - 1) / 20) * 20);
  const openQuestion = keepPosition && selectedQuestion?.key;
  const focusedId = keepPosition && document.activeElement?.dataset.messageId;
  if (focusedId || openQuestion) {
    const index = history.findIndex((m) => focusedId ? m.id === focusedId : m.question === openQuestion);
    if (index >= 0 && (index < offset || index >= offset + 20)) {
      offset = Math.floor(index / 20) * 20;
      mailKey = undefined;
    }
  }
  const displayed = history.slice(offset, offset + 20);
  const rows = displayed.map((m) => messageRow(m, writable));
  const ids = displayed.filter((m) => m.unread).map((m) => m.id);
  if (ids.length) {
    const read = button('Mark displayed read', () => action('read', { ids }));
    read.dataset.mailKey = 'page-' + ids.join('-');
    read.disabled = !writable;
    rows.unshift(read);
  }
  if (offset) {
    const newest = button('Newest', () => openThread(thread));
    newest.dataset.mailKey = 'newest';
    rows.unshift(newest);
  }
  replaceMailRows($('messages'), rows.length ? rows : [el('p', emptyMatch || 'No matching messages')]);
  $('older').hidden = offset + displayed.length >= history.length;
  const question = displayed.find((m) => m.question) ||
    (openQuestion && groups.get(thread)?.find((m) => m.question === openQuestion));
  // Keep the selection through partial refreshes only. A saved reply on a
  // different page must not override explicit navigation through the thread.
  if (question) selectedQuestion = { key: question.question, messageId: question.id };
  else if (!keepPosition || !box.more || box.messages.some((m) => m.id === selectedQuestion?.messageId))
    selectedQuestion = undefined;
  if (viewing) return;
  $('reply').hidden = !question;
  if ($('reply').dataset.key !== question?.question) {
    const saved = replyDrafts.get(question?.question);
    $('answer').value = saved && saved.number === thread ? saved.text : '';
  }
  $('reply').dataset.key = question?.question || '';
  $('reply').dataset.messageId = question?.id || '';
  $('question').textContent = question?.text || '';
  $('submitReply').disabled = !idle;
  $('answer').disabled = !idle;
}
$('onlyUnread').onclick = () => {
  onlyUnread = !onlyUnread;
  offset = 0;
  renderInbox();
};
function focusReadControl() {
  $($('readAll').disabled ? 'onlyUnread' : 'readAll').focus();
}
$('confirmReads').onclose = () => {
  if (tab === 'inbox' && !$('confirmReads').open) focusReadControl();
};
$('cancelReads').onclick = () => $('confirmReads').close();
$('mailSearch').oninput = () => openThread();
$('backMail').onclick = () => openThread();
$('threads').onclick = () => {
  batches = false;
  openThread();
};
$('batches').onclick = () => {
  batches = true;
  openThread();
};
$('older').onclick = () => {
  offset += 20;
  renderInbox(false);
  $('threadTitle').focus();
};
$('alerts').onchange = () => action('alerts', { enabled: $('alerts').checked });
$('reply').onsubmit = (event) => {
  event.preventDefault();
  if ($('submitReply').disabled) return;
  const answer = $('answer').value.trim();
  if (!answer) return alertUser('Enter a short answer in plain text.');
  action('answer', { number: thread, question: $('reply').dataset.key, answer });
};

function list() {
  if (viewing) return renderInbox();
  renderInbox();
  const { live, report: r } = data,
    issues = displayIssues();
  $('queueOrder').hidden = tab !== 'queue';
  if (tab === 'inbox' && data.inbox) return;
  const manual = activeOrder().includes(':');
  const editable = tab === 'queue' && connected && !live && !busy && !edits.size && !!issues;
  const { sorted, ids, limits, cycle } = queueLayout(issues || [], activeOrder(), activeItem()?.number);
  const sortable = editable && data.manualOrder && !cycle && ids.length > 1;
  const description = activeOrder()
    .split(':')[0]
    .split(',')
    .map((key) => sortNames[key])
    .join(' → ');
  $('orderLabel').textContent =
    !data.manualOrder && editable
      ? 'Restart the dashboard server to enable drag and drop.'
      : cycle
        ? 'Dependency cycle · Check GitHub dependencies before reordering'
        : manual
          ? 'Manual order · Prerequisites stay first'
          : description + (sortable ? ' · Drag to reorder' : '');
  if (ids.length && tab === 'queue' && connected) {
    $('orderLabel').textContent = queueCounts(issues).breakdown + ' · ' + $('orderLabel').textContent;
  }
  $('autoOrder').hidden = !manual || !editable;
  $('autoOrder').title = description;
  const key = JSON.stringify([
    tab,
    activeOrder(),
    sortable,
    editable,
    data.control?.mode,
    [...edits],
    [...queueErrors],
    issues,
    live,
    connected,
    r?.events?.map(({ heartbeat, actions, ...event }) => event),
    r?.stop,
    r?.slack,
    r?.items?.map((i) => [i.number, i.status, i.pr, i.reason, i.reports]),
  ]);
  if (key === lastList) return;
  cancelMove();
  lastList = key;
  const target = $('items');
  target.replaceChildren();
  if (tab !== 'log') {
    const queued = tab === 'attention' ? sorted.filter((i) => i.state === 'needs-input') : sorted;
    if (!queued.length)
      target.append(
        empty(
          !issues
            ? connected
              ? 'GitHub unavailable'
              : 'No queue data'
            : tab === 'attention'
              ? 'No questions waiting'
              : 'Your queue is empty',
          !issues
            ? 'Refresh to retry.'
            : tab === 'attention'
              ? 'Astra’s questions will appear here.'
              : 'Add an issue to start a run.',
        ),
      );
    for (const i of queued) {
      const control =
        live || !connected || edits.has(i.number)
          ? null
          : i.resumeHead && editable && data.control?.mode === 'idle'
            ? resumeButton(i)
            : i.canRequeue
              ? button(i.waitFor ? 'Queue after #' + i.waitFor : 'Requeue', () =>
                  action('queue', { number: i.number, from: i.state, waitFor: i.waitFor }),
                )
              : i.state === 'ready'
                ? button('Remove', () => action('remove', { number: i.number }))
                : null;
      const row = issueRow(i, control, tab === 'attention');
      if (sortable && i.state === 'ready') addHandle(row, i.number, ids, limits.get(i.number));
      if (manual && i.order === 0 && i.state === 'ready' && !edits.size && connected && !live) {
        const status = row.querySelector('.status');
        status.textContent = 'Next';
        status.classList.add('next');
      }
      target.append(row);
    }
    return;
  }
  if (!r) return target.append(empty('No activity yet', 'Stage changes and review links will appear here.'));
  const events = [...(r.events || [])].reverse();
  if (r.stop || !events.length) target.append(el('div', r.stop || 'Waiting for the first event…', 'lognote'));
  for (const e of events) {
    const row = el('div', null, 'row event');
    const stage = stages[e.stage];
    const agent =
      e.status === 'running'
        ? { sol: 'Sol', astra: 'Astra', checks: 'Tests', git: 'GitHub' }[stage?.[2]]
        : 'Runner';
    row.append(
      el('time', stamp(e.time)),
      link('#' + e.number, repo + 'issues/' + e.number),
      el('span', agent || 'Runner', 'actor ' + stage?.[2]),
      el(
        'div',
        (e.result || (e.status === 'running' ? stage?.[1] || e.stage : labels[e.status] || e.status)) +
          (e.round ? ' · R' + e.round : ''),
        e.result?.endsWith('failed') ? 'failed' : e.status,
      ),
    );
    target.append(row);
  }
  if (r.slack) target.append(el('div', 'Slack · ' + r.slack, 'lognote'));
  for (const i of [...r.items].reverse()) {
    const block = el('div', null, 'report');
    block.append(link('#' + i.number + ' · ' + (labels[i.status] || i.status), repo + 'issues/' + i.number));
    if (i.pr) block.append(' · ', link('PR #' + i.pr, repo + 'pull/' + i.pr));
    if (i.branch) block.append(el('small', i.branch + (i.head ? ' · ' + i.head : '')));
    if (i.reason) block.append(el('small', i.reason));
    for (const h of i.reports || [])
      block.append(
        h.url ? link(h.title, h.url) : el('pre', h.title + (h.head ? '\n' + h.head : ''), 'local-report'),
      );
    target.append(block);
  }
}
const sortNames = {
  'priority-asc': 'Urgency · P1 first',
  'priority-desc': 'Urgency · P3 first',
  'date-asc': 'Created · oldest first',
  'date-desc': 'Created · newest first',
};
let queueOrder = defaultOrder;
try {
  if (!viewing) queueOrder = issueOrder(localStorage.getItem(storageKey('order')) || defaultOrder);
} catch {}
const activeOrder = () => (data.live ? data.report?.config?.order || defaultOrder : queueOrder);
const pickerOrder = () => $('primarySort').value + ',' + $('secondarySort').value;
const selectedPriorities = new Set();
const formatDay = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'UTC',
  year: 'numeric',
  month: 'short',
  day: 'numeric',
});
function setSort(order) {
  const [first, second] = issueOrder(order).split(':')[0].split(',');
  $('primarySort').value = first;
  $('secondarySort').value = second;
}
for (const [id, other] of [
  ['primarySort', 'secondarySort'],
  ['secondarySort', 'primarySort'],
]) {
  const control = $(id);
  for (const [value, name] of Object.entries(sortNames)) control.add(new Option(name, value));
  control.onchange = () => {
    const [field] = control.value.split('-');
    if ($(other).value.startsWith(field)) $(other).value = control.dataset.previous;
    choices();
  };
}
setSort(queueOrder);
function pickerFilters() {
  const labels = [
    ...new Set([...(data.labels || []), ...(data.issues || []).flatMap((i) => i.labels || [])]),
  ].sort();
  const priorities = labels.filter((l) => /^P[1-3](?:: |$)/.test(l));
  const bar = $('priorities');
  const previous = $('labelFilter').value;
  $('labelFilter').replaceChildren(new Option('All labels', ''));
  for (const label of labels) {
    if (!priorities.includes(label)) $('labelFilter').add(new Option(label, label));
  }
  if (labels.includes(previous)) $('labelFilter').value = previous;
  bar.replaceChildren();
  for (const label of priorities) {
    const short = label.split(':')[0];
    const chip = button(short, () => {
      if (!selectedPriorities.delete(label)) selectedPriorities.add(label);
      choices();
    });
    chip.className = short;
    chip.title = label;
    chip.setAttribute('aria-label', label);
    chip.dataset.label = label;
    bar.append(chip);
  }
  for (const label of selectedPriorities) if (!priorities.includes(label)) selectedPriorities.delete(label);
}
function choices() {
  const q = $('search').value.trim().toLowerCase().replace(/^#/, '');
  const label = $('labelFilter').value,
    eligible = $('eligible').value;
  for (const chip of $('priorities').children)
    chip.setAttribute('aria-pressed', String(selectedPriorities.has(chip.dataset.label)));
  for (const id of ['primarySort', 'secondarySort']) $(id).dataset.previous = $(id).value;
  const available = (displayIssues() || [])
    .filter(
      (i) =>
        !edits.has(i.number) &&
        !i.state &&
        (!label || i.labels?.includes(label)) &&
        (!selectedPriorities.size || i.labels?.some((l) => selectedPriorities.has(l))) &&
        (!eligible || (eligible === 'ready' ? !i.reason : !!i.reason)) &&
        (i.title.toLowerCase().includes(q) || String(i.number).includes(q)),
    )
    .sort(compareIssues(pickerOrder()));
  const applied = pickerOrder() === queueOrder;
  $('applyOrder').disabled = applied || data.live || busy || !connected;
  $('applyOrder').textContent = applied ? 'Order applied ✓' : 'Apply to queue';
  $('matches').textContent =
    available.length + ' shown · ' + available.filter((i) => !i.reason).length + ' eligible';
  $('choices').replaceChildren(
    ...available.map((i) => {
      const row = issueRow(
        i,
        i.reason && !i.waitFor
          ? null
          : button(i.waitFor ? 'Queue after #' + i.waitFor : 'Queue', () => {
              $('picker').close();
              action('queue', { number: i.number, waitFor: i.waitFor });
            }),
      );
      if (i.waitFor) row.classList.add('deferred-queue');
      const meta = [
        i.created_at && 'Created ' + formatDay.format(new Date(i.created_at)),
        ...(i.labels || []).filter((l) => !/^P[1-3](?:: |$)/.test(l)),
      ].filter(Boolean);
      if (meta.length) row.querySelector('div').append(el('small', meta.join(' · '), 'issue-meta'));
      return row;
    }),
  );
  if (!available.length)
    $('choices').append(empty('No matching tasks', 'Try a different search or reset the filters.'));
}
$('swapOrder').onclick = () => {
  setSort(pickerOrder().split(',').reverse().join(','));
  choices();
};
$('applyOrder').onclick = () => {
  saveOrder(pickerOrder());
  choices();
};
$('resetFilters').onclick = () => {
  selectedPriorities.clear();
  $('search').value = $('labelFilter').value = $('eligible').value = '';
  setSort(defaultOrder);
  choices();
};
$('labelFilter').onchange = $('eligible').onchange = choices;
function switchTab(name) {
  if (tab === 'inbox' && name !== 'inbox') inboxVisit++;
  if (name !== 'inbox') extraHistory = 0;
  tab = name;
  for (const t of ['queue', 'log', 'attention', 'inbox']) $(t).setAttribute('aria-pressed', String(t === tab));
  list();
  if (name === 'inbox' && data.inbox?.more && selectedQuestion &&
      missingInboxSelection(data.inbox.messages)) load();
}
function missingInboxSelection(messages) {
  const { messageId, mailKey } = document.activeElement.dataset;
  const questionId = !$('conversation').hidden && selectedQuestion?.messageId;
  const query = inboxQuery();
  return (messageId && !messages.some((m) => m.id === messageId)) ||
    (questionId && !messages.some((m) => m.id === questionId)) ||
    (mailKey?.startsWith('issue-') && !messages.some((m) => 'issue-' + m.number === mailKey && matchesInbox(m, query)));
}

// A different profile or dashboard mode may now own this port. Keep the
// last snapshot readable, but never retry a write or reload into another mode.
function requireReload() {
  reloadRequired = true;
  connected = false;
  clearTimeout(timer);
  $('confirmReads').close();
  $('connection').className = 'local';
  $('connection').textContent = 'Reload required';
  $('offline').hidden = true;
  $('historyNotice').textContent = 'The local server no longer accepts this view. Reload the page to reconnect.';
  $('historyNotice').hidden = false;
  renderInbox();
}

export async function load(retryHistory = true) {
  if (reloadRequired || busy || edits.size) return;
  const id = ++revision;
  clearTimeout(timer);
  try {
    const snapshot = await api('status');
    // Keep previously opened pages while their server snapshot is current.
    // Rebuild by cursor after a new arrival, queue change or read receipt.
    if (tab === 'inbox' && snapshot.inbox) {
      const box = snapshot.inbox;
      const same = box.version && box.version === data.inbox?.version;
      const opened = same ? Math.floor((data.inbox.messages.length - 1) / 200) : 0;
      if (opened > 0) {
        box.messages = data.inbox.messages.slice();
        box.more = data.inbox.more;
      }
      // New arrivals can push a focused entry or open question past the
      // last loaded cursor. Keep it in the same snapshot before rendering.
      let pages = opened;
      while (box.more && (pages < extraHistory || missingInboxSelection(box.messages))) {
        if (id !== revision) return;
        const { inbox } = await api('history', { before: box.more, version: box.version });
        if (id !== revision || tab !== 'inbox' || inbox.version !== box.version) return;
        box.messages.push(...inbox.messages);
        box.more = inbox.more;
        pages++;
      }
      extraHistory = pages;
    }
    if (id !== revision) return;
    const refreshPicker =
      $('picker').open &&
      JSON.stringify([data.issues, data.labels]) !== JSON.stringify([snapshot.issues, snapshot.labels]);
    if (snapshot.inbox && !snapshot.inbox.more && replyDrafts.size) {
      const pending = new Set(snapshot.inbox.messages.map((m) => m.question));
      for (const key of replyDrafts.keys()) if (!pending.has(key)) replyDrafts.delete(key);
    }
    data = snapshot;
    snapshotAt = Date.now();
    $('historyNotice').hidden = true;
    $('offline').hidden = true;
    document.body.classList.remove('offline');
    connected = true;
    $('connection').textContent = 'Localhost:' + location.port;
    $('connection').className = 'local on';
    if (viewing) renderInbox();
    else render();
  } catch (error) {
    if (id !== revision) return;
    if (error instanceof ViewerChanged) return requireReload();
    if (viewing && !(error instanceof ConnectionLost)) {
      // Another tab can replace the snapshot mid-page. Discard every partial
      // page and retry once without touching the rendered selection or focus.
      const stale = error.code === 'stale-history';
      if (stale && retryHistory) return load(false);
      $('historyNotice').textContent = stale
        ? 'History changed again. Keeping your place and retrying automatically.'
        : 'Could not refresh the local Inbox. Retrying automatically. Reload if this continues.';
      $('historyNotice').hidden = false;
      $('moreHistory').disabled = !connected;
      return;
    }
    $('historyNotice').hidden = true;
    connected = false;
    $('offline').hidden = false;
    document.body.classList.add('offline');
    $('state').textContent = 'Offline';
    $('state').classList.remove('live');
    focusKey = '';
    $('connection').textContent = viewing ? 'Localhost disconnected' : 'Offline';
    $('connection').className = 'local';
    if (!viewing) tick();
    list();
    controls();
  } finally {
    if (id === revision && !reloadRequired) timer = setTimeout(load, data.live ? 2000 : 6500);
  }
}
$('settings').onsubmit = (e) => {
  e.preventDefault();
  if (!$('start').disabled && !drag) action('start', { ...cfg(), order: queueOrder });
};
$('settings').oninput = () => {
  render();
  if ($('settings').checkValidity()) localStorage.setItem(storageKey('run'), JSON.stringify(cfg()));
};
$('settings').onreset = () => {
  localStorage.removeItem(storageKey('run'));
  setTimeout(render, 0);
};
$('configure').onclick = () => {
  $('settingsTitle').focus({ preventScroll: true });
  $('settings').scrollIntoView({ block: 'start' });
};
$('backTop').onclick = () => {
  window.scrollTo(0, 0);
  $('configure').focus({ preventScroll: true });
};
$('refresh').onclick = () => action('refresh');
for (const id of ['stop', 'after', 'continue', 'pause', 'resume'])
  $(id).onclick = () => action(id, {
    id: data.control?.id,
    ...(id === 'resume' && { version: data.control?.version }),
  });
$('add').onclick = () => {
  $('search').value = '';
  pickerFilters();
  choices();
  $('picker').showModal();
  $('choices').scrollTop = 0;
  $('search').focus();
};
$('close').onclick = () => $('picker').close();
$('search').oninput = choices;
for (const t of ['queue', 'log', 'attention', 'inbox']) $(t).onclick = () => switchTab(t);
if (viewing) {
  document.title = 'Offline Inbox · ' + document.body.dataset.repo;
  $('inbox').setAttribute('aria-pressed', 'true');
  $('offline').textContent = 'Lost connection to the local Inbox. Reconnecting…';
  $('answer').disabled = $('submitReply').disabled = true;
} else {
  try {
    setForm(JSON.parse(localStorage.getItem(storageKey('run')) || '{}'));
  } catch {}
  setInterval(tick, 1000);
  controls();
  list();
}
load();
