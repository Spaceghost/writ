// Private stdio bridge for the Windows Cloud Files projection. Bend decides
// eligibility and revision; the child only maps those decisions to OS I/O.
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { lstat, open, readdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { atomic, privateDirectory } from './broker.mjs';

const maximumFiles = 512;
const maximumBytes = 64 * 1024 * 1024;
const refused = 0xffffffff;

function word(value) {
  const bytes = Buffer.alloc(4);
  bytes.writeUInt32LE(value);
  return bytes;
}
function manifestFrame(files) {
  if (files.length > maximumFiles) throw Error('Too many files for the Explorer view.');
  const chunks = [Buffer.from('WRO1'), word(files.length)];
  for (const file of files) {
    const path = Buffer.from(`${file.connection}/${file.path}`, 'ascii');
    if (path.length > 523 || file.version < 1 || file.size > maximumBytes ||
        !/^[a-f0-9]{64}$/.test(file.digest)) throw Error('Invalid generated Explorer metadata.');
    chunks.push(word(file.version), word(file.size), word(path.length), Buffer.from(file.digest, 'hex'), path);
  }
  return Buffer.concat(chunks);
}
function send(stream, bytes) {
  return new Promise((accept, reject) => stream.write(bytes, error => error ? reject(error) : accept()));
}

export async function serveExplorer(broker, executable, root, onReady = () => {}, identity = randomBytes(16).toString('hex')) {
  const files = await broker.exclusive(() => broker.explorerManifest());
  const versions = new Set(files.map(file => file.version));
  const child = spawn(resolve(executable), [resolve(root), identity], {
    stdio: ['pipe', 'pipe', 'inherit'],
    windowsHide: true
  });
  const exit = once(child, 'close');
  // A pipe write error is reported by the write callback. Keep the stream
  // error from becoming an uncaught event while the process exits.
  child.stdin.on('error', () => {});
  exit.catch(() => {});
  let ready = false;
  async function finish() {
    await send(child.stdin, manifestFrame(files));
    let line = '';
    for await (const chunk of child.stdout) {
      for (const byte of chunk) {
        if (byte !== 10) {
          if (line.length >= 32 || byte < 32 || byte > 126) throw Error('Invalid Explorer transport frame.');
          line += String.fromCharCode(byte);
          continue;
        }
        if (!ready && line === 'READY') {
          ready = true;
          onReady();
        } else {
          const match = /^READ ([1-9][0-9]{0,9})$/.exec(line);
          if (!ready || !match) throw Error('Unexpected Explorer transport frame.');
          const version = Number(match[1]);
          let bytes;
          if (versions.has(version)) {
            try { bytes = await broker.exclusive(() => broker.readExplorerVersion(version)); }
            catch { /* The callback receives a refusal and no payload. */ }
          }
          await send(child.stdin, word(bytes ? bytes.length : refused));
          if (bytes?.length) await send(child.stdin, bytes);
        }
        line = '';
      }
    }
    if (line) throw Error('Incomplete Explorer transport frame.');
    const [code] = await exit;
    if (!ready || code !== 0) throw Error('The Explorer view could not complete.');
  }
  const done = finish().finally(() => { if (!child.stdin.destroyed) child.stdin.end(); });
  done.catch(() => {});
  return { done, stop: () => child.stdin.end(), terminate: () => child.kill() };
}

const run = promisify(execFile);
function syncProvider(line) {
  if (line === 'none' || line === 'unknown') return { registration: line };
  const match = /^registered (\d{1,10}) (-|(?:[a-f0-9]{2}){1,765})$/.exec(line);
  if (!match || Number(match[1]) > 0xffffffff) throw Error('Invalid sync provider observation.');
  const name = match[2] === '-' ? '' : new TextDecoder('utf-8', { fatal: true })
    .decode(Buffer.from(match[2], 'hex')).replace(/[\u0000-\u001f\u007f-\u009f]/gu, '').trim();
  return { registration: 'registered', status: Number(match[1]), name };
}
export async function inspectWindowsFolder(executable, folder, signal) {
  if (!folder) return null;
  try {
    const { stdout } = await run(executable, ['inspect-folder', folder], {
      windowsHide: true, timeout: 12000, maxBuffer: 2048, signal
    });
    const [listing, providerLine, end, ...extra] = stdout.split(/\r?\n/);
    if (end !== '' || extra.length) return null;
    const provider = syncProvider(providerLine);
    if (listing === 'WRWF1 unavailable') return { summary: null, provider };
    const match = /^WRWF1 ([0-9]{1,4}) ([0-9]{1,4}) ([0-9]{1,4}) ([0-9]{1,4}) ([0-9]{1,4}) ([01])$/.exec(listing);
    if (!match) return null;
    const [files, directories, partial, notInSync, links, complete] = match.slice(1).map(Number);
    if (files + directories + links > 4096 || partial > files + directories || notInSync > files + directories) return null;
    return { summary: { files, directories, partial, notInSync, links, complete: complete === 1 }, provider };
  } catch { return null; }
}

export async function stageWindowsRecovery(executable, source, destination, signal) {
  let stdout;
  try {
    ({ stdout } = await run(executable, ['stage-recovery-tree', source, destination], {
      windowsHide: true, timeout: 300000, maxBuffer: 2048, signal
    }));
  } catch (error) {
    const hint = {
      'recovery source is not fully available locally': 'Some items are online only or incomplete. In OneDrive, use Always keep on this device and try again once the download finishes.',
      'recovery path includes an unsupported link': 'The folder contains a link that Writ can’t include in this recovery copy.',
      'recovery source has an alternate data stream': 'A file has additional Windows data that this preview can’t back up.'
    }[error.stderr?.trim()];
    throw Error(hint || 'Writ couldn’t finish the recovery copy. Your original files are still in place.');
  }
  if (!/^WRRT1 [a-f0-9]{64}\r?\n$/.test(stdout))
    throw Error('Writ couldn’t verify the recovery copy.');
}

const recoveryName = /^OneDrive-(desktop|documents|pictures)-(\d{4}-\d{2}-\d{2})-(\d{2})-(\d{2})-(\d{2})-[0-9a-f]{10}$/;
function recoveryDetails(name) {
  const match = recoveryName.exec(name);
  if (!match) return null;
  const [, folder, day, hours, minutes, seconds] = match;
  const created = `${day}T${hours}:${minutes}:${seconds}Z`;
  return Number.isFinite(Date.parse(created)) ? { name, folder, created } : null;
}

// The native helper publishes this marker only after a verified copy.
// Discovery is local presentation and never issues a migration receipt.
export async function completedWindowsRecovery(root, name) {
  if (typeof name !== 'string' || !recoveryDetails(name)) return null;
  const directory = join(root, name), files = join(directory, 'files'), marker = join(directory, 'observed');
  try {
    if (!(await lstat(directory)).isDirectory() || !(await lstat(files)).isDirectory() ||
        !(await lstat(marker)).isFile()) return null;
    const handle = await open(marker, 'r');
    try {
      const header = Buffer.alloc(6);
      const { bytesRead } = await handle.read(header, 0, header.length, 0);
      return bytesRead === header.length && header.toString('ascii') === 'WRRT1\n' ? files : null;
    } finally { await handle.close(); }
  } catch { return null; }
}

export async function listWindowsRecovery(root) {
  const candidates = (await readdir(root)).map(recoveryDetails).filter(Boolean);
  candidates.sort((a, b) => b.created.localeCompare(a.created) || b.name.localeCompare(a.name));
  const copies = [];
  for (const candidate of candidates) {
    if (await completedWindowsRecovery(root, candidate.name)) copies.push(candidate);
    if (copies.length === 20) break;
  }
  return copies;
}

export async function compareWindowsRecovery(executable, source, root, name, folder, signal) {
  if (typeof name !== 'string' || recoveryDetails(name)?.folder !== folder ||
      !await completedWindowsRecovery(root, name)) throw Error('Choose a completed recovery copy for this folder.');
  let stdout;
  try {
    ({ stdout } = await run(executable, ['compare-recovery-tree', source, join(root, name)], {
      windowsHide: true, timeout: 300000, maxBuffer: 2048, signal
    }));
  } catch (error) {
    if (error.stderr?.trim() === 'recovery source is not fully available locally')
      throw Error('Some items are online only or incomplete. Make them available on this device before checking.');
    throw Error('Writ couldn’t finish checking these folders. Try again after closing any open files.');
  }
  if (/^WRRC1 match\r?\n$/.test(stdout)) return { comparison: 'match' };
  const result = /^WRRC1 (changed|copy-changed) ([0-9]{1,4}) ([0-9]{1,4}) ([0-9]{1,4})\r?\n$/.exec(stdout);
  if (!result) throw Error('Writ couldn’t read the folder comparison.');
  const [added, missing, modified] = result.slice(2).map(Number);
  if (added + modified > 4096 || missing + modified > 4096)
    throw Error('Writ couldn’t read the folder comparison.');
  return { comparison: result[1], added, missing, modified };
}

export async function readWindowsRecoveryInventory(root, name, folder) {
  if (typeof name !== 'string' || recoveryDetails(name)?.folder !== folder ||
      !await completedWindowsRecovery(root, name)) throw Error('Choose a completed recovery copy for this folder.');
  const handle = await open(join(root, name, 'observed'), 'r');
  let bytes;
  try {
    const { size } = await handle.stat();
    if (size < 6 || size > 16 * 1024 * 1024) throw Error('The saved recovery inventory is unavailable.');
    const buffer = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    if (bytesRead !== size) throw Error('The saved recovery inventory changed.');
    bytes = buffer.subarray(0, size);
  } finally { await handle.close(); }
  const rows = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n');
  if (rows.shift() !== 'WRRT1' || rows.pop() !== '' || rows.length > 4096)
    throw Error('The saved recovery inventory is unavailable.');
  const entries = new Map(), files = [];
  let roots = 0;
  for (const row of rows) {
    const tab = row.indexOf('\t');
    const facts = /^([DF]) \d{1,20} [a-f0-9]{32}(?: (\d{1,8}) ([a-f0-9]{64}))?$/.exec(row.slice(0, tab));
    const path = row.slice(tab + 1);
    if (tab < 2 || !facts || entries.has(path) || /[\u0000-\u001f]/u.test(path))
      throw Error('The saved recovery inventory is unavailable.');
    const [, kind, count, sha256] = facts;
    if (kind === 'D' && count === undefined) {
      if (path) entries.set(path, { folder: true });
      else roots++;
    } else if (kind === 'F' && path && count !== undefined && Number(count) <= 67108864) {
      entries.set(path, { folder: false, size: Number(count), sha256 });
      files.push(path);
    } else throw Error('The saved recovery inventory is unavailable.');
  }
  if (roots !== 1) throw Error('The saved recovery inventory is unavailable.');
  return { inventory: createHash('sha256').update(bytes).digest('hex'), files, entries };
}

export async function restoreWindowsRecovery(executable, source, root, name, folder, member, inventory, signal) {
  let stdout;
  try {
    ({ stdout } = await run(executable,
      ['restore-recovery-file', source, join(root, name), member, folder, inventory], {
        windowsHide: true, timeout: 120000, maxBuffer: 2048, signal
      }));
  } catch (error) {
    const hint = {
      'a file already exists at the restore location': 'A file already exists at that location. It was preserved.',
      'the recovery inventory changed': 'The saved inventory changed. Reopen the recovery copy before trying again.',
      'the saved file bytes changed': 'The saved file differs from its inventory. Writ couldn’t restore it.',
      'the Windows folder moved': 'The Windows folder moved. Reopen the review.',
      'recovery destination folder identity changed': 'The original destination folder was replaced. You can open the recovery copy in Explorer.'
    }[error.stderr?.trim()];
    throw Error(hint || 'Writ couldn’t restore the file. Check that its original folder still exists.');
  }
  if (!/^WRRS1\r?\n$/.test(stdout)) throw Error('Check the original folder for the restored file.');
}

const leaseName = /^\d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2} [a-f0-9]{8}$/;

// A lease is written before the native child can register a root. The token
// binds recovery to exactly that native registration, even after a crash.
export class ExplorerProjection {
  constructor(executable, state, parent) {
    this.executable = executable;
    this.leasePath = join(state, 'explorer.json');
    this.parent = parent;
    this.operation = Promise.resolve();
    this.session = null;
    this.closing = false;
  }
  async readLease() {
    let file;
    try { file = await open(this.leasePath, 'r'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try {
      const buffer = Buffer.alloc(513);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead === buffer.length) throw Error('Explorer recovery record is too large.');
      const lease = JSON.parse(buffer.subarray(0, bytesRead).toString('utf8'));
      if (!lease || typeof lease.name !== 'string' || !leaseName.test(lease.name) ||
          typeof lease.identity !== 'string' || !/^[a-f0-9]{32}$/.test(lease.identity) ||
          !lease.name.endsWith(lease.identity.slice(0, 8))) throw Error('Explorer recovery record is invalid.');
      return lease;
    } finally { await file.close(); }
  }
  async recover() {
    const lease = await this.readLease();
    if (!lease) return;
    try {
      await run(this.executable, ['cleanup', join(this.parent, lease.name), lease.identity],
        { windowsHide: true, timeout: 20000, maxBuffer: 8192 });
    } catch { throw Error('Close files in the online folder and retry. Writ kept the recovery record.'); }
    await unlink(this.leasePath);
  }
  async start(broker) {
    await this.recover();
    await privateDirectory(this.parent);
    const identity = randomBytes(16).toString('hex');
    const name = new Date().toISOString().slice(0, 19).replace('T', ' ').replaceAll(':', '-') + ' ' + identity.slice(0, 8);
    const root = join(this.parent, name);
    await atomic(this.leasePath, JSON.stringify({ name, identity }));
    let ready;
    const started = new Promise(resolve => { ready = resolve; });
    const session = { ...await serveExplorer(broker, this.executable, root, ready, identity), root };
    this.session = session;
    const finished = () => {
      if (this.session === session) {
        this.session = null;
      }
    };
    session.done.then(finished, finished);
    await Promise.race([started, session.done.then(() => { throw Error('The Explorer view closed during startup.'); })]);
    return root;
  }
  serialize(work) {
    const next = this.operation.then(work);
    this.operation = next.catch(() => {});
    return next;
  }
  open(broker) {
    return this.serialize(() => {
      if (this.closing) throw Error('Writ is closing the online folder.');
      return this.session?.root ?? this.start(broker);
    });
  }
  async release() {
    if (this.session) {
      const session = this.session;
      session.stop();
      await session.done.catch(() => {});
    }
    await this.recover();
  }
  refresh(broker) {
    return this.serialize(async () => {
      if (this.closing || !this.session) return false;
      await this.release();
      if (this.closing) return false;
      await this.start(broker);
      return true;
    });
  }
  close() {
    this.closing = true;
    return this.serialize(() => this.release());
  }
}
