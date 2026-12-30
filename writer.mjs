import { createRequire } from 'node:module';
import { join } from 'node:path';

export function claimWriter(dir) {
  const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
  const db = new DatabaseSync(join(dir, 'writer.sqlite'));
  try {
    db.exec('BEGIN EXCLUSIVE');
    return () => db.close();
  } catch (error) {
    db.close();
    throw Error('Unable to acquire the exclusive runner lock', { cause: error });
  }
}
