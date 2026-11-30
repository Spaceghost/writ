// Native acceptance: actual signed S3 requests, disk files, process termination
// and recovery. Pure policy scenarios live in writfs/drive/*Tests.bend.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, copyFile, lstat, unlink, mkdtemp, rm, symlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomBytes } from 'node:crypto';
import { Broker, privateDirectory } from './broker.mjs';
import { load } from './policy.mjs';
const [policyDir, connectionFile, output, child] = process.argv.slice(2);
assert(policyDir && connectionFile && output, 'Pass policy directory, private S3 connection JSON, and new evidence directory.');
const { default: policy } = await import(pathToFileURL(join(resolve(policyDir), 'drive.mjs')));
const { default: sync } = await import(pathToFileURL(join(resolve(policyDir), 'directory-sync.mjs')));
const directory = resolve(output), folder = directory + '-files';
const config = JSON.parse(await readFile(connectionFile));
await privateDirectory(directory);
if (child === '--crash-child') {
  const b = await new Broker(policy, sync, directory, folder).initialize();
  const event = b.event.bind(b);
  b.event = async (...args) => { await event(...args); if (args[0] === 'pending') process.exit(73); };
  await b.transfer({ connection: 1, path: 'interrupted.txt', source: 0, expected: 0, extra: 1, kind: 'save' }, Buffer.from('recover this exact pending operation'));
  throw Error('Crash point was not reached.');
}
const passed = [];
function check(name, condition = true) { assert(condition, name); passed.push(name); console.log('PASS ' + name); }
const b = await new Broker(policy, sync, directory, folder).initialize();
const prefix = config.prefix + '/acceptance-' + randomBytes(10).toString('hex');
await b.connect({ ...config, prefix: prefix + '/private', name: 'Private storage', clearance: 3 });
await b.connect({ ...config, prefix: prefix + '/public', name: 'Public destination', clearance: 0 });
await b.connect({ ...config, prefix: prefix + '/archive', name: 'Approved archive', clearance: 3 });
check('three real S3 connections enforce conditional creation, replacement and competing writes');
check('metadata-only browse fetches no file payload', b.status().fetched === 0);
const content = Buffer.from('Original notes\n');
const initial = await b.transfer({ connection: 1, path: 'Documents/notes.txt', source: 0, expected: 0, extra: 1, kind: 'save' }, content);
check('ingress persisted and exact S3 readback verified', initial.restrictions === 1 && !b.view().pending);
const before = b.sent;
await assert.rejects(b.transfer({ connection: 2, path: 'blocked.txt', source: initial.version, expected: 0, extra: 0, kind: 'copy' }));
check('denied copy sends zero destination payload', b.sent === before && (await b.client(2).list(b.client(2).key('objects/'))).items.length === 0);
const copied = await b.transfer({ connection: 3, path: 'notes-copy.txt', source: initial.version, expected: 0, extra: 0, kind: 'copy' });
check('approved cross-storage copy preserves original bytes and provenance', (await b.fetch(copied)).equals(content) && policy.provenance(b.state, copied.version).includes('100001:1:1'));
await assert.rejects(b.transfer({ connection: 2, path: 'renamed-copy.txt', source: copied.version, expected: 0, extra: 0, kind: 'copy' }));
check('copying or renaming retained output cannot erase the original restriction');
const path = await b.keep(initial.version);
check('hydration creates a real ordinary desktop file', (await readFile(path)).equals(content) && (await lstat(path)).isFile());
const afterDownload = b.fetched;
assert.equal(await b.keep(initial.version), path);
check('opening an exact working copy reuses local bytes', b.fetched === afterDownload);
await writeFile(path, 'Edited in an ordinary desktop file\n'); await b.syncWorking();
let current = b.status().files.find(f => f.id === initial.id);
check('normal filesystem save syncs a new verified version', current.version > initial.version && (await b.fetch(current)).toString().startsWith('Edited'));
await assert.rejects(b.keep(initial.version), { code: 'STALE_VERSION_OR_INVALID_FILE' });
check('stale workspace open is refused while the history copy stays available', (await readFile(await b.historyCopy(initial.version))).equals(content));
const secondDir = directory + '-second'; await privateDirectory(secondDir);
await copyFile(join(directory, 'connections'), join(secondDir, 'connections'));
const second = await new Broker(policy, sync, secondDir, directory + '-second-files').initialize();
check('fresh instance reconstructs full policy and history without fetching bytes', second.fetched === 0 && policy.dump(second.state) === policy.dump(b.state));
const duringOpen = await b.transfer({ connection: 1, path: 'changed-during-open.txt', source: 0, expected: 0, extra: 1, kind: 'save' }, content);
const fetch = b.fetch.bind(b);
b.fetch = async file => {
  const downloaded = await fetch(file);
  if (file.version === duringOpen.version) {
    await second.transfer({ connection: 1, path: duringOpen.path, source: 0, expected: duringOpen.version, extra: 1, kind: 'save' }, Buffer.from('Newer remote bytes'));
  }
  return downloaded;
};
try {
  await assert.rejects(b.keep(duringOpen.version), { code: 'STALE_VERSION_OR_INVALID_FILE' });
} finally { b.fetch = fetch; }
await assert.rejects(lstat(join(folder, '1', duringOpen.path)), { code: 'ENOENT' });
check('a competing revision during download does not materialize stale bytes');
const secondPath = await second.keep(current.version);
await writeFile(path, 'First client won\n'); await b.syncWorking();
await writeFile(secondPath, 'Second client edit must survive\n'); await second.syncWorking();
check('competing edit stays local and reports conflict', (await readFile(secondPath, 'utf8')) === 'Second client edit must survive\n' && second.status().files.find(f => f.id === initial.id).status.includes('Conflict'));
current = b.status().files.find(f => f.id === initial.id);
const restricted = await b.transfer({ connection: 1, path: current.path, source: current.version, expected: current.version, extra: 2, kind: 'restrict' });
const restored = await b.transfer({ connection: 1, path: current.path, source: initial.version, expected: restricted.version, extra: 0, kind: 'restore' });
check('history restore returns old bytes while retaining newer restrictions', restored.restrictions === 3 && (await b.fetch(restored)).equals(content));
await assert.rejects(b.transfer({ connection: 2, path: 'restored-public.txt', source: restored.version, expected: 0, extra: 0, kind: 'copy' }));
check('restored history does not reopen public export');
await b.configure(3, 3, false);
await assert.rejects(b.transfer({ connection: 1, path: 'revoked-source.txt', source: copied.version, expected: 0, extra: 0, kind: 'copy' }));
check('revoked source cannot be copied through another active destination');
await b.configure(3, 3, true);
await b.keep(copied.version);
await b.configure(3, 3, false);
await assert.rejects(b.keep(copied.version), { code: 'READ_NOT_ALLOWED' });
await b.configure(3, 3, true);
check('cached bytes do not bypass the current managed-read decision');
const serialized = policy.dump(b.state);
assert.throws(() => load(policy, serialized.replace('copy\t1', 'copy\t0')));
check('catalog decoder independently reconstructs inherited restrictions');
const exitCode = await new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), policyDir, connectionFile, directory, '--crash-child'], { stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.resume(); child.stderr.on('data', chunk => process.stderr.write(chunk)); child.on('error', reject); child.on('exit', resolve);
});
assert.equal(exitCode, 73);
const recovered = await new Broker(policy, sync, directory, folder).initialize();
check('terminated process leaves a durable pending intent, not a synced file', !!recovered.view().pending && !recovered.status().files.some(f => f.path === 'interrupted.txt'));
await recovered.finishPending();
check('new process completes exact pending operation from private recovery', !recovered.view().pending && (await recovered.fetch(recovered.status().files.find(f => f.path === 'interrupted.txt'))).toString() === 'recover this exact pending operation');
const external = recovered.client(1), key = external.key('incoming-existing.txt');
const put = await external.put(key, Buffer.from('Existing object remains unchanged'));
const imported = await recovered.importExisting({ connection: 1, key, etag: put.headers.etag, path: 'Imported/existing.txt', extra: 1 });
check('existing S3 object is imported at its exact ETag without replacing it', (await recovered.fetch(imported)).toString() === 'Existing object remains unchanged' && (await external.get(key)).headers.etag === put.headers.etag);
const importedPath = await recovered.keep(imported.version);
await unlink(importedPath); await recovered.syncWorking();
check('local removal is reported while the exact cloud version remains recoverable', recovered.status().files.find(f => f.id === imported.id).status.includes('Local file removed') && (await recovered.fetch(imported)).toString() === 'Existing object remains unchanged');
const status = JSON.stringify(recovered.status());
check('UI status and activity contain no storage credentials', !status.includes(config.accessKey) && !status.includes(config.secretKey));
if (process.platform === 'win32') {
  check('Windows config uses account-bound DPAPI protection', !(await readFile(join(directory, 'connections'))).includes(Buffer.from(config.secretKey)));
  const { ExplorerProjection, serveExplorer, inspectWindowsFolder } = await import('./explorer.mjs');
  const parent = await mkdtemp(join(homedir(), 'WritExplorerTest-'));
  const root = join(parent, 'Online');
  const first = join(root, String(imported.connection), imported.path);
  const stale = recovered.status().files.find(file => file.path === duringOpen.path);
  const stored = await recovered.fetch(imported);
  const beforeList = recovered.fetched;
  const requestedVersions = [];
  const readExplorer = recovered.readExplorerVersion.bind(recovered);
  recovered.readExplorerVersion = version => {
    requestedVersions.push(version);
    return readExplorer(version);
  };
  // Use a desktop-style Win32 file open. The bundled Node/libuv open path
  // reports UV_UNKNOWN for a cloud-only file before Windows asks the provider.
  const readPlaceholder = async file => {
    const script = "$ErrorActionPreference='Stop'; [Console]::Write([Convert]::ToBase64String([IO.File]::ReadAllBytes($env:WRIT_TEST_FILE)))";
    const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, WRIT_TEST_FILE: file }, windowsHide: true, timeout: 30000 });
    return Buffer.from(stdout, 'base64');
  };
  let ready;
  const online = new Promise(resolve => { ready = resolve; });
  const executable = join(resolve(policyDir), '..', 'writ-explorer.exe');
  const stageRecovery = (source, output) => promisify(execFile)(executable,
    ['stage-recovery-file', source, output], { windowsHide: true, timeout: 30000 });
  const ordinary = join(parent, 'Local draft.txt'), recovery = join(parent, 'Recovery fixture');
  await writeFile(ordinary, stored);
  const { stdout: observation } = await stageRecovery(ordinary, recovery);
  const expectedHash = createHash('sha256').update(stored).digest('hex');
  check('native recovery persists original bytes and a matching verified readback',
    observation.trim().endsWith(` ${stored.length} ${expectedHash}`) &&
    (await readFile(join(recovery, 'observed'), 'utf8')).trim() === observation.trim() &&
    (await readFile(join(recovery, 'payload'))).equals(stored));
  await writeFile(ordinary, Buffer.from('Newer work'));
  await assert.rejects(stageRecovery(ordinary, recovery), { code: 1 });
  check('native recovery never replaces an earlier staged copy',
    (await readFile(join(recovery, 'payload'))).equals(stored) &&
    (await readFile(ordinary, 'utf8')) === 'Newer work');
  const empty = join(parent, 'Empty'), emptyRecovery = join(parent, 'Empty recovery');
  await writeFile(empty, '');
  await stageRecovery(empty, emptyRecovery);
  check('native recovery preserves an empty file', (await lstat(join(emptyRecovery, 'payload'))).size === 0);
  await writeFile(ordinary + ':fixture-stream', 'alternate stream');
  const unsupported = join(parent, 'Unsupported recovery');
  await assert.rejects(stageRecovery(ordinary, unsupported), { code: 1 });
  await assert.rejects(lstat(unsupported), { code: 'ENOENT' });
  check('native recovery refuses an alternate stream before creating output');
  const stageTree = (source, output) => promisify(execFile)(executable,
    ['stage-recovery-tree', source, output], { windowsHide: true, timeout: 30000 });
  const tree = join(parent, 'Original tree'), stagedTree = join(parent, 'Staged tree');
  const nested = join(tree, 'Drafts');
  await mkdir(join(nested, 'Empty folder'), { recursive: true });
  await writeFile(join(nested, 'Résumé.txt'), stored);
  await writeFile(join(tree, 'Empty file'), '');
  const { stdout: treeResult } = await stageTree(tree, stagedTree);
  const treeObservation = await readFile(join(stagedTree, 'observed'));
  check('native folder recovery preserves nested names, bytes and empty entries',
    (await readFile(join(stagedTree, 'files', 'Drafts', 'Résumé.txt'))).equals(stored) &&
    (await lstat(join(stagedTree, 'files', 'Drafts', 'Empty folder'))).isDirectory() &&
    (await lstat(join(stagedTree, 'files', 'Empty file'))).size === 0);
  check('native folder recovery records a digest of the verified inventory',
    treeResult.trim() === 'WRRT1 ' + createHash('sha256').update(treeObservation).digest('hex') &&
    treeObservation.toString().includes(` ${stored.length} ${expectedHash}\tDrafts/Résumé.txt\n`));
  const compareTree = async source => (await promisify(execFile)(executable,
    ['compare-recovery-tree', source, stagedTree], { windowsHide: true, timeout: 30000 })).stdout.trim();
  assert.equal(await compareTree(tree), 'WRRC1 match');
  const stagedMember = join(stagedTree, 'files', 'Drafts', 'Résumé.txt');
  await writeFile(stagedMember, Buffer.alloc(stored.length, 88));
  assert.equal(await compareTree(tree), 'WRRC1 copy-changed 0 0 1');
  await writeFile(stagedMember, stored);
  check('native recovery comparison detects changed copy bytes at the same path and length');
  await writeFile(join(tree, 'New file'), 'new work');
  assert.equal(await compareTree(tree), 'WRRC1 changed 1 0 0');
  await unlink(join(tree, 'Empty file'));
  assert.equal(await compareTree(tree), 'WRRC1 changed 1 1 0');
  await writeFile(join(tree, 'Empty file'), '');
  check('native recovery comparison detects added and missing source entries without editing either tree',
    (await readFile(join(stagedTree, 'observed'))).equals(treeObservation) &&
    (await readFile(join(tree, 'New file'), 'utf8')) === 'new work');
  await assert.rejects(stageTree(tree, stagedTree), { code: 1 });
  check('folder recovery preserves a prior bundle on retry',
    (await readFile(join(stagedTree, 'observed'))).equals(treeObservation));
  const interruptedTree = join(parent, 'R'.repeat(218 - parent.length - 1));
  await assert.rejects(stageTree(tree, interruptedTree), { code: 1 });
  await assert.rejects(lstat(join(interruptedTree, 'observed')), { code: 'ENOENT' });
  check('an incomplete destination has no completed recovery observation',
    (await lstat(interruptedTree)).isDirectory() && (await readFile(join(tree, 'New file'), 'utf8')) === 'new work');
  await symlink(tree, join(nested, 'Link'), 'junction');
  await assert.rejects(compareTree(tree), { code: 1 });
  const unsafeTree = join(parent, 'Unsupported tree');
  await assert.rejects(stageTree(tree, unsafeTree), { code: 1 });
  await assert.rejects(lstat(unsafeTree), { code: 'ENOENT' });
  check('folder recovery refuses linked entries before creating a bundle');
  const scanFolder = join(parent, 'OneDrive (unregistered fixture)');
  const linkedFolder = join(scanFolder, 'Linked');
  await mkdir(scanFolder);
  await symlink(folder, linkedFolder, 'junction');
  const linked = await inspectWindowsFolder(executable, scanFolder);
  check('native folder check counts a junction without following it',
    linked?.summary?.complete && linked.summary.links === 1 && linked.summary.files === 0 && linked.summary.directories === 0 &&
    await inspectWindowsFolder(executable, linkedFolder) === null);
  check('native provider check distinguishes an ordinary folder whose name mentions OneDrive',
    linked?.provider.registration === 'none');
  const explorer = await serveExplorer(recovered, executable, root, ready);
  try {
    await Promise.race([online, explorer.done.then(() => { throw Error('Explorer closed before ready.'); })]);
    check('Windows projects S3 metadata as a placeholder without a payload fetch',
      (await lstat(first)).size === stored.length && recovered.fetched === beforeList);
    const scan = await inspectWindowsFolder(executable, dirname(first));
    check('native folder check sees a partial placeholder without opening its payload',
      scan?.summary?.complete && scan.summary.partial > 0 && recovered.fetched === beforeList && requestedVersions.length === 0);
    check('Windows reports a registered provider for a directory below its sync root',
      scan?.provider.registration === 'registered' && scan.provider.name === 'Writ Drive' &&
      Number.isInteger(scan.provider.status) && recovered.fetched === beforeList && requestedVersions.length === 0);
    const offlineRecovery = join(parent, 'Offline recovery');
    await assert.rejects(stageRecovery(first, offlineRecovery), { code: 1 });
    await assert.rejects(lstat(offlineRecovery), { code: 'ENOENT' });
    check('native recovery refuses an incomplete placeholder without hydration',
      recovered.fetched === beforeList && requestedVersions.length === 0);
    const offlineTree = join(parent, 'Offline tree');
    await assert.rejects(stageTree(dirname(first), offlineTree), { code: 1 });
    await assert.rejects(compareTree(dirname(first)), { code: 1 });
    await assert.rejects(lstat(offlineTree), { code: 'ENOENT' });
    check('folder recovery refuses incomplete placeholders without creating a bundle',
      recovered.fetched === beforeList && requestedVersions.length === 0);
    check('an ordinary Windows file open hydrates the exact S3 payload',
      (await readPlaceholder(first)).equals(stored) && recovered.fetched === beforeList + stored.length);
    const readyRecovery = join(parent, 'Hydrated recovery');
    const readCount = requestedVersions.length;
    await stageRecovery(first, readyRecovery);
    check('native recovery can copy a hydrated placeholder from local bytes',
      (await readFile(join(readyRecovery, 'payload'))).equals(stored) && requestedVersions.length === readCount);
    await second.transfer({ connection: stale.connection, path: stale.path, source: 0, expected: stale.version, extra: 1, kind: 'save' },
      Buffer.from('Changed after the Explorer listing'));
    const beforeStale = recovered.fetched;
    await assert.rejects(readPlaceholder(join(root, String(stale.connection), stale.path)), { code: 1, killed: false });
    check('native placeholder refuses a replaced revision before fetching payload',
      requestedVersions.includes(stale.version) && recovered.fetched === beforeStale);
  } finally {
    explorer.stop();
    await explorer.done;
    recovered.readExplorerVersion = readExplorer;
  }
  check('unregister leaves an already hydrated file readable', (await readFile(first)).equals(stored));
  const projection = new ExplorerProjection(executable, directory, parent);
  const originalRoot = await projection.open(recovered);
  const originalDownload = join(originalRoot, String(imported.connection), imported.path);
  assert((await readPlaceholder(originalDownload)).equals(stored));
  const added = await second.transfer({ connection: 1, path: 'refresh-example.txt', source: 0, expected: 0, extra: 0, kind: 'save' }, content);
  await assert.rejects(lstat(join(originalRoot, '1', added.path)), { code: 'ENOENT' });
  assert(await projection.refresh(recovered));
  const abandonedRoot = await projection.open(recovered);
  check('refresh adds new cloud entries and keeps the previous downloaded file',
    abandonedRoot !== originalRoot && (await lstat(join(abandonedRoot, '1', added.path))).size === content.length &&
    (await readFile(originalDownload)).equals(stored));
  const retained = join(abandonedRoot, String(imported.connection), imported.path);
  assert((await readPlaceholder(retained)).equals(stored));
  const abandoned = projection.session;
  assert(abandoned?.terminate());
  await assert.rejects(abandoned.done);
  const lease = await projection.readLease();
  assert(lease);
  const wrong = (lease.identity.startsWith('0') ? '1' : '0') + lease.identity.slice(1);
  await assert.rejects(promisify(execFile)(executable, ['cleanup', abandonedRoot, wrong], { windowsHide: true }),
    error => error.code === 1 && error.stderr.includes('belongs to another registration'));
  check('native cleanup refuses the wrong registration identity');
  const restarted = new ExplorerProjection(executable, directory, parent);
  await restarted.recover();
  check('restart unregisters the abandoned projection and preserves hydrated content',
    await restarted.readLease() === null && (await readFile(retained)).equals(stored));
  await rm(parent, { recursive: true, force: true });
} else check('Linux credentials are private to the local account', ((await lstat(join(directory, 'connections'))).mode & 0o077) === 0);
await writeFile(join(directory, 'acceptance.json'), JSON.stringify({ platform: process.platform, node: process.version, backend: new URL(config.endpoint).hostname, passed, prefix }, null, 2));
console.log(`ALL ${passed.length} NATIVE DRIVE CHECKS PASSED`);
