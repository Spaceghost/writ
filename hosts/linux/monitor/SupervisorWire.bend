import Base
import ./SupervisorOwner.bend as O
import ./SupervisorProvision.bend as SP
import ./SupervisorRoleLaunch.bend as SR
import ./LocalChannel.bend as C
import ./LinuxHost.bend as LH
import ./LinuxJointAuthority.bend as JA
import ../../../HostPrimitives.bend as P
import ../../../HostPublication.bend as H
import ../../../HostWire.bend as HW
import ../../../Transfer.bend as T
import ../../../contrib/rclone/bend/Wire.bend as Wire

# Private-pipe protocol `LINUXSUP1` between the native supervisor driver
# (contrib/native-hosts/linux/supervisor_owner.c) and the one interpreter that
# retains the `SupervisorOwner`. Same shape as WRITFS1: the generated module
# exposes `dispatch(state, frame)`, `next(step)` and `reply(step)`; a
# provisioning module supplies `initial()`.
#
# Provisioning. An interpreter started from `unprovisioned` holds the owner's
# state with no role map and the operator key its provisioning module pins.
# Its first frame must be `PROVISION`; the role map is installed only if
# `SupervisorProvision` accepts the configuration facts, the record's
# signature under that key, and the record, and the record's issuer root is
# the retained issuer's root. No frame carries or changes the key. A refusal
# replies `PROVISION_REFUSED` with containment and stops the interpreter, so
# the profile stays incomplete. Any other first frame, and any later
# `PROVISION`, is `ERROR`: a role map is installed once and never replaced.
#
# Authority direction. The driver only forwards native facts: the receiver's
# verdict number and role word for one datagram, one clock reading, and the
# datagram's bytes. Every decision (attribution, decoding, issuer checks, clock
# ordering, containment, which workers stop) is `SupervisorOwner.step`'s. The
# reply names an outcome, whether whole-instance containment is required, and
# the effect list or the activation receipt for a prepared worker. No frame
# can install an issuer or name a principal, and only the first frame of an
# unprovisioned interpreter can install the role map (see Provisioning).
#
#
# Request: seven TAB-separated ASCII fields, LF excluded, at most 8300 bytes:
#   LINUXSUP1 <op> <verdict> <role> <clock> <now> <argument>
# Numeric fields are canonical U32 decimal. `clock` is the sample kind
# (0 reading `now`, 1 unavailable, 2 ambiguous, 3 overflow); `now` is 0 unless
# the kind is 0. Operations:
#   CONTROL <verdict> <role> <clock> <now> <payload hex>   one channel datagram
#   FRAME   0 0 <clock> <now> <payload hex>                one monitor frame
#   TICK    0 0 <clock> <now> -                          trusted timer sample
#   WORKER  <id> 0 <clock> <now> <digest hex>           prepared worker request
#   INPUT_WORKER <id> 0 <clock> <now> <facts hex>        prepared input worker
#   DELIVER <id> 0 <clock> <now> <binding hex>          input handoff request
#   SEAL_RESULT <id> 0 <clock> <now> <facts hex>      sealed worker result
#   SESSION_LOST 0 0 0 0 -                              trusted lifetime loss
#   DRAIN   0 0 0 0 -                                      supervisor cleanup
#   PROVISION <mode> <links> <owner> <euid> <record hex>   protected bootstrap
#   ROLE    <index> 0 0 0 <program hex>                    may this role program start
# TICK returns CLOCK_CURRENT or CONTAINED with no effect list. It is sent
# by the trusted timer over this private pipe, never decoded from a datagram.
# WORKER carries the sealed image SHA-256 in the same word order as ROLE.
# It returns WORKER_ADMITTED for a current running worker whose image matches
# the signed worker pin, or CONTAINED. Only the trusted supervisor sends this
# request. WORKER_ADMITTED carries the worker binding described below.
# INPUT_WORKER adds two little-endian words (observed UID and GID) before
# the digest. Bend checks the signed service binding and the worker's retained
# session subject. FRAME retains the delivery effect from an admitted
# Barrier. Only INPUT_WORKER makes it eligible for DELIVER after native
# startup confirmation. The request carries the session and the reference's
# host, incarnation, slot and generation in five little-endian words.
# INPUT_DELIVERY returns the retained effect with eight SHA-256 words
# after matching the currently authorized manifest to the signed input pin.
# It consumes the effect. Missing or mismatched bindings return DELIVERY_REFUSED.
# Containment discards the retained effect.
# SEAL_RESULT appends eight SHA-256 words to the five DELIVER binding
# words, all little-endian. The driver reports it after the private result
# pipe reaches EOF and the kernel seals the exact staged file. The owner
# checks current execute authority on that worker, session and reference
# before registering (worker, incarnation, digest) through HostPublication.
# RESULT_SEALED and RESULT_REFUSED carry no effects.
# SESSION_LOST reports SERVED with containment in the joint owner and no
# effects. It takes no clock sample and is never decoded from a datagram.
# For PROVISION the four numeric fields are the configuration file's
# `st_mode`, `st_nlink`, `st_uid` and the supervisor's effective user ID.
# ROLE's argument is twelve little-endian words: the program file's
# `st_mode`, `st_nlink`, `st_uid`, the supervisor's effective user ID and the
# eight digest words of the sealed copy the driver will execute. It replies
# `ROLE_ADMITTED` when the provisioned role map names `index`, no process was
# admitted for it before, the file is protected and the digest is the one the
# record pins (`SupervisorRoleLaunch`), and `ROLE_REFUSED` otherwise; an
# argument of any other shape is `ERROR`; neither requires containment or stops the
# interpreter, and neither takes a clock sample. The driver launches a role
# process only after `ROLE_ADMITTED`.
# Payload hex is lowercase, at most `max_payload()` bytes (the receiver's
# maximum record), and may be empty.
#
# Reply: `LINUXSUP1 <sequence> <outcome> <contain> <detail>` and LF.
# For WORKER_ADMITTED the detail is one activation receipt,
# `A<worker>:<session>:<host>:<incarnation>:<slot>:<generation>`, copied
# from Bend's running worker. The receipt identifies the session and input
# associated with the requested launch. Other replies carry the effect list below.
# `contain` is 1 when the host must contain the whole instance. `effects` is
# `-` or a comma-separated list of `S<worker>` (StopEffects), `R<worker>`
# (Reclaim), `D<worker>:<host>:<incarnation>:<slot>:<generation>`
# (DeliverInputs), or `C<invocation>:<a>:<b>:<c>:<d>:<e>:<f>:<g>:<h>:<object>:<version>`
# (Reconcile). Digest words a through h appear in CodeId field order.
# Numbers are canonical unsigned decimal. Delivery retains the full input
# reference, and reconciliation retains the artifact and destination.
# INPUT_DELIVERY carries a single D record followed by eight colon-separated
# SHA-256 words in big-endian order. The native sender requires them all.
#
# Failure behavior. A malformed or unknown frame is the driver's own fault: it
# replies `ERROR`, requires containment and stops the interpreter; every later
# frame replies `STOPPED` with containment and no effect. The sequence starts
# at 1 and counts every frame. After `max_requests()` frames the next reply is
# `EXHAUSTED`, which also stops; the bridge (supervisor-policy.mjs) refuses
# that frame itself, so through the bridge the transport stops instead.
#
# Gap: the issuer the owner retains is still synthetic. `initial()` lives in a
# provisioning module. The native test modules start with the canary issuer
# and no role map.

type Delivery is Data:
  NoDelivery{}
  WaitingDelivery{worker: Nat, input: HW.Ref}
  ArmedDelivery{worker: Nat, session: Nat, input: HW.Ref}

type State is Data:
  State{owner: O.Owner, authority: P.AdmissionAuthority, sequence: U32, stopped: Bool, ready: Bool,
    launches: SR.Launches, anchor: SP.Anchor, delivery: Delivery, pin: Maybe<&2, SP.InputPin>}

type Request is Data:
  Request{operation: String, verdict: U32, role: U32, clock: U32, now: U32, argument: String}

type Step is Data:
  Step{state: State, outcome: String, contain: Bool, detail: String}

def max_payload() -> U32:
  4096

def max_requests() -> U32:
  100000

# Exported for tests: the interpreter state for an owner whose role map is
# already in place. Constructing it is not authentication.
def provisioned(owner: O.Owner, authority: P.AdmissionAuthority) -> State:
  State{owner, authority, 0, False{}, True{}, SR.none(), SP.no_anchor(), NoDelivery{}, None{}}

# Exported for tests: a provisioned interpreter that can admit role launches
# for `programs`, as PROVISION would install them.
def provisioned_with(owner: O.Owner, authority: P.AdmissionAuthority, programs: SR.Programs) -> State:
  State{owner, authority, 0, False{}, True{}, SR.provisioned(programs), SP.no_anchor(), NoDelivery{}, None{}}

# Public entry point for a provisioning module: an interpreter over `state`
# with no role map, which accepts only `PROVISION` first, and only a record
# signed by the operator key `anchor` the module pins.
def unprovisioned(state: LH.State, authority: P.AdmissionAuthority, anchor: SP.Anchor) -> State:
  State{O.Owner{C.NoRoles{}, state}, authority, 0, False{}, False{}, SR.none(), anchor, NoDelivery{}, None{}}

def next(step: Step) -> State:
  match step:
    case Step{state, _, _, _}: state

def ready(state: State) -> Bool:
  match state:
    case State{_, _, _, _, +ready, _, _, _, _}: ready

def sequence(state: State) -> U32:
  match state:
    case State{_, _, +sequence, _, _, _, _, _, _}: sequence

def contain_digit(contain: Bool) -> String:
  match contain:
    case True{}: "1"
    case False{}: "0"

def reply(step: Step) -> String:
  match step:
    case Step{state, outcome, contain, detail}:
      String.join(["LINUXSUP1", U32.show(sequence(state)), outcome, contain_digit(contain), detail], "\t") ++ "\n"

def stop(state: State) -> State:
  match state:
    case State{owner, authority, sequence, _, ready, bound, anchor, _, pin}:
      State{owner, authority, sequence, True{}, ready, bound, anchor, NoDelivery{}, pin}

def advance(state: State) -> State:
  match state:
    case State{owner, authority, sequence, stopped, ready, bound, anchor, delivery, pin}:
      State{owner, authority, (sequence + 1 : U32), stopped, ready, bound, anchor, delivery, pin}

def stopped(state: State) -> Bool:
  match state:
    case State{_, _, _, +stopped, _, _, _, _, _}: stopped

def failed(state: State, outcome: String) -> Step:
  Step{stop(state), outcome, True{}, "-"}

# --- Parsing ---------------------------------------------------------------------

def frame_next(c: Char, count: U32) -> Maybe<&2, U32>:
  +code = Char.to_u32(c)
  do Maybe<&2, U32>:
    _ : Unit <- Wire.require(U32.is_eq(code, 9) ||
      (U32.is_ge(code, 32) && U32.is_le(code, 126)))
    Wire.count_next(count, 8300)

def frame_scan(line: String, count: Maybe<&2, U32>) -> Bool:
  match line count:
    case _ None{}:
      False{}
    case SNil{} Some{_}:
      True{}
    case SCon{c, rest} Some{count}:
      frame_scan(rest, frame_next(c, count))

def fields(parts: List<&2, String>) -> Maybe<&2, Request>:
  match parts:
    case [version, operation, verdict, role, clock, now, argument]:
      do Maybe<&2, Request>:
        _ : Unit <- Wire.require(String.eq(version, "LINUXSUP1"))
        v : U32 <- Wire.decimal(verdict)
        r : U32 <- Wire.decimal(role)
        c : U32 <- Wire.decimal(clock)
        n : U32 <- Wire.decimal(now)
        return Request{operation, v, r, c, n, argument}
    case _:
      None{}

def parse_checked(line: String, allowed: Bool) -> Maybe<&2, Request>:
  match allowed:
    case False{}:
      None{}
    case True{}:
      do Maybe<&2, Request>:
        parts : List<&2, String> <- Wire.split_fields(line, 6n, "", [])
        fields(parts)

# Public entry point (exported for tests): one request, or None.
def parse(+line: String) -> Maybe<&2, Request>:
  parse_checked(line, frame_scan(line, Some{0}))

def byte_of(hi: U32, lo: U32) -> U32:
  (hi * 16 + lo : U32)

def hex_pairs(s: String) -> Maybe<&2, +List<U32>>:
  match s:
    case SNil{}:
      Some{[]}
    case SCon{a, SCon{b, rest}}:
      do Maybe<&2, +List<U32>>:
        hi : U32 <- Wire.nibble(a)
        lo : U32 <- Wire.nibble(b)
        tail : +List<U32> <- hex_pairs(rest)
        return byte_of(hi, lo) <> tail
    case _:
      None{}

def payload_checked(within: Bool, s: String) -> Maybe<&2, +List<U32>>:
  match within:
    case False{}:
      None{}
    case True{}:
      hex_pairs(s)

# Exported for tests: lowercase hex to bytes, at most `maximum` bytes.
def bounded_payload(+s: String, maximum: U32) -> Maybe<&2, +List<U32>>:
  payload_checked(Bool.or(String.eq(s, ""), Maybe.is_some(&2, U32, Wire.hex_bytes(s, maximum))), s)

# Public entry point (exported for tests): a frame's payload, at most
# `max_payload()` bytes.
def payload(+s: String) -> Maybe<&2, +List<U32>>:
  bounded_payload(s, max_payload())

def reading(+now: U32) -> Maybe<&2, LH.ClockSample>:
  Some{LH.Sample{U32.to_nat(now)}}

def fault_checked(zero: Bool, sample: LH.ClockSample) -> Maybe<&2, LH.ClockSample>:
  match zero:
    case True{}: Some{sample}
    case False{}: None{}

def fault(+now: U32, sample: LH.ClockSample) -> Maybe<&2, LH.ClockSample>:
  fault_checked(U32.is_eq(now, 0), sample)

# Public entry point (exported for tests): the clock sample a frame carries.
def sample(+clock: U32, +now: U32) -> Maybe<&2, LH.ClockSample>:
  match clock:
    case 0: reading(now)
    case 1: fault(now, LH.UnavailableClock{})
    case 2: fault(now, LH.AmbiguousClock{})
    case 3: fault(now, LH.OverflowClock{})
    case _: None{}

# --- Rendering ---------------------------------------------------------------------

def effect_token(effect: P.Effect) -> String:
  match effect:
    case P.StopEffects{worker}: "S" ++ Nat.show(worker)
    case P.Reclaim{worker}: "R" ++ Nat.show(worker)
    case P.DeliverInputs{worker, HW.Ref{host, incarnation, slot, generation}}:
      String.join(["D" ++ Nat.show(worker), U32.show(host), U32.show(incarnation), U32.show(slot),
        U32.show(generation)], ":")
    case P.Reconcile{invocation, T.CodeId{a, b, c, d, e, f, g, h}, T.ObjectVersion{object, version}}:
      String.join(["C" ++ Nat.show(invocation), U32.show(a), U32.show(b), U32.show(c),
        U32.show(d), U32.show(e), U32.show(f), U32.show(g), U32.show(h),
        Nat.show(object), Nat.show(version)], ":")

def effect_tokens(effects: +List<P.Effect>) -> List<&2, String>:
  match effects:
    case []: []
    case effect <> rest: effect_token(effect) <> effect_tokens(rest)

# Public entry point (exported for tests): the reply's effects field.
def render_effects(effects: +List<P.Effect>) -> String:
  match effects:
    case []: "-"
    case +all: String.join(effect_tokens(all), ",")

def handled_name(handled: O.Handled) -> String:
  match handled:
    case O.RevokeApplied{_}: "REVOKE_APPLIED"
    case O.RevokeRefused{_}: "REVOKE_REFUSED"
    case O.ApprovalAccepted{_, _}: "APPROVAL_ACCEPTED"
    case O.ApprovalRefused{_}: "APPROVAL_REFUSED"
    case O.ChannelDenied{_, _}: "CHANNEL_DENIED"
    case O.ControlUndecoded{_, _}: "CONTROL_UNDECODED"
    case O.Contained{_}: "CONTAINED"

def served_name(served: LH.Served) -> String:
  match served:
    case LH.Served{_}: "SERVED"
    case LH.NotFramed{_, _}: "NOT_FRAMED"

def drain_name(drain: LH.JointDrain) -> String:
  match drain:
    case LH.JointDrainStep{_, _}: "DRAIN_STEP"
    case LH.JointDrainComplete{_}: "DRAIN_COMPLETE"
    case LH.JointDrainIncomplete{_}: "DRAIN_INCOMPLETE"

def outcome_name(result: O.OwnerResult) -> String:
  match result:
    case O.Control{handled}: handled_name(handled)
    case O.Monitor{served}: served_name(served)
    case O.Cleanup{drain}: drain_name(drain)
    case O.CheckedClock{O.Current{_, _}}: "CLOCK_CURRENT"
    case O.CheckedClock{O.ClockContained{_}}: "CONTAINED"
    case O.CheckedWorker{_, Some{_}, _}: "WORKER_ADMITTED"
    case O.CheckedWorker{_, None{}, _}: "CONTAINED"

def reply_detail(+result: O.OwnerResult) -> String:
  match result:
    case O.CheckedWorker{_, Some{P.Worker{id, session, HW.Ref{host, incarnation, slot, generation}, _, _, _, _}}, _}:
      String.join(["A" ++ Nat.show(id), Nat.show(session), U32.show(host), U32.show(incarnation),
        U32.show(slot), U32.show(generation)], ":")
    case _: render_effects(O.effects(result))

# --- Dispatch ----------------------------------------------------------------------

def with_delivery(state: State, delivery: Delivery) -> State:
  match state:
    case State{owner, authority, sequence, stopped, ready, bound, anchor, _, pin}:
      State{owner, authority, sequence, stopped, ready, bound, anchor, delivery, pin}

def arming(+delivery: Delivery, result: O.OwnerResult) -> Delivery:
  match delivery result:
    case WaitingDelivery{+worker, +input} O.CheckedWorker{_, Some{P.Worker{id, session, ref, _, _, _, _}}, O.InputService{_}}:
      Bool.pick(Delivery, Nat.is_eq(worker, id) && HW.Ref.equal(input, ref),
        ArmedDelivery{worker, session, input}, delivery)
    case _ _: delivery

def stage_delivery(state: State, result: O.OwnerResult, delivery: Delivery, worker: Nat, input: HW.Ref) -> Step:
  match delivery:
    case NoDelivery{}:
      Step{with_delivery(state, WaitingDelivery{worker, input}), outcome_name(result), False{}, "-"}
    case _: failed(state, "ERROR")

# An admitted Barrier returns exactly one DeliverInputs effect.
def staged(+state: State, +result: O.OwnerResult, +delivery: Delivery, effects: +List<P.Effect>) -> Step:
  match effects:
    case [P.DeliverInputs{worker, input}]:
      stage_delivery(state, result, delivery, worker, input)
    case _:
      Step{with_delivery(state, arming(delivery, result)), outcome_name(result), False{}, reply_detail(result)}

def stepped_current(+state: State, +result: O.OwnerResult, delivery: Delivery, contain: Bool) -> Step:
  match contain:
    case True{}:
      Step{with_delivery(state, NoDelivery{}), outcome_name(result), True{}, reply_detail(result)}
    case False{}:
      staged(state, result, delivery, O.effects(result))

def stepped(state: State, +owned: O.OwnerStep) -> Step:
  match state owned:
    case State{_, authority, sequence, stopped, ready, bound, anchor, +delivery, pin} O.OwnerStep{owner, +result}:
      stepped_current(State{owner, authority, sequence, stopped, ready, bound, anchor, delivery, pin},
        result, delivery, O.requires_containment(result))

def owner_of(+state: State) -> O.Owner:
  match state:
    case State{owner, _, _, _, _, _, _, _, _}: owner

def authority_of(+state: State) -> P.AdmissionAuthority:
  match state:
    case State{_, authority, _, _, _, _, _, _, _}: authority

def apply(+state: State, event: O.OwnerInput, sample: LH.ClockSample) -> Step:
  stepped(state, O.step(owner_of(state), event, sample, authority_of(state)))

def control_read(+state: State, verdict: U32, role: U32, read: Maybe<&2, LH.ClockSample>,
    bytes: Maybe<&2, +List<U32>>) -> Step:
  match read bytes:
    case Some{s} Some{bytes}:
      apply(state, O.ControlMessage{O.fact_of_verdict(U32.to_nat(verdict), U32.to_nat(role)), bytes}, s)
    case _ _:
      failed(state, "ERROR")

def control(+state: State, verdict: U32, role: U32, clock: U32, now: U32, argument: String) -> Step:
  control_read(state, verdict, role, sample(clock, now), payload(argument))

def frame_read(+state: State, read: Maybe<&2, LH.ClockSample>, bytes: Maybe<&2, +List<U32>>) -> Step:
  match read bytes:
    case Some{s} Some{bytes}:
      apply(state, O.MonitorFrame{bytes}, s)
    case _ _:
      failed(state, "ERROR")

def frame(+state: State, clock: U32, now: U32, argument: String) -> Step:
  frame_read(state, sample(clock, now), payload(argument))

def adopted(+state: State, adoption: SP.Adoption) -> Step:
  match state adoption:
    case State{_, authority, sequence, stopped, _, _, anchor, _, _} SP.Adopted{owner, programs, pin}:
      Step{State{owner, authority, sequence, stopped, True{}, SR.provisioned(programs), anchor, NoDelivery{}, pin}, "PROVISIONED", False{}, "-"}
    case _ SP.NotAdopted{_}:
      failed(state, "PROVISION_REFUSED")

def owner_state(+state: State) -> LH.State:
  O.Owner.state(owner_of(state))

def anchor_of(+state: State) -> SP.Anchor:
  match state:
    case State{_, _, _, _, _, _, anchor, _, _}: anchor

def provision_read(+state: State, facts: SP.ConfigFacts, bytes: Maybe<&2, +List<U32>>) -> Step:
  match bytes:
    case Some{+record}: adopted(state, SP.adopt(owner_state(state), SP.install(anchor_of(state), facts, record)))
    case None{}: failed(state, "ERROR")

def provision(+state: State, mode: U32, links: U32, owner: U32, euid: U32, argument: String) -> Step:
  provision_read(state, SP.ConfigFacts{mode, links, owner, euid}, payload(argument))

def role_admitted(+state: State, admission: SR.Admission) -> Step:
  match state admission:
    case State{owner, authority, sequence, stopped, ready, _, anchor, delivery, pin} SR.RoleAdmitted{launches}:
      Step{State{owner, authority, sequence, stopped, ready, launches, anchor, delivery, pin}, "ROLE_ADMITTED", False{}, "-"}
    case _ SR.RoleRefused{_}:
      Step{state, "ROLE_REFUSED", False{}, "-"}

def launches_of(+state: State) -> SR.Launches:
  match state:
    case State{_, _, _, _, _, launches, _, _, _}: launches

def role_facts(+state: State, +index: U32, facts: Maybe<&2, SR.ProgramFacts>) -> Step:
  match facts:
    case Some{+found}:
      role_admitted(state, SR.admit(O.Owner.roles(owner_of(state)), launches_of(state), found, U32.to_nat(index)))
    case None{}:
      failed(state, "ERROR")

def role_packed(+state: State, +index: U32, packed: LH.Packed) -> Step:
  match packed:
    case LH.Packed{words}: role_facts(state, index, SR.facts_of_words(words))
    case LH.Unpacked{_}: failed(state, "ERROR")

def role_read(+state: State, +index: U32, bytes: Maybe<&2, +List<U32>>) -> Step:
  match bytes:
    case Some{+found}: role_packed(state, index, LH.pack(found))
    case None{}: failed(state, "ERROR")

# Whether the driver may start the program it described for role `index`
# (SupervisorRoleLaunch).
def role(+state: State, +index: U32, argument: String) -> Step:
  role_read(state, index, payload(argument))

# Before provisioning only PROVISION is accepted.
def first(+state: State, request: Request) -> Step:
  match request:
    case Request{"PROVISION", mode, links, owner, euid, argument}:
      provision(state, mode, links, owner, euid, argument)
    case _:
      failed(state, "ERROR")

def tick(+state: State, read: Maybe<&2, LH.ClockSample>) -> Step:
  match read:
    case Some{reading}: apply(state, O.ClockTick{}, reading)
    case None{}: failed(state, "ERROR")

def worker_digest(+state: State, id: U32, read: Maybe<&2, LH.ClockSample>, digest: Maybe<&2, SR.Digest>) -> Step:
  match read digest:
    case Some{reading} Some{measured}:
      apply(state, O.WorkerStart{U32.to_nat(id), SR.worker_matches(launches_of(state), measured), O.ExecOnly{}}, reading)
    case _ _: failed(state, "ERROR")

def worker_packed(+state: State, id: U32, read: Maybe<&2, LH.ClockSample>, packed: LH.Packed) -> Step:
  match packed:
    case LH.Packed{words}: worker_digest(state, id, read, SR.digest_of_words(words))
    case LH.Unpacked{_}: failed(state, "ERROR")

def worker(+state: State, id: U32, read: Maybe<&2, LH.ClockSample>, bytes: Maybe<&2, +List<U32>>) -> Step:
  match bytes:
    case Some{+found}: worker_packed(state, id, read, LH.pack(found))
    case None{}: failed(state, "ERROR")

def with_owner_state(state: State, current: LH.State) -> State:
  match state:
    case State{O.Owner{roles, _}, authority, sequence, stopped, ready, bound, anchor, delivery, pin}:
      State{O.Owner{roles, current}, authority, sequence, stopped, ready, bound, anchor, delivery, pin}

def delivery_matches(state: State, worker: Nat, session: Nat, input: HW.Ref) -> Bool:
  match state:
    case State{_, _, _, _, _, _, _, ArmedDelivery{id, bound, ref}, _}:
      Nat.is_eq(id, worker) && Nat.is_eq(bound, session) && HW.Ref.equal(ref, input)
    case _: False{}

def delivery_contained(state: State, current: LH.State) -> Step:
  Step{with_delivery(with_owner_state(state, current), NoDelivery{}), "CONTAINED", True{}, "-"}

def delivery_refused(state: State, current: LH.State) -> Step:
  Step{with_owner_state(state, current), "DELIVERY_REFUSED", False{}, "-"}

def input_pin(state: State) -> Maybe<&2, SP.InputPin>:
  match state:
    case State{_, _, _, _, _, _, _, _, pin}: pin

def input_worker_measurement(+state: State, +worker: U32, +uid: U32, +gid: U32, +sample: LH.ClockSample,
    digest: Maybe<&2, SR.Digest>, pin: Maybe<&2, SP.InputPin>) -> Step:
  match digest pin:
    case Some{measured} Some{SP.InputPin{_, _, Some{SP.WorkerService{subject, expected_uid, expected_gid}}}}:
      apply(state, O.WorkerStart{U32.to_nat(worker),
        U32.is_eq(uid, expected_uid) && U32.is_eq(gid, expected_gid) && SR.worker_matches(launches_of(state), measured),
        O.InputService{U32.to_nat(subject)}}, sample)
    case Some{_} _:
      apply(state, O.WorkerStart{U32.to_nat(worker), False{}, O.ExecOnly{}}, sample)
    case None{} _:
      failed(state, "ERROR")

def input_worker_packed(+state: State, worker: U32, clock: Maybe<&2, LH.ClockSample>, packed: LH.Packed) -> Step:
  match clock packed:
    case Some{sample} LH.Packed{uid <> gid <> words}:
      input_worker_measurement(state, worker, uid, gid, sample, SR.digest_of_words(words), input_pin(state))
    case _ _: failed(state, "ERROR")

def input_worker(+state: State, worker: U32, clock: Maybe<&2, LH.ClockSample>, bytes: Maybe<&2, +List<U32>>) -> Step:
  match bytes:
    case Some{found}: input_worker_packed(state, worker, clock, LH.pack(found))
    case None{}: failed(state, "ERROR")

def digest_text(digest: SR.Digest) -> String:
  match digest:
    case SR.Digest{a, b, c, d, e, f, g, h}:
      String.join([U32.show(a), U32.show(b), U32.show(c), U32.show(d), U32.show(e), U32.show(f), U32.show(g), U32.show(h)], ":")

def delivery_pinned(+state: State, +current: LH.State, worker: Nat, input: HW.Ref,
    sources: Maybe<&2, T.Objects>, pin: Maybe<&2, SP.InputPin>) -> Step:
  match sources pin:
    case None{} _: delivery_contained(state, LH.contain_state(current))
    case Some{actual} Some{SP.InputPin{signed, digest, Some{_}}}:
      Bool.pick(Step, T.Objects.equal(actual, signed),
        Step{with_delivery(with_owner_state(state, current), NoDelivery{}), "INPUT_DELIVERY", False{},
          effect_token(P.DeliverInputs{worker, input}) ++ ":" ++ digest_text(digest)},
        delivery_refused(state, current))
    case _ _: delivery_refused(state, current)

def deliver_current(+state: State, +current: LH.State, +worker: Nat, +session: Nat, +input: HW.Ref, now: Nat) -> Step:
  run = Bool.pick(Unit -> Step, delivery_matches(state, worker, session, input),
    x => delivery_pinned(state, current, worker, input,
      O.authorized_input_manifest(current, worker, session, input, now, authority_of(state)), input_pin(state)),
    x => delivery_refused(state, current))
  run(Unit{})

def deliver_checked(state: State, worker: Nat, session: Nat, input: HW.Ref, check: O.ClockCheck) -> Step:
  match check:
    case O.Current{current, now}: deliver_current(state, current, worker, session, input, now)
    case O.ClockContained{current}: delivery_contained(state, current)

def deliver_packed(+state: State, worker: U32, read: Maybe<&2, LH.ClockSample>, packed: LH.Packed) -> Step:
  match read packed:
    case Some{sample} LH.Packed{[session, host, incarnation, slot, generation]}:
      deliver_checked(state, U32.to_nat(worker), U32.to_nat(session), HW.Ref{host, incarnation, slot, generation},
        O.checked_clock(owner_state(state), sample))
    case _ _: failed(state, "ERROR")

def deliver(+state: State, worker: U32, read: Maybe<&2, LH.ClockSample>, bytes: Maybe<&2, +List<U32>>) -> Step:
  match bytes:
    case Some{found}: deliver_packed(state, worker, read, LH.pack(found))
    case None{}: failed(state, "ERROR")

# The driver sends this only after collecting its own worker's private pipe
# and sealing the file. The worker cannot supply its identity or digest through
# a control datagram. The host-local artifact key is (worker, incarnation).
def sealed_result(+state: State, +current: LH.State, step: P.Step) -> Step:
  match current step:
    case LH.State{_, records, clock, joint} P.Admitted{portable, []}:
      Step{with_owner_state(state, LH.State{portable, records, clock, joint}), "RESULT_SEALED", False{}, "-"}
    case _ _:
      Step{with_owner_state(state, current), "RESULT_REFUSED", False{}, "-"}

def seal_current(+state: State, +current: LH.State, +worker: Nat, +session: Nat, +input: HW.Ref,
    digest: T.CodeId, +now: Nat) -> Step:
  +portable = {LH.portable(current) : P.State}
  +revision = {P.revision(portable) : Nat}
  choose = Bool.pick(Unit -> Step, JA.counter_room(revision),
    x => Bool.pick(Unit -> Step,
      Maybe.is_some(&2, T.Objects, O.authorized_input_manifest(current, worker, session, input, now, authority_of(state))),
      y => sealed_result(state, current, H.seal(portable, revision,
        H.ArtifactFact{worker, worker, LH.current_incarnation(current), digest, 0n, 0n, 0n}, now)),
      y => Step{with_owner_state(state, current), "RESULT_REFUSED", False{}, "-"})(Unit{}),
    x => delivery_contained(state, LH.contain_state(current)))
  choose(Unit{})

def seal_checked(state: State, worker: Nat, session: Nat, input: HW.Ref, digest: T.CodeId, check: O.ClockCheck) -> Step:
  match check:
    case O.Current{current, now}: seal_current(state, current, worker, session, input, digest, now)
    case O.ClockContained{current}: delivery_contained(state, current)

def seal_packed(+state: State, worker: U32, read: Maybe<&2, LH.ClockSample>, packed: LH.Packed) -> Step:
  match read packed:
    case Some{sample} LH.Packed{[session, host, incarnation, slot, generation, a, b, c, d, e, f, g, h]}:
      seal_checked(state, U32.to_nat(worker), U32.to_nat(session), HW.Ref{host, incarnation, slot, generation},
        T.CodeId{a, b, c, d, e, f, g, h}, O.checked_clock(owner_state(state), sample))
    case _ _: failed(state, "ERROR")

def seal_result(+state: State, worker: U32, read: Maybe<&2, LH.ClockSample>, bytes: Maybe<&2, +List<U32>>) -> Step:
  match bytes:
    case Some{found}: seal_packed(state, worker, read, LH.pack(found))
    case None{}: failed(state, "ERROR")

# The drain takes no clock; the sample passed is never read by `Drain`.
def command(+state: State, request: Request) -> Step:
  match request:
    case Request{"CONTROL", verdict, role, clock, now, argument}:
      control(state, verdict, role, clock, now, argument)
    case Request{"FRAME", 0, 0, clock, now, argument}:
      frame(state, clock, now, argument)
    case Request{"TICK", 0, 0, clock, now, "-"}:
      tick(state, sample(clock, now))
    case Request{"WORKER", id, 0, clock, now, argument}:
      worker(state, id, sample(clock, now), payload(argument))
    case Request{"INPUT_WORKER", id, 0, clock, now, argument}:
      input_worker(state, id, sample(clock, now), bounded_payload(argument, 40))
    case Request{"DELIVER", id, 0, clock, now, argument}:
      deliver(state, id, sample(clock, now), bounded_payload(argument, 20))
    case Request{"SEAL_RESULT", id, 0, clock, now, argument}:
      seal_result(state, id, sample(clock, now), bounded_payload(argument, 52))
    case Request{"SESSION_LOST", 0, 0, 0, 0, "-"}:
      apply(state, O.SessionLost{}, LH.UnavailableClock{})
    case Request{"DRAIN", 0, 0, 0, 0, "-"}:
      apply(state, O.Drain{}, LH.UnavailableClock{})
    case Request{"ROLE", index, 0, 0, 0, argument}:
      role(state, index, argument)
    case _:
      failed(state, "ERROR")

def phase(+state: State, is_ready: Bool, request: Request) -> Step:
  match is_ready:
    case True{}: command(state, request)
    case False{}: first(state, request)

def parsed(+state: State, request: Maybe<&2, Request>) -> Step:
  match request:
    case None{}:
      failed(state, "ERROR")
    case Some{request}:
      phase(state, ready(state), request)

def dispatch_phase(+state: State, line: String, is_stopped: Bool) -> Step:
  match is_stopped:
    case True{}:
      Step{state, "STOPPED", True{}, "-"}
    case False{}:
      parsed(state, parse(line))

def dispatch_budget(+state: State, line: String, exhausted: Bool) -> Step:
  match exhausted:
    case True{}:
      failed(advance(state), "EXHAUSTED")
    case False{}:
      dispatch_phase(advance(state), line, stopped(state))

# Public entry point: one frame (LF excluded) against the retained state.
def dispatch(+state: State, line: String) -> Step:
  dispatch_budget(state, line, U32.is_ge(sequence(state), max_requests()))
