// Integration test for the Linux witness runner. The caller supplies
// generated PublicationWitnessAuthority and PublicationWitnessAuthorityTests
// modules and the built writ-witness-store executable.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { chmodSync, closeSync, mkdtempSync, openSync, rmSync, writeFileSync, writeSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const [authorityPath, testsPath, helper] = process.argv.slice(2);
const authority = (await import(pathToFileURL(authorityPath).href)).default;
const test = (await import(pathToFileURL(testsPath).href)).default;
const runner = join(dirname(fileURLToPath(import.meta.url)), 'publication-witness.mjs');
assert.ok(process.env.TMPDIR?.startsWith('/'), 'set TMPDIR to the test workspace');
const directory = mkdtempSync(join(process.env.TMPDIR, 'writ-witness-'));

function list(bytes) {
  return [...bytes].reduceRight((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
}

function buffer(value) {
  const bytes = [];
  for (let current = value; current.$ === 'Con'; current = current.tail) bytes.push(current.head);
  return Buffer.from(bytes);
}

function encoded(record) {
  const bytes = test['PublicationRecordCodec:encode'](record);
  assert.equal(bytes.$, 'Some');
  return buffer(bytes.value);
}

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keyFile = join(directory, 'operator-key');
writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'der' }), { mode: 0o600, flag: 'wx' });
const dirfd = openSync(directory, 'r');
const keyfd = openSync(keyFile, 'r');
const storeBytes = randomBytes(32);
const store = authority.parse_code(list(storeBytes)).value;
const anchor = {
  $: 'Anchor', store, key: list(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)),
};

function call(operation, input, identity = storeBytes) {
  return new Promise((resolve, reject) => {
    const processHandle = spawn(process.execPath, [runner, authorityPath, helper, identity.toString('hex'), operation],
      { stdio: ['pipe', 'pipe', 'ignore', dirfd, keyfd] });
    const blocks = [];
    processHandle.stdout.on('data', block => blocks.push(block));
    processHandle.on('error', reject);
    processHandle.stdin.on('error', reject);
    processHandle.on('close', (status, signal) => resolve({ status, signal, bytes: Buffer.concat(blocks) }));
    processHandle.stdin.end(input);
  });
}

function verify(challenge, bytes) {
  const request = { $: 'Awaiting', anchor, challenge: authority.parse_code(list(challenge)).value };
  return test['PublicationWitness:receive'](request, list(bytes));
}

function expectHead(challenge, bytes) {
  const receipt = verify(challenge, bytes);
  assert.equal(receipt.next.$, 'Idle');
  assert.equal(receipt.witness.$, 'Observed');
  return receipt.witness.head;
}

const shaWords = bytes => {
  const digest = createHash('sha256').update(bytes).digest();
  return Object.fromEntries([...'abcdefgh'].map((key, i) => [key, digest.readUInt32BE(i * 4)]));
};

try {
  const record = test['DurablePublicationTests:begin']().effects.head.record;
  const before = record.parent;
  const genesis = test['PublicationRecordCodec:bytes_of'](test['PublicationRecordCodec:write_head'](before,
    { $: 'Written', words: { $: 'Nil' }, room: 12 }));
  const challenge = randomBytes(32);
  const missing = await call('observe', challenge);
  assert.equal(missing.status, 1);
  assert.equal(missing.bytes.length, 0);
  assert.equal((await call('initialize', buffer(genesis.value))).status, 0);
  assert.equal((await call('initialize', buffer(genesis.value))).status, 4);
  const observed = await call('observe', challenge);
  assert.equal(observed.status, 0);
  assert.equal(test['PublicationRecord:Head.equal'](expectHead(challenge, observed.bytes), before), true);
  assert.equal(verify(randomBytes(32), observed.bytes).witness.$, 'Unavailable');
  assert.equal((await call('observe', challenge, randomBytes(32))).status, 1);
  chmodSync(keyFile, 0o644);
  assert.equal((await call('observe', challenge)).status, 1);
  chmodSync(keyFile, 0o600);
  console.log('PASS: explicit bootstrap, durable restart, protected key and fresh signed observation');

  const variants = [encoded(record), encoded(test['DurablePublicationTests:alter']({ $: 'SpentReceipts' }, record))];
  assert.equal((await call('advance', Buffer.of(0))).status, 2);
  const results = await Promise.all(variants.map(bytes => call('advance', bytes)));
  assert.equal(results.filter(result => result.status === 0).length, 1);
  assert.ok(results.some(result => result.status === 2 || result.status === 4));
  const winner = results[0].status === 0 ? 0 : 1;
  const fresh = randomBytes(32);
  const reply = await call('observe', fresh);
  assert.equal(reply.status, 0);
  const head = expectHead(fresh, reply.bytes);
  assert.equal(test['PublicationRecord:Head.successor'](before, head), true);
  for (const [key, word] of Object.entries(shaWords(variants[winner]))) assert.equal(head.digest[key], word);
  assert.equal((await call('advance', variants[winner])).status, 0);
  assert.equal((await call('advance', variants[1 - winner])).status, 2);
  console.log('PASS: competing writers get one current record and the winner can retry after a lost reply');

  const successor = encoded({ ...record, parent: head });
  assert.equal((await call('advance', successor)).status, 0);
  assert.equal((await call('advance', variants[winner])).status, 2);
  const final = randomBytes(32);
  const advanced = await call('observe', final);
  assert.equal(advanced.status, 0);
  assert.equal(test['PublicationRecord:Head.successor'](head, expectHead(final, advanced.bytes)), true);
  console.log('PASS: a superseded record cannot rewind the witness');

  const fd = openSync(join(directory, 'current'), 'r+');
  try {
    // Flip the last byte of the head in the private fixture.
    writeSync(fd, Buffer.of(advanced.bytes[47] ^ 1), 0, 1, 64 + 8 + 79);
  } finally {
    closeSync(fd);
  }
  const damaged = await call('observe', randomBytes(32));
  assert.equal(damaged.status, 1);
  assert.equal(damaged.bytes.length, 0);
  console.log('PASS: head corruption produces no witness signature');
} finally {
  closeSync(keyfd);
  closeSync(dirfd);
  rmSync(directory, { recursive: true, force: true });
}
