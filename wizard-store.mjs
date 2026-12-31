import {
  linkSync, lstatSync, mkdtempSync, readdirSync, readFileSync, realpathSync,
  rmSync, writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  checkSelfCheckout, cleanupWarning, directory, location, statePath, validate, withRegistrationLock,
} from './profile.mjs';
import { attempt, requireInput } from './wizard-inspect.mjs';

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const storageError = 'Check private profile storage, permissions and any interrupted registration.';
// Fetch's blocked HTTP ports in the supported dashboard range (1024–65535).
const restricted = new Set([
  1719, 1720, 1723, 2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566,
  6665, 6666, 6667, 6668, 6669, 6679, 6697, 10080,
]);

function available(port) {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export function registration(folder = directory, state = statePath, free = available, write = writeFileSync, remove = rmSync) {
  function inventory(binding) {
    const names = new Set(binding ? [] : ['self']);
    const ports = new Set();
    const states = new Set();
    if (stat(folder)) {
      requireInput(realpathSync(folder) === folder && !(stat(folder).mode & 0o022), storageError);
      for (const entry of readdirSync(folder, { withFileTypes: true })) {
        const path = join(folder, entry.name);
        if (entry.name.endsWith('.json')) {
          requireInput(entry.isFile(), storageError);
          const p = validate(JSON.parse(readFileSync(path, 'utf8')));
          names.add(entry.name.slice(0, -5).toLowerCase());
          ports.add(p.port);
          states.add(state(p));
        } else if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== binding) {
          names.add(entry.name.toLowerCase());
          const draft = join(path, 'pending.json');
          if (stat(draft)) {
            requireInput(stat(draft).isFile(), storageError);
            ports.add(JSON.parse(readFileSync(draft, 'utf8')).port);
          }
        }
      }
    }
    return { names, ports, states };
  }
  const suggest = (repo) => attempt(storageError, async () => {
    const { names, ports } = inventory();
    const base = repo.split('/')[1].toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[-_]+/, '')
      .slice(0, 40) || 'project';
    let name = base;
    for (let i = 2; names.has(name); i++) name = base + '-' + i;
    for (let port = 47832; port < 47932; port++)
      if (!ports.has(port) && await free(port)) return { name, port };
    throw Error();
  });

  function unique(name, profile) {
    // Only a validated bootstrap checkout can consume its own reservation.
    const binding = profile.selfDevelopment;
    if (binding) {
      checkSelfCheckout(name, profile);
      const reservation = join(folder, name, 'pending.json');
      requireInput(stat(reservation)?.isFile(), storageError);
      const draft = JSON.parse(readFileSync(reservation, 'utf8'));
      requireInput(draft.selfDevelopment === true && draft.checkout === profile.checkout &&
        draft.repo === profile.repo && draft.port === profile.port, storageError);
    }
    const { names, ports, states } = inventory(binding ? name : undefined);
    requireInput(!names.has(name) && !stat(join(folder, name + '.json')) && (binding || !stat(join(folder, name))),
      'That name is reserved or already used. Choose another profile name.');
    requireInput(!ports.has(profile.port), 'That port is assigned. Choose another dashboard port.');
    const path = state(profile);
    requireInput(!states.has(path) && !stat(path),
      'This target already has a profile or private history. Inspect existing state before continuing.');
  }

  const register = (name, profile, save, beforePublish) => attempt(storageError, async () => {
    location(name);
    validate(profile);
    requireInput(!restricted.has(profile.port),
      'Browsers block this port. Choose another dashboard port, such as 47832.');
    unique(name, profile);
    requireInput(await free(profile.port), 'Port unavailable. Choose another dashboard port.');
    if (!save) return;

    // Finish asynchronous verification after the port probe, outside the synchronous lock.
    if (beforePublish) await beforePublish();
    return withRegistrationLock(folder, () => {
      unique(name, profile);
      const temp = mkdtempSync(join(folder, '.register-'));
      try {
        const file = join(temp, 'profile');
        write(file, JSON.stringify(profile, null, 2) + '\n', { mode: 0o600, flag: 'wx', flush: true });
        // The exclusive link commits the registration. Cleanup cannot undo it.
        linkSync(file, join(folder, name + '.json'));
      } catch (error) {
        remove(temp, { recursive: true, force: true });
        throw error;
      }
      try {
        remove(temp, { recursive: true, force: true });
      } catch {
        return cleanupWarning;
      }
    });
  });
  return { suggest, register };
}
