import Base
import ./PublicationWitnessAuthority.bend as WA
import ./PublicationWitnessTests.bend as WT
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./PublicationRecordCodecTests.bend as CT
import ./DurablePublication.bend as DP
import ./DurablePublicationTests.bend as DT
import ./Transfer.bend as T
import ./Test.bend as Test

def initial() -> WA.State:
  WA.State{WT.store(), DT.head()}

def current() -> WA.State:
  WA.State{WT.store(), WT.expected_head()}

def matches(loaded: Maybe<&2, WA.State>, head: R.Head) -> Bool:
  match loaded:
    case Some{WA.State{store, found}}:
      T.CodeId.equal(store, WT.store()) && R.Head.equal(found, head)
    case _: False{}

def loaded_initial(encoded: Maybe<&2, +List<U32>>) -> Bool:
  match encoded:
    case Some{+bytes}:
      matches(WA.load(WT.store(), bytes), DT.head())
        && Bool.not(Maybe.is_some(&2, WA.State, WA.load(WT.challenge(), bytes)))
    case None{}: False{}

def persisted() -> Bool:
  loaded_initial(WA.encode_state(initial()))

def writes(request: WA.Advance) -> Bool:
  match request:
    case WA.Install{bytes}: matches(WA.load(WT.store(), bytes), WT.expected_head())
    case _: False{}

def unchanged(request: WA.Advance) -> Bool:
  match request:
    case WA.AlreadyCurrent{}: True{}
    case _: False{}

def refused(request: WA.Advance) -> Bool:
  match request:
    case WA.Refused{}: True{}
    case _: False{}

def candidate(encoded: Maybe<&2, +List<U32>>) -> Bool:
  match encoded:
    case Some{+bytes}:
      writes(WA.advance(initial(), bytes)) && unchanged(WA.advance(current(), bytes))
    case _: False{}

def exact_advance(record: CT.RecordBox) -> Bool:
  candidate(CT.encode_box(record))

def rejects_changed(encoded: Maybe<&2, +List<U32>>) -> Bool:
  match encoded:
    case Some{bytes}: refused(WA.advance(current(), bytes))
    case _: False{}

def changed_retry(record: CT.RecordBox) -> Bool:
  rejects_changed(CT.encode_box(CT.alter_box(record, DT.SpentReceipts{})))

def challenge_bytes(encoded: Maybe<&2, +List<U32>>) -> +List<U32>:
  match encoded:
    case Some{bytes}: bytes
    case None{}: []

def signing_head(signing: WA.Signing) -> Bool:
  match signing:
    case WA.Signing{body, _}:
      matches(WA.opened_head(WA.parse_head(body), WT.store()), WT.expected_head())
    case _: False{}

def observes_current() -> Bool:
  signing_head(WA.observe(current(), challenge_bytes(C.bytes_of(C.write_code_id(WT.challenge(), C.Written{[], 8n})))))

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(persisted(), "Witness authority retains the exact store identity and head")
    Test.check(CT.on_record(exact_advance), "Witness authority advances to the canonical digest and recognizes an exact retry")
    Test.check(CT.on_record(changed_retry), "Witness authority refuses a competing record after the head advances")
    Test.check(refused(WA.advance(initial(), [0])), "Witness authority refuses malformed publication records")
    Test.check(observes_current(), "Witness authority prepares a reply for its retained head")
