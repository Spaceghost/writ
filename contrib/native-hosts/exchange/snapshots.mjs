// Local operator I/O only. Never publish an Exchange database until a fresh
// monitor has replayed the complete snapshot. No entry point overwrites an
// existing directory or chooses a recovery point on the operator's behalf.
import { createHash } from 'node:crypto';
import { closeSync, constants, copyFileSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync,
  readSync, realpathSync, renameSync, rmdirSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { openStore, outsideCheckout } from './store.mjs';

const snapshot = 'exchange.snapshot';
const incoming = 'pending';

function stage(source, destination) {
  const path = resolve(destination);
  const canonical = join(realpathSync(dirname(path)), basename(path));
  outsideCheckout(path);
  outsideCheckout(canonical);
  if (canonical.startsWith(realpathSync(source) + sep)) throw Error('Keep the backup separate from the workspace.');
  mkdirSync(path, { mode: 0o700 });
  const parent = realpathSync(path);
  const directory = join(parent, incoming);
  mkdirSync(directory, { mode: 0o700 });
  return { parent, directory, file: join(directory, 'exchange.sqlite') };
}

function checkPrivate(path, directory) {
  const meta = lstatSync(path);
  if (meta.uid !== process.getuid() || (meta.mode & 0o077) ||
      !(directory ? meta.isDirectory() : meta.isFile() && meta.nlink === 1 && meta.size > 0)) {
    throw Error('Use only private local backup files and directories.');
  }
}

function hashFile(file) {
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || !before.size) throw Error('Invalid backup file.');
    const buffer = Buffer.alloc(1024 * 1024);
    const hash = createHash('sha256');
    let remaining = before.size;
    while (remaining) {
      const n = readSync(fd, buffer, 0, Math.min(buffer.length, remaining), null);
      if (!n) throw Error('Incomplete backup file.');
      hash.update(buffer.subarray(0, n));
      remaining -= n;
    }
    if (fstatSync(fd).ctimeMs !== before.ctimeMs) throw Error('Backup changed during verification.');
    return hash.digest('hex');
  } finally { closeSync(fd); }
}

function inspect(directory, policy) {
  const copy = openStore(directory, policy);
  try { return copy.integrity(); }
  finally { copy.close(); }
}

function sync(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function finish({ parent, directory, file }, name) {
  sync(file);
  // A standalone snapshot must not require an uncheckpointed sidecar.
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (lstatSync(file + suffix, { throwIfNoEntry: false })) throw Error('Backup still has an active journal.');
  }
  renameSync(file, join(parent, name));
  rmdirSync(directory);
  sync(parent);
  sync(dirname(parent));
}

export async function saveBackup(store, source, destination, policy) {
  const prepared = stage(source, destination);
  const tip = await store.snapshot(prepared.file);
  const copy = inspect(prepared.directory, policy);
  if (copy.domain !== tip.domain || copy.revision !== tip.revision || copy.digest !== tip.digest) {
    throw Error('Snapshot differs from the original read transaction.');
  }
  const sha256 = hashFile(prepared.file);
  finish(prepared, snapshot);
  return { ...copy, sha256 };
}

export function restoreBackup(source, destination, expected, policy) {
  const directory = resolve(source);
  checkPrivate(directory, true);
  outsideCheckout(realpathSync(directory));
  const input = join(directory, snapshot);
  checkPrivate(input, false);
  if (!/^[a-f0-9]{64}$/.test(expected) || hashFile(input) !== expected) throw Error('Backup SHA-256 mismatch.');
  const prepared = stage(directory, destination);
  copyFileSync(input, prepared.file, constants.COPYFILE_EXCL);
  if (hashFile(prepared.file) !== expected) throw Error('Backup changed during copy.');
  const copy = inspect(prepared.directory, policy);
  finish(prepared, 'exchange.sqlite');
  return copy;
}
