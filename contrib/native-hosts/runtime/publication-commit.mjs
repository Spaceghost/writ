// One live transaction from the trusted, serialized monitor. Native code
// handles only the sealed descriptor and compare-and-swap. Bend prepares and
// confirms authorization. The witness transport has authenticated methods.
import { discardPublication, promoteOutbox, readOutboxCandidate, readOutboxSnapshot, stageOutbox } from './publication-slot.mjs';
import { finishPublication, list, observePublication, recordOption } from './publication-recovery.mjs';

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
function performPublication(binding, artifact, prepare) {
  const { commit, outbox, witness } = binding;
  if (readOutboxCandidate(outbox)) throw Error('publication candidate requires reconciliation');
  const existing = readOutboxSnapshot(outbox);
  const first = observePublication(witness, outbox.parseCode);
  const pending = prepare(recordOption(existing), first.request, list(first.response));
  if (pending.$ === 'Refused') return null;
  if (pending.$ !== 'Persist') throw Error('publication authority requires reconciliation');

  const record = recordBytes(pending.record);
  const candidate = stageOutbox(outbox, { cookie: existing?.cookie, digest: pending.digest, record }, artifact);
  witness.advance(record);
  const second = observePublication(witness, outbox.parseCode);
  const confirmed = commit.confirm(pending.state, second.request, list(second.response), list(record));
  if (confirmed.$ !== 'Resume') throw Error('publication commit could not be confirmed');
  promoteOutbox(outbox, existing?.cookie, candidate);

  const result = finishPublication(binding, confirmed, record);
  if (!result) throw Error('publication delivery requires reconciliation');
  return result;
}

export function commitPublication(binding, current, publicationInput, before, artifact, caller = { $: 'WorkerOwner' }) {
  return performPublication(binding, artifact, (stored, request, response) =>
    binding.commit.begin_for(current, publicationInput, before, stored, request, response, caller));
}

// Call synchronously in the owner loop. file and artifact describe the same
// borrowed sealed result. sampleClock reads the same clock as supervisor
// control handling, after the witness reply. A thrown error stops the owner
// until cold recovery. A committed joint trial must be drained before reuse.
export function commitSupervisorPublication(binding, policy, {
  owner, sampleClock, file, candidate, resources, before, artifact,
}) {
  let authorization;
  const committed = performPublication(binding, artifact, (stored, request, response) => {
    authorization = policy.begin(owner, sampleClock(), file, candidate, resources, before, stored, request, response);
    if (authorization.$ === 'MustContain') return { $: 'Refused' };
    if (authorization.$ !== 'PublicationChecked') throw Error('invalid supervisor publication stage');
    return authorization.stage;
  });
  if (authorization.$ === 'MustContain') return { status: 'contain', owner: authorization.owner };
  if (!committed) return { status: 'denied', owner: authorization.owner };

  const retired = policy.finish(authorization, committed.state);
  if (retired.$ !== 'Some') throw Error('supervisor publication acknowledgement requires reconciliation');
  return { status: 'committed', owner: retired.value, ...committed };
}

// The launcher supplies an operator-owned profile with the live reader,
// candidate and durable authority. Neither the worker nor the frame can
// supply these inputs. Only the slot helper receives the actual result fd.
export function supervisorPublicationHandler(binding, policy, authorityFor) {
  return (owner, line, channel) => {
    const parsed = policy.parse_request(line);
    if (parsed.$ !== 'Some') throw Error('invalid supervisor publication request');
    const { file, sample } = parsed.value;
    const authority = authorityFor(owner, file, sample);
    const result = commitSupervisorPublication(binding, policy, {
      ...authority, owner, file, artifact: { channel },
    });
    if (result.status !== 'committed') discardPublication(binding.outbox, channel);
    const outcome = { committed: 'CommittedResult', denied: 'DeniedResult', contain: 'ContainResult' };
    return policy.publication_step(result.owner, { $: outcome[result.status] });
  };
}
