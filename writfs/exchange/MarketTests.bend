import Base
import ../../Test.bend as Test
import ../../lib/Sha256.bend as Sha
import ../../Ledger.bend as L
import ./Catalog.bend as C
import ./Exchange.bend as X

# Synthetic local slots, time and public sample bytes. No external funds.
def start() -> C.State:
  X.initial("Mara,Theo,Inez,Sol")

def create(price: String, who: String) -> String:
  "0\tOPEN\tMobility\tCedar docks\tEmpty docks by hour\t" ++ price ++ "\t" ++ who ++ "\tPUBLIC"

def opened(price: String, who: String) -> C.State:
  X.next(X.submit(start(), 1, 50, create(price, who), "616263"))

def board() -> C.State:
  opened("4", "0")

def fee(state: C.State, actor: U32) -> Nat:
  C.State{_, _, _, _, _, book, _} = state
  C.balance(book, actor)

def unchanged(+change: C.Change, +prior: C.State, code: String) -> Bool:
  +state = X.next(change)
  String.eq(X.status(change), code) && U32.is_eq(X.current(state), X.current(prior)) &&
    String.eq(X.view(state, 1, 200000), X.view(prior, 1, 200000)) &&
    String.eq(X.view(state, 2, 200000), X.view(prior, 2, 200000))

def rejected(+state: C.State, who: U32, request: String, body: String, code: String) -> Bool:
  unchanged(X.submit(state, who, 100, request, body), state, code)

def current(state: C.State, actor: U32, now: U32) -> Bool:
  C.State{_, _, _, _, orders, _, _} = state
  C.active(orders, 1, actor, now)

def count(state: C.State) -> U32:
  C.State{_, _, _, _, _, C.Book{n, _, _, _}, _} = state
  n

def step(state: C.State, actor: U32, now: U32, request: String, body: String) -> C.State:
  X.next(X.submit(state, actor, now, request, body))

def bought() -> C.State:
  step(board(), 2, 52, "0\tBUY\t1\t1\t4", "")

def subscribed() -> C.State:
  step(board(), 2, 55, "0\tFOLLOW\t1\t1\t4\t2", "")

def post(state: C.State, now: U32) -> C.State:
  step(state, 1, now, "1\tPOST\t1\t1\tPUBLIC", "6465")

def complete() -> C.State:
  second = post(subscribed(), 56)
  third = step(second, 1, 57, "2\tPOST\t1\t2\tPUBLIC", "6667")
  step(third, 1, 58, "3\tPOST\t1\t3\tPUBLIC", "6869")

def repeated(fuel: Nat, value: String) -> String:
  match fuel:
    case 0n: value
    case 1n+n: repeated(n, "00" ++ value)

def size_limit() -> Bool:
  +body = repeated(4096n, "")
  +state = step(start(), 1, 50, create("0", "0"), body)
  +buyer = step(state, 2, 51, "0\tBUY\t1\t1\t0", "")
  String.eq(X.inbox(buyer, 2, 1), body) &&
    rejected(start(), 1, create("0", "0"), "00" ++ body, "INVALID_REQUEST")

def restricted() -> Bool:
  +state = opened("4", "2")
  +sale = step(state, 2, 51, "0\tBUY\t1\t1\t4", "")
  String.eq(X.view(state, 3, 51), X.view(start(), 3, 51)) &&
    String.eq(X.view(sale, 3, 51), X.view(start(), 3, 51)) &&
    String.eq(X.inbox(sale, 2, 1), "616263") && String.eq(X.inbox(sale, 3, 1), "") &&
    rejected(state, 3, "0\tBUY\t1\t1\t4", "", "UNAVAILABLE") &&
    rejected(state, 3, "0\tFOLLOW\t1\t1\t4\t2", "", "UNAVAILABLE")

def full_cost() -> Bool:
  +state = step(opened("1000", "0"), 2, 51, "0\tBUY\t1\t1\t1000", "")
  +later = post(state, 52)
  Nat.is_eq(fee(later, 1), 2000n) && Nat.is_eq(fee(later, 2), 0n) &&
    rejected(later, 2, "1\tBUY\t1\t2\t1000", "", "INSUFFICIENT_CREDITS") &&
    U32.is_eq(count(later), 1)

def drained() -> Bool:
  state = step(opened("1000", "0"), 2, 51, "0\tFOLLOW\t1\t1\t1000\t1", "")
  drained = step(state, 2, 52, "1\tBUY\t1\t1\t1000", "")
  +later = post(drained, 53)
  Bool.not(current(later, 2, 53)) && Nat.is_eq(fee(later, 2), 0n) &&
    U32.is_eq(count(later), 1) && U32.is_eq(X.current(later), 4)

def multiple() -> Bool:
  state = step(subscribed(), 3, 55, "0\tFOLLOW\t1\t1\t4\t1", "")
  +both = post(state, 56)
  U32.is_eq(count(both), 2) && Nat.is_eq(fee(both, 1), 1008n) &&
    Nat.is_eq(fee(both, 2), 996n) && Nat.is_eq(fee(both, 3), 996n) &&
    String.eq(X.inbox(both, 2, 1), "6465") && String.eq(X.inbox(both, 3, 2), "6465") &&
    String.eq(X.inbox(both, 3, 1), "") && current(both, 2, 56) && Bool.not(current(both, 3, 56))

def closed() -> Bool:
  state = step(bought(), 2, 56, "1\tFOLLOW\t1\t1\t4\t2", "")
  +stopped = step(state, 1, 60, "1\tCLOSE\t1\t1", "")
  Bool.not(current(stopped, 2, 60)) && rejected(stopped, 3, "0\tBUY\t1\t1\t4", "", "UNAVAILABLE") &&
    rejected(stopped, 1, "2\tPOST\t1\t1\tPUBLIC", "61", "UNAVAILABLE") &&
    String.eq(X.inbox(stopped, 2, 1), "616263")

def cancelled() -> Bool:
  state = step(subscribed(), 2, 56, "1\tCANCEL\t1", "")
  +later = post(state, 57)
  U32.is_eq(count(later), 0) && Nat.is_eq(fee(later, 1), 1000n) && Bool.not(current(later, 2, 57))

def free_share() -> Bool:
  state = step(opened("0", "2"), 2, 51, "0\tBUY\t1\t1\t0", "")
  order = step(state, 2, 52, "1\tFOLLOW\t1\t1\t0\t1", "")
  +later = post(order, 53)
  String.eq(X.inbox(later, 2, 1), "616263") && String.eq(X.inbox(later, 2, 2), "6465") &&
    Nat.is_eq(fee(later, 1), 1000n) && Nat.is_eq(fee(later, 2), 1000n)

def full_shop(state: C.State) -> C.State:
  C.State{rev, now, members, feeds, orders, C.Book{_, ledger, receipts, desk}, needs} = state
  C.State{rev, now, members, feeds, orders, C.Book{256, ledger, receipts, desk}, needs}

def corrupt(receipt: C.Receipt) -> C.Receipt:
  C.Receipt{invoice, time, automatic, C.Update{v, t, size, digest, _, asset}, session, ledger, intent} = receipt
  C.Receipt{invoice, time, automatic, C.Update{v, t, size, digest, "616264", asset}, session, ledger, intent}

def refuses_substitution(state: C.State) -> Bool:
  match state:
    case C.State{_, _, _, _, _, C.Book{_, credits, [head], desk}, _}: String.eq(X.recover(corrupt(head), 2, desk, credits), "")
    case _: False{}

def deadline() -> Bool:
  +at = post(subscribed(), 86455)
  +before = post(subscribed(), 86454)
  U32.is_eq(count(at), 0) && Bool.not(current(at, 2, 86455)) &&
    U32.is_eq(count(before), 1) && current(before, 2, 86454)

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(X.member(start(), 4) && Bool.not(X.member(start(), 5)), "operator roster fixes the registered local slots")
    Test.check(Bool.not(X.member(X.initial("Mara,Mara"), 1)) && Bool.not(X.member(X.initial("A,B,C,D,E,F,G,H,I"), 1)), "duplicate and excessive member lists cannot initialize")
    Test.check(String.eq(X.view(board(), 0, 60), "") && String.eq(X.view(board(), 9, 60), ""), "unknown slots have no board view")
    Test.check(rejected(start(), 0, create("1", "0"), "61", "STALE_REQUEST"), "unknown member cannot publish")
    Test.check(rejected(start(), 1, "0\tOPEN\tOther\tTitle\tScope\t1\t0", "61", "INVALID_REQUEST"), "publisher must explicitly assert public sample rights")
    Test.check(rejected(start(), 1, create("1", "1"), "61", "INVALID_FEED") && rejected(start(), 1, create("1", "9"), "61", "INVALID_FEED"), "invalid target and self-target are denied")
    Test.check(rejected(start(), 1, create("01", "0"), "61", "INVALID_REQUEST") && rejected(start(), 1, create("1001", "0"), "61", "INVALID_FEED"), "noncanonical and out of range prices are refused")
    Test.check(rejected(start(), 1, "0\tOPEN\tOther\tTitle\tbad\ntext\t0\t0\tPUBLIC", "61", "INVALID_FEED"), "metadata cannot inject additional board records")
    Test.check(rejected(start(), 1, create("1", "0"), "", "INVALID_DATA") && rejected(start(), 1, create("1", "0"), "abz0", "INVALID_DATA"), "empty and malformed payloads are refused")
    Test.check(size_limit(), "exact 4096 byte delivery round trips and one extra byte is rejected")
    Test.check(U32.is_eq(X.current(board()), 1) && U32.is_eq(count(board()), 0), "posting does not deliver or charge")
    Test.check(restricted(), "only the named recipient sees and can collect a directed offer")
    Test.check(rejected(board(), 2, "0\tPOST\t1\t1\tPUBLIC", "61", "UNAVAILABLE") && rejected(board(), 2, "0\tCLOSE\t1\t1", "", "UNAVAILABLE"), "reader cannot post or withdraw for seller")
    Test.check(rejected(board(), 1, "1\tBUY\t1\t1\t4", "", "UNAVAILABLE"), "publisher cannot buy their own listing")
    Test.check(rejected(board(), 2, "0\tBUY\t1\t1\t3", "", "STALE_OFFER"), "amount substitution cannot change the offer")
    Test.check(rejected(board(), 2, "0\tBUY\t1\t1\t4\t1", "", "INVALID_REQUEST") && rejected(board(), 2, "0\tBUY\t1\t1\t4", "61", "INVALID_REQUEST"), "unexpected authority fields and body fail closed")
    Test.check(rejected(post(board(), 52), 2, "0\tBUY\t1\t1\t4", "", "STALE_OFFER"), "new version never substitutes for reviewed purchase")
    Test.check(rejected(post(board(), 52), 1, "2\tPOST\t1\t1\tPUBLIC", "62", "STALE_OFFER"), "publisher cannot append against stale version")
    Test.check(rejected(bought(), 2, "0\tBUY\t1\t1\t4", "", "STALE_REQUEST") && rejected(bought(), 2, "1\tBUY\t1\t1\t4", "", "ALREADY_COLLECTED"), "same request and fresh duplicate cannot charge twice")
    Test.check(String.eq(X.inbox(post(bought(), 56), 2, 1), "616263"), "earlier buyer retains original bytes after feed changes")
    Test.check(String.eq(X.inbox(bought(), 1, 1), "") && String.eq(X.inbox(bought(), 3, 1), ""), "receipt number is insufficient even for seller")
    Test.check(refuses_substitution(bought()), "stored payload substitution fails the sealed artifact check")
    Test.check(full_cost(), "a full-balance sale leaves no credit for a second purchase")
    Test.check(free_share(), "free direct share and free standing order both reach the buyer")
    Test.check(current(subscribed(), 2, 55) && U32.is_eq(count(subscribed()), 0) && Nat.is_eq(fee(subscribed(), 2), 1000n), "enrollment skips the current update and takes no funds")
    Test.check(rejected(subscribed(), 2, "1\tFOLLOW\t1\t1\t4\t1", "", "INVALID_ORDER"), "an existing order cannot silently renew")
    Test.check(rejected(board(), 2, "0\tFOLLOW\t1\t1\t4\t0", "", "INVALID_ORDER") && rejected(board(), 2, "0\tFOLLOW\t1\t1\t4\t26", "", "INVALID_ORDER"), "future orders have a finite positive count")
    Test.check(rejected(opened("500", "0"), 2, "0\tFOLLOW\t1\t1\t500\t3", "", "INSUFFICIENT_CREDITS"), "enrollment checks the full authorized spend")
    Test.check(deadline(), "last eligible second delivers and exact expiry stops without spend")
    Test.check(U32.is_eq(count(complete()), 2) && Nat.is_eq(fee(complete(), 2), 992n) && Bool.not(current(complete(), 2, 58)), "count stops deliveries at the agreed cumulative cost")
    Test.check(String.eq(X.inbox(complete(), 2, 1), "6465") && String.eq(X.inbox(complete(), 2, 2), "6667"), "automatic deliveries retain consecutive authorized versions")
    Test.check(multiple(), "independent orders on one feed pay the same seller without redirecting receipts")
    Test.check(drained(), "unaffordable order stops while publisher still advances")
    Test.check(cancelled(), "reader cancellation stops the next debit")
    Test.check(closed(), "publisher withdrawal stops new sales and keeps already committed inbox items")
    Test.check(rejected(full_shop(subscribed()), 1, "1\tPOST\t1\t1\tPUBLIC", "61", "DELIVERY_REFUSED"), "receipt exhaustion refuses the batch without advancing the head")
    Test.check(unchanged(X.submit(board(), 2, 49, "0\tBUY\t1\t1\t4", ""), board(), "STALE_REQUEST") && String.eq(X.view(board(), 2, 49), ""), "clock before the latest accepted event is refused")
    Test.check(unchanged(X.submit(board(), 2, 4294880896, "0\tFOLLOW\t1\t1\t4\t2", ""), board(), "INVALID_ORDER"), "order lifetime cannot wrap the clock")
    IO.print("ALL EXCHANGE MARKET TESTS PASSED")
