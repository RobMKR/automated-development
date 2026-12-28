import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { check } from './validation.mjs';

function directoryIdentity(path) {
  const stat = lstatSync(path, { bigint: true });
  check(stat.isDirectory(), 'Invalid private directory');
  return [stat.dev, stat.ino].join('/');
}

// Node has no portable openat. In the single-threaded offline server, use
// the kernel's working directory reference for one strictly synchronous
// operation. A rename cannot redirect a relative lookup through a new link.
export function privateAccess(dir, expectedId) {
  const root = resolve(dir);
  const parent = dirname(root);
  const parentId = directoryIdentity(parent);
  const rootId = directoryIdentity(root);
  check(expectedId === undefined || expectedId === rootId, 'Private directory changed');
  check(realpathSync.native(root) === root, 'Private directory changed');
  return (operation) => {
    check(directoryIdentity(parent) === parentId && directoryIdentity(root) === rootId &&
      realpathSync.native(root) === root, 'Private directory changed');
    const previous = process.cwd();
    process.chdir(root);
    try {
      check(directoryIdentity('.') === rootId, 'Private directory changed');
      return operation();
    } finally {
      process.chdir(previous);
    }
  };
}

function ensureChild(parent, path) {
  return parent(() => {
    const name = basename(path);
    if (!lstatSync(name, { throwIfNoEntry: false })) mkdirSync(name, { mode: 0o700 });
    // Match the absolute path to the child of the pinned working directory.
    return privateAccess(path, directoryIdentity(name));
  });
}

export function privateStateAccess(path) {
  const parent = dirname(path);
  // A GitHub-backed local profile can have no history directory yet.
  const access = lstatSync(parent, { throwIfNoEntry: false })
    ? privateAccess(parent)
    : ensureChild(privateAccess(dirname(parent)), parent);
  return ensureChild(access, path);
}

const maxRecordBytes = 32n * 1024n * 1024n;
export function readPrivate(path) {
  const before = lstatSync(path, { bigint: true });
  check(before.isFile() && before.nlink === 1n && before.size <= maxRecordBytes, 'Invalid private record');
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd, { bigint: true });
    check(stat.dev === before.dev && stat.ino === before.ino && stat.isFile() &&
      stat.nlink === 1n && stat.size <= maxRecordBytes, 'Invalid private record');
    return JSON.parse(readFileSync(fd, 'utf8'));
  } finally {
    closeSync(fd);
  }
}
