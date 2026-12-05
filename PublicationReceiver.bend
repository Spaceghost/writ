import Base
import ./DurablePublication.bend as D
import ./HostPrimitives.bend as P
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./PublicationWitness.bend as W
import ./Transfer.bend as T

# The trusted monitor selects one private, immutable slot per EventKey and
# supplies the registered sink and the Deliver effect from resolve/retry.
# Existing bytes and the artifact digest must come from one synced slot read.
type Slot is Data:
  Vacant{}
  Occupied{bytes: +List<U32>, digest: T.CodeId}

type Action is Data:
  Install{digest: +List<U32>, receipt: D.Receipt}
  AlreadyStored{receipt: D.Receipt}
  Refused{}

def digest_bytes(sealed: P.Sealed) -> Maybe<&2, +List<U32>>:
  C.bytes_of(C.write_code_id(P.sealed_digest(sealed), C.Written{[], 8n}))

def install(digest: Maybe<&2, +List<U32>>, receipt: D.Receipt) -> Action:
  match digest:
    case Some{bytes}: Install{bytes, receipt}
    case _: Refused{}

def action(result: D.Reception, sealed: P.Sealed) -> Action:
  match result:
    case D.Accepted{_, receipt, True{}}: install(digest_bytes(sealed), receipt)
    case D.Accepted{_, receipt, False{}}: AlreadyStored{receipt}
    case _: Refused{}

def decide_existing(ok: Bool, receiver: D.Receiver, sink: R.Sink, record: R.Record,
    head: R.Head, sealed: P.Sealed) -> Action:
  match ok:
    case True{}: action(D.reconcile_receiver(receiver, sink, record, head), sealed)
    case False{}: Refused{}

def decide_occupied(prior: D.StoreFact, digest: T.CodeId, sink: R.Sink, record: R.Record,
    head: R.Head, +sealed: P.Sealed) -> Action:
  match prior:
    case D.Stored{old, old_head}:
      decide_existing(T.CodeId.equal(digest, P.sealed_digest(sealed)),
        D.Received{old, old_head, D.Empty{}}, sink, record, head, sealed)
    case _: Refused{}

def decide_slot(slot: Slot, sink: R.Sink, +record: R.Record, +head: R.Head, +sealed: P.Sealed) -> Action:
  match slot:
    case Vacant{}:
      action(D.reconcile_receiver(D.Empty{}, sink, record, head), sealed)
    case Occupied{bytes, digest}:
      decide_occupied(W.authenticate_store(D.Observed{head}, bytes), digest, sink, record, head, sealed)

def decide_delivery(ok: Bool, slot: Slot, sink: R.Sink, record: R.Record, head: R.Head, sealed: P.Sealed) -> Action:
  match ok:
    case True{}: decide_slot(slot, sink, record, head, sealed)
    case False{}: Refused{}

def accept_witnessed(stored: W.StoreReceipt, slot: Slot, sink: R.Sink,
    key: R.EventKey, +delivery: R.Delivery) -> Action:
  match stored delivery:
    case W.StoreReceipt{_, _, D.Stored{+record, +head}} R.Delivery{expected, _, _, sealed}:
      decide_delivery(R.EventKey.equal(expected, key) && R.Delivery.equal(delivery, R.Record.delivery(record, head)),
        slot, sink, record, head, sealed)
    case _ _: Refused{}

# Serve a fresh challenge for this attempt, including retries. A receipt
# proposed by Install can be acknowledged only after the native create-only
# commit returns durable success. On a race or uncertainty, re-observe.
def accept(request: W.Request, response: +List<U32>, bytes: +List<U32>, slot: Slot,
    sink: R.Sink, key: R.EventKey, delivery: R.Delivery) -> Action:
  accept_witnessed(W.receive_store(request, response, bytes), slot, sink, key, delivery)
