// HTTP v2 serialization and native cryptographic observations only. Every
// quote, amount, identity, timeout, nonce and receipt decision stays in Bend.
import { createHash } from 'node:crypto';

const encode = item => Buffer.from(JSON.stringify(item)).toString('base64');
const resource = url => ({
  url, description: 'Writ Exchange local test delivery', mimeType: 'application/octet-stream'
});

export function required(url, line) {
  const [, network, asset, payTo, amount, timeout, name, version, assetTransferMethod] = line.split('\t');
  return encode({
    x402Version: 2, error: 'Test payment required. No real funds.', resource: resource(url),
    accepts: [{ scheme: 'exact', network, asset, payTo, amount, maxTimeoutSeconds: Number(timeout),
      extra: { assetTransferMethod, name, version } }]
  });
}

function check(ok) {
  if (!ok) throw Error('Invalid payment envelope.');
}

function fields(record, keys) {
  check(record && typeof record === 'object' && !Array.isArray(record) &&
    Object.keys(record).length === keys.length && keys.every(key => Object.hasOwn(record, key)));
}

// Accept the compact JSON profile emitted by x402 clients. Round-tripping
// rejects duplicate names, malformed UTF-8, aliases and trailing data.
export function signed(url, header, recover) {
  check(typeof header === 'string' && header.length > 0 && header.length <= 8192);
  const value = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
  check(encode(value) === header);
  fields(value, ['x402Version', 'resource', 'accepted', 'payload']);
  const { resource: item, accepted, payload } = value;
  const expected = resource(url);
  fields(item, Object.keys(expected));
  check(value.x402Version === 2 && item.url === url && item.description === expected.description &&
    item.mimeType === expected.mimeType);
  fields(accepted, ['scheme', 'network', 'asset', 'payTo', 'amount', 'maxTimeoutSeconds', 'extra']);
  fields(accepted.extra, ['name', 'version', 'assetTransferMethod']);
  fields(payload, ['authorization', 'signature']);
  const auth = payload.authorization;
  fields(auth, ['from', 'to', 'value', 'validAfter', 'validBefore', 'nonce']);
  check(Number.isSafeInteger(accepted.maxTimeoutSeconds));
  const details = [accepted.scheme, accepted.network, accepted.asset, accepted.payTo, accepted.amount,
    String(accepted.maxTimeoutSeconds), accepted.extra.assetTransferMethod, accepted.extra.name,
    accepted.extra.version, auth.from, auth.to, auth.value, auth.validAfter, auth.validBefore, auth.nonce];
  for (const text of details) check(typeof text === 'string' && /^[ -~]{1,96}$/.test(text));
  const payer = recover(accepted, payload);
  for (const i of [2, 3, 9, 10, 14]) details[i] = details[i].toLowerCase();
  details[14] = details[14].slice(2);
  return { proof: [...details, payer].join('\t'), payer, network: accepted.network };
}

export function referenceDigest(reference) {
  check(typeof reference === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(reference));
  return createHash('sha256').update(reference).digest('hex');
}

export function confirmed(seller, cents, code, reference) {
  return ['invoice', String(seller), cents, code, referenceDigest(reference)];
}

// Stored observations are replayed under the pinned implementation. The
// invoice path accepts only local operator input, never an HTTP field.
export function observation(payment, header, recover) {
  check(Array.isArray(payment));
  if (payment[0] === 'x402') {
    const [, origin, encoded] = payment;
    const parts = /^[0-9]{1,10}\tPAY\t([1-9][0-9]{0,8})$/.exec(header);
    check(payment.length === 3 && parts && typeof origin === 'string' && new URL(origin).origin === origin);
    return signed(origin + '/api/x402/' + parts[1], encoded, recover).proof;
  }
  const [kind, seller, cents, code, digest] = payment;
  check(kind === 'invoice' && payment.length === 5 && /^CONFIRM\t[1-9][0-9]{0,8}$/.test(header) &&
    [seller, cents, code, digest].every(field => typeof field === 'string' && /^[!-~]{1,64}$/.test(field)));
  return ['confirmed', seller, cents, code, digest].join('\t');
}

export function settled({ payer, network }, transaction) {
  check(/^[a-f0-9]{64}$/.test(transaction));
  return encode({ success: true, transaction: '0x' + transaction, network, payer });
}
