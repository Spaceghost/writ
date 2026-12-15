// Native Ed25519 transport. The server fixes the challenge for its lifetime.
// The signature authenticates the exact wire bytes, including the separator.
import { createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

function message(challenge, bytes) {
  return Buffer.concat([Buffer.from('Writ Exchange source v1\n' + challenge + '\n', 'ascii'), bytes]);
}

export function ephemeral() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const { x } = publicKey.export({ format: 'jwk' });
  return {
    key: Buffer.from(x, 'base64url').toString('hex'),
    signature(challenge, bytes) {
      return sign(null, message(challenge, bytes), privateKey).toString('hex');
    }
  };
}

export function authentic(proof, bytes) {
  const { key, challenge, signature } = proof;
  if (!/^[0-9a-f]{64}$/.test(key) || !/^[0-9a-f]{64}$/.test(challenge) ||
      !/^[0-9a-f]{128}$/.test(signature)) return false;
  try {
    const x = Buffer.from(key, 'hex').toString('base64url');
    const publicKey = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
    return verify(null, message(challenge, bytes), publicKey, Buffer.from(signature, 'hex'));
  } catch {
    return false;
  }
}
