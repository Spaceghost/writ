import Base
import ../../Test.bend as Test
import ./Exchange.bend as X
import ./Catalog.bend as C
import ./MarketTests.bend as Market
import ./FileTests.bend as File

# Synthetic buyer demand and two sellers. Bounty ids follow the monotone
# journal revision. Storage responses are tested separately in native probes.
def need(sequence: String, maximum: String) -> String:
  sequence ++ "\tASK\tMobility\tCedar docks\tNeed a station count\t" ++ maximum ++ "\tPUBLIC"

def opened() -> C.State:
  Market.step(Market.opened("12", "0"), 2, 60, need("0", "20"), "")

def answered() -> C.State:
  Market.step(opened(), 1, 61, "1\tANSWER\t2\t1\t1", "")

def two() -> C.State:
  more = Market.step(answered(), 3, 62, Market.create("16", "2"), "6465")
  Market.step(more, 3, 63, "1\tANSWER\t2\t2\t1", "")

def award() -> String:
  "1\tAWARD\t2\t1\t1\t12"

def winner() -> C.State:
  X.next(File.file(two(), 2, award(), 0, ""))

def paid_once() -> Bool:
  +sale = winner()
  U32.is_eq(Market.count(sale), 1) && String.eq(X.inbox(sale, 2, 1), "616263") &&
    Nat.is_eq(Market.fee(sale, 2), 988n) && Nat.is_eq(Market.fee(sale, 1), 1012n) &&
    Nat.is_eq(Market.fee(sale, 3), 1000n) && String.contains(X.view(sale, 2, 101), "\tB2\t") &&
    Bool.not(String.contains(X.view(sale, 2, 101), "\nQ\t")) &&
    File.refused(sale, 2, award(), 0, "") && File.refused(sale, 2, "2\tAWARD\t2\t2\t1\t16", 0, "")

def private_reply() -> Bool:
  +before = Market.step(opened(), 3, 61, need("0", "10"), "")
  +after = Market.step(before, 1, 62, "1\tANSWER\t2\t1\t1", "")
  String.eq(X.view(before, 4, 65), X.view(after, 4, 65)) &&
    String.eq(X.view(before, 3, 65), X.view(after, 3, 65)) &&
    String.contains(X.view(after, 1, 65), "\nA\t2\t1\t1\n") &&
    String.contains(X.view(after, 2, 65), "\nA\t2\t1\t1\n")

def cancellation() -> Bool:
  +end = Market.step(answered(), 2, 62, "1\tWITHDRAW\t2", "")
  Nat.is_eq(Market.fee(end, 2), 1000n) && Market.rejected(end, 2, "2\tWITHDRAW\t2", "", "INVALID_MATCH") &&
    File.refused(end, 2, "2\tAWARD\t2\t1\t1\t12", 0, "")

def expired() -> Bool:
  +before = answered()
  +after = Market.step(before, 2, 86460, need("1", "1000"), "")
  +end = Market.step(after, 2, 86461, "2\tWITHDRAW\t4", "")
  String.contains(X.view(before, 2, 86459), "ME\t2\t1\t980\n") &&
    String.contains(X.view(before, 2, 86460), "ME\t2\t1\t1000\n") &&
    String.eq(X.file_plan(before, 2, 86460, award()), "") &&
    Nat.is_eq(Market.fee(after, 2), 0n) && Nat.is_eq(Market.fee(end, 2), 1000n)

def no_spending() -> Bool:
  +hold = Market.step(Market.opened("12", "0"), 2, 60, need("0", "1000"), "")
  Market.rejected(hold, 2, "1\tBUY\t1\t1\t12", "", "INSUFFICIENT_CREDITS") &&
    Market.rejected(hold, 2, "1\tFOLLOW\t1\t1\t12\t2", "", "INSUFFICIENT_CREDITS") &&
    Market.rejected(hold, 2, need("1", "1"), "", "INVALID_MATCH")

def advertised(invalid: C.State) -> Bool:
  +state = Market.step(invalid, 2, 60, need("0", "20"), "")
  Market.rejected(state, 1, "1\tANSWER\t2\t1\t1", "", "INVALID_MATCH")

def cap() -> Bool:
  second = Market.step(opened(), 2, 61, need("1", "20"), "")
  +third = Market.step(second, 2, 62, need("2", "20"), "")
  Nat.is_eq(Market.fee(third, 2), 940n) &&
    Market.rejected(third, 2, need("3", "20"), "", "INVALID_MATCH")

def current_file() -> C.State:
  asked = Market.step(File.listing(), 2, 100, need("0", "20"), "")
  Market.step(asked, 1, 100, "2\tANSWER\t3\t1\t1", "")

def file_award() -> String:
  "1\tAWARD\t3\t1\t1\t12"

def retained() -> Bool:
  +prior = current_file()
  +failed = X.next(File.file(prior, 2, file_award(), 3, File.changed()))
  +later = X.next(File.file(failed, 2, file_award(), 3, File.abc()))
  String.eq(X.view(prior, 2, 100), X.view(failed, 2, 100)) &&
    Nat.is_eq(Market.fee(failed, 2), 980n) && Nat.is_eq(Market.fee(later, 2), 988n) &&
    File.proof_of_origin(later) && String.eq(X.inbox(later, 2, 1), "FILE\t3\t" ++ File.abc())

def stale() -> Bool:
  +new = Market.step(answered(), 1, 62, "2\tPOST\t1\t1\tPUBLIC", "6667")
  +withdrawn = Market.step(answered(), 1, 62, "2\tRETRACT\t2", "")
  +closed = Market.step(answered(), 1, 62, "2\tCLOSE\t1\t1", "")
  File.refused(new, 2, award(), 0, "") && File.refused(withdrawn, 2, award(), 0, "") &&
    File.refused(closed, 2, award(), 0, "") && String.eq(X.view(withdrawn, 2, 100), X.view(opened(), 2, 100)) &&
    Bool.not(String.contains(X.view(closed, 2, 100), "\nA\t"))

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(Nat.is_eq(Market.fee(opened(), 2), 980n) && Nat.is_eq(Market.fee(answered(), 1), 1000n) &&
      U32.is_eq(Market.count(answered()), 0), "a bounty reserves its full budget without paying a respondent")
    Test.check(no_spending(), "a bounty hold cannot fund an unrelated purchase, order or second bounty")
    Test.check(cap(), "each member can maintain three open bounties")
    Test.check(Market.rejected(Market.start(), 2, need("0", "1001"), "", "INVALID_MATCH") &&
      String.eq(X.status(X.submit(Market.start(), 2, 4294880896, need("0", "1"), "")), "INVALID_MATCH"),
      "bounty budget and deadline cannot overflow")
    Test.check(Market.rejected(opened(), 3, "0\tANSWER\t2\t1\t1", "", "INVALID_MATCH") &&
      Market.rejected(opened(), 1, "1\tANSWER\t2\t1\t2", "", "INVALID_MATCH"), "only the actual seller can suggest a reviewed revision")
    Test.check(advertised(Market.opened("21", "0")) && advertised(Market.opened("12", "3")) &&
      advertised(Market.step(Market.start(), 1, 50, "0\tOPEN\tOther\tRain\tSample\t12\t0\tPUBLIC", "61")),
      "overpriced, misdirected and unrelated answers are denied")
    Test.check(private_reply(), "a private response cannot change the text or ordering of an unrelated board")
    Test.check(Market.rejected(answered(), 1, "2\tWITHDRAW\t2", "", "INVALID_MATCH") &&
      Market.rejected(answered(), 2, "1\tRETRACT\t2", "", "INVALID_MATCH"), "seller and requester cannot cancel on each other's behalf")
    Test.check(File.refused(opened(), 2, award(), 0, "") && File.refused(answered(), 1, "2\tAWARD\t2\t1\t1\t12", 0, "") &&
      File.refused(answered(), 2, "1\tAWARD\t2\t1\t1\t11", 0, ""), "a bounty award requires the buyer, actual reply and exact amount")
    Test.check(paid_once(), "two offers yield one chosen seller, one receipt and return of the unused balance")
    Test.check(stale(), "changed version, retracted answer and closed listing cannot satisfy a stale award")
    Test.check(cancellation(), "only one refund on withdrawal and no later award")
    Test.check(expired(), "at the deadline all reserved credits become available once without a separate command")
    Test.check(retained(), "failed file handoff preserves the full hold until the exact file can commit")
    IO.print("ALL EXCHANGE BOUNTY TESTS PASSED")
