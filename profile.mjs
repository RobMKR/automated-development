import { dirname, join, isAbsolute, resolve } from 'node:path';
import { homedir } from 'node:os';
import {
  existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync,
  rmdirSync, rmSync, writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';

export const directory = join(import.meta.dirname, '.profiles');
const assert = (value, why) => {
  if (!value) throw Error(why);
};
const login = /^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/;
export const repositoryNode = (id) => typeof id === 'string' && /^R_[a-zA-Z0-9_-]+$/.test(id);
export function repository(repo) {
  const [owner, name, ...rest] = String(repo).split('/');
  assert(
    !rest.length &&
      login.test(owner) &&
      name &&
      /^[a-zA-Z0-9_.-]{1,100}$/.test(name) &&
      !/^\.{1,2}$|\.git$/i.test(name),
    'Use an exact GitHub OWNER/REPO',
  );
  return { owner, name };
}
export function location(profile) {
  assert(/^[a-z0-9][a-z0-9_-]{0,49}$/.test(profile), 'Invalid profile name');
  return join(directory, profile + '.json');
}
export const selfChecks = Object.freeze(['test', 'test:ui']);

function validateSelf(p) {
  assert(
    p.selfDevelopment === true &&
      p.delivery === 'local' &&
      p.merge === false &&
      !p.publicDelivery &&
      !p.slack &&
      !p.project &&
      !p.postgres &&
      Array.isArray(p.checks) &&
      JSON.stringify(p.checks) === JSON.stringify(selfChecks),
    'Self-development requires local-only delivery, test and test:ui, with integrations disabled',
  );
}

// Only the offline bootstrap provisions targets in the private profile directory.
// A linked worktree would still share refs and configuration with the running tool.
export function checkSelfCheckout(profile, p) {
  checkCheckoutPath(profile, p);
  if (!p.selfDevelopment) return;
  const root = p.checkout;
  assert(
    realpathSync(root) === root &&
      !existsSync(join(root, '.git', 'commondir')) &&
      !existsSync(join(root, '.git', 'objects', 'info', 'alternates')) &&
      realpathSync(join(root, '.git')) === join(root, '.git') &&
      realpathSync(join(root, '.git', 'objects')) === join(root, '.git', 'objects'),
    'Expected the independent self-development clone',
  );
}
function checkCheckoutPath(profile, p) {
  if (!p.selfDevelopment) {
    assert(!resolve(p.checkout).startsWith(directory + '/'), 'Reserved self-development checkout');
    return;
  }
  validateSelf(p);
  assert(p.checkout === join(directory, profile, 'checkout'), 'Expected the independent self-development clone');
}

export const scriptName = (name) => /^[a-z0-9][a-z0-9:_-]*$/i.test(name);
export const testScript = (name) => /^(test|check)(:|$)/.test(name);

export function validate(p) {
  repository(p.repo);
  if (p.selfDevelopment !== undefined) validateSelf(p);
  assert(
    typeof p.private === 'boolean' && (p.private || p.delivery === 'local' || p.publicDelivery === true),
    'Explicit public delivery required',
  );
  if (p.localIssues !== undefined)
    assert(
      p.localIssues === true && p.selfDevelopment && p.private && !p.account && !p.node,
      'Local issues require an independent self-development profile without GitHub credentials',
    );
  else assert(login.test(p.account) && repositoryNode(p.node), 'Invalid GitHub identity');
  assert(typeof p.checkout === 'string' && isAbsolute(p.checkout), 'Use an absolute checkout');
  assert(Number.isInteger(p.port) && p.port > 1023 && p.port < 65536, 'Invalid port');
  assert(
    Array.isArray(p.checks) &&
      p.checks.length > 0 &&
      p.checks.every(scriptName) &&
      new Set(p.checks).size === p.checks.length,
    'Expected a list of unique npm script names',
  );
  assert(
    p.checks.some(testScript),
    'Include an npm test or check script',
  );
  assert(
    typeof p.postgres === 'boolean' && typeof p.strict === 'boolean' && typeof p.merge === 'boolean',
    'Expected boolean flags',
  );
  assert(['direct', 'local'].includes(p.delivery), 'Unknown delivery mode');
  for (const skill of [p.sol, p.astra])
    if (skill) assert(/^[a-z0-9][a-z0-9-]+$/.test(skill), 'Invalid skill');
  if (p.slack) {
    const { team, channel, name, workspace } = p.slack;
    assert(
      /^T[A-Z0-9]{8,20}$/.test(team) &&
        /^C[A-Z0-9]{8,20}$/.test(channel) &&
        /^[a-z0-9_-]{1,80}$/.test(name) &&
        /^[a-z0-9-]{1,63}$/.test(workspace),
      'Invalid Slack destination',
    );
  }
  if (p.project) {
    const { kind, owner, id, number, autoClose } = p.project;
    assert(
      ['user', 'organization'].includes(kind) &&
        login.test(owner) &&
        /^PVT_[\w-]+$/.test(id) &&
        [number, autoClose].every((n) => Number.isSafeInteger(n) && n > 0),
      'Invalid project binding',
    );
  }
  return p;
}
export function realRemote(url, repo) {
  return [
    'git@github.com:' + repo + '.git',
    'https://github.com/' + repo + '.git',
    'https://github.com/' + repo,
  ].includes(url);
}
export async function checkOrigin(root, repo, git) {
  if (!git) {
    const { run } = await import('./process.mjs');
    git = (...args) => run('git', args, { cwd: root });
  }
  assert((await git('rev-parse', '--show-toplevel')) === root, 'Expected the checkout root');
  for (const flags of [[], ['--push']])
    assert(
      realRemote(await git('remote', 'get-url', ...flags, '--all', 'origin'), repo),
      'Fetch and push must both match ' + repo,
    );
}
export function planChecks(scripts, explicit) {
  const checks = explicit
    ? explicit.split(',')
    : scripts.check
      ? ['check']
      : ['typecheck', 'build', 'migrate', 'test', 'export'].filter((x) => scripts[x]);
  assert(
    checks.some(testScript) && checks.every((x) => Object.hasOwn(scripts, x)),
    'Choose existing test/check scripts with --checks test,build',
  );
  return checks;
}

// Fetch's blocked HTTP ports in the supported dashboard range (1024–65535).
const restricted = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);
export const browserBlocksPort = (port) => restricted.has(port);
export const blockedPortMessage = 'Browsers block this port. Choose another dashboard port, such as 47832.';

export const cleanupWarning =
  'Profile saved. Cleanup needs attention. Stop all setup processes and inspect .profiles before registering again.';

// Call under the registration lock. Inventory readers must only see complete
// JSON, even if a write stops midway. Never replace an existing destination.
export function publishProfile(path, profile, write = writeFileSync, remove = rmSync) {
  const temp = mkdtempSync(join(dirname(path), '.register-'));
  try {
    const file = join(temp, 'profile');
    write(file, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
    linkSync(file, path);
  } catch (error) {
    remove(temp, { recursive: true, force: true });
    throw error;
  }
  try {
    remove(temp, { recursive: true, force: true });
  } catch {
    // Publication succeeded. A retry must not attempt a second write.
    return cleanupWarning;
  }
}

// The final inventory and exclusive publication must run under the same
// installation lock for CLI setup, guided setup and bootstrap reservations.
export function withRegistrationLock(folder, publish) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const lock = join(folder, '.register');
  try {
    mkdirSync(lock, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('Registration busy. Check for active setup processes and .profiles/.register.');
    throw error;
  }
  let warning;
  try {
    warning = publish();
  } finally {
    try {
      rmdirSync(lock);
    } catch {
      // Preserve the original error if publication failed.
      warning = cleanupWarning;
    }
  }
  return warning;
}

export async function setup(args, execute, storage) {
  const { repo, profile = 'default', checkout } = args;
  repository(repo);
  const path = location(profile);
  assert(checkout, 'Provide --checkout /path/to/checkout');
  const root = realpathSync(checkout);
  const delivery = args.direct ? 'direct' : 'local';
  const merge = args['allow-merge'] ?? false;
  checkSelfCheckout(profile, {
    ...args,
    checkout: root,
    delivery,
    merge,
    publicDelivery: !!args.public,
    checks: args.checks?.split(','),
  });
  const { run, ghBin } = await import('./process.mjs');
  execute ??= run;
  const git = (...argv) => execute('git', argv, { cwd: root });
  await checkOrigin(root, repo, git);
  const gh = async (path) => JSON.parse(await execute(ghBin, ['api', '--hostname', 'github.com', path]));
  const [user, r] = await Promise.all([gh('user'), gh('repos/' + repo)]);
  assert(
    r.full_name === repo &&
      (!args.direct || r.private || args.public) &&
      !r.archived &&
      r.default_branch === 'main' &&
      r.permissions?.push,
    'Check repository name, access and main. To opt into public delivery, pass --direct --public.',
  );
  const manifest = JSON.parse(await git('show', 'origin/main:package.json'));
  await git('cat-file', '-e', 'origin/main:package-lock.json');
  const checks = planChecks(manifest.scripts ?? {}, args.checks);
  assert(!args.public || args.direct, '--public requires --direct');
  assert(!args['allow-merge'] || args.direct, '--allow-merge requires --direct');
  const profileData = projectProfile(args, root, user, r, checks);
  const store = storage ?? (await import('./wizard-store.mjs')).registration();
  const warning = await store.register(profile, profileData, true);
  if (warning) console.warn(warning);
  console.log(
    'Saved',
    path,
    'for',
    repo,
    'with',
    checks.join(', '),
    '(' + profileData.delivery + '). No GitHub changes.',
  );
}
export function projectProfile(args, root, user, r, checks) {
  return validate({
    repo: args.repo,
    private: r.private,
    publicDelivery: !!args.public && !!args.direct && !r.private,
    account: user.login,
    node: r.node_id,
    checkout: root,
    port: Number(args.port ?? 47832),
    checks,
    postgres: !!args.postgres || checks.includes('migrate'),
    merge: args['allow-merge'] ?? false,
    strict: args.strict ?? false,
    delivery: args.direct ? 'direct' : 'local',
    ...(args.selfDevelopment && { selfDevelopment: true }),
    sol: args.sol,
    astra: args.astra,
  });
}
export function statePath(p) {
  if (p.localIssues) return join(dirname(p.checkout), 'state');
  const key = createHash('sha256')
    .update([p.node, p.repo, p.account, p.checkout, p.delivery].join('\n'))
    .digest('hex');
  return join(homedir(), '.automated-development', key);
}
export function loadProfile(name) {
  const p = validate(JSON.parse(readFileSync(location(name), 'utf8')));
  checkSelfCheckout(name, p);
  return p;
}

export function offlineProfile(name) {
  try {
    const file = location(name);
    assert(lstatSync(directory).isDirectory() && lstatSync(file).isFile(), 'Invalid profile file');
    const p = validate(JSON.parse(readFileSync(file, 'utf8')));
    assert(p.delivery === 'local' && !p.slack && !p.merge && !p.publicDelivery, 'Unsupported delivery');
    assert(typeof p.repo === 'string' && !p.checkout.includes('\0'), 'Invalid target');
    if (!p.localIssues)
      assert(typeof p.account === 'string' && typeof p.node === 'string', 'Invalid identity');
    checkCheckoutPath(name, p);
    return p;
  } catch {
    throw Error('Expected a configured local delivery profile without Slack.');
  }
}
