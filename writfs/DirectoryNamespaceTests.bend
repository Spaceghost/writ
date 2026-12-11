import Base
import ./DirectoryNamespace.bend as N
import ./DirectorySync.bend as Sync
import ./Mount.bend as Mount
import ../Test.bend as Test
import ../lib/Sha256.bend as Sha

# Synthetic reads of the private index. The native probe separately exercises
# these transitions using real folded names, stored edges and the private pipe.
type Row is Data:
  Row{kind: U32, revision: U32, children: U32, parent_kind: U32}

def absent(parent_kind: U32) -> Row:
  Row{3, 0, 0, parent_kind}

def ok(step: N.Step) -> Bool:
  N.Step{_, N.Reply{status, _, _}} = step
  String.eq(status, "OK")

def reports(step: N.Step, expected: String) -> Bool:
  N.Step{_, N.Reply{status, _, detail}} = step
  String.eq(status, "OK") && String.eq(detail, expected)

def begin(state: N.State, op: String, kind: U32, version: U32, key: String) -> N.Step:
  N.command(Mount.Request{op, kind, version, 0, 0, key ++ ":" ++ Sync.empty_hash()}, state)

def finish(step: N.Step, address: String, row: Row) -> N.Step:
  Row{kind, revision, children, parent_kind} = row
  N.command(Mount.Request{"FACTS", kind, revision, children, parent_kind, address}, N.next(step))

def observe(state: N.State, op: String, kind: U32, version: U32, key: String, address: String, row: Row) -> N.Step:
  finish(begin(state, op, kind, version, key), address, row)

def entry(kind: U32, key: String, address: String, row: Row) -> N.Step:
  observe(N.initial(), "ENTRY", kind, 1, key, address, row)

def end(state: N.State) -> N.Step:
  N.command(Mount.Request{"END", 0, 0, 0, 0, "-"}, state)

def sealed() -> N.State:
  N.next(end(N.initial()))

def change(op: String, kind: U32, version: U32, key: String, address: String, row: Row) -> N.Step:
  observe(sealed(), op, kind, version, key, address, row)

def fill(left: Nat, +number: U32, state: N.State) -> N.State:
  match left:
    case 0n: state
    case 1n+rest:
      +key = Sha.word_hex(8n, number, "")
      fill(rest, (number + 1 : U32), N.next(observe(state, "ENTRY", 1, 1, key, "-:" ++ key, absent(3))))

def many(step: N.Step) -> Bool:
  N.Step{_, N.Reply{status, count, _}} = step
  String.eq(status, "OK") && Nat.is_eq(count, 4097n)

def deep() -> Bool:
  +part = String.repeat("6100", 250n)
  +parent = String.repeat(part ++ "/", 31n) ++ part
  +frame = "WRITFS1\tENTRY\t0\t1\t0\t0\t" ++ parent ++ "/6200:" ++ Sync.empty_hash()
  +first = finish(N.dispatch(N.initial(), frame), parent ++ ":6200", absent(3))
  ok(first) && Bool.not(ok(finish(N.dispatch(N.next(first), frame), parent ++ ":6200", Row{0, 1, 0, 3})))

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(reports(entry(2, "6100", "-:6100", absent(3)), "STORE_LIVE"), "namespace root folder admitted")
    Test.check(ok(entry(1, "6100/6200", "6100:6200", absent(2))), "namespace nested file has directory parent")
    Test.check(Bool.not(ok(entry(1, "6100", "-:6100", Row{2, 1, 0, 3}))), "namespace rejects duplicate folded key")
    Test.check(Bool.not(ok(entry(1, "6100/6200", "6100:6200", absent(3)))), "namespace rejects missing directory parent")
    Test.check(Bool.not(ok(entry(1, "6100/6200", "6100:6200", absent(1)))), "namespace file cannot contain descendants")
    Test.check(Bool.not(ok(entry(1, "6100/6200", "6100:6200", absent(0)))), "namespace tombstone cannot contain live descendants")
    Test.check(reports(entry(0, "6100/6200", "6100:6200", absent(3)), "STORE_DELETED"), "a retained tombstone has no live parent edge")
    Test.check(Bool.not(ok(entry(1, "zz", "-:zz", absent(3)))), "namespace rejects malformed native identity")
    Test.check(Bool.not(ok(entry(1, "", "-:", absent(3)))), "namespace rejects empty identity")
    Test.check(Bool.not(ok(entry(3, "6100", "-:6100", absent(3)))), "namespace rejects unknown object kind")
    Test.check(many(end(fill(4097n, 0, N.initial()))), "namespace counts and seals 4097 disk observations")
    Test.check(ok(end(N.initial())), "namespace seal confirms complete catalog")
    Test.check(Bool.not(ok(observe(sealed(), "ENTRY", 1, 1, "6200", "-:6200", absent(3)))), "namespace cannot append after seal")
    Test.check(Bool.not(ok(end(sealed()))), "namespace cannot seal twice")
    Test.check(Bool.not(ok(entry(1, "6100/6200", "-:6200", absent(3)))), "namespace child cannot claim root parent")
    Test.check(Bool.not(ok(entry(1, "6200/6300", "6100:6300", absent(2)))), "namespace cannot claim unrelated directory parent")
    Test.check(reports(change("CHECK", 0, 2, "6100", "-:6100", Row{2, 1, 0, 3}), "CHECKPOINT_REQUIRED"), "removing an empty directory fences concurrent children")
    Test.check(reports(change("CHECK", 1, 2, "6100", "-:6100", Row{2, 1, 0, 3}), "CHECKPOINT_REQUIRED"), "replacing a directory also fences its children")
    Test.check(reports(change("CHECK", 0, 2, "6100", "-:6100", Row{1, 1, 0, 3}), "NAMESPACE_CHECKED"), "a file tombstone can append independently")
    Test.check(reports(change("CHECK", 1, 1, "6100/6200", "6100:6200", absent(2)), "NAMESPACE_CHECKED"), "checking a new child emits no store effect")
    Test.check(reports(change("SET", 1, 1, "6100/6200", "6100:6200", absent(2)), "STORE_LIVE"), "committing a new child records its live edge")
    Test.check(Bool.not(ok(change("SET", 0, 2, "6100", "-:6100", Row{2, 1, 1, 3}))), "namespace cannot remove folder with live descendants")
    Test.check(Bool.not(ok(change("SET", 1, 2, "6100", "-:6100", Row{2, 1, 1, 3}))), "namespace cannot replace nonempty folder with file")
    Test.check(Bool.not(ok(change("SET", 1, 1, "6100", "-:6100", Row{2, 1, 0, 3}))), "namespace rejects a folded alias at the old revision")
    Test.check(Bool.not(ok(change("SET", 1, 3, "6100/6200", "6100:6200", absent(2)))), "new entry begins at revision one")
    Test.check(Bool.not(ok(change("SET", 0, 0, "6200", "-:6200", absent(3)))), "publication requires a nonzero revision")
    Test.check(Bool.not(ok(observe(N.initial(), "SET", 1, 1, "6100", "-:6100", absent(3)))), "cannot mutate an unsealed listing")
    Test.check(deep(), "deep folded paths and their indexed addresses cross the wire intact")
    Test.check(ok(change("SET", 0, 2, "6100", "-:6100", Row{2, 1, 0, 3})), "the last child deletion releases the parent directory")
    Test.check(Bool.not(ok(entry(1, "6100/6200", "6100:6300", absent(2)))), "the indexed leaf must match the requested name")
    Test.check(Bool.not(ok(finish(end(N.initial()), "-:6100", absent(3)))), "uncorrelated facts cannot authorize a store")
    Test.check(Bool.not(ok(end(N.next(begin(N.initial(), "ENTRY", 2, 1, "6100"))))), "a pending lookup cannot be sealed")
    Test.check(Bool.not(ok(entry(1, "6100", "-:6100", Row{3, 7, 0, 3}))), "a missing row cannot supply a revision")
    Test.check(Bool.not(ok(change("SET", 0, 1, "6100", "-:6100", Row{2, 4294967295, 0, 3}))), "revision exhaustion cannot wrap")
    Test.check(Bool.not(ok(entry(1, "6100/6200:-", "6100:6200", absent(2)))), "a supplied parent claim must match the path")
    Test.check(String.eq(N.reply(N.dispatch(N.State{4294967295n, (4294967295n + 1n : Nat), False{}, N.Idle{}}, "WRITFS1\tEND\t0\t0\t0\t0\t-")), "WRITFS1\t4294967296\tOK\t4294967296\tNAMESPACE_VALID\n"), "exact counts and sequence cross 32 bits")
    IO.print("36 directory namespace checks passed\n")
