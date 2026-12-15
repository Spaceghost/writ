import Base
import ../../Test.bend as Test
import ../../Ledger.bend as L
import ./Exchange.bend as X
import ./Catalog.bend as C
import ./MarketTests.bend as M
import ./PaymentTests.bend as P
import ./FileTests.bend as F
import ./StreamTests.bend as S
import ./History.bend as H

# The workspace identity and measured artifact here are synthetic.
# Native receipt tests independently check the actual Ed25519 signatures.
def file() -> C.State:
  +pending = P.file_quote()
  X.next(P.file_charge(pending, P.signed(pending, 20004), 3, F.abc()))

def statements() -> Bool:
  +prior = file()
  +sold = M.step(prior, 1, 110, "3\tCLOSE\t1\t1", "")
  +text = X.statement(sold, 2, 20004)
  U32.is_eq(X.current(sold), 6) && String.eq(X.statement(prior, 1, 20004), text) &&
    String.eq(X.statement(sold, 3, 20004), "") && String.eq(X.statement(sold, 0, 20004), "") &&
    String.eq(X.statement(sold, 2, 1), "") && String.eq(X.statement(P.file_quote(), 2, 20004), "") &&
    String.eq(X.statement(P.unrecorded(sold), 2, 20004), "") &&
    String.contains(text, "Asset\tdrive\tlocal\tdocks.csv\nSeller\t1\tMara\nBuyer\t2\tTheo\n") &&
    String.contains(text, "Payment\tx402\t105\ttest-usd-cents\t") && Bool.not(String.contains(text, P.wallet()))

def verify() -> Bool:
  +statement = X.statement(file(), 2, 20004)
  X.check_statement(F.abc(), F.abc(), statement, 3, F.abc()) &&
    Bool.not(X.check_statement(F.changed(), F.abc(), statement, 3, F.abc())) &&
    Bool.not(X.check_statement(F.changed(), F.changed(), statement, 3, F.abc())) &&
    Bool.not(X.check_statement(F.abc(), F.abc(), statement, 4, F.abc())) &&
    Bool.not(X.check_statement(F.abc(), F.abc(), statement, 3, F.changed())) &&
    Bool.not(X.check_statement(F.abc(), F.abc(), statement ++ "\n", 3, F.abc())) &&
    Bool.not(X.check_statement(F.abc(), F.abc(), "", 3, F.abc()))

def wiped(state: C.State) -> C.State:
  C.State{revision, at, members, feeds, orders, C.Book{n, _, receipts, desk}, needs} = state
  C.State{revision, at, members, feeds, orders, C.Book{n, L.empty(L.NoAccounts{}), receipts, desk}, needs}

def credits() -> Bool:
  +sold = M.step(P.priced(F.abc()), 2, 100, "0\tBUY\t1\t1\t4", "")
  +text = X.statement(sold, 2, 1)
  String.contains(text, "Published\t50\nDelivered\t100\nOrder\tsingle\nPayment\tcredits\t4\tcredits\t-\n") &&
    String.eq(X.statement(wiped(sold), 1, 1), "") && String.eq(X.inbox(wiped(sold), 2, 1), "") &&
    String.eq(X.inbox(sold, 2, 1), "616263") && String.eq(X.statement(M.bought(), 2, 1), "")

def confirmation() -> Bool:
  +pending = P.due()
  proof = P.confirmed(P.payee(pending, 20003), F.changed())
  +sold = X.next(P.submit(pending, 2, 120, P.confirm(), proof))
  +found = X.confirmation(sold, F.changed())
  String.eq(X.confirmation(pending, F.changed()), "") && String.eq(X.confirmation(sold, F.abc()), "") &&
    String.eq(X.confirmation(P.bought(), F.abc()), "") &&
    String.starts_with(found, "Confirmed\t20003\t2\t1\t105\t1\t1\t120\t") &&
    String.contains(found, X.transaction_id(sold, 2, 20003)) && Bool.not(String.contains(found, F.changed()))

def page(before: H.Page, state: C.State, buyer: U32, id: U32) -> H.Page:
  X.history_line(before, F.abc(), F.abc(), X.statement(state, buyer, id), 3, F.abc())

def history() -> Bool:
  order = M.step(P.opened(F.abc(), "0"), 2, 51, "0\tFOLLOW\t1\t1\t4\t2", "")
  first = M.step(order, 1, 52, "1\tPOST\t1\t1\tPUBLIC", "616263")
  second = M.step(first, 1, 53, "2\tPOST\t1\t2\tPUBLIC", "616263")
  +state = M.step(second, 3, 54, "0\tBUY\t1\t3\t4", "")
  +start = page(X.history_start(), state, 2, 1)
  +both = page(start, state, 2, 2)
  +wrong = page(start, state, 3, 3)
  U32.is_eq(X.history_count(start), 1) && U32.is_eq(X.history_count(both), 2) &&
    U32.is_eq(X.history_count(page(start, state, 2, 1)), 0) &&
    U32.is_eq(X.history_count(page(both, state, 2, 1)), 0) && U32.is_eq(X.history_count(wrong), 0) &&
    U32.is_eq(X.history_count(page(wrong, state, 2, 2)), 0) &&
    U32.is_eq(X.history_count(page(X.history_start(), file(), 2, 20004)), 0)

def pages(fuel: Nat, prior: H.Page, +version: U32) -> H.Page:
  match fuel:
    case 0n: prior
    case 1n+n: pages(n, H.advance(prior, Some{H.Entry{"station", version, 2, 2}}), (version + 1 : U32))

def boundaries() -> Bool:
  +before = pages(24n, X.history_start(), 1)
  +end = H.advance(before, Some{H.Entry{"station", 28, 2, 3}})
  U32.is_eq(X.history_count(end), 25) && U32.is_eq(X.history_count(pages(1n, end, 29)), 0) &&
    U32.is_eq(X.history_count(H.advance(before, Some{H.Entry{"station", 28, 1, 2}})), 0) &&
    U32.is_eq(X.history_count(H.advance(before, Some{H.Entry{"other", 28, 2, 3}})), 0)

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(statements(), "only the two parties can request a statement of a committed sale after withdrawal")
    Test.check(verify(), "authenticated receipt text requires a matching independent issuer, exact size and artifact")
    Test.check(credits(), "a credit statement retains original times and fails without the settled debit")
    Test.check(confirmation(), "an opaque reference finds only its committed invoice and payment identity")
    Test.check(history(), "signed reading pages reject other buyers, duplicate or reversed versions, and Drive receipts")
    Test.check(boundaries(), "one page holds 25 ordered copies with gaps, stable scope and monotone times")
    Test.check(Bool.not(X.device_allowed(S.approve(), "")) &&
      X.device_allowed("1\tFOLLOW\t1\t1\t4\t2", "") && Bool.not(X.device_allowed("1\tCONFIRM\t20003", "")),
      "device sessions cannot pair publishers or submit operator instructions")
    IO.print("ALL EXCHANGE RECEIPT TESTS PASSED")
