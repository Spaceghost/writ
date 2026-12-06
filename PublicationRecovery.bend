import Base
import ./DurablePublication.bend as D
import ./HostPrimitives.bend as P
import ./PublicationRecord.bend as R
import ./PublicationWitness.bend as W

# Rebuild only a cold monitor's durable state. The fresh host comes from
# trusted bootstrap and the bytes must match the independent current head.
# Delivery is the existing retry effect and still needs a durable receiver
# receipt. This entry point never advances the witness from a disk record.
type Recovery is Data:
  Resume{state: D.State, witness: D.Witness, delivery: R.Delivery}
  Refused{}

def resumed(step: D.Step, witness: D.Witness) -> Recovery:
  match step:
    case D.Step{state, [D.Deliver{delivery}], None{}}:
      Resume{state, witness, delivery}
    case _: Refused{}

def restored(result: D.Restoration, +witness: D.Witness) -> Recovery:
  match result:
    case D.Restored{state}: resumed(D.retry(state, witness), witness)
    case _: Refused{}

def verified(receipt: W.StoreReceipt, fresh_host: P.State) -> Recovery:
  match receipt:
    case W.StoreReceipt{_, +witness, fact}:
      restored(D.restore(fresh_host, fact, witness), witness)

def resume(fresh_host: P.State, request: W.Request, response: +List<U32>, record: +List<U32>) -> Recovery:
  verified(W.receive_store(request, response, record), fresh_host)

# A cold launcher may observe both files after an interrupted commit.
# Authenticate both options against one signed observation. The candidate
# can replace current only when that exact record matches the witness.
type Selection is Data:
  FromCandidate{recovery: Recovery}
  FromCurrent{recovery: Recovery}
  NoMatch{}
  Unobserved{}

def recover_record(fresh_host: P.State, +witness: D.Witness, record: Maybe<&2, +List<U32>>) -> Recovery:
  match record:
    case Some{bytes}: restored(D.restore(fresh_host, W.authenticate_store(witness, bytes), witness), witness)
    case None{}: Refused{}

def current_selection(recovery: Recovery) -> Selection:
  match recovery:
    case Resume{_, _, _}: FromCurrent{recovery}
    case Refused{}: NoMatch{}

def candidate_selection(recovery: Recovery, fresh_host: P.State, witness: D.Witness,
    current: Maybe<&2, +List<U32>>) -> Selection:
  match recovery:
    case Resume{_, _, _}: FromCandidate{recovery}
    case Refused{}: current_selection(recover_record(fresh_host, witness, current))

def select_observed(+fresh_host: P.State, receipt: W.Receipt, current: Maybe<&2, +List<U32>>,
    candidate: Maybe<&2, +List<U32>>) -> Selection:
  match receipt:
    case W.Receipt{_, D.Unavailable{}}: Unobserved{}
    case W.Receipt{_, +witness}:
      candidate_selection(recover_record(fresh_host, witness, candidate), fresh_host, witness, current)

def select(fresh_host: P.State, request: W.Request, response: +List<U32>, current: Maybe<&2, +List<U32>>,
    candidate: Maybe<&2, +List<U32>>) -> Selection:
  select_observed(fresh_host, W.receive(request, response), current, candidate)

def acknowledged(step: D.Step) -> Maybe<&2, D.State>:
  match step:
    case D.Step{state, [D.RememberAcknowledgement{_, _}], None{}}: Some{state}
    case _: None{}

def acknowledge(recovery: Recovery, receipt: D.Receipt) -> Maybe<&2, D.State>:
  match recovery:
    case Resume{state, witness, _}:
      acknowledged(D.acknowledge(state, receipt, witness))
    case _: None{}
