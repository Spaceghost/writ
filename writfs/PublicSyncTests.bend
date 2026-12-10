import Base
import ../Test.bend as Test
import ./PublicSync.bend as Sync
import ./Mount.bend as Mount

# Synthetic native facts. Windows smoke tests separately exercise locks,
# persistence, file replacement, USNs and fresh-root hydration.
def abc_hash() -> String:
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

def edit_hash() -> String:
  "88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589"

def init_frame() -> String:
  "WRITFS1\tINIT\t1\t3\t0\t0\t" ++ abc_hash()

def ready() -> Sync.State:
  Sync.next(Sync.dispatch(Sync.initial(), init_frame()))

def prepared() -> Sync.State:
  Sync.next(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t1\t1\t0\t0\t61626364"))

def persisted() -> Sync.State:
  Sync.next(Sync.dispatch(prepared(), "WRITFS1\tPERSISTED\t2\t4\t0\t0\t" ++ edit_hash()))

def marked() -> Sync.State:
  Sync.next(Sync.dispatch(persisted(), "WRITFS1\tMATCH\t2\t0\t0\t0\t61626364"))

def failed() -> Sync.State:
  Sync.next(Sync.dispatch(prepared(), "WRITFS1\tFAILED\t0\t0\t0\t0\t-"))

def result(step: Sync.Step, status: String, value: U32, detail: String) -> Bool:
  Sync.Step{_, Mount.Reply{actual, number, reason}} = step
  String.eq(actual, status) && U32.is_eq(number, value) && String.eq(reason, detail)

def denied(step: Sync.Step) -> Bool:
  Sync.Step{_, Mount.Reply{actual, _, _}} = step
  String.eq(actual, "DENY")

def run(state: Sync.State, body: String) -> Sync.State:
  Sync.next(Sync.dispatch(state, "WRITFS1\t" ++ body))

def stream_read() -> Sync.State:
  run(ready(), "READ_BEGIN\t1\t3\t0\t0\t-")

def split_read() -> Sync.Step:
  Sync.dispatch(run(run(stream_read(), "CHUNK\t0\t0\t0\t0\t61"), "CHUNK\t1\t0\t0\t0\t6263"),
    "WRITFS1\tSTREAM_END\t0\t0\t0\t0\t-")

def stream_prepare() -> Sync.State:
  run(ready(), "PREPARE_BEGIN\t1\t1\t4\t0\t-")

def split_prepare() -> Sync.Step:
  Sync.dispatch(run(run(stream_prepare(), "CHUNK\t0\t0\t0\t0\t6162"), "CHUNK\t2\t0\t0\t0\t6364"),
    "WRITFS1\tSTREAM_END\t0\t0\t0\t0\t-")

# Same low word and digest, different files. Every acknowledgement must bind both length words.
def wide_ready() -> Sync.State:
  run(Sync.initial(), "INIT\t4096\t17\t1\t0\t" ++ abc_hash())

def wide_pending() -> Sync.State:
  run(wide_ready(), "PREPARE_FILE\t4096\t4096\t17\t2\t" ++ edit_hash())

def wide_persisted() -> Sync.State:
  run(wide_pending(), "PERSISTED\t4097\t17\t2\t0\t" ++ edit_hash())

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(result(Sync.dispatch(Sync.initial(), init_frame()), "OK", 1, "LOADED"), "metadata initializes without payload")
    Test.check(result(Sync.dispatch(ready(), "WRITFS1\tLIST\t0\t0\t0\t0\thello.txt"), "OK", 3, abc_hash()), "listing exact name and logical size")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tLIST\t0\t0\t0\t0\t../other")), "namespace escape refused")
    Test.check(denied(Sync.dispatch(ready(), init_frame())), "cannot replace initialized state")
    Test.check(result(Sync.dispatch(ready(), "WRITFS1\tREAD\t1\t0\t0\t0\t616263"), "OK", 3, "READ"), "read exact version and bytes")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tREAD\t2\t0\t0\t0\t616263")), "read wrong version refused")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tREAD\t1\t0\t0\t0\t616264")), "read corrupted bytes refused")
    Test.check(result(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t1\t1\t0\t0\t61626364"), "OK", 2, edit_hash()), "replacement sealed against expected base")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t1\t2\t0\t0\t61626364")), "stale backing head retains edit")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t2\t2\t0\t0\t61626364")), "caller cannot rebase implicitly")
    Test.check(denied(Sync.dispatch(prepared(), "WRITFS1\tPREPARE\t1\t1\t0\t0\t61626364")), "one outstanding writeback")
    Test.check(denied(Sync.dispatch(prepared(), "WRITFS1\tMATCH\t2\t0\t0\t0\t61626364")), "cannot mark before persistence")
    Test.check(denied(Sync.dispatch(prepared(), "WRITFS1\tPERSISTED\t2\t4\t0\t0\t" ++ abc_hash())), "wrong persisted artifact refused")
    Test.check(denied(Sync.dispatch(prepared(), "WRITFS1\tPERSISTED\t3\t4\t0\t0\t" ++ edit_hash())), "wrong persisted version refused")
    Test.check(denied(Sync.dispatch(prepared(), "WRITFS1\tPERSISTED\t2\t3\t0\t0\t" ++ edit_hash())), "wrong persisted size refused")
    Test.check(result(Sync.dispatch(prepared(), "WRITFS1\tPERSISTED\t2\t4\t0\t0\t" ++ edit_hash()), "OK", 2, "PERSISTED"), "persistence advances version")
    Test.check(denied(Sync.dispatch(persisted(), "WRITFS1\tMATCH\t2\t0\t0\t0\t61626365")), "newer local edit cannot be marked in sync")
    Test.check(result(Sync.dispatch(persisted(), "WRITFS1\tMATCH\t2\t0\t0\t0\t61626364"), "OK", 2, "MARK_IN_SYNC"), "exact persisted edit may be marked")
    Test.check(denied(Sync.dispatch(marked(), "WRITFS1\tMATCH\t2\t0\t0\t0\t61626364")), "mark cannot be replayed")
    Test.check(result(Sync.dispatch(failed(), "WRITFS1\tREAD\t1\t0\t0\t0\t616263"), "OK", 3, "READ"), "failed commit preserves old base")
    Test.check(result(Sync.dispatch(failed(), "WRITFS1\tPREPARE\t1\t1\t0\t0\t61626364"), "OK", 2, edit_hash()), "retry uses original expected base")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t1\t1\t0\t0\t0g")), "malformed replacement refused")
    Test.check(result(Sync.dispatch(Sync.initial(), "WRITFS1\tINIT\t1\t1073741825\t0\t0\t" ++ abc_hash()), "OK", 1, "LOADED"), "metadata admits files above one GiB")
    Test.check(denied(Sync.dispatch(Sync.initial(), "WRITFS1\tINIT\t0\t3\t0\t0\t" ++ abc_hash())), "zero version refused")
    Test.check(denied(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t01\t1\t0\t0\t61626364")), "noncanonical version refused")
    Test.check(result(Sync.dispatch(ready(), "WRITFS1\tPREPARE\t1\t1\t0\t0\t"), "OK", 2,
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"), "empty-file save is a real replacement")
    Test.check(denied(Sync.dispatch(persisted(), "WRITFS1\tMATCH\t1\t0\t0\t0\t61626364")), "matching bytes with wrong version cannot mark")
    Test.check(result(Sync.dispatch(Sync.next(Sync.dispatch(persisted(), "WRITFS1\tFAILED\t0\t0\t0\t0\t-")),
      "WRITFS1\tREAD\t2\t0\t0\t0\t61626364"), "OK", 4, "READ"), "mark failure retains confirmed persisted version")
    Test.check(denied(Sync.dispatch(Sync.State{4294967295, 1, Sync.entry(1, 3, abc_hash()), Sync.empty(), Sync.NoInput{}},
      "WRITFS1\tLIST\t0\t0\t0\t0\thello.txt")), "sequence exhaustion denies further effects")
    Test.check(denied(Sync.dispatch(Sync.next(Sync.dispatch(Sync.initial(), "WRITFS1\tINIT\t4294967295\t3\t0\t0\t" ++ abc_hash())),
      "WRITFS1\tPREPARE\t4294967295\t4294967295\t0\t0\t61626364")), "version exhaustion never wraps")
    Test.check(result(split_read(), "OK", 3, "READ"), "chunked read verifies exact pinned payload")
    Test.check(result(split_prepare(), "OK", 2, edit_hash()), "chunked save seals the same digest as one-shot")
    Test.check(denied(Sync.dispatch(stream_read(), "WRITFS1\tCHUNK\t1\t0\t0\t0\t61")),
      "out-of-order chunk refused")
    Test.check(denied(Sync.dispatch(stream_read(), "WRITFS1\tSTREAM_END\t0\t0\t0\t0\t-")),
      "short stream cannot verify")
    Test.check(denied(Sync.dispatch(stream_prepare(), "WRITFS1\tCHUNK\t0\t0\t0\t0\t6162636465")),
      "chunk cannot exceed declared length")
    Test.check(denied(Sync.dispatch(stream_prepare(), "WRITFS1\tPERSISTED\t2\t4\t0\t0\t" ++ edit_hash())),
      "incomplete stream cannot acknowledge persistence")
    Test.check(result(Sync.dispatch(wide_ready(), "WRITFS1\tSTAT\t4096\t17\t1\t0\thello.txt"), "OK", 4096, abc_hash()), "wide stat pins revision and full byte count")
    Test.check(denied(Sync.dispatch(wide_ready(), "WRITFS1\tREAD_FILE\t4096\t17\t0\t0\t" ++ abc_hash())), "short read cannot alias a wide file")
    Test.check(denied(Sync.dispatch(wide_ready(), "WRITFS1\tPREPARE_FILE\t4096\t4097\t17\t2\t" ++ edit_hash())), "stale head refuses a wide save")
    Test.check(denied(Sync.dispatch(wide_pending(), "WRITFS1\tPERSISTED\t4097\t17\t1\t0\t" ++ edit_hash())), "wide persistence binds the high length word")
    Test.check(denied(Sync.dispatch(wide_persisted(), "WRITFS1\tMATCH_FILE\t4097\t17\t2\t0\t" ++ abc_hash())), "wide readback binds the digest")
    Test.check(result(Sync.dispatch(wide_persisted(), "WRITFS1\tMATCH_FILE\t4097\t17\t2\t0\t" ++ edit_hash()), "OK", 4097, "MARK_IN_SYNC"), "exact wide revision can be marked in sync")
    IO.print("ALL PUBLIC SYNC TESTS PASSED")
