// Native HTTP, cryptography and persistence probes using an independent
// x402 client with a synthetic account and a single allowed test asset.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { serve } from './server.mjs';
import { loadPolicy, openStore } from './store.mjs';

const packages = createRequire(join(process.env.WRIT_EXCHANGE_COMPAT, 'package.json'));
const { x402Client } = packages('@x402/core/client');
const { ExactEvmScheme } = packages('@x402/evm/exact/client');
const { privateKeyToAccount, generatePrivateKey } = packages('viem/accounts');
const { PaymentRequiredV2Schema, PaymentPayloadV2Schema } = packages('@x402/core/schemas');
const { decodePaymentRequiredHeader, encodePaymentSignatureHeader, decodePaymentResponseHeader } =
  packages('@x402/core/http');
const policy = await loadPolicy(process.env.WRIT_EXCHANGE_POLICY);
const network = 'eip155:31337', asset = '0x5752495400000000000000000000000000000001';
const account = privateKeyToAccount(generatePrivateKey());
const payer = account.address.toLowerCase();
const client = new x402Client().register(network, new ExactEvmScheme(account)).setSpendControls({
  allowedAssets: [{ network, asset, maxAmountPerPayment: '1050000' }]
});
const names = 'Mara,Theo,Inez';
const example = 'hour,count\n12:00,7\n';

async function fixture(t) {
  const path = mkdtempSync(join(tmpdir(), 'writ-payment-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const store = openStore(path, policy, { names });
  const server = await serve(store);
  t.after(async () => { await server.close(); store.close(); });
  const { origin } = server;
  function call(url, auth, body, headers = {}) {
    return fetch(origin + '/api/' + url, {
      method: body === undefined ? 'GET' : 'POST', body, signal: AbortSignal.timeout(10000),
      headers: { origin, 'content-type': 'application/octet-stream', ...auth, ...headers }
    });
  }
  const [seller, buyer, third] = await Promise.all(server.links.map(async ({ url }) => {
    const r = await call('session', {}, new URL(url).hash.slice(1));
    assert.equal(r.status, 200);
    return { cookie: r.headers.get('set-cookie').split(';')[0], 'x-writ-session': await r.text() };
  }));
  async function action(actor, header, bytes = '', path = 'action') {
    const result = await call(path, actor, Buffer.concat([Buffer.from(header + '\n'), Buffer.from(bytes)]));
    assert.equal(await result.text(), 'OK', header);
  }
  async function start() {
    await action(seller, '0\tOPEN\tMobility\tStation report\tEmpty docks\t4\t0\tPUBLIC', example);
    await action(seller, '1\tPRICE\t1\t1\tboth\t1.05');
    await action(buyer, '0\tBILL\t1\t1\tx402\t105\t' + payer);
  }
  const pay = (id, header, actor = buyer, seq = '1') =>
    call('x402/' + id, actor, seq, header === undefined ? {} : { 'payment-signature': header });
  async function challenge(id, amount = '1050000', signer = client) {
    const result = await pay(id);
    assert.equal(result.status, 402);
    assert.equal(await result.text(), 'TEST_PAYMENT_REQUIRED');
    const demand = decodePaymentRequiredHeader(result.headers.get('payment-required'));
    PaymentRequiredV2Schema.parse(demand);
    assert.equal(demand.resource.url, origin + '/api/x402/' + id);
    assert.equal(demand.accepts.length, 1);
    const clause = demand.accepts[0];
    assert.equal(clause.scheme, 'exact');
    assert.equal(clause.amount, amount);
    assert.equal(clause.extra.assetTransferMethod, 'eip3009');
    assert.equal(clause.network, network);
    assert.equal(clause.asset, asset);
    const payment = await signer.createPaymentPayload(demand);
    PaymentPayloadV2Schema.parse(payment);
    return payment;
  }
  const view = async who => (await call('view', who)).text();
  return { origin, path, store, call, seller, buyer, third, action, start, pay, challenge, view };
}

test('independent x402 v2 client signs a real EIP-3009 message and recovers a committed test delivery', async t => {
  const { path, store, seller, buyer, third, call, start, pay, challenge, view } = await fixture(t);
  await start();
  assert.equal((await pay(20003, undefined, third)).status, 404);
  assert.equal((await call('inbox/20003', buyer)).status, 404);
  assert.ok(!(await view(seller)).includes('20003'));
  const header = encodePaymentSignatureHeader(await challenge(20003));
  const attempts = await Promise.all([pay(20003, header), pay(20003, header)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  const result = attempts.find(r => r.ok);
  assert.equal(await result.text(), example);
  const receipt = decodePaymentResponseHeader(result.headers.get('payment-response'));
  assert.equal(receipt.success, true);
  assert.equal(receipt.network, network);
  assert.equal(receipt.payer, payer);
  assert.match(receipt.transaction, /^0x[0-9a-f]{64}$/);
  const proof = 'P\t20003\tx402\t' + receipt.transaction.slice(2);
  assert.ok((await view(buyer)).includes(proof) && (await view(seller)).includes(proof));
  assert.ok(!(await view(third)).includes(proof));
  assert.equal((await call('inbox/20003', seller)).status, 404);
  assert.match(await view(buyer), /\nT\t9895\n/);
  assert.match(await view(seller), /\nT\t10105\n/);
  assert.match(store.summary(), /credits_traded\t0\n[\s\S]+x402_cents_traded\t105\ninvoice_cents_confirmed\t0\ntoken_cents_available\t30000/);
  const reopened = openStore(path, policy);
  try {
    assert.equal(Buffer.from(reopened.inbox(2, 20003), 'hex').toString(), example);
    assert.equal(reopened.view(2), store.view(2));
    assert.equal(reopened.challenge(2, 20003), '');
  } finally { reopened.close(); }
});

test('a second checkout cannot overdraw the wallet or fall back to credits after a full-balance payment', async t => {
  const { store, buyer, seller, start, challenge, pay, view, action } = await fixture(t);
  const large = new x402Client().register(network, new ExactEvmScheme(account)).setSpendControls({
    allowedAssets: [{ network, asset, maxAmountPerPayment: '100000000' }]
  });
  await start();
  const small = encodePaymentSignatureHeader(await challenge(20003));
  await action(seller, '2\tOPEN\tMobility\tAll stations\tAnnual figures\t25\t0\tPUBLIC', 'all');
  await action(seller, '3\tPRICE\t2\t1\tx402\t100.00');
  await action(buyer, '1\tBILL\t2\t1\tx402\t10000\t' + payer);
  const full = encodePaymentSignatureHeader(await challenge(20006, '100000000', large));
  const sale = await pay(20006, full, buyer, '2');
  assert.equal(sale.status, 200);
  assert.equal(await sale.text(), 'all');
  const buyerState = await view(buyer), sellerState = await view(seller);
  assert.match(buyerState, /\nT\t0\n/);
  assert.match(sellerState, /\nT\t20000\n/);
  assert.equal((await pay(20003, small, buyer, '3')).status, 409);
  assert.equal(await view(buyer), buyerState);
  assert.equal(await view(seller), sellerState);
  assert.equal(store.inbox(2, 20003), '');
  assert.match(store.summary(), /credits_traded\t0\n[\s\S]+x402_cents_traded\t10000\ninvoice_cents_confirmed\t0\ntoken_cents_available\t30000/);
  await action(buyer, '3\tVOID\t20003');
  await action(buyer, '4\tBILL\t1\t1\tinvoice\t105\t-');
  const [, id, , , , , , , code] = store.invoices().trimEnd().split('\t');
  assert.equal(await store.confirm(2, id, 1, '105', code, 'pilot-002'), 'OK');
  assert.equal(Buffer.from(store.inbox(2, Number(id)), 'hex').toString(), example);
  assert.match(await view(buyer), /\nT\t0\n/);
  assert.match(store.summary(), /credits_traded\t0\n[\s\S]+x402_cents_traded\t10000\ninvoice_cents_confirmed\t105\n/);
});

test('tampered typed data, malformed transport and unsigned metadata never open a delivery', async t => {
  const { store, buyer, third, start, challenge, pay, view } = await fixture(t);
  await start();
  const correct = await challenge(20003);
  const before = await view(buyer);
  for (const edit of [
    v => { v.x402Version = 1; }, v => { v.resource.url += '0'; },
    v => { v.accepted.payTo = payer; }, v => { v.accepted.amount = '10000'; },
    v => { v.accepted.extra.name = 'Other'; }, v => { v.accepted.extra.version = '2'; },
    v => { v.accepted.network = 'eip155:1'; }, v => { v.accepted.asset = payer; },
    v => { v.accepted.scheme = 'upto'; }, v => { v.accepted.extra.assetTransferMethod = 'permit2'; },
    v => { v.accepted.maxTimeoutSeconds = 61; }, v => { v.payload.authorization.value = '1'; },
    v => { v.payload.authorization.nonce = '0x' + 'fa'.repeat(32); },
    v => { v.payload.authorization.validBefore = '1'; },
    v => { v.payload.signature = '0x' + 'ff'.repeat(65); },
    v => { v.payload.signature = v.payload.signature.slice(0, -2) + '00'; },
    v => { v.payload.recovered = payer; }, v => { v.accepted.scheme = 'exact\t'; }
  ]) {
    const invalid = structuredClone(correct);
    edit(invalid);
    const response = await pay(20003, encodePaymentSignatureHeader(invalid));
    assert.ok([403, 409].includes(response.status), String(edit));
    assert.equal(response.headers.get('payment-response'), null);
  }
  const header = encodePaymentSignatureHeader(correct);
  const duplicate = Buffer.from('{"x402Version":2,' + JSON.stringify(correct).slice(1)).toString('base64');
  for (const invalid of ['bogus', duplicate, header + '!', '0'.repeat(8193)]) {
    assert.equal((await pay(20003, invalid)).status, 403);
  }
  assert.equal((await pay(20003, header, third)).status, 409);
  assert.equal((await pay(20003, header, buyer, '2')).status, 409);
  assert.equal(await view(buyer), before);
  assert.equal(store.inbox(2, 20003), '');
  assert.equal((await pay(20003, header)).status, 200);
});

test('a local file, token transfer and receipt roll back together on commit failure', async t => {
  const { path, seller, buyer, action, call, store, pay, challenge, view } = await fixture(t);
  const bytes = Buffer.from([255, 0, 1, 2, 128, 10]);
  await action(seller, '0\tADD\tparcel.bin\t0\topen\tPUBLIC', bytes, 'file');
  const scope = (await (await call('files', seller)).text()).split('\n')[1].split('\t')[7];
  await action(seller, '1\tLIST\tlocal\t1\t' + scope + '\tMobility\tStations\tDocks\t12\t2\tPUBLIC', '', 'file');
  await action(seller, '2\tPRICE\t1\t1\tx402\t1.05');
  await action(buyer, '0\tBILL\t1\t1\tx402\t105\t' + payer);
  const header = encodePaymentSignatureHeader(await challenge(20004));
  const db = new DatabaseSync(join(path, 'exchange.sqlite'));
  try {
    const before = await view(buyer);
    db.exec("CREATE TRIGGER fail BEFORE UPDATE ON workspace BEGIN SELECT RAISE(ABORT,'lost'); END");
    assert.equal((await pay(20004, header)).status, 503);
    assert.equal(await view(buyer), before);
    assert.equal(store.inbox(2, 20004), '');
    db.exec('DROP TRIGGER fail');
    const result = await pay(20004, header);
    assert.equal(result.status, 200);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()), bytes);
    assert.equal((await call('file', buyer, '2\tTAKE\t1\t1\t12\n')).status, 409);
    assert.equal((await pay(20004, header)).status, 409);
    assert.deepEqual(store.inbox(2, 20004), bytes);
    db.exec("UPDATE workspace SET domain=lower(hex(randomblob(32)))");
    assert.throws(() => openStore(path, policy), /inconsistent/);
    assert.throws(() => store.inbox(2, 20004), /inconsistent/);
  } finally { db.close(); }
});

test('only the local operator can confirm a current invoice once with a distinct reference', async t => {
  const { path, store, seller, buyer, third, call, action, start, view } = await fixture(t);
  await start();
  await action(buyer, '1\tVOID\t20003');
  await action(buyer, '2\tBILL\t1\t1\tinvoice\t105\t-');
  const invoice = store.invoices(), fields = invoice.trimEnd().split('\t');
  const code = fields[8], reference = 'order-0101';
  assert.equal(fields[1], '20005');
  assert.ok((await view(seller)).includes(invoice) && (await view(buyer)).includes(invoice));
  assert.ok(!(await view(third)).includes(code));
  assert.equal((await call('invoices', buyer)).status, 404);
  assert.equal((await call('confirm', seller, reference)).status, 404);
  for (const route of ['action', 'file']) {
    assert.equal((await call(route, buyer, '3\tCONFIRM\t20005\n')).status, 409);
  }
  for (const [actor, seller, amount, payee] of [[3, 1, '105', code], [2, 3, '105', code],
    [2, 1, '106', code], [2, 1, '105', payer]]) {
    assert.notEqual(await store.confirm(actor, 20005, seller, amount, payee, reference), 'OK');
  }
  const operator = openStore(path, policy);
  try {
    assert.equal(await operator.confirm(2, 20005, 1, '105', code, reference), 'OK');
    const report = operator.summary();
    assert.match(store.confirmation(reference), /^Confirmed\t20005\t2\t1\t105\t1\t1\t/);
    assert.equal(store.confirmation('unrelated'), '');
    assert.equal((await call('lookup-reference', buyer, reference)).status, 404);
    assert.equal(store.summary(), report);
    assert.notEqual(await operator.confirm(2, 20005, 1, '105', code, reference), 'OK');
    assert.equal(store.invoices(), '');
    assert.equal(await (await call('inbox/20005', buyer)).text(), example);
    assert.match(await view(buyer), /\nT\t10000\n/);
    assert.match(await view(seller), /\nT\t10000\n/);
    assert.match(store.summary(), /credits_traded\t0\n[\s\S]+x402_cents_traded\t0\ninvoice_cents_confirmed\t105\n/);
    assert.match(await view(seller), /P\t20005\tinvoice\t[0-9a-f]{64}\n/);
    await action(third, '0\tBILL\t1\t1\tinvoice\t105\t-');
    const issued = operator.invoices().trimEnd().split('\t');
    assert.notEqual(await operator.confirm(3, issued[1], 1, '105', issued[8], reference), 'OK');
    assert.equal((await call('inbox/' + issued[1], third)).status, 404);
    assert.equal(await operator.confirm(3, issued[1], 1, '105', issued[8], 'order-0102'), 'OK');
    assert.match(store.summary(), /invoice_cents_confirmed\t210\n/);
  } finally { operator.close(); }
  const raw = new DatabaseSync(join(path, 'exchange.sqlite'));
  try {
    const rows = raw.prepare('SELECT evidence FROM events WHERE evidence != ?').all('');
    assert.equal(rows.length, 2);
    assert.ok(rows.every(row => !row.evidence.includes(reference)));
  } finally { raw.close(); }
});
