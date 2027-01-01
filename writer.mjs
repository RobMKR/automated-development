import { createRequire } from 'node:module';
import { join } from 'node:path';

export const claimWriter = (dir) => exclusive(dir, 'writer.sqlite');

// Control commands must remain available while the batch owns writer.sqlite.
// Serialize only the short session switch and each read/command pair.
export function withControlLock(dir, action) {
  const release = exclusive(dir, 'controls.sqlite');
  try {
    return action();
  } finally {
    release();
  }
}

function exclusive(dir, file) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(join(dir, file));
  try {
    db.exec('BEGIN EXCLUSIVE');
    return () => db.close();
  } catch (error) {
    db.close();
    throw Error(file === 'writer.sqlite' ? 'Unable to acquire the exclusive runner lock'
      : 'Run controls busy. Refresh and try again.', { cause: error });
  }
}
