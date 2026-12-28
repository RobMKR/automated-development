import { chromium } from 'playwright';
import assert from 'node:assert/strict';
import { serverFor, startArgs } from './dashboard.mjs';
import { publicReport } from './inbox.mjs';
import { fingerprint } from './settings.mjs';
import { once } from 'node:events';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { offlineDashboard } from './offline.mjs';
import { existsSync, mkdtempSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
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
let delayNextRead = false,
  failWrite = false;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const fixture = serverFor(
  {
    async status() {
      const snapshot = structuredClone(state);
      if (snapshot.inbox?.messages.length > 200) {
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
        assert.equal(d.version, state.inbox.version);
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
let browser;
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
    if (process.env.AUTOMATION_TEST_SCREENSHOTS)
      await page.screenshot({
        path: process.env.AUTOMATION_TEST_SCREENSHOTS + '/dashboard-' + width + '.png',
        fullPage: true,
      });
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
  state.control = { mode: 'paused', number: 311, id: 'example', remaining: 60000 };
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
    id: '1'.repeat(64), time: '2026-01-01T00:00:00Z', title: 'Sample case',
    number: 321, text: 'Which default should we use?', action: true, unread: true,
    question: 'a'.repeat(64),
  };
  state.inbox = {
    alerts: false, version: 'sample-messages',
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
    id: '3'.repeat(64), time: '2026-01-01T00:00:00.500Z', number: 321, title: example.title,
    text: 'New default <img src=x onerror=alert(1)>', unread: true,
  });
  await reload();
  assert.equal(await page.inputValue('#answer'), 'Keep the existing default.');
  assert.deepEqual(await page.locator('#messages article time').evaluateAll((times) => times.map((time) => time.dateTime)),
    [example.time, state.inbox.messages[2].time]);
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
  // Real offline history, fixed checkpoints and a thread beyond the first cursor.
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'offline-browser-')));
  const offline = serverFor(offlineDashboard(dir), 0);
  const connectedCalls = [];
  const replacement = serverFor({
    status() {
      connectedCalls.push('queue and account');
      return {};
    },
    action(op) {
      connectedCalls.push(op);
    },
  }, 0);
  try {
    offline.listen(0, '127.0.0.1');
    await once(offline, 'listening');
    const origin = 'http://127.0.0.1:' + offline.address().port;
    const viewer = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 390, height: 844 } });
    viewer.on('pageerror', (err) => errors.push(err.message));
    const routes = [];
    await viewer.route('**/*', (route) => {
      const url = route.request().url();
      routes.push(url);
      return url.startsWith(origin + '/') ? route.continue() : route.abort();
    });
    viewer.setDefaultTimeout(10000);
    await viewer.goto(origin);
    await viewer.waitForSelector('#viewer');
    await viewer.waitForFunction(() => document.querySelector('#mailStatus').textContent.startsWith('0 unread'));
    for (const id of ['start', 'refresh', 'queue', 'add', 'reply', 'resume', 'stop', 'settings']) {
      assert.equal(await viewer.locator('#' + id).count(), 1);
      assert.ok(await viewer.isHidden('#' + id));
    }
    const started = '2026-01-01T00:00:00.000Z';
    const report = {
      binding: fingerprint, started, finished: '2026-01-01T01:12:00.000Z',
      stop: 'Queue exhausted',
      items: [
        { number: 1, title: 'Sample index', status: 'reviewed' },
        { number: 2, status: 'blocked', reason: '/tmp/private.log', handoffs: [{
          local: true, n: 2, head: 'a'.repeat(40), time: '2026-01-01T00:05:00.000Z',
          body: '[Automation][Sol][IMPLEMENTED] issue=2\n\nPrivate details\n\n/tmp/private.log',
        }] },
        { number: 3, status: 'needs-input' },
      ],
      events: Array.from({ length: 205 }, (_, index) => ({
        time: new Date(Date.parse(started) + index * 1000).toISOString(),
        number: 2, status: 'running', stage: 'triage',
      })).concat({
        time: '2026-01-01T00:06:00.000Z', number: 2, stage: 'local', status: 'running',
        head: 'a'.repeat(40), result: 'Playwright failed',
      }, {
        // Keep the pending question on the first page and issue #1 beyond the cursor.
        time: '2026-01-01T01:10:00.000Z', number: 3, status: 'running', stage: 'triage',
      }),
    };
    // Keep these summaries after the last thread arrival (00:16:40) so
    // the first history cursor contains a full Runs page in both scenarios.
    for (let index = 1; index <= 21; index++) {
      const earlier = new Date(Date.parse(report.finished) - index * 60000).toISOString();
      writeFileSync(join(dir, earlier.replaceAll(':', '-') + '.json'), JSON.stringify({
        binding: fingerprint, started: earlier, finished: earlier, items: [],
      }));
    }
    writeFileSync(join(dir, 'latest.json'), JSON.stringify(report));
    writeFileSync(join(dir, 'issue-3.json'), JSON.stringify({ state: 'needs-input' }));
    await viewer.reload();
    await viewer.waitForSelector('#threadsList button');
    assert.ok(await viewer.isVisible('#moreHistory'));
    assert.equal(await viewer.locator('#threadsList button').filter({ hasText: '#1 ·' }).count(), 0);
    assert.ok(!await viewer.locator('body').evaluate((node) => node.innerText.includes('/tmp/private.log')));
    await viewer.locator('#threadsList button').filter({ hasText: '#3 ·' }).press('Enter');
    assert.ok(await viewer.isHidden('#reply'));
    assert.match(await viewer.textContent('#messages'), /connected/);
    await viewer.click('#backMail');
    await viewer.click('#preferences summary');
    await viewer.fill('#displayName', 'Willow');
    await viewer.press('#displayName', 'Enter');
    await viewer.waitForFunction(() => document.querySelector('#profileLabel').textContent === 'Willow');
    assert.ok(!await viewer.isChecked('#alerts'));
    await viewer.focus('#batches');
    await viewer.keyboard.press('Enter');
    assert.match(await viewer.textContent('#messages'), /Mixed results/);
    const jump = viewer.locator('#messages button').filter({ hasText: '#1 ·' });
    assert.ok(!routes.includes(origin + '/api/history'));
    await viewer.check('#onlyUnread');
    await viewer.fill('#mailSearch', 'mixed');
    await viewer.route(origin + '/api/history', (route) =>
      route.fulfill({ status: 503, json: { error: 'Temporary loss' } }), { times: 1 });
    await jump.press('Enter');
    await viewer.waitForSelector('#offline');
    assert.ok(await viewer.isHidden('#returnMail'));
    await viewer.evaluate(() => import('/app.js').then((m) => m.load()));
    await viewer.waitForSelector('#offline', { state: 'hidden' });
    assert.ok(await viewer.isHidden('#returnMail'));
    await jump.focus();
    const retryPosition = await viewer.evaluate(() => window.scrollY);
    await jump.press('Enter');
    await viewer.waitForSelector('#returnMail');
    assert.ok(routes.includes(origin + '/api/history'));
    assert.match(await viewer.textContent('#threadTitle'), /Sample index/);
    assert.ok(await viewer.evaluate(() => document.activeElement.tagName === 'ARTICLE'));
    await viewer.press('#returnMail', 'Enter');
    assert.ok(await focused(jump));
    assert.ok(await viewer.isHidden('#returnMail'));
    assert.equal(await viewer.inputValue('#mailSearch'), 'mixed');
    assert.ok(await viewer.isChecked('#onlyUnread'));
    assert.equal(await viewer.evaluate(() => window.scrollY), retryPosition);
    assert.match(await viewer.textContent('#messages'), /1h 12m/);
    const newest = viewer.locator('[data-mail-key="newest"]');
    const refreshViewer = () => viewer.evaluate(() => import('/app.js').then((m) => m.load()));
    const assertReturn = async (link, query) => {
      await link.focus();
      const position = await viewer.evaluate(() => window.scrollY);
      await viewer.keyboard.press('Enter');
      await viewer.press('#older', 'Enter');
      await newest.press('Enter');
      assert.ok(await focused(viewer.locator('#threadTitle')));
      await viewer.press('#returnMail', 'Enter');
      assert.ok(await focused(link));
      assert.equal(await viewer.inputValue('#mailSearch'), query);
      assert.ok(await viewer.isChecked('#onlyUnread'));
      assert.equal(await viewer.evaluate(() => window.scrollY), position);
    };
    await viewer.check('#onlyUnread');
    await viewer.fill('#mailSearch', 'mixed');
    const second = viewer.locator('#messages button').filter({ hasText: '#2 ·' });
    await assertReturn(second, 'mixed');
    assert.match(await viewer.textContent('#messages'), /Mixed results/);
    await viewer.press('#threads', 'Enter');
    await viewer.fill('#mailSearch', '#2');
    await viewer.locator('#threadsList button').filter({ hasText: '#2 ·' }).press('Enter');
    const implementation = viewer.locator('#messages article').filter({ hasText: 'Implementation report' });
    assert.match(await implementation.innerText(), /Revision aaaaaaaa · Playwright failed/);
    assert.ok(await implementation.locator('details p').isHidden());
    await implementation.locator('summary').press('Enter');
    assert.ok(await implementation.locator('details p').isVisible());
    assert.ok((await implementation.innerText()).includes('a'.repeat(40)));
    assert.ok(!(await implementation.textContent()).includes('/tmp/'));
    await viewer.press('#older', 'Enter');
    await viewer.press('#older', 'Enter');
    const viewRun = viewer.locator('#messages button').filter({ hasText: 'View run' });
    await assertReturn(viewRun, '#2');
    assert.ok(await viewer.isVisible('[data-mail-key="later"]'));
    // Push the origin beyond both previously loaded cursors while viewing
    // the run. The summary stays on page one, so only Return needs history.
    const displayedIds = () => viewer.locator('#messages article').evaluateAll((rows) =>
      rows.map((row) => row.dataset.messageId));
    const savedPage = await displayedIds();
    const savedKey = await viewRun.getAttribute('data-mail-key');
    const savedPosition = await viewRun.evaluate((link) => link.getBoundingClientRect().top);
    await viewer.keyboard.press('Enter');
    assert.ok(await focused(viewer.locator('#messages article').first()));
    await viewer.focus('#threadTitle');
    for (let index = 0; index < 401; index++) {
      report.events.push({
        time: new Date(Date.parse(started) + (600 + index) * 1000).toISOString(),
        number: 2, status: 'running', stage: 'triage',
      });
    }
    writeFileSync(join(dir, 'latest.json'), JSON.stringify(report));
    await refreshViewer();
    assert.ok(await viewer.isVisible('#moreHistory'));
    const historyRequests = () => routes.filter((url) => url === origin + '/api/history').length;
    const beforeReturn = historyRequests();
    await viewer.press('#returnMail', 'Enter');
    await viewer.waitForSelector('[data-mail-key="' + savedKey + '"]:focus');
    assert.ok(historyRequests() > beforeReturn);
    assert.ok(await focused(viewRun));
    assert.equal(await viewRun.getAttribute('data-mail-key'), savedKey);
    assert.equal(await viewer.inputValue('#mailSearch'), '#2');
    assert.ok(await viewer.isChecked('#onlyUnread'));
    const restoredPosition = await viewRun.evaluate((link) => link.getBoundingClientRect().top);
    assert.ok(Math.abs(restoredPosition - savedPosition) <= 1);
    assert.deepEqual(await displayedIds(), savedPage);
    assert.ok(await viewer.isVisible('[data-mail-key="later"]'));

    // Start with one cursor. The keyboard scenario loaded earlier history,
    // which would otherwise include the neighbors before Return is tested.
    await viewer.reload();
    await viewer.waitForSelector('#threadsList button');
    await viewer.check('#onlyUnread');
    await viewer.fill('#mailSearch', 'attempted');
    await viewer.press('#batches', 'Enter');
    const runPage = await displayedIds();
    assert.equal(runPage.length, 20);
    // Simulate a pointer click that leaves focus on a different button.
    await jump.focus();
    const pointerTop = await second.evaluate((link) => {
      link.scrollIntoView({ block: 'center' });
      link.addEventListener('mousedown', (event) => event.preventDefault(), { once: true });
      link.addEventListener('click', () => {
        window.focusAtClick = document.activeElement.dataset.mailKey;
      }, { capture: true, once: true });
      return link.getBoundingClientRect().top;
    });
    const otherKey = await jump.getAttribute('data-mail-key');
    const pointerKey = await second.getAttribute('data-mail-key');
    await second.click();
    assert.equal(await viewer.evaluate(() => window.focusAtClick), otherKey);
    assert.notEqual(pointerKey, otherKey);
    assert.match(await viewer.textContent('#threadTitle'), /#2 ·/);
    await viewer.focus('#threadTitle');
    // Leave the saved run at the final cursor slot with its neighbors on
    // the next page. The destination thread itself starts beyond that cursor.
    for (let index = 1; index <= 199; index++) {
      const later = new Date(Date.parse(report.finished) + index * 60000).toISOString();
      writeFileSync(join(dir, later.replaceAll(':', '-') + '.json'), JSON.stringify({
        binding: fingerprint, started: later, finished: later, items: [],
      }));
    }
    const beforeBoundaryRefresh = historyRequests();
    await refreshViewer();
    assert.equal(historyRequests(), beforeBoundaryRefresh);
    assert.ok(await viewer.isVisible('#moreHistory'));
    const beforeBoundaryReturn = historyRequests();
    await viewer.press('#returnMail', 'Enter');
    await viewer.waitForSelector('[data-mail-key="' + pointerKey + '"]:focus');
    assert.ok(historyRequests() > beforeBoundaryReturn);
    assert.deepEqual(await displayedIds(), runPage);
    assert.ok(await focused(second));
    assert.equal(await viewer.inputValue('#mailSearch'), 'attempted');
    assert.ok(await viewer.isChecked('#onlyUnread'));
    const pointerRestored = await second.evaluate((link) => link.getBoundingClientRect().top);
    assert.ok(Math.abs(pointerRestored - pointerTop) <= 1);
    await viewer.uncheck('#onlyUnread');
    await viewer.fill('#mailSearch', '');
    await viewer.press('#batches', 'Enter');
    assert.ok(!await viewer.locator('a[href^="https:"]').count());
    await viewer.check('#onlyUnread');
    viewer.once('dialog', (dialog) => dialog.accept());
    await viewer.click('#markAll');
    await viewer.waitForFunction(() => document.querySelector('#unread').textContent === '0');
    assert.equal(await viewer.locator('#messages article').count(), 0);
    assert.match(await viewer.textContent('#mailStatus'), /1 need input/);
    await viewer.uncheck('#onlyUnread');
    await viewer.waitForSelector('#messages article');
    for (const width of [390, 1360]) {
      await viewer.setViewportSize({ width, height: 844 });
      assert.ok(await viewer.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    assert.ok(routes.every((url) => url.startsWith(origin + '/')));
    assert.ok(routes.includes(origin + '/api/history'));
    assert.ok(routes.every((url) => !url.includes('/api/') ||
      /\/api\/(status|history|alerts|read-all)$/.test(url)));
    // A stale tab must stay in the offline view even on a mismatched snapshot.
    const navigations = [];
    viewer.on('framenavigated', (frame) => navigations.push(frame.url()));
    await viewer.route('**/api/status', (route) => route.fulfill({ json: { offline: false } }));
    await refreshViewer();
    await viewer.waitForSelector('#offline:visible');
    await viewer.unroute('**/api/status');
    await refreshViewer();
    await viewer.waitForSelector('#offline', { state: 'hidden' });

    // Replace the server on the same port with the same profile binding.
    const viewerPort = offline.address().port;
    await new Promise((resolve) => offline.close(resolve));
    replacement.listen(viewerPort, '127.0.0.1');
    await once(replacement, 'listening');
    const denied = viewer.waitForResponse(origin + '/api/status');
    await refreshViewer();
    assert.equal((await denied).status(), 403);
    await viewer.waitForSelector('#offline:visible');
    await refreshViewer();
    const write = await fetch(origin + '/api/alerts', {
      method: 'POST',
      headers: {
        origin, 'content-type': 'application/json', 'x-automation': 'offline-inbox', 'x-profile': fingerprint,
      },
      body: '{"enabled":true}',
    });
    assert.equal(write.status, 403);
    assert.ok(await viewer.isVisible('#viewer'));
    assert.ok(await viewer.isHidden('#start'));
    assert.deepEqual(navigations, []);
    assert.deepEqual(connectedCalls, []);
    await viewer.close();
  } finally {
    if (replacement.listening) replacement.close();
    if (offline.listening) offline.close();
    rmSync(dir, { recursive: true, force: true });
  }
  assert.deepEqual(errors, []);
  console.log(
    'Isolated UI passed: keyboard, queue, settings, start, stage timing, local checks, clarification, responsive layout, reduced motion, offline recovery, pause, resume, stop after issue, stop now',
  );
} finally {
  await browser?.close();
  fixture.close();
}
