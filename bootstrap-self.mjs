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
  for (const file of readdirSync(directory).filter((f) => f.endsWith('.json'))) {
    if (
      join(directory, file) !== active &&
      JSON.parse(readFileSync(join(directory, file), 'utf8')).port === port
    )
      throw Error('Port already assigned to another profile');
  }
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  if (realpathSync(folder) !== folder) throw Error('Unexpected profile folder');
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
  if (!existsSync(pending))
    writeFileSync(pending, JSON.stringify(draft, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  if (local) {
    const data = validate({ ...draft, localIssues: true, private: true });
    if (existsSync(active) && !isDeepStrictEqual(JSON.parse(readFileSync(active, 'utf8')), data))
      throw Error('Profile already exists. No changes made.');
    const issues = join(folder, 'issues');
    mkdirSync(issues, { recursive: true, mode: 0o700 });
    if (realpathSync(issues) !== issues) throw Error('Unexpected issue directory');
    if (!existsSync(active))
      writeFileSync(active, JSON.stringify(data, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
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
