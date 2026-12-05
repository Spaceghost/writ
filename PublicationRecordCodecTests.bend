import Base
import ./PublicationRecord.bend as R
import ./PublicationRecordCodec.bend as C
import ./DurablePublication.bend as DP
import ./DurablePublicationTests.bend as DT
import ./Dlm.bend as D
import ./Ledger.bend as L
import ./Test.bend as Test

# Keep retained fixtures boxed across parsing and comparison on native CPUs.
type RecordBox is Data:
  Empty{}
  RecordBox{record: R.Record, rest: RecordBox}

def boxed(record: R.Record) -> RecordBox:
  RecordBox{record, Empty{}}

def encode_box(box: RecordBox) -> Maybe<&2, +List<U32>>:
  match box:
    case RecordBox{record, Empty{}}: C.encode(record)
    case _: None{}

def equal_box(box: RecordBox, record: R.Record) -> Bool:
  match box:
    case RecordBox{wanted, Empty{}}: R.Record.equal(wanted, record)
    case _: False{}

def same_bytes(a: +List<U32>, b: +List<U32>) -> Bool:
  match a b:
    case Nil{} Nil{}: True{}
    case Con{x, xs} Con{y, ys}: U32.is_eq(x, y) && same_bytes(xs, ys)
    case _ _: False{}

def matches_encoding(encoded: Maybe<&2, +List<U32>>, original: +List<U32>) -> Bool:
  match encoded:
    case Some{bytes}: same_bytes(bytes, original)
    case None{}: False{}

def record_matches(decoded: Maybe<&2, R.Record>, expected: RecordBox, original: +List<U32>) -> Bool:
  match decoded:
    case Some{+record}:
      equal_box(expected, record) && matches_encoding(C.encode(record), original)
    case None{}: False{}

def round_trip_bytes(encoded: Maybe<&2, +List<U32>>, expected: RecordBox) -> Bool:
  match encoded:
    case Some{+bytes}: record_matches(C.decode(bytes), expected, bytes)
    case None{}: False{}

def round_trip(+record: RecordBox) -> Bool:
  round_trip_bytes(encode_box(record), record)

def confirm_decoded(decoded: Maybe<&2, R.Record>, pending: DP.State, +original: RecordBox) -> Bool:
  match decoded:
    case Some{+record}: equal_box(original, record) &&
      DT.delivered(DT.confirmed(pending, record), record) && Bool.not(DT.no_restore(DT.cold_restore(record)))
    case None{}: False{}

def confirm_bytes(encoded: Maybe<&2, +List<U32>>, pending: DP.State, record: RecordBox) -> Bool:
  match encoded:
    case Some{bytes}: confirm_decoded(C.decode(bytes), pending, record)
    case None{}: False{}

def changed_encodings(original: Maybe<&2, +List<U32>>, changed: Maybe<&2, +List<U32>>) -> Bool:
  match original changed:
    case Some{a} Some{b}: Bool.not(same_bytes(a, b))
    case _ _: False{}

def alter_box(record: RecordBox, change: DT.Change) -> RecordBox:
  match record:
    case RecordBox{value, Empty{}}: boxed(DT.alter(change, value))
    case _: Empty{}

def check_change(+record: RecordBox, change: DT.Change) -> Bool:
  +changed = {alter_box(record, change) : RecordBox}
  round_trip(changed) && changed_encodings(encode_box(record), encode_box(changed))

def rejected(decoded: Maybe<&2, R.Record>) -> Bool:
  match decoded:
    case None{}: True{}
    case Some{_}: False{}

def tail_cut(bytes: +List<U32>) -> +List<U32>:
  match bytes:
    case []: []
    case [_]: []
    case head <> rest: head <> tail_cut(rest)

def damaged(kind: U32, bytes: +List<U32>) -> +List<U32>:
  match kind bytes:
    case 0 87 <> 80 <> 82 <> 49 <> 1 <> 0 <> 0 <> 0 <> body:
      87 <> 80 <> 82 <> 49 <> 2 <> 0 <> 0 <> 0 <> body
    case 1 87 <> rest:
      256 <> rest
    case 2 _:
      List.append(&2, U32, bytes, [0, 0, 0, 0])
    case 3 _:
      tail_cut(bytes)
    case _ _:
      []

def reject_each(kinds: +List<U32>, +bytes: +List<U32>) -> Bool:
  match kinds:
    case []: True{}
    case kind <> rest:
      next = Bool.pick(Unit -> Bool, rejected(C.decode(damaged(kind, bytes))),
        x => reject_each(rest, bytes), x => False{})
      next(Unit{})

def bad_frames(encoded: Maybe<&2, +List<U32>>) -> Bool:
  match encoded:
    case Some{87 <> 80 <> 82 <> 49 <> 1 <> 0 <> 0 <> 0 <> body}:
      reject_each([0, 1, 2, 3], 87 <> 80 <> 82 <> 49 <> 1 <> 0 <> 0 <> 0 <> body)
    case _: False{}
def nat_equal(parsed: C.Parsed<Nat>, expected: Nat) -> Bool:
  match parsed:
    case C.Got{value, []}: Nat.is_eq(value, expected)
    case _: False{}

def nat_invalid(parsed: C.Parsed<Nat>) -> Bool:
  match parsed:
    case C.Malformed{}: True{}
    case _: False{}

def highest_nat_written(out: C.Output) -> Bool:
  match out:
    case C.Written{[4294967295, 65535], 0n}: True{}
    case _: False{}

def word_boundary() -> Bool:
  +maximum = {Nat.add(Nat.mul(65535n, C.word_base()), 4294967295n) : Nat}
  highest_nat_written(C.write_nat(maximum, C.Written{[], 2n}))
    && nat_equal(C.read_nat([4294967295, 65535]), maximum)
    && nat_invalid(C.read_nat([0, 65536]))

def ids(fuel: Nat) -> L.Ids:
  match fuel:
    case 0n: L.NoIds{}
    case 1n+rest: L.Id{1n, ids(rest)}

def chain(fuel: Nat) -> D.Policy:
  match fuel:
    case 0n: D.Rule{D.Bottom{}, D.Top{}}
    case 1n+rest: D.Join{D.Rule{D.Top{}, D.Bottom{}}, chain(rest)}

def exceeded(result: C.Output) -> Bool:
  match result:
    case C.TooLarge{}: True{}
    case _: False{}

def id_words(fuel: Nat) -> +List<U32>:
  match fuel:
    case 0n: [0]
    case 1n+rest: 1 <> 1 <> 0 <> id_words(rest)

def policy_words(fuel: Nat) -> +List<U32>:
  match fuel:
    case 0n: [0, 0, 1]
    case 1n+rest: 1 <> 0 <> 1 <> 0 <> policy_words(rest)

def malformed(-A: Data, parsed: C.Parsed<A>) -> Bool:
  match parsed:
    case C.Malformed{}: True{}
    case _: False{}

def codec_limits() -> Bool:
  exceeded(C.write_ids(ids(513n), C.Written{[], C.word_limit()}))
    && exceeded(C.write_policy(chain(32n), C.Written{[], C.word_limit()}))
    && malformed(L.Ids, C.read_ids(id_words(513n)))
    && malformed(D.Policy, C.read_policy(policy_words(32n)))

def extracted(step: DP.Step, check: RecordBox -> Bool) -> Bool:
  match step:
    case DP.Step{_, [DP.Persist{record}], None{}}: check(boxed(record))
    case _: False{}

def on_record(check: RecordBox -> Bool) -> Bool:
  extracted(DT.begin(), check)

def confirmation(step: DP.Step) -> Bool:
  match step:
    case DP.Step{state, [DP.Persist{+record}], None{}}:
      confirm_bytes(C.encode(record), state, boxed(record))
    case _: False{}

def origin_checks(+record: RecordBox) -> Bool:
  check_change(record, DT.OriginPayment{}) && check_change(record, DT.OriginCodes{})

def billing_checks(+record: RecordBox) -> Bool:
  check_change(record, DT.SpentReceipts{}) && check_change(record, DT.Balance{}) &&
    check_change(record, DT.HostReplay{})

def audit_checks(+record: RecordBox) -> Bool:
  check_change(record, DT.AuditPolicy{}) && check_change(record, DT.AuditEvent{}) &&
    check_change(record, DT.Label{})

def frame_checks(record: RecordBox) -> Bool:
  bad_frames(encode_box(record))

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(on_record(record => round_trip(record)), "Publication codec preserves the complete prepared record and canonical bytes")
    Test.check(confirmation(DT.begin()), "Publication codec decoded record confirms the original pending decision and supports cold restore")
    Test.check(on_record(record => origin_checks(record)), "Publication codec binds retained origin payment and code restrictions")
    Test.check(on_record(record => billing_checks(record)), "Publication codec binds spent receipts, balances and host replay state")
    Test.check(on_record(record => audit_checks(record)), "Publication codec binds labels and exact audit metadata")
    Test.check(on_record(record => frame_checks(record)), "Publication codec rejects unknown versions, invalid bytes, trailing bytes and truncation")
    Test.check(word_boundary(), "Publication codec uses all 48 Nat bits and refuses excess high bits")
    Test.check(codec_limits(), "Publication codec refuses over-limit record lists and policy depth")
