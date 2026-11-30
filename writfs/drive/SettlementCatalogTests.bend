import Base
import ../../Ledger.bend as Ledger
import ../../Test.bend as Test
import ./Checkout.bend as Checkout
import ./CheckoutTests.bend as Fixture
import ./SettlementJournal.bend as Journal
import ./SettlementJournalTests.bend as JournalFixture
import ./SettlementCatalog.bend as Catalog

# Trusted-input fixture for two independent invocations on one offer.
def first() -> Journal.Request:
  JournalFixture.original()
def distinct(authorization: U32, invocation: Nat) -> Journal.Request:
  Journal.Request{Fixture.identity(authorization), Fixture.identity(41), Checkout.Quote{7n, 4n, invocation, JournalFixture.live(10), 75n}}
def second() -> Journal.Request:
  distinct(31, 6n)
def reserve_first() -> Maybe<&2, Catalog.State>:
  Catalog.reserve(Catalog.empty(), 0n, first(), JournalFixture.live(10), 4n, 5n, 50n)
def reserve_next(previous: Maybe<&2, Catalog.State>, revision: Nat, request: Journal.Request, invocation: Nat) -> Maybe<&2, Catalog.State>:
  do Maybe<&2, Catalog.State>:
    prior : Catalog.State <- previous
    next : Catalog.State <- Catalog.reserve(prior, revision, request, JournalFixture.live(10), 4n, invocation, 50n)
    return next
def both() -> Maybe<&2, Catalog.State>:
  reserve_next(reserve_first(), 1n, second(), 6n)
def apply(previous: Maybe<&2, Catalog.State>, revision: Nat, change: Catalog.Change) -> Maybe<&2, Catalog.State>:
  do Maybe<&2, Catalog.State>:
    prior : Catalog.State <- previous
    next : Catalog.State <- Catalog.advance(prior, revision, change)
    return next
def dispatch(request: Journal.Request, invocation: Nat) -> Catalog.Change:
  Catalog.Dispatch{request, JournalFixture.live(10), 4n, invocation, 51n}
def resolve(request: Journal.Request, receipt: U32) -> Catalog.Change:
  Catalog.Resolve{Journal.Observation{request, Fixture.identity(receipt)}}
def dispatched_first() -> Maybe<&2, Catalog.State>:
  apply(both(), 2n, dispatch(first(), 5n))
def confirmed_first() -> Maybe<&2, Catalog.State>:
  apply(dispatched_first(), 3n, resolve(first(), 70))
def dispatched_second() -> Maybe<&2, Catalog.State>:
  apply(confirmed_first(), 4n, dispatch(second(), 6n))
def refused(result: Maybe<&2, Catalog.State>) -> Bool:
  match result:
    case None{}: True{}
    case Some{_}: False{}
def revision_is(result: Maybe<&2, Catalog.State>, expected: Nat) -> Bool:
  match result:
    case Some{Catalog.State{rev, _}}: Nat.is_eq(rev, expected)
    case None{}: False{}
def only_first_dispatched(result: Maybe<&2, Catalog.State>) -> Bool:
  match result:
    case Some{Catalog.State{3n, [Journal.Prepared{a}, Journal.Unresolved{b}]}}:
      Journal.same_request(a, second()) && Journal.same_request(b, first())
    case _: False{}
def both_observed(result: Maybe<&2, Catalog.State>) -> Bool:
  match result:
    case Some{Catalog.State{6n, [Journal.Observed{a, _}, Journal.Observed{b, _}]}}:
      Journal.same_request(a, second()) && Journal.same_request(b, first())
    case _: False{}

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(revision_is(reserve_first(), 1n) && revision_is(both(), 2n), "independent settlement reservations advance the exact revision")
    Test.check(refused(reserve_next(reserve_first(), 0n, second(), 6n)), "a stale catalog writer cannot reserve another settlement")
    Test.check(refused(reserve_next(reserve_first(), 1n, distinct(30, 6n), 6n)), "an authorization cannot be reused through another facilitator")
    Test.check(refused(reserve_next(reserve_first(), 1n, distinct(31, 5n), 5n)), "an invocation cannot reserve another authorization")
    Test.check(refused(reserve_next(reserve_first(), 1n, JournalFixture.request(31, 41, 10, 4n, 6n), 6n)), "a quote identifier cannot reserve a second checkout")
    Test.check(refused(Catalog.reserve(Catalog.State{Ledger.max_nat(), []}, Ledger.max_nat(), first(), JournalFixture.live(10), 4n, 5n, 50n)), "a terminal journal revision cannot advance")
    Test.check(only_first_dispatched(dispatched_first()), "dispatch replaces the matching record and preserves another checkout")
    Test.check(refused(apply(both(), 1n, dispatch(first(), 5n))), "dispatch requires the current catalog revision")
    Test.check(refused(apply(both(), 2n, dispatch(JournalFixture.request(99, 40, 10, 4n, 5n), 5n))), "dispatch cannot create an unreserved record")
    Test.check(refused(apply(dispatched_first(), 3n, dispatch(first(), 5n))), "an unresolved catalog record cannot be submitted again")
    Test.check(revision_is(confirmed_first(), 4n), "authenticated observation advances the unresolved record")
    Test.check(refused(apply(dispatched_second(), 5n, resolve(second(), 70))), "the same evidence cannot settle another checkout")
    Test.check(both_observed(apply(dispatched_second(), 5n, resolve(second(), 71))), "independent evidence can settle the second checkout")
    Test.check(refused(reserve_next(confirmed_first(), 4n, distinct(30, 7n), 7n)), "an observed authorization remains reserved against reuse")
    IO.print("ALL SETTLEMENT CATALOG MODEL TESTS PASSED")
