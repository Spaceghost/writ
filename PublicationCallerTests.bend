import Base
import ./DurablePublication.bend as D
import ./DurablePublicationTests.bend as DT
import ./Frontend.bend as F
import ./HostIdentity.bend as I
import ./HostPrimitives.bend as P
import ./HostPrimitivesTests.bend as PT
import ./HostPublication.bend as H
import ./TransferTests.bend as TF
import ./Transfer.bend as Transfer
import ./Test.bend as Test

# Synthetic identity table for a separately dispatched provider. The reader
# retains the original root. The worker's input is now its own scoped root,
# with a distinct effective caller and execution rights only.
def provider() -> F.Caller:
  F.Caller{201n, TF.other_code()}

def provider_session(record: I.Session) -> I.Session:
  match record:
    case I.Session{+id, +incarnation, +caller, +origin, +delegable}:
      Bool.pick(I.Session, Nat.is_eq(id, PT.session_worker()),
        I.Session{id, incarnation, provider(), origin, delegable},
        I.Session{id, incarnation, caller, origin, delegable})

def provider_sessions(list: I.Sessions) -> I.Sessions:
  match list:
    case I.NoSessions{}: I.NoSessions{}
    case I.Sessions{head, tail}: I.Sessions{provider_session(head), provider_sessions(tail)}

def provider_entry(entry: I.Entry) -> I.Entry:
  match entry:
    case I.Entry{+slot, +gen, +holder, +owner, +handle, +plan, +rights, +expires, +parent, +live}:
      Bool.pick(I.Entry, Nat.is_eq(slot, PT.input_slot()),
        I.Entry{slot, gen, holder, provider(), handle, plan, P.right_execute(), expires, I.root_parent(), live},
        I.Entry{slot, gen, holder, owner, handle, plan, rights, expires, parent, live})

def provider_entries(list: I.Entries) -> I.Entries:
  match list:
    case I.NoEntries{}: I.NoEntries{}
    case I.Entries{head, tail}: I.Entries{provider_entry(head), provider_entries(tail)}

def distinct(state: P.State) -> P.State:
  match state:
    case P.State{revision, I.State{table, host, incarnation, next_slot, sessions, entries},
        profiles, bindings, workers, next, seals, records}:
      P.State{revision, I.State{table, host, incarnation, next_slot, provider_sessions(sessions), provider_entries(entries)},
        profiles, bindings, workers, next, seals, records}

def replace_host(snapshot: D.Snapshot, host: P.State) -> D.Snapshot:
  match snapshot:
    case D.Snapshot{head, _, session, ledger}: D.Snapshot{head, host, session, ledger}

def start(host: P.State, caller: H.CommitCaller, input: D.Input) -> D.Step:
  D.prepare_for(D.Idle{replace_host(DT.initial(), host)}, D.Observed{DT.head()}, input, caller)

def reader() -> H.CommitCaller:
  H.ReaderCaller{PT.session_client(), PT.root_ref()}

def persists(step: D.Step) -> Bool:
  match step:
    case D.Step{D.Waiting{_, _, _}, [D.Persist{_}], None{}}: True{}
    case _: False{}

def bad_reader(step: D.Step) -> Bool:
  match step:
    case D.Step{D.Idle{_}, [], Some{D.HostRejected{P.Identity{I.NotHolder{}}}}}: True{}
    case _: False{}

def denied(step: D.Step) -> Bool:
  match step:
    case D.Step{D.Idle{_}, [], Some{_}}: True{}
    case _: False{}

def revoke(+host: P.State, slot: Nat) -> P.State:
  P.Step.state(H.revoke(host, P.revision(host), slot))

def revised(input: D.Input, revision: Nat) -> D.Input:
  match input:
    case D.Input{_, session, ledger, frontend, worker, artifact, candidate, context, labels, sink}:
      D.Input{revision, session, ledger, frontend, worker, artifact, candidate, context, labels, sink}

def revoked(+host: P.State, slot: Nat) -> Bool:
  +after = revoke(host, slot)
  denied(start(after, reader(), revised(DT.input(), P.revision(after))))

def retarget_entries(entries: I.Entries) -> I.Entries:
  match entries:
    case I.NoEntries{}: I.NoEntries{}
    case I.Entries{I.Entry{+slot, generation, holder, owner, handle, plan, rights, expires, parent, live}, rest}:
      replacement = Bool.pick(Transfer.Plan, Nat.is_eq(slot, PT.root_slot()), PT.other_plan(), plan)
      I.Entries{I.Entry{slot, generation, holder, owner, handle, replacement, rights, expires, parent, live},
        retarget_entries(rest)}

def retarget_reader(state: P.State) -> P.State:
  match state:
    case P.State{revision, I.State{table, host, incarnation, next_slot, sessions, entries},
        profiles, bindings, workers, next, seals, records}:
      P.State{revision, I.State{table, host, incarnation, next_slot, sessions, retarget_entries(entries)},
        profiles, bindings, workers, next, seals, records}

def wrong_plan(step: D.Step) -> Bool:
  match step:
    case D.Step{D.Idle{_}, [], Some{D.HostRejected{P.PlanMismatch{}}}}: True{}
    case _: False{}

def test(+host: P.State) -> IO(Unit):
  do IO<Unit>:
    Test.check(P.valid(host), "separate provider fixture is structurally valid")
    Test.check(persists(start(host, reader(), DT.input())), "authenticated reader can prepare separate provider output")
    Test.check(denied(start(host, H.WorkerOwner{}, DT.input())), "execution provider cannot act as the negotiated reader")
    Test.check(bad_reader(start(host, H.ReaderCaller{PT.session_worker(), PT.root_ref()}, DT.input())),
      "provider session cannot present the reader descriptor")
    Test.check(denied(start(host, H.ReaderCaller{PT.session_worker(), PT.input_ref()}, DT.input())),
      "execution-only grant cannot authorize publication")
    Test.check(wrong_plan(start(retarget_reader(host), reader(), DT.input())),
      "reader descriptor for another destination cannot publish the worker output")
    Test.check(revoked(host, PT.root_slot()), "reader revocation prevents durable preparation")
    Test.check(revoked(host, PT.input_slot()), "provider revocation prevents durable preparation")
    IO.print("ALL PUBLICATION CALLER TESTS PASSED")

def main() -> IO(Unit):
  test(distinct(PT.pub_sealed()))
