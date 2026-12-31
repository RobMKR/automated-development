import { run } from './process.mjs';

// Also used before a first profile exists.
export async function checkDocker(signal, execute = run, environment = process.env) {
  const docker = (args) => execute('docker', args, { signal, timeout: 15000, silent: true, max: 4096 });
  try {
    const endpoint =
      environment.DOCKER_HOST && !environment.DOCKER_CONTEXT
        ? environment.DOCKER_HOST
        : await docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']);
    if (!endpoint.startsWith('unix:///')) throw Error('Expected a local Docker socket');
    await docker(['version', '--format', '{{.Server.Version}}']);
  } catch {
    signal?.throwIfAborted();
    throw Error('Start Docker on this Mac and select a local Docker context before running tests.');
  }
}
