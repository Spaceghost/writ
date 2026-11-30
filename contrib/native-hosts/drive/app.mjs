#!/usr/bin/env node
// Local desktop control transport. Presentation is untrusted input: authority
// comes only from the owner's configured broker and its generated Bend state.
import { createServer } from 'node:http';
import { access, readFile, unlink, open } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { Broker, privateDirectory, openNative, safeMessage, windowsFolderLocations } from './broker.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) => { const at = args.indexOf(name); return at < 0 ? fallback : args[at + 1]; };
const data = resolve(option('--data', join(process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'WritDrive')));
const folder = resolve(option('--folder', join(homedir(), 'Writ Drive')));
const policyDir = resolve(option('--policy', here));
const { default: policy } = await import(pathToFileURL(join(policyDir, 'drive.mjs')).href);
const { default: sync } = await import(pathToFileURL(join(policyDir, 'directory-sync.mjs')).href);
if (args.includes('--stop')) {
  try { await access(data); }
  catch (error) {
    if (error.code === 'ENOENT') process.exit(0);
    throw error;
  }
}
await privateDirectory(data);
const explorerExecutable = join(here, '..', 'writ-explorer.exe');
const explorerModule = process.platform === 'win32' ? await import('./explorer.mjs') : null;
const explorer = explorerModule
  ? new explorerModule.ExplorerProjection(explorerExecutable, data,
    resolve(option('--explorer-parent', join(homedir(), 'Writ Online'))))
  : null;
const explorerAvailable = explorer !== null && await access(explorerExecutable).then(() => true, () => false);
const oneDriveAuth = process.platform === 'win32' ? await import('./onedrive-auth.mjs') : null;
const oneDriveClient = process.env.WRIT_ONEDRIVE_CLIENT_ID;
const oneDriveReady = oneDriveAuth?.validOneDriveClientId(oneDriveClient) ?? false;
let oneDriveReview, oneDriveComparison, recoveryJob;
const recoveryRoot = join(data, 'Recovery');
function closeOneDriveComparison() {
  clearTimeout(oneDriveComparison?.expiry);
  oneDriveComparison?.running?.abort();
  oneDriveComparison = undefined;
}
function launchUrl(sessionUrl) {
  if (!oneDriveAuth || !args.includes('--onedrive-review')) return sessionUrl;
  const url = new URL(sessionUrl);
  url.searchParams.set('onedrive', '');
  return url.href;
}
const sessionPath = join(data, 'session.json');
try {
  const session = JSON.parse(await readFile(sessionPath, 'utf8'));
  let live = true; try { process.kill(session.pid, 0); } catch (error) { if (error.code === 'ESRCH') live = false; else throw error; }
  if (live) {
    if (!/^http:\/\/127\.0\.0\.1:\d+\/#token=[0-9a-f]{64}$/.test(session.url)) throw Error('Invalid existing app session.');
    if (args.includes('--stop')) {
      const address = new URL(session.url), secret = address.hash.slice('#token='.length);
      const response = await fetch(address.origin + '/api/quit', { method: 'POST', headers: {
        Origin: address.origin, Cookie: `writ=${secret}`, 'Content-Type': 'application/json' }, body: '{}' });
      if (!response.ok) throw Error('The running Writ app could not be stopped.');
      for (let attempt = 0; attempt < 300; attempt++) {
        try { await readFile(sessionPath); } catch (error) { if (error.code === 'ENOENT') process.exit(0); throw error; }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error('Writ is still finishing a storage operation. Retry after it completes.');
    }
    if (!args.includes('--no-open')) await openNative(launchUrl(session.url));
    process.exit(0);
  }
  await unlink(sessionPath);
} catch (error) { if (error.code !== 'ENOENT') throw error; }
const lock = await open(sessionPath, 'wx', 0o600);
if (args.includes('--stop')) {
  try { await explorer?.recover(); }
  finally { await lock.close(); await unlink(sessionPath); }
  process.exit(0);
}
const token = randomBytes(32).toString('hex');
let broker;
try {
  broker = await new Broker(policy, sync, data, folder).initialize();
  try { await explorer?.recover(); }
  catch (error) { broker.problem = safeMessage(error); }
}
catch (error) { await lock.close(); await unlink(sessionPath); throw error; }
let origin, closing = false, stopping = false;
function typed(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('Invalid request.');
  for (const name of ['id', 'connection', 'version', 'source', 'expected', 'extra', 'clearance']) {
    if (name in input && (!Number.isInteger(input[name]) || input[name] < 0 || input[name] > 0xffffffff)) throw Error('Invalid request number.');
  }
  for (const name of ['name', 'path', 'kind', 'key', 'etag', 'endpoint', 'bucket', 'region', 'prefix', 'accessKey', 'secretKey', 'sessionToken', 'continuation']) {
    if (name in input && (typeof input[name] !== 'string' || input[name].length > 8192)) throw Error('Invalid request text.');
  }
  for (const name of ['enabled', 'paused', 'open', 'recovery']) if (name in input && typeof input[name] !== 'boolean') throw Error('Invalid request flag.');
  return input;
}
function draftSettings({ price, mode = 'fixed', hours = '0' }) {
  if (typeof price !== 'string' || price.length > 20 || typeof mode !== 'string' || mode.length > 12 ||
      typeof hours !== 'string' || hours.length > 3) throw Error('Choose a sale format and enter a price.');
  return { price, mode, hours };
}
function matches(value) {
  return typeof value === 'string' && value.length === token.length && timingSafeEqual(Buffer.from(value), Buffer.from(token));
}
async function body(request, maximum) {
  let count = 0; const chunks = [];
  for await (const chunk of request) { count += chunk.length; if (count > maximum) throw Error('Request size limit reached.'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Content-Security-Policy', "default-src 'self'; connect-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
  const json = (status, value) => { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); response.end(JSON.stringify(value)); };
  try {
    if (request.headers.host !== new URL(origin).host) return json(403, { error: 'Unknown app host.' });
    const url = new URL(request.url, origin);
    if (request.method === 'POST' && request.headers.origin !== origin) return json(403, { error: 'Open this request in the local Writ app.' });
    if (request.method === 'POST' && url.pathname === '/api/session') {
      const input = JSON.parse((await body(request, 1024)).toString());
      if (!matches(input.token)) return json(403, { error: 'Launch Writ again to open a new session.' });
      response.setHeader('Set-Cookie', `writ=${token}; HttpOnly; SameSite=Strict; Path=/`);
      return json(200, { ok: true });
    }
    if (request.method === 'GET' && ['/', '/app.js', '/style.css'].includes(url.pathname)) {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      response.writeHead(200, { 'Content-Type': { 'index.html': 'text/html; charset=utf-8', 'app.js': 'text/javascript; charset=utf-8', 'style.css': 'text/css; charset=utf-8' }[name] });
      return response.end(await readFile(join(here, 'ui', name)));
    }
    const cookie = /(?:^|;\s*)writ=([^;]+)/.exec(request.headers.cookie || '')?.[1];
    if (!matches(cookie)) return json(401, { error: 'Launch Writ to open its private control session.' });
    if (request.method === 'GET' && url.pathname === '/api/status')
      return json(200, { ...broker.status(), explorerAvailable, oneDriveAvailable: !!oneDriveAuth, oneDriveReady });
    if (request.method === 'GET' && url.pathname === '/api/price-draft') {
      const version = typed({ version: Number(url.searchParams.get('version')) }).version;
      return json(200, await broker.exclusive(() => broker.priceDraft(version)));
    }
    if (request.method === 'GET' && url.pathname === '/api/folder-price-draft') {
      const target = typed({ connection: Number(url.searchParams.get('connection')), path: url.searchParams.get('path') });
      return json(200, await broker.exclusive(() => broker.folderPriceDraft(target.connection, target.path)));
    }
    if (request.method === 'GET' && url.pathname === '/api/windows-folder-locations' && oneDriveAuth) {
      try { return json(200, await windowsFolderLocations()); }
      catch { return json(503, { error: 'Windows didn’t return the folder locations.' }); }
    }
    if (request.method === 'GET' && url.pathname === '/api/recovery-copies' && explorerModule)
      return json(200, { copies: await explorerModule.listWindowsRecovery(recoveryRoot) });
    if (request.method === 'GET' && url.pathname === '/api/provenance') return json(200, { origins: policy.provenance(broker.state, typed({ version: Number(url.searchParams.get('version')) }).version) });
    if (request.method !== 'POST') return json(404, { error: 'Unknown app action.' });
    if (closing) return json(409, { error: 'Writ is closing.' });
    if (url.pathname === '/api/upload') {
      const input = typed(JSON.parse(request.headers['x-writ-file'] || '{}'));
      const bytes = await body(request, 67108864);
      const result = await broker.exclusive(() => broker.transfer({ ...input, source: 0, kind: 'save' }, bytes));
      return json(200, result);
    }
    const input = typed(JSON.parse((await body(request, 32768)).toString()));
    if (closing) return json(409, { error: 'Writ is closing.' });
    if (url.pathname === '/api/inspect-windows-folders') {
      if (!explorerAvailable) return json(404, { error: 'The Windows folder check is unavailable.' });
      const controller = new AbortController();
      const cancel = () => controller.abort();
      response.once('close', cancel);
      try {
        const locations = await windowsFolderLocations();
        const rows = await Promise.all(Object.entries(locations).map(async ([key, folder]) =>
          [key, { folder, ...await explorerModule.inspectWindowsFolder(explorerExecutable, folder, controller.signal) }]));
        if (!controller.signal.aborted) return json(200, Object.fromEntries(rows));
      } finally { response.removeListener('close', cancel); }
      return;
    }
    if (url.pathname === '/api/recovery-files') {
      if (!explorerAvailable) return json(404, { error: 'Recovery copies are unavailable in this installation.' });
      const { inventory, files } = await explorerModule.readWindowsRecoveryInventory(recoveryRoot, input.name, input.folder);
      return json(200, { inventory, files });
    }
    if (['/api/create-recovery-copy', '/api/compare-recovery-copy', '/api/restore-recovery-file'].includes(url.pathname)) {
      const compare = url.pathname === '/api/compare-recovery-copy';
      const restore = url.pathname === '/api/restore-recovery-file';
      if (!explorerAvailable) return json(404, { error: 'Recovery copies are unavailable in this installation.' });
      if (recoveryJob || oneDriveComparison?.running) return json(409, { error: 'A folder check or recovery operation is already running.' });
      if (!['desktop', 'documents', 'pictures'].includes(input.folder) || typeof input.expectedPath !== 'string')
        return json(400, { error: 'Choose a Windows folder.' });
      if (restore && (typeof input.member !== 'string' || input.member.length > 1024 || typeof input.inventory !== 'string'))
        return json(400, { error: 'Choose a saved file.' });
      const controller = new AbortController();
      const cancel = () => controller.abort();
      response.once('close', cancel);
      const done = (async () => {
        const locations = await windowsFolderLocations();
        const source = locations[input.folder];
        if (!source || source !== input.expectedPath) throw Error('The Windows folder moved. Reopen the review before continuing.');
        controller.signal.throwIfAborted();
        if (restore) {
          const { inventory, files } = await explorerModule.readWindowsRecoveryInventory(recoveryRoot, input.name, input.folder);
          if (!policy.recovery_restore_matches(input.expectedPath, source, input.inventory, inventory))
            throw Error('The saved inventory changed. Reopen the recovery copy before trying again.');
          if (!files.includes(input.member)) throw Error('The file is missing from the saved inventory.');
          controller.signal.throwIfAborted();
          await explorerModule.restoreWindowsRecovery(explorerExecutable, source, recoveryRoot,
            input.name, input.folder, input.member, inventory, controller.signal);
          return { restored: true };
        }
        if (compare) {
          const comparison = await explorerModule.compareWindowsRecovery(
            explorerExecutable, source, recoveryRoot, input.name, input.folder, controller.signal);
          controller.signal.throwIfAborted();
          if ((await windowsFolderLocations())[input.folder] !== source)
            throw Error('The Windows folder moved during the check. Reopen the review.');
          return comparison;
        }
        const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const name = `OneDrive-${input.folder}-${stamp}-${randomBytes(5).toString('hex')}`;
        await explorerModule.stageWindowsRecovery(explorerExecutable, source, join(recoveryRoot, name), controller.signal);
        return { name };
      })();
      recoveryJob = { controller, done };
      try {
        const result = await done;
        if (!controller.signal.aborted) return json(200, result);
      } catch (error) {
        if (!controller.signal.aborted) return json(409, { error: error.message });
      } finally {
        response.removeListener('close', cancel);
        recoveryJob = undefined;
        if (!response.writableEnded && !response.destroyed) response.destroy();
      }
      return;
    }
    if (url.pathname === '/api/open-recovery-copy') {
      const files = await explorerModule?.completedWindowsRecovery(recoveryRoot, input.name);
      if (!files)
        return json(404, { error: 'Find this copy in the Recovery folder.' });
      await openNative(files);
      return json(200, { ok: true });
    }
    if (url.pathname === '/api/onedrive-review') {
      if (!oneDriveReady) return json(409, { error: 'Microsoft sign-in is unavailable in this build.' });
      if (oneDriveReview) return json(409, { error: 'A OneDrive review is already open. Return to that window to finish.' });
      closeOneDriveComparison();
      const review = new AbortController();
      oneDriveReview = review;
      const cancel = () => review.abort();
      response.once('close', cancel);
      try {
        const { OneDriveGraph, reviewFolderOptions } = await import('./onedrive.mjs');
        const access = await oneDriveAuth.authorizeOneDrive(oneDriveClient, openNative, { signal: review.signal });
        const snapshot = await new OneDriveGraph(() => access, fetch, review.signal).reviewSnapshot();
        if (!review.signal.aborted) {
          const folderOptions = reviewFolderOptions(snapshot, 0);
          if (!explorerAvailable || !folderOptions.choices.length) return json(200, snapshot.summary);
          const key = randomBytes(16).toString('hex');
          const expiry = setTimeout(closeOneDriveComparison, 300000).unref();
          oneDriveComparison = { key, access, snapshot, expiry };
          return json(200, { ...snapshot.summary, comparisonKey: key, folderOptions });
        }
      } catch (error) {
        if (!review.signal.aborted) {
          const message = error.code === 'GRAPH_SIGN_IN_NOT_COMPLETED'
            ? 'Microsoft sign-in was canceled or timed out. Try again when you’re ready.'
            : 'Writ couldn’t read the OneDrive inventory. Try again or open OneDrive to check your account.';
          return json(400, { error: message });
        }
      } finally {
        response.removeListener('close', cancel);
        oneDriveReview = undefined;
        if (!response.writableEnded && !response.destroyed) response.destroy();
      }
      return;
    }
    if (url.pathname === '/api/onedrive-review-close') {
      if (oneDriveComparison && oneDriveComparison.key === input.comparisonKey) closeOneDriveComparison();
      return json(200, { ok: true });
    }
    if (['/api/onedrive-folder-options', '/api/onedrive-compare'].includes(url.pathname)) {
      if (!explorerAvailable) return json(404, { error: 'Recovery copies are unavailable in this installation.' });
      const session = oneDriveComparison;
      if (!session || session.key !== input.comparisonKey)
        return json(409, { error: 'Sign in with Microsoft again to refresh the OneDrive inventory.' });
      const { OneDriveGraph, reviewFolderOptions } = await import('./onedrive.mjs');
      if (session !== oneDriveComparison)
        return json(409, { error: 'Sign in with Microsoft again to refresh the OneDrive inventory.' });
      if (url.pathname === '/api/onedrive-folder-options') {
        try { return json(200, reviewFolderOptions(session.snapshot, input.cloud, input.offset)); }
        catch { return json(400, { error: 'Choose a folder from the current OneDrive inventory.' }); }
      }
      if (oneDriveReview || session.running || recoveryJob)
        return json(409, { error: 'Wait for the current folder check to finish.' });
      if (!['desktop', 'documents', 'pictures'].includes(input.folder) || typeof input.expectedPath !== 'string' ||
          !Number.isInteger(input.cloud) || input.cloud <= 0)
        return json(400, { error: 'Choose a recovery copy and a OneDrive folder.' });
      const controller = new AbortController();
      const cancel = () => controller.abort();
      response.once('close', cancel);
      session.running = controller;
      try {
        const checkLocal = async () => {
          const source = (await windowsFolderLocations())[input.folder];
          if (!source || source !== input.expectedPath) throw Error('The Windows folder moved. Reopen the review.');
          controller.signal.throwIfAborted();
          const result = await explorerModule.compareWindowsRecovery(
            explorerExecutable, source, recoveryRoot, input.name, input.folder, controller.signal);
          if ((await windowsFolderLocations())[input.folder] !== source)
            throw Error('The Windows folder moved during the check. Reopen the review.');
          if (result.comparison !== 'match') throw Error('The recovery copy differs from the current Windows folder. Create a fresh copy.');
        };
        const { inventory, entries } = await explorerModule.readWindowsRecoveryInventory(recoveryRoot, input.name, input.folder);
        await checkLocal();
        const graph = new OneDriveGraph(() => session.access, fetch, controller.signal);
        const result = await graph.compareFolder(session.snapshot, input.cloud, entries);
        await checkLocal();
        const current = await explorerModule.readWindowsRecoveryInventory(recoveryRoot, input.name, input.folder);
        if (current.inventory !== inventory) throw Error('The saved inventory changed. Create a fresh recovery copy.');
        controller.signal.throwIfAborted();
        return json(200, result);
      } catch (error) {
        const messages = {
          GRAPH_FOLDER_COMPARISON_LIMIT: 'The folder exceeds this preview’s comparison limit. Try a smaller folder.',
          GRAPH_FOLDER_COMPARISON_UNAVAILABLE: 'Writ couldn’t compare this folder. Check for shortcuts, packages or unsupported names.',
          GRAPH_INVALID_FILE_NAME: 'The OneDrive folder contains a name Windows can’t use.',
          GRAPH_FOLDER_COMPARISON_STALE: 'OneDrive changed during the review. Sign in again to refresh its inventory.',
          GRAPH_RESYNC_REQUIRED: 'The OneDrive inventory expired. Sign in again to refresh it.'
        };
        if (!controller.signal.aborted) return json(409, { error: messages[error.code] ||
          (error.code ? 'Writ couldn’t confirm the OneDrive files. Refresh the inventory and try again.' : error.message) });
        if (!response.destroyed && !closing)
          return json(409, { error: 'The comparison session closed. Sign in again to continue.' });
      } finally {
        session.running = undefined;
        response.removeListener('close', cancel);
        if (!response.writableEnded && !response.destroyed) response.destroy();
      }
      return;
    }
    if (url.pathname === '/api/online-folder') {
      if (!explorerAvailable) return json(404, { error: 'This installation does not include the online folder.' });
      const root = await explorer.open(broker);
      if (input.open !== false) await openNative(root);
      return json(200, { root });
    }
    if (url.pathname === '/api/quit') {
      closing = true;
      oneDriveReview?.abort();
      closeOneDriveComparison();
      const job = recoveryJob;
      job?.controller.abort();
      await job?.done.catch(() => {});
      try { await explorer?.close(); }
      catch (error) { closing = false; throw error; }
      setTimeout(stop, 100);
      return json(200, { ok: true });
    }
    if (url.pathname === '/api/refresh') {
      await broker.exclusive(async () => { await broker.refresh(); await broker.syncWorking(); });
      const onlineUpdated = await explorer?.refresh(broker);
      return json(200, { onlineUpdated: onlineUpdated === true });
    }
    const result = await broker.exclusive(async () => {
      switch (url.pathname) {
        case '/api/price-draft':
          if (!input.version) throw Error('Choose a file version.');
          return broker.priceDraft(input.version, draftSettings(input));
        case '/api/folder-price-draft':
          if (!input.connection || typeof input.path !== 'string' || typeof input.snapshot !== 'string') throw Error('Choose and review a folder.');
          return broker.folderPriceDraft(input.connection, input.path, draftSettings(input), input.snapshot);
        case '/api/connect': return broker.connect(input);
        case '/api/configure': return broker.configure(input.id, input.clearance, input.enabled);
        case '/api/transfer': return broker.transfer(input);
        case '/api/keep': return broker.keep(input.version, input.open === true);
        case '/api/history': return broker.historyCopy(input.version, true);
        case '/api/retry': return broker.finishPending();
        case '/api/pause': broker.paused = input.paused === true; return;
        case '/api/open-folder': return openNative(input.recovery ? join(data, 'Recovery') : folder);
        case '/api/list-existing': return broker.listExisting(input.connection, input.prefix || '', input.continuation || '');
        case '/api/import': return broker.importExisting(input);
        case '/api/examples':
          for (const line of policy.samples().trimEnd().split('\n')) {
            const [path, extra, bytes] = line.split('\t');
            await broker.transfer({ connection: input.connection, path, source: 0, expected: 0, extra: Number(extra), kind: 'save' }, Buffer.from(bytes, 'hex'));
          }
          return;
        default: throw Error('Unknown app action.');
      }
    });
    json(200, result ?? { ok: true });
  } catch (error) { json(400, { error: safeMessage(error), code: error.code || '' }); }
});
server.headersTimeout = 10000; server.requestTimeout = 120000; server.maxConnections = 16;
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
origin = `http://127.0.0.1:${server.address().port}`;
const url = `${origin}/#token=${token}`;
await lock.writeFile(JSON.stringify({ pid: process.pid, url })); await lock.sync(); await lock.close();
process.stdout.write('Writ Drive is running. Open the app from its launcher.\n');
let scanning = false;
const timer = setInterval(async () => {
  if (scanning || closing) return;
  scanning = true;
  try { await broker.exclusive(() => broker.syncWorking()); }
  catch (error) { broker.problem = safeMessage(error); }
  finally { scanning = false; }
}, 5000);
async function stop() {
  if (stopping) return;
  stopping = true;
  closing = true;
  oneDriveReview?.abort();
  closeOneDriveComparison();
  recoveryJob?.controller.abort();
  clearInterval(timer);
  server.close(); await broker.queue;
  await recoveryJob?.done.catch(() => {});
  try { await explorer?.close(); }
  catch (error) { process.stderr.write(safeMessage(error) + '\n'); }
  await unlink(sessionPath).catch(() => {});
}
process.on('SIGINT', stop); process.on('SIGTERM', stop);
if (!args.includes('--no-open')) await openNative(launchUrl(url));
