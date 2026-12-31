import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import {
  blockedPortMessage, browserBlocksPort, checkSelfCheckout, directory, location, publishProfile,
  statePath, validate, withRegistrationLock,
} from './profile.mjs';
import { attempt, requireInput } from './wizard-inspect.mjs';

const stat = (path) => lstatSync(path, { throwIfNoEntry: false });
const storageError = 'Check private profile storage, permissions and any interrupted registration.';

function available(port) {
  return new Promise((resolve) => {
    const server = createServer((socket) => socket.destroy());
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

export function registration(folder = directory, state = statePath, free = available, write, remove) {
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
    requireInput(!browserBlocksPort(profile.port), blockedPortMessage);
    unique(name, profile);
    requireInput(await free(profile.port), 'Port unavailable. Choose another dashboard port.');
    if (!save) return;

    // Finish asynchronous verification after the port probe, outside the synchronous lock.
    if (beforePublish) await beforePublish();
    return withRegistrationLock(folder, () => {
      unique(name, profile);
      return publishProfile(join(folder, name + '.json'), profile, write, remove);
    });
  });
  return { suggest, register };
}
