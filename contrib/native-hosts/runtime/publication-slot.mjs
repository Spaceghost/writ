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
    input, stdio: descriptors, maxBuffer: digestLength + recordLimit + 1,
  });
  if (result.error || result.signal) throw Error('publication slot unavailable');
  return result;
}

function observe({ helper, directory, parseCode }) {
  const seen = native(helper, 'observe', directory);
  if (seen.status === 3 && seen.stdout.length === 0) return { $: 'Vacant' };
  if (seen.status !== 0 || seen.stdout.length <= digestLength ||
      seen.stdout.length > digestLength + recordLimit) throw Error('publication slot observation failed');
  const raw = seen.stdout.subarray(0, digestLength);
  const digest = parseCode(list(Buffer.from(raw).swap32()));
  if (digest?.$ !== 'Some') throw Error('invalid stored artifact digest');
  return { $: 'Occupied', bytes: list(seen.stdout.subarray(digestLength)), digest: digest.value, raw };
}

function decide(slot, { receiver, request, response, record, sink, key, delivery }) {
  if (response.length !== 112 || record.length === 0 || record.length > recordLimit) return { $: 'Refused' };
  return receiver.accept(request, list(response), list(record), slot, sink, key, delivery);
}

// Deliver only with a confirmed Bend delivery and a sealed artifact fd.
// A receipt is returned only after a synced create or verified exact retry.
// On conflict/unknown the monitor must obtain a new observation and challenge.
export function deliverToSlot(binding, attempt, artifact) {
  const decision = decide(observe(binding), attempt);
  if (decision.$ === 'AlreadyStored') return decision.receipt;
  if (decision.$ !== 'Install') return null;
  const input = Buffer.concat([digestBytes(decision.digest), attempt.record]);
  const written = native(binding.helper, 'install', binding.directory, { input, artifact });
  if (written.status !== 0) throw Error('publication slot write requires reconciliation');
  return decision.receipt;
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
