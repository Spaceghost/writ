// Native package probe. Uses only a fresh account/data home supplied by CI.
import assert from 'node:assert/strict';
import { readFile, writeFile, access, mkdir, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const [packagePath, action, fixture] = process.argv.slice(2);
assert(packagePath && ['start', 'stopped'].includes(action), 'Pass package path and start/stopped.');
const data = join(process.env.LOCALAPPDATA || process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'WritDrive');
const folder = join(homedir(), 'Writ Drive');
const sessionPath = join(data, 'session.json');
const retained = join(folder, 'uninstall-preservation.txt');
const bytes = 'Ordinary local work must survive application removal.\n';
const hydratedBytes = 'Downloaded online content must also survive removal.\n';
const onlineMarker = join(data, 'install-probe-online.json');
const recoveryName = 'OneDrive-documents-2020-01-01-00-00-00-0000000000';
const recovery = join(data, 'Recovery', recoveryName);
const recoveryBytes = 'Verified recovery bytes survive application removal.\n';
async function exists(path) { try { await access(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; } }
async function mountInstallerFixture(origin, cookie) {
  const config = JSON.parse(await readFile(fixture, 'utf8'));
  async function post(resource, body, headers = {}) {
    const response = await fetch(origin + '/api/' + resource, {
      method: 'POST', headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers }, body
    });
    assert.equal(response.status, 200, resource + ' succeeds in the installed app');
    return response.json();
  }
  const connection = await post('connect', JSON.stringify({
    ...config, prefix: config.prefix + '/installed-lifecycle', name: 'Installer fixture', clearance: 0
  }));
  const source = join(folder, 'Recovery fixture');
  await mkdir(source);
  await writeFile(join(source, 'draft.txt'), recoveryBytes);
  await promisify(execFile)(join(resolve(packagePath), 'writ-explorer.exe'),
    ['stage-recovery-tree', source, recovery], { windowsHide: true, timeout: 30000 });
  const copies = await fetch(origin + '/api/recovery-copies', { headers: { Cookie: cookie } });
  assert.equal(copies.status, 200);
  assert.deepEqual((await copies.json()).copies.map(copy => copy.name), [recoveryName]);
  console.log('PASS installed app lists a completed native recovery copy');
  for (const name of ['hydrated.txt', 'online-only.txt']) {
    await post('upload', hydratedBytes, {
      'Content-Type': 'application/octet-stream',
      'X-Writ-File': JSON.stringify({ connection, path: name, expected: 0, extra: 0 })
    });
  }
  const { root } = await post('online-folder', '{"open":false}');
  const hydrated = join(root, String(connection), 'hydrated.txt');
  const onlineOnly = join(root, String(connection), 'online-only.txt');
  const script = "$ErrorActionPreference='Stop'; [Console]::Write([IO.File]::ReadAllText($env:WRIT_TEST_FILE))";
  const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: { ...process.env, WRIT_TEST_FILE: hydrated }, windowsHide: true, timeout: 30000 });
  assert.equal(stdout, hydratedBytes);
  assert(await exists(onlineOnly), 'The second file is listed before uninstall.');
  assert(await exists(join(data, 'explorer.json')), 'The installed app owns an active registration.');
  await writeFile(onlineMarker, JSON.stringify({ hydrated, onlineOnly }), { flag: 'wx' });
  console.log('PASS installed Writ Drive hydrates a real S3 placeholder and leaves another online only');
}
if (action === 'start') {
  assert(!await exists(data) && !await exists(folder), 'Lifecycle probe requires unused default drive paths.');
  const windows = process.platform === 'win32';
  const child = spawn(join(resolve(packagePath), windows ? 'WritDrive.exe' : 'writ-linux'), windows ? ['--no-open'] : ['app', '--no-open'], { stdio: 'ignore', windowsHide: true });
  child.on('error', error => { throw error; }); child.unref();
  let session;
  for (let attempt = 0; attempt < 300; attempt++) {
    try { session = JSON.parse(await readFile(sessionPath, 'utf8')); if (session.url) break; }
    catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert(session?.url, 'Packaged app starts within 30 seconds.');
  const url = new URL(session.url);
  const cookie = 'writ=' + url.hash.slice('#token='.length);
  const response = await fetch(url.origin + '/api/status', { headers: { Cookie: cookie } });
  assert.equal(response.status, 200);
  const status = await response.json(); assert.deepEqual(status.connections, []);
  const html = await (await fetch(url.origin)).text(); assert(html.includes('Connect storage'));
  await writeFile(retained, bytes, { flag: 'wx' });
  console.log('PASS packaged native launcher opens the local app with an empty connection state');
  if (fixture) {
    assert(windows && status.explorerAvailable, 'Installed Windows Explorer provider is available.');
    await mountInstallerFixture(url.origin, cookie);
  }
} else {
  assert(!await exists(sessionPath), 'Uninstaller waits for the app session to close.');
  assert.equal(await readFile(retained, 'utf8'), bytes);
  console.log('PASS uninstaller stops the app and retains ordinary working files');
  if (fixture) {
    const { hydrated, onlineOnly } = JSON.parse(await readFile(onlineMarker, 'utf8'));
    assert(!await exists(join(data, 'explorer.json')), 'Uninstaller clears the mounted view registration lease.');
    assert.equal(await readFile(hydrated, 'utf8'), hydratedBytes);
    assert(!await exists(onlineOnly), 'Uninstall removes the clean online-only placeholder.');
    await unlink(onlineMarker);
    console.log('PASS uninstall unregisters the active online view and retains the hydrated file');
    assert.equal(await readFile(join(recovery, 'files', 'draft.txt'), 'utf8'), recoveryBytes);
    assert((await readFile(join(recovery, 'observed'), 'utf8')).startsWith('WRRT1\n'));
    console.log('PASS uninstall preserves the completed recovery bundle and inventory');
  }
}
