import { settings, name as repoName, fixture, stateDir } from './settings.mjs';
import { checkOrigin } from './profile.mjs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { run } from './process.mjs';
import { repo, check } from './github.mjs';
import { localChecks, checkDocker } from './local-checks.mjs';

export function allowedFile(path) {
  if (settings.selfDevelopment)
    return /^(?:[a-z][a-z0-9-]*(?:\.test)?\.mjs|public\/(?:app\.js|style\.css|index\.html|icon\.svg)|README\.md|PLAN\.md)$/.test(
      path,
    );
  if (['docs/README.md', 'docs/solutions/README.md'].includes(path)) return true;
  if (/^docs\/(?:features|solutions)\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/.test(path))
    return !/\/(?:agents|skill)\.md$/i.test(path);
  return (
    !/^apps\/[^/]+\/[^/]+\.(mjs|cjs)$/.test(path) &&
    /^(apps\/[a-z0-9_-]+\/|packages\/[a-z0-9_-]+\/|(?:app|src|modules|test|tests|migrations|lib|components|__tests__)\/|PLAN\.md$|README\.md$)/.test(
      path,
    ) &&
    !/(^|\/)(\.|AGENTS\.md|SKILL\.md|package(-lock)?\.json|.*\.config\.|Dockerfile|tsconfig|private\/|node_modules\/)/i.test(
      path,
    ) &&
    /\.(tsx?|jsx?|cjs|mjs|css|md|json|sql|svg)$/.test(path)
  );
}

export class Workspace {
  constructor(root, signal) {
    this.root = root;
    this.signal = signal;
  }
  git(cwd, ...args) {
    return run('git', args, {
      cwd,
      signal: this.signal,
      timeout: 90000,
      ...(settings.localIssues && { env: { GIT_ALLOW_PROTOCOL: 'file', GIT_NO_LAZY_FETCH: '1' } }),
    });
  }
  baseRevision() {
    return this.git(this.root, 'rev-parse', settings.localIssues ? 'refs/heads/main' : 'origin/main');
  }
  worktree(id) {
    return join(settings.localIssues ? stateDir : join(homedir(), '.codex'), 'worktrees', id, repoName);
  }
  async preflight() {
    await checkDocker(this.signal);
    const git = (...args) => this.git(this.root, ...args);
    await checkOrigin(this.root, repo);
    if (settings.localIssues) await this.baseRevision();
    else
      check(
        (await git('ls-remote', 'origin', 'refs/heads/main')).endsWith('refs/heads/main'),
        'Cannot read remote main',
      );
    check(await git('var', 'GIT_AUTHOR_IDENT'), 'Missing Git identity');
  }
  async create(item) {
    if (!fixture) await checkOrigin(this.root, repo);
    const id = 'automated-' + item.number + '-' + randomUUID().slice(0, 8);
    const git = (...args) => this.git(this.root, ...args);
    if (!settings.localIssues) await git('fetch', 'origin', 'main');
    item.base = await this.baseRevision();
    item.branch = 'codex/' + id;
    item.path = this.worktree(id);
    await git('worktree', 'add', '--no-track', '-b', item.branch, item.path, item.base);
  }
  async assertCheckout(item) {
    const git = (...args) => this.git(item.path, ...args);
    check(
      (await git('rev-parse', 'HEAD')) === (item.head ?? item.base) &&
        (await git('branch', '--show-current')) === item.branch,
      'Worker changed Git history or branch',
    );
  }
  async currentMain(item) {
    await this.assertCheckout(item);
    if (!fixture) await checkOrigin(item.path, repo);
    if (settings.localIssues) return this.baseRevision();
    if (settings.delivery === 'local')
      return (await this.git(item.path, 'ls-remote', 'origin', 'refs/heads/main')).split('\t')[0];
    const branch = 'refs/heads/' + item.branch;
    const refs = await this.git(item.path, 'ls-remote', 'origin', 'refs/heads/main', branch);
    const tips = new Map(refs.split('\n').map((line) => line.split('\t').reverse()));
    check(tips.get(branch) === item.head, 'Remote PR branch changed');
    const main = tips.get('refs/heads/main');
    check(/^[a-f0-9]{40}$/.test(main), 'Cannot read remote main');
    return main;
  }
  async validateDiff(item, ...range) {
    const git = (...args) => this.git(item.path, ...args);
    const paths = (await git('diff', ...range, '--no-renames', '--name-only', '-z'))
      .split('\0')
      .filter(Boolean);
    check(
      paths.length && paths.length <= 60 && paths.every(allowedFile),
      'No changes, large diff or excluded file. Inspect the worktree',
    );
    const raw = await git('diff', ...range, '--no-renames', '--raw');
    check(
      !raw.split('\n').some((l) => !/^:(100644|000000) (100644|000000) /.test(l)),
      'File mode needs manual review',
    );
    await git('diff', ...range, '--check');
    const diff = await git('diff', ...range, '--no-ext-diff', '--no-textconv', '-U0');
    check(
      diff.length <= 300000 &&
        !/Binary files|^\+.*(?:-----BEGIN|gh[pousr]_|github_pat_|postgres(?:ql)?:\/\/|sk-proj-)/im.test(diff),
      'Large, binary or potentially sensitive diff. Manual review required',
    );
    return paths;
  }
  async verifyRecovery(item) {
    const id = item.branch?.slice('codex/'.length);
    check(
      new RegExp('^codex/automated-' + item.number + '-[a-f0-9]{8}$').test(item.branch) &&
        item.path === this.worktree(id),
      'Unexpected recovery worktree',
    );
    const git = (...args) => this.git(item.path, ...args);
    const common = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
    check(
      (await git(...common)) === (await this.git(this.root, ...common)) &&
        (await git('branch', '--show-current')) === item.branch,
      'Worktree changed',
    );
    const cp = item.checkpoint;
    const local = await git('rev-parse', 'HEAD');
    check(
      local === (item.head ?? item.base) || local === cp.push?.head,
      'Local branch changed during interruption',
    );
    const ref = 'refs/heads/' + item.branch;
    const remote = settings.localIssues ? '' : (await git('ls-remote', 'origin', ref)).split('\t')[0];
    check(
      settings.delivery === 'local' ? !remote : remote === (item.head ?? '') || remote === cp.push?.head,
      'Remote branch changed during interruption',
    );
    const dirty = await git('status', '--porcelain');
    if (dirty)
      check(
        ['code', 'publish'].includes(cp.step) && !cp.push,
        'Unexpected worktree edits. Inspect before resuming.',
      );
  }
  async resumePush(item) {
    const pending = item.checkpoint.push;
    const local = await this.git(item.path, 'rev-parse', 'HEAD');
    if (local !== pending.head) {
      check(pending.base && local === item.head, 'Unverified pending commit');
      await this.git(item.path, 'merge', '--ff-only', pending.head);
    }
    const ref = 'refs/heads/' + item.branch;
    const remote = settings.localIssues
      ? ''
      : (await this.git(item.path, 'ls-remote', 'origin', ref)).split('\t')[0];
    const localOnly = settings.delivery === 'local';
    if (localOnly) check(!remote, 'Unexpected remote branch for local work');
    if (!localOnly && remote !== pending.head) {
      check(remote === (item.head ?? ''), 'Remote branch changed');
      await this.push(item, pending.head);
    } else {
      item.head = pending.head;
      item.ci = undefined;
    }
    if (pending.base) item.base = pending.base;
    return pending.paths;
  }
  async publish(item, save) {
    if (item.checkpoint?.push) return this.resumePush(item);
    await this.currentMain(item);
    const git = (...args) => this.git(item.path, ...args);
    await git('add', '-A', '--', '.');
    const paths = await this.validateDiff(item, '--cached');
    await git(
      'commit',
      '-m',
      (item.round === 1 ? 'Implement' : item.testFix ? 'Fix local checks for' : 'Address review for') +
        ' Automation issue #' +
        item.number +
        ' (round ' +
        item.round +
        ')',
    );
    const head = await git('rev-parse', 'HEAD');
    if (save) {
      item.checkpoint.push = { head, paths };
      save();
    }
    await this.push(item, head);
    return paths;
  }
  async push(item, head) {
    if (settings.delivery === 'local') {
      item.head = head;
      item.ci = undefined;
      return;
    }
    if (!fixture) await checkOrigin(item.path, repo);
    const git = (...args) => this.git(item.path, ...args);
    await git('push', 'origin', head + ':refs/heads/' + item.branch);
    check(
      (await git('ls-remote', 'origin', 'refs/heads/' + item.branch)).split('\t')[0] === head,
      'Remote commit mismatch',
    );
    item.head = head;
    item.ci = undefined;
  }
  async updateMain(item, save) {
    if (item.checkpoint?.push) return this.resumePush(item);
    const git = (...args) => this.git(item.path, ...args);
    await this.assertCheckout(item);
    check(!(await git('status', '--porcelain')), 'Uncommitted changes in the PR worktree');
    if (!settings.localIssues) await git('fetch', '--no-tags', 'origin', 'refs/heads/main');
    const base = settings.localIssues ? await this.baseRevision() : await git('rev-parse', 'FETCH_HEAD');
    check(
      base !== item.base && (await git('merge-base', item.base, base)) === item.base,
      'Main history was rewritten. Inspect before updating',
    );

    // Compute the merge without touching the index or leaving conflict markers in the worktree.
    // With --stdin Git returns a NUL-delimited clean flag, tree ID and conflicting paths.
    const output = await run(
      'git',
      ['merge-tree', '--write-tree', '--stdin', '--name-only', '--no-messages'],
      {
        cwd: item.path,
        signal: this.signal,
        input: item.head + ' ' + base + '\n',
      },
    );
    const [clean, tree, ...files] = output.split('\0');
    if (clean === '0') {
      item.conflicts = files.filter(Boolean);
      throw Error(
        'Merge conflict with main in ' + item.conflicts.join(', ') + '. Resolve on the existing PR branch.',
      );
    }
    check(clean === '1' && /^[0-9a-f]{40}$/.test(tree), 'Unexpected Git merge result');
    const paths = await this.validateDiff(item, base, tree);
    const head = await git(
      'commit-tree',
      tree,
      '-p',
      item.head,
      '-p',
      base,
      '-m',
      'Merge main into Automation issue #' + item.number + ' for fresh checks and review',
    );
    await this.currentMain(item);
    check(!(await git('status', '--porcelain')), 'PR worktree changed during update');
    if (save) {
      item.checkpoint.push = { head, paths, base };
      save();
    }
    await git('merge', '--ff-only', head);
    await this.push(item, head);
    item.base = base;
    return paths;
  }
  test(item, minutes, progress) {
    return localChecks(item, { signal: this.signal, minutes, progress });
  }
  async sync(item) {
    if (!fixture) await checkOrigin(this.root, repo);
    const dirs = [this.root];
    item.sync = [];
    for (const dir of dirs.filter(existsSync)) {
      const git = (...args) => this.git(dir, ...args);
      try {
        if (
          (await git('branch', '--show-current')) !== 'main' ||
          (await git('status', '--porcelain')) ||
          (await git('remote', 'get-url', 'origin')) !==
            (await this.git(this.root, 'remote', 'get-url', 'origin'))
        ) {
          item.sync.push(dir + ' skipped (not clean main or different remote)');
          continue;
        }
        await git('fetch', 'origin', 'main');
        await git('merge-base', '--is-ancestor', item.merge, 'origin/main');
        await git('merge', '--ff-only', 'origin/main');
        item.sync.push(dir + ' ' + (await git('rev-parse', 'HEAD')));
      } catch {
        item.sync.push(dir + ' sync failed');
      }
    }
  }
}
