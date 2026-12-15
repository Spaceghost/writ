// Private device transport probes on a second loopback address. Trust is
// confined to test processes. No system store or physical network changes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request } from 'node:https';
import { getCACertificates, setDefaultCACertificates } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { loadPolicy, openStore } from './store.mjs';
import { serve } from './server.mjs';
import { launchBrowser } from './ProbeBrowser.mjs';
import { loadDevices, makeDevices } from './devices.mjs';

const policy = await loadPolicy(process.env.WRIT_EXCHANGE_POLICY);
const samples = (await import(pathToFileURL(process.env.WRIT_EXCHANGE_SAMPLES))).default;
const address = '127.0.0.2';
process.umask(0o077);

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'writ-certificates-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = openStore(join(root, 'market'), policy, { samples });
  t.after(() => store.close());
  const dir = join(root, 'devices');
  const devices = makeDevices(dir, address, ['Theo', 'Inez', 'Mara', 'Theo'], store);
  const read = name => readFileSync(join(dir, name));
  const ca = read('authority.pem');
  function credential(id) {
    return { pfx: read('device-' + id + '.p12'), passphrase: read('device-' + id + '.password').toString().trim() };
  }
  return { root, dir, store, devices, ca, credential, read };
}

async function listeners(t) {
  const f = setup(t);
  const host = await serve(f.store), peers = await serve(f.store, { devices: f.devices });
  t.after(async () => { await host.close(); await peers.close(); });
  function call(device, path, auth = {}, body, more = {}, trust = f.ca) {
    return new Promise((resolve, reject) => {
      const reply = request(peers.origin + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST', ca: trust,
        ...(device ? f.credential(device) : {}), agent: false, signal: AbortSignal.timeout(8000),
        headers: { origin: peers.origin, ...auth, ...(body === undefined ? {} :
          { 'content-type': 'application/octet-stream', 'content-length': Buffer.byteLength(body) }), ...more }
      }, r => {
        const chunks = [];
        r.on('data', b => chunks.push(b));
        r.on('error', reject);
        r.on('end', () => resolve({ status: r.statusCode, text: Buffer.concat(chunks).toString(), headers: r.headers }));
      });
      reply.on('error', reject);
      reply.end(body);
    });
  }
  const session = (device, index, extra) =>
    call(device, 'session', {}, new URL(peers.links[index].url).hash.slice(1), extra);
  return { ...f, host, peers, call, session };
}

test('credential setup refuses public or wildcard listeners, cross-market reuse and mismatched credentials', t => {
  const { root, dir, store, read } = setup(t);
  assert.equal(existsSync(join(dir, 'issuance')), false);
  for (const invalid of ['0.0.0.0', '::', 'example.test', '172.32.0.1', '192.0.2.1', '10.1.2.3:444']) {
    assert.throws(() => makeDevices(join(root, 'bad'), invalid, ['Theo'], store), /private IPv4/);
  }
  assert.throws(() => makeDevices(join(root, 'bad'), address, ['Unknown'], store), /Select/);
  assert.throws(() => makeDevices(join(root, 'bad'), address, Array(17).fill('Mara'), store), /Select/);
  assert.throws(() => loadDevices(dir, { ...store, domain: 'unrelated' }), /credentials/);
  chmodSync(join(dir, 'server.key'), 0o644);
  assert.throws(() => loadDevices(dir, store), /credentials/);
  chmodSync(join(dir, 'server.key'), 0o600);
  writeFileSync(join(dir, 'device-1.pem'), read('device-2.pem'));
  assert.throws(() => loadDevices(dir, store), /credentials/);
  writeFileSync(join(dir, 'device-1.pem'), read('server.pem'));
  assert.throws(() => loadDevices(dir, store), /credentials/);
});

test('trusted certificate, operator pin, one-use link, origin, browser secret and cookie are all required', async t => {
  const { store, peers, host, call, session } = await listeners(t);
  assert.ok(host.origin.startsWith('http://127.0.0.1:') && peers.origin.startsWith('https://127.0.0.2:'));
  await assert.rejects(session(0, 0), /certificate|reset|closed|socket|alert/i);
  await assert.rejects(call(1, 'view', {}, undefined, {}, []), /self.signed|unable to verify|issuer/i);
  assert.equal((await session(2, 0)).status, 403);
  assert.equal((await session(4, 0)).status, 403);
  assert.equal((await session(1, 0, { origin: host.origin })).status, 403);
  const claimed = await session(1, 0);
  assert.equal(claimed.status, 200);
  assert.equal((await session(1, 0)).status, 403);
  const cookie = claimed.headers['set-cookie'][0];
  assert.match(cookie, /^__Secure-writ_.*HttpOnly; SameSite=Strict;.*; Secure$/);
  const auth = { cookie: cookie.split(';')[0], 'x-writ-session': claimed.text };
  assert.equal((await call(1, 'view', { cookie: auth.cookie })).status, 401);
  assert.equal((await call(2, 'view', auth)).status, 401);
  assert.equal((await call(4, 'view', auth)).status, 401);
  assert.equal((await call(1, 'view', auth, undefined, { host: new URL(host.origin).host })).status, 403);
  assert.equal((await fetch(host.origin + '/api/view', { headers: auth })).status, 401);
  assert.equal((await call(1, 'source/challenge', auth)).status, 403);
  assert.equal((await call(1, 'invoices', auth)).status, 404);
  const owner = await session(3, 2);
  const seller = { cookie: owner.headers['set-cookie'][0].split(';')[0], 'x-writ-session': owner.text };
  const link = '7\tLINK\t6\t1\t' + 'ef'.repeat(32) + '\t5\tPUBLIC\n';
  assert.equal((await call(3, 'action', seller, link)).status, 409);
  const take = '0\tTAKE\t9\t1\t12\n';
  assert.equal((await call(2, 'file', auth, take)).status, 401);
  assert.equal((await call(1, 'file', auth, take)).status, 200);
  assert.equal((await call(1, 'file', auth, take)).status, 409);
  assert.match((await call(1, 'inbox/1', auth)).text, /Pier,10,yes,no/);
  assert.match(store.view(1), /ME\t1\t7\t1012/);
  assert.match(store.view(2), /ME\t2\t1\t988/);
  assert.equal((await call(2, 'logout', auth, 'exit')).status, 401);
  assert.equal((await call(1, 'logout', auth, 'exit')).status, 200);
  assert.equal((await call(1, 'view', auth)).status, 401);
});

test('the browser presents the assigned PKCS#12 identity and trades between HTTPS and loopback', async t => {
  const { peers, host, ca, credential } = await listeners(t);
  const before = getCACertificates('default');
  setDefaultCACertificates([...before, ca.toString()]);
  t.after(() => setDefaultCACertificates(before));
  const browser = await launchBrowser();
  t.after(async () => browser.close());
  const local = await browser.newPage();
  const remote = await browser.newPage({
    clientCertificates: [{ origin: peers.origin, ...credential(1) }],
    viewport: { width: 375, height: 812 }
  });
  for (const page of [local, remote]) page.setDefaultTimeout(15000);
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  await local.goto(host.links[0].url);
  await local.locator('#profile[title="Mara"]').waitFor();
  await remote.goto(peers.links[0].url);
  await remote.locator('#profile[title="Theo"]').waitFor();
  assert.ok(await remote.evaluate(() => window.isSecureContext));
  assert.match(await remote.locator('#mode').innerText(), /Private device/i);
  const bike = remote.locator('article').filter({ hasText: 'Bike station inventory' });
  await button(bike, 'Other ways to pay').click();
  await button(remote, 'Review payment').click();
  await button(remote, 'Sign & pay 1.05').click();
  await remote.locator('dialog pre').waitFor();
  assert.match(await remote.locator('dialog pre').innerText(), /Pier,10,yes,no/);
  await local.locator('nav a[href="#activity"]').click();
  await local.getByText('Test wallet · 101.05 USD').waitFor();
  await button(remote, 'Done').click();
  await remote.reload();
  await button(bike, 'Open file').click();
  await remote.locator('dialog pre').waitFor();
  assert.match(await remote.locator('dialog pre').innerText(), /Market,12,no,yes/);
});
