// Only run via drive/S3Fixture.py against its new loopback storage workspace.
import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { Broker } from '../drive/broker.mjs';
import { driveLinks } from './drive.mjs';
import { loadPolicy, openStore } from './store.mjs';
import { serve } from './server.mjs';

const [policyDir, connectionFile, root, module, evm] = process.argv.slice(2);
const { default: drive } = await import(pathToFileURL(join(policyDir, 'drive.mjs')));
const { default: sync } = await import(pathToFileURL(join(policyDir, 'directory-sync.mjs')));
const policy = await loadPolicy(module, evm);
const { makeWallet } = await import(pathToFileURL(evm));
const config = JSON.parse(await readFile(connectionFile));
assert.match(config.endpoint, /^http:\/\/127\.0\.0\.1:\d+$/);
await mkdir(root, { mode: 0o700 });
const directory = join(root, 'seller');
const broker = await new Broker(drive, sync, directory, join(root, 'files')).initialize();
const prefix = config.prefix + '/exchange-' + randomBytes(10).toString('hex');
await broker.connect({ ...config, prefix, name: 'Reports', clearance: 3 });
const content = Buffer.from('station,bikes\r\nPier,5\r\n');
const save = (path, extra, expected, bytes) => broker.transfer({
  connection: 1, path, source: 0, expected, extra, kind: 'save'
}, bytes);
const initial = await save('Snapshots/cedar.csv', 0, 0, content);
await broker.priceDraft(initial.version, { mode: 'fixed', price: '1.05', hours: '0' });
const privateFile = await save('Other/blocked.csv', 1, 0, content);
const restricted = await broker.transfer({
  connection: 1, path: 'Snapshots/copy.csv', source: privateFile.version, expected: 0, extra: 0, kind: 'copy'
});
const path = join(root, 'exchange');
const store = openStore(path, policy, { names: 'Mara,Theo,Inez' });
const drives = driveLinks(store.names, ['Mara=' + directory]);
const solar = Buffer.from('hour,kwh\n13:00,4.60\n');
let confirmed, paid;
const link = drives.get(1), read = link.fetch;
let fetched = 0, racing = false, replacement, duringRead;
link.fetch = async (...args) => {
  const bytes = await read(...args);
  fetched++;
  if (racing) replacement = await save(initial.path, 0, initial.version, Buffer.from('station,bikes\nPier,6\n'));
  if (duringRead) await duringRead();
  return bytes;
};
const server = await serve(store, { drives });
const check = (name, ok) => { assert.ok(ok, name); console.log('PASS:', name); };
async function call(route, auth, body) {
  return fetch(server.origin + '/api/' + route, {
    method: body ? 'POST' : 'GET', body,
    headers: { origin: server.origin, 'content-type': 'application/octet-stream', ...auth },
    signal: AbortSignal.timeout(30000)
  });
}
async function login(index) {
  const reply = await call('session', {}, new URL(server.links[index].url).hash.slice(1));
  return { 'X-Writ-Session': await reply.text(), Cookie: reply.headers.get('set-cookie').split(';')[0] };
}
try {
  const seller = await login(0), buyer = await login(1), another = await login(2);
  const picker = await (await call('files/linked', seller)).text();
  const rows = picker.trimEnd().split('\n').slice(1).map(row => row.split('\t'));
  const scope = file => rows.find(r => +r[3] === file.version)[7];
  const list = file => ['0', 'LIST', 's3', file.version, scope(file), 'Mobility', 'Cedar inventory',
    'One observation by station', 12, 0, 'PUBLIC'].join('\t') + '\n';
  check('only the linked member can see Drive metadata', rows.length === 3 &&
    (await call('files/linked', another)).status === 404 && !picker.includes(config.secretKey));
  check('an inherited restriction prevents a sale', (await call('file', seller, list(restricted))).status === 409);
  check('listing the fresh revision fetches no payload', (await call('file', seller, list(initial))).status === 200 && fetched === 0);
  const board = await (await call('view', buyer)).text();
  check('no working path, hash or private price draft in the buyer catalog',
    board.includes('cedar.csv') && !board.includes('Snapshots/') && !board.includes(initial.digest) && !board.includes('1.05'));
  const buy = '0\tTAKE\t1\t1\t12\n';
  check('changing the price cannot trigger an object read', (await call('file', buyer, '0\tTAKE\t1\t1\t1\n')).status === 409 && !fetched);
  check('the reviewed buyer gets the exact S3 revision', (await call('file', buyer, buy)).status === 200 && fetched === 1 &&
    Buffer.from(await (await call('inbox/1', buyer)).arrayBuffer()).equals(content));
  check('the private Drive draft is unchanged by credit checkout', (await broker.priceDraft(initial.version)).cents === '105');
  check('a duplicate checkout does not reach storage again', (await call('file', buyer, buy)).status === 409 && fetched === 1);
  await broker.configure(1, 3, false);
  check('disabled Drive blocks a second buyer before any new payload read',
    (await call('file', another, buy)).status === 409 && fetched === 1);
  await broker.configure(1, 3, true);
  racing = true;
  check('a competing edit after the S3 read invalidates the sale',
    (await call('file', another, buy)).status === 409 && fetched === 2);
  racing = false;
  check('a stale listing cannot sell or fetch a replacement', (await call('file', another, buy)).status === 409 && fetched === 2);
  check('the losing buyer retains all credits and cannot read an earlier purchase',
    (await (await call('view', another)).text()).includes('ME\t3\t0\t1000\n') &&
    (await call('inbox/1', another)).status === 404);
  const latest = await (await call('files/linked', seller)).text();
  const current = latest.split('\n').find(row => row.startsWith('P\t') &&
    +row.split('\t')[3] === replacement.version).split('\t');
  const offer = ['1', 'LIST', 's3', replacement.version, current[7], 'Mobility', 'New inventory',
    'Updated observations', 12, 3, 'PUBLIC'].join('\t') + '\n';
  check('seller can list the replacement for a specific buyer', (await call('file', seller, offer)).status === 200 &&
    !(await (await call('view', buyer)).text()).includes('New inventory'));
  const ask = '0\tASK\tMobility\tNew observations\tPlease send updated readings\t20\tPUBLIC\n';
  const reply = '\tANSWER\t4\t2\t' + replacement.version + '\n';
  const award = '1\tAWARD\t4\t2\t' + replacement.version + '\t12\n';
  check('a funded reply moves no object and asks for no private draft',
    (await call('action', another, ask)).status === 200 && (await call('action', seller, '2' + reply)).status === 200 &&
    fetched === 2 && (await (await call('view', another)).text()).includes('ME\t3\t1\t980\n'));
  let removed = false;
  duringRead = async () => { removed = (await call('action', seller, '3\tRETRACT\t4\n')).status === 200; };
  check('a seller retraction during download preserves the entire hold with no inbox write',
    (await call('file', another, award)).status === 409 && removed && fetched === 3 &&
    (await (await call('view', another)).text()).includes('ME\t3\t1\t980\n') &&
    (await call('inbox/2', another)).status === 404);
  duringRead = undefined;
  check('a fresh reply and award deliver the new revision and refund the difference',
    (await call('action', seller, '4' + reply)).status === 200 && (await call('file', another, award)).status === 200 &&
    fetched === 4 && (await (await call('view', another)).text()).includes('ME\t3\t2\t988\n') &&
    (await (await call('inbox/2', another)).text()) === 'station,bikes\nPier,6\n' &&
    (await call('inbox/2', buyer)).status === 404);
  const report = await save('Snapshots/solar.csv', 0, 0, solar);
  const fresh = (await (await call('files/linked', seller)).text()).split('\n')
    .find(line => +line.split('\t')[3] === report.version).split('\t');
  const listing = ['5', 'LIST', 's3', report.version, fresh[7], 'Environment', 'Hourly solar',
    'Hourly generation', 5, 0, 'PUBLIC'].join('\t') + '\n';
  check('adding separate test payment options reads no S3 content',
    (await call('file', seller, listing)).ok &&
    (await call('action', seller, '6\tPRICE\t3\t' + report.version + '\tboth\t1.05\n')).ok && fetched === 4);
  const request = '\tBILL\t3\t' + report.version + '\t';
  async function invoice(seq) {
    assert.ok((await call('action', buyer, seq + request + 'invoice\t105\t-\n')).ok);
    const [, id, , , , , , , code] = store.invoices().trimEnd().split('\t');
    return { id: Number(id), code };
  }
  const first = await invoice(1);
  const confirm = ticket => store.confirm(2, ticket.id, 1, '105', ticket.code, 'test-ref-001', drives);
  duringRead = async () => {
    assert.ok((await call('action', buyer, '2\tVOID\t' + first.id + '\n')).ok);
  };
  check('cancellation during S3 read discards provisional settlement and delivery',
    await confirm(first) !== 'OK' && fetched === 5 && !store.inbox(2, first.id) &&
    store.summary().includes('invoice_cents_confirmed\t0\n'));
  duringRead = undefined;
  const second = await invoice(3);
  confirmed = second.id;
  check('fresh confirmation after a canceled S3 read commits once and keeps both credit balances',
    await confirm(second) === 'OK' && fetched === 6 && store.inbox(2, confirmed).equals(solar) &&
    await confirm(second) !== 'OK' && fetched === 6 && store.view(2).includes('ME\t2\t5\t988\n'));
  const wallet = makeWallet();
  assert.ok((await call('action', another, '2' + request + 'x402\t105\t' + wallet.address + '\n')).ok);
  paid = Number(store.view(3).split('\n').find(line => line.startsWith('J\t')).split('\t')[1]);
  const route = 'x402/' + paid;
  const challenge = await call(route, another, '3');
  check('a payment challenge alone never reads a private object', challenge.status === 402 && fetched === 6);
  const demand = JSON.parse(Buffer.from(challenge.headers.get('payment-required'), 'base64'));
  const accepted = demand.accepts[0], now = Math.floor(Date.now() / 1000);
  const signature = Buffer.from(JSON.stringify({ x402Version: 2, resource: demand.resource, accepted,
    payload: wallet.sign(accepted, String(now - 60), String(now + 60)) })).toString('base64');
  const submit = () => call(route, { ...another, 'PAYMENT-SIGNATURE': signature }, '3');
  const response = await submit();
  check('one signed payment returns the exact S3 bytes and retries never reach the object',
    response.status === 200 && response.headers.has('payment-response') && fetched === 7 &&
    Buffer.from(await response.arrayBuffer()).equals(solar) && (await submit()).status === 409 && fetched === 7);
  const wal = await readFile(join(path, 'exchange.sqlite-wal'));
  check('live WAL contains committed data but no S3 credentials',
    wal.length > 0 && !wal.includes(config.accessKey) && !wal.includes(config.secretKey));
} finally { await server.close(); store.close(); }
const reopened = openStore(path, policy);
try {
  check('restart with no Drive link retains the exact purchased file and balances',
    reopened.inbox(2, 1).equals(content) && reopened.view(2).includes('ME\t2\t5\t988\n') &&
    reopened.inbox(3, 2).toString() === 'station,bikes\nPier,6\n' && reopened.view(3).includes('ME\t3\t4\t988\n') &&
    reopened.view(1).includes('ME\t1\t7\t1024\n'));
  check('offline replay retains both paid S3 copies with separate accounting',
    reopened.inbox(2, confirmed).equals(solar) && reopened.inbox(3, paid).equals(solar) &&
    !reopened.inbox(3, confirmed) && !reopened.inbox(2, paid) &&
    reopened.summary().includes('x402_cents_traded\t105\ninvoice_cents_confirmed\t105\n'));
  const journal = await readFile(join(path, 'exchange.sqlite'));
  check('no S3 credentials in the journal', !journal.includes(config.accessKey) && !journal.includes(config.secretKey));
} finally { reopened.close(); }
console.log('ALL EXCHANGE S3 CHECKS PASSED');
