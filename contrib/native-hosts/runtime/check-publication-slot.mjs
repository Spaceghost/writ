// Linux process probe. Pass the generated receiver, witness authority and
// authority-test modules, both native helpers, and an inherited sealed
// large-artifact fd (seekable, with at least 8 MiB and a partial final block).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deliverToSlot, restoreFromSlot } from './publication-slot.mjs';

const [receiverPath, authorityPath, modelPath, slotHelper, witnessHelper, artifactArgument] = process.argv.slice(2);
const artifact = Number(artifactArgument);
const [receiver, authority, model] = await Promise.all([receiverPath, authorityPath, modelPath]
  .map(async path => (await import(pathToFileURL(path).href)).default));
const runner = join(dirname(fileURLToPath(import.meta.url)), 'publication-witness.mjs');
assert.ok(process.env.TMPDIR?.startsWith('/'), 'set TMPDIR to the test workspace');
const nil = { $: 'Nil' };

function list(bytes) {
  return bytes.reduceRight((tail, head) => ({ $: 'Con', head, tail }), nil);
}

function buffer(value) {
  assert.equal(value.$, 'Some');
  const bytes = [];
  for (let node = value.value; node.$ === 'Con'; node = node.tail) bytes.push(node.head);
  return Buffer.from(bytes);
}

function digestFile(fd) {
  const hash = createHash('sha256');
  const buffer = Buffer.alloc(65536);
  for (let offset = 0;;) {
    const length = readSync(fd, buffer, 0, buffer.length, offset);
    if (!length) return hash.digest();
    hash.update(buffer.subarray(0, length));
    offset += length;
  }
}

function prepare(digest) {
  const input = model['DurablePublicationTests:input']();
  input.artifact.digest = digest;
  input.context.backplane.bindings.head.artifact.digest = digest;
  const host = model['HostPrimitivesTests:pub_admitted']();
  const seal = model['HostPrimitivesTests:seal_on'](host, input.artifact, model['HostPrimitivesTests:pub_now']());
  assert.equal(seal.$, 'Admitted');
  const current = { ...model['DurablePublicationTests:initial'](), host: seal.state };
  const step = model['DurablePublication:prepare']({ $: 'Idle', current }, { $: 'Observed', head: current.head }, input);
  assert.equal(step.effects.head.$, 'Persist');
  return step;
}

const size = fstatSync(artifact).size;
assert.ok(size >= 8 * 1024 * 1024 && size % 65536);
const sha = digestFile(artifact);
const pending = prepare(authority.parse_code(list(Buffer.from(sha).swap32())).value);
const prepared = pending.effects.head.record;
const record = buffer(model['PublicationRecordCodec:encode'](prepared));
const genesis = buffer(model['PublicationRecordCodec:bytes_of'](model['PublicationRecordCodec:write_head'](
  prepared.parent, { $: 'Written', words: nil, room: 12 })));
const workspace = mkdtempSync(join(process.env.TMPDIR, 'writ-receiver-'));
const paths = ['outbox', 'witness', 'receiver'].map(name => join(workspace, name));
for (const path of paths) mkdirSync(path, { mode: 0o700 });
const [outboxFd, witnessFd, receiverFd] = paths.map(path => openSync(path, 'r'));
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keyFile = join(workspace, 'key');
writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'der' }), { mode: 0o600, flag: 'wx' });
const signingKey = openSync(keyFile, 'r');
const output = openSync(join(workspace, 'staging'), 'wx+', 0o600);
const store = randomBytes(32);
const anchor = { $: 'Anchor', store: authority.parse_code(list(store)).value,
  key: list(publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)) };
const binding = { helper: slotHelper, directory: receiverFd, parseCode: authority.parse_code };

function run(program, args, input, ...fds) {
  const child = spawnSync(program, args, { input, stdio: ['pipe', 'pipe', 'pipe', ...fds] });
  assert.equal(child.status, 0, String(child.error ?? child.stderr));
  return child.stdout;
}

function witness(operation, input) {
  return run(process.execPath, [runner, authorityPath, witnessHelper, store.toString('hex'), operation],
    input, witnessFd, signingKey);
}

function query() {
  const challenge = randomBytes(32);
  return {
    request: { $: 'Awaiting', anchor, challenge: authority.parse_code(list(challenge)).value },
    response: witness('observe', challenge),
  };
}

try {
  witness('initialize', genesis);
  run(slotHelper, ['install'], Buffer.concat([sha, record]), outboxFd, artifact);
  const stored = run(slotHelper, ['observe'], Buffer.alloc(0), outboxFd);
  assert.deepEqual(stored.subarray(0, 32), sha);
  assert.deepEqual(stored.subarray(32), record);
  const expected = { receiver, record, sink: prepared.sink };
  const uncommitted = query();
  assert.equal(model['PublicationWitness:receive_store'](
    uncommitted.request, list(uncommitted.response), list(record)).fact.$, 'Unknown');
  witness('advance', stored.subarray(32));
  const initial = query();
  const fact = model['PublicationWitness:receive_store'](initial.request, list(initial.response), list(record));
  const commit = model['DurablePublication:resolve'](pending.state, fact.fact, fact.witness);
  assert.equal(commit.effects.head.$, 'Deliver');
  const delivery = commit.effects.head.envelope;
  const attempt = { ...expected, key: delivery.key, delivery };
  assert.equal(deliverToSlot(binding, { ...attempt, ...query(), response: uncommitted.response }, artifact), null);
  const changed = Buffer.from(record);
  changed[changed.length - 1] ^= 1;
  assert.equal(deliverToSlot(binding, { ...attempt, ...query(), record: changed }, artifact), null);

  assert.equal(deliverToSlot(binding, { ...attempt, ...query(),
    key: { ...delivery.key, host: delivery.key.host + 1 } }, artifact), null);
  assert.equal(deliverToSlot(binding, { ...attempt, ...query(),
    sink: { ...prepared.sink, identity: prepared.sink.identity + 1 } }, artifact), null);
  const premature = spawnSync(slotHelper, ['observe'], { stdio: ['ignore', 'pipe', 'pipe', receiverFd] });
  assert.equal(premature.status, 3);
  assert.equal(premature.stdout.length, 0);
  assert.equal(restoreFromSlot(binding, { ...attempt, ...query() }, output), false);
  assert.equal(fstatSync(output).size, 0);

  // Discard the first durable receipt to exercise the lost-acknowledgement path.
  assert.equal(deliverToSlot(binding, { ...attempt, ...query() }, artifact).$, 'Receipt');
  const current = join(paths[2], 'current');
  const first = statSync(current, { bigint: true });
  const overwrite = spawnSync(slotHelper, ['install'], {
    input: Buffer.concat([sha, record]), stdio: ['pipe', 'pipe', 'pipe', receiverFd, artifact],
  });
  assert.equal(overwrite.status, 4);

  const reopen = openSync(paths[2], 'r');
  try {
    const reopened = { ...binding, directory: reopen };
    const recovered = model['DurablePublication:restore'](model['DurablePublicationTests:fresh_host'](), fact.fact, fact.witness);
    assert.equal(recovered.$, 'Restored');
    const retry = model['DurablePublication:retry'](recovered.state, fact.witness);
    assert.equal(retry.effects.head.$, 'Deliver');
    const receipt = deliverToSlot(reopened, { ...attempt, ...query(), delivery: retry.effects.head.envelope });
    assert.equal(receipt.$, 'Receipt');
    const ack = model['DurablePublication:acknowledge'](recovered.state, receipt, fact.witness);
    assert.equal(ack.effects.head.$, 'RememberAcknowledgement');
    assert.equal(statSync(current, { bigint: true }).ino, first.ino);
    assert.equal(restoreFromSlot(reopened, { ...attempt, ...query() }, output), true);
    assert.equal(fstatSync(output).size, size);
    assert.deepEqual(digestFile(output), sha);
    console.log(`PASS: ${size} bytes survived durable write, restart, exact retry, and read-back`);
  } finally {
    closeSync(reopen);
  }

  const damaged = openSync(current, 'r+');
  try {
    const last = Buffer.alloc(1);
    assert.equal(readSync(damaged, last, 0, 1, Number(first.size) - 1), 1);
    last[0] ^= 1;
    assert.equal(writeSync(damaged, last, 0, 1, Number(first.size) - 1), 1);
  } finally {
    closeSync(damaged);
  }
  assert.throws(() => restoreFromSlot(binding, { ...attempt, ...query() }, output), /observation failed/);
  assert.equal(fstatSync(output).size, size);
  assert.deepEqual(digestFile(output), sha);
  console.log('PASS: stale witness, altered record, wrong slot, wrong sink and damaged payload are refused');
} finally {
  for (const fd of [outboxFd, witnessFd, receiverFd, signingKey, output]) closeSync(fd);
  rmSync(workspace, { recursive: true, force: true });
}
