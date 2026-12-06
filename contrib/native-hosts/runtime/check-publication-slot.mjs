// Linux process probe. Pass the generated receiver, recovery, commit,
// witness authority and authority-test modules, both helpers, and a sealed
// large-artifact fd (seekable, with at least 8 MiB and a partial final block).
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { closeSync, copyFileSync, fstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, statSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { deliverToSlot, readOutboxCandidate, readOutboxSnapshot, restoreFromSlot, stageOutbox } from './publication-slot.mjs';
import { resumePublication } from './publication-recovery.mjs';
import { commitPublication, commitSupervisorPublication } from './publication-commit.mjs';

const [receiverPath, recoveryPath, commitPath, authorityPath, modelPath, slotHelper, witnessHelper,
  artifactArgument, supervisorPath, relayHelper] = process.argv.slice(2);
const artifact = Number(artifactArgument);
const [receiver, recovery, commitModule, authority, model] = await Promise.all([receiverPath, recoveryPath, commitPath, authorityPath, modelPath]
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
  return { step, current, input };
}

function headBytes(head) {
  return buffer(model['PublicationRecordCodec:bytes_of'](model['PublicationRecordCodec:write_head'](
    head, { $: 'Written', words: nil, room: 12 })));
}

const size = fstatSync(artifact).size;
assert.ok(size >= 8 * 1024 * 1024 && size % 65536);
const sha = digestFile(artifact);
const { step: pending, current: liveSnapshot, input: liveInput } =
  prepare(authority.parse_code(list(Buffer.from(sha).swap32())).value);
const prepared = pending.effects.head.record;
const record = buffer(model['PublicationRecordCodec:encode'](prepared));
const genesis = headBytes(prepared.parent);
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
const cold = {
  recovery, receiver, outbox: { ...binding, directory: outboxFd },
  witness: { anchor, observe: nonce => witness('observe', nonce) },
  freshHost: model['DurablePublicationTests:fresh_host'](),
  slotFor() { throw Error('unwitnessed outbox must not select a slot'); },
};

function run(program, args, input, ...fds) {
  const child = spawnSync(program, args, { input, stdio: ['pipe', 'pipe', 'pipe', ...fds] });
  assert.equal(child.status, 0, String(child.error ?? child.stderr));
  return child.stdout;
}

function witness(operation, input, directory = witnessFd, identity = store) {
  return run(process.execPath, [runner, authorityPath, witnessHelper, identity.toString('hex'), operation],
    input, directory, signingKey);
}

function checkLiveCommit(interruption) {
  const prefix = interruption ?? 'live';
  const folders = ['outbox', 'witness', 'receiver'].map(name => join(workspace, `${prefix}-${name}`));
  for (const folder of folders) mkdirSync(folder, { mode: 0o700 });
  const [sender, signer, recipient] = folders.map(folder => openSync(folder, 'r'));
  const liveOutput = openSync(join(workspace, `${prefix}-readback`), 'wx+', 0o600);
  const liveStore = randomBytes(32);
  const invoke = (operation, bytes) => witness(operation, bytes, signer, liveStore);
  const live = {
    ...cold, commit: commitModule, outbox: { ...binding, directory: sender },
    witness: {
      anchor: { ...anchor, store: authority.parse_code(list(liveStore)).value },
      observe: bytes => invoke('observe', bytes),
      advance(bytes) {
        assert.deepEqual(readOutboxCandidate(live.outbox)?.record, bytes);
        assert.equal(readOutboxSnapshot(live.outbox), null);
        const empty = spawnSync(slotHelper, ['observe'], { stdio: ['ignore', 'pipe', 'pipe', recipient] });
        assert.equal(empty.status, 3);
        if (interruption === 'before-witness') throw Error('interrupted before witness advance');
        invoke('advance', bytes);
        if (interruption === 'after-witness') throw Error('interrupted after witness advance');
      },
    },
    slotFor(key) {
      return { directory: recipient, sink: prepared.sink, key };
    },
  };
  try {
    invoke('initialize', genesis);
    const beginning = { $: 'Genesis', head: prepared.parent };
    assert.equal(commitPublication(live, liveSnapshot, { ...liveInput, expected_host: 0 }, beginning, artifact), null);
    const empty = spawnSync(slotHelper, ['snapshot'], { stdio: ['ignore', 'pipe', 'pipe', sender] });
    assert.equal(empty.status, 3);
    const reader = { $: 'ReaderCaller', session: model['HostPrimitivesTests:session_client'](),
      ref: model['HostPrimitivesTests:root_ref']() };
    const wrongCaller = { ...reader, session: model['HostPrimitivesTests:session_worker']() };
    assert.equal(commitPublication(live, liveSnapshot, liveInput, beginning, artifact, wrongCaller), null);
    let result;
    if (interruption) {
      assert.throws(() => commitPublication(live, liveSnapshot, liveInput, beginning, artifact, reader), /interrupted/);
      assert.equal(readOutboxSnapshot(live.outbox), null);
      assert.deepEqual(readOutboxCandidate(live.outbox).record, record);
      result = resumePublication(live);
      if (interruption === 'before-witness') {
        assert.equal(result, null);
        assert.equal(spawnSync(slotHelper, ['observe'], { stdio: ['ignore', 'pipe', 'pipe', recipient] }).status, 3);
        assert.throws(() => commitPublication(live, liveSnapshot, liveInput, beginning, artifact, reader),
          /candidate requires reconciliation/);
        console.log('PASS: an unwitnessed candidate survives restart without reaching the receiver');
        return;
      }
      assert.equal(readOutboxCandidate(live.outbox), null);
      console.log('PASS: restart promotes and delivers the exact witnessed candidate');
    } else {
      result = commitPublication(live, liveSnapshot, liveInput, beginning, artifact, reader);
    }
    assert.equal(result.state.$, 'Acknowledged');
    assert.deepEqual(run(slotHelper, ['observe'], Buffer.alloc(0), recipient), Buffer.concat([sha, record]));
    assert.throws(() => commitPublication(live, liveSnapshot, liveInput, beginning, artifact), /requires reconciliation/);
    const previous = { $: 'Previous', acknowledged: result.state };
    const acknowledgedSnapshot = result.state.current;
    const nextQuery = randomBytes(32);
    const nextRequest = { $: 'Awaiting', anchor: live.witness.anchor, challenge: authority.parse_code(list(nextQuery)).value };
    const refused = commitModule.begin(acknowledgedSnapshot, liveInput, previous,
      { $: 'Some', value: list(record) }, nextRequest, list(invoke('observe', nextQuery)));
    assert.equal(refused.$, 'Refused'); // Old invocation and revisions.
    const staleCookie = Buffer.alloc(32);
    const failed = spawnSync(slotHelper, ['replace'], {
      input: Buffer.concat([staleCookie, sha, record]), stdio: ['pipe', 'pipe', 'pipe', sender, artifact],
    });
    assert.equal(failed.status, 4);
    const readNonce = randomBytes(32);
    const readRequest = { $: 'Awaiting', anchor: live.witness.anchor, challenge: authority.parse_code(list(readNonce)).value };
    assert.equal(restoreFromSlot({ ...binding, directory: recipient }, {
      receiver, request: readRequest, response: invoke('observe', readNonce), record,
      sink: prepared.sink, key: result.delivery.key, delivery: result.delivery,
    }, liveOutput), true);
    assert.equal(fstatSync(liveOutput).size, size);
    assert.deepEqual(digestFile(liveOutput), sha);
    // Exercise the native replace frame against the real cookie. A monitor
    // would send a different record here only for a Bend-prepared successor.
    const snapshot = run(slotHelper, ['snapshot'], Buffer.alloc(0), sender);
    assert.deepEqual(snapshot.subarray(32), Buffer.concat([sha, record]));
    run(slotHelper, ['replace'], snapshot, sender, artifact);
    const replaced = run(slotHelper, ['snapshot'], Buffer.alloc(0), sender);
    assert.notDeepEqual(replaced.subarray(0, 32), snapshot.subarray(0, 32));
    assert.deepEqual(replaced.subarray(32), snapshot.subarray(32));
    // A canonical local candidate naming the witnessed head as its parent
    // must leave the acknowledged record recoverable.
    const unwitnessed = buffer(model['PublicationRecordCodec:encode']({
      ...prepared, parent: result.state.current.head,
    }));
    const digest = receiver.digest_bytes(prepared.recovery.sealed);
    assert.equal(digest.$, 'Some');
    const cookie = stageOutbox(live.outbox, {
      cookie: replaced.subarray(0, 32), digest: digest.value, record: unwitnessed,
    }, artifact);
    const restored = resumePublication(live);
    assert.equal(restored.state.$, 'Acknowledged');
    assert.equal(restored.pendingReconciliation, true);
    assert.deepEqual(readOutboxCandidate(live.outbox).cookie, cookie);
    assert.deepEqual(readOutboxSnapshot(live.outbox).record, record);
    assert.throws(() => commitPublication(live, acknowledgedSnapshot, liveInput, previous, artifact, reader),
      /candidate requires reconciliation/);
    console.log(`PASS: live admission persisted ${size} bytes before witness advance and read them back after receiver acknowledgement`);
  } finally {
    for (const fd of [sender, signer, recipient, liveOutput]) closeSync(fd);
  }
}

async function checkSupervisorCommit(path) {
  const { default: supervisor } = await import(pathToFileURL(path).href);
  const fixture = supervisor.process_fixture(authority.parse_code(list(Buffer.from(sha).swap32())).value);
  const finish = supervisor['SupervisorPublication:finish'];
  const policy = {
    begin: supervisor['SupervisorPublication:begin'],
    finish(attempt, acknowledged) {
      assert.equal(finish(attempt, attempt.stage.state).$, 'None');
      const current = acknowledged.current;
      assert.equal(finish(attempt, {
        ...acknowledged,
        current: { ...current, head: { ...current.head, digest: fixture.resources.head.digest } },
      }).$, 'None');
      return finish(attempt, acknowledged);
    },
  };
  const folders = ['owner-outbox', 'owner-witness', 'owner-receiver'].map(name => join(workspace, name));
  for (const folder of folders) mkdirSync(folder, { mode: 0o700 });
  const [sender, signer, recipient] = folders.map(folder => openSync(folder, 'r'));
  const output = openSync(join(workspace, 'owner-readback'), 'wx+', 0o600);
  const store = randomBytes(32);
  const invoke = (operation, bytes) => witness(operation, bytes, signer, store);
  const anchor = { ...cold.witness.anchor, store: authority.parse_code(list(store)).value };
  const sink = fixture.resources.policy.sink;
  const live = {
    ...cold, commit: commitModule, outbox: { ...binding, directory: sender },
    witness: { anchor, observe: bytes => invoke('observe', bytes), advance: bytes => invoke('advance', bytes) },
    slotFor: key => ({ directory: recipient, sink, key }),
  };
  try {
    invoke('initialize', headBytes(fixture.resources.head));
    const attempt = { ...fixture, sampleClock: supervisor.publication_sample,
      before: { $: 'Genesis', head: fixture.resources.head }, artifact };
    const wrongReader = { ...fixture.resources.reader, session: fixture.file.session };
    const refused = commitSupervisorPublication(live, policy, {
      ...attempt, resources: { ...fixture.resources, reader: wrongReader },
    });
    assert.equal(refused.status, 'denied');
    assert.equal(spawnSync(slotHelper, ['snapshot'], { stdio: ['ignore', 'pipe', 'pipe', sender] }).status, 3);

    const result = commitSupervisorPublication(live, policy, { ...attempt, owner: refused.owner });
    assert.equal(result.status, 'committed');
    assert.equal(result.state.$, 'Acknowledged');
    assert.equal(supervisor.trial_retired(result.owner), true);
    assert.deepEqual(result.owner.owner.state.portable, result.state.current.host);
    const stored = run(slotHelper, ['observe'], Buffer.alloc(0), sender).subarray(32);
    const challenge = randomBytes(32);
    assert.equal(restoreFromSlot({ ...binding, directory: recipient }, {
      request: { $: 'Awaiting', anchor, challenge: authority.parse_code(list(challenge)).value },
      response: invoke('observe', challenge), receiver, record: stored, sink,
      key: result.delivery.key, delivery: result.delivery,
    }, output), true);
    assert.equal(fstatSync(output).size, size);
    assert.deepEqual(digestFile(output), sha);
    const replay = commitSupervisorPublication(live, policy, { ...attempt, owner: result.owner });
    assert.equal(replay.status, 'contain');
    const drain = supervisor.drain_trial(result.owner);
    assert.equal(drain.outcome, 'DRAIN_STEP');
    assert.equal(drain.detail, 'S1');
    assert.equal(supervisor.drain_trial(drain.state).outcome, 'DRAIN_COMPLETE');
    console.log(`PASS: supervisor owner acknowledged, retired and read back its exact ${size}-byte sealed result`);
  } finally {
    for (const fd of [sender, signer, recipient, output]) closeSync(fd);
  }
}

async function checkPublicationRelay() {
  const { default: supervisor } = await import(pathToFileURL(supervisorPath).href);
  const fixture = supervisor.relay_fixture(authority.parse_code(list(Buffer.from(sha).swap32())).value);
  const runtime = dirname(fileURLToPath(import.meta.url));
  const source = join(workspace, 'relay-source');
  copyFileSync(`/proc/self/fd/${artifact}`, source);
  const [, cgroup] = /^0::(\/[^\n]*)$/m.exec(readFileSync('/proc/self/cgroup', 'utf8'));
  for (const outcome of ['denied', 'uncertain', 'committed']) {
    const root = join(workspace, `relay-${outcome}`);
    mkdirSync(root);
    for (const name of ['sender', 'signer', 'recipient']) mkdirSync(join(root, name), { mode: 0o700 });
    const store = randomBytes(32);
    const anchor = { ...cold.witness.anchor, store: authority.parse_code(list(store)).value };
    const config = { root, outcome, sha: sha.toString('hex'), store: store.toString('hex'), keyFile,
      receiverPath, recoveryPath, commitPath, authorityPath, supervisorPath, runner, slotHelper, witnessHelper,
      publicKey: Buffer.from(publicKey.export({ type: 'spki', format: 'der' })).subarray(-32).toString('hex') };
    const profile = join(root, 'profile.mjs');
    const loader = pathToFileURL(join(runtime, 'publication-relay-profile.mjs')).href;
    writeFileSync(profile, `import { fixture } from ${JSON.stringify(loader)};\n` +
      `export const { policy, publish } = await fixture(${JSON.stringify(config)});\nexport default publish;\n`);
    const module = join(root, 'policy.mjs');
    writeFileSync(module, "export { policy as default } from './profile.mjs';\n");
    const signer = openSync(join(root, 'signer'), 'r');
    const recipient = openSync(join(root, 'recipient'), 'r');
    const sender = openSync(join(root, 'sender'), 'r');
    try {
      const invoke = (operation, bytes) => witness(operation, bytes, signer, store);
      invoke('initialize', headBytes(fixture.resources.head));
      run(relayHelper, ['--publication-relay', process.execPath, join(runtime, 'supervisor-policy.mjs'),
        module, profile, join('/sys/fs/cgroup', cgroup), source, outcome], Buffer.alloc(0));
      if (outcome === 'denied') {
        for (const fd of [sender, recipient]) {
          assert.equal(spawnSync(slotHelper, ['observe'], { stdio: ['ignore', 'pipe', 'pipe', fd] }).status, 3);
        }
        continue;
      }
      if (outcome === 'uncertain') {
        const outbox = { ...binding, directory: sender };
        assert.equal(readOutboxSnapshot(outbox), null);
        assert.deepEqual(readOutboxCandidate(outbox).digest, sha);
        assert.equal(spawnSync(slotHelper, ['observe'], { stdio: ['ignore', 'pipe', 'pipe', recipient] }).status, 3);
        continue;
      }
      const stored = run(slotHelper, ['observe'], Buffer.alloc(0), sender);
      assert.deepEqual(stored.subarray(0, 32), sha);
      const record = stored.subarray(32);
      const challenge = randomBytes(32);
      const request = { $: 'Awaiting', anchor, challenge: authority.parse_code(list(challenge)).value };
      const response = invoke('observe', challenge);
      const { fact } = model['PublicationWitness:receive_store'](request, list(response), list(record));
      assert.equal(fact.$, 'Stored');
      const delivery = model['PublicationRecord:Record.delivery'](fact.record, fact.head);
      const output = openSync(join(root, 'readback'), 'wx+', 0o600);
      try {
        assert.equal(restoreFromSlot({ ...binding, directory: recipient }, {
          request, response, receiver, record, sink: delivery.sink, key: delivery.key, delivery,
        }, output), true);
        assert.equal(fstatSync(output).size, size);
        assert.deepEqual(digestFile(output), sha);
      } finally {
        closeSync(output);
      }
    } finally {
      for (const fd of [signer, recipient, sender]) closeSync(fd);
    }
  }
  console.log(`PASS: native supervisor relayed ${size} sealed bytes into the same interpreter and drained the acknowledged worker`);
}

function query() {
  const challenge = randomBytes(32);
  return {
    request: { $: 'Awaiting', anchor, challenge: authority.parse_code(list(challenge)).value },
    response: witness('observe', challenge),
  };
}

try {
  checkLiveCommit();
  checkLiveCommit('before-witness');
  checkLiveCommit('after-witness');
  if (supervisorPath) await checkSupervisorCommit(supervisorPath);
  if (relayHelper) await checkPublicationRelay();
  witness('initialize', genesis);
  run(slotHelper, ['install'], Buffer.concat([sha, record]), outboxFd, artifact);
  const stored = run(slotHelper, ['observe'], Buffer.alloc(0), outboxFd);
  assert.deepEqual(stored.subarray(0, 32), sha);
  assert.deepEqual(stored.subarray(32), record);
  const expected = { receiver, record, sink: prepared.sink };
  const uncommitted = query();
  assert.equal(model['PublicationWitness:receive_store'](
    uncommitted.request, list(uncommitted.response), list(record)).fact.$, 'Unknown');
  assert.equal(resumePublication(cold), null);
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

  const overwrite = payload => spawnSync(slotHelper, ['recover'], {
    input: payload, stdio: ['pipe', 'pipe', 'pipe', receiverFd, outboxFd],
  });
  assert.equal(overwrite(Buffer.concat([sha, changed])).status, 4);

  let reopened = openSync(paths[2], 'r');
  const recoveredOutbox = openSync(paths[0], 'r');
  closeSync(artifact);
  const recoveryConfig = {
    ...cold, outbox: { ...cold.outbox, directory: recoveredOutbox },
    slotFor(key) {
      assert.deepEqual(key, delivery.key);
      return { directory: reopened, sink: prepared.sink, key: delivery.key };
    },
  };
  try {
    // Replace one record byte after Bend verifies the current head. The
    // native source comparison must catch the change before any copying.
    const outboxFile = openSync(join(paths[0], 'current'), 'r+');
    const recordTail = 64 + record.length - 1; // After the native outbox header.
    let observed = 0;
    const racing = {
      ...recoveryConfig,
      witness: { anchor, observe(nonce) {
        const signed = witness('observe', nonce);
        if (++observed === 2) {
          assert.equal(writeSync(outboxFile, changed.subarray(-1), 0, 1, recordTail), 1);
        }
        return signed;
      } },
    };
    try {
      assert.throws(() => resumePublication(racing), /write requires reconciliation/);
      assert.equal(writeSync(outboxFile, record.subarray(-1), 0, 1, recordTail), 1);
    } finally {
      closeSync(outboxFile);
    }
    const unreleased = spawnSync(slotHelper, ['observe'], { stdio: ['ignore', 'pipe', 'pipe', reopened] });
    assert.equal(unreleased.status, 3);
    assert.equal(unreleased.stdout.length, 0);
    console.log('PASS: replacement after witness authentication cannot reach the receiver');

    // Lose all worker descriptors and recover from the durable outbox.
    // Discard the first acknowledged state as if its caller stopped here.
    assert.equal(resumePublication(recoveryConfig).state.$, 'Acknowledged');
    const current = join(paths[2], 'current');
    const first = statSync(current, { bigint: true });
    closeSync(reopened);
    reopened = openSync(paths[2], 'r');
    assert.equal(overwrite(Buffer.concat([sha, record])).status, 4);
    assert.equal(resumePublication(recoveryConfig).state.$, 'Acknowledged');
    assert.equal(statSync(current, { bigint: true }).ino, first.ino);
    assert.equal(restoreFromSlot({ ...binding, directory: reopened }, { ...attempt, ...query() }, output), true);
    assert.equal(fstatSync(output).size, size);
    assert.deepEqual(digestFile(output), sha);
    console.log(`PASS: recovered ${size} bytes from the witnessed outbox without the worker fd, then retried and read them back`);
  } finally {
    closeSync(reopened);
    closeSync(recoveredOutbox);
  }

  const current = join(paths[2], 'current');
  const first = statSync(current, { bigint: true });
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
