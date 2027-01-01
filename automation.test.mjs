import { fingerprint } from './settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { select, dependencies } from './issue-selector.mjs';
import { options } from './options.mjs';
import { remaining, monitor, selectModels, parsePower, checkPower } from './budget-monitor.mjs';
import { slack, slackTeam, slackChannel, provisionEnv, readSlackSettings, sendThread } from './reporter.mjs';
import { slackThreads, threadMessage } from './slack-threads.mjs';
import { passedLocally, Github, verifyPR, verifyVerdict, cleanReport, web, repo } from './github.mjs';
import { captureClaim, processIssue } from './workflow.mjs';
import { reportSaver, restoreReview, checkLaunch } from './runner.mjs';
import { allowedFile } from './workspace.mjs';
import { prepareReview, prepareRebase, queueRebase, withRebases, consumePin } from './resume-issue.mjs';
import { restoredConfig, checkpointStatus } from './run-controls.mjs';
import { startArgs, serverFor, issueView, launchArgs } from './dashboard.mjs';

const issue = (n, priority = 1) => ({
  number: n,
  title: 'Feature',
  body: 'Epic #4 · scope',
  state: 'open',
  labels: [{ name: 'P' + priority + ': Task' }, { name: 'automation:ready' }],
});
const config = options(['--minutes', '90', '--reserve', '20', '--battery', '30']);
const snap = {
  rateLimitsByLimitId: {
    codex: { secondary: { windowDurationMins: 10080, usedPercent: 28, resetsAt: 3900000000 } },
  },
};
test('user limits are percentages remaining, defaults are conservative', () => {
  assert.equal(config.maxHours, 1.5);
  assert.equal(config.stopAtPercent, 20);
  assert.equal(config.startAbovePercent, 25);
  assert.equal(options([]).stopAtPercent, 60);
  assert.equal(options([]).maxHours, 8);
  assert.equal(options([]).slack, false);
  for (const args of [
    ['--minutes', '0'],
    ['--battery', 'NaN'],
    ['--reserve', '0'],
    ['--minutes', '8', '--hours', '1'],
    ['--issues', '-9'],
    ['--queue', '12;echo'],
  ])
    assert.throws(() => options(args));
});
test('missing and stale weekly snapshots stop work, including when other windows exist', () => {
  assert.equal(remaining(snap), 72);
  assert.throws(() => remaining({ rateLimits: { primary: { windowDurationMins: 300, usedPercent: 0 } } }));
  assert.throws(() => remaining(snap, 4000000000000));
  assert.deepEqual(selectModels(['gpt-6.2-sol', 'gpt-6-astra', 'gpt-6.3-astra']), {
    Astra: 'gpt-6.3-astra',
    Sol: 'gpt-6.2-sol',
  });
  assert.throws(() => selectModels(['gpt-6.2-sol']));
});
test('Sol uses high effort for coding and rechecks while Astra keeps medium effort', async () => {
  const { modelArgs } = await import('./worker.mjs');
  const models = selectModels(['gpt-6.2-sol', 'gpt-6.3-astra']);
  for (const stage of ['implement', 'fix', 'recheck'])
    assert.deepEqual(modelArgs(stage, models), ['--model', models.Sol, '--effort', 'high']);
  for (const stage of ['triage', 'review'])
    assert.deepEqual(modelArgs(stage, models), ['--model', models.Astra, '--effort', 'medium']);
});
test('only confirmed external power lifts the battery floor, even when charging is paused', () => {
  const line = ' -InternalBattery-0 (id=7)\t12%; not charging; present: true';
  const ac = parsePower("Now drawing from 'AC Power'\n" + line);
  assert.deepEqual(ac, { battery: 12, onAC: true });
  checkPower(ac, 30);
  for (const header of ["Now drawing from 'Battery Power'", 'Unknown', 'AC Power', '']) {
    const power = parsePower(header + '\n' + line);
    assert.equal(power.onAC, false);
    assert.throws(() => checkPower(power, 30), /threshold/);
  }
  assert.throws(() => parsePower("Now drawing from 'AC Power'"), /unavailable/);
  assert.throws(() => parsePower(line.replace('12%', '101%')), /unavailable/);
  assert.throws(() => checkPower(null, 30), /unavailable/);
});

test('low battery allows start and work on AC until unplugged, without bypassing usage limits', async () => {
  for (const [onAC, left, starting, reason] of [
    [false, 90, false, /Battery threshold/],
    [true, 20, false, /Weekly usage/],
    [true, 25, true, /Weekly usage/],
    [true, null, false, /usage unavailable/],
  ]) {
    const control = new AbortController();
    const report = {};
    let power = parsePower("Now drawing from 'AC Power'\n -InternalBattery-0 (id=7) 10%; charging");
    let usage = 90;
    const client = { read: async () => usage, power: async () => power };
    const m = monitor(client, config, control, report, () => {});
    try {
      await m.refresh(true);
      await m.refresh(false);
      assert.equal(report.onAC, true);
      assert.equal(report.batteryPercent, 10);
      power = { battery: 10, onAC };
      usage = left;
      await assert.rejects(m.refresh(starting), reason);
      assert.equal(control.signal.aborted, true);
      assert.equal(report.onAC, onAC);
    } finally {
      m.close();
    }
  }
});
test('battery, missing usage, weekly reserve and start buffer abort at boundary', async () => {
  for (const [left, mac, start, stop] of [
    [20, 90, false, true],
    [25, 90, true, true],
    [25, 90, false, false],
    [26, 30, false, true],
    [26, 31, true, false],
    [null, 80, false, true],
  ]) {
    const c = new AbortController();
    const client = { read: async () => left, power: async () => ({ battery: mac, onAC: false }) };
    const m = monitor(client, config, c, {}, () => {});
    try {
      if (stop) await assert.rejects(m.refresh(start));
      else await m.refresh(start);
      assert.equal(c.signal.aborted, stop);
    } finally {
      m.close();
    }
  }
});
test('dependency lists preserve every local ID once and leave related issues out', () => {
  assert.deepEqual(dependencies('Mentions #1 and depends on #2 in prose.'), []);
  assert.deepEqual(dependencies(' - **Depends on:** #3, #5, and #7.\r\n* Depends on #5 and #9'), [3, 5, 7, 9]);
  assert.deepEqual(dependencies('**Depends on**: #12,#13\nDEPENDS ON #14.'), [12, 13, 14]);
  assert.deepEqual(dependencies('- **Depends on #12, #13**'), [12, 13]);
  assert.deepEqual(dependencies('Depends on #1, #2 and #3. Related to #4'), [1, 2, 3]);
});
test('balanced dependency emphasis can end before punctuation or a related sentence', () => {
  for (const line of [
    '**Depends on #3**.',
    '*Depends on #3*.',
    '- **Depends on #3**. Related to #4',
    '**Depends on #3.**',
    '**Depends on #3.** Related to #4',
    '__Depends on #3__. Related to #4',
    '_Depends on #3._ Related to #4',
    '__Depends on__: #3',
    '**Depends on #3. Related to #4**',
  ]) assert.deepEqual(dependencies(line), [3], line);
  for (const suffix of ['. #4', '. Related to #4; #5', '. Related to org/repo#4', '*.', ' and #4'])
    assert.throws(() => dependencies('**Depends on #3**' + suffix), /Invalid dependency/, suffix);
});
test('separate declarations, headings and ordinary prose can follow a dependency', () => {
  assert.deepEqual(dependencies('Depends on #3\nDepends on #4'), [3, 4]);
  for (const text of ['And keep the example in #4.', 'Related to #4', '## Notes', '# Heading', 'Android support', '[Docs](../guide)'])
    assert.deepEqual(dependencies('Depends on #3\n' + text), [3], text);
});
test('malformed dependency lines cannot yield even a partial list', () => {
  for (const declaration of [
    'Depends on',
    'Depends on:',
    'Depends on ; #4',
    'Depends on #3. #4',
    'Depends on #3,',
    'Depends on #3,, #4',
    'Depends on #3 #4',
    'Depends on #3 or #4',
    'Depends on #3, #4beta',
    'Depends on #3. Related to #5; #4',
    '**Depends on #3.** Related to #5; #4',
    '_Depends on #4**.',
    '__Depends on:__ other/repo#4',
    'Depends on #3,\n#4',
    'Depends on #0',
    'Depends on #03',
    'Depends on #9007199254740993',
  ]) assert.throws(() => dependencies('Depends on #2\n' + declaration), /Invalid dependency/, declaration);
});
async function assertBlockedDeclaration(declaration, reason) {
  const done = { ...issue(3), state: 'closed', state_reason: 'completed' };
  const open = { ...issue(4), labels: [] };
  const task = { ...issue(11), body: 'Epic #1\n' + declaration };
  const issues = [done, open, task];
  const { ready, skipped } = select(issues);
  assert.deepEqual(ready, [], declaration);
  assert.match(skipped[0].reason, reason);
  const row = issueView(issues).find((i) => i.number === task.number);
  assert.equal(row.reason, skipped[0].reason);
  assert.equal(row.waitFor, undefined);
  const item = { number: task.number, checkpoint: { step: 'claim', authorized: true } };
  const context = { gh: {}, worker: () => assert.fail('Unexpected worker') };
  await assert.rejects(processIssue(item, task, context), reason);
}
test('wrapped prerequisites block selection and interrupted claims across line endings', async () => {
  for (const newline of ['\n', '\r\n', '\r']) {
    for (const tail of [
      'and #4', ', #4', '; #4', 'AND other/repo#4', '; other/repo#4', '#4', 'or #4',
      'and **#4**', '& #4', 'and https://github.com/other/repo/issues/4', 'and' + newline + '#4',
      '**and** #4', '_or_ other/repo#4', 'and issue #4', 'and [#4](./issue)',
      'and [the migration](https://github.com/org/repo/issues/4)',
      'and [migration](/org/repo/issues/4)', 'and [migration](../issues/4)', 'and [patch](../pull/4)',
      'and [migration]( https://github.com/org/repo/issues/4 )',
      'and # 4', 'and issue' + newline + '#4', 'and issues' + newline + '#4',
    ]) await assertBlockedDeclaration('Depends on #3' + newline + '  ' + tail, /Invalid dependency/);
  }
});
test('invalid dependencies block the picker and an interrupted claim before any lookup or worker', async () => {
  for (const [declaration, reason] of [
    ['Depends on #3; #4', /Invalid dependency/],
    ['Depends on other/repo#3', /local issue numbers/],
    ['Depends on #3, other/repo#4', /local issue numbers/],
    ['Depends on https://github.com/other/repo/issues/3', /local issue numbers/],
  ]) await assertBlockedDeclaration(declaration, reason);
});
test('valid local dependencies wait for every prerequisite and ignore related issues', () => {
  const done = { ...issue(3), state: 'closed', state_reason: 'completed' };
  const open = { ...issue(4), labels: [] };
  const task = { ...issue(11), body: 'Epic #1\nDepends on #3, #4' };
  const issues = [done, open, task];
  assert.equal(select(issues).skipped[0].reason, 'Unfinished dependency #4');
  for (const line of ['__Depends on #4__', '__Depends on:__ #4', '_Depends on_ #4']) {
    task.body = 'Epic #1\nDepends on #3\n' + line;
    assert.equal(select(issues).skipped[0].reason, 'Unfinished dependency #4');
  }
  task.body = 'Epic #1\n**Depends on #3**. Related to #4';
  assert.deepEqual(select(issues).ready, [task]);
});
test('selection honors priority, explicitly queued tasks, dependencies and approvals', () => {
  const tasks = [
    issue(12, 2),
    issue(10),
    issue(9),
    { ...issue(2), title: '[Decision] Approve prices' },
    { ...issue(4), title: '[Epic] Scope' },
    { ...issue(5), labels: [{ name: 'P1: High' }] },
    { ...issue(6), body: 'Epic #4\nDepends on #11' },
    { ...issue(7), body: 'Epic #4\nDepends on #8' },
    { ...issue(8), state: 'closed', state_reason: 'completed' },
    { ...issue(11), state: 'closed', state_reason: 'not_planned' },
  ];
  assert.deepEqual(
    select(tasks, new Set([9])).ready.map((i) => i.number),
    [7, 10, 12],
  );
});
test('local checks require both suites on the exact head', () => {
  const ci = {
    head: 'a',
    state: 'passed',
    steps: ['npm run check:docs', 'npm run check', 'npm run test:ui'],
  };
  assert.ok(passedLocally({ head: 'a', ci }));
  assert.ok(!passedLocally({ head: 'a', ci: { ...ci, steps: ['npm run check', 'npm run test:ui'] } }));
  assert.ok(!passedLocally({ head: 'b', ci }));
  assert.ok(!passedLocally({ head: 'a', ci: { ...ci, steps: ['npm run check'] } }));
  assert.ok(!passedLocally({ head: 'a', ci: { ...ci, state: 'failed' } }));
  for (const path of [
    '.github/workflows/check.yml',
    'tools/automated-development/runner.mjs',
    'apps/api/.env',
    'apps/api/package.json',
    'AGENTS.md',
    'docs/plan.md',
    'docs/features/../AGENTS.md',
    'docs/features/SKILL.md',
    'docs/features/agents.md',
    'docs/features/skill.md',
    'docs/features/.env',
    'docs/features/quote.js',
    'docs/features/unsafe/other.md',
    'docs/solutions/../PLAN.md',
    'docs/solutions/AGENTS.md',
    'docs/solutions/agents.md',
    'docs/solutions/SKILL.md',
    'docs/solutions/skill.md',
    'docs/solutions/.env',
    'docs/solutions/fix.mjs',
    'docs/solutions/nested/notes.md',
    'docs/solutions/unsafe--name.md',
    'apps/landing/build.mjs',
    '.agents/skills/automation-sol-code/SKILL.md',
    'scripts/check-docs.mjs',
  ])
    assert.equal(allowedFile(path), false);
  for (const file of [
    'apps/api/src/service.ts',
    'docs/README.md',
    'docs/features/booking-changes.md',
    'docs/solutions/README.md',
    'docs/solutions/extension-deadline-after-lock.md',
    'apps/landing/README.md',
    'apps/admin/README.md',
  ])
    assert.ok(allowedFile(file));
  assert.throws(() => cleanReport('[Automation][Astra][APPROVE] issue=3'));
});
test('the runner reads a private .env on demand without exporting or replacing credentials', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-slack-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, '.env');
  const before = process.env.SLACK_BOT_TOKEN;
  assert.throws(() => readSlackSettings(file), /private file/);
  provisionEnv(file);
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.throws(() => readSlackSettings(file), /Set SLACK_BOT_TOKEN/);
  writeFileSync(file, 'SLACK_BOT_TOKEN=xoxp-private-test-data');
  assert.throws(() => readSlackSettings(file), { message: /^Set SLACK_BOT_TOKEN (?!.*private-test-data)/ });
  writeFileSync(file, 'SLACK_BOT_TOKEN="xoxb-fixture"\nSLACK_NOTIFY_USER_ID=UTESTMEMBER\n');
  provisionEnv(file);
  assert.deepEqual(readSlackSettings(file), {
    token: 'xoxb-fixture',
    recipient: 'UTESTMEMBER',
    answers: false,
  });
  writeFileSync(file, 'SLACK_BOT_TOKEN=xoxb-fixture\nSLACK_NOTIFY_USER_ID=<!channel>\n');
  assert.throws(() => readSlackSettings(file), /SLACK_NOTIFY_USER_ID/);
  writeFileSync(file, 'SLACK_BOT_TOKEN=xoxb-rotated\n');
  assert.equal(readSlackSettings(file).token, 'xoxb-rotated');
  assert.ok(process.env.SLACK_BOT_TOKEN === before);
  symlinkSync(file, join(dir, 'alias'));
  assert.throws(() => readSlackSettings(join(dir, 'alias')), /private file/);
  chmodSync(file, 0o644);
  assert.throws(() => readSlackSettings(file), /private file/);
});
const ch = {
  context_team_id: slackTeam,
  name: 'agentic-development',
  id: slackChannel,
  is_member: true,
  is_channel: true,
  is_shared: false,
  is_pending_ext_shared: false,
  is_ext_shared: false,
  is_org_shared: false,
  is_archived: false,
};
test('Slack permits only the verified Automation channel, sends no arbitrary report detail', async () => {
  for (const [team, change, ok] of [
    [slackTeam, {}, true],
    ['different', {}, false],
    [slackTeam, { is_shared: true }, false],
    [slackTeam, { is_ext_shared: true }, false],
    [slackTeam, { context_team_id: 'other' }, false],
    [slackTeam, { id: 'other' }, false],
    [slackTeam, { connected_team_ids: ['other'] }, false],
  ]) {
    const posts = [];
    const api = async (method, data) => {
      if (method === 'auth.test') return { team_id: team, bot_id: 'b' };
      if (method === 'conversations.info') return { channel: { ...ch, ...change } };
      posts.push(data);
      return { channel: data.channel, ts: '1' };
    };
    const call = slack(
      slackChannel,
      { items: [{ number: 5, status: 'blocked', reason: 'private detail' }], skipped: [] },
      api,
    );
    if (ok) {
      await call;
      assert.ok(!posts[0].text.includes('private detail'));
    } else await assert.rejects(call);
    assert.equal(posts.length, Number(ok));
  }
});
test('dashboard rejects foreign origins, missing markers and invalid run arguments', async () => {
  let calls = 0;
  const server = serverFor(
    {
      action() {
        calls++;
      },
    },
    0,
  );
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    for (const foreign of ['https://other.example', origin]) {
      const res = await fetch(origin + '/api/start', {
        method: 'POST',
        headers: {
          origin: foreign,
          'x-automation': foreign === origin ? 'missing' : 'dashboard',
          'content-type': 'application/json',
        },
        body: '{}',
      });
      assert.equal(res.status, 403);
    }
    assert.equal(calls, 0);
    const stale = await fetch(origin + '/api/stop', {
      method: 'POST',
      headers: { origin, 'x-automation': 'dashboard', 'x-profile': 'another-profile' },
      body: '{}',
    });
    assert.equal(stale.status, 403);
    assert.equal(calls, 0);
    const profile = {
      origin,
      'content-type': 'application/json',
      'x-automation': 'dashboard',
      'x-profile': fingerprint,
    };
    for (const route of ['answer', 'read', 'alerts', 'history']) {
      for (const headers of [
        { ...profile, origin: 'https://other.example' },
        { ...profile, 'x-profile': 'stale' },
        { ...profile, 'x-automation': '' },
        { ...profile, 'content-type': 'text/plain' },
      ]) {
        const denied = await fetch(origin + '/api/' + route, { method: 'POST', headers, body: '{}' });
        assert.ok([403, 404].includes(denied.status));
      }
    }
    const oversized = await fetch(origin + '/api/answer', {
      method: 'POST', headers: profile, body: JSON.stringify({ answer: 'a'.repeat(2048) }),
    });
    assert.equal(oversized.status, 400);
    assert.equal(calls, 0);
    const ok = await fetch(origin + '/api/stop', {
      method: 'POST',
      headers: {
        origin,
        'content-type': 'application/json',
        'x-automation': 'dashboard',
        'x-profile': fingerprint,
      },
      body: '{}',
    });
    assert.equal(ok.status, 200);
    assert.equal(calls, 1);
    assert.throws(() => startArgs({ minutes: '10 --anything' }));
  } finally {
    server.close();
  }
});
function fixture(verdicts, autoMerge = true, maxRounds = config.maxRounds, merge = 'squash') {
  const i = issue(11),
    item = { number: 11 },
    notes = [],
    calls = [],
    commits = [];
  const gh = new Github();
  let pr,
    main = 'a'.repeat(40);
  const tested = [],
    reviews = [],
    fixes = [];
  const advance = (sha = 'b'.repeat(40)) => {
    main = sha;
    if (pr) pr.base.sha = sha;
  };
  gh.issue = async (n) => (n === 11 ? structuredClone(i) : { ...issue(4), title: '[Epic] Parent' });
  gh.comments = async (n) => notes.filter((c) => c.n === n);
  gh.list = async () => [];
  gh.queuedByOwner = async () => 'github:1';
  gh.setState = async (n, next) => {
    i.labels.splice(1);
    if (next) i.labels.push({ name: 'automation:' + next });
  };
  gh.api = async (path, method, body) => {
    if (method === 'POST' && path.endsWith('/comments')) {
      const c = {
        id: notes.length + 1,
        body: body.body,
        html_url: web + '/note/' + notes.length,
        user: { login: 'test-owner' },
        n: Number(path.split('/')[1]),
        created_at: 1,
        updated_at: 1,
      };
      notes.push(c);
      return c;
    }
    if (path.startsWith('issues/comments/'))
      return notes.find((c) => c.id === Number(path.split('/').at(-1)));
    if (path === 'pulls') {
      pr = {
        number: 45,
        title: body.title,
        body: body.body,
        draft: body.draft,
        state: 'open',
        user: { login: 'test-owner' },
        html_url: web + '/pull/45',
        mergeable: true,
        mergeable_state: 'unstable',
        head: { ref: item.branch, repo: { full_name: repo } },
        base: { ref: 'main', sha: main, repo: { full_name: repo } },
      };
      return pr;
    }
    if (path === 'pulls/45/merge') {
      assert.equal(body.sha, item.head);
      assert.equal(body.merge_method, 'squash');
      assert.equal(pr.draft, false);
      pr.merged = true;
      pr.merge_commit_sha = merge;
      i.state = 'closed';
      commits.push(item.head);
      return { merged: true, sha: merge };
    }
    if (path === 'commits/main') return { sha: merge };
    throw Error('Unexpected call ' + path);
  };
  gh.pr = async () => ({ ...pr, head: { ...pr.head, sha: item.head } });
  gh.list = async (path) => {
    assert.ok(!/actions|check-runs|status/.test(path));
    return [];
  };
  gh.ready = async () => {
    pr.draft = false;
  };
  gh.draft = async () => {
    assert.equal(pr.draft, false);
    pr.draft = true;
  };
  const workspace = {
    create(x) {
      x.base = 'a'.repeat(40);
      x.branch = 'codex/test';
    },
    publish(x) {
      x.head = String(x.round).repeat(40);
      return ['PLAN.md'];
    },
    test(item, minutes, progress) {
      assert.equal(pr.draft, true);
      assert.equal(item.ci, undefined);
      tested.push(item.head);
      progress('Playwright browser tests');
      return {
        state: 'passed',
        head: item.head,
        steps: ['npm run check:docs', 'npm run check', 'npm run test:ui'],
      };
    },
    currentMain: () => main,
    updateMain(x) {
      assert.equal(pr.draft, true);
      assert.equal(x.ci, undefined);
      x.base = main;
      x.head = String(x.round + 1).repeat(40);
      return ['PLAN.md'];
    },
    sync() {},
  };
  const worker = async (stage, context) => {
    calls.push(stage);
    if (stage === 'review') reviews.push(context);
    if (stage === 'fix') fixes.push(context);
    return {
      role: stage === 'triage' || stage === 'review' ? 'Astra' : 'Sol',
      status: stage === 'recheck' ? 'FIXES' : verdicts.shift(),
      report: 'Stage evidence',
    };
  };
  const start = async (hooks = {}) => {
    item.claim ??= await captureClaim(gh, i);
    return processIssue(item, structuredClone(i), {
      gh,
      workspace,
      worker,
      config: { ...config, autoMerge, maxRounds },
      refresh() {},
      save() {},
      ...hooks,
    });
  };
  return { start, item, calls, commits, notes, gh, workspace, advance, tested, reviews, fixes };
}
test('Astra → Sol → changes → fixes → fresh approval → one SHA-pinned merge', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'REQUEST_CHANGES', 'FIXES', 'APPROVE']);
  await f.start();
  assert.deepEqual(f.calls, ['triage', 'implement', 'review', 'fix', 'review']);
  assert.deepEqual(f.commits, ['2'.repeat(40)]);
  assert.equal(f.item.status, 'merged');
  assert.match(f.notes.at(-1).body, /\[Coordinator\]\[MERGED\]/);
});
test('main advancing during local checks replaces stale evidence and keeps the same draft', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE'], false, 1);
  const testHead = f.workspace.test;
  f.workspace.test = (...args) => {
    const result = testHead(...args);
    if (f.tested.length === 1) f.advance();
    return result;
  };
  await f.start();
  assert.deepEqual(f.tested, ['1'.repeat(40), '2'.repeat(40)]);
  assert.deepEqual(f.calls, ['triage', 'implement', 'recheck', 'review']);
  assert.equal(f.reviews[0].base, 'b'.repeat(40));
  assert.equal(f.reviews[0].ci.head, f.item.head);
  assert.equal(f.item.status, 'draft');
  assert.equal(f.item.pr, 45);
  assert.deepEqual(f.commits, []);
  assert.match(f.notes.at(-2).body, /Sol\]\[FIXES\].*round=2 head=222/);
});

test('main moving during implementation and a later Sol fix does not exhaust the fix allowance', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'REQUEST_CHANGES', 'FIXES', 'APPROVE'], true, 2);
  const publish = f.workspace.publish;
  f.workspace.publish = (x) => {
    f.advance((x.round === 1 ? 'b' : 'c').repeat(40));
    return publish(x);
  };
  await f.start();
  assert.deepEqual(f.tested, ['2'.repeat(40), '4'.repeat(40)]);
  assert.deepEqual(f.commits, ['4'.repeat(40)]);
  assert.equal(f.calls.filter((s) => s === 'fix').length, 1);
});

test('main moving during review invalidates the old verdict before it can be used', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE', 'APPROVE'], true, 1);
  const remote = f.workspace.currentMain;
  f.workspace.currentMain = () => {
    if (f.calls.at(-1) === 'review' && f.item.round === 1) f.advance();
    return remote();
  };
  await f.start();
  assert.deepEqual(
    f.reviews.map((r) => r.head),
    f.tested,
  );
  assert.equal(f.reviews.length, 2);
  assert.equal(f.notes.filter((c) => c.body.includes('[APPROVE]')).length, 1);
  assert.deepEqual(f.commits, ['2'.repeat(40)]);
});

test('repeated main advances through both merge gates restore the draft and require fresh Astra approval', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE', 'APPROVE', 'APPROVE'], true, 1);
  const gate = f.gh.verifyGate.bind(f.gh);
  f.gh.verifyGate = async (item, ready) => {
    if (!ready && item.round === 1) f.advance();
    if (ready && item.round === 2) f.advance('c'.repeat(40));
    return gate(item, ready);
  };
  await f.start();
  assert.deepEqual(f.tested, ['1'.repeat(40), '2'.repeat(40), '3'.repeat(40)]);
  assert.deepEqual(
    f.reviews.map((r) => r.ci.head),
    f.tested,
  );
  assert.deepEqual(f.commits, ['3'.repeat(40)]);
  assert.equal(f.notes.filter((c) => c.body.includes('[APPROVE]')).length, 3);
});

test('a clean update cannot reuse a pass, bypass an external review, or hide conflicts', async () => {
  for (const problem of ['conflict', 'stale', 'external', 'branch', 'failed']) {
    const f = fixture(['READY', 'IMPLEMENTED', 'FIXES', 'FIXES', 'FIXES']);
    const testHead = f.workspace.test;
    let original;
    f.workspace.test = (...args) => {
      const result = testHead(...args);
      if (!original) {
        original = result;
        f.advance();
        if (problem === 'external') f.gh.list = async () => [{}];
        if (problem === 'branch') {
          const read = f.gh.pr;
          f.gh.pr = async () => ({ ...(await read()), head: { ref: 'other' } });
        }
        if (problem === 'conflict')
          f.workspace.updateMain = () => {
            throw Error('Merge conflict with main');
          };
        return result;
      }
      if (problem === 'failed') return { ...result, state: 'failed', failed: 'test:ui' };
      return original;
    };
    await assert.rejects(f.start(), {
      message: {
        conflict: /Merge conflict/,
        stale: /different commit/,
        external: /External PR review/,
        branch: /PR scope/,
        failed: /exhausted all three/,
      }[problem],
    });
    assert.deepEqual(f.commits, []);
    assert.equal(
      f.notes.some((c) => c.body.includes('[APPROVE]')),
      false,
    );
  }
});

test('a rejected merge on a moving main gets a fresh review without retrying the stale SHA', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE', 'APPROVE'], true, 1);
  const api = f.gh.api;
  const attempted = [];
  f.gh.api = async (path, method, body) => {
    if (path === 'pulls/45/merge') {
      attempted.push(body.sha);
      if (attempted.length === 1) {
        f.advance();
        throw Error('Merge refused');
      }
    }
    return api(path, method, body);
  };
  await f.start();
  assert.deepEqual(attempted, f.tested);
  assert.deepEqual(f.commits, ['2'.repeat(40)]);
  assert.equal(f.reviews.length, 2);
});
test('a lost merge response and another commit on main do not cause a duplicate merge', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  const api = f.gh.api;
  f.gh.api = async (path, method, body) => {
    if (path === 'commits/main') return { sha: 'later' };
    if (path === 'compare/squash...later') return { merge_base_commit: { sha: 'squash' } };
    const reply = await api(path, method, body);
    if (path === 'pulls/45/merge') throw Error('Timeout after GitHub accepted the merge');
    return reply;
  };
  await f.start();
  assert.deepEqual(f.commits, ['1'.repeat(40)]);
  assert.equal(f.item.status, 'merged');
});
test('Slack gives a clear update or conflict message without exposing local paths', () => {
  const event = { number: 11, stage: 'update', status: 'running', round: 2 };
  assert.match(threadMessage(event, { number: 11, pr: 45 }), /Main advanced/);
  assert.match(threadMessage({ ...event, stage: 'recheck' }, { number: 11, pr: 45 }), /Sol is verifying/);
  const message = threadMessage({ ...event, status: 'blocked' }, { number: 11, pr: 45, conflict: true });
  assert.match(message, /Merge conflict/);
  assert.match(message, /PR #45/);
});

test('a previous local pass cannot approve a new revision, and failed infrastructure stops review', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'REQUEST_CHANGES', 'FIXES', 'APPROVE']);
  const run = f.workspace.test;
  let result;
  f.workspace.test = (...args) => (result ??= run(...args));
  await assert.rejects(f.start(), /different commit/);
  assert.deepEqual(f.commits, []);
  const g = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  g.workspace.test = async () => {
    throw Error('Local check timeout');
  };
  await assert.rejects(g.start(), /Local check timeout/);
  assert.deepEqual(g.calls, ['triage', 'implement']);
  assert.deepEqual(g.commits, []);
});
test('clarification, draft mode and attempt limit never merge', async () => {
  const a = fixture(['NEEDS_CLARIFICATION']);
  await a.start();
  assert.equal(a.item.status, 'needs-input');
  assert.deepEqual(a.calls, ['triage']);
  const d = fixture(['READY', 'IMPLEMENTED', 'APPROVE'], false);
  await d.start();
  assert.equal(d.item.status, 'draft');
  const x = fixture([
    'READY',
    'IMPLEMENTED',
    'REQUEST_CHANGES',
    'FIXES',
    'REQUEST_CHANGES',
    'FIXES',
    'REQUEST_CHANGES',
  ]);
  await assert.rejects(x.start(), /round limit/);
  for (const f of [a, d, x]) assert.deepEqual(f.commits, []);
});
test('stale head, edited comments, new discussion and failed checks prevent merge', async () => {
  const d = fixture(['READY', 'IMPLEMENTED', 'APPROVE'], false);
  await d.start();
  const expected = d.item.handoffs.filter((h) => h.n === 45);
  const comments = await d.gh.comments(45);
  verifyVerdict(d.item, expected, comments);
  assert.throws(() => verifyVerdict({ ...d.item, head: 'x' }, expected, comments));
  assert.throws(() => verifyVerdict(d.item, expected, [...comments, comments[0]]));
  comments[1].updated_at = 3;
  assert.throws(() => verifyVerdict(d.item, expected, comments));
  assert.throws(() => verifyPR({ state: 'closed' }, d.item));
  const f = fixture(['READY', 'IMPLEMENTED']);
  f.workspace.test = async (item) => ({ head: item.head, state: 'passed', steps: [] });
  await assert.rejects(f.start(), /Incomplete local verification/);
  assert.deepEqual(f.commits, []);
});

function failChecks(f, failures) {
  const testHead = f.workspace.test;
  f.workspace.test = (...args) => {
    const result = testHead(...args);
    const failed = failures.shift();
    return failed ? { ...result, state: 'failed', failed, failures: 'private evidence' } : result;
  };
}

test('Sol fixes each failed check before review and only a passing SHA can merge', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'FIXES', 'FIXES', 'FIXES', 'APPROVE'], true, 1);
  failChecks(f, ['check:docs', 'check', 'test:ui']);
  await f.start();
  assert.deepEqual(f.calls, ['triage', 'implement', 'fix', 'fix', 'fix', 'review']);
  assert.deepEqual(
    f.fixes.map((x) => x.testFix),
    [1, 2, 3],
  );
  assert.deepEqual(
    f.fixes.map((x) => x.ci.failed),
    ['check:docs', 'check', 'test:ui'],
  );
  assert.deepEqual(
    f.fixes.map((x) => x.ci.head),
    f.tested.slice(0, 3),
  );
  assert.equal(
    f.fixes.every((x) => x.ci.failures === 'private evidence' && x.previous),
    true,
  );
  assert.equal(
    f.notes.some((x) => x.body.includes('private evidence')),
    false,
  );
  assert.equal(f.tested.length, 4);
  assert.equal(f.reviews[0].head, f.tested[3]);
  assert.equal(f.item.reviewRound, 1);
  assert.deepEqual(f.commits, [f.tested[3]]);
  assert.match(
    threadMessage({ number: 11, stage: 'fix', status: 'running', testFix: 2 }, f.item),
    /test fix 2 of 3/,
  );
});

test('failure after three repairs blocks the draft without an Astra review even after a base update', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'FIXES', 'FIXES', 'FIXES']);
  failChecks(f, Array(6).fill('check'));
  const run = f.workspace.test;
  f.workspace.test = (...args) => {
    const result = run(...args);
    if (f.tested.length === 2) f.advance();
    return result;
  };
  await assert.rejects(f.start(), /exhausted all three/);
  assert.equal(f.fixes.length, 3);
  assert.equal(f.tested.length, 5);
  assert.deepEqual(f.reviews, []);
  assert.deepEqual(f.commits, []);
  assert.match(f.notes.at(-1).body, /Coordinator.*BLOCKED[\s\S]*npm run check/);
  assert.equal((await f.gh.pr(45)).draft, true);
});

test('a real change request opens a fresh test budget, with review limits still enforced', async () => {
  const f = fixture(
    [
      'READY',
      'IMPLEMENTED',
      'FIXES',
      'FIXES',
      'FIXES',
      'REQUEST_CHANGES',
      'FIXES',
      'FIXES',
      'REQUEST_CHANGES',
    ],
    true,
    2,
  );
  failChecks(f, ['check', 'check', 'check', null, 'test:ui']);
  await assert.rejects(f.start(), /Review round limit/);
  assert.deepEqual(
    f.fixes.map((x) => x.testFix),
    [1, 2, 3, 0, 1],
  );
  assert.equal(f.reviews.length, 2);
  assert.ok(f.reviews.every((x) => x.ci.state === 'passed'));
  assert.deepEqual(f.commits, []);
});

test('live worker activity exposes only categories', async () => {
  const { activity } = await import('./worker.mjs');
  assert.equal(
    activity(
      JSON.stringify({
        type: 'item.started',
        item: { type: 'command_execution', command: 'git diff private-data' },
      }),
    ),
    'Inspecting the Git changes',
  );
  assert.equal(
    activity(JSON.stringify({ type: 'item.completed', item: { type: 'reasoning', text: 'hidden' } })),
    undefined,
  );
  assert.equal(activity('unparsed private text'), undefined);
  const files = [];
  const changes = [
    'apps/api/test/services.test.cjs',
    '/work/packages/ui/checkout.tsx',
    '/outside/apps/api/test.ts',
    'apps/api/.env',
    'private/key.json',
    'apps/api/private/id.ts',
    'apps/api/<sensitive>.ts',
  ].map((path) => ({ path }));
  const label = activity(
    JSON.stringify({ type: 'item.completed', item: { type: 'file_change', status: 'completed', changes } }),
    '/work',
    files,
  );
  assert.equal(label, 'Edited project files');
  assert.deepEqual(files, ['apps/api/test/services.test.cjs', 'packages/ui/checkout.tsx']);
  assert.equal(
    activity(
      JSON.stringify({
        type: 'item.started',
        item: { type: 'command_execution', command: 'rg secret private', aggregated_output: 'hidden' },
      }),
    ),
    'Searching the codebase',
  );
});
test('runner heartbeat preserves the last real action, coalesces repeats and bounds the feed', async () => {
  const { recordActivity } = await import('./worker.mjs');
  const event = {};
  const item = { status: 'running', activity: 'Reading project files', lastActivity: 't1' };
  recordActivity(event, item);
  assert.ok(Date.parse(event.heartbeat));
  recordActivity(event, item);
  assert.equal(event.actions[0].time, 't1');
  recordActivity(event, { ...item, lastActivity: 't2' });
  assert.equal(event.actions.length, 1);
  assert.equal(event.actions[0].time, 't2');
  for (let n = 3; n <= 25; n++)
    recordActivity(event, { ...item, activity: 'Edited project files', lastActivity: 't' + n }, ['PLAN.md']);
  assert.equal(event.actions.length, 20);
  assert.equal(event.actions.at(-1).time, 't25');
  assert.deepEqual(event.actions.at(-1).files, ['PLAN.md']);
});
test('abort stops a running process without waiting for its timeout', async () => {
  const { run } = await import('./process.mjs');
  const c = new AbortController();
  const p = run(process.execPath, ['-e', 'setTimeout(()=>{},30000)'], { signal: c.signal });
  setTimeout(() => c.abort(Error('Usage guard triggered')), 50);
  await assert.rejects(p, /Usage guard triggered/);
});
test('changed scope stops before Sol', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  const read = f.gh.issue;
  f.gh.issue = async (n) => {
    const i = await read(n);
    if (n === 11 && f.calls.length) i.body += ' new scope';
    return i;
  };
  await assert.rejects(f.start(), /Issue changed/);
  assert.deepEqual(f.calls, ['triage']);
  assert.equal(f.commits.length, 0);
});

test('older page loads cannot overwrite confirmed queue writes', async () => {
  const { cached } = await import('./dashboard.mjs');
  const load = Promise.withResolvers();
  const cache = cached(30000, () => load.promise);
  const older = cache();
  cache.set(['confirmed']);
  load.resolve(['stale']);
  assert.deepEqual(await older, ['confirmed']);
  assert.deepEqual(await cache(), ['confirmed']);
});

test('Slack sends a pickup per issue and orders updates under its original parent only', async () => {
  const posts = [];
  const api = async (method, data) => {
    if (method === 'auth.test') return { team_id: slackTeam, bot_id: 'bot' };
    if (method === 'conversations.info') return { channel: ch };
    posts.push(data);
    return { channel: slackChannel, ts: posts.length + '.000001' };
  };
  const threads = slackThreads((e, i, p) => sendThread(e, i, p, api, { recipient: 'UTESTMEMBER' }), 0);
  const item = { number: 15, title: 'Billing', reason: 'private notes', handoffs: [] };
  const event = (stage, status = 'running', round) =>
    threads.enqueue({ number: item.number, stage, status, round }, item);
  event('claim');
  event('claim');
  event('triage');
  item.handoffs.push({
    n: 15,
    id: 123,
    body: '[Automation][Astra][NEEDS_CLARIFICATION] issue=15\n\n**Owner, which fields are required?**\nPrivate notes',
  });
  event('triage', 'needs-input');
  item.number = 17;
  event('claim');
  event('implement');
  item.pr = 42;
  event('local', 'running', 1);
  item.ci = { state: 'failed' };
  event('review', 'running', 1);
  event('fix', 'running', 2);
  event('local', 'running', 2);
  item.ci = { state: 'passed' };
  event('review', 'running', 2);
  event('merge', 'running', 2);
  event('merge', 'merged', 2);
  assert.equal(await threads.flush(), 0);
  assert.deepEqual(
    posts.map((p) => p.thread_ts),
    [undefined, '1.000001', '1.000001', undefined, ...Array(8).fill('4.000001')],
  );
  assert.ok(
    posts.every((p) => p.channel === slackChannel && !p.reply_broadcast && !/private notes/i.test(p.text)),
  );
  assert.equal(posts.filter((p) => p.text.includes('<@')).length, 1);
  assert.match(posts[2].text, /<@UTESTMEMBER>.*#15\.\nWhich fields are required\?/);
  assert.ok(posts[2].text.includes(web + '/issues/15#issuecomment-123'));
  assert.match(posts[6].text, /checks failed/);
  assert.match(posts[9].text, /checks passed/);
  assert.match(posts.at(-1).text, /Merged.*PR #42/);
});

test('thread replies cannot inject extra mentions, links or private reports', async () => {
  const event = { number: 11, stage: 'triage', status: 'needs-input' };
  const item = { number: 11, title: '<!channel>', handoffs: [] };
  assert.throws(() => threadMessage(event, item), /Missing clarification/);
  for (const question of [
    '<!here> notify <@UOTHERUSER>?',
    'Share https://example.org?',
    'Password is sensitive?',
    'x'.repeat(510) + '?',
  ]) {
    item.handoffs = [
      { id: 1, n: 11, body: '[Automation][Astra][NEEDS_CLARIFICATION] issue=11\n\n' + question },
    ];
    const text = threadMessage(event, item, '<!channel>');
    assert.ok(!text.includes(question) && !text.includes('<!channel>') && text.includes('#issuecomment-1'));
  }
  await assert.rejects(sendThread(event, item, undefined, undefined, {}), /Invalid Slack thread/);
  await assert.rejects(
    sendThread(event, item, '1.1', async () => ({ team_id: 'another', bot_id: 'b' }), {}),
    /non-Automation/,
  );
  await assert.rejects(
    sendThread(
      event,
      item,
      '1.1',
      async (method) =>
        method === 'auth.test'
          ? { team_id: slackTeam, bot_id: 'b' }
          : { channel: { ...ch, is_shared: true } },
      {},
    ),
    /unshared/,
  );
});

test('an unconfirmed pickup never creates standalone replies or breaks the next issue', async () => {
  const calls = [];
  const threads = slackThreads(async (e, i, parent) => {
    calls.push([e.number, parent]);
    if (e.number === 1) throw Error('network');
    return '2.2';
  }, 0);
  for (const number of [1, 2])
    for (const stage of ['claim', 'triage'])
      threads.enqueue({ number, status: 'running', stage }, { number });
  assert.equal(await threads.flush(), 2);
  assert.deepEqual(calls, [
    [1, undefined],
    [2, undefined],
    [2, '2.2'],
  ]);
});

async function archivedFixture(after = ['FIXES', 'APPROVE']) {
  const f = fixture(['READY', 'IMPLEMENTED', ...after]);
  await interruptAt(f, 'review');
  const { item, gh, workspace } = f;
  Object.assign(item, { title: 'Feature', stage: 'review', status: 'stopped', path: '/fake/pr' });
  delete item.checkpoint;
  const originalApi = gh.api,
    originalIssue = gh.issue;
  const old = '2026-12-23T00:00:00Z';
  const updated = '2026-12-24T00:00:00Z';
  const edit = { lastEditedAt: old, updatedAt: updated };
  for (const c of f.notes) c.updated_at = c.created_at = updated;
  gh.api = (path, ...rest) =>
    path === 'graphql' ? { data: { repository: { issue: edit } } } : originalApi(path, ...rest);
  gh.issue = async (n) => ({ ...(await originalIssue(n)), updated_at: n === 11 ? updated : old });
  gh.issues = async () => [await gh.issue(11)];
  const events = ['labeled', 'unlabeled'].map((event) => ({
    event,
    actor: { login: 'test-owner' },
    created_at: old,
    label: { name: 'automation:ready' },
  }));
  gh.list = async (path) =>
    path === 'pulls?state=open' ? [await gh.pr(45)] : path === 'issues/11/events' ? events : [];
  workspace.verifyRecovery = async (i) => assert.equal(i.path, '/fake/pr');
  workspace.git = async () => {};
  workspace.validateDiff = async () => ['PLAN.md'];
  workspace.create = () => assert.fail('Created another worktree');
  const read = () => new Map([[11, item]]);
  const prepare = () => prepareReview(gh, workspace, 11, item.head, read);
  return { ...f, read, prepare, edit, events };
}

test('Resume targets the archived draft only with current settings and no ready issues', async () => {
  const f = await archivedFixture();
  const rows = issueView(await f.gh.issues(), f.read());
  assert.equal(rows[0].resumeHead, f.item.head);
  const body = {
    number: 11,
    head: f.item.head,
    minutes: 30,
    reserve: 20,
    battery: 12,
    rounds: 2,
    issues: 10,
    autoMerge: false,
    slack: false,
  };
  const cfg = options(launchArgs('resume-issue', body, rows));
  for (const c of [cfg, restoredConfig(cfg)]) {
    assert.equal(c.maxIssues, 1);
    assert.equal(c.resumeIssue, 11);
    assert.equal(c.resumeHead, body.head);
    assert.equal(c.autoMerge, false);
    assert.equal(c.maxHours, 0.5);
  }
  assert.throws(() => launchArgs('resume-issue', { ...body, head: 'b'.repeat(40) }, rows));
  assert.throws(() => launchArgs('resume-issue', body, []));
  assert.throws(() => options(['--resume-issue', '11@bad']));
  assert.throws(() => options(['--resume-issue', '11@' + body.head, '--resume']));
});

test('Resume checkpoints the verified draft once before reporting new stage transitions', async () => {
  const { gh, workspace, item, read } = await archivedFixture();
  const report = { items: [], events: [] };
  const checkpoints = [];
  const stages = [];
  const save = reportSaver(report, () => checkpoints.push(structuredClone(report)), (message) => stages.push(message));
  const config = { resumeIssue: item.number, resumeHead: item.head };
  const signal = new AbortController().signal;
  const recovery = { gh, workspace, config, signal, report, save, read };
  await assert.rejects(restoreReview({ ...recovery, config: { ...config, resumeHead: 'f'.repeat(40) } }));
  await assert.rejects(restoreReview({ ...recovery, signal: AbortSignal.abort() }), { name: 'AbortError' });
  assert.deepEqual(report.items, []);
  assert.deepEqual(checkpoints, []);
  await restoreReview(recovery);
  assert.equal(checkpoints.length, 1);
  const [saved] = checkpoints[0].items;
  assert.equal(saved.head, item.head);
  assert.equal(saved.checkpoint.step, 'local');
  assert.equal(saved.checkpoint.authorized, true);
  assert.equal(saved.status, 'stopped');
  assert.equal(checkpoints[0].items.length, 1);
  assert.deepEqual(checkpoints[0].events, []);
  assert.deepEqual(stages, []);
  report.items[0].status = 'running';
  save();
  save();
  assert.deepEqual(stages, ['#11 local running']);
  assert.equal(report.events.length, 1);
});

test('Resume rechecks the existing PR and routes a failed check to Sol before Astra', async () => {
  const f = await archivedFixture();
  const prepared = await f.prepare();
  assert.equal(prepared.ci, undefined);
  assert.equal(prepared.checkpoint.step, 'local');
  delete f.item.ci;
  Object.assign(f.item, prepared, { status: 'running' });
  const test = f.workspace.test;
  let first = true;
  f.workspace.test = (...args) => {
    if (!first) return test(...args);
    first = false;
    return { head: f.item.head, state: 'failed', failed: 'check', failures: ['Example assertion failed'] };
  };
  await f.start();
  assert.deepEqual(f.calls, ['triage', 'implement', 'fix', 'review']);
  assert.equal(f.fixes[0].testFix, 1);
  assert.deepEqual(f.commits, ['2'.repeat(40)]);
  assert.equal(f.item.pr, 45);
  assert.equal(f.item.status, 'merged');
});

test('Resume rejects stale evidence before a worker or write', async () => {
  for (const change of [
    (f) => (f.edit.lastEditedAt = '2026-12-25T00:00:00Z'),
    (f) => (f.events[0].actor.login = 'other'),
    (f) => (f.item.status = 'blocked'),
    (f) => (f.item.checkpoint = { step: 'review' }),
    (f) => (f.item.prTitle = 'changed'),
    (f) => (f.notes.find((c) => c.n === 45).body = 'edited'),
    (f) =>
      (f.workspace.verifyRecovery = () => {
        throw Error('dirty checkout');
      }),
    (f) =>
      f.notes.push({ n: 11, id: 789, user: { login: 'test-owner' }, updated_at: '2026-12-25T00:00:00Z' }),
  ]) {
    const f = await archivedFixture();
    change(f);
    const before = structuredClone(f.notes);
    await assert.rejects(f.prepare());
    assert.deepEqual(f.notes, before);
    assert.deepEqual(f.calls, ['triage', 'implement']);
    assert.deepEqual(f.commits, []);
  }
});

function interruptAt(f, step) {
  return assert.rejects(
    f.start({
      boundary() {
        if (f.item.checkpoint.step === step) throw Error('Pause requested');
      },
    }),
    /Pause requested/,
  );
}

test('a finished legacy stopped review allows Start and targeted PR recovery only as history', async () => {
  const { item } = await archivedFixture();
  const time = new Date().toISOString();
  const prior = JSON.parse(JSON.stringify({ started: time, finished: time, items: [item] }));
  const read = () => undefined;
  assert.equal(checkpointStatus(prior, false, read).mode, 'idle');
  for (const args of [[], ['--resume-issue', '11@' + item.head]])
    assert.deepEqual(checkLaunch(options(args), prior, read).items, []);
  assert.throws(() => checkLaunch(options(['--resume']), prior, read), /No suspended/);
  assert.throws(() => checkLaunch(config, { ...prior, protocol: 1 }, read), /finished/);
  prior.items[0].handoffs = [];
  assert.throws(() => checkLaunch(config, prior, read), /finished/);
});

test('admission accepts serialized saves across a complete fixture including interrupted delivery', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE'], true, config.maxRounds, 'e'.repeat(40));
  const read = () => undefined;
  const report = checkLaunch(config, undefined, read);
  Object.assign(f.item, { status: 'running', stage: 'claim' });
  report.items.push(f.item);
  const create = f.workspace.create;
  f.workspace.create = item => { create(item); item.path = '/fixture'; };
  const steps = new Set();
  await f.start({
    save() {
      const snapshot = JSON.parse(JSON.stringify(report));
      const step = snapshot.items[0].checkpoint?.step;
      steps.add(step);
      assert.equal(checkpointStatus(snapshot, false, read).mode, 'interrupted', step);
    },
  });
  for (const step of ['claim', 'triage', 'decision', 'code', 'publish', 'draft',
    'local', 'checked', 'review', 'verdict', 'merge', 'merged']) assert.ok(steps.has(step), step);
});

test('restart at each stage uses one draft, one set of comments and a single approved merge', async () => {
  for (const step of ['triage', 'code', 'local', 'checked', 'review', 'merge']) {
    const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
    await interruptAt(f, step);
    assert.deepEqual(f.commits, []);
    const before = structuredClone(f.item);
    Object.assign(f.item, before);
    await f.start();
    assert.deepEqual(f.calls, ['triage', 'implement', 'review'], step);
    assert.equal(f.tested.length, 1);
    assert.equal(f.notes.length, 6);
    assert.equal(f.item.pr, 45);
    assert.equal(f.item.status, 'merged');
    assert.equal(f.commits.length, 1);
  }
});

test('an interrupted local check reruns on its exact revision without spending a test fix', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  const run = f.workspace.test;
  f.workspace.test = () => {
    throw Error('Stop now');
  };
  await assert.rejects(f.start(), /Stop now/);
  assert.equal(f.item.checkpoint.step, 'local');
  f.workspace.test = run;
  await f.start();
  assert.equal(f.item.testFix, 0);
  assert.deepEqual(f.tested, f.commits);
});

test('resume after a test failure keeps the same fix budget and PR', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'FIXES', 'APPROVE']);
  failChecks(f, ['check']);
  await assert.rejects(
    f.start({
      boundary() {
        if (f.item.testFix === 1 && f.item.checkpoint.step === 'code') throw Error('Pause');
      },
    }),
    /Pause/,
  );
  await f.start();
  assert.deepEqual(f.calls, ['triage', 'implement', 'fix', 'review']);
  assert.equal(f.fixes[0].ci.failed, 'check');
  assert.equal(f.item.testFix, 1);
  assert.equal(f.item.reviewRound, 1);
  assert.equal(f.item.pr, 45);
});

test('saved approval cannot merge changed discussion, changed scope or an unverified head', async () => {
  for (const mutate of [
    (f) => f.notes.at(-1).updated_at++,
    (f) => f.notes.push({ n: 45, id: 999 }),
    (f) => (f.item.checkpoint.scope = 'changed'),
    (f) => (f.item.head = '123'),
    (f) => (f.item.ci.head = 'different'),
  ]) {
    const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
    await interruptAt(f, 'merge');
    mutate(f);
    await assert.rejects(f.start());
    assert.equal(f.commits.length, 0);
  }
});

test('a newer main invalidates a paused approval and repeats checks and review', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE', 'APPROVE']);
  await interruptAt(f, 'merge');
  f.advance();
  await f.start();
  assert.deepEqual(f.calls, ['triage', 'implement', 'review', 'recheck', 'review']);
  assert.deepEqual(f.tested, ['1'.repeat(40), '2'.repeat(40)]);
  assert.deepEqual(f.commits, ['2'.repeat(40)]);
});

test('a lost comment acknowledgement is recovered without a second post', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  const handoff = f.gh.handoff.bind(f.gh);
  f.gh.handoff = async (...args) => {
    const url = await handoff(...args);
    if (args[2] === 'IMPLEMENTED') {
      f.item.handoffs.pop();
      throw Error('Crash after posting');
    }
    return url;
  };
  await assert.rejects(f.start(), /Crash after posting/);
  await f.start();
  assert.equal(f.notes.filter((c) => c.body.includes('[IMPLEMENTED]')).length, 1);
  assert.equal(f.commits.length, 1);
});

test('restart completes bookkeeping for an accepted squash without a second merge', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  let once = true;
  await assert.rejects(
    f.start({
      save() {
        if (once && f.item.checkpoint?.step === 'merged') {
          once = false;
          throw Error('Stopped after merge');
        }
      },
    }),
    /Stopped after merge/,
  );
  f.item.checkpoint.step = 'merge';
  delete f.item.merge;
  await f.start();
  assert.equal(f.item.status, 'merged');
  assert.equal(f.commits.length, 1);
  assert.equal(f.notes.filter((c) => c.body.includes('[MERGED]')).length, 1);
});

test('a draft created before an interrupted response is adopted on its matching branch only', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  const api = f.gh.api;
  let creates = 0;
  f.gh.api = async (path, ...args) => {
    const result = await api(path, ...args);
    if (path === 'pulls') {
      creates++;
      throw Error('Interrupted after create');
    }
    return result;
  };
  await assert.rejects(f.start(), /Interrupted after create/);
  assert.equal(f.item.pr, undefined);
  f.gh.list = async (path) => (path === 'pulls?state=open' ? [await f.gh.pr(45)] : []);
  await f.start();
  assert.equal(creates, 1);
  assert.equal(f.item.pr, 45);
  assert.equal(f.commits.length, 1);
});

test('existing live worker prevents resuming interrupted edits', async () => {
  const f = fixture(['READY', 'IMPLEMENTED', 'APPROVE']);
  await interruptAt(f, 'code');
  f.item.workerPid = process.pid;
  await assert.rejects(f.start(), /still running/);
  assert.deepEqual(f.calls, ['triage']);
});

test('queue a resolved conflict for the next run only and check the exact draft again', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'automation-queue-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const f = await archivedFixture(['APPROVE']);
  const { item, gh, workspace } = f;
  await gh.handoff(
    item,
    'Coordinator',
    'BLOCKED',
    'Main has merge conflicts. See report, head ' + item.head + '.',
  );
  Object.assign(item, { stage: 'update', label: 'blocked', status: 'blocked', conflicts: ['PLAN.md'] });
  const saved = structuredClone(item);
  const read = () => new Map([[11, saved]]);
  const transition = gh.setState;
  gh.setState = async (n, label, expected) => {
    if (expected) assert.equal((await gh.issue(n)).labels.at(-1).name, 'automation:' + expected);
    await transition(n, label);
    f.events.push({ ...f.events[0], label: { name: 'automation:' + label } });
    return gh.issue(n);
  };
  await gh.setState(11, 'blocked', 'review');
  const head = 'c'.repeat(40);
  const flag = '11@' + head;
  assert.equal(options(['--queue-rebase', flag]).rebaseHead, head);
  assert.throws(() => options(['--queue-rebase', '11@bad']));
  assert.throws(() => options(['--queue-rebase', flag, '--resume']));
  workspace.git = async (_, cmd) => (cmd === 'show' ? workspace.currentMain() : undefined);
  await assert.rejects(queueRebase(gh, workspace, 11, item.head, dir, read));
  item.head = head;
  f.advance();
  const pin = await queueRebase(gh, workspace, 11, head, dir, read);
  const raw = await gh.issues();
  assert.equal(select(raw).ready.length, 0);
  const projected = withRebases(raw, dir);
  assert.deepEqual(select(projected).ready[0].rebasePin, pin);
  assert.equal(issueView(projected)[0].pr, 45);
  assert.deepEqual(f.calls, ['triage', 'implement']);
  await assert.rejects(
    prepareRebase(gh, workspace, 11, head, { ...pin, scope: 'wrong' }, read),
    /Scope changed/,
  );
  item.head = 'd'.repeat(40);
  await assert.rejects(prepareRebase(gh, workspace, 11, head, pin, read));
  item.head = head;
  const prepared = await prepareRebase(gh, workspace, 11, head, pin, read);
  assert.equal(prepared.checkpoint.step, 'recheck');
  assert.equal(prepared.ci, undefined);
  consumePin(11, head, dir);
  assert.equal(select(withRebases(raw, dir)).ready.length, 0);
  delete item.ci;
  Object.assign(item, prepared);
  await f.start();
  assert.deepEqual(f.calls, ['triage', 'implement', 'recheck', 'review']);
  assert.deepEqual(f.tested, [saved.head, head]);
  assert.deepEqual(f.commits, [head]);
  assert.equal(item.pr, 45);
});
