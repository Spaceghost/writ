import Base
import ./SupervisorPublication.bend as SP
import ./SupervisorWire.bend as SW
import ./SupervisorWireTests.bend as WT
import ./SupervisorOwner.bend as O
import ./LinuxJointOwnerTests.bend as JO
import ./LinuxHost.bend as LH
import ./LinuxJointAuthority.bend as JA
import ../../../AuditEvent.bend as A
import ../../../AuditTests.bend as AT
import ../../../Backplane.bend as B
import ../../../BackplaneTests.bend as BT
import ../../../Core.bend as C
import ../../../DataOS.bend as OS
import ../../../Dlm.bend as Dlm
import ../../../DurablePublication.bend as D
import ../../../DurablePublicationTests.bend as DT
import ../../../Frontend.bend as F
import ../../../HostIdentity.bend as I
import ../../../HostPrimitives.bend as P
import ../../../HostPublication.bend as H
import ../../../HostWire.bend as HW
import ../../../Issuance.bend as Iss
import ../../../IssuanceTests.bend as IT
import ../../../Ledger.bend as L
import ../../../Negotiation.bend as N
import ../../../PublicationCommit.bend as PC
import ../../../PublicationRecord.bend as R
import ../../../PublicationRecordCodec.bend as Codec
import ../../../PublicationWitnessTests.bend as W
import ../../../RendezvousTests.bend as RT
import ../../../Test.bend as Test
import ../../../Transfer.bend as T

def exact_file() -> SP.ResultFile:
  SP.ResultFile{1n, 1n, WT.delivery_ref(), DT.digest(1)}

def reader_ref() -> HW.Ref:
  HW.Ref{60, 1, 2, 1}

def binding(digest: T.CodeId) -> B.Binding:
  B.Binding{RT.two_request(), BT.graph(), BT.sink(), Dlm.secret_untrusted(), Dlm.secret_untrusted(),
    B.Storage{}, B.ArtifactId{digest}}

def resources_for(ledger: L.State, frontend: F.State, digest: T.CodeId) -> SP.Resources:
  SP.Resources{W.expected_head(), ledger, SP.Reader{2n, reader_ref(), frontend},
    SP.Policy{BT.stamp(), Dlm.fixture(3n), B.Bindings{binding(digest), B.NoBindings{}},
      AT.commit_labels(), DT.sink()}}

def resources(ledger: L.State, frontend: F.State) -> SP.Resources:
  resources_for(ledger, frontend, DT.digest(1))

def clock_at(state: SW.State, now: Nat) -> Bool:
  LH.clock_current(LH.clock(SW.owner_state(state)), now)

def projected(value: SP.Projection) -> Bool:
  match value:
    case SP.Projected{state, _, D.Input{_, _, _, _, _, _, _, OS.Context{backplane, _, _}, _, _},
        H.ReaderCaller{session, ref}}:
      clock_at(SP.owner_state(state), 113n) && Nat.is_eq(session, 2n) && HW.Ref.equal(ref, reader_ref())
        && Nat.is_eq(T.Context.now(N.Context.transfer(B.Context.negotiation(backplane))), 113n)
    case _: False{}

def refused(value: SP.Projection) -> Bool:
  match value:
    case SP.ProjectionRefused{state}: clock_at(SP.owner_state(state), 113n)
    case _: False{}

def contained(value: SP.Authorization) -> Bool:
  match value:
    case SP.MustContain{state}: Bool.not(clock_at(state, 113n))
    case _: False{}

def reader_refused(value: SP.Authorization) -> Bool:
  match value:
    case SP.PublicationChecked{state, PC.Refused{}}: clock_at(state, 113n)
    case _: False{}

def run_begin(owner: SW.State, now: Nat, claims: SP.Resources) -> SP.Authorization:
  SP.begin(owner, LH.Sample{now}, exact_file(), BT.candidate(), claims, PC.Genesis{W.expected_head()},
    None{}, W.query(), W.response())

def seal_result(delivered: SP.RetainedOwner) -> SP.RetainedOwner:
  SP.RetainedOwner{SW.next(SW.dispatch(SP.owner_state(delivered), WT.seal_frame("112", WT.handoff_ref())))}

def checks(+delivered: SP.RetainedOwner, +claims: SP.Resources) -> IO(Unit):
  +sealed = seal_result(delivered)
  do IO<Unit>:
    Test.check(projected(SP.project(SP.owner_state(sealed), LH.Sample{113n}, exact_file(), BT.candidate(), claims)),
      "publication rebuilds the commit projection at the sampled time for a separate reader")
    Test.check(refused(SP.project(SP.owner_state(delivered), LH.Sample{113n}, exact_file(), BT.candidate(), claims)),
      "publication requires an existing owner seal")
    Test.check(refused(SP.project(SP.owner_state(sealed), LH.Sample{113n},
      SP.ResultFile{1n, 1n, WT.delivery_ref(), DT.digest(2)}, BT.candidate(), claims)),
      "publication refuses a different digest and retains the clock sample")
    Test.check(refused(SP.project(SP.owner_state(sealed), LH.Sample{113n},
      SP.ResultFile{1n, 2n, WT.delivery_ref(), DT.digest(1)}, BT.candidate(), claims)),
      "publication refuses a different worker session")
    Test.check(reader_refused(run_begin(SP.owner_state(sealed), 113n, claims)),
      "a current worker seal and signed head do not supply the reader's descriptor")
    Test.check(contained(run_begin(SP.owner_state(sealed), 111n, claims)), "publication contains on clock regression")
    Test.check(contained(run_begin(SP.owner_state(sealed), 120n, claims)), "publication contains on trial expiry")

def reader_token() -> T.CodeId:
  DT.digest(17)

def caller() -> F.Caller:
  F.Caller{7n, reader_token()}

def descriptor(+registry: F.Registry) -> F.State:
  +mounted = F.state(F.mount(F.empty(), registry, 0n, caller(), 7, RT.sc_live()))
  F.state(F.open(mounted, registry, 1n, F.Ref{caller(), 1n}, 7, RT.sc_live()))

def reader_identity(+identity: I.State) -> I.State:
  +bound = I.Change.state(I.bind_session(identity, I.revision(identity), caller(), I.Authenticated{}, False{}))
  I.Change.state(I.mint(bound, I.revision(bound), 2n, 2n, RT.sc_plan(), 7, 119n))

def with_reader(state: LH.State, issuer: Iss.State) -> LH.State:
  match state:
    case LH.State{+portable, credentials, clock, JA.Joint{_, selected, front, transfer, session, raw, lineage, phase, rest}}:
      LH.State{P.with_identity(portable, reader_identity(P.identity(portable))), credentials, clock,
        JA.Joint{issuer, selected, front, transfer, session, raw, lineage, phase, rest}}
    case _: state

def exact_record(decoded: Maybe<&2, R.Record>) -> Bool:
  match decoded:
    case Some{R.Record{parent, _, _, session, ledger, audit, R.Recovery{host, incarnation, _, sealed}}}:
      R.Head.equal(parent, W.expected_head()) && N.Session.is(session, N.Committed{})
        && Nat.is_eq(L.revision(ledger), 2n) && Nat.is_eq(A.EventRecord.subject(A.Recorded.event(audit)), 7n)
        && Nat.is_eq(host, 60n) && Nat.is_eq(incarnation, 1n)
        && WT.exact_artifact(P.OneSeal{sealed})
    case _: False{}

def staged(value: SP.Authorization) -> Bool:
  match value:
    case SP.PublicationChecked{state, PC.Persist{_, record, _}}:
      clock_at(state, 113n) && exact_record(Codec.decode(record))
    case _: False{}

def revoked_check(+sealed: SW.State, claims: SP.Resources, +issuer: Iss.State, reader_approval: Nat) -> IO(Unit):
  revoked = Iss.Change.state(Iss.revoke(issuer, Iss.revision(issuer), IT.source_authority(), reader_approval))
  after = {SW.with_owner_state(sealed, with_reader(SW.owner_state(sealed), revoked)) : SW.State}
  Test.check(reader_refused(run_begin(after, 113n, claims)),
    "revoking the reader's descriptor grant after sealing denies publication")

def full_check(+sealed: SW.State, ledger: L.State, +issuer: Iss.State, reader_approval: Nat) -> IO(Unit):
  front = descriptor(Iss.registry(issuer, IT.subject_principal(), 110n))
  +claims = resources(ledger, front)
  do IO<Unit>:
    Test.check(staged(run_begin(SW.with_owner_state(sealed, with_reader(SW.owner_state(sealed), issuer)), 113n, claims)),
      "the live owner stages the exact seal, reader audit and ledger successor")
    revoked_check(sealed, claims, issuer, reader_approval)

def scenario(+stages: JO.Stages) -> IO(Unit):
  +world = JO.stage_world(stages)
  +delivered = {SP.RetainedOwner{WT.delivered_wire(stages)} : SP.RetainedOwner}
  +ledger = RT.sc_ledger(world)
  +base = RT.sc_issuer(world)
  +issuer = RT.sc_grant_rights(base, IT.subject_principal(), 5n, 7, 119n, reader_token())
  do IO<Unit>:
    checks(delivered, resources(ledger, F.empty()))
    full_check(SP.owner_state(seal_result(delivered)), ledger, issuer, Iss.next_id(base))

def main() -> IO(Unit):
  scenario(JO.owner_stages())

# Private process-probe inputs. The result is sealed through the same owner
# transition as the supervisor. The probe supplies the actual file digest.
type ProcessFixture is Data:
  ProcessFixture{owner: SW.State, file: SP.ResultFile, candidate: C.Candidate, resources: SP.Resources}

def process_seal(+delivered: SW.State, digest: T.CodeId) -> SW.State:
  SW.next(SW.seal_checked(delivered, 1n, 1n, WT.delivery_ref(), digest,
    O.checked_clock(SW.owner_state(delivered), LH.Sample{112n})))

def process_inputs(+delivered: SW.State, +issuer: Iss.State, ledger: L.State, +digest: T.CodeId) -> ProcessFixture:
  +sealed = process_seal(delivered, digest)
  ProcessFixture{SW.with_owner_state(sealed, with_reader(SW.owner_state(sealed), issuer)),
    SP.ResultFile{1n, 1n, WT.delivery_ref(), digest}, BT.candidate(),
    resources_for(ledger, descriptor(Iss.registry(issuer, IT.subject_principal(), 110n)), digest)}

def process_fixture_from(+stages: JO.Stages, digest: T.CodeId) -> ProcessFixture:
  +world = JO.stage_world(stages)
  process_inputs(WT.delivered_wire(stages),
    RT.sc_grant_rights(RT.sc_issuer(world), IT.subject_principal(), 5n, 7, 119n, reader_token()),
    RT.sc_ledger(world), digest)

def process_fixture(digest: T.CodeId) -> ProcessFixture:
  process_fixture_from(JO.owner_stages(), digest)

def publication_sample() -> LH.ClockSample:
  LH.Sample{113n}

def retired_trial(state: LH.State) -> Bool:
  match state:
    case LH.State{_, _, _, JA.Joint{_, _, _, _, session, _, _, JA.JointFailed{[]}, JA.NoJoint{}}}:
      N.Session.is(session, N.Committed{})
    case _: False{}

def trial_retired(state: SW.State) -> Bool:
  retired_trial(SW.owner_state(state))

def drain_trial(state: SW.State) -> SW.Step:
  SW.dispatch(state, WT.drain())

def relay_start(state: SW.State, +issuer: Iss.State) -> SW.State:
  match state:
    case SW.State{owner, admission, _, stopped, ready, bound, anchor, delivery, pin}:
      +reset = {SW.State{owner, admission, 0, stopped, ready, bound, anchor, delivery, pin} : SW.State}
      SW.with_owner_state(reset, with_reader(SW.owner_state(reset), issuer))

def relay_variant(+stages: JO.Stages, +digest: T.CodeId) -> ProcessFixture:
  +world = JO.stage_world(stages)
  +issuer = RT.sc_grant_rights(RT.sc_issuer(world), IT.subject_principal(), 5n, 7, 119n, reader_token())
  ProcessFixture{relay_start(WT.delivered_wire(stages), issuer), SP.ResultFile{1n, 1n, WT.delivery_ref(), digest},
    BT.candidate(), resources_for(RT.sc_ledger(world), descriptor(Iss.registry(issuer, IT.subject_principal(), 110n)), digest)}

def relay_fixture(digest: T.CodeId) -> ProcessFixture:
  relay_variant(JO.owner_stages(), digest)

def relay_dispatch(state: SW.State, line: String) -> SW.Step:
  SW.dispatch(state, line)

def relay_next(step: SW.Step) -> SW.State:
  SW.next(step)

def relay_reply(step: SW.Step) -> String:
  SW.reply(step)
