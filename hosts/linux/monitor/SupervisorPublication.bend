import Base
import ./SupervisorWire.bend as SW
import ./SupervisorOwner.bend as O
import ./LinuxHost.bend as LH
import ./LinuxJointAuthority.bend as JA
import ../../../AuditEvent.bend as A
import ../../../Backplane.bend as B
import ../../../Core.bend as C
import ../../../DataOS.bend as OS
import ../../../Dlm.bend as Dlm
import ../../../DurablePublication.bend as D
import ../../../Frontend.bend as F
import ../../../HostPrimitives.bend as P
import ../../../HostPublication.bend as H
import ../../../HostWire.bend as HW
import ../../../Issuance.bend as Iss
import ../../../Ledger.bend as L
import ../../../Negotiation.bend as N
import ../../../PublicationCommit.bend as PC
import ../../../PublicationRecord.bend as R
import ../../../PublicationWitness.bend as W
import ../../../Rendezvous.bend as RV
import ../../../Transfer.bend as T

# Private inputs to the serialized owner, supplied by the trusted monitor.
# Activation and digest identify the file borrowed from the native supervisor.
# The reader session/ref and descriptor table come from the reader service.
# The ledger, policy and durable head come from the owner of those records.
type ResultFile is Data:
  ResultFile{worker: Nat, session: Nat, input: HW.Ref, digest: T.CodeId}

type Reader is Data:
  Reader{session: Nat, ref: HW.Ref, frontend: F.State}

type Policy is Data:
  Policy{live: C.Stamp, principals: Dlm.Snapshot, bindings: B.Bindings, labels: A.Labels, sink: R.Sink}

type Resources is Data:
  Resources{head: R.Head, ledger: L.State, reader: Reader, policy: Policy}

# Keep the supervisor state boxed across the two authority calls. The pinned
# native backend otherwise carries all of its fields in each continuation.
type RetainedOwner is Data:
  RetainedOwner{state: SW.State}
  RetainedAgain{inner: RetainedOwner}

def owner_state(owner: RetainedOwner) -> SW.State:
  match owner:
    case RetainedOwner{state}: state
    case RetainedAgain{inner}: owner_state(inner)

type Projection is Data:
  Projected{owner: RetainedOwner, snapshot: D.Snapshot, input: D.Input, caller: H.CommitCaller}
  ProjectionRefused{owner: RetainedOwner}
  ProjectionContained{owner: RetainedOwner}

def assemble(owner: RetainedOwner, +portable: P.State, +negotiation: N.Session, +artifact: H.ArtifactFact,
    candidate: C.Candidate, resources: Resources, issuer: Iss.State, context: N.Context, now: Nat) -> Projection:
  match resources:
    case Resources{head, +ledger, Reader{session, ref, +frontend}, Policy{live, principals, bindings, labels, sink}}:
      +registry = Iss.registry(issuer, JA.reader_principal(negotiation), now)
      +os = {OS.Context{B.Context{context, live, principals, bindings}, frontend, registry} : OS.Context}
      Projected{owner, D.Snapshot{head, portable, negotiation, ledger},
        D.Input{P.revision(portable), N.Session.revision(negotiation), L.revision(ledger), F.revision(frontend),
          H.fact_worker(artifact), artifact, candidate, os, labels, sink},
        H.ReaderCaller{session, ref}}

# A recursive record keeps the pending values together during Rendezvous
# revalidation under the pinned backend's continuation size limit.
type Pending is Data:
  Pending{owner: RetainedOwner, host: P.State, artifact: H.ArtifactFact,
    candidate: C.Candidate, resources: Resources}
  PendingAgain{inner: Pending}

def pending_host(pending: Pending) -> P.State:
  match pending:
    case Pending{_, host, _, _, _}: host
    case PendingAgain{inner}: pending_host(inner)

def pending_owner(pending: Pending) -> RetainedOwner:
  match pending:
    case Pending{owner, _, _, _, _}: owner
    case PendingAgain{inner}: pending_owner(inner)

def assemble_pending(pending: Pending, negotiation: N.Session, issuer: Iss.State, context: N.Context,
    now: Nat) -> Projection:
  match pending:
    case Pending{owner, host, artifact, candidate, resources}:
      assemble(owner, host, negotiation, artifact, candidate, resources, issuer, context, now)
    case PendingAgain{inner}: assemble_pending(inner, negotiation, issuer, context, now)

def reread_context(+portable: P.State, +negotiation: N.Session, +issuer: Iss.State, +rendezvous: RV.State,
    session: Nat, transfer: T.Context, raw: N.Context, +now: Nat) -> N.Context:
  RV.commit_context(rendezvous, negotiation, portable, P.revision(portable), session,
    JA.reader_context(issuer, negotiation, raw, now), JA.joint_snapshot(issuer, rendezvous, transfer, now))

def with_joint(+pending: Pending, joint: JA.Joint, session: Nat, +now: Nat) -> Projection:
  match joint:
    case JA.Joint{+issuer, +rendezvous, _, transfer, +negotiation, raw, _, JA.JointActive{}, _}:
      context = reread_context(pending_host(pending), negotiation, issuer, rendezvous, session, transfer, raw, now)
      assemble_pending(pending, negotiation, issuer, context, now)
    case _: ProjectionRefused{pending_owner(pending)}

def with_seal(+owner: RetainedOwner, +current: LH.State, session: Nat, +artifact: H.ArtifactFact,
    candidate: C.Candidate, resources: Resources, now: Nat, found: P.SealLookup) -> Projection:
  match found:
    case P.OneSeal{sealed}:
      run = Bool.pick(Unit -> Projection, H.describes(sealed, artifact),
        x => with_joint(Pending{owner, LH.portable(current), artifact, candidate, resources}, LH.joint(current), session, now),
        x => ProjectionRefused{owner})
      run(Unit{})
    case _: ProjectionRefused{owner}

def with_activation(owner: RetainedOwner, +current: LH.State, +worker: Nat, session: Nat, digest: T.CodeId,
    candidate: C.Candidate, resources: Resources, now: Nat, manifest: Maybe<&2, T.Objects>) -> Projection:
  match manifest:
    case Some{_}:
      +artifact = {H.ArtifactFact{worker, worker, LH.current_incarnation(current), digest, 0n, 0n, 0n} : H.ArtifactFact}
      with_seal(owner, current, session, artifact, candidate, resources, now,
        P.seal_at(P.seals(LH.portable(current)), worker))
    case None{}: ProjectionRefused{owner}

def checked(+owner: SW.State, check: O.ClockCheck, file: ResultFile,
    candidate: C.Candidate, resources: Resources) -> Projection:
  match check file:
    case O.ClockContained{current} _: ProjectionContained{RetainedOwner{SW.next(SW.delivery_contained(owner, current))}}
    case O.Current{+current, +now} ResultFile{+worker, +session, input, digest}:
      with_activation(RetainedOwner{SW.with_owner_state(owner, current)}, current, worker, session, digest, candidate, resources,
        now, O.authorized_input_manifest(current, worker, session, input, now, SW.authority_of(owner)))

def project(+owner: SW.State, sample: LH.ClockSample, file: ResultFile,
    candidate: C.Candidate, resources: Resources) -> Projection:
  run = Bool.pick(Unit -> Projection, SW.ready(owner) && Bool.not(SW.stopped(owner)),
    x => checked(owner, O.checked_clock(SW.owner_state(owner), sample), file, candidate, resources),
    x => ProjectionRefused{RetainedOwner{owner}})
  run(Unit{})

type Authorization is Data:
  PublicationChecked{owner: SW.State, stage: PC.Stage}
  MustContain{owner: SW.State}

def authorize(projection: Projection, before: PC.Before, bytes: Maybe<&2, +List<U32>>,
    request: W.Request, response: +List<U32>) -> Authorization:
  match projection:
    case Projected{owner, snapshot, input, caller}:
      stage = PC.begin_for(snapshot, input, before, bytes, request, response, caller)
      PublicationChecked{owner_state(owner), stage}
    case ProjectionRefused{owner}: PublicationChecked{owner_state(owner), PC.Refused{}}
    case ProjectionContained{owner}: MustContain{owner_state(owner)}

# Retain the returned owner even on refusal. The caller must enforce
# MustContain synchronously and serialize a Persist stage through durable
# confirmation before accepting another authority mutation.
def begin(owner: SW.State, sample: LH.ClockSample, file: ResultFile, candidate: C.Candidate, resources: Resources,
    before: PC.Before, bytes: Maybe<&2, +List<U32>>, request: W.Request, response: +List<U32>) -> Authorization:
  authorize(project(owner, sample, file, candidate, resources), before, bytes, request, response)

# One joint owner runs one dispatched negotiation. Keep the recorded
# publication and committed session, then close admission and let the
# native owner drain the remaining worker roots.
def retire_trial(current: LH.State, portable: P.State, negotiation: N.Session) -> Maybe<&2, LH.State>:
  match current:
    case LH.State{_, credentials, clock, JA.Joint{issuer, selected, front, transfer, _, raw, lineage,
        JA.JointActive{}, JA.NoJoint{}}}:
      Some{LH.State{portable, credentials, clock,
        JA.Joint{issuer, selected, front, transfer, negotiation, raw, lineage, JA.JointFailed{[]}, JA.NoJoint{}}}}
    case _: None{}

def retired(owner: SW.State, current: Maybe<&2, LH.State>) -> Maybe<&2, SW.State>:
  match current:
    case Some{next}: Some{SW.next(SW.delivery_contained(owner, next))}
    case None{}: None{}

def install_checked(+owner: SW.State, +proposed: P.State, +record: R.Record, stored: D.StoreFact) -> Maybe<&2, SW.State>:
  match stored:
    case D.Stored{stored_record, _}:
      run = Bool.pick(Unit -> Maybe<&2, SW.State>, R.Record.equal(record, stored_record),
        x => retired(owner, retire_trial(SW.owner_state(owner), proposed, R.Record.session(record))),
        x => None{})
      run(Unit{})
    case _: None{}

# The acknowledgement must come from the authenticated receipt path in the
# same serialized transaction. Check the exact pending record and its head,
# and install portable state only from this owner's own preparation.
def finish(authorization: Authorization, acknowledged: D.State) -> Maybe<&2, SW.State>:
  match authorization acknowledged:
    case PublicationChecked{owner, PC.Persist{D.Waiting{D.Idle{_}, +record, proposed}, bytes, _}}
         D.Acknowledged{current, +received}:
      run = Bool.pick(Unit -> Maybe<&2, SW.State>, R.Record.equal(record, received),
        x => install_checked(owner, proposed, record, W.authenticate_store(D.Observed{D.Snapshot.head(current)}, bytes)),
        x => None{})
      run(Unit{})
    case _ _: None{}

# Only the publication-enabled supervisor bridge consumes this private frame.
# It describes the worker activation and digest, and carries no reader proof.
type PublishRequest is Data:
  PublishRequest{file: ResultFile, sample: LH.ClockSample}

def unpack_request(worker: U32, sample: Maybe<&2, LH.ClockSample>, payload: LH.Packed) -> Maybe<&2, PublishRequest>:
  match sample payload:
    case Some{reading} LH.Packed{[session, host, incarnation, slot, generation, a, b, c, d, e, f, g, h]}:
      Some{PublishRequest{ResultFile{U32.to_nat(worker), U32.to_nat(session),
        HW.Ref{host, incarnation, slot, generation}, T.CodeId{a, b, c, d, e, f, g, h}}, reading}}
    case _ _: None{}

def request_payload(worker: U32, clock: U32, now: U32, payload: Maybe<&2, +List<U32>>) -> Maybe<&2, PublishRequest>:
  match payload:
    case Some{bytes}: unpack_request(worker, SW.sample(clock, now), LH.pack(bytes))
    case None{}: None{}

def parsed_request(parsed: Maybe<&2, SW.Request>) -> Maybe<&2, PublishRequest>:
  match parsed:
    case Some{SW.Request{"PUBLISH", worker, 0, clock, now, argument}}:
      request_payload(worker, clock, now, SW.bounded_payload(argument, 52))
    case _: None{}

def parse_request(line: String) -> Maybe<&2, PublishRequest>:
  parsed_request(SW.parse(line))

type Disposition is Data:
  CommittedResult{}
  DeniedResult{}
  ContainResult{}

def publication_step(owner: SW.State, outcome: Disposition) -> SW.Step:
  match outcome:
    case CommittedResult{}: SW.Step{SW.advance(owner), "PUBLICATION_COMMITTED", True{}, "-"}
    case DeniedResult{}: SW.Step{SW.advance(owner), "PUBLICATION_DENIED", False{}, "-"}
    case ContainResult{}: SW.Step{SW.advance(owner), "CONTAINED", True{}, "-"}
