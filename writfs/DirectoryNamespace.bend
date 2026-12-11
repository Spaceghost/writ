import Base
import ../Core.bend as Core
import ./DirectorySync.bend as Sync
import ./Mount.bend as Mount
import ../contrib/rclone/bend/Wire.bend as Wire

# The private host pages exact folded names and the live edges admitted here.
# Between exchanges the monitor retains at most one requested path.
type Pending is Data:
  Idle{}
  Lookup{op: String, kind: U32, version: U32, reversed: List<&2, String>}

type Stored is Data:
  Stored{kind: U32, revision: U32, has_live_child: U32, parent_kind: U32}

type State is Data:
  State{sequence: Nat, count: Nat, finished: Bool, pending: Pending}

type Reply is Data:
  Reply{status: String, value: Nat, detail: String}

type Step is Data:
  Step{state: State, response: Reply}

def initial() -> State:
  State{0n, 0n, False{}, Idle{}}

def next(step: Step) -> State:
  Step{state, _} = step
  state

def reply(step: Step) -> String:
  Step{State{sequence, _, _, _}, Reply{status, value, detail}} = step
  String.join(["WRITFS1", Nat.show(sequence), status, Nat.show(value), detail], "\t") ++ "\n"

# The full path can fill a transport frame. Tail calls keep its length off
# the machine stack. Individual component names are bounded by the filesystem.
def split(text: String, +separator: Char, current: String, parts: List<&2, String>) -> List<&2, String>:
  match text separator:
    case SNil{} _: List.reverse(&2, String, String.reverse(current) <> parts)
    case SCon{Chr{47}, rest} Chr{47}: split(rest, '/', "", String.reverse(current) <> parts)
    case SCon{Chr{58}, rest} Chr{58}: split(rest, ':', "", String.reverse(current) <> parts)
    case SCon{c, rest} sep: split(rest, sep, SCon{c, current}, parts)

def valid_components(parts: List<&2, String>, valid: Bool) -> Bool:
  match parts valid:
    case _ False{}: False{}
    case [] True{}: True{}
    case +part <> rest True{}:
      valid_components(rest, Bool.not(String.is_empty(part)) && Wire.hex_ok(part))

def revision_valid(op: String, finished: Bool, old_kind: U32, +revision: U32, version: U32) -> Bool:
  match op:
    case "ENTRY": Bool.not(finished) && U32.is_eq(old_kind, 3)
    case _: finished && U32.is_lt(revision, 4294967295) && U32.is_eq(version, (revision + 1 : U32))

def same_parts(a: List<&2, String>, b: List<&2, String>, equal: Bool) -> Bool:
  match a b equal:
    case Nil{} Nil{} True{}: True{}
    case Con{ah, at} Con{bh, bt} True{}: same_parts(at, bt, String.eq(ah, bh))
    case _ _ _: False{}

def claimed_parent(parent: String, reversed_parts: List<&2, String>) -> Bool:
  match reversed_parts:
    case _ <> []: String.eq(parent, "-")
    case _ <> rest: same_parts(split(parent, '/', "", []), List.reverse(&2, String, rest), True{})
    case []: False{}

def parent_matches(claimed: Maybe<&2, String>, parts: List<&2, String>) -> Bool:
  match claimed:
    case None{}: True{}
    case Some{parent}: claimed_parent(parent, List.reverse(&2, String, parts))

def deny(state: State, detail: String) -> Step:
  State{s, n, sealed, _} = state
  Step{State{s, n, sealed, Idle{}}, Reply{"DENY", 0n, detail}}

def idle(pending: Pending) -> Bool:
  match pending:
    case Idle{}: True{}
    case _: False{}

def record(op: String, +state: State, key: String, claimed: Maybe<&2, String>, +snapshot: Sync.Snapshot) -> Step:
  State{s, count, sealed, pending} = state
  Sync.Snapshot{kind, +version, _, _} = snapshot
  +parts = split(key, '/', "", [])
  valid = idle(pending) && valid_components(parts, True{}) && parent_matches(claimed, parts) &&
    U32.is_gt(version, 0) && Sync.metadata(snapshot)
  Bool.pick(Step, valid,
    Step{State{s, count, sealed, Lookup{op, kind, version, List.reverse(&2, String, parts)}}, Reply{"OK", 0n, "LOOKUP"}},
    deny(state, "NAMESPACE"))

def fields(op: String, +state: State, kind: U32, version: U32, size: Core.Bits64, parts: List<&2, String>) -> Step:
  match parts:
    case [key, digest]:
      record(op, state, key, None{}, Sync.Snapshot{kind, version, size, digest})
    case [key, parent, digest]:
      record(op, state, key, Some{parent}, Sync.Snapshot{kind, version, size, digest})
    case _: deny(state, "FRAME")

# FACTS echoes the exact parent and leaf used for the indexed reads. The
# reserved root has no stored record. Only this transition may link a live child.
def admitted(allowed: Bool, op: String, +state: State, kind: U32, old_kind: U32) -> Step:
  match allowed op:
    case False{} _: deny(state, "NAMESPACE")
    case True{} "CHECK":
      State{s, count, sealed, _} = state
      # Removing a live directory must exclude a concurrent first child.
      exclusive = U32.is_eq(old_kind, 2) && Bool.not(U32.is_eq(kind, 2))
      detail = Bool.pick(String, exclusive, "CHECKPOINT_REQUIRED", "NAMESPACE_CHECKED")
      Step{State{s, count, sealed, Idle{}}, Reply{"OK", 0n, detail}}
    case True{} _:
      State{s, +count, sealed, _} = state
      +total = Bool.pick(Nat, U32.is_eq(old_kind, 3), (count + 1n : Nat), count)
      effect = Bool.pick(String, U32.is_eq(kind, 0), "STORE_DELETED", "STORE_LIVE")
      Step{State{s, total, sealed, Idle{}}, Reply{"OK", total, effect}}

def valid_facts(row: Stored, root: Bool) -> Bool:
  Stored{+kind, +revision, +has_child, +parent_kind} = row
  revision_ok = Bool.pick(Bool, U32.is_eq(kind, 3), U32.is_eq(revision, 0), U32.is_gt(revision, 0))
  U32.is_le(kind, 3) && revision_ok && U32.is_le(has_child, 1) &&
    (U32.is_eq(has_child, 0) || U32.is_eq(kind, 2)) &&
    U32.is_le(parent_kind, 3) && (Bool.not(root) || U32.is_eq(parent_kind, 3))

def decide(+state: State, +op: String, +kind: U32, version: U32, +row: Stored, +root: Bool, address_ok: Bool) -> Step:
  State{_, _, sealed, _} = state
  Stored{+old_kind, revision, has_child, parent_kind} = row
  allowed = address_ok && valid_facts(row, root) && revision_valid(op, sealed, old_kind, revision, version) &&
    (U32.is_eq(kind, 0) || root || U32.is_eq(parent_kind, 2)) && (U32.is_eq(kind, 2) || U32.is_eq(has_child, 0))
  admitted(allowed, op, state, kind, old_kind)

def addressed(pending: Pending, address: List<&2, String>, +state: State, row: Stored) -> Step:
  match pending address:
    case Lookup{op, kind, version, +leaf <> +parents} Con{+parent, Con{actual, Nil{}}}:
      matches = String.eq(leaf, actual) && claimed_parent(parent, leaf <> parents)
      decide(state, op, kind, version, row, String.eq(parent, "-"), matches)
    case _ _: deny(state, "LOOKUP")

def facts(+state: State, address: String, row: Stored) -> Step:
  State{_, _, _, pending} = state
  addressed(pending, split(address, ':', "", []), state, row)

def command(request: Mount.Request, +state: State) -> Step:
  match request:
    case Mount.Request{"END", 0, 0, 0, 0, "-"}:
      State{s, count, finished, pending} = state
      Bool.pick(Step, Bool.not(finished) && idle(pending),
        Step{State{s, count, True{}, Idle{}}, Reply{"OK", count, "NAMESPACE_VALID"}}, deny(state, "FINISHED"))
    case Mount.Request{"FACTS", old_kind, revision, children, parent_kind, address}:
      facts(state, address, Stored{old_kind, revision, children, parent_kind})
    case Mount.Request{"ENTRY", kind, version, low, high, body}:
      fields("ENTRY", state, kind, version, Core.Bits64{low, high}, split(body, ':', "", []))
    case Mount.Request{"CHECK", kind, version, low, high, body}:
      fields("CHECK", state, kind, version, Core.Bits64{low, high}, split(body, ':', "", []))
    case Mount.Request{"SET", kind, version, low, high, body}:
      fields("SET", state, kind, version, Core.Bits64{low, high}, split(body, ':', "", []))
    case _: deny(state, "REQUEST")

def parsed(request: Maybe<&2, Mount.Request>, state: State) -> Step:
  match request:
    case None{}: deny(state, "FRAME")
    case Some{request}: command(request, state)

def dispatch_checked(available: Bool, +state: State, line: String) -> Step:
  match available:
    case False{}: Step{state, Reply{"DENY", 0n, "EXHAUSTED"}}
    case True{}:
      State{sequence, count, finished, pending} = state
      parsed(Mount.parse(line), State{(sequence + 1n : Nat), count, finished, pending})

def dispatch(+state: State, line: String) -> Step:
  State{sequence, _, _, _} = state
  dispatch_checked(Sync.sequence_available(sequence), state, line)
