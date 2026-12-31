import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { statePath } from './profile.mjs';
import { registration } from './wizard-store.mjs';
import { wizardSession } from './wizard.mjs';

// The browser and protocol tests share the real review and publication path.
// All targets, external reads, occupied ports and history are disposable.
export function wizardFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'registration-')));
  const folder = join(root, 'profiles');
  const state = (profile) => join(root, 'history', basename(statePath(profile)));
  const occupied = new Set();
  const free = async (port) => !occupied.has(port);
  const storage = registration(folder, state, free);
  const project = {
    identity: { repo: 'sample/catalog', account: 'operator', private: false, node: 'R_catalog',
      checkout: join(root, 'target') },
    head: 'a'.repeat(40), framework: 'Node.js', squash: true,
    scripts: ['build', 'test:unit', 'migrate', 'check:docs'], checks: ['test:unit'], postgres: false,
  };
  const calls = [];
  const source = {
    async detect() {
      calls.push('detect');
      return project.identity.repo;
    },
    async inspect() {
      calls.push('inspect');
      return structuredClone(project);
    },
  };
  function session() {
    return wizardSession(source, storage);
  }
  mkdirSync(project.identity.checkout);
  return { root, folder, state, occupied, free, storage, project, calls, source, session,
    dispose: () => rmSync(root, { recursive: true, force: true }) };
}

export async function draft(request, extra = {}) {
  const origin = await request('detect', {});
  const { inspection, name, port, checks, postgres } = await request('inspect', origin);
  return { inspection, name, port, checks, postgres, direct: false, public: false, merge: false, ...extra };
}
