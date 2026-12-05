import Base
import ./SupervisorWire.bend as SW
import ./SupervisorRoleLaunch.bend as SR
import ./SupervisorProvision.bend as SP
import ./SupervisorOwnerTests.bend as OT
import ./LinuxJointOwnerTests.bend as JO
import ./LinuxHost.bend as LH
import ./LinuxHostTests.bend as LT
import ../../../HostPrimitives.bend as P
import ../../../HostWire.bend as HW
import ../../../Transfer.bend as T
import ../../../IssuanceTests.bend as IT
import ../../../contrib/rclone/bend/Wire.bend as Wire
import ../../../Test.bend as Test

# LINUXSUP1 framing over the synthetic joint owner's running stage (clock 110,
# worker 1 grant expiring at 120, approval 5 issued by principal 101) and the
# synthetic role map 1 -> 101, 2 -> 102. Expected replies are exact strings.

def wire_state(state: LH.State) -> SW.State:
  SW.provisioned(OT.owner_of(state), OT.authority())

def wire(+s: JO.Stages) -> SW.State:
  wire_state(JO.stage_running(s))

def replies(frames: List<&2, String>, state: SW.State) -> String:
  match frames:
    case []:
      ""
    case frame <> rest:
      +stepped = SW.dispatch(state, frame)
      SW.reply(stepped) ++ replies(rest, SW.next(stepped))

def run(state: SW.State, frames: List<&2, String>) -> String:
  replies(frames, state)

def frame(op: String, verdict: String, role: String, clock: String, now: String, argument: String) -> String:
  String.join(["LINUXSUP1", op, verdict, role, clock, now, argument], "\t")

def revoke5() -> String:
  "01000000010000000100000005000000"

def from_role(role: String, now: String, argument: String) -> String:
  frame("CONTROL", "0", role, "0", now, argument)

def drain() -> String:
  frame("DRAIN", "0", "0", "0", "0", "-")

def line(sequence: String, outcome: String, contain: String, effects: String) -> String:
  String.join(["LINUXSUP1", sequence, outcome, contain, effects], "\t") ++ "\n"

def issuer_sequence(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("2", "112", revoke5()), from_role("1", "113", revoke5()), drain(), drain()]),
    line("1", "REVOKE_REFUSED", "0", "-") ++ line("2", "REVOKE_APPLIED", "1", "-") ++
    line("3", "DRAIN_STEP", "1", "S1") ++ line("4", "DRAIN_COMPLETE", "1", "-"))

def denials(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [frame("CONTROL", "1", "0", "0", "111", revoke5()),
      frame("CONTROL", "9", "1", "0", "112", revoke5()), from_role("1", "113", "010203"),
      from_role("1", "114", ""), from_role("3", "115", revoke5())]),
    line("1", "CHANNEL_DENIED", "0", "-") ++ line("2", "CHANNEL_DENIED", "0", "-") ++
    line("3", "CONTROL_UNDECODED", "0", "-") ++ line("4", "CONTROL_UNDECODED", "0", "-") ++
    line("5", "CHANNEL_DENIED", "0", "-"))

# Each multi-step check is split into one-case helpers to stay within the
# native backend's continuation arity limit (247).
def faulted_kinds(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [frame("CONTROL", "0", "2", "1", "0", revoke5()), frame("CONTROL", "0", "1", "2", "0", revoke5())]),
    line("1", "CONTAINED", "1", "-") ++ line("2", "REVOKE_APPLIED", "1", "-"))

def expired_kind(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("2", "125", revoke5())]), line("1", "CONTAINED", "1", "-"))

def regressing_kind(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("2", "115", revoke5()), from_role("2", "112", revoke5())]),
    line("1", "REVOKE_REFUSED", "0", "-") ++ line("2", "CONTAINED", "1", "-"))

def clock_kinds(+s: JO.Stages) -> Bool:
  faulted_kinds(s) && expired_kind(s) && regressing_kind(s)

def stops(+s: JO.Stages, bad: String) -> Bool:
  String.eq(run(wire(s), [bad, drain()]), line("1", "ERROR", "1", "-") ++ line("2", "STOPPED", "1", "-"))

def framing_errors_stop(+s: JO.Stages) -> Bool:
  stops(s, String.join(["LINUXSUP2", "DRAIN", "0", "0", "0", "0", "-"], "\t")) &&
  stops(s, from_role("1", "0113", revoke5())) &&
  stops(s, String.join(["LINUXSUP1", "DRAIN", "0", "0", "0", "-"], "\t")) &&
  stops(s, drain() ++ "\t-") &&
  stops(s, frame("REVOKE", "0", "1", "0", "113", revoke5())) &&
  stops(s, from_role("1", "113", "0A000000")) &&
  stops(s, from_role("1", "113", "010")) &&
  stops(s, frame("DRAIN", "0", "0", "0", "1", "-")) &&
  stops(s, frame("FRAME", "1", "0", "0", "113", "00")) &&
  stops(s, frame("CONTROL", "0", "1", "1", "5", revoke5())) &&
  stops(s, frame("CONTROL", "0", "1", "4", "0", revoke5())) &&
  stops(s, from_role("1", "4294967296", revoke5()))

# The bound is checked at a small maximum so no check builds a 4 KiB string
# (that stalled the Genode corpus run); the frame maximum itself is pinned.
def payload_bound() -> Bool:
  U32.is_eq(SW.max_payload(), 4096) &&
  Maybe.is_some(&2, +List<U32>, SW.bounded_payload("0a0b0c0d", 4)) &&
  Bool.not(Maybe.is_some(&2, +List<U32>, SW.bounded_payload("0a0b0c0d0e", 4))) &&
  Maybe.is_some(&2, +List<U32>, SW.bounded_payload("", 0))

def frame_then_message(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [frame("FRAME", "0", "0", "0", "112", "00"), from_role("2", "111", revoke5())]),
    line("1", "NOT_FRAMED", "0", "-") ++ line("2", "CONTAINED", "1", "-"))

def message_then_frame(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("1", "112", revoke5()), frame("FRAME", "0", "0", "0", "113", "00")]),
    line("1", "REVOKE_APPLIED", "1", "-") ++ line("2", "SERVED", "1", "-"))

def frames_share_owner(+s: JO.Stages) -> Bool:
  frame_then_message(s) && message_then_frame(s)

def bounded_and_stopped(+s: JO.Stages) -> Bool:
  +owner = OT.owner_of(JO.stage_running(s))
  String.eq(SW.reply(SW.dispatch(SW.State{owner, OT.authority(), 100000, False{}, True{}, SR.none(), SP.no_anchor(), SW.NoDelivery{}, None{}}, drain())),
    line("100001", "EXHAUSTED", "1", "-")) &&
  String.eq(SW.reply(SW.dispatch(SW.State{owner, OT.authority(), 5, True{}, True{}, SR.none(), SP.no_anchor(), SW.NoDelivery{}, None{}}, from_role("1", "113", revoke5()))),
    line("6", "STOPPED", "1", "-"))

def effects_render() -> Bool:
  String.eq(SW.render_effects([P.StopEffects{1n}, P.Reclaim{2n}, P.StopEffects{30n}]), "S1,R2,S30") &&
  String.eq(SW.render_effects([]), "-")

def effects_keep_full_identity() -> Bool:
  String.eq(SW.render_effects([P.DeliverInputs{7n, HW.Ref{60, 3, 19, 42}},
    P.Reconcile{28n, T.CodeId{1, 2, 3, 4, 5, 6, 7, 4294967295}, T.ObjectVersion{30n, 31n}}]),
    "D7:60:3:19:42,C28:1:2:3:4:5:6:7:4294967295:30:31")

def payload_hex(+bytes: +List<U32>) -> String:
  match bytes:
    case []: ""
    case +byte <> +rest:
      SCon{Wire.hex_digit((byte / 16 : U32)),
        SCon{Wire.hex_digit((byte % 16 : U32)), payload_hex(rest)}}

# The wire frame matches the joint-owner fixture's trusted Barrier facts.
def delivery_fact_payload(fact: LH.LinuxFact, +request: +List<U32>) -> String:
  match fact:
    case LH.LinuxFact{subject, token, incarnation, launch, peer, LH.Launched{}, families, controls, []}:
      +tail = {0 <> 0 <> families <> controls <> 0 <>
        U32.from_nat(List.length(&2, U32, request)) <> request : +List<U32>}
      +body = {1 <> U32.from_nat(subject) <> LT.synthetic_words_of_token(token, U32.from_nat(incarnation) <>
        LT.synthetic_words_of_credential(launch, LT.synthetic_words_of_credential(peer, tail))) : +List<U32>}
      payload_hex(LT.synthetic_framed(LH.frame_barrier(), body))
    case _: ""

def delivery_payload(input: HW.Ref) -> String:
  +use = {HW.Use{input, HW.operation_execute(), 4, HW.ClaimedSubject{0}} : HW.Message}
  delivery_fact_payload(JO.fact(), HW.encode_bytes(use))

def delivery_frame(input: HW.Ref) -> String:
  frame("FRAME", "0", "0", "0", "110", delivery_payload(input))

def delivery_ref() -> HW.Ref:
  HW.Ref{60, 1, 1, 1}

def tick(clock: String, now: String) -> String:
  frame("TICK", "0", "0", clock, now, "-")

def tick_worker_expiry(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [tick("0", "119"), tick("0", "120"), drain()]),
    line("1", "CLOCK_CURRENT", "0", "-") ++ line("2", "CONTAINED", "1", "-") ++ line("3", "DRAIN_STEP", "1", "S1"))

def tick_grant_expiry(+s: JO.Stages) -> Bool:
  String.eq(run(wire_state(JO.stage_issued(s)), [tick("0", "120"), tick("0", "124"), tick("0", "125")]),
    line("1", "CLOCK_CURRENT", "0", "-") ++ line("2", "CLOCK_CURRENT", "0", "-") ++ line("3", "CONTAINED", "1", "-"))

def mixed_worker_leases(+s: JO.Stages) -> LH.State:
  +second = LH.JointAction.state(LH.joint_issue(JO.stage_issued(s), 1n, 4, 123n, 110n))
  JO.deliver_slot(JO.deliver_slot(second, 1), 2)

def tick_earlier_worker(+s: JO.Stages) -> Bool:
  String.eq(run(wire_state(mixed_worker_leases(s)), [tick("0", "119"), tick("0", "120"), drain(), drain()]),
    line("1", "CLOCK_CURRENT", "0", "-") ++ line("2", "CONTAINED", "1", "-") ++
    line("3", "DRAIN_STEP", "1", "S2") ++ line("4", "DRAIN_STEP", "1", "S1"))

def control_at_worker_expiry(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("2", "119", revoke5()), from_role("2", "120", revoke5())]),
    line("1", "REVOKE_REFUSED", "0", "-") ++ line("2", "CONTAINED", "1", "-"))

def tick_regression(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [tick("0", "115"), from_role("2", "114", revoke5())]),
    line("1", "CLOCK_CURRENT", "0", "-") ++ line("2", "CONTAINED", "1", "-"))

def tick_fault(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [tick("1", "0"), tick("0", "112")]),
    line("1", "CONTAINED", "1", "-") ++ line("2", "CONTAINED", "1", "-"))

def tick_invalid(+s: JO.Stages) -> Bool:
  stops(s, frame("TICK", "1", "0", "0", "112", "-")) && stops(s, frame("TICK", "0", "0", "0", "112", "00"))

def lost_session_drains(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [frame("SESSION_LOST", "0", "0", "0", "0", "-"), drain(), drain()]),
    line("1", "SERVED", "1", "-") ++ line("2", "DRAIN_STEP", "1", "S1") ++ line("3", "DRAIN_COMPLETE", "1", "-"))

# Keep each full dispatch in its own helper to bound native continuation arity.
def lost_session_payload_denied(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("1", "111", "53455353494f4e5f4c4f5354")]), line("1", "CONTROL_UNDECODED", "0", "-"))

def lost_session_role_refused(+s: JO.Stages) -> Bool:
  stops(s, frame("SESSION_LOST", "0", "1", "0", "0", "-"))

def lost_session_clock_refused(+s: JO.Stages) -> Bool:
  stops(s, frame("SESSION_LOST", "0", "0", "0", "1", "-"))

def lost_session_is_private(+s: JO.Stages) -> Bool:
  lost_session_payload_denied(s) && lost_session_role_refused(s) && lost_session_clock_refused(s)

def pinned_wire_for(state: LH.State, input: Maybe<&2, SP.InputPin>) -> SW.State:
  SW.State{OT.owner_of(state), OT.authority(), 0, False{}, True{},
    SR.provisioned(SR.WorkerProgram{SR.Digest{1, 2, 3, 4, 5, 6, 7, 8}, SR.NoPrograms{}}),
    SP.no_anchor(), SW.NoDelivery{}, input}

def fixture_input_pin(service: Maybe<&2, SP.WorkerService>) -> Maybe<&2, SP.InputPin>:
  Some{SP.InputPin{T.Plan.sources(IT.plan_two()), SR.Digest{11, 12, 13, 14, 15, 16, 17, 18}, service}}

def fixture_service() -> SP.WorkerService:
  SP.WorkerService{201, 1001, 1001}

def pinned_wire(state: LH.State) -> SW.State:
  pinned_wire_for(state, fixture_input_pin(Some{fixture_service()}))

def worker_wire(s: JO.Stages) -> SW.State:
  pinned_wire(JO.stage_running(s))

def worker_digest() -> String:
  "0100000002000000030000000400000005000000060000000700000008000000"

def worker_start(id: String, now: String) -> String:
  frame("WORKER", id, "0", "0", now, worker_digest())

def handoff(now: String, binding: String) -> String:
  frame("DELIVER", "1", "0", "0", now, binding)

def handoff_ref() -> String:
  "010000003c000000010000000100000001000000"

def fixture_ids() -> String:
  "e9030000e9030000"

def input_worker_start(ids: String) -> String:
  frame("INPUT_WORKER", "1", "0", "0", "111", ids ++ worker_digest())

def delivery_preserves_exact_ref(s: JO.Stages) -> Bool:
  +barrier = delivery_frame(delivery_ref())
  +deliver = handoff("111", handoff_ref())
  String.eq(run(pinned_wire(JO.stage_issued(s)), [barrier, barrier, input_worker_start(fixture_ids()), deliver, deliver]),
    line("1", "SERVED", "0", "-") ++ line("2", "SERVED", "0", "-") ++
    line("3", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++ line("4", "INPUT_DELIVERY", "0", "D1:60:1:1:1:11:12:13:14:15:16:17:18") ++
    line("5", "DELIVERY_REFUSED", "0", "-"))

def delivery_waits_for_worker(s: JO.Stages) -> Bool:
  String.eq(run(pinned_wire(JO.stage_issued(s)), [delivery_frame(delivery_ref()), handoff("111", handoff_ref())]),
    line("1", "SERVED", "0", "-") ++ line("2", "DELIVERY_REFUSED", "0", "-"))

def delivery_needs_barrier(s: JO.Stages) -> Bool:
  String.eq(run(worker_wire(s), [input_worker_start(fixture_ids()), handoff("111", handoff_ref())]),
    line("1", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++ line("2", "DELIVERY_REFUSED", "0", "-"))

def exec_only_does_not_arm(s: JO.Stages) -> Bool:
  String.eq(run(pinned_wire(JO.stage_issued(s)), [delivery_frame(delivery_ref()),
    worker_start("1", "111"), handoff("111", handoff_ref())]),
    line("1", "SERVED", "0", "-") ++ line("2", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++
    line("3", "DELIVERY_REFUSED", "0", "-"))

def input_service_refused(s: JO.Stages, pin: Maybe<&2, SP.InputPin>, ids: String) -> Bool:
  String.eq(run(pinned_wire_for(JO.stage_issued(s), pin),
    [delivery_frame(delivery_ref()), input_worker_start(ids), drain()]),
    line("1", "SERVED", "0", "-") ++ line("2", "CONTAINED", "1", "-") ++ line("3", "DRAIN_STEP", "1", "S1"))

def input_service_needs_pin(+s: JO.Stages) -> Bool:
  input_service_refused(s, None{}, fixture_ids()) &&
  input_service_refused(s, fixture_input_pin(None{}), fixture_ids())

def input_service_checks_ids(+s: JO.Stages) -> Bool:
  input_service_refused(s, fixture_input_pin(Some{fixture_service()}), "ea030000e9030000") &&
  input_service_refused(s, fixture_input_pin(Some{fixture_service()}), "e9030000ea030000")

def input_service_checks_subject(s: JO.Stages) -> Bool:
  input_service_refused(s, fixture_input_pin(Some{SP.WorkerService{202, 1001, 1001}}), fixture_ids())

def delivery_refuses_wrong_binding(s: JO.Stages) -> Bool:
  String.eq(run(pinned_wire(JO.stage_issued(s)), [delivery_frame(delivery_ref()), input_worker_start(fixture_ids()),
      handoff("111", "010000003c000000010000000100000002000000"),
      handoff("111", "020000003c000000010000000100000001000000"), handoff("111", handoff_ref())]),
    line("1", "SERVED", "0", "-") ++ line("2", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++
    line("3", "DELIVERY_REFUSED", "0", "-") ++ line("4", "DELIVERY_REFUSED", "0", "-") ++
    line("5", "INPUT_DELIVERY", "0", "D1:60:1:1:1:11:12:13:14:15:16:17:18"))

def delivery_refuses_pin(s: JO.Stages, pin: Maybe<&2, SP.InputPin>) -> Bool:
  String.eq(run(pinned_wire_for(JO.stage_issued(s), pin),
    [delivery_frame(delivery_ref()), input_worker_start(fixture_ids()), handoff("111", handoff_ref())]),
    line("1", "SERVED", "0", "-") ++ line("2", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++
    line("3", "DELIVERY_REFUSED", "0", "-"))

def delivery_refuses_swapped_manifest(s: JO.Stages) -> Bool:
  delivery_refuses_pin(s, Some{SP.InputPin{
    T.OCons{T.ObjectVersion{11n, 4n}, T.OCons{T.ObjectVersion{10n, 4n}, T.OEnd{}}},
    SR.Digest{11, 12, 13, 14, 15, 16, 17, 18}, Some{fixture_service()}}})

def delivery_refuses_other_generation(s: JO.Stages) -> Bool:
  String.eq(run(pinned_wire(JO.stage_issued(s)), [delivery_frame(HW.Ref{60, 1, 1, 2}), input_worker_start(fixture_ids())]),
    line("1", "SERVED", "0", "-") ++ line("2", "CONTAINED", "1", "-"))

def delivery_expires(s: JO.Stages) -> Bool:
  String.eq(run(pinned_wire(JO.stage_issued(s)),
    [delivery_frame(delivery_ref()), input_worker_start(fixture_ids()), handoff("120", handoff_ref()), drain()]),
    line("1", "SERVED", "0", "-") ++ line("2", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++
    line("3", "CONTAINED", "1", "-") ++ line("4", "DRAIN_STEP", "1", "S1"))

def delivery_revoked(s: JO.Stages) -> Bool:
  String.eq(run(pinned_wire(JO.stage_issued(s)),
    [delivery_frame(delivery_ref()), input_worker_start(fixture_ids()), from_role("1", "112", revoke5()), handoff("112", handoff_ref())]),
    line("1", "SERVED", "0", "-") ++ line("2", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++
    line("3", "REVOKE_APPLIED", "1", "-") ++ line("4", "CONTAINED", "1", "-"))

def worker_start_checks_registration(+s: JO.Stages) -> Bool:
  String.eq(run(worker_wire(s), [worker_start("1", "111"), worker_start("2", "112"), drain()]),
    line("1", "WORKER_ADMITTED", "0", "A1:1:60:1:1:1") ++ line("2", "CONTAINED", "1", "-") ++ line("3", "DRAIN_STEP", "1", "S1"))

def worker_start_checks_expiry(+s: JO.Stages) -> Bool:
  String.eq(run(worker_wire(s), [worker_start("1", "120"), drain()]),
    line("1", "CONTAINED", "1", "-") ++ line("2", "DRAIN_STEP", "1", "S1"))

def worker_start_requires_pin(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [worker_start("1", "111"), drain()]),
    line("1", "CONTAINED", "1", "-") ++ line("2", "DRAIN_STEP", "1", "S1"))

def worker_start_matches_pin(+s: JO.Stages) -> Bool:
  different : String = "0100000002000000030000000400000005000000060000000700000009000000"
  String.eq(run(worker_wire(s), [frame("WORKER", "1", "0", "0", "111", different), drain()]),
    line("1", "CONTAINED", "1", "-") ++ line("2", "DRAIN_STEP", "1", "S1"))

def worker_start_payload_denied(+s: JO.Stages) -> Bool:
  String.eq(run(wire(s), [from_role("1", "111", "574f524b4552")]), line("1", "CONTROL_UNDECODED", "0", "-"))

def worker_start_role_refused(+s: JO.Stages) -> Bool:
  stops(s, frame("WORKER", "1", "1", "0", "111", "-"))

def worker_start_argument_refused(+s: JO.Stages) -> Bool:
  stops(s, frame("WORKER", "1", "0", "0", "111", "00"))

def worker_start_is_private(+s: JO.Stages) -> Bool:
  worker_start_payload_denied(s) && worker_start_role_refused(s) && worker_start_argument_refused(s)

def seal_frame(now: String, binding: String) -> String:
  frame("SEAL_RESULT", "1", "0", "0", now, binding ++ worker_digest())

def delivered_wire(s: JO.Stages) -> SW.State:
  +barrier = {SW.dispatch(pinned_wire(JO.stage_issued(s)), delivery_frame(delivery_ref())) : SW.Step}
  +start = {SW.dispatch(SW.next(barrier), input_worker_start(fixture_ids())) : SW.Step}
  SW.next(SW.dispatch(SW.next(start), handoff("111", handoff_ref())))

def exact_artifact(found: P.SealLookup) -> Bool:
  match found:
    case P.OneSeal{P.Sealed{worker, object, version, digest}}:
      Nat.is_eq(worker, 1n) && Nat.is_eq(object, 1n) && Nat.is_eq(version, 1n)
        && T.CodeId.equal(digest, T.CodeId{1, 2, 3, 4, 5, 6, 7, 8})
    case _: False{}

def result_matches(+sealed: SW.Step) -> Bool:
  +state = {SW.next(sealed) : SW.State}
  String.eq(SW.reply(sealed), line("4", "RESULT_SEALED", "0", "-"))
    && exact_artifact(P.seal_at(P.seals(LH.portable(SW.owner_state(state))), 1n))
    && String.eq(SW.reply(SW.dispatch(state, seal_frame("112", handoff_ref()))), line("5", "RESULT_REFUSED", "0", "-"))

def result_seal(s: JO.Stages) -> Bool:
  result_matches(SW.dispatch(delivered_wire(s), seal_frame("112", handoff_ref())))

def result_wrong_binding(s: JO.Stages) -> Bool:
  String.eq(run(delivered_wire(s), [
    seal_frame("112", "020000003c000000010000000100000001000000"),
    seal_frame("112", "010000003c000000010000000100000002000000"),
    seal_frame("112", handoff_ref())]),
    line("4", "RESULT_REFUSED", "0", "-") ++ line("5", "RESULT_REFUSED", "0", "-") ++ line("6", "RESULT_SEALED", "0", "-"))

def result_expiry(s: JO.Stages) -> Bool:
  String.eq(run(delivered_wire(s), [seal_frame("120", handoff_ref()), drain()]),
    line("4", "CONTAINED", "1", "-") ++ line("5", "DRAIN_STEP", "1", "S1"))

def wire_checks(+s: JO.Stages) -> IO(Unit):
  do IO<Unit>:
    Test.check(issuer_sequence(s), "SupervisorWire refused, applied and drained revoke replies in sequence")
    Test.check(denials(s), "SupervisorWire unattributed senders and malformed payloads deny without containment")
    Test.check(clock_kinds(s), "SupervisorWire faulted, expired and regressing samples contain")
    Test.check(framing_errors_stop(s), "SupervisorWire malformed frames reply ERROR and stop the interpreter")
    Test.check(payload_bound(), "SupervisorWire bounds frame payloads at 4096 bytes")
    Test.check(frames_share_owner(s), "SupervisorWire monitor frames and control messages share one owner and watermark")
    Test.check(bounded_and_stopped(s), "SupervisorWire exhausted and stopped interpreters require containment")
    Test.check(effects_render(), "SupervisorWire renders effects in order")
    Test.check(effects_keep_full_identity(), "SupervisorWire retains full input and recovery effect identities")
    Test.check(delivery_preserves_exact_ref(s), "SupervisorWire holds the Barrier effect until matching handoff and emits it once across replay")
    Test.check(delivery_refuses_other_generation(s), "SupervisorWire Barrier for another input generation returns no effect")
    Test.check(delivery_waits_for_worker(s), "SupervisorWire refuses delivery before worker admission")
    Test.check(delivery_needs_barrier(s), "SupervisorWire worker admission cannot create a delivery effect")
    Test.check(delivery_refuses_wrong_binding(s), "SupervisorWire refuses a handoff for another session or input generation")
    Test.check(input_service_needs_pin(s), "SupervisorWire requires the signed input worker binding")
    Test.check(input_service_checks_ids(s), "SupervisorWire checks the observed UID and GID against the signed binding")
    Test.check(input_service_checks_subject(s), "SupervisorWire checks the signed service against the retained session subject")
    Test.check(exec_only_does_not_arm(s), "SupervisorWire exec-only admission cannot arm a pending input delivery")
    Test.check(delivery_refuses_swapped_manifest(s), "SupervisorWire requires the signed manifest in authorized source order")
    Test.check(delivery_expires(s), "SupervisorWire rechecks expiry at handoff and preserves drain")
    Test.check(delivery_revoked(s), "SupervisorWire revocation discards delivery before handoff")
    Test.check(tick_worker_expiry(s), "SupervisorWire clock tick contains at the running worker lease boundary")
    Test.check(tick_grant_expiry(s), "SupervisorWire clock tick checks joint grant expiry without running workers")
    Test.check(tick_earlier_worker(s), "SupervisorWire checks an older worker lease when the newest remains live")
    Test.check(control_at_worker_expiry(s), "SupervisorWire control checks the same running worker lease")
    Test.check(tick_regression(s), "SupervisorWire clock tick advances the shared watermark")
    Test.check(tick_fault(s), "SupervisorWire unavailable clock tick contains without later recovery")
    Test.check(tick_invalid(s), "SupervisorWire clock tick refuses channel identity and payload")
    Test.check(lost_session_drains(s), "SupervisorWire trusted session loss contains and preserves exact drain effects")
    Test.check(lost_session_is_private(s), "SupervisorWire session loss rejects bad framing and cannot come from a channel payload")
    Test.check(worker_start_checks_registration(s), "SupervisorWire returns the running worker's exact session and input and preserves drain on mismatch")
    Test.check(worker_start_checks_expiry(s), "SupervisorWire refuses worker activation at the grant boundary")
    Test.check(worker_start_requires_pin(s), "SupervisorWire contains a worker launch without a provisioned image pin")
    Test.check(worker_start_matches_pin(s), "SupervisorWire contains when the measured worker image differs from the pin")
    Test.check(worker_start_is_private(s), "SupervisorWire worker activation rejects channel claims and extra fields")
    Test.check(result_seal(s), "SupervisorWire records the exact result digest once with no effect")
    Test.check(result_wrong_binding(s), "SupervisorWire refuses result registration on another session or generation")
    Test.check(result_expiry(s), "SupervisorWire denies result registration after expiry and preserves drain")
    IO.print("SupervisorWire: 36 checks passed")

def main() -> IO(Unit):
  wire_checks(JO.owner_stages())
