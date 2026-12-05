// One request from a trusted launcher. fd 3 is the private witness store.
// fd 4 supplies the Ed25519 private key for observation. This runner only
// moves bounded bytes, performs the native CAS and signs Bend's payload.
import { createPrivateKey, sign } from 'node:crypto';
import { fstatSync, readSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const headBytes = 48;
const codeBytes = 32;
const stateBytes = codeBytes + headBytes;
const recordLimit = 65536;
const conflict = 4;
const refused = 2;

function input(fd, limit, start = null) {
  const buffer = Buffer.alloc(limit + 1);
  let used = 0;
  while (used < buffer.length) {
    const offset = start === null ? null : start + used;
    const count = readSync(fd, buffer, used, buffer.length - used, offset);
    if (!count) return buffer.subarray(0, used);
    used += count;
  }
  throw Error('input exceeds bound');
}

function list(bytes) {
  return bytes.reduceRight((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
}

function buffer(list, length) {
  const bytes = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) {
    if (list?.$ !== 'Con' || !Number.isInteger(list.head) || list.head < 0 || list.head > 255) {
      throw Error('invalid module bytes');
    }
    bytes[i] = list.head;
    list = list.tail;
  }
  if (list?.$ !== 'Nil') throw Error('invalid module length');
  return bytes;
}

function storage(helper, operation, bytes) {
  const step = spawnSync(helper, [operation], {
    input: bytes,
    stdio: ['pipe', 'pipe', 'pipe', 3],
    maxBuffer: 4096,
  });
  if (step.error || step.signal) throw Error('witness storage unavailable');
  return step;
}

function loaded(authority, helper, store) {
  const step = storage(helper, 'read', Buffer.alloc(0));
  if (step.status !== 0 || step.stdout.length !== codeBytes + stateBytes) {
    throw Error('witness head unavailable');
  }
  const state = authority.load(store, list(step.stdout.subarray(codeBytes)));
  if (state?.$ !== 'Some') throw Error('wrong or invalid witness store');
  return { state: state.value, cookie: step.stdout.subarray(0, codeBytes) };
}

function install(helper, bytes, cookie) {
  const request = Buffer.concat([Buffer.of(cookie ? 1 : 0), cookie ?? Buffer.alloc(codeBytes), bytes]);
  const step = storage(helper, 'install', request);
  if (step.status === 0 || step.status === conflict) return step.status;
  throw Error('witness write outcome unknown');
}

function signed(query) {
  if (query?.$ !== 'Signing') return refused;
  const file = fstatSync(4);
  if (!file.isFile() || file.uid !== process.geteuid() || (file.mode & 0o077) || file.nlink !== 1) {
    throw Error('unprotected signing key');
  }
  const der = input(4, 128, 0);
  let key;
  try {
    key = createPrivateKey({ key: der, type: 'pkcs8', format: 'der' });
  } finally {
    der.fill(0);
  }
  if (key.asymmetricKeyType !== 'ed25519') throw Error('wrong signing key kind');
  const signature = sign(null, buffer(query.payload, 8 + 2 * codeBytes + headBytes), key);
  writeFileSync(1, Buffer.concat([buffer(query.body, headBytes), signature]));
  return 0;
}

async function main() {
  const [module, helper, identity, operation] = process.argv.slice(2);
  if (process.argv.length !== 6 || !/^[0-9a-f]{64}$/.test(identity) ||
      !['initialize', 'observe', 'advance'].includes(operation)) throw Error('invalid launcher arguments');
  const authority = (await import(pathToFileURL(module).href)).default;
  const store = authority.parse_code(list(Buffer.from(identity, 'hex')));
  if (store?.$ !== 'Some') throw Error('invalid store identity');

  if (operation === 'initialize') {
    const state = authority.initialize(store.value, list(input(0, headBytes)));
    if (state?.$ !== 'Some') return refused;
    return install(helper, buffer(state.value, stateBytes));
  }

  const current = loaded(authority, helper, store.value);
  if (operation === 'observe') return signed(authority.observe(current.state, list(input(0, codeBytes))));

  const proposal = authority.advance(current.state, list(input(0, recordLimit)));
  if (proposal?.$ === 'AlreadyCurrent') return 0;
  if (proposal?.$ !== 'Install') return refused;
  return install(helper, buffer(proposal.bytes, stateBytes), current.cookie);
}

try {
  process.exitCode = await main();
} catch {
  process.stderr.write('witness request failed\n');
  process.exitCode = 1;
}
