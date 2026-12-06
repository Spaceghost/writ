// Native effects for one trusted monitor-selected slot. The monitor owns the
// key, sink, challenge exchange and delivery, and must order use of the slot
// before it permits a successor to advance the witness. No worker-facing API.
import { spawnSync } from 'node:child_process';

const digestLength = 32;
const recordLimit = 65536;

function list(bytes) {
  return bytes.reduceRight((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
}

function digestBytes(value) {
  const bytes = Buffer.alloc(digestLength);
  for (let i = 0; i < bytes.length; i += 1) {
    if (value?.$ !== 'Con' || !Number.isInteger(value.head) || value.head < 0 || value.head > 255) {
      throw Error('invalid Bend digest');
    }
    bytes[i] = value.head;
    value = value.tail;
  }
  if (value?.$ !== 'Nil') throw Error('invalid Bend digest length');
  // Bend transports little-endian words. The native store takes SHA-256 bytes.
  return bytes.swap32();
}

function native(helper, operation, directory, { input, artifact, output = 'pipe' } = {}) {
  const descriptors = ['pipe', output, 'pipe', directory];
  if (artifact !== undefined) descriptors.push(artifact);
  const result = spawnSync(helper, [operation], {
    input, stdio: descriptors, maxBuffer: 2 * digestLength + recordLimit + 1,
  });
  if (result.error || result.signal) throw Error('publication slot unavailable');
  return result;
}

function snapshot({ helper, directory }, operation = 'observe') {
  const seen = native(helper, operation, directory);
  const withCookie = operation !== 'observe';
  const prefix = withCookie ? 2 * digestLength : digestLength;
  if (seen.status === 3 && seen.stdout.length === 0) return null;
  if (seen.status !== 0 || seen.stdout.length <= prefix ||
      seen.stdout.length > prefix + recordLimit) throw Error('publication slot observation failed');
  return {
    cookie: withCookie ? seen.stdout.subarray(0, digestLength) : null,
    digest: seen.stdout.subarray(prefix - digestLength, prefix),
    record: seen.stdout.subarray(prefix),
  };
}

export function readOutboxSnapshot(binding) {
  return snapshot(binding, 'snapshot');
}

export function readOutboxCandidate(binding) {
  return snapshot(binding, 'candidate');
}

function expectedCookie(cookie) {
  return cookie ? [Buffer.from([1]), cookie] : [Buffer.from([0])];
}

export function stageOutbox(binding, { cookie, digest, record }, artifact) {
  const input = Buffer.concat([...expectedCookie(cookie), digestBytes(digest), record]);
  const received = typeof artifact === 'object';
  const written = native(binding.helper, received ? 'stage-received' : 'stage', binding.directory,
    { input, artifact: received ? artifact.channel : artifact });
  if (written.status !== 0 || written.stdout.length !== digestLength) {
    throw Error('publication outbox stage requires reconciliation');
  }
  return written.stdout;
}

export function promoteOutbox(binding, cookie, candidate) {
  const input = Buffer.concat([...expectedCookie(cookie), candidate]);
  const promoted = native(binding.helper, 'promote', binding.directory, { input });
  if (promoted.status !== 0) throw Error('publication outbox promotion requires reconciliation');
}

export function discardPublication(binding, channel) {
  const discarded = native(binding.helper, 'discard-received', binding.directory, { artifact: channel });
  if (discarded.status !== 0) throw Error('publication descriptor could not be discarded');
}

function observe(binding) {
  const seen = snapshot(binding);
  if (!seen) return { $: 'Vacant' };
  const digest = binding.parseCode(list(Buffer.from(seen.digest).swap32()));
  if (digest?.$ !== 'Some') throw Error('invalid stored artifact digest');
  return { $: 'Occupied', bytes: list(seen.record), digest: digest.value, raw: seen.digest };
}

function decide(slot, { receiver, request, response, record, sink, key, delivery }) {
  if (response.length !== 112 || record.length === 0 || record.length > recordLimit) return { $: 'Refused' };
  return receiver.accept(request, list(response), list(record), slot, sink, key, delivery);
}

function deliver(binding, attempt, operation, source) {
  const decision = decide(observe(binding), attempt);
  if (decision.$ === 'AlreadyStored') return decision.receipt;
  if (decision.$ !== 'Install') return null;
  const input = Buffer.concat([digestBytes(decision.digest), attempt.record]);
  const written = native(binding.helper, operation, binding.directory, { input, artifact: source });
  if (written.status !== 0) throw Error('publication slot write requires reconciliation');
  return decision.receipt;
}

// Deliver only with a confirmed Bend delivery and a sealed artifact fd.
// On conflict/unknown the monitor must obtain a new observation and challenge.
export function deliverToSlot(binding, attempt, artifact) {
  return deliver(binding, attempt, 'install', artifact);
}

// Perform the same admitted effect using a persisted outbox. The native helper
// rechecks the exact snapshot before rebuilding the sealed descriptor.
export function recoverToSlot(binding, attempt, outboxDirectory) {
  return deliver(binding, attempt, 'recover', outboxDirectory);
}

// Copy into a trusted, unpublished staging descriptor after the monitor has
// authorized this read. Publish the staged copy only after successful return.
export function restoreFromSlot(binding, attempt, output) {
  const slot = observe(binding);
  if (decide(slot, attempt).$ !== 'AlreadyStored') return false;
  const input = Buffer.concat([slot.raw, attempt.record]);
  const copied = native(binding.helper, 'copy', binding.directory, { input, output });
  if (copied.status !== 0) throw Error('publication slot read failed');
  return true;
}
