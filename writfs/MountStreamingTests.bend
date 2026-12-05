import Base
import ../Test.bend as Test
import ./Mount.bend as Mount
import ./MountTests.bend as Cases

def send(state: Mount.State, fields: String) -> Mount.Step:
  Mount.dispatch(state, "WRITFS1\t" ++ fields)

def run(state: Mount.State, fields: String) -> Mount.State:
  Mount.next(send(state, fields))

def loading() -> Mount.State:
  run(Mount.initial(), "INIT_BEGIN\t0\t0\t0\t65537\t-")

def finished() -> Mount.Step:
  state = run(loading(), "INIT_CHUNK\t0\t0\t0\t0\t" ++ Cases.doubled(16n, "00"))
  send(run(state, "INIT_CHUNK\t0\t0\t65536\t0\t00"), "INIT_END\t0\t0\t0\t0\t-")

def opened() -> Mount.State:
  ready = Mount.next(finished())
  admitted = Mount.next(Mount.dispatch(ready, Cases.admit_frame()))
  Mount.next(Mount.dispatch(admitted, Cases.open_frame()))

def revoked_load() -> Mount.State:
  Mount.next(Mount.dispatch(loading(), Cases.revoke_frame()))

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(Cases.is_status(send(Mount.initial(), "INIT_BEGIN\t0\t0\t0\t67108865\t-"), "DENY"),
      "Linux stream rejects an excessive fixture before hashing")
    Test.check(Cases.is_status(Mount.dispatch(loading(), Cases.admit_frame()), "DENY"),
      "incomplete stream cannot admit a reader")
    Test.check(Cases.is_status(send(loading(), "INIT_CHUNK\t0\t0\t1\t0\t00"), "DENY"),
      "wrong offset cannot advance initialization")
    Test.check(Cases.is_status(send(loading(), "INIT_END\t0\t0\t0\t0\t-"), "DENY"),
      "short stream cannot register an artifact")
    Test.check(Cases.is_status(send(revoked_load(), "INIT_CHUNK\t0\t0\t0\t0\t00"), "DENY"),
      "revocation closes an unfinished stream")
    Test.check(Cases.result(finished(), "OK", 65537, "3266304f31be278d06c3bd3eb9aa3e00c59bedec0a890de466568b0b90b0e01f"),
      "the full 65537 bytes register the independent digest")
    Test.check(Cases.result(send(opened(), "READ\t1\t1\t65536\t65536\t-"), "OK", 1, "READ"),
      "read crosses legacy file bound and clips at EOF")
    Test.check(Cases.is_status(send(Mount.next(Mount.dispatch(opened(), Cases.revoke_frame())),
      "READ\t1\t1\t65536\t1\t-"), "DENY"), "revocation denies the next chunk on the same handle")
    IO.print("ALL MOUNT STREAMING TESTS PASSED")
