import Base
import ../../Test.bend as Test
import ./Exchange.bend as X
import ./Catalog.bend as C
import ./MarketTests.bend as M

# Saturate a synthetic workspace through the public transitions. No forged
# book counts, issued balances or member sequences are used here.
def create(+n: U32) -> String:
  U32.show(n) ++ "\tOPEN\tMobility\tStation " ++ U32.show(n) ++ "\tCount\t1\t0\tPUBLIC"

def listings(fuel: Nat, state: C.State, +sequence: U32) -> C.State:
  match fuel:
    case 0n: state
    case 1n+n: listings(n, M.step(state, 3, 100, create(sequence), "61"), (sequence + 1 : U32))

def header(+head: U32) -> String:
  U32.show(head) ++ "\tPOST\t1\t" ++ U32.show(head) ++ "\tPUBLIC"

def post(fuel: Nat, state: C.State, +head: U32) -> C.State:
  match fuel:
    case 0n: state
    case 1n+n: post(n, M.step(state, 1, 100, header(head), "62"), (head + 1 : U32))

def follow(state: C.State, sequence: U32, +head: U32, +quantity: U32) -> C.State:
  request = String.join([U32.show(sequence), "FOLLOW", "1", U32.show(head), "1", U32.show(quantity)], "\t")
  post(U32.to_nat(quantity), M.step(state, 2, 100, request, ""), head)

def blocks(fuel: Nat, state: C.State, +sequence: U32, +head: U32) -> C.State:
  match fuel:
    case 0n: follow(state, sequence, head, 5)
    case 1n+n: blocks(n, follow(state, sequence, head, 25), (sequence + 1 : U32), (head + 25 : U32))

def first() -> C.State:
  members = X.initial("A,B,C,D,E,F,G,H")
  first = M.step(members, 1, 100, create(0), M.repeated(4096n, ""))
  listings(47n, first, 0)

def main() -> IO(Unit):
  do IO<Unit>:
    +full : C.State = first()
    Test.check(U32.is_eq(X.current(full), 48) && M.rejected(full, 3, create(47), "61", "INVALID_FEED"),
      "48 distinct live listings and no 49th listing")
    start : C.State = M.step(full, 2, 100, "0\tBUY\t1\t1\t1", "")
    +traded : C.State = blocks(10n, start, 1, 1)
    Test.check(U32.is_eq(X.current(traded), 315) && U32.is_eq(M.count(traded), 256) &&
      Nat.is_eq(M.fee(traded, 1), 1256n) && Nat.is_eq(M.fee(traded, 2), 744n) &&
      String.contains(X.view(traded, 2, 100), "\nR\t256\t1\t256\t1\t2\t1\t100\t1\t1\t"),
      "one manual and 255 automatic deliveries account for every traded credit")
    Test.check(M.rejected(traded, 4, "0\tBUY\t1\t256\t1", "", "DELIVERY_REFUSED") &&
      M.rejected(traded, 4, "0\tFOLLOW\t1\t256\t1\t1", "", "INVALID_ORDER"),
      "at 256 receipts no additional sale or enrollment takes effect")
    +terminal : C.State = post(709n, traded, 256)
    Test.check(U32.is_eq(X.current(terminal), 1024) && M.rejected(terminal, 1, header(965), "63", "FULL"),
      "1,024 accepted events make the workspace read-only")
    Test.check(String.eq(X.inbox(terminal, 2, 1), M.repeated(4096n, "")) &&
      String.eq(X.inbox(terminal, 2, 256), "62") && String.eq(X.inbox(terminal, 8, 1), ""),
      "a full journal retains the first 4 KiB observation and the last copy for their buyer only")
    IO.print("ALL EXCHANGE CAPACITY TESTS PASSED")
