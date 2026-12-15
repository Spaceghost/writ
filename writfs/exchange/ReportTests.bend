import Base
import ../../Test.bend as Test
import ../../Ledger.bend as L
import ./BountyTests.bend as Bounty
import ./MarketTests.bend as Market
import ./StreamTests.bend as Stream
import ./Catalog.bend as C
import ./Exchange.bend as X
import ./Report.bend as R

# Synthetic committed event headers for the same three pilot workflows.
def history(commands: List<&2, String>, previous: R.Activity) -> R.Activity:
  match commands:
    case []: previous
    case header <> rest: history(rest, X.report_event(previous, header))

def events(commands: List<&2, String>) -> R.Activity:
  history(commands, X.report_start())

def orders() -> Bool:
  rows = events([Market.create("4", "0"), "0\tFOLLOW\t1\t1\t4\t2", Stream.approve(),
    "PUSH\t1\t3\t1", "PUSH\t1\t3\t2"])
  +text = X.report(Stream.done(), rows, 100)
  String.contains(text, "paying_buyers\t1\nrepeat_paying_buyers\t1\nearning_sellers\t1\n") &&
    String.contains(text, "active_sources\t0\nactive_orders\t0\nsigned_updates\t2\n") &&
    String.contains(text, "automatic_deliveries\t2\ncredits_traded\t8\ncredits_issued\t4000\ncredits_available\t4000\n") &&
    Bool.not(String.contains(text, "Mara")) && Bool.not(String.contains(text, "Cedar")) &&
    Bool.not(String.contains(text, Stream.key()))

def demand() -> R.Activity:
  events([Market.create("12", "0"), Bounty.need("0", "20"), "1\tANSWER\t2\t1\t1"])

def holds() -> Bool:
  +prior = Bounty.answered()
  +open = X.report(prior, demand(), 100)
  +expired = X.report(prior, demand(), 86460)
  +close = {"1\tWITHDRAW\t2" : String}
  +canceled = X.report(Market.step(prior, 2, 200, close, ""), X.report_event(demand(), close), 200)
  String.contains(open, "bounties_expired\t0\nbounties_open\t1\n") &&
    String.contains(open, "credits_available\t3980\ncredits_reserved\t20\n") &&
    String.contains(expired, "bounties_expired\t1\nbounties_open\t0\n") &&
    String.contains(expired, "credits_available\t4000\ncredits_reserved\t0\n") &&
    String.contains(canceled, "bounties_canceled\t1\nbounties_expired\t0\n") &&
    String.contains(canceled, "credits_available\t4000\ncredits_reserved\t0\n")

def responses() -> Bool:
  answered = history([Market.create("16", "2"), "1\tANSWER\t2\t2\t1", Bounty.award()], demand())
  +text = X.report(Bounty.winner(), answered, 101)
  String.contains(text, "bounties_posted\t1\nbounties_ever_answered\t1\nbounties_awarded\t1\n") &&
    String.contains(text, "paying_buyers\t1\nrepeat_paying_buyers\t0\nearning_sellers\t1\n") &&
    String.contains(text, "credits_traded\t12\ncredits_issued\t4000\ncredits_available\t4000\ncredits_reserved\t0\n")

def free() -> Bool:
  sale = Market.step(Market.opened("0", "2"), 2, 100, "0\tBUY\t1\t1\t0", "")
  +text = X.report(sale, events([Market.create("0", "2"), "0\tBUY\t1\t1\t0"]), 100)
  String.contains(text, "paying_buyers\t0\nrepeat_paying_buyers\t0\nearning_sellers\t0\n") &&
    String.contains(text, "paid_deliveries\t0\nfree_deliveries\t1\n")

def invalid(state: C.State) -> C.State:
  C.State{rev, last, members, feeds, orders, C.Book{n, _, items, desk}, needs} = state
  C.State{rev, last, members, feeds, orders, C.Book{n, L.empty(L.NoAccounts{}), items, desk}, needs}

def capacity() -> Bool:
  +close = {"1\tCLOSE\t1\t1" : String}
  +text = X.report(Market.step(Market.bought(), 1, 53, close, ""),
    events([Market.create("4", "0"), "0\tBUY\t1\t1\t4", close]), 55)
  String.contains(text, "events_remaining\t1021\nlistings_remaining\t47\ndeliveries_remaining\t255\n") &&
    String.contains(text, "open_feeds\t0\n")

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(orders(), "two paid automatic deliveries count one repeat buyer without leaking names, title or key")
    Test.check(holds(), "open, canceled and expired requests reconcile against available and reserved credits")
    Test.check(responses(), "two replies count one answered request and a single settled award")
    Test.check(free(), "free copies do not inflate paid participation")
    Test.check(capacity(), "closed and purchased listings count against pilot capacity")
    Test.check(String.eq(X.report(Bounty.answered(), X.report_start(), 100), "") &&
      String.eq(X.report(Bounty.answered(), demand(), 50), "") &&
      String.eq(X.report(invalid(Bounty.answered()), demand(), 100), "") &&
      String.eq(X.report(invalid(Market.start()), X.report_start(), 100), ""),
      "missing history, regressed time and inconsistent accounting suppress the report")
    IO.print("ALL EXCHANGE REPORT TESTS PASSED")
