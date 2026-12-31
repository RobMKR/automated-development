import { loadProfile, offlineProfile, statePath, repository } from './profile.mjs';
import { lstatSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';

export const fixture = !!process.env.NODE_TEST_CONTEXT || process.argv[1]?.endsWith('/dashboard-check.mjs');
// Only the CLI handles this mode in-process, after strict dashboard argument parsing.
export const offline = process.argv[1]?.endsWith('/cli.mjs') && process.argv[2] === 'dashboard' &&
  process.argv.includes('--offline');
if (offline && fixture) throw Error('Test context cannot open private history');
export const settings = fixture
  ? {
      private: true,
      repo: 'test-owner/sample-app',
      account: 'test-owner',
      node: 'R_testRepo',
      port: 47192,
      checkout: import.meta.dirname,
      postgres: true,
      strict: true,
      delivery: 'direct',
      merge: true,
      sol: 'automation-sol-code',
      astra: 'automation-astra-review',
      checks: ['check:docs', 'check', 'test:ui'],
      project: { id: 'PVT_testBoard', number: 1, owner: 'test-owner', kind: 'user', autoClose: 9 },
      slack: {
        team: 'TTESTTEAM00',
        channel: 'CTESTCHAN00',
        name: 'agentic-development',
        workspace: 'automation',
      },
    }
  : (offline ? offlineProfile : loadProfile)(process.env.AUTOMATION_PROFILE || 'default');
export const { owner, name } = repository(settings.repo);
export const fingerprint = createHash('sha256').update(JSON.stringify(settings)).digest('hex');
if (!fixture && process.env.AUTOMATION_BINDING && process.env.AUTOMATION_BINDING !== fingerprint)
  throw Error('Profile changed. Restart the dashboard.');
export const stateDir = statePath(settings);
if (offline) {
  for (const dir of [dirname(stateDir), stateDir]) {
    const stat = lstatSync(dir, { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) throw Error('Invalid private history directory');
  }
}
if (!fixture) mkdirSync(stateDir, { recursive: true, mode: 0o700 });
