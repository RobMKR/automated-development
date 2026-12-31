import { realpathSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { ghBin, run } from './process.mjs';
import { checkDocker } from './docker.mjs';
import {
  checkOrigin, checkSelfCheckout, planChecks, projectProfile, realRemote, repository, repositoryNode,
  scriptName, testScript,
} from './profile.mjs';

export class WizardError extends Error {}
export function requireInput(ok, message) {
  if (!ok) throw new WizardError(message);
}

// Only fixed operator instructions may cross the HTTP boundary on failure.
export async function attempt(message, action) {
  try {
    return await action();
  } catch (error) {
    if (error instanceof WizardError) throw error;
    throw new WizardError(message);
  }
}

function describe(manifest) {
  const scripts = Object.create(null);
  for (const [name, command] of Object.entries(manifest.scripts ?? {})) {
    if (name.length <= 128 && scriptName(name) && typeof command === 'string' && command.trim())
      scripts[name] = true;
  }
  const names = Object.keys(scripts);
  requireInput(names.length <= 256, 'This project has too many scripts for guided setup.');
  const test = names.find(testScript);
  requireInput(test, 'Provide an npm test, check, test:* or check:* script on main.');
  const dependencies = { ...manifest.dependencies, ...manifest.devDependencies };
  const framework = ['next', 'expo', 'react-native', 'vue', 'svelte', 'react', 'express', 'fastify']
    .find((name) => Object.hasOwn(dependencies, name)) ?? 'Node.js';
  const postgres = ['pg', 'postgres', '@prisma/adapter-pg'].some((name) => Object.hasOwn(dependencies, name));
  let checks;
  try {
    checks = planChecks(scripts);
  } catch {
    checks = [test];
  }
  return { framework, scripts: names, checks, postgres };
}

export function discovery(checkout, execute = run, environment = process.env) {
  const root = realpathSync(checkout);
  const unsupported = 'Choose a separate trusted Git checkout root outside the installation and its profiles.';
  function checkRoot() {
    requireInput(realpathSync(checkout) === root, unsupported);
    checkSelfCheckout('', { checkout: root });
    requireInput(
      root !== import.meta.dirname && !root.startsWith(import.meta.dirname + '/') &&
        !import.meta.dirname.startsWith(root + '/') && !root.split('/').includes('.profiles') &&
        !/[\r\n]/.test(root) &&
        realpathSync(join(root, '.git')) === join(root, '.git') &&
        realpathSync(join(root, '.git', 'objects')) === join(root, '.git', 'objects') &&
        lstatSync(join(root, '.git')).isDirectory() &&
        !lstatSync(join(root, '.git', 'commondir'), { throwIfNoEntry: false }) &&
        !lstatSync(join(root, '.git', 'objects', 'info', 'alternates'), { throwIfNoEntry: false }),
      unsupported,
    );
  }
  const localGit = (cwd, ...args) => execute('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false', ...args], {
    cwd, timeout: 10000, max: 1048576, silent: true,
    env: { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' },
  });
  const git = (...args) => localGit(root, ...args);
  const checkReplacements = () => attempt(
    'Check Git replacement refs independently. Use a clean checkout and inspect again.',
    async () => {
      // Enumerate refs through Git so packed refs are visible even with substitution off.
      const standard = 'refs/replace/';
      const custom = process.env.GIT_REPLACE_REF_BASE;
      const recovery = 'Git replacement refs found. Resolve them independently or use a clean checkout, then inspect again.';
      requireInput(await git('for-each-ref', '--count=1', '--format=%(refname)', standard) === '', recovery);
      if (custom && custom !== standard) {
        // Git treats this as a literal prefix. Never pass inherited text as a Git option or glob.
        const refs = await git('for-each-ref', '--format=%(refname)');
        requireInput(!refs.split('\n').some((ref) => ref.startsWith(custom)), recovery);
      }
    },
  );
  async function origin(cwd) {
    const url = await localGit(cwd, 'remote', 'get-url', '--all', 'origin');
    const repo = url.replace(/^(?:git@github\.com:|https:\/\/github\.com\/)/, '').replace(/\.git$/, '');
    repository(repo);
    requireInput(realRemote(url, repo), 'Use a single canonical github.com origin.');
    await checkOrigin(cwd, repo, (...args) => localGit(cwd, ...args));
    return repo;
  }
  const api = async (path) => JSON.parse(await execute(ghBin, ['api', '--hostname', 'github.com', path], {
    env: { GH_NO_UPDATE_NOTIFIER: '1', GH_NO_EXTENSION_UPDATE_NOTIFIER: '1' },
    timeout: 15000, max: 262144, silent: true,
  }));
  const self = 'This repository belongs to the automation installation. Use supervised self-development.';
  const origins = () => attempt('Check Git, the checkout root and both github.com origin URLs.', async () => {
    checkRoot();
    const repo = await origin(root);
    requireInput((await git('rev-parse', '--absolute-git-dir')) === join(root, '.git'), unsupported);
    const installation = await attempt('Check the automation installation and its canonical GitHub origin.',
      () => origin(import.meta.dirname));
    requireInput(repo.toLowerCase() !== installation.toLowerCase(), self);
    return { repo, installation };
  });
  const detect = async () => (await origins()).repo;

  async function inspect(repo) {
    const current = await origins();
    requireInput(current.repo === repo, 'Origin changed. Go back and confirm the repository again.');
    await checkReplacements();
    await attempt('Configure your Git author before inspection.', () => git('var', 'GIT_AUTHOR_IDENT'));
    await attempt('Start Docker and select a local Docker socket.', () =>
      checkDocker(undefined, execute, environment));
    const user = await attempt('Sign in to github.com with gh and check connectivity.', () => api('user'));
    const path = 'repos/' + repo;
    const r = await attempt('Check GitHub connectivity and repository access.', () => api(path));
    // GitHub can redirect an old installation name after a rename or transfer.
    const installation = await attempt('Check GitHub access to the automation installation origin.', () =>
      api('repos/' + current.installation));
    requireInput(repositoryNode(installation?.node_id) && repositoryNode(r?.node_id),
      'Check GitHub repository identities for the installation and project.');
    requireInput(installation.node_id !== r.node_id, self);
    requireInput(
      r?.full_name === repo && typeof r.private === 'boolean' && r.permissions?.push === true &&
        (r.visibility === undefined || r.visibility === (r.private ? 'private' : 'public')) &&
        r.archived === false && r.disabled === false && r.has_issues === true && r.default_branch === 'main',
      'Use an active GitHub repository with Issues, push access and main as the default branch.',
    );
    const ref = await attempt('Check access to main. Empty repositories need an initial commit.', () =>
      api(path + '/git/ref/heads/main'));
    const head = ref?.object?.sha;
    const stale = 'Fetch the current origin/main manually, then inspect again.';
    const tracking = 'refs/remotes/origin/main';
    requireInput(
      ref?.ref === 'refs/heads/main' && ref.object?.type === 'commit' &&
        typeof head === 'string' && /^[0-9a-f]{40}$/.test(head) &&
        await attempt(stale, () => git('rev-parse', '--verify', tracking)) === head,
      stale,
    );
    // Match Workspace.baseRevision and reject competing refs even at the same commit.
    const conflict = 'Check for a local branch or tag named origin/main. Resolve any conflict and inspect again.';
    const revision = await attempt(conflict, () => git('rev-parse', 'origin/main'));
    const symbolic = await attempt(conflict, () =>
      git('-c', 'core.warnAmbiguousRefs=true', 'rev-parse', '--symbolic-full-name', 'origin/main'));
    requireInput(revision === head && symbolic === tracking, conflict);
    const project = await attempt('Check regular root npm manifests on main, including package-lock.json (1 MiB each).', async () => {
      const files = await git('ls-tree', head, '--', 'package.json', 'package-lock.json');
      const manifest = {};
      for (const name of ['package.json', 'package-lock.json']) {
        const entry = files.split('\n').find((line) => line.endsWith('\t' + name));
        if (!/^100(?:644|755) blob [0-9a-f]{40}\t/.test(entry)) throw Error();
        const blob = head + ':' + name;
        requireInput(Number(await git('cat-file', '-s', blob)) <= 1048576,
          'Guided setup supports root npm files up to 1 MiB each.');
        manifest[name] = JSON.parse(await git('cat-file', 'blob', blob));
      }
      if (![1, 2, 3].includes(manifest['package-lock.json']?.lockfileVersion)) throw Error();
      return describe(manifest['package.json']);
    });
    const identity = { repo, private: r.private, account: user?.login, node: r.node_id, checkout: root,
      installation: installation.node_id };
    const squash = r.allow_squash_merge === true;
    await attempt('Check your GitHub login and repository identity.', () => {
      if (typeof identity.account !== 'string') throw Error();
      projectProfile({ repo, postgres: project.postgres }, root, user, r, project.checks);
    });
    return { identity, head, squash, ...project };
  }
  return { detect, inspect, checkReplacements };
}
