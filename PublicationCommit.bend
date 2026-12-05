import Base
import ./DurablePublication.bend as D
import ./HostPublication.bend as H
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./PublicationReceiver.bend as Receiver
import ./PublicationRecovery.bend as Recovery
import ./PublicationWitness.bend as W

# The monitor serializes this transaction with authority mutations. It owns
# the live snapshot and retains the previously acknowledged state. The
# bootstrap head is operator configuration. Neither comes from a worker.
type Before is Data:
  Genesis{head: R.Head}
  Previous{acknowledged: D.State}

type Stage is Data:
  Persist{state: D.State, record: +List<U32>, digest: +List<U32>}
  Refused{}
  Unreconciled{}

def encoded(state: D.State, record: Maybe<&2, +List<U32>>, digest: Maybe<&2, +List<U32>>) -> Stage:
  match record digest:
    case Some{bytes} Some{hash}: Persist{state, bytes, hash}
    case _ _: Unreconciled{}

def staged(step: D.Step) -> Stage:
  match step:
    case D.Step{state, [D.Persist{+record}], None{}}:
      encoded(state, C.encode(record), Receiver.digest_bytes(R.delivery_seal(R.Record.recovery(record))))
    case _: Refused{}

def previous_matches(acknowledged: D.State, fact: D.StoreFact) -> Bool:
  match acknowledged fact:
    case D.Acknowledged{current, old} D.Stored{record, head}:
      R.Head.equal(D.Snapshot.head(current), head) && R.Record.equal(old, record)
    case _ _: False{}

def anchored(before: Before, bytes: Maybe<&2, +List<U32>>, +witness: D.Witness) -> Bool:
  match before bytes witness:
    case Genesis{expected} None{} D.Observed{head}: R.Head.equal(expected, head)
    case Previous{acknowledged} Some{record} D.Observed{_}:
      previous_matches(acknowledged, W.authenticate_store(witness, record))
    case _ _ _: False{}

def prepared(ok: Bool, current: D.Snapshot, input: D.Input, witness: D.Witness, caller: H.CommitCaller) -> Stage:
  match ok:
    case True{}: staged(D.prepare_for(D.Idle{current}, witness, input, caller))
    case False{}: Unreconciled{}

def observed(receipt: W.Receipt, before: Before, bytes: Maybe<&2, +List<U32>>,
    current: D.Snapshot, input: D.Input, caller: H.CommitCaller) -> Stage:
  match receipt:
    case W.Receipt{_, +witness}: prepared(anchored(before, bytes, witness), current, input, witness, caller)

# Existing durable state must match the previous acknowledgement before
# preparing a successor. The native write compares the same snapshot cookie.
def begin_for(current: D.Snapshot, input: D.Input, before: Before, bytes: Maybe<&2, +List<U32>>,
    request: W.Request, response: +List<U32>, caller: H.CommitCaller) -> Stage:
  observed(W.receive(request, response), before, bytes, current, input, caller)

def begin(current: D.Snapshot, input: D.Input, before: Before, bytes: Maybe<&2, +List<U32>>,
    request: W.Request, response: +List<U32>) -> Stage:
  begin_for(current, input, before, bytes, request, response, H.WorkerOwner{})

def confirmed(receipt: W.StoreReceipt, pending: D.State) -> Recovery.Recovery:
  match receipt:
    case W.StoreReceipt{_, +witness, fact}: Recovery.resumed(D.resolve(pending, fact, witness), witness)

def confirm(pending: D.State, request: W.Request, response: +List<U32>, record: +List<U32>) -> Recovery.Recovery:
  confirmed(W.receive_store(request, response, record), pending)
