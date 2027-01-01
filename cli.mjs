import { parseArgs } from 'node:util';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { setup, checkOrigin, location } from './profile.mjs';
const [command, ...argv] = process.argv.slice(2);
async function main() {
  if (command === 'wizard') {
    const { values } = parseArgs({ args: argv, options: { checkout: { type: 'string' } } });
    if (!values.checkout) throw Error('Use node cli.mjs wizard --checkout /path/to/trusted/root');
    const { startWizard } = await import('./wizard.mjs');
    return startWizard(values.checkout);
  }
  if (command === 'bootstrap-self') {
    const { values } = parseArgs({
      args: argv,
      options: {
        profile: { type: 'string' },
        port: { type: 'string' },
        bind: { type: 'boolean' },
        local: { type: 'boolean' },
      },
    });
    const { bootstrapSelf } = await import('./bootstrap-self.mjs');
    return bootstrapSelf(values);
  }
  if (command === 'setup') {
    const string = ['repo', 'profile', 'checkout', 'port', 'checks', 'sol', 'astra'];
    const bool = ['strict', 'postgres', 'allow-merge', 'direct', 'public'];
    const { values } = parseArgs({
      args: argv,
      options: Object.fromEntries(
        [...string, ...bool].map((k) => [k, { type: bool.includes(k) ? 'boolean' : 'string' }]),
      ),
    });
    return setup(values);
  }
  if (!['dashboard', 'runner', 'verify', 'test-ui'].includes(command))
    throw Error('Use npm run setup, npm start, npm run verify or npm run runner.');
  if (command === 'dashboard') {
    const { values, tokens } = parseArgs({
      args: argv,
      options: { profile: { type: 'string' }, offline: { type: 'boolean' } },
      tokens: true,
    });
    if (tokens.some((t) => t.kind !== 'option') || tokens.length !== Object.keys(values).length)
      throw Error('Use each dashboard option once');
    if (values.offline && !values.profile) throw Error('Offline viewing requires --profile NAME');
    if (values.profile !== undefined) {
      location(values.profile);
      process.env.AUTOMATION_PROFILE = values.profile;
    }
    if (values.offline) {
      const { startOffline } = await import('./offline.mjs');
      return startOffline();
    }
    argv.length = 0;
  } else if (argv.some((arg) => arg.split('=')[0] === '--offline')) {
    throw Error('Offline viewing requires the dashboard');
  }
  const idx = argv.indexOf('--profile');
  if (idx >= 0) {
    const key = argv[idx + 1];
    if (!key) throw Error('Provide a profile name');
    location(key);
    process.env.AUTOMATION_PROFILE = key;
    argv.splice(idx, 2);
  }
  if (command !== 'test-ui') {
    const { settings, fingerprint, fixture, stateDir } = await import('./settings.mjs');
    if (fixture) throw Error('Test context cannot start real work');
    if (command === 'runner' && argv.includes('--resume')) {
      if (argv.length !== 1) throw Error('Resume uses saved settings. Remove conflicting run options.');
      const { lastRun, commands } = await import('./reporter.mjs');
      const { checkpointKey, checkpointStatus } = await import('./run-controls.mjs');
      argv.push('--checkpoint', checkpointKey(checkpointStatus(lastRun(), false, commands.read)));
    }
    await checkOrigin(settings.checkout, settings.repo);
    process.env.AUTOMATION_BINDING = fingerprint;
    console.log(settings.repo, '·', settings.delivery, '·', settings.checkout, '· state', stateDir);
    if (command === 'verify') {
      const { client } = await import('./local-queue.mjs');
      const { Workspace } = await import('./workspace.mjs');
      const gh = client();
      await gh.preflight();
      const workspace = new Workspace(settings.checkout);
      await workspace.preflight();
      const head = await workspace.baseRevision();
      if (!settings.localIssues) {
        const remote = await workspace.git(settings.checkout, 'ls-remote', 'origin', 'refs/heads/main');
        if (!remote.startsWith(head)) throw Error('Fetch origin/main before checking the current target');
      }
      const scripts = JSON.parse(
        await workspace.git(settings.checkout, 'show', head + ':package.json'),
      ).scripts;
      if (!settings.checks.every((s) => Object.hasOwn(scripts, s))) throw Error('Missing npm script');
      console.log('Verified', settings.repo, head, settings.checks);
      if (argv.length) {
        if (argv.length !== 1 || argv[0] !== '--run-checks')
          throw Error('Use --run-checks for a disposable container test');
        const result = await workspace.test(
          { head, base: head, number: 1, path: settings.checkout },
          25,
          console.log,
        );
        if (result.state !== 'passed') throw Error('Failed ' + result.failed + '\n' + result.failures);
        console.log(result.steps);
      }
      return;
    }
  }
  const file = command === 'test-ui' ? 'dashboard-check' : command;
  const child = spawn(process.execPath, [join(import.meta.dirname, file + '.mjs'), ...argv], {
    stdio: 'inherit',
  });
  child.once('exit', (code, signal) => {
    process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 1);
  });
}
main().catch((e) => {
  console.error(e.code === 'ENOENT' ? 'Missing checkout or profile. Run npm run setup first.' : e.message);
  process.exitCode = 1;
});
