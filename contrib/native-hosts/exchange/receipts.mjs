// Native cryptography and bounded file readback. Bend supplies the whole
// statement about an existing sale. No caller can request a raw signature.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { digestOf, MAX_FILE } from './drive.mjs';
import { readingLine, signedParts } from './ui/reading.mjs';

const privateFormat = { type: 'pkcs8', format: 'der' };

export function generateIssuer() {
  return generateKeyPairSync('ed25519').privateKey.export(privateFormat);
}

export function issuer(secret) {
  const key = createPrivateKey({ key: Buffer.from(secret), ...privateFormat });
  if (key.asymmetricKeyType !== 'ed25519') throw Error('Unexpected receipt issuer.');
  const publicKey = Buffer.from(createPublicKey(key).export({ format: 'jwk' }).x, 'base64url');
  return {
    domain: digestOf(publicKey),
    attest(statement) {
      if (!statement || statement.length > 1536 || /[^\t\n -~]/.test(statement)) return '';
      const signature = sign(null, Buffer.from(statement, 'ascii'), key).toString('hex');
      return statement + 'Ed25519\t' + publicKey.toString('hex') + '\t' + signature + '\n';
    }
  };
}

function read(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size < 1 || info.size > limit) throw Error('Invalid file.');
    const bytes = Buffer.alloc(info.size);
    let count = 0;
    while (count < bytes.length) {
      const n = readSync(fd, bytes, count, bytes.length - count);
      if (!n) throw Error('Incomplete file.');
      count += n;
    }
    const after = fstatSync(fd);
    if (info.size !== after.size || info.ctimeMs !== after.ctimeMs) throw Error('File changed.');
    return bytes;
  } finally { closeSync(fd); }
}

function verified(text) {
  const parts = signedParts(text);
  if (!parts) return;
  const [, statement, encoded, signature] = parts;
  const raw = Buffer.from(encoded, 'hex');
  const key = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: raw.toString('base64url') }, format: 'jwk' });
  if (verify(null, Buffer.from(statement, 'ascii'), key, Buffer.from(signature, 'hex'))) {
    return { statement, domain: digestOf(raw) };
  }
}

// The pin is supplied independently. No network or workspace is needed.
export function verifyReceipt(monitor, path, item, expected) {
  if (!/^[0-9a-f]{64}$/.test(expected)) return '';
  const proof = verified(read(path, 2048).toString('latin1'));
  if (!proof) return '';
  const bytes = read(item, MAX_FILE);
  return monitor.check_statement(expected, proof.domain, proof.statement, bytes.length, digestOf(bytes)) ? proof.statement : '';
}

// No partial result. Buffer a single bounded page before displaying a count.
export function verifyHistory(monitor, path, expected) {
  if (!/^[0-9a-f]{64}$/.test(expected)) return 0;
  const text = read(path, 25 * 10240).toString('latin1');
  if (!/^[ -~\n]+\n$/.test(text)) return 0;
  const lines = text.slice(0, -1).split('\n', 26);
  if (lines.length > 25) return 0;
  let page = monitor.history_start();
  for (const line of lines) {
    if (line.length > 10239) return 0;
    let row;
    try { row = JSON.parse(line); } catch { return 0; }
    if (typeof row?.attestation !== 'string' || typeof row.base64 !== 'string') return 0;
    const proof = verified(row.attestation);
    const bytes = Buffer.from(row.base64, 'base64');
    if (!proof || bytes.length > 4096 || bytes.toString('base64') !== row.base64) return 0;
    page = monitor.history_line(page, expected, proof.domain, proof.statement, bytes.length, digestOf(bytes));
    if (!monitor.history_count(page) || readingLine(row.attestation, row.base64) !== line) return 0;
  }
  return monitor.history_count(page);
}
