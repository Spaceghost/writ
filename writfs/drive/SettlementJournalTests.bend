import Base
import ../../Test.bend as Test
import ./Checkout.bend as Checkout
import ./CheckoutTests.bend as Fixture
import ./SettlementJournal.bend as Journal

# Synthetic journal inputs. No provider or payment witness is present.
def live(digest: U32) -> Checkout.Offer:
  Fixture.offer(Fixture.folder(digest))
def request(authorization: U32, facilitator: U32, digest: U32, buyer: Nat, invocation: Nat) -> Journal.Request:
  Journal.Request{Fixture.identity(authorization), Fixture.identity(facilitator), Checkout.Quote{3n, buyer, invocation, live(digest), 75n}}
def original() -> Journal.Request:
  request(30, 40, 10, 4n, 5n)
def prepared() -> Maybe<&2, Journal.Record>:
  Journal.prepare(original(), live(10), 4n, 5n, 50n)
def dispatched(prior: Maybe<&2, Journal.Record>, expected: Journal.Request, offer: Checkout.Offer, now: Nat) -> Maybe<&2, Journal.Record>:
  do Maybe<&2, Journal.Record>:
    state : Journal.Record <- prior
    next : Journal.Record <- Journal.begin_dispatch(state, expected, offer, 4n, 5n, now)
    return next
def pending() -> Maybe<&2, Journal.Record>:
  dispatched(prepared(), original(), live(10), 51n)
def observed(prior: Maybe<&2, Journal.Record>, reported: Journal.Request, receipt: U32) -> Maybe<&2, Journal.Record>:
  do Maybe<&2, Journal.Record>:
    state : Journal.Record <- prior
    next : Journal.Record <- Journal.observe(state, Journal.Observation{reported, Fixture.identity(receipt)})
    return next
def refused(result: Maybe<&2, Journal.Record>) -> Bool:
  match result:
    case None{}: True{}
    case Some{_}: False{}
def lookup(result: Maybe<&2, Journal.Record>) -> Maybe<&2, Journal.Request>:
  do Maybe<&2, Journal.Request>:
    state : Journal.Record <- result
    prior : Journal.Request <- Journal.reconcile(state)
    return prior
def matching(result: Maybe<&2, Journal.Request>) -> Bool:
  match result:
    case Some{value}: Journal.same_request(original(), value)
    case None{}: False{}
def confirmed(result: Maybe<&2, Journal.Record>) -> Bool:
  match result:
    case Some{Journal.Observed{value, receipt}}:
      Journal.same_request(original(), value) && Journal.nonzero(receipt)
    case _: False{}

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(Bool.not(refused(prepared())), "a live quote can prepare a settlement record")
    Test.check(refused(Journal.prepare(request(0, 40, 10, 4n, 5n), live(10), 4n, 5n, 50n)) &&
      refused(Journal.prepare(request(30, 0, 10, 4n, 5n), live(10), 4n, 5n, 50n)), "settlement preparation requires a bound authorization and facilitator")
    Test.check(refused(Journal.prepare(original(), live(10), 8n, 5n, 50n)) &&
      refused(Journal.prepare(original(), live(10), 4n, 8n, 50n)), "settlement preparation requires the exact buyer and invocation")
    Test.check(refused(dispatched(prepared(), original(), live(11), 51n)), "dispatch rechecks the current folder snapshot")
    Test.check(refused(dispatched(prepared(), original(), live(10), 75n)), "dispatch cannot start after quote expiry")
    Test.check(refused(dispatched(prepared(), request(31, 40, 10, 4n, 5n), live(10), 51n)), "dispatch must use the exact recorded authorization")
    Test.check(Bool.not(matching(lookup(prepared()))) && matching(lookup(pending())), "only an unresolved dispatch is available for reconciliation")
    Test.check(refused(dispatched(pending(), original(), live(10), 52n)), "an unresolved dispatch cannot authorize a second submission")
    Test.check(refused(observed(prepared(), original(), 70)), "a prepared record cannot settle before the dispatch transition")
    Test.check(refused(observed(pending(), request(31, 40, 10, 4n, 5n), 70)) &&
      refused(observed(pending(), request(30, 41, 10, 4n, 5n), 70)), "settlement observation must match authorization and facilitator")
    Test.check(refused(observed(pending(), request(30, 40, 11, 4n, 5n), 70)) &&
      refused(observed(pending(), request(30, 40, 10, 4n, 6n), 70)), "settlement observation cannot bind another folder or invocation")
    Test.check(refused(observed(pending(), original(), 0)), "settlement observation requires receipt evidence")
    Test.check(confirmed(observed(pending(), original(), 70)), "matching settlement can be recorded after dispatch")
    Test.check(refused(observed(observed(pending(), original(), 70), original(), 71)) &&
      Bool.not(matching(lookup(observed(pending(), original(), 70)))), "recorded settlement cannot accept another observation or reconcile again")
    IO.print("ALL SETTLEMENT JOURNAL MODEL TESTS PASSED")
