// Trusted serialized cold-start path. The launcher provides the pinned witness
// anchor and transport, a fresh host state, and the receiver registration.
// No process, capability or source fd from the old host is reused.
import { randomBytes } from 'node:crypto';
import { promoteOutbox, readOutboxCandidate, readOutboxSnapshot, recoverToSlot } from './publication-slot.mjs';

export function list(bytes) {
  return bytes.reduceRight((tail, head) => ({ $: 'Con', head, tail }), { $: 'Nil' });
}

export function recordOption(snapshot) {
  return snapshot ? { $: 'Some', value: list(snapshot.record) } : { $: 'None' };
}

export function observePublication(witness, parseCode) {
  const nonce = randomBytes(32);
  const challenge = parseCode(list(nonce));
  if (challenge.$ !== 'Some') throw Error('invalid publication challenge');
  const response = witness.observe(nonce);
  if (!Buffer.isBuffer(response) || response.length !== 112) throw Error('publication witness unavailable');
  return { request: { $: 'Awaiting', anchor: witness.anchor, challenge: challenge.value }, response };
}

// A missing or unwitnessed outbox cannot resume a delivery. A durable receiver
// receipt is checked in Bend before returning the acknowledged state.
export function resumePublication({ recovery, receiver, outbox, witness, freshHost, slotFor }) {
  const current = readOutboxSnapshot(outbox);
  const candidate = readOutboxCandidate(outbox);
  if (!current && !candidate) return null;
  const first = observePublication(witness, outbox.parseCode);
  const selected = recovery.select(freshHost, first.request, list(first.response),
    recordOption(current), recordOption(candidate));
  const binding = { recovery, receiver, outbox, witness, slotFor };
  if (selected.$ === 'FromCandidate') {
    promoteOutbox(outbox, current?.cookie, candidate.cookie);
    return finishPublication(binding, selected.recovery, candidate.record);
  }
  if (selected.$ !== 'FromCurrent') return null;
  const result = finishPublication(binding, selected.recovery, current.record);
  return result && candidate ? { ...result, pendingReconciliation: true } : result;
}

export function finishPublication({ recovery, receiver, outbox, witness, slotFor }, resumed, record) {
  const target = slotFor(resumed.delivery.key);
  if (!target) return null;
  const { directory, sink, key } = target;
  const slot = { helper: outbox.helper, parseCode: outbox.parseCode, directory };
  const second = observePublication(witness, outbox.parseCode);
  const receipt = recoverToSlot(slot, { ...second, receiver, record, sink, key, delivery: resumed.delivery },
    outbox.directory);
  if (!receipt) return null;
  const acknowledged = recovery.acknowledge(resumed, receipt);
  if (acknowledged.$ !== 'Some') throw Error('publication receipt could not be reconciled');
  return { state: acknowledged.value, delivery: resumed.delivery };
}
