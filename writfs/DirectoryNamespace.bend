import Base
import ../Core.bend as Core
import ./DirectorySync.bend as Sync
import ./Mount.bend as Mount
import ../contrib/rclone/bend/Wire.bend as Wire

# Each directory indexes its folded component names. Missing ancestors can
# retain tombstones. Only live children prevent a directory's removal.
type Node is Data:
  Node{kind: U32, version: U32, live_children: Nat, children: Map<&2, Node>}

type Parent is Data:
  Parent{name: String, directory: Node}

type Place is Data:
  Place{node: Node, parents: List<&2, Parent>}

type State is Data:
  State{sequence: Nat, count: Nat, finished: Bool, root: Node}

type Reply is Data:
  Reply{status: String, value: Nat, detail: String}

type Step is Data:
  Step{state: State, response: Reply}

def missing() -> Node:
  Node{3, 0, 0n, Map.new(&2, Node)}

def initial() -> State:
  State{0n, 0n, False{}, Node{2, 0, 0n, Map.new(&2, Node)}}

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

def child_value(found: Map<&2, Node> & Node) -> Node:
  (_, node) = found
  node

def child(directory: Node, name: String) -> Node:
  Node{_, _, _, children} = directory
  child_value(Map.get(Node, missing(), children, name))

def locate(parts: List<&2, String>, +node: Node, parents: List<&2, Parent>) -> Place:
  match parts:
    case []: Place{node, parents}
    case +name <> rest:
      locate(rest, child(node, name), Parent{name, node} <> parents)

def live(+kind: U32) -> Bool:
  U32.is_eq(kind, 1) || U32.is_eq(kind, 2)

def child_count(count: Nat, before: Bool, after: Bool) -> Nat:
  match before after:
    case False{} True{}: (count + 1n : Nat)
    case True{} False{}: (count - 1n : Nat)
    case _ _: count

def rebuild(parents: List<&2, Parent>, node: Node, before: Bool, after: Bool) -> Node:
  match parents:
    case []: node
    case Parent{name, Node{kind, version, count, children}} <> rest:
      updated = Map.set(&2, Node, children, name, node)
      rebuild(rest, Node{kind, version, child_count(count, before, after), updated}, False{}, False{})

def directory_parent(parents: List<&2, Parent>) -> Bool:
  match parents:
    case Parent{_, Node{2, _, _, _}} <> _: True{}
    case _: False{}

def admitted(allowed: Bool, op: String, +state: State, place: Place, +kind: U32, version: U32) -> Step:
  match allowed op:
    case False{} _: Step{state, Reply{"DENY", 0n, "NAMESPACE"}}
    case True{} "CHECK": Step{state, Reply{"OK", 0n, "NAMESPACE_CHECKED"}}
    case True{} _:
      State{sequence, +count, +finished, _} = state
      Place{Node{+old_kind, _, children, names}, parents} = place
      root = rebuild(parents, Node{kind, version, children, names}, live(old_kind), live(kind))
      +total = Bool.pick(Nat, U32.is_eq(old_kind, 3), (count + 1n : Nat), count)
      response = Bool.pick(Reply, finished, Reply{"OK", 0n, "NAMESPACE_UPDATED"}, Reply{"OK", total, "ENTRY"})
      Step{State{sequence, total, finished, root}, response}

def revision_valid(op: String, finished: Bool, old_kind: U32, +revision: U32, version: U32) -> Bool:
  match op:
    case "ENTRY": Bool.not(finished) && U32.is_eq(old_kind, 3)
    case _: finished && U32.is_lt(revision, 4294967295) && U32.is_eq(version, (revision + 1 : U32))

def checked(+op: String, +state: State, +place: Place, valid_key: Bool, +snapshot: Sync.Snapshot) -> Step:
  State{_, _, finished, _} = state
  Place{Node{old_kind, revision, children, _}, parents} = place
  Sync.Snapshot{+kind, +version, _, _} = snapshot
  allowed = valid_key && revision_valid(op, finished, old_kind, revision, version) &&
    U32.is_gt(version, 0) && Sync.metadata(snapshot) &&
    (U32.is_eq(kind, 0) || directory_parent(parents)) &&
    (U32.is_eq(kind, 2) || Nat.is_eq(children, 0n))
  admitted(allowed, op, state, place, kind, version)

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

def record(op: String, +state: State, key: String, claimed: Maybe<&2, String>, snapshot: Sync.Snapshot) -> Step:
  State{_, _, _, root} = state
  +parts = split(key, '/', "", [])
  valid = valid_components(parts, True{}) && parent_matches(claimed, parts)
  checked(op, state, locate(parts, root, []), valid, snapshot)

def fields(op: String, +state: State, kind: U32, version: U32, size: Core.Bits64, parts: List<&2, String>) -> Step:
  match parts:
    case [key, digest]:
      record(op, state, key, None{}, Sync.Snapshot{kind, version, size, digest})
    case [key, parent, digest]:
      record(op, state, key, Some{parent}, Sync.Snapshot{kind, version, size, digest})
    case _: Step{state, Reply{"DENY", 0n, "FRAME"}}

def command(request: Mount.Request, +state: State) -> Step:
  match request:
    case Mount.Request{"END", 0, 0, 0, 0, "-"}:
      State{sequence, count, finished, entries} = state
      Bool.pick(Step, Bool.not(finished),
        Step{State{sequence, count, True{}, entries}, Reply{"OK", count, "NAMESPACE_VALID"}},
        Step{state, Reply{"DENY", 0n, "FINISHED"}})
    case Mount.Request{"ENTRY", kind, version, low, high, body}:
      fields("ENTRY", state, kind, version, Core.Bits64{low, high}, split(body, ':', "", []))
    case Mount.Request{"CHECK", kind, version, low, high, body}:
      fields("CHECK", state, kind, version, Core.Bits64{low, high}, split(body, ':', "", []))
    case Mount.Request{"SET", kind, version, low, high, body}:
      fields("SET", state, kind, version, Core.Bits64{low, high}, split(body, ':', "", []))
    case _: Step{state, Reply{"DENY", 0n, "REQUEST"}}

def parsed(request: Maybe<&2, Mount.Request>, state: State) -> Step:
  match request:
    case None{}: Step{state, Reply{"DENY", 0n, "FRAME"}}
    case Some{request}: command(request, state)

def dispatch_checked(available: Bool, +state: State, line: String) -> Step:
  match available:
    case False{}: Step{state, Reply{"DENY", 0n, "EXHAUSTED"}}
    case True{}:
      State{sequence, count, finished, root} = state
      parsed(Mount.parse(line), State{(sequence + 1n : Nat), count, finished, root})

def dispatch(+state: State, line: String) -> Step:
  State{sequence, _, _, _} = state
  dispatch_checked(Sync.sequence_available(sequence), state, line)
