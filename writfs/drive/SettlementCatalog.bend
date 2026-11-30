import Base
import ../../Backplane.bend as Backplane
import ../../Ledger.bend as Ledger
import ../../contrib/rclone/bend/Wire.bend as Wire
import ./Checkout.bend as Checkout
import ./SettlementJournal.bend as Journal

# Initialize with empty and advance using the monitor's current persisted
# revision. Caller-supplied state does not establish a settlement history.
type State is Data:
  State{revision: Nat, records: List<&2, Journal.Record>}
type Change is Data:
  Dispatch{request: Journal.Request, live: Checkout.Offer, buyer: Nat, invocation: Nat, now: Nat}
  Resolve{observation: Journal.Observation}

def empty() -> State:
  State{0n, []}

def request_for(record: Journal.Record) -> Journal.Request:
  match record:
    case Journal.Prepared{request}: request
    case Journal.Unresolved{request}: request
    case Journal.Observed{request, _}: request

def key(request: Journal.Request) -> Backplane.ArtifactId:
  Journal.Request{authorization, _, _} = request
  authorization

def receipt_of(record: Journal.Record) -> Maybe<&2, Backplane.ArtifactId>:
  match record:
    case Journal.Observed{_, receipt}: Some{receipt}
    case _: None{}

def receipt_matches(candidate: Maybe<&2, Backplane.ArtifactId>, receipt: Backplane.ArtifactId) -> Bool:
  match candidate:
    case Some{other}: Backplane.ArtifactId.equal(other, receipt)
    case None{}: False{}

def seen_receipt(records: List<&2, Journal.Record>, +receipt: Backplane.ArtifactId) -> Bool:
  match records:
    case []: False{}
    case head <> rest: receipt_matches(receipt_of(head), receipt) || seen_receipt(rest, receipt)

def conflicts(a: Journal.Request, b: Journal.Request) -> Bool:
  Journal.Request{ak, _, Checkout.Quote{aq, _, ai, _, _}} = a
  Journal.Request{bk, _, Checkout.Quote{bq, _, bi, _, _}} = b
  Backplane.ArtifactId.equal(ak, bk) || Nat.is_eq(ai, bi) || Nat.is_eq(aq, bq)

def unique(records: List<&2, Journal.Record>, +request: Journal.Request) -> Bool:
  match records:
    case []: True{}
    case head <> rest: Bool.not(conflicts(request_for(head), request)) && unique(rest, request)

def current_revision(+rev: Nat, expected: Nat) -> Bool:
  Nat.is_eq(rev, expected) && Ledger.has_successor(rev)

# The monitor persists an accepted result only if the previous revision is
# still current. Reuse of an authorization is rejected across facilitators.
def reserve(state: State, expected: Nat, +request: Journal.Request, live: Checkout.Offer, buyer: Nat, invocation: Nat, now: Nat) -> Maybe<&2, State>:
  State{+rev, +records} = state
  do Maybe<&2, State>:
    _ : Unit <- Wire.require(current_revision(rev, expected) && unique(records, request))
    prepared : Journal.Record <- Journal.prepare(request, live, buyer, invocation, now)
    return State{Ledger.bounded_successor(rev), prepared <> records}

def change_key(change: Change) -> Backplane.ArtifactId:
  match change:
    case Dispatch{request, _, _, _, _}: key(request)
    case Resolve{Journal.Observation{request, _}}: key(request)

def new_receipt(change: Change, records: List<&2, Journal.Record>) -> Bool:
  match change:
    case Dispatch{_, _, _, _, _}: True{}
    case Resolve{Journal.Observation{_, receipt}}: Bool.not(seen_receipt(records, receipt))

def apply(change: Change, record: Journal.Record) -> Maybe<&2, Journal.Record>:
  match change:
    case Dispatch{request, live, buyer, invocation, now}: Journal.begin_dispatch(record, request, live, buyer, invocation, now)
    case Resolve{observation}: Journal.observe(record, observation)

def replace(found: Bool, head: Journal.Record, rest: List<&2, Journal.Record>, change: Change, miss: Unit -> Maybe<&2, List<&2, Journal.Record>>) -> Maybe<&2, List<&2, Journal.Record>>:
  match found:
    case True{}:
      do Maybe<&2, List<&2, Journal.Record>>:
        edited : Journal.Record <- apply(change, head)
        return edited <> rest
    case False{}:
      do Maybe<&2, List<&2, Journal.Record>>:
        tail : List<&2, Journal.Record> <- miss(Unit{})
        return head <> tail

def update(records: List<&2, Journal.Record>, +wanted: Backplane.ArtifactId, +change: Change) -> Maybe<&2, List<&2, Journal.Record>>:
  match records:
    case []: None{}
    case +head <> +rest:
      replace(Backplane.ArtifactId.equal(key(request_for(head)), wanted), head, rest, change, _ => update(rest, wanted, change))

# A receipt identity refers to a single verified transfer, including its
# within-transaction index when the provider can report multiple transfers.
def advance(state: State, expected: Nat, +change: Change) -> Maybe<&2, State>:
  State{+rev, +records} = state
  do Maybe<&2, State>:
    _ : Unit <- Wire.require(current_revision(rev, expected) && new_receipt(change, records))
    next : List<&2, Journal.Record> <- update(records, change_key(change), change)
    return State{Ledger.bounded_successor(rev), next}
