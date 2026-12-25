import { settings } from './settings.mjs';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { run } from './process.mjs';
import { check } from './github.mjs';

export async function checkDocker(signal) {
  const docker = (args) => run('docker', args, { signal, timeout: 15000, silent: true });
  try {
    const endpoint =
      process.env.DOCKER_HOST && !process.env.DOCKER_CONTEXT
        ? process.env.DOCKER_HOST
        : await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    check(endpoint.startsWith('unix:///'), 'Expected a local Docker socket');
    await docker(['version', '--format', '{{.Server.Version}}']);
  } catch {
    signal?.throwIfAborted();
    throw Error('Start Docker on this Mac and select a local Docker context before running tests.');
  }
}

// Build with only the repository's locked dependency manifests. PR source is unpacked
// later inside a disposable container sharing only the test database's loopback.
export function imageRecipe(profile) {
  // Older dashboard fixtures look for the macOS executable before falling back to
  // a downloaded browser. Point that path at the container's Chromium as well.
  const browser = '/Applications/Google Chrome.app/Contents/MacOS';
  return `
FROM node:24-bookworm-slim
${
  profile.checks.includes('test:ui')
    ? `RUN apt-get update && apt-get install -y --no-install-recommends ${profile.selfDevelopment ? 'git ' : ''}chromium fonts-liberation ca-certificates && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/google/chrome && ln -s /usr/bin/chromium /opt/google/chrome/chrome`
    : ''
}
${profile.selfDevelopment ? `RUN mkdir -p "${browser}" && ln -s /usr/bin/chromium "${browser}/Google Chrome"` : ''}
RUN mkdir /work && chown node:node /work
WORKDIR /work
COPY --chown=node:node . .
USER node
RUN npm ci --ignore-scripts --no-audit --no-fund && npm cache clean --force
ENV NEXT_TELEMETRY_DISABLED=1 CI=1 PGHOST=127.0.0.1 PGDATABASE=automation PGUSER=automation PGPASSWORD=ephemeral-local-check
`;
}
export async function localChecks(item, { signal, minutes = 25, progress = () => {} } = {}) {
  const { head, base, number, path: cwd } = item;
  check(/^[0-9a-f]{40}$/.test(head), 'Expected a full commit SHA for local checks');
  check(/^[0-9a-f]{40}$/.test(base) && Number.isSafeInteger(number) && number > 0, 'Missing issue or base');
  await checkDocker(signal);
  const dir = mkdtempSync(join(tmpdir(), 'automation-check-'));
  const db = 'automation-test-' + randomUUID(),
    app = db + '-app';
  const limit = AbortSignal.timeout(minutes * 60000);
  const stop = signal ? AbortSignal.any([signal, limit]) : limit;
  const exec = (cmd, args, options) =>
    run(cmd, args, { cwd, signal: stop, timeout: minutes * 60000, ...options });
  const docker = (args, options) => exec('docker', args, options);
  const log = [];
  const onLine = (line) => {
    log.push(line.slice(0, 350));
    if (log.length > 65) log.shift();
    // Report known milestones only. Test output can include arbitrary project data.
    if (/^> npm run typecheck/.test(line)) step('Checking workspace types');
  };
  const steps = [];
  let stage = 'Preparing test image';
  const step = (name) => {
    stage = name;
    progress(name);
  };
  try {
    step(stage);
    const deps = join(dir, 'deps'),
      source = join(dir, 'snapshot.tar'),
      id = join(dir, 'image');
    mkdirSync(deps);
    await exec('git', ['archive', '-o', source, head]);
    const manifests = (await exec('git', ['ls-tree', '-r', '--name-only', head]))
      .split('\n')
      .filter(
        (s) => /^(?:[a-zA-Z0-9_@.-]+\/)*package\.json$/.test(s) && !s.startsWith('-') && !s.includes('..'),
      );
    await exec('tar', ['-xf', source, '-C', deps, 'package-lock.json', ...manifests]);
    await docker(['build', '--iidfile', id, '-f', '-', deps], { input: imageRecipe(settings) });
    const image = readFileSync(id, 'utf8').trim();
    check(/^sha256:[0-9a-f]{64}$/.test(image), 'Missing test image');
    if (settings.postgres) {
      step('Starting isolated PostgreSQL');
      await docker([
        'run',
        '-d',
        '--network',
        'none',
        '--name',
        db,
        '--tmpfs',
        '/var/lib/postgresql/data',
        '-e',
        'POSTGRES_USER=automation',
        '-e',
        'POSTGRES_PASSWORD=ephemeral-local-check',
        'postgres:17-alpine',
      ]);
      for (let i = 0; ; i++) {
        try {
          await docker(['exec', db, 'pg_isready', '-h', '127.0.0.1', '-U', 'automation']);
          break;
        } catch (err) {
          if (i >= 30 || stop.aborted) throw err;
          await wait(500, undefined, { signal: stop });
        }
      }
    }
    await docker([
      'run',
      '-d',
      '--network',
      settings.postgres ? 'container:' + db : 'none',
      '-e',
      'EXPO_PUBLIC_API_URL=http://localhost:3001',
      '-e',
      'EXPO_PUBLIC_DEMO_MODE=false',
      '-e',
      'EXPO_OFFLINE=1',
      ...(settings.postgres
        ? ['-e', 'DATABASE_URL=postgresql://automation:ephemeral-local-check@127.0.0.1:5432/automation']
        : []),
      '--name',
      app,
      '--shm-size=1g',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--pids-limit=1024',
      '--mount',
      'type=bind,source=' + source + ',target=/snapshot.tar,readonly',
      image,
      'sleep',
      'infinity',
    ]);
    await docker(['exec', app, 'tar', '--no-same-owner', '-xf', '/snapshot.tar']);
    // The archive contains no Git metadata. Send only the cumulative feature patch
    // to the isolated checker. Never execute code from the PR on the host.
    const patch =
      settings.checks.includes('check:docs') &&
      (await exec('git', [
        'diff',
        '--no-ext-diff',
        '--no-textconv',
        '--no-renames',
        '-U0',
        base + '...' + head,
        '--',
        'docs/features/',
      ]));
    for (const command of settings.checks) {
      step('Running npm run ' + command);
      log.length = 0;
      try {
        if (command === 'check:docs' && settings.strict) {
          await docker(['exec', '-i', app, 'sh', '-c', 'npm run check:docs -- ' + number + ' --stdin 2>&1'], {
            input: patch,
            onLine,
          });
        } else {
          await docker(['exec', app, 'sh', '-c', 'npm run ' + command + ' 2>&1'], { onLine });
        }
      } catch (error) {
        if (stop.aborted || !log.length) throw error;
        return { head, state: 'failed', steps, failed: command, failures: log.join('\n').slice(-6500) };
      }
      steps.push('npm run ' + command);
    }
    return { head, state: 'passed', steps };
  } catch (error) {
    signal?.throwIfAborted();
    throw Error(
      (limit.aborted ? 'Local check timeout' : 'Local test infrastructure failed') +
        ' during ' +
        stage +
        ': ' +
        error.message.slice(-240),
    );
  } finally {
    for (const name of [app, db])
      await run('docker', ['rm', '-fv', name], { timeout: 30000 }).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  }
}
