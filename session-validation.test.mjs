import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { settings } from './settings.mjs';
import { statePath } from './profile.mjs';
import { createHash } from 'node:crypto';
import { checkpointKey, checkpointStatus, controlStatus, gate } from './run-controls.mjs';
import { options } from './options.mjs';
import { checkLaunch } from './runner.mjs';
import { localDashboard } from './dashboard.mjs';

const none = () => undefined;
const start = options(['--minutes', '15', '--draft-only', '--issues', '2', '--rounds', '3']);
const now = Date.now();
const saved = () => checkLaunch(start, undefined, none, now - 60000);
const claim = { issue: 'a'.repeat(64), scope: 'b'.repeat(64), authorization: 'github:123' };
const selected = { number: 3, stage: 'claim', status: 'running', claim };
const triage = { ...selected, stage: 'triage', path: '/fixture', branch: 'codex/example', base: 'c'.repeat(40),
  checkpoint: { step: 'triage', authorized: true, scope: claim.scope } };
const state = (r, read = none) => checkpointStatus(r, false, read, now);
const request = (r, mode = 'resume', read = none) =>
  options(['--' + mode, '--checkpoint', checkpointKey(state(r, read))]);

function disposable(t) {
  const dir = mkdtempSync(join(tmpdir(), 'session-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function dashboard(t, readRun, calls, privateView = false) {
  return localDashboard({
    privateView, readRun, isRunning: () => false, readCommand: none,
    gh: { dir: disposable(t), local: true, preflight() {}, issues: async () => [], list: async () => [] },
    usage: async () => ({
      read: async () => 90, models: async () => ['gpt-6.2-sol', 'gpt-6.3-astra'], close() {},
    }),
    power: async () => ({ battery: 85, onAC: true }),
    spawnRunner(file, [entry, ...args]) {
      assert.equal(file, process.execPath);
      assert.ok(entry.endsWith('/runner.mjs'));
      calls.push(options(args));
      return { once() {}, unref() {} };
    },
  });
}

for (const local of [false, true]) {
  test('dashboard pins the displayed version through launch, local=' + local, async (t) => {
    const before = { ...settings };
    t.after(() => Object.assign(settings, before));
    if (local) Object.assign(settings, { delivery: 'local', merge: false, slack: undefined });
    const calls = [];
    let report = saved();
    const view = () => dashboard(t, () => report, calls, local);
    const first = view();
    const displayed = (await first.status()).control;
    assert.equal(displayed.mode, 'interrupted');
    await assert.rejects(first.action('resume', { id: displayed.id }), /changed/);
    const altered = { ...report, config: options(local ? ['--issues', '3'] : ['--slack', '--issues', '3']) };
    report = altered;
    await assert.rejects(first.action('resume', displayed), /changed/);
    assert.equal(calls.length, 0);
    report = { ...report, config: start };
    await first.action('resume', displayed);
    await assert.rejects(first.action('resume', displayed), /active/);
    await view().action('resume', displayed);
    view().recover();
    assert.deepEqual(calls.map(c => c.mode), ['resume', 'resume', 'recover']);
    for (const config of calls) {
      assert.equal(config.expectedCheckpoint, checkpointKey(displayed));
      for (const replacement of [undefined, saved(), altered, { ...report, finished: new Date(now).toISOString() }]) {
        const original = structuredClone(replacement);
        assert.throws(() => checkLaunch(config, replacement, none, now), /changed|No suspended/);
        assert.deepEqual(replacement, original);
      }
      assert.throws(() => checkLaunch(config, report, () => 'stop', now), /changed/);
    }
    const resumed = checkLaunch(calls[0], structuredClone(report), none, now);
    assert.notEqual(resumed.session, report.session);
    Object.assign(resumed, { suspended: 'stopped', suspendedAt: now });
    assert.throws(() => checkLaunch(calls[1], resumed, none, now), /changed/);
    assert.throws(() => checkLaunch(calls[2], resumed, none, now), /changed/);
  });
}

test('damaged snapshots disable dashboard actions and fail closed at the writer', async (t) => {
  const original = saved();
  const calls = [];
  let report;
  const view = dashboard(t, () => report, calls);
  const args = [start, request(original), request(original, 'recover')];
  const badConfigs = [
    { mode: 'plan' }, { maxIssues: '2' }, { slack: 'true' }, { delivery: 'local' },
    { autoMerge: null }, { startAbovePercent: 99 }, { maxRounds: 0 }, { queue: 3 },
  ];
  for (const change of [
    { protocol: 0 }, { binding: 'other' }, { session: undefined }, { session: 'bad' },
    { session: [original.session] }, { finished: null }, { finished: 'done' }, { finished: false },
    { started: 'bad' }, { deadline: NaN }, { deadline: now + 3600000 },
    { suspended: 'paused' }, { suspended: 'stopped', suspendedAt: now + 600000 },
    { suspended: 'interrupted' }, { deadline: now - 30000, suspendedAt: now - 90000 },
    { recoveryInProgress: 1 }, { stopAfterIssue: 'no' }, { items: [null] }, { skipped: [null] },
    { items: [{ number: 8, status: 'unknown' }] },
    { items: [{ number: 8, status: 'running' }] },
    { items: [{ ...selected, claim: { ...claim, authorization: '' } }] },
    { items: [{ ...triage, checkpoint: { ...triage.checkpoint, scope: 'a'.repeat(64) } }] },
    { items: [{ ...triage, handoffs: [null] }] },
    { items: [{ ...triage, path: undefined }] },
    { items: [{ ...triage, checkpoint: { ...triage.checkpoint, step: 'decision' } }] },
    { items: [{ number: 8, status: 'paused' }] },
    { items: [{ number: 8, status: 'running', reviewRound: 0 }] },
    { items: [{ number: 8, status: 'running', testFix: -1 }] },
    { items: [{ number: 8, status: 'blocked' }], skipped: [{ number: 8, claimRefused: true }] },
    { items: [{ number: 8, status: 'running', checkpoint: { step: 'merge' } }] },
    { items: [{ number: 8, status: 'stopped', checkpoint: { step: 'unknown' } }] },
    { finished: new Date(now).toISOString(), items: [{ number: 8, status: 'running' }] },
    ...badConfigs.map(config => ({ config: { ...start, ...config } })),
  ]) {
    report = { ...original, ...change };
    assert.deepEqual((await view.status()).control, { mode: 'unavailable' });
    view.recover();
    await assert.rejects(view.action('resume', state(original)), /changed/);
    await assert.rejects(view.action('start', {}), /Resume/);
    for (const config of args) assert.throws(() => checkLaunch(config, report, none, now));
    assert.throws(() => state(report));
  }
  assert.throws(() => checkLaunch(start, null, none, now));
  assert.throws(() => state(original, () => 'bad'), /command/);
  assert.deepEqual(calls, []);
});

test('profile permissions and original settings are mandatory at admission', (t) => {
  const before = { ...settings };
  t.after(() => Object.assign(settings, before));
  const report = { ...saved(), config: options(['--slack']) };
  const config = request(report);
  settings.merge = false;
  assert.throws(() => checkLaunch(config, report, none, now), /Merge/);
  settings.merge = true;
  settings.slack = undefined;
  assert.throws(() => checkLaunch(config, report, none, now), /Slack/);
  settings.delivery = 'local';
  for (const change of [{ slack: true }, { autoMerge: true }])
    assert.throws(() => state({ ...saved(), config: { ...start, ...change } }), /unavailable/);
  assert.throws(() => state({ ...saved(), items: [{ number: 1, status: 'running', pr: 2 }] }), /local/);
  for (const mode of ['--resume', '--recover'])
    assert.throws(() => checkLaunch(options([mode]), saved(), none, now), /changed/);
  assert.throws(() => options(['--checkpoint', config.expectedCheckpoint]));
  assert.throws(() => options(['--resume', '--checkpoint', 'bad']));
});

test('expiry crossing invalidates the request and suspended time freezes only on explicit suspension', () => {
  const r = saved();
  for (const mode of ['resume', 'recover'])
    assert.throws(() => checkLaunch(request(r, mode), r, none, r.deadline), /changed/);
  for (const changes of [
    { suspended: 'paused', suspendedAt: now }, { suspended: 'stopped', suspendedAt: now },
    { recoveryInProgress: true }, { deadline: now },
    { items: [{ ...triage, status: 'paused' }] },
    { items: [{ ...triage, status: 'stopped' }] },
  ]) {
    const prior = { ...r, ...changes };
    assert.equal(state(prior).auto, false);
    assert.throws(() => checkLaunch(request(prior, 'recover'), prior, none, now), /Automatic/);
    const resumed = checkLaunch(request(prior), prior, none, now);
    assert.equal(resumed.deadline, changes.deadline ? now + 900000 : r.deadline);
  }
});

test('automatic recovery rotates once and retains counters, stop-after and limits', () => {
  const read = () => 'after';
  const r = saved();
  const head = 'd'.repeat(40);
  r.items.push({ ...triage, head, pr: 42, stage: 'review', round: 4,
    checkpoint: { ...triage.checkpoint, step: 'review' },
    ci: { head, state: 'passed', steps: settings.checks.map(s => 'npm run ' + s) },
    reviewRound: 2, testFix: 2, reviewGuard: { requests: 2 } });
  const before = structuredClone(r);
  const recovered = checkLaunch(request(r, 'recover', read), r, read, now + 1000);
  assert.notEqual(recovered.session, before.session);
  assert.equal(recovered.deadline, before.deadline);
  assert.deepEqual(recovered.config, before.config);
  assert.deepEqual(recovered.items, before.items);
  assert.equal(state(recovered).auto, false);
  assert.equal(gate(recovered, new AbortController(), none)(true), true);
  assert.equal(gate(recovered, new AbortController(), () => 'continue')(true), false);
});

// Only exercise admission. These child processes never enter main, preflight,
// workspace setup, queue selection, reporting to services or worker startup.
test('writer lock serializes admission and a crash on either side of rename cannot replay a session', (t) => {
  const home = disposable(t);
  const probe = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { syncBuiltinESMExports } from 'node:module';
    import { join } from 'node:path';
    import { fixture, stateDir } from './settings.mjs';
    import { beginLaunch } from './runner.mjs';
    import { claimWriter, lastRun, commands, requestControl } from './reporter.mjs';
    assert(fixture && stateDir.startsWith(process.env.HOME + '/'));
    fs.mkdirSync(stateDir, { recursive: true });
    const { phase, report, config } = JSON.parse(fs.readFileSync(0, 'utf8'));
    const file = join(stateDir, 'latest.json');
    if (phase === 'setup' || phase === 'pid') {
      fs.writeFileSync(file, JSON.stringify(report));
      commands.write(report.session, 'after');
    }
    const prior = fs.readFileSync(file, 'utf8');
    const admit = () => beginLaunch(config, new AbortController(), () => assert.fail('stage started'));
    if (phase === 'setup') {
      const unlock = claimWriter(stateDir);
      try { assert.throws(admit, /exclusive/); } finally { unlock(); }
      assert.throws(() => beginLaunch(report.config, new AbortController()), /Resume/);
      const command = join(stateDir, 'control.json');
      fs.writeFileSync(command, JSON.stringify({ id: report.session }));
      assert.throws(admit, /Invalid saved command/);
      assert.equal(fs.readFileSync(file, 'utf8'), prior);
      commands.write(report.session, 'after');
      const bad = { ...report, items: [{ number: 3, status: 'running' }] };
      fs.writeFileSync(file, JSON.stringify(bad));
      assert.throws(admit, /Invalid saved items/);
      assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify(bad));
      fs.writeFileSync(file, prior);
    } else if (phase === 'replay') {
      assert.equal(fs.existsSync(join(stateDir, 'runner.lock')), false);
      const current = lastRun();
      assert.notEqual(current.session, report.session);
      assert.equal(current.stopAfterIssue, true);
      assert.throws(admit, /changed/);
    } else {
      const write = fs.writeFileSync;
      fs.writeFileSync = (path, ...args) => {
        if (phase === 'pid' && path.startsWith(join(stateDir, 'runner.lock'))) {
          fs.openSync(path, 'wx');
          process.exit(73);
        }
        return write(path, ...args);
      };
      const rename = fs.renameSync;
      fs.renameSync = (src, dest) => {
        assert.equal(dest, file);
        assert.throws(() => requestControl('stop', report.session), /controls busy/);
        assert.equal(commands.read(report.session), 'after');
        assert.throws(() => claimWriter(stateDir), /exclusive/);
        if (phase === 'before') process.exit(71);
        if (phase === 'failure') throw Error('simulated write failure');
        rename(src, dest);
        if (phase !== 'pid') process.exit(72);
      };
      syncBuiltinESMExports();
      assert.throws(admit, /simulated write failure/);
      assert.equal(fs.existsSync(join(stateDir, 'runner.lock')), false);
    }
    assert.equal(fs.readFileSync(file, 'utf8'), prior);
    assert.equal(commands.read(report.session), 'after');
    claimWriter(stateDir)();
  `;
  const report = saved();
  report.items.push(selected);
  const config = request(report, 'resume', () => 'after');
  for (const [phase, expected] of [['setup', 0], ['failure', 0], ['before', 71], ['after', 72],
    ['replay', 0], ['pid', 73], ['replay', 0]]) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
      cwd: import.meta.dirname, env: { HOME: home, NODE_TEST_CONTEXT: 'child-v8' },
      input: JSON.stringify({ phase, report, config }), encoding: 'utf8', timeout: 10000,
    });
    assert.equal(child.status, expected, phase + ' ' + child.stderr);
  }
});

test('private session saves retain Inbox identity, reject stale control and keep self recovery manual', (t) => {
  const probe = `
    import assert from 'node:assert/strict';
    import { fixture, settings, stateDir } from './settings.mjs';
    assert(fixture && stateDir.startsWith(process.env.HOME + '/'));
    Object.assign(settings, { delivery: 'local', slack: undefined, merge: false, selfDevelopment: true });
    const { beginLaunch } = await import('./runner.mjs');
    const { localInbox } = await import('./inbox.mjs');
    const { options } = await import('./options.mjs');
    const { lastRun, requestControl, commands } = await import('./reporter.mjs');
    const { checkpointKey, checkpointStatus } = await import('./run-controls.mjs');
    assert.equal(localInbox, true);
    const admit = args => beginLaunch(options(args), new AbortController(), () => assert.fail('stage started'));
    const first = admit([]);
    first.release();
    const old = lastRun();
    assert.equal(old.messageVersion, 1);
    assert.ok(old.runId);
    const state = checkpointStatus(old, false, commands.read);
    assert.equal(state.auto, false);
    const key = checkpointKey(state);
    assert.throws(() => admit(['--recover', '--checkpoint', key]), /explicit Resume/);
    assert.deepEqual(lastRun(), old);
    const next = admit(['--resume', '--checkpoint', key]);
    try {
      assert.equal(lastRun().runId, old.runId);
      assert.notEqual(lastRun().session, old.session);
      assert.throws(() => requestControl('stop', old.session), /changed/);
      requestControl('stop', next.report.session);
      assert.equal(commands.read(next.report.session), 'stop');
    } finally {
      next.release();
    }
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
    cwd: import.meta.dirname, env: { HOME: disposable(t), NODE_TEST_CONTEXT: 'child-v8' },
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 0, child.stderr);
});

test('damaged controls block Start before persistence and abort polling without crashing', (t) => {
  const probe = `
    import assert from 'node:assert/strict';
    import fs from 'node:fs';
    import { join } from 'node:path';
    import { once } from 'node:events';
    import { fixture, stateDir } from './settings.mjs';
    import { beginLaunch, checkLaunch } from './runner.mjs';
    import { commands } from './reporter.mjs';
    import { options } from './options.mjs';
    assert(fixture && stateDir.startsWith(process.env.HOME + '/'));
    fs.mkdirSync(stateDir, { recursive: true });
    const file = join(stateDir, 'latest.json');
    const intent = join(stateDir, 'control.json');
    const controller = new AbortController();
    const config = options(['--draft-only']);
    const admit = () => beginLaunch(config, controller);
    const finished = checkLaunch(config, undefined);
    finished.finished = new Date().toISOString();
    for (const history of [undefined, JSON.stringify(finished)]) {
      if (history) fs.writeFileSync(file, history);
      for (const damage of ['{', '{}', JSON.stringify({ id: finished.session })]) {
        fs.writeFileSync(intent, damage);
        assert.throws(admit, /command|JSON/);
        if (history) assert.equal(fs.readFileSync(file, 'utf8'), history);
        else assert.equal(fs.existsSync(file), false);
      }
    }
    commands.write(finished.session, 'stop');
    const next = admit();
    try {
      assert.equal(commands.read(next.report.session), undefined);
      fs.writeFileSync(intent, '{}');
      await once(controller.signal, 'abort');
      assert.match(controller.signal.reason.message, /read run controls/);
    } finally {
      next.release();
    }
  `;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
    cwd: import.meta.dirname, env: { HOME: disposable(t), NODE_TEST_CONTEXT: 'child-v8' },
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(child.status, 0, child.stderr);
});

test('CLI pins Resume before origin inspection and passes only the original selector to a stub', (t) => {
  const root = realpathSync(disposable(t));
  const profile = { ...settings, checkout: root };
  const home = join(root, '.automated-development', basename(statePath(profile)));
  mkdirSync(home, { recursive: true });
  mkdirSync(join(root, '.profiles'));
  writeFileSync(join(root, '.profiles', 'sample.json'), JSON.stringify(profile));
  for (const file of readdirSync(import.meta.dirname)) {
    if (file === 'runner.mjs' || file.endsWith('.test.mjs')) continue;
    if (file.endsWith('.mjs') || file === 'config.json')
      copyFileSync(join(import.meta.dirname, file), join(root, file));
  }
  // No real runner or service binaries in the disposable CLI installation.
  writeFileSync(join(root, 'runner.mjs'), 'console.log(JSON.stringify(process.argv.slice(2)));');
  writeFileSync(join(root, 'git'), `#!/bin/sh
case "$1" in
  rev-parse) printf 'null' > "$SAVED"; printf '%s\\n' "$PWD" ;;
  remote) printf '%s\\n' "https://github.com/${profile.repo}.git" ;;
  *) exit 9 ;;
esac
`, { mode: 0o700 });
  const file = join(home, 'latest.json');
  const report = saved();
  report.binding = createHash('sha256').update(JSON.stringify(profile)).digest('hex');
  const expected = checkpointKey(controlStatus(report, false, none, now));
  const cli = (...flags) => spawnSync(process.execPath, ['cli.mjs', 'runner', '--profile', 'sample', ...flags], {
    cwd: root, encoding: 'utf8', timeout: 10000, env: { HOME: root, PATH: root, SAVED: file },
  });
  writeFileSync(file, JSON.stringify(report));
  assert.match(cli('--resume', '--slack').stderr, /saved settings/);
  const dispatched = cli('--resume');
  assert.equal(dispatched.status, 0, dispatched.stderr);
  assert.deepEqual(JSON.parse(dispatched.stdout.trim().split('\n').at(-1)), [
    '--resume', '--checkpoint', expected,
  ]);
  assert.match(cli('--resume').stderr, /Invalid saved run/);
});
