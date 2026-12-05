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

def acknowledged(step: D.Step) -> Maybe<&2, D.State>:
  match step:
    case D.Step{state, [D.RememberAcknowledgement{_, _}], None{}}: Some{state}
    case _: None{}

def acknowledge(recovery: Recovery, receipt: D.Receipt) -> Maybe<&2, D.State>:
  match recovery:
    case Resume{state, witness, _}:
      acknowledged(D.acknowledge(state, receipt, witness))
    case _: None{}
