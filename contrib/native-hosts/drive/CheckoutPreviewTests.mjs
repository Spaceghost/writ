import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { startCheckoutPreview } from './CheckoutPreview.mjs';

const [model] = process.argv.slice(2);
assert(model, 'Pass the generated CheckoutPreview.mjs Bend module.');
const { default: policy } = await import(pathToFileURL(resolve(model)));
let elapsed = 20;
const preview = await startCheckoutPreview(policy, () => elapsed);
try {
  for (const [resource, amount] of [['file', '125000'], ['folder', '500000']]) {
    const url = preview.origin + '/checkout/' + resource;
    const response = await fetch(url);
    assert.equal(response.status, 402);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const challenge = JSON.parse(Buffer.from(response.headers.get('payment-required'), 'base64').toString('utf8'));
    assert.equal(challenge.x402Version, 2);
    assert.equal(challenge.resource.url, url);
    assert.equal(challenge.resource.mimeType, resource === 'folder' ? 'application/zip' : 'application/octet-stream');
    assert.equal(challenge.accepts.length, 1);
    assert.equal(challenge.accepts[0].scheme, 'exact');
    assert.equal(challenge.accepts[0].network, 'eip155:31337');
    assert.equal(challenge.accepts[0].amount, amount);
    assert.equal(challenge.accepts[0].maxTimeoutSeconds, 100);
    assert.deepEqual(challenge.accepts[0].extra, { assetTransferMethod: 'eip3009', name: 'Writ Demo Token', version: '1' });
    assert.equal(response.headers.get('payment-response'), null);
    assert.deepEqual(await response.json(), { error: 'Preview only. Do not send a payment.' });
    console.log('PASS HTTP 402 carries the Bend quote for the example ' + resource);
  }
  const refused = await fetch(preview.origin + '/checkout/file', {
    headers: { 'Payment-Signature': Buffer.from('{"x402Version":2}').toString('base64') }
  });
  assert.equal(refused.status, 501);
  assert.equal(refused.headers.get('payment-response'), null);
  assert.deepEqual(await refused.json(), { error: 'This preview does not accept payments.' });
  console.log('PASS attempted payment receives no settlement and no resource');
  elapsed = 120;
  const expired = await fetch(preview.origin + '/checkout/file');
  assert.equal(expired.status, 410);
  assert.equal(expired.headers.get('payment-required'), null);
  console.log('PASS the deadline withdraws the payment challenge');
  assert.equal((await fetch(preview.origin + '/checkout/missing')).status, 404);
  console.log('PASS unknown resources have no checkout');
} finally { await preview.close(); }
