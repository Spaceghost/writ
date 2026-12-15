import Base
import ../../Test.bend as Test
import ./Catalog.bend as C
import ./Exchange.bend as X
import ./MarketTests.bend as Market

# Synthetic already-authenticated keys and time. Native probes separately
# exercise the process challenge and signatures over exact request bytes.
def key() -> String:
  "a59fe17c317ef6f12f810058ff4faaaab84ec3c0635f70f032daa345024ceb76"

def other() -> String:
  "ec9a7bd6e2bea640d41b4c83d8c6fb247326fc3beb9fe300566e15276f1d67db"

def link(seq: String, public_key: String, count: String) -> String:
  seq ++ "\tLINK\t1\t1\t" ++ public_key ++ "\t" ++ count ++ "\tPUBLIC"

def approve() -> String:
  link("1", key(), "2")

def active() -> C.State:
  Market.step(Market.subscribed(), 1, 60, approve(), "")

def first() -> C.State:
  X.next(X.push(active(), key(), 61, "PUSH\t1\t3\t1", "6162"))

def done() -> C.State:
  X.next(X.push(first(), key(), 62, "PUSH\t1\t3\t2", "6263"))

def rejected(+state: C.State, signer: String, at: U32, header: String) -> Bool:
  +change = X.push(state, signer, at, header, "61")
  Market.unchanged(change, state, "UNAVAILABLE") &&
    String.eq(X.source_info(X.next(change), key(), 65, 1), X.source_info(state, key(), 65, 1))

def limited() -> Bool:
  +second = done()
  U32.is_eq(X.current(second), 5) && U32.is_eq(Market.count(second), 2) &&
    Nat.is_eq(Market.fee(second, 1), 1008n) && Nat.is_eq(Market.fee(second, 2), 992n) &&
    String.eq(X.inbox(second, 2, 1), "6162") && String.eq(X.inbox(second, 2, 2), "6263") &&
    String.eq(X.source_info(second, key(), 63, 1), "") && rejected(second, key(), 63, "PUSH\t1\t3\t3") &&
    String.eq(X.status(X.submit(second, 1, 64, "2\tPOST\t1\t3\tPUBLIC", "6465")), "OK")

def renewed() -> Bool:
  +stopped = Market.step(active(), 1, 61, "2\tUNLINK\t1\t3", "")
  +renewed = Market.step(stopped, 1, 62, link("3", key(), "1"), "")
  rejected(stopped, key(), 62, "PUSH\t1\t3\t1") &&
    rejected(renewed, key(), 63, "PUSH\t1\t3\t1") &&
    Market.rejected(renewed, 1, "4\tUNLINK\t1\t3", "", "STALE_OFFER") &&
    String.eq(X.status(X.push(renewed, key(), 63, "PUSH\t1\t5\t1", "66")), "OK")

def revoke_late() -> Bool:
  +state = Market.step(first(), 1, 65, "2\tUNLINK\t1\t3", "")
  rejected(state, key(), 66, "PUSH\t1\t3\t2") &&
    U32.is_eq(Market.count(state), 1) && String.eq(X.inbox(state, 2, 1), "6162")

def denied_batch() -> Bool:
  +full = Market.full_shop(active())
  +result = X.push(full, key(), 61, "PUSH\t1\t3\t1", "6162")
  Market.unchanged(result, full, "DELIVERY_REFUSED") &&
    String.eq(X.source_info(X.next(result), key(), 62, 1), "3\t1\t2\t3660")

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(Market.rejected(Market.board(), 2, link("0", key(), "1"), "", "UNAVAILABLE"), "a reader cannot authorize a publisher")
    Test.check(Market.rejected(Market.board(), 1, link("1", "deadbeef", "1"), "", "INVALID_SOURCE") &&
      Market.rejected(Market.board(), 1, approve(), "00", "INVALID_REQUEST"), "malformed grant or hidden bytes cannot authorize a key")
    Test.check(Market.rejected(Market.board(), 1, link("1", key(), "0"), "", "INVALID_SOURCE") &&
      Market.rejected(Market.board(), 1, link("1", key(), "26"), "", "INVALID_SOURCE"), "source count is strictly bounded")
    Test.check(String.eq(X.status(X.submit(Market.board(), 1, 4294963696, approve(), "")), "INVALID_SOURCE"), "source lifetime cannot wrap the clock")
    Test.check(String.eq(X.source_info(active(), key(), 60, 1), "3\t1\t2\t3660") &&
      String.eq(X.source_info(active(), other(), 60, 1), "") && String.eq(X.source_info(active(), key(), 60, 2), ""), "only the approved signer can see its feed cursor")
    Test.check(String.eq(X.view(active(), 2, 60), X.view(Market.subscribed(), 2, 60)), "buyers cannot see the seller signing key or grant")
    Test.check(Market.rejected(active(), 1, link("2", other(), "1"), "", "INVALID_SOURCE") &&
      Market.rejected(active(), 1, "2\tPOST\t1\t1\tPUBLIC", "61", "SOURCE_ACTIVE"), "an active source requires explicit disconnection before replacement or manual posting")
    Test.check(rejected(active(), key(), 61, "BUY\t1\t1\t4") &&
      Market.rejected(active(), 1, "2\tPUSH\t1\t3\t1", "61", "INVALID_REQUEST"), "source and member command sets are disjoint")
    Test.check(rejected(active(), other(), 61, "PUSH\t1\t3\t1") && rejected(active(), key(), 61, "PUSH\t2\t3\t1") &&
      rejected(active(), key(), 61, "PUSH\t1\t4\t1"), "another key, feed or generation cannot append")
    Test.check(rejected(active(), key(), 59, "PUSH\t1\t3\t1") && rejected(active(), key(), 3660, "PUSH\t1\t3\t1") &&
      String.eq(X.status(X.push(active(), key(), 3659, "PUSH\t1\t3\t1", "61")), "OK"), "a source is live only on the monotone clock strictly before its deadline")
    Test.check(String.eq(X.source_info(first(), key(), 62, 1), "3\t2\t1\t3660") && rejected(first(), key(), 62, "PUSH\t1\t3\t1"), "replaying a signed update cannot consume another quota or sale")
    Test.check(limited(), "two signed updates charge and deliver exactly twice before manual editing resumes")
    Test.check(renewed(), "a revoked grant stays invalid after the same key is approved again")
    Test.check(revoke_late(), "revocation covers a racing head advancement without recalling the delivered bytes")
    Test.check(rejected(Market.step(active(), 1, 61, "2\tCLOSE\t1\t1", ""), key(), 62, "PUSH\t1\t3\t1"), "closing a feed also revokes the source")
    Test.check(denied_batch(), "a failed delivery preserves source quota and prior head")
    IO.print("ALL EXCHANGE STREAM TESTS PASSED")
