// One live transaction from the trusted, serialized monitor. Native code
// handles only the sealed descriptor and compare-and-swap. Bend prepares and
// confirms authorization. The witness transport has authenticated methods.
import { readOutboxSnapshot, persistOutbox } from './publication-slot.mjs';
import { finishPublication, list, observePublication } from './publication-recovery.mjs';

function recordBytes(value) {
  const bytes = Buffer.alloc(65536);
  let length = 0;
  while (value?.$ === 'Con') {
    if (length === bytes.length || !Number.isInteger(value.head) || value.head < 0 || value.head > 255) {
      throw Error('invalid Bend publication record');
    }
    bytes[length++] = value.head;
    value = value.tail;
  }
  if (length === 0 || value?.$ !== 'Nil') throw Error('invalid Bend publication record');
  return bytes.subarray(0, length);
}

// The caller retains the result as the previous acknowledged state for the
// next transaction. Any storage or witness error requires reconciliation
// before the monitor admits new work.
export function commitPublication(binding, current, publicationInput, before, artifact, caller = { $: 'WorkerOwner' }) {
  const { commit, outbox, witness } = binding;
  const existing = readOutboxSnapshot(outbox);
  const stored = existing ? { $: 'Some', value: list(existing.record) } : { $: 'None' };
  const first = observePublication(witness, outbox.parseCode);
  const pending = commit.begin_for(current, publicationInput, before, stored,
    first.request, list(first.response), caller);
  if (pending.$ === 'Refused') return null;
  if (pending.$ !== 'Persist') throw Error('publication authority requires reconciliation');

  const record = recordBytes(pending.record);
  persistOutbox(outbox, { cookie: existing?.cookie, digest: pending.digest, record }, artifact);
  witness.advance(record);
  const second = observePublication(witness, outbox.parseCode);
  const confirmed = commit.confirm(pending.state, second.request, list(second.response), list(record));
  if (confirmed.$ !== 'Resume') throw Error('publication commit could not be confirmed');

  const result = finishPublication(binding, confirmed, record);
  if (!result) throw Error('publication delivery requires reconciliation');
  return result;
}
