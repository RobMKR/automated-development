import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
  checkOrigin,
  checkSelfCheckout,
  directory,
  location,
  planChecks,
  repository,
  selfChecks,
  setup,
  validate,
  withRegistrationLock,
} from './profile.mjs';
import { run } from './process.mjs';

const source = import.meta.dirname;
const git = (cwd, ...args) =>
  run('git', args, { cwd, env: { GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1' } });

// Only committed main enters the clone. Never copy the live installation or its profiles.
async function prepareClone(root, url) {
  const temp = mkdtempSync(join(directory, '.bootstrap-'));
  try {
    await git(
      source,
      'clone',
      '--no-local',
      '--single-branch',
      '--branch',
      'main',
      '--no-tags',
      '--',
      source,
      temp,
    );
    await git(temp, 'remote', 'set-url', 'origin', url);
    await git(temp, 'config', 'push.default', 'nothing');
    renameSync(temp, root);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function bootstrapSelf({ profile = 'self', port = '47834', bind = false, local = false } = {}) {
  if (bind && local) throw Error('Choose local issues or GitHub binding');
  const active = location(profile);
  if (existsSync(active) && !local) throw Error('Profile already exists. No changes made.');
  port = Number(port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid port');
  const url = await git(source, 'remote', 'get-url', '--all', 'origin');
  const repo = url.replace(/^(?:git@github\.com:|https:\/\/github\.com\/)/, '').replace(/\.git$/, '');
  repository(repo);
  await checkOrigin(source, repo);
  const folder = join(directory, profile);
  const checkout = join(folder, 'checkout');
  const pending = join(folder, 'pending.json');
  const draft = {
    repo,
    checkout,
    port,
    selfDevelopment: true,
    delivery: 'local',
    merge: false,
    publicDelivery: false,
    strict: false,
    postgres: false,
    checks: selfChecks,
  };
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (realpathSync(directory) !== directory) throw Error('Unexpected profile directory');
  function checkReservation() {
    if (existsSync(active) && !local) throw Error('Profile already exists. No changes made.');
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (path === active || path === folder || entry.name.startsWith('.')) continue;
      const file = entry.isDirectory() ? join(path, 'pending.json') : path;
      if (file.endsWith('.json') && existsSync(file) && JSON.parse(readFileSync(file, 'utf8')).port === port)
        throw Error('Port already assigned to another profile');
    }
  }
  const warning = withRegistrationLock(directory, () => {
    checkReservation();
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (realpathSync(folder) !== folder) throw Error('Unexpected profile folder');
  });
  if (warning) throw Error('Inspect the registration lock before continuing preparation.');
  if (existsSync(pending)) {
    if (!isDeepStrictEqual(JSON.parse(readFileSync(pending, 'utf8')), draft))
      throw Error('Pending self profile differs. Inspect it before continuing.');
  } else if (bind) throw Error('Prepare the offline self profile before binding');
  if (!existsSync(checkout)) {
    if (existsSync(pending)) throw Error('Missing prepared checkout. Inspect the self profile.');
    await prepareClone(checkout, url);
  }
  checkSelfCheckout(profile, draft);
  await checkOrigin(checkout, repo);
  const head = await git(checkout, 'rev-parse', local ? 'refs/heads/main' : 'origin/main');
  const manifest = JSON.parse(await git(checkout, 'show', head + ':package.json'));
  planChecks(manifest.scripts ?? {}, selfChecks.join(','));
  await git(checkout, 'cat-file', '-e', head + ':package-lock.json');
  const issues = join(folder, 'issues');
  const cleanup = withRegistrationLock(directory, () => {
    checkReservation();
    if (!existsSync(pending))
      writeFileSync(pending, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    else if (!isDeepStrictEqual(JSON.parse(readFileSync(pending, 'utf8')), draft))
      throw Error('Pending self profile differs. Inspect it before continuing.');
    if (local) {
      const data = validate({ ...draft, localIssues: true, private: true });
      if (existsSync(active) && !isDeepStrictEqual(JSON.parse(readFileSync(active, 'utf8')), data))
        throw Error('Profile already exists. No changes made.');
      mkdirSync(issues, { recursive: true, mode: 0o700 });
      if (realpathSync(issues) !== issues) throw Error('Unexpected issue directory');
      if (!existsSync(active))
        writeFileSync(active, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    }
  });
  if (cleanup) console.warn('Inspect the registration lock before continuing setup.');
  if (local) {
    console.log('Local self-development ready ·', head, '· issues', issues);
    return;
  }
  if (!bind) {
    console.log('Prepared', profile, '·', repo, '·', head, '· port', port, '\n' + pending);
    console.log('Offline only. GitHub identity pending. No dashboard or worker started.');
    return;
  }
  if (process.env.NODE_TEST_CONTEXT) throw Error('Cannot bind from a test context');
  // The normal setup path verifies the GitHub account, node, visibility and origin.
  return setup({ profile, repo, checkout, port, selfDevelopment: true, checks: selfChecks.join(',') });
}
