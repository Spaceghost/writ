// The browser and the local verifier use the same narrowly scoped EIP-712
// codec. Device keys generated here are temporary synthetic wallet keys.
// No RPC, wallet extension, key import or external settlement is supported.
import { secp256k1 } from '@noble/curves/secp256k1.js';
import { keccak_256 as keccak } from '@noble/hashes/sha3.js';
import { bytesToHex, hexToBytes, concatBytes, utf8ToBytes } from '@noble/hashes/utils.js';

const textHash = value => keccak(utf8ToBytes(value));
const domainType = textHash('EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)');
const transferType = textHash('TransferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce)');
function word(value) {
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(value)) throw Error('Invalid integer.');
  return hexToBytes(BigInt(value).toString(16).padStart(64, '0'));
}
function field(value, size) {
  if (typeof value !== 'string' || value.length !== size * 2 + 2 || !/^0x[0-9a-fA-F]+$/.test(value))
    throw Error('Invalid fixed-width hex field.');
  return hexToBytes(value.slice(2));
}
function account(value) {
  return concatBytes(new Uint8Array(12), field(value, 20));
}
function address(pub) {
  return '0x' + bytesToHex(keccak(secp256k1.Point.fromBytes(pub).toBytes(false).subarray(1)).subarray(12));
}

function digest({ network, asset, extra }, { from, to, value, validAfter, validBefore, nonce }) {
  const chain = /^eip155:([1-9][0-9]{0,9})$/.exec(network);
  if (!chain || typeof extra.name !== 'string' || typeof extra.version !== 'string') throw Error('Invalid domain.');
  const domain = keccak(concatBytes(domainType, textHash(extra.name), textHash(extra.version), word(chain[1]), account(asset)));
  const auth = keccak(concatBytes(transferType, account(from), account(to), word(value),
    word(validAfter), word(validBefore), field(nonce, 32)));
  return keccak(concatBytes(new Uint8Array([0x19, 0x01]), domain, auth));
}

// Return the recovered signer, never a caller's assertion of who signed.
export function recover(accepted, { authorization, signature }) {
  const message = digest(accepted, authorization);
  const raw = field(signature, 65);
  const v = raw[64];
  if (v !== 27 && v !== 28) throw Error('Invalid recovery byte.');
  const compact = raw.subarray(0, 64);
  const pk = secp256k1.recoverPublicKey(concatBytes(new Uint8Array([v - 27]), compact), message, { prehash: false });
  if (!secp256k1.verify(compact, message, pk, { prehash: false, lowS: true })) throw Error('Invalid signature.');
  return address(pk);
}

export function makeWallet() {
  const key = secp256k1.utils.randomSecretKey();
  const from = address(secp256k1.getPublicKey(key));
  return {
    address: from,
    sign(accepted, validAfter, validBefore) {
      const authorization = {
        from, to: accepted.payTo, value: accepted.amount, validAfter, validBefore,
        nonce: '0x' + bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
      };
      const signed = secp256k1.sign(digest(accepted, authorization), key, { prehash: false, format: 'recovered' });
      if (signed[0] > 1) throw Error('Try a fresh authorization.');
      const signature = '0x' + bytesToHex(concatBytes(signed.subarray(1), new Uint8Array([27 + signed[0]])));
      return { authorization, signature };
    }
  };
}
