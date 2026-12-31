import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';

export const ghBin = existsSync('/opt/homebrew/bin/gh') ? '/opt/homebrew/bin/gh' : 'gh';
// Pin every Git read, including child Git processes, even if replacement refs
// appear between validation and use or the parent selects a custom namespace.
export const gitContentEnv = Object.freeze({ GIT_NO_REPLACE_OBJECTS: '1' });

export function run(
  command,
  args,
  {
    cwd,
    signal,
    input,
    onSpawn,
    onLine,
    timeout = 60000,
    env = {},
    inheritEnv = true,
    max = 16000000,
    silent = false,
  } = {},
) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      detached: true,
      stdio: 'pipe',
      env: {
        ...(inheritEnv ? process.env : {}),
        GH_PROMPT_DISABLED: '1',
        GIT_TERMINAL_PROMPT: '0',
        GIT_SSH_COMMAND: 'ssh -oBatchMode=yes -oStrictHostKeyChecking=yes',
        ...env,
        ...(command === 'git' && gitContentEnv),
      },
    });
    onSpawn?.(child.pid);
    let output = '',
      errors = '',
      stopped;
    const abort = () => stop(signal.reason);
    function stop(reason) {
      if (stopped) return;
      stopped = reason;
      if (child.pid) {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {}
        setTimeout(() => {
          if (child.exitCode == null && child.signalCode == null) {
            try {
              process.kill(-child.pid, 'SIGKILL');
            } catch {}
          }
        }, 3000).unref();
      }
    }
    const timer = setTimeout(() => stop(Error(command + ' timed out')), timeout);
    signal?.addEventListener('abort', abort, { once: true });
    child.on('error', (e) => {
      stopped = e;
    });
    child.stdin.on('error', () => {});
    if (onLine)
      createInterface({ input: child.stdout }).on('line', (line) => {
        try {
          onLine(line);
        } catch (err) {
          stop(err);
        }
      });
    else
      child.stdout.setEncoding('utf8').on('data', (s) => {
        output += s;
        if (output.length > max) stop(Error('Output limit exceeded'));
      });
    child.stderr.setEncoding('utf8').on('data', (s) => {
      errors = (errors + s).slice(-1500);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (stopped) reject(stopped);
      else if (code !== 0)
        reject(Error(command + ' exited ' + code + (silent ? '' : ': ' + errors.trim().slice(-420))));
      else resolve(output.trimEnd());
    });
    child.stdin.end(input);
  });
}
