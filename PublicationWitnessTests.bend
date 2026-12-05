import Base
import ./PublicationWitness.bend as PW
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./DurablePublication.bend as DP
import ./DurablePublicationTests.bend as DT
import ./PublicationRecordCodecTests.bend as CT
import ./Transfer.bend as T
import ./lib/Ed25519Tests.bend as E
import ./Test.bend as Test

def store() -> T.CodeId:
  T.CodeId{1, 2, 3, 4, 5, 6, 7, 8}

def challenge() -> T.CodeId:
  T.CodeId{9, 10, 11, 12, 13, 14, 15, 16}

def expected_head() -> R.Head:
  R.Head{7n, 41n, T.CodeId{270846406, 2547854624, 497651277, 2472617792,
    1059263224, 1035248680, 1577377733, 3122997011}}

# Node's crypto signed WRITWIT1, store, challenge and this head using the
# public RFC 8032 TEST 1 key pair. The head digest covers DT.begin()'s
# canonical record, including the prior head and complete release metadata.
def response() -> +List<U32>:
  [7, 0, 0, 0, 0, 0, 0, 0, 41, 0, 0, 0, 0, 0, 0, 0,
    198, 201, 36, 16, 32, 45, 221, 151, 77, 142, 169, 29, 64, 39, 97, 147,
    248, 18, 35, 63, 40, 164, 180, 61, 197, 223, 4, 94, 19, 39, 37, 186,
    249, 123, 126, 96, 155, 250, 102, 84, 178, 75, 223, 28, 45, 121, 27, 154,
    73, 17, 118, 95, 21, 102, 232, 164, 47, 82, 117, 205, 97, 64, 194, 219,
    161, 103, 72, 176, 87, 64, 166, 244, 239, 23, 107, 165, 232, 172, 46, 86,
    22, 189, 130, 246, 144, 209, 210, 185, 221, 46, 32, 146, 46, 210, 204, 12]

def query() -> PW.Request:
  PW.Awaiting{PW.Anchor{E.key1(), store()}, challenge()}

def unavailable(receipt: PW.Receipt) -> Bool:
  match receipt:
    case PW.Receipt{PW.Idle{}, DP.Unavailable{}}: True{}
    case _: False{}

def current(receipt: PW.Receipt) -> Bool:
  match receipt:
    case PW.Receipt{next, DP.Observed{head}}:
      R.Head.equal(head, expected_head()) && unavailable(PW.receive(next, response()))
    case _: False{}

def different_nonce() -> PW.Request:
  PW.Awaiting{PW.Anchor{E.key1(), store()}, T.CodeId{0, 10, 11, 12, 13, 14, 15, 16}}

def different_store() -> PW.Request:
  PW.Awaiting{PW.Anchor{E.key1(), T.CodeId{0, 2, 3, 4, 5, 6, 7, 8}}, challenge()}

def stale_proof_checks() -> Bool:
  unavailable(PW.receive(different_nonce(), response()))
    && unavailable(PW.receive(different_store(), response()))

def malformed_proof_checks() -> Bool:
  unavailable(PW.receive(query(), 0 <> response()))
    && unavailable(PW.receive(query(), [7, 0, 0]))

def no_fact(fact: DP.StoreFact) -> Bool:
  match fact:
    case DP.Unknown{}: True{}
    case _: False{}

def exact_effect(step: DP.Step, record: R.Record) -> Bool:
  match step:
    case DP.Step{_, [DP.Deliver{delivery}], None{}}:
      R.Delivery.equal(delivery, R.Record.delivery(record, expected_head()))
    case _: False{}

# Keep wide store facts boxed between the two native checks.
type Observation is Data:
  Empty{}
  Observation{fact: DP.StoreFact, witness: DP.Witness, rest: Observation}

def confirms(observation: Observation, pending: DP.State, record: CT.RecordBox) -> Bool:
  match observation record:
    case Observation{fact, witness, Empty{}} CT.RecordBox{expected, CT.Empty{}}:
      exact_effect(DP.resolve(pending, fact, witness), expected)
    case _ _: False{}

def restores(observation: Observation) -> Bool:
  match observation:
    case Observation{fact, witness, Empty{}}:
      Bool.not(DT.no_restore(DP.restore(DT.fresh_host(), fact, witness)))
    case _: False{}

def accepted(+observation: Observation, pending: DP.State, record: CT.RecordBox) -> Bool:
  confirms(observation, pending, record) && restores(observation)

def stored(receipt: PW.StoreReceipt, pending: DP.State, record: CT.RecordBox) -> Bool:
  match receipt:
    case PW.StoreReceipt{PW.Idle{}, witness, fact}:
      accepted(Observation{fact, witness, Empty{}}, pending, record)
    case _: False{}

def restore_bytes(encoded: Maybe<&2, +List<U32>>, pending: DP.State, record: CT.RecordBox) -> Bool:
  match encoded:
    case Some{bytes}: stored(PW.receive_store(query(), response(), bytes), pending, record)
    case None{}: False{}

def valid_restore(step: DP.Step) -> Bool:
  match step:
    case DP.Step{state, [DP.Persist{+record}], None{}}:
      restore_bytes(C.encode(record), state, CT.boxed(record))
    case _: False{}

def changed_record(encoded: Maybe<&2, +List<U32>>) -> Bool:
  match encoded:
    case Some{bytes}:
      no_fact(PW.authenticate_store(DP.Observed{expected_head()}, bytes))
    case _: False{}

def refuses_backup(step: DP.Step) -> Bool:
  match step:
    case DP.Step{_, [DP.Persist{record}], None{}}:
      changed_record(C.encode(DT.alter(DT.SpentReceipts{}, record)))
    case _: False{}

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(current(PW.receive(query(), response())), "Publication witness authenticates the current head and consumes its challenge")
    Test.check(stale_proof_checks(), "Publication witness refuses a response for another challenge or store")
    Test.check(malformed_proof_checks(), "Publication witness refuses malformed responses")
    Test.check(valid_restore(DT.begin()), "Publication witness binds record bytes for confirmation and cold restore")
    Test.check(refuses_backup(DT.begin()), "Publication witness treats a substituted replay record as unknown")
