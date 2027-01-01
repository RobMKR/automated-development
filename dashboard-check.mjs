import { chromium } from 'playwright';
import { checkWizard } from './wizard-check.mjs';
import assert from 'node:assert/strict';
import { serverFor, startArgs } from './dashboard.mjs';
import { StaleHistory } from './dashboard-server.mjs';
import { inboxPage, publicReport } from './inbox.mjs';
import { fingerprint } from './settings.mjs';
import { once } from 'node:events';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const screenshots = process.env.AUTOMATION_TEST_SCREENSHOTS || mkdtempSync(join(tmpdir(), 'dashboard-ui-'));
const port = 47192;
const app = 'http://127.0.0.1:' + port;
const state = {
  live: false,
  labels: ['P1: High', 'P2: Medium', 'P3: Low', 'bug', 'Post-MVP'],
  issues: [
    {
      number: 311,
      created_at: '2026-12-21T08:00:00Z',
      labels: ['P1: High', 'bug'],
      title: 'Show verified arrival times on customer booking cards',
      priority: 'P1',
      order: -1,
    },
  ],
  usage: { left: 88, models: { Astra: 'gpt-6.3-astra', Sol: 'gpt-6.2-sol' } },
  battery: 84,
};
const actions = [];
let preparedReads;
function fictionalThread(example) {
  // Most recent first, as returned by the private history reader.
  const rows = [
    ['Astra', 'Clarification requested · Which color should we use?', { action: true, clarification: true }],
    ['Coordinator', 'Blocked'],
    ['Coordinator', 'Human review required · ' + 'b'.repeat(40)],
    ['Astra', 'Review passed', { outcome: 'Automated approval · 2 local checks passed' }],
    ['Coordinator', 'Local checks passed'],
    ['Sol', 'Revision report', { revision: 'b'.repeat(40), outcome: 'Revision submitted · bbbbbbbb' }],
    ['Astra', 'Review findings', { outcome: 'Changes requested' }],
    ['Coordinator', 'Local checks passed'],
    ['Sol', 'Implementation report', {
      revision: 'a'.repeat(40), outcome: 'Implementation submitted · aaaaaaaa',
    }],
    ['Sol', 'Implementation started'],
    ['Astra', 'Ready for implementation'],
    ['Operator', 'Private reply · Keep the existing default.'],
    ['Astra', 'Clarification requested · Which default should we use?', { clarification: true }],
    ['Coordinator', 'Checking scope'],
    ['Coordinator', 'Picked up'],
  ];
  return rows.map(([actor, text, extra], i) => ({
    number: example.number, title: example.title, actor, text, ...extra,
    time: new Date(Date.parse(example.time) - i * 60000).toISOString(),
    id: (i + 1024).toString(16).padStart(64, '0'), unread: i % 3 !== 1,
  }));
}

async function renderedIcon(icon) {
  await icon.waitFor({ state: 'visible' });
  return icon.evaluate((svg) => {
    const path = svg.querySelector('path');
    const style = getComputedStyle(path);
    const bounds = path.getBoundingClientRect();
    if (svg.getAttribute('aria-hidden') !== 'true' || style.visibility !== 'visible' ||
        style.stroke === 'none' || style.stroke === 'rgba(0, 0, 0, 0)' || !parseFloat(style.strokeWidth) ||
        bounds.width < 4 || bounds.height < 4 || !path.getTotalLength())
      throw Error('Missing or invisible conversation icon');
    return path.getAttribute('d');
  });
}

// Hold the preparation response until navigation is complete, even on fast machines.
async function checkLateConfirmation(page, returnToInbox) {
  const release = Promise.withResolvers();
  await page.route('**/api/read', async (route) => {
    await release.promise;
    await route.continue();
  }, { times: 1 });
  try {
    const [request] = await Promise.all([page.waitForRequest('**/api/read'), page.click('#readAll')]);
    assert.ok(request.postDataJSON().prepare);
    await page.click('#queue');
    if (returnToInbox) await page.click('#inbox');
  } finally {
    release.resolve();
  }
  await page.waitForSelector('#refresh:enabled', { state: 'attached' });
  assert.equal(await page.locator('#confirmReads[open]').count(), 0);
  await page.click('#log');
  assert.equal(await page.getAttribute('#log', 'aria-pressed'), 'true');
  await page.click('#inbox');
}

async function checkConversation(view, width, mode, refresh) {
  const entries = view.locator('#messages article');
  assert.equal(await entries.count(), 15);
  assert.equal(await entries.locator('.receipt').count(), 10);
  assert.equal(await entries.locator('button').filter({ hasText: 'Mark read' }).count(), 0);
  const text = await view.textContent('#messages');
  for (const label of ['Astra', 'Sol', 'Coordinator', 'Operator', 'Automated approval',
    'Human review required', 'Changes requested', 'Blocked', 'Local checks passed', 'Needs input'])
    assert.ok(text.includes(label), label);
  const times = await entries.locator('time').evaluateAll((nodes) => nodes.map((n) => n.dateTime));
  assert.deepEqual(times, [...times].sort().reverse());
  assert.equal(await entries.locator('.messageMeta svg').count(), 15);
  const paths = new Set();
  // The approval headline also mentions local checks. Match standalone results exactly.
  for (const label of ['Needs input', 'Blocked', 'Automated approval · 2 local checks passed',
    'Changes requested', 'Local checks passed']) {
    const rows = entries.filter({ has: view.getByText(label, { exact: true }) });
    const count = label === 'Local checks passed' ? 2 : 1;
    assert.equal(await rows.count(), count, label);
    for (let i = 0; i < count; i++)
      paths.add(await renderedIcon(rows.nth(i).locator('.messageMeta svg')));
  }
  assert.equal(paths.size, 5);
  const receipts = entries.getByRole('button', { name: /^Mark read/ });
  assert.equal(await receipts.count(), 10);
  assert.equal(await receipts.locator('svg').count(), 10);
  await receipts.first().focus();
  paths.add(await renderedIcon(receipts.first().locator('svg')));
  assert.equal(paths.size, 6);
  assert.equal(await view.locator('#messages details[open]').count(), 0);
  assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await view.locator('#threadTitle').focus();
  await view.screenshot({ path: join(screenshots, 'inbox-15-' + mode + '-' + width + '.png') });
  assert.match(text, /Installation requires human approval/);
  const summary = entries.filter({ hasText: 'Implementation submitted' }).locator('summary');
  await summary.press('Enter');
  assert.equal(await view.locator('#messages details[open] code').textContent(), 'a'.repeat(40));
  await refresh();
  assert.ok(await summary.evaluate((s) => s === document.activeElement && s.parentNode.open));
  assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await summary.press('Space');
  // This earlier revision only appears in the disclosure, never in a final handoff.
  await view.fill('#mailSearch', 'A'.repeat(40));
  assert.equal(await view.locator('#threadsList button').count(), 1);
  await view.click('#threadsList button');
  assert.equal(await entries.count(), 1);
  assert.match(await entries.textContent(), /Implementation submitted/);
  await view.fill('#mailSearch', '');
  await view.click('#threadsList button');
  await view.locator('#onlyUnread').press('Enter');
  assert.equal(await entries.count(), 10);
  await view.locator('#onlyUnread').press('Space');
  assert.equal(await entries.count(), 15);
  for (const key of ['Escape', 'Enter']) {
    await view.locator('#readAll').press('Enter');
    await view.waitForSelector('#cancelReads:focus');
    await refresh();
    assert.ok(await view.isEnabled('#readAll'));
    assert.ok(await view.isVisible('#confirmReads'));
    assert.ok(await view.locator('#cancelReads').evaluate((button) => button === document.activeElement));
    await view.keyboard.press(key);
    await view.waitForSelector('#readAll:enabled:focus');
    assert.ok(await view.isHidden('#confirmReads'));
    assert.equal(await entries.locator('.receipt').count(), 10);
  }
}
let delayNextRead = false,
  failWrite = false;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = serverFor(
  {
    async status() {
      const snapshot = structuredClone(state);
      if (snapshot.inbox?.messages.length > 200) {
        snapshot.inbox.unread = snapshot.inbox.messages.filter((m) => m.unread).length;
        snapshot.inbox.pending = snapshot.inbox.messages.filter((m) => m.action).length;
        snapshot.inbox.messages = snapshot.inbox.messages.slice(0, 200);
        snapshot.inbox.more = snapshot.inbox.messages.at(-1).id;
      }
      if (delayNextRead) {
        delayNextRead = false;
        await pause(1150);
      }
      return snapshot;
    },
    async action(op, d) {
      actions.push(op);
      if (op === 'history') {
        assert.equal(d.version, state.inbox.version);
        if (state.inbox.messages.length > 200) {
          assert.equal(d.before, state.inbox.messages[199].id);
          return { inbox: { version: d.version, messages: state.inbox.messages.slice(200) } };
        }
        assert.equal(d.before, state.inbox.more);
        return { inbox: {
          version: d.version,
          messages: [{
            id: '4'.repeat(64), time: '2025-12-01T00:00:00.000Z',
            text: 'Earlier batch completed', unread: true,
          }],
        } };
      }
      if (op === 'read') {
        if (d.prepare) {
          assert.equal(d.prepare, state.inbox.version);
          preparedReads = state.inbox.messages.filter((m) => m.unread);
          assert.equal(d.count, preparedReads.length);
          return { selection: 'fictional', count: d.count };
        }
        if (d.selection) {
          assert.deepEqual(d, { selection: 'fictional', count: preparedReads.length });
          for (const m of preparedReads) m.unread = false;
          state.inbox.version = 'bulk-receipts';
          return;
        }
        if (['over-page', 'filtered-arrival'].includes(state.inbox.version)) {
          assert.deepEqual(d.ids, [state.inbox.messages[200].id]);
          state.inbox.version = 'boundary-read';
        }
        for (const m of state.inbox.messages)
          if (d.ids.includes(m.id)) m.unread = false;
      }
      if (op === 'alerts') state.inbox.alerts = d.enabled;
      if (op === 'answer') {
        assert.equal(d.number, 321);
        assert.equal(d.question, 'a'.repeat(64));
        assert.equal(d.answer, 'Keep the existing default.');
        const question = state.inbox.messages.find((m) => m.question);
        question.action = false;
        delete question.question;
      }
      if (['queue', 'remove'].includes(op)) {
        await pause(400);
        if (failWrite) {
          failWrite = false;
          throw Error('Simulated write error');
        }
        const issue = state.issues.find((i) => i.number === d.number);
        if (issue.canRequeue || issue.waitFor) {
          assert.equal(d.from, issue.state);
          assert.equal(d.waitFor, issue.waitFor);
        }
        issue.order = op === 'queue' && !issue.waitFor ? 0 : -1;
        issue.state = op === 'queue' ? 'ready' : undefined;
        issue.canRequeue = false;
        return { issues: state.issues };
      }
      if (['pause', 'after', 'continue', 'resume'].includes(op)) {
        assert.equal(d.id, state.control.id);
        if (op === 'resume') assert.equal(d.version, 'a'.repeat(64));
        state.control.mode = { pause: 'pausing', after: 'draining', continue: 'running', resume: 'running' }[
          op
        ];
        state.live = true;
      }
      if (op === 'resume-issue') {
        assert.equal(d.number, 321);
        assert.equal(d.issues, 1);
        assert.equal(d.head, state.issues[0].resumeHead);
        assert.equal(d.slack, false);
        state.live = true;
        state.control = { id: 'restored', mode: 'running' };
      }
      if (op === 'start') {
        state.control = { id: 'example', mode: 'running' };
        const args = startArgs(d);
        assert.ok(args.includes('20'));
        assert.ok(args.includes('90'));
        assert.equal(d.slack, false);
        assert.ok(args.includes(d.order));
        assert.match(d.order, /^date-desc,priority-asc(:80,85,30,32)?$/);
        state.live = true;
        state.report = {
          started: new Date().toISOString(),
          items: [{ ...state.issues[0], stage: 'implement', round: 1, status: 'running' }],
          config: {
            order: d.order,
            maxHours: 1.5,
            maxRounds: 3,
            maxIssues: 10,
            autoMerge: true,
            slack: false,
            stopAtPercent: 20,
            batteryPercent: 25,
          },
          events: [{ time: new Date().toISOString(), number: 311, stage: 'implement', status: 'running' }],
        };
      }
      if (op === 'stop') {
        state.live = false;
        state.control = { mode: 'idle' };
        state.report.stop = 'Stop requested';
        state.report.finished = new Date().toISOString();
      }
    },
  },
  port,
);
fixture.listen(port, '127.0.0.1');
await once(fixture, 'listening');
let browser, viewer;
try {
  const exe =
    process.platform === 'linux'
      ? '/usr/bin/chromium'
      : '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  browser = await chromium.launch({ headless: true, executablePath: existsSync(exe) ? exe : undefined });
  const page = await browser.newPage({ hasTouch: true, viewport: { width: 1360, height: 880 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', (r) =>
    r
      .request()
      .url()
      .startsWith(app + '/')
      ? r.continue()
      : r.abort(),
  );
  page.setDefaultTimeout(10000);
  await page.goto(app);
  await page.waitForSelector('.local.on');
  assert.ok(await page.isDisabled('#start'));
  state.issues.push(
    {
      number: 156,
      title: 'Check vehicle measurements',
      priority: 'P2',
      created_at: '2026-12-22T08:00:00Z',
      labels: ['P2: Medium'],
      order: -1,
    },
    {
      number: 155,
      title: 'Publish machine documents',
      priority: 'P1',
      created_at: '2026-12-22T10:00:00Z',
      labels: ['P1: High'],
      order: -1,
    },
    {
      number: 157,
      title: 'Delivery estimate',
      priority: 'P1',
      created_at: '2026-12-23T10:00:00Z',
      labels: ['P1: High', 'Post-MVP'],
      reason: 'Deferred',
      order: -1,
    },
  );
  const reload = () => page.evaluate(() => import('/app.js').then((m) => m.load()));
  await reload();
  await page.click('#add');
  const shown = () =>
    page
      .locator('#choices .number')
      .allTextContents()
      .then((rows) => rows.map((v) => v.trim()));
  assert.deepEqual(await shown(), ['#311', '#155', '#157', '#156']);
  await page.selectOption('#eligible', 'ready');
  await page.click('#priorities .P1');
  await page.selectOption('#labelFilter', 'bug');
  assert.deepEqual(await shown(), ['#311']);
  await page.selectOption('#eligible', 'blocked');
  assert.deepEqual(await shown(), []);
  await page.click('#resetFilters');
  await page.selectOption('#secondarySort', 'date-desc');
  assert.deepEqual(await shown(), ['#157', '#155', '#311', '#156']);
  await page.click('#swapOrder');
  assert.deepEqual(await shown(), ['#157', '#155', '#156', '#311']);
  assert.match(await page.textContent('#queueOrder'), /P1 first.*oldest/);
  await page.click('#applyOrder');
  assert.match(await page.textContent('#queueOrder'), /newest first.*P1 first/);
  assert.equal(actions.length, 0);
  await page.selectOption('#primarySort', 'priority-desc');
  assert.equal(await page.inputValue('#secondarySort'), 'date-desc');
  await page.selectOption('#eligible', 'ready');
  assert.deepEqual(await shown(), ['#156', '#155', '#311']);
  for (const width of [920, 320]) {
    await page.setViewportSize({ width, height: 720 });
    assert.ok(await page.locator('#picker').evaluate((d) => d.scrollWidth <= d.clientWidth));
    assert.ok(
      await page
        .locator('#choices .badge, #choices button')
        .evaluateAll((nodes) => nodes.every((n) => n.clientHeight < 44 && n.clientWidth >= n.scrollWidth)),
    );
    if (process.env.AUTOMATION_TEST_SCREENSHOTS)
      await page
        .locator('#picker')
        .screenshot({ path: process.env.AUTOMATION_TEST_SCREENSHOTS + '/picker-' + width + '.png' });
  }
  await page.click('#close');
  await page.setViewportSize({ width: 1360, height: 880 });
  state.issues.splice(1);
  await reload();
  await page.reload();
  await page.waitForSelector('.local.on');
  assert.match(await page.textContent('#queueOrder'), /newest first.*P1 first/);
  delayNextRead = true;
  const poll = page.waitForRequest((r) => r.url().endsWith('/api/status'));
  await page.evaluate(() => {
    void import('/app.js').then((m) => m.load());
  });
  await poll;
  await page.locator('#add').focus();
  await page.keyboard.press('Enter');
  await page.fill('#search', '311');
  await page.click('#choices button');
  await page.waitForSelector('#saving:visible');
  assert.equal(await page.textContent('#count'), '1');
  assert.ok(await page.isEnabled('#add'));
  assert.ok(await page.isDisabled('#start'));
  await page.waitForSelector('#items button');
  await pause(1200);
  assert.equal(await page.textContent('#count'), '1');
  failWrite = true;
  await page.click('#items button');
  await page.waitForSelector('#saving:visible');
  assert.equal(await page.textContent('#count'), '0');
  await page.waitForSelector('#message:visible');
  await page.waitForSelector('#items button');
  assert.equal(await page.textContent('#count'), '1');
  await page.click('#items button');
  await page.waitForSelector('#saving:visible');
  await page.waitForSelector('#saving:visible', { state: 'hidden' });
  assert.equal(await page.textContent('#count'), '0');
  assert.ok(await page.isDisabled('#start'));
  await page.click('#add');
  await page.click('#choices button');
  await page.fill('#minutes', '90');
  await page.fill('#reserve', '20');
  await page.waitForSelector('#saving', { state: 'hidden' });
  state.battery = 10;
  state.onAC = false;
  await reload();
  assert.ok(await page.isDisabled('#start'));
  assert.match(await page.textContent('#hint'), /Battery/);
  assert.ok(await page.locator('#batterybar.low').count());
  state.onAC = true;
  await reload();
  assert.ok(await page.isEnabled('#start'));
  assert.match(await page.textContent('#batteryInfo'), /AC power/);
  assert.equal(await page.locator('#batterybar.low').count(), 0);
  state.onAC = false;
  await reload();
  assert.ok(await page.isDisabled('#start'));
  state.onAC = true;
  await reload();
  await page.click('#start');
  await page.waitForSelector('#stop:visible');
  assert.ok((await page.textContent('#task')).includes('Sol'));
  assert.equal(await page.locator('[aria-current="step"]').count(), 1);
  const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
  const question = {
    number: 310,
    priority: 'P1',
    title: 'Set a reminder before a booking starts',
    order: -1,
    state: 'needs-input',
  };
  state.issues.push(
    question,
    {
      number: 312,
      priority: 'P1',
      title: 'Display operating hours in the provider dashboard',
      order: 1,
      state: 'ready',
    },
    { number: 313, priority: 'P2', title: 'Remember the latest machinery filter', order: 2, state: 'ready' },
  );
  const report = state.report;
  report.started = ago(1620);
  const active = report.items[0];
  active.activity = 'Inspecting the project';
  active.lastActivity = ago(4);
  report.items.unshift(
    { number: 309, status: 'merged' },
    { ...question, status: 'needs-input', reason: 'How early should we remind customers?' },
  );
  report.events = [
    { time: ago(600), number: 309, stage: 'merge', status: 'merged' },
    { time: ago(490), number: 310, stage: 'triage', status: 'needs-input' },
    { time: ago(472), number: 311, stage: 'triage', status: 'running' },
    { time: ago(325), number: 311, stage: 'implement', round: 1, status: 'running' },
  ];
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.equal(await page.textContent('#stages li:first-child time'), '02:27');
  assert.match(await page.textContent('#workFeed'), /Inspecting the project/);
  const stage = report.events.at(-1);
  stage.heartbeat = ago(12);
  active.lastActivity = ago(134);
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.match(await page.textContent('#workHealth'), /Quiet/);
  stage.heartbeat = ago(95);
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.match(await page.textContent('#workHealth'), /overdue/);
  stage.heartbeat = ago(2);
  active.activity = 'Checking syntax and types';
  active.lastActivity = ago(4);
  stage.actions = [
    { time: ago(81), label: 'Searching the codebase' },
    {
      time: ago(53),
      label: 'Edited project files',
      files: ['packages/ui/checkout.tsx', 'apps/api/src/bookings.ts'],
    },
    { time: ago(29), label: 'Inspecting the Git changes' },
    { time: active.lastActivity, label: active.activity },
  ];
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.match(await page.textContent('#workHealth'), /Recent activity/);
  assert.match(await page.textContent('#workTiming'), /Runner heartbeat/);
  assert.match(await page.textContent('#workFeed'), /checkout.tsx/);
  assert.equal(await page.textContent('#attempts'), '3 / 10');
  assert.equal(await page.locator('#attemptbar').evaluate((el) => el.value), 30);
  assert.ok(await page.evaluate(() => document.getAnimations().some((a) => a.playState === 'running')));
  await page.focus('#attention');
  await page.keyboard.press('Enter');
  assert.match(await page.textContent('#items'), /How early/);
  await page.click('#queue');
  await page.evaluate(() => window.scrollTo(0, 0));
  for (const width of [1360, 941, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 890 });
    await page.waitForTimeout(350);
    assert.ok(
      await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      'overflow at ' + width,
    );
    await page.screenshot({ path: join(screenshots, 'dashboard-' + width + '.png'), fullPage: true });
  }
  active.stage = 'local';
  active.activity = 'Playwright browser tests';
  active.pr = 314;
  report.events.push({ time: ago(50), number: 311, stage: 'local', round: 1, status: 'running' });
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.match(await page.textContent('[aria-current="step"]'), /Local/);
  assert.equal(await page.textContent('#progress'), active.activity);
  assert.doesNotMatch(await page.textContent('#workFeed'), /checkout.tsx/);
  assert.match(await page.textContent('#refs'), /PR #314/);
  const direct = structuredClone(active);
  const milestone = { time: ago(190), label: 'Preparing test image' };
  const checks = {
    binding: fingerprint, started: report.started,
    items: [{ ...active, pr: undefined, activity: milestone.label, lastActivity: milestone.time }],
    events: [{ ...report.events.at(-1), time: ago(200), heartbeat: ago(1), actions: [milestone] }],
  };
  const showChecks = async () => {
    const projected = publicReport(checks);
    Object.assign(active, projected.items[0], { pr: undefined });
    report.events[report.events.length - 1] = projected.events[0];
    await page.evaluate(() => import('/app.js').then((m) => m.load()));
  };
  await showChecks();
  assert.match(await page.textContent('#workHealth'), /Quiet/);
  const oldTime = await page.getAttribute('#last', 'title');
  const progress = { time: ago(2), label: 'Running npm run test:ui' };
  checks.items[0].activity = progress.label;
  checks.items[0].lastActivity = progress.time;
  checks.events[0].actions.push(progress, { time: ago(1), label: 'Untrusted script output' });
  await showChecks();
  assert.notEqual(await page.getAttribute('#last', 'title'), oldTime);
  assert.match(await page.textContent('#workHealth'), /Recent activity/);
  assert.equal(await page.textContent('#progress'), progress.label);
  assert.match(await page.textContent('#workFeed'), /Running npm run test:ui/);
  assert.doesNotMatch(await page.textContent('#workFeed'), /Untrusted script output/);
  Object.assign(active, direct);
  report.events.at(-1).result = 'Playwright failed';
  active.stage = 'review';
  active.activity = 'Inspecting the Git changes';
  report.events.push({ time: ago(1), number: 311, stage: 'review', round: 1, status: 'running' });
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.equal(await page.textContent('#stages .failed b'), 'Failed');
  await page.click('#log');
  assert.match(await page.textContent('#items'), /Playwright failed/);
  active.stage = 'update';
  active.activity = null;
  report.events.push({ time: ago(1), number: 311, stage: 'update', round: 1, status: 'running' });
  await reload();
  assert.match(await page.textContent('#task'), /Updating the PR from main/);
  active.stage = 'recheck';
  active.round = 2;
  report.events.push({ time: ago(0), number: 311, stage: 'recheck', round: 2, status: 'running' });
  await reload();
  assert.match(await page.textContent('#round'), /Round 1 \/ 3 · Revision 2/);
  assert.equal(await page.locator('#stages .failed').count(), 0);
  active.stage = 'fix';
  active.round = 3;
  report.events.push({
    time: ago(0),
    number: 311,
    stage: 'fix',
    round: 3,
    reviewRound: 1,
    testFix: 1,
    status: 'running',
  });
  await reload();
  assert.match(await page.textContent('#round'), /Round 1 \/ 3 · Test fix 1 \/ 3/);
  assert.match(await page.textContent('#task'), /Sol is fixing failed local checks/);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForFunction(() => !document.getAnimations().length);
  await page.route('**/api/status', (route) => route.abort());
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  await page.waitForSelector('#offline:visible');
  assert.ok(await page.isDisabled('#stop'));
  await page.unroute('**/api/status');
  await page.evaluate(() => import('/app.js').then((m) => m.load()));
  assert.ok(await page.isEnabled('#stop'));
  assert.equal(await page.textContent('#state'), 'Running');
  await page.click('#configure');
  assert.ok(await page.locator('#settingsTitle').evaluate((el) => el === document.activeElement));
  await page.click('#backTop');
  await page.setViewportSize({ width: 320, height: 760 });
  await page.focus('#after');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#continue:visible');
  assert.match(await page.textContent('#runNotice'), /Stopping after this issue/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.click('#continue');
  await page.click('#pause');
  await page.waitForSelector('#continue:visible');
  assert.match(await page.textContent('#runNotice'), /Pause requested/);
  state.live = false;
  state.control = { mode: 'paused', number: 311, id: 'example', version: 'a'.repeat(64), remaining: 60000 };
  await reload();
  assert.equal(await page.textContent('#state'), 'Paused');
  assert.match(await page.textContent('#task'), /Resume #311/);
  assert.ok(await page.isHidden('#start'));
  await page.reload();
  await page.waitForSelector('#resume:visible');
  await page.route('**/api/status', (r) => r.abort());
  await reload();
  assert.ok(await page.isDisabled('#resume'));
  await page.unroute('**/api/status');
  await reload();
  await page.click('#resume');
  await page.waitForSelector('#stop:visible');
  await page.setViewportSize({ width: 1360, height: 880 });
  await page.click('#stop');
  await page.waitForSelector('#start:visible');
  assert.ok(await page.isHidden('#liveWork'));
  assert.deepEqual(actions, [
    'queue',
    'remove',
    'remove',
    'queue',
    'start',
    'after',
    'continue',
    'pause',
    'resume',
    'stop',
  ]);
  state.report = null;
  state.issues = ['needs-input', 'blocked'].map((status, index) => ({
    number: 321 + index,
    title: 'Restore paused work ' + index,
    state: status,
    priority: 'P1',
    waitFor: 325,
    next: 324,
    reason: 'Unfinished dependency #325',
    order: -1,
    dependency: 'Provider terms',
    canRequeue: true,
  }));
  await page.setViewportSize({ width: 360, height: 740 });
  await reload();
  await page.click('#queue');
  const rows = page.locator('#items .issue');
  const retry = page.getByRole('button', { name: 'Queue after #325' });
  assert.equal(await retry.count(), 2);
  assert.match(await rows.first().textContent(), /Waiting for #325.*Requires #324/);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  failWrite = true;
  await retry.first().click();
  await rows.first().getByRole('alert').waitFor();
  assert.match(await rows.first().textContent(), /Simulated write error/);
  await retry.first().press('Enter');
  await rows.first().getByText('Waiting', { exact: true }).waitFor();
  assert.equal(await rows.first().getByRole('alert').count(), 0);
  await retry.click();
  await rows.filter({ hasText: '#322 ' }).getByText('Waiting', { exact: true }).waitFor();
  assert.equal(await page.textContent('#count'), '2');
  assert.match(await page.textContent('#queueOrder'), /0 ready · 2 waiting/);
  assert.ok(await page.isDisabled('#start'));
  assert.equal(await page.getByRole('button', { name: 'Remove' }).count(), 2);
  Object.assign(state.issues[1], { state: 'blocked', canRequeue: true, reason: null, waitFor: undefined });
  await reload();
  await page.getByRole('button', { name: 'Requeue' }).click();
  await page.getByText('Queued', { exact: true }).waitFor();
  assert.equal(await page.textContent('#count'), '2');
  state.issues.push({
    number: 325,
    title: 'Provider terms',
    priority: 'P1',
    order: -1,
    reason: 'Unfinished dependency #324',
    waitFor: 324,
    dependency: 'Version official documents',
  });
  await reload();
  await page.setViewportSize({ width: 320, height: 740 });
  await page.click('#add');
  await page.click('#resetFilters');
  await page.fill('#search', '#325');
  const queueAfter = page.getByRole('button', { name: 'Queue after #324' });
  await queueAfter.waitFor();
  assert.ok(await page.locator('#picker').evaluate((d) => d.scrollWidth <= d.clientWidth));
  await queueAfter.press('Enter');
  await page
    .locator('#items .issue')
    .filter({ hasText: '#325 Provider terms' })
    .getByText('Waiting', { exact: true })
    .waitFor();
  assert.equal(await page.textContent('#count'), '3');
  assert.match(await page.textContent('#hint'), /1 ready · 2 waiting/);
  // Confirm manual order in both the preview and the actual Start payload.
  state.issues = [80, 30, 32, 85].map((number) => ({
    number,
    title: 'Task ' + number + ' with a longer title for narrow screens',
    priority: 'P1',
    state: 'ready',
    order: number === 80 ? 0 : -1,
    waitFor: number === 80 ? undefined : number === 85 ? 80 : 85,
    dependency: 'Required task',
  }));
  state.battery = 90;
  await page.setViewportSize({ width: 1360, height: 900 });
  await reload();
  const beforeMove = actions.length;
  const grip = (id) => page.locator('[data-move="' + id + '"]');
  const ids = () => page.locator('#items .grip').evaluateAll((nodes) => nodes.map((n) => +n.dataset.move));
  const point = async (id) => {
    const rect = await grip(id).boundingBox();
    return { x: Math.round(rect.x + rect.width / 2), y: Math.round(rect.y + rect.height / 2) };
  };
  await page.locator('#items').evaluate((node) => node.scrollIntoView({ block: 'center' }));
  assert.deepEqual(await ids(), [80, 85, 32, 30]);
  assert.ok(await grip(80).isDisabled());
  assert.ok(await grip(85).isDisabled());
  const start = await point(30);
  const end = await point(80);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 8 });
  await page.mouse.up();
  assert.deepEqual(await ids(), [80, 85, 30, 32]);
  assert.match(await page.textContent('#queueOrder'), /Manual order/);
  assert.match(await page.textContent('#refs'), /#80/);
  assert.match(await page.locator('#items .issue:has(.next)').textContent(), /#80 /);
  assert.equal(await page.textContent('#count'), '4');
  assert.match(await page.textContent('#queueOrder'), /1 ready · 3 waiting/);
  assert.ok(await page.isEnabled('#start'));
  // The previous dashboard saved inverted orders. Repair them on first load.
  await page.evaluate(() =>
    localStorage.setItem('test-owner/sample-app:direct:order', 'date-desc,priority-asc:30,85,80,32'),
  );
  await page.reload();
  await page.waitForSelector('.local.on');
  assert.deepEqual(await ids(), [80, 85, 30, 32]);
  await page.locator('#items').evaluate((node) => node.scrollIntoView({ block: 'center' }));
  assert.equal(
    await page.evaluate(() => localStorage.getItem('test-owner/sample-app:direct:order')),
    'date-desc,priority-asc:80,85,30,32',
  );
  const a = await point(30),
    b = await point(32);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(b.x, b.y, { steps: 5 });
  await page.keyboard.press('Escape');
  await page.mouse.up();
  assert.deepEqual(await ids(), [80, 85, 30, 32]);
  assert.equal(await page.locator('.dragging').count(), 0);
  await grip(30).press('End');
  assert.deepEqual(await ids(), [80, 85, 32, 30]);
  await page.keyboard.press('ArrowUp');
  assert.deepEqual(await ids(), [80, 85, 30, 32]);
  await grip(32).click();
  assert.deepEqual(await page.locator('#positionPicker option').allTextContents(), [
    'Position 3',
    'Position 4',
  ]);
  await page.selectOption('#positionPicker', '2');
  await grip(32).press('Home');
  await grip(32).press('ArrowUp');
  assert.deepEqual(await ids(), [80, 85, 32, 30]);
  await page.click('#autoOrder');
  assert.deepEqual(await ids(), [80, 85, 32, 30]);
  assert.match(await page.textContent('#queueOrder'), /newest first.*P1 first/);
  await page.setViewportSize({ width: 320, height: 810 });
  await page.locator('#items').evaluate((node) => node.scrollIntoView({ block: 'center' }));
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, point) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: point ? [point] : [],
    });
  const first = await point(30);
  const third = await point(80);
  await touch('touchStart', first);
  await touch('touchMove', third);
  await touch('touchEnd');
  assert.deepEqual(await ids(), [80, 85, 30, 32]);
  assert.ok(await page.locator('#items').evaluate((n) => n.scrollWidth <= n.clientWidth));
  assert.equal(actions.length, beforeMove);
  if (process.env.AUTOMATION_TEST_SCREENSHOTS)
    await page
      .locator('#items')
      .screenshot({ path: process.env.AUTOMATION_TEST_SCREENSHOTS + '/queue-mobile.png' });
  await page.setViewportSize({ width: 1360, height: 900 });
  if (process.env.AUTOMATION_TEST_SCREENSHOTS)
    await page.locator('#items').screenshot({ path: process.env.AUTOMATION_TEST_SCREENSHOTS + '/queue.png' });
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/start'));
  await page.click('#start');
  assert.equal((await sent).postDataJSON().order, 'date-desc,priority-asc:80,85,30,32');
  await page.waitForSelector('#stop:visible');
  await page.click('#queue');
  assert.equal(await page.locator('.grip').count(), 0);
  await page.click('#stop');
  await page.waitForSelector('#start:visible');
  await page.click('#add');
  await page.click('#resetFilters');
  await page.click('#applyOrder');
  await page.click('#close');
  assert.match(await page.textContent('#queueOrder'), /P1 first.*oldest/);
  assert.deepEqual(await ids(), [80, 85, 30, 32]);
  // One independent row lets the prerequisite move, but never below its dependents.
  state.issues.push({ number: 20, title: 'Independent', state: 'ready', order: 0, priority: 'P1' });
  await reload();
  assert.deepEqual(await ids(), [20, 80, 85, 30, 32]);
  await grip(80).press('Home');
  assert.deepEqual(await ids(), [80, 20, 85, 30, 32]);
  await grip(80).press('End');
  assert.deepEqual(await ids(), [20, 80, 85, 30, 32]);
  state.issues = [
    {
      number: 321,
      state: 'review',
      title: 'Continue interrupted review',
      order: -1,
      pr: 501,
      resumeHead: 'd'.repeat(40),
    },
  ];
  await page.setViewportSize({ width: 375, height: 800 });
  await reload();
  const resumeRow = page.getByRole('button', { name: 'Resume #321', exact: true });
  await resumeRow.waitFor();
  assert.ok(await page.isDisabled('#start'));
  assert.ok(await page.getByText('View PR #501', { exact: false }).isVisible());
  state.control = { mode: 'paused', id: 'other' };
  await reload();
  assert.equal(await resumeRow.count(), 0);
  state.control = { mode: 'idle' };
  await reload();
  const beforeResume = actions.length;
  page.once('dialog', (d) => d.dismiss());
  await resumeRow.click();
  assert.equal(actions.length, beforeResume);
  page.once('dialog', (d) => d.accept());
  await resumeRow.press('Enter');
  await page.waitForSelector('#stop:visible');
  assert.deepEqual(actions.slice(beforeResume), ['resume-issue']);
  await page.click('#queue');
  assert.equal(await resumeRow.count(), 0);
  assert.ok(await page.isHidden('#inbox'));
  state.live = false;
  state.report = null;
  state.control = { mode: 'unavailable' };
  await reload();
  assert.ok(await page.isDisabled('#start'));
  assert.match(await page.textContent('#runNotice'), /saved run/);
  state.live = true;
  state.control = { mode: 'legacy' };
  await reload();
  assert.ok(await page.isVisible('#stop'));
  assert.ok(await page.isEnabled('#stop'));
  for (const id of ['pause', 'after', 'continue', 'resume']) assert.ok(await page.isHidden('#' + id));
  state.live = false;
  state.control = { mode: 'idle' };
  const example = {
    id: '1'.repeat(64), time: '2026-01-01T00:00:00.000Z', title: 'Sample case',
    number: 321, text: 'Which default should we use?', action: true, unread: true,
    question: 'a'.repeat(64),
  };
  state.inbox = {
    alerts: false,
    messages: [example, {
      id: '2'.repeat(64), text: 'Queue exhausted', time: example.time, unread: true,
    }],
  };
  await page.setViewportSize({ width: 375, height: 800 });
  await reload();
  await page.focus('#inbox');
  await page.keyboard.press('Enter');
  const originalInbox = state.inbox;
  const selected = { ...example, action: false, question: undefined, text: 'Selected message' };
  const incoming = { ...selected, id: 'b'.repeat(64), number: 322, text: 'Another issue' };
  const arrival = { ...selected, id: 'c'.repeat(64), text: 'New message' };
  state.inbox = { alerts: false, messages: [selected], version: 'initial' };
  await reload();
  const selectedThread = page.locator('#threadsList button').filter({ hasText: '#321' });
  const selectedRead = page.locator('#messages article').filter({ hasText: selected.text }).locator('button');
  const focused = (locator) => locator.evaluate((el) => el === document.activeElement);
  await selectedThread.focus();
  state.inbox.version = 'heartbeat';
  await reload();
  assert.ok(await focused(selectedThread));
  state.inbox.messages.unshift(incoming);
  state.inbox.version = 'new-thread';
  await reload();
  assert.ok(await focused(selectedThread));
  await page.keyboard.press('Enter');
  await selectedRead.focus();
  state.inbox.version = 'another-heartbeat';
  await reload();
  assert.ok(await focused(selectedRead));
  state.inbox.messages.unshift(arrival);
  state.inbox.version = 'new-message';
  await reload();
  assert.ok(await focused(selectedRead));
  await page.keyboard.press('Enter');
  await selectedRead.waitFor({ state: 'hidden' });
  assert.ok(!selected.unread && incoming.unread && arrival.unread);
  const boundary = { ...example, text: 'Original question at the boundary?' };
  const updates = Array.from({ length: 199 }, (_, index) => ({
    ...selected, unread: true, id: (index + 1).toString(16).padStart(64, '0'), text: 'Update ' + index,
  }));
  state.inbox = {
    alerts: false, version: 'full-threads',
    messages: [...updates.map((m) => ({ ...m, number: incoming.number })), boundary],
  };
  await reload();
  await page.click('#backMail');
  await selectedThread.focus();
  state.inbox.messages.unshift(incoming);
  state.inbox.version = 'over-threads';
  await reload();
  assert.ok(await focused(selectedThread));
  await page.keyboard.press('Enter');
  assert.match(await page.textContent('#question'), /Original question/);
  // Reading another page should not let a saved reply pull us back.
  state.inbox = { alerts: false, version: 'draft-pages', messages: [boundary, ...updates.slice(0, 40).map((m) => ({ ...m }))] };
  await reload();
  await page.fill('#answer', 'Keep this draft.');
  await page.click('#older');
  await page.getByRole('button', { name: 'Mark displayed read' }).click();
  await page.waitForFunction(() => document.querySelector('#unread').textContent === '21');
  assert.ok(await page.isHidden('#answer'));
  assert.equal(await page.locator('#messages article p').first().textContent(), 'Update 19');
  await page.getByRole('button', { name: 'Newest', exact: true }).click();
  assert.equal(await page.inputValue('#answer'), 'Keep this draft.');
  await page.fill('#answer', '');
  state.inbox = { alerts: false, version: 'full-page', messages: [...updates, boundary] };
  await reload();
  await page.click('#backMail');
  await selectedThread.press('Enter');
  for (let i = 0; i < 9; i++) await page.click('#older');
  const boundaryRead = page.locator('#messages article').filter({ hasText: boundary.text }).locator('button');
  await page.fill('#answer', 'Keep this draft.');
  await boundaryRead.focus();
  state.inbox.messages.unshift(arrival);
  state.inbox.version = 'over-page';
  await reload();
  assert.ok(await focused(boundaryRead));
  assert.equal(await page.inputValue('#answer'), 'Keep this draft.');
  assert.match(await page.textContent('#question'), /Original question/);
  const historyCalls = actions.filter((op) => op === 'history').length;
  await reload();
  assert.equal(actions.filter((op) => op === 'history').length, historyCalls);
  assert.ok(await focused(boundaryRead));
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#unread').textContent === '200');
  assert.ok(!boundary.unread && boundary.action && arrival.unread && updates.every((m) => m.unread));
  assert.equal(await page.inputValue('#answer'), 'Keep this draft.');
  await page.focus('#answer');
  state.inbox.messages.unshift(incoming);
  state.inbox.version = 'draft-refresh';
  await reload();
  assert.ok(await focused(page.locator('#answer')));
  assert.equal(await page.inputValue('#answer'), 'Keep this draft.');
  await page.click('#log');
  await reload();
  await page.click('#inbox');
  await page.waitForSelector('#answer:visible');
  assert.equal(await page.inputValue('#answer'), 'Keep this draft.');
  // A new question for the same issue must never inherit this reply.
  state.inbox.messages[state.inbox.messages.length - 1] = {
    ...boundary, id: '9'.repeat(64), question: 'e'.repeat(64), text: 'Replacement question?',
  };
  state.inbox.version = 'different-question';
  await reload();
  await page.waitForSelector('#answer:visible');
  assert.equal(await page.textContent('#question'), 'Replacement question?');
  assert.equal(await page.inputValue('#answer'), '');
  await page.click('#backMail');
  // Other updates keep this issue on page one, but only entry 200 matches.
  const match = { ...boundary, unread: true };
  state.inbox = { alerts: false, version: 'filtered-page', messages: [...updates, match] };
  await reload();
  await page.fill('#mailSearch', 'BOUNDARY');
  await selectedThread.focus();
  state.inbox.messages.unshift(arrival);
  state.inbox.version = 'filtered-arrival';
  await reload();
  assert.ok(await focused(selectedThread));
  await page.keyboard.press('Enter');
  assert.equal(await page.locator('#messages article').count(), 1);
  await boundaryRead.focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('#unread').textContent === '200');
  assert.ok(await boundaryRead.isHidden());
  assert.ok(!match.unread && arrival.unread && updates.every((m) => m.unread));
  await page.click('#backMail');
  state.inbox = originalInbox;
  await reload();
  await page.fill('#mailSearch', 'default');
  await page.locator('#threadsList button').press('Enter');
  assert.match(await page.textContent('#question'), /Which default/);
  await page.fill('#answer', 'Keep the existing default.');
  state.inbox.messages.push({
    id: '3'.repeat(64), time: example.time, number: 321, title: example.title,
    text: '<img src=x onerror=alert(1)>', unread: true,
  });
  await reload();
  assert.equal(await page.inputValue('#answer'), 'Keep the existing default.');
  assert.equal(await page.locator('#messages img').count(), 0);
  await page.locator('#messages article button').first().click();
  await page.waitForFunction(() => document.querySelector('#unread').textContent === '2');
  assert.ok(example.action && !example.unread);
  assert.ok(state.inbox.messages[2].unread);
  await page.check('#alerts');
  await page.waitForSelector('#submitReply:enabled');
  assert.equal(state.inbox.alerts, true);
  await page.route('**/api/status', (r) => r.abort());
  await reload();
  assert.ok(await page.isDisabled('#submitReply'));
  await page.unroute('**/api/status');
  await reload();
  assert.equal(await page.inputValue('#answer'), 'Keep the existing default.');
  await page.click('#submitReply');
  await page.waitForSelector('#reply', { state: 'hidden' });
  assert.equal(actions.at(-1), 'answer');
  const earlier = {
    id: '5'.repeat(64), time: '2025-12-02T00:00:00.000Z', number: example.number, title: example.title,
    text: 'Retain whole word matching', unread: true,
  };
  const recent = Array.from({ length: 21 }, (_, index) => ({
    ...earlier, id: (index + 16).toString(16).repeat(32), time: example.time,
    text: 'Later update ' + index,
  }));
  state.inbox.messages.push(...recent, earlier);
  await reload();
  await page.fill('#mailSearch', 'WHOLE WORD');
  await page.locator('#threadsList button').press('Enter');
  assert.equal(await page.locator('#messages article').count(), 1);
  assert.match(await page.textContent('#messages'), /Retain whole word matching/);
  await page.getByRole('button', { name: 'Mark displayed read' }).click();
  await page.waitForSelector('#messages article button', { state: 'hidden' });
  assert.ok(!earlier.unread);
  assert.ok(recent.every((message) => message.unread));
  assert.ok(state.inbox.messages[2].unread);
  await page.fill('#mailSearch', '#' + example.number);
  await page.locator('#threadsList button').press('Enter');
  assert.equal(await page.locator('#messages article').count(), 20);
  assert.match(await page.textContent('#messages'), /<img/);
  assert.equal(await page.locator('#messages img').count(), 0);
  await page.fill('#mailSearch', '');
  await page.click('#batches');
  assert.match(await page.textContent('#messages'), /Queue exhausted/);
  state.inbox.more = '3'.repeat(64);
  state.inbox.version = 'fixture-history';
  await reload();
  await page.click('#moreHistory');
  await page.waitForFunction(() => document.querySelector('#messages').textContent.includes('Earlier batch'));
  assert.equal(actions.at(-1), 'history');
  assert.equal(await page.locator('#messages article').count(), 2);
  await page.fill('#mailSearch', 'earlier batch');
  assert.equal(await page.locator('#messages article').count(), 1);
  assert.ok(state.inbox.messages[1].unread);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.fill('#mailSearch', '');
  await page.click('#threads');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 1360, height: 820 });
  const conversation = fictionalThread(example);
  Object.assign(conversation[0], { question: 'd'.repeat(64) });
  state.inbox = { alerts: false, messages: conversation, version: 'conversation' };
  await reload();
  await checkLateConfirmation(page, false);
  await checkLateConfirmation(page, true);
  await page.locator('#threadsList button').press('Enter');
  await page.fill('#answer', 'Save the draft across receipt updates.');
  for (const width of [1360, 390]) {
    await page.setViewportSize({ width, height: 820 });
    await checkConversation(page, width, 'connected', reload);
    assert.equal(await page.inputValue('#answer'), 'Save the draft across receipt updates.');
  }
  await page.focus('#messages article summary');
  await page.keyboard.press('Enter');
  const opened = page.locator('#messages details[open] summary');
  state.inbox.messages.unshift({ ...arrival, unread: true });
  state.inbox.version = 'conversation-arrival';
  await reload();
  assert.ok(await focused(opened));
  assert.equal(await page.inputValue('#answer'), 'Save the draft across receipt updates.');

  // Mark all covers entries outside the search, the issue and the loaded
  // window. The confirmation count must stay tied to the prepared selection.
  const unseen = updates.map((m) => ({ ...m, number: incoming.number, unread: true }));
  state.inbox = {
    version: 'bulk', alerts: false,
    messages: [...conversation, ...unseen, { ...incoming, number: undefined, unread: true }],
  };
  await reload();
  await page.fill('#mailSearch', 'Which color');
  await page.locator('#threadsList button').press('Enter');
  assert.equal(await page.locator('#messages article').count(), 1);
  const count = state.inbox.messages.filter((m) => m.unread).length;
  assert.ok(count > 200);
  await page.locator('#readAll').press('Enter');
  await page.waitForSelector('#cancelReads:focus');
  assert.match(await page.textContent('#readTitle'), new RegExp(String(count)));
  assert.match(await page.textContent('#readScope'), /All issues and runs/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#readAll:enabled:focus');
  assert.ok(state.inbox.messages.every((m, index) => index < 15 || m.unread));
  assert.equal(state.inbox.messages.filter((m) => m.unread).length, count);
  await page.click('#readAll');
  await page.waitForSelector('#confirmReads:visible');
  state.inbox.messages.unshift({ ...arrival, unread: true });
  state.inbox.version = 'bulk-arrival';
  await reload();
  assert.match(await page.textContent('#readTitle'), new RegExp(String(count)));
  await page.locator('#commitReads').press('Enter');
  await page.waitForFunction(() => document.querySelector('#unread').textContent === '1');
  assert.ok(state.inbox.messages[0].unread);
  assert.ok(state.inbox.messages.slice(1).every((m) => !m.unread));
  assert.match(await page.textContent('#mailStatus'), /1 need input/);
  assert.equal(await page.inputValue('#answer'), 'Save the draft across receipt updates.');
  await page.click('#onlyUnread');
  assert.equal(await page.locator('#messages article').count(), 0);
  assert.equal(await page.inputValue('#answer'), 'Save the draft across receipt updates.');
  await page.click('#onlyUnread');
  assert.match(await page.textContent('#messages'), /Needs input/);
  await page.click('#readAll');
  await page.click('#commitReads');
  await page.waitForFunction(() => document.querySelector('#unread').textContent === '0');
  assert.ok(await page.isVisible('#moreHistory'));
  await page.click('#onlyUnread');
  assert.ok(await page.isHidden('#moreHistory'));
  assert.match(await page.textContent('#messages'), /All caught up/);
  assert.match(await page.textContent('#mailStatus'), /0 unread · 1 need input/);
  await page.fill('#mailSearch', '');
  assert.match(await page.textContent('#threadsList'), /Turn off Unread only/);
  await page.click('#onlyUnread');
  assert.ok(await page.isVisible('#moreHistory'));
  await page.close();

  // Exercise the same HTTP allowlist and asset bindings with a fictional Inbox.
  let box = { messages: [], alerts: false };
  const seen = [];
  const historyVersions = [];
  let otherTabReads = 0;
  viewer = serverFor({
    status: () => ({ inbox: inboxPage(box) }),
    action(op, body) {
      if (op === 'history') {
        historyVersions.push(body.version);
        // Simulate a second tab saving a receipt and refreshing the shared
        // snapshot after status but before this request reaches the reader.
        if (otherTabReads > 0) {
          const next = box.messages.find((m) => m.unread && !m.action);
          next.unread = false;
          box.version += '-receipt';
          otherTabReads--;
        }
        if (body.version !== box.version) throw new StaleHistory();
        return { inbox: inboxPage(box, body.before) };
      }
      if (op === 'read' && body.prepare) {
        assert.deepEqual(body, { prepare: box.version, count: box.messages.filter((m) => m.unread).length });
        seen.push('prepare');
        return { selection: 'fictional', count: body.count };
      }
      seen.push(op);
      if (op === 'read') {
        assert.deepEqual(body.ids, [example.id]);
        box.messages[0].unread = false;
      } else if (op === 'alerts') box.alerts = body.enabled;
      else throw Error('Unexpected offline action');
    },
  }, 0, { offline: true });
  viewer.listen(0, '127.0.0.1');
  await once(viewer, 'listening');
  const origin = 'http://127.0.0.1:' + viewer.address().port;
  const unexpected = [];
  for (const width of [1360, 375, 390]) {
    const view = await browser.newPage({ viewport: { width, height: 820 }, reducedMotion: 'reduce' });
    view.setDefaultTimeout(10000);
    view.on('pageerror', (error) => errors.push(error.message));
    await view.addInitScript(() => {
      window.notificationAttempts = 0;
      window.Notification = class {
        static permission = 'denied';
        static requestPermission() {
          window.notificationAttempts++;
          return Promise.resolve('denied');
        }
        constructor() { window.notificationAttempts++; }
      };
    });
    let disconnected = false;
    await view.route('**/*', (route) => {
      const url = route.request().url();
      if (!url.startsWith(origin + '/') ||
          (url.includes('/api/') && !/^\/api\/(status|read|alerts|history)$/.test(new URL(url).pathname))) {
        unexpected.push(url);
        return route.abort();
      }
      if (disconnected && url.endsWith('/api/status')) return route.abort();
      return route.continue();
    });
    box = { messages: [], alerts: false };
    await view.goto(origin);
    await view.waitForSelector('#mail:visible');
    assert.match(await view.textContent('#threadsList'), /No saved messages/);
    await view.screenshot({ path: join(screenshots, 'offline-empty-' + width + '.png') });
    assert.match(await view.textContent('.viewerIntro'), /without --offline/);
    assert.ok(await view.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
    assert.ok(await view.isVisible('header .viewerOnly'));
    assert.ok(await view.isHidden('#offline'));
    assert.equal(await view.locator('a[href]').count(), 0);
    for (const id of ['start', 'resume', 'queue', 'refresh', 'configure', 'add', 'submitReply'])
      assert.ok(await view.isHidden('#' + id), id);
    const poll = () => view.evaluate(() => import('/app.js').then((module) => module.load()));
    const pendingQuestion = { ...example, action: true, unread: true, question: 'a'.repeat(64) };
    box.messages = [
      { ...pendingQuestion },
      { ...incoming, unread: true },
    ];
    await poll();
    await view.focus('#mailSearch');
    await view.keyboard.type(example.text);
    const row = view.locator('#threadsList button');
    assert.equal(await row.count(), 1);
    await row.focus();
    await view.keyboard.press('Space');
    await view.waitForSelector('#threadTitle:focus');
    assert.ok(await view.isHidden('#reply'));
    assert.match(await view.textContent('#messages'), /Needs input/);
    assert.ok(await view.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await view.screenshot({ path: join(screenshots, 'offline-' + width + '.png') });
    const read = view.locator('#messages article button');
    await read.focus();
    await poll();
    assert.ok(await read.evaluate((b) => b === document.activeElement && getComputedStyle(b).outlineStyle !== 'none'));
    await view.keyboard.press('Enter');
    await view.waitForFunction(() => document.getElementById('mailStatus').textContent.startsWith('1 unread'));
    assert.match(await view.textContent('#messages'), /Needs input/);
    assert.ok(box.messages[0].action && !box.messages[0].unread && box.messages[1].unread);
    await view.check('#alerts');
    await view.waitForSelector('#alerts:enabled');
    assert.equal(box.alerts, true);

    // Keep the searched question focused as it moves from entry 200 to 201.
    box = {
      alerts: true, version: 'boundary',
      messages: [...updates.map((m) => ({ ...m, unread: true })), pendingQuestion],
    };
    await poll();
    await read.focus();
    await view.screenshot({ path: join(screenshots, 'offline-before-refresh-' + width + '.png') });
    box.messages.unshift({ ...incoming, unread: true });
    box.version = 'arrival';
    historyVersions.length = 0;
    otherTabReads = 1;
    await poll();
    assert.deepEqual(historyVersions, ['arrival', 'arrival-receipt']);
    assert.equal(await view.inputValue('#mailSearch'), example.text);
    assert.equal(await view.locator('#messages article').count(), 1);
    assert.ok(await focused(read));
    assert.equal(await read.getAttribute('data-message-id'), example.id);
    assert.match(await view.textContent('#mailStatus'), /^200 unread · 1 need input$/);
    assert.ok(await view.isHidden('#moreHistory'));
    assert.ok(await view.isHidden('#historyNotice'));
    assert.ok(await view.isHidden('#offline'));
    assert.ok(await view.isEnabled('#alerts'));
    await view.screenshot({ path: join(screenshots, 'offline-after-refresh-' + width + '.png') });

    // Stop after a single rebuild if both snapshots expire. Keep the last
    // complete view usable until the next normal poll.
    box.version = 'contended';
    historyVersions.length = 0;
    otherTabReads = 2;
    await poll();
    assert.deepEqual(historyVersions, ['contended', 'contended-receipt']);
    assert.match(await view.textContent('#historyNotice'), /History changed again/);
    assert.ok(await view.isVisible('#historyNotice'));
    assert.ok(await view.isHidden('#offline'));
    assert.match(await view.textContent('#connection'), /Localhost:/);
    assert.ok(await view.isEnabled('#alerts'));
    assert.ok(await focused(read));
    await view.screenshot({ path: join(screenshots, 'offline-retrying-' + width + '.png') });
    await poll();
    assert.ok(await view.isHidden('#historyNotice'));
    assert.ok(await focused(read));
    assert.match(await view.textContent('#mailStatus'), /^198 unread · 1 need input$/);

    // A rejected cursor should wait for the next poll without a disconnect.
    box.version = 'invalid-cursor';
    historyVersions.length = 0;
    let rejected = 0;
    await view.route('**/api/history', (route) => {
      rejected++;
      return route.fulfill({ status: 400, json: { error: 'Invalid cursor' } });
    });
    await poll();
    assert.equal(rejected, 1);
    assert.ok(await view.isVisible('#historyNotice'));
    assert.match(await view.textContent('#historyNotice'), /Could not refresh/);
    assert.ok(await view.isHidden('#offline'));
    assert.ok(await view.isEnabled('#alerts'));
    assert.ok(await focused(read));
    await view.unroute('**/api/history');
    await poll();
    assert.deepEqual(historyVersions, ['invalid-cursor']);
    assert.ok(await view.isHidden('#historyNotice'));
    disconnected = true;
    await poll();
    assert.ok(await view.isVisible('#offline'));
    assert.match(await view.textContent('#connection'), /Localhost disconnected/);
    assert.ok(await view.isVisible('header .viewerOnly'));
    assert.ok(await view.isDisabled('#alerts'));
    assert.ok(await view.isDisabled('#readAll'));
    assert.ok((await view.textContent('#messages')).includes(example.text));
    disconnected = false;
    await poll();
    assert.ok(await view.isHidden('#offline'));
    assert.ok(await view.isEnabled('#alerts'));
    assert.ok(await view.isVisible('header .viewerOnly'));
    assert.equal(await view.evaluate(() => window.notificationAttempts), 0);
    await view.fill('#mailSearch', '');
    box = { alerts: true, version: 'conversation', messages: fictionalThread(example) };
    await poll();
    await view.locator('#threadsList button').press('Enter');
    await checkConversation(view, width, 'offline', poll);
    // Another viewer can exhaust the selection while this dialog is open.
    await view.locator('#readAll').press('Enter');
    await view.waitForSelector('#cancelReads:focus');
    for (const entry of box.messages) entry.unread = false;
    box.version = 'another-viewer-read';
    await poll();
    assert.ok(await view.isDisabled('#readAll'));
    await view.keyboard.press('Escape');
    await view.waitForSelector('#onlyUnread:enabled:focus');

    // The same port can switch to a connected server without a network failure.
    box = { alerts: true, version: 'before-switch', messages: fictionalThread(example) };
    await poll();
    assert.ok(await view.isEnabled('#readAll'));
    const forbidden = (route) => route.fulfill({ status: 403, json: { error: 'Dashboard mode changed' } });
    if (width === 375) {
      await view.route('**/api/alerts', forbidden);
      await view.click('#alerts');
      await view.waitForSelector('#historyNotice:visible');
      assert.ok(await view.isChecked('#alerts'));
    } else {
      if (width === 390) {
        await view.click('#readAll');
        await view.waitForSelector('#confirmReads:visible');
      }
      await view.route('**/api/status', forbidden);
      await poll();
    }
    assert.equal(await view.locator('#confirmReads[open]').count(), 0);
    assert.match(await view.textContent('#historyNotice'), /Reload/);
    assert.equal(await view.locator('#connection.on').count(), 0);
    for (const selector of ['#readAll', '#alerts', '#commitReads', '#moreHistory', '.receipt'])
      assert.ok(await view.locator(selector).first().isDisabled(), selector);
    assert.equal(await view.locator('#messages article').count(), 15);
    await view.close();
  }
  assert.deepEqual(seen, [
    'read', 'alerts', 'prepare', 'prepare', 'prepare',
    'read', 'alerts', 'prepare', 'prepare', 'prepare',
    'read', 'alerts', 'prepare', 'prepare', 'prepare', 'prepare',
  ]);
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
  console.log('Captured desktop and phone dashboard screenshots with fictional history.');
  await checkWizard(browser);
  console.log(
    'Isolated UI passed: wizard, keyboard, queue, settings, start, stage timing, local checks, clarification, responsive layout, reduced motion, offline recovery, pause, resume, stop after issue, stop now',
  );
} finally {
  await browser?.close();
  viewer?.close();
  fixture.close();
}
