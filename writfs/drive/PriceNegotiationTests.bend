import Base
import ../../Test.bend as Test
import ./Checkout.bend as Checkout
import ./CheckoutTests.bend as Fixture
import ./PriceNegotiation.bend as Negotiation

# These identities and terms exercise the transitions without an issuer.
def terms(digest: U32) -> Negotiation.Terms:
  Negotiation.Terms{Fixture.offer(Fixture.folder(digest)), 4n, 5n}

def proposal(amount: Nat) -> Maybe<&2, Negotiation.State>:
  Negotiation.propose(terms(10), 1n, 20n, amount)

def counter(state: Maybe<&2, Negotiation.State>, turn: Negotiation.Turn, amount: Nat) -> Maybe<&2, Negotiation.State>:
  do Maybe<&2, Negotiation.State>:
    value : Negotiation.State <- state
    next : Negotiation.State <- Negotiation.counter(terms(10), value, turn, amount)
    return next

def accept(state: Maybe<&2, Negotiation.State>, live: Negotiation.Terms, turn: Negotiation.Turn) -> Maybe<&2, Negotiation.State>:
  do Maybe<&2, Negotiation.State>:
    value : Negotiation.State <- state
    next : Negotiation.State <- Negotiation.accept(live, value, turn, 81n, 82n)
    return next

def countered() -> Maybe<&2, Negotiation.State>:
  counter(proposal(90n), Negotiation.Turn{4n, 1n, 2n, 22n}, 145n)

def agreed() -> Maybe<&2, Negotiation.State>:
  accept(countered(), terms(10), Negotiation.Turn{5n, 2n, 3n, 24n})

def denied(value: Maybe<&2, Negotiation.State>) -> Bool:
  match value:
    case None{}: True{}
    case Some{_}: False{}

def quoted(value: Maybe<&2, Negotiation.State>, amount: Nat) -> Bool:
  match value:
    case Some{Negotiation.Agreed{_, _, Checkout.Quote{81n, 5n, 82n, offer, 100n}}}:
      price : Checkout.Price = Checkout.Price{Fixture.identity(1), Fixture.identity(2), amount}
      Checkout.same_offer(offer, Checkout.Offer{2n, Fixture.folder(10), price, 100n})
    case _: False{}

def current(value: Maybe<&2, Negotiation.State>, live: Negotiation.Terms, buyer: Nat, invocation: Nat, now: Nat) -> Bool:
  match value:
    case Some{state}: Negotiation.current_agreement(live, state, buyer, invocation, now)
    case None{}: False{}

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(denied(proposal(0n)), "a buyer proposal requires a positive amount")
    Test.check(denied(Negotiation.propose(Negotiation.Terms{Fixture.offer(Fixture.folder(10)), 5n, 5n}, 1n, 20n, 125n)), "negotiation requires distinct parties")
    Test.check(denied(Negotiation.propose(terms(10), 1n, 100n, 125n)), "an expired offer cannot open negotiations")
    Test.check(quoted(accept(proposal(150n), terms(10), Negotiation.Turn{4n, 1n, 2n, 22n}), 150n), "seller acceptance quotes the buyer's exact proposal")
    Test.check(denied(accept(proposal(90n), terms(10), Negotiation.Turn{4n, 1n, 2n, 22n})), "seller cannot accept under the configured minimum")
    Test.check(denied(counter(proposal(90n), Negotiation.Turn{4n, 1n, 2n, 22n}, 100n)), "seller cannot counter under the configured minimum")
    Test.check(quoted(agreed(), 145n), "buyer acceptance quotes the seller's exact counteroffer")
    Test.check(denied(accept(proposal(150n), terms(10), Negotiation.Turn{5n, 1n, 2n, 22n})), "the proposal author cannot accept their own price")
    Test.check(denied(accept(proposal(150n), terms(10), Negotiation.Turn{6n, 1n, 2n, 22n})), "an outsider cannot accept the proposal")
    Test.check(denied(accept(countered(), terms(10), Negotiation.Turn{5n, 1n, 3n, 24n})), "a replaced proposal sequence cannot be accepted")
    Test.check(denied(accept(countered(), terms(10), Negotiation.Turn{5n, 2n, 2n, 24n})), "acceptance cannot replay the active sequence")
    Test.check(denied(accept(countered(), terms(10), Negotiation.Turn{5n, 2n, 3n, 21n})), "a backwards clock cannot accept a counteroffer")
    Test.check(denied(accept(countered(), terms(10), Negotiation.Turn{5n, 2n, 3n, 100n})), "counteroffer expires at the exact seller deadline")
    Test.check(denied(accept(countered(), terms(11), Negotiation.Turn{5n, 2n, 3n, 24n})), "changed folders need a separate negotiation")
    Test.check(denied(accept(agreed(), terms(10), Negotiation.Turn{4n, 3n, 4n, 25n})), "a finalized negotiation cannot issue a second quote")
    Test.check(current(agreed(), terms(10), 5n, 82n, 24n), "the buyer can use the exact negotiated checkout")
    Test.check(Bool.not(current(agreed(), terms(10), 4n, 82n, 24n)) && Bool.not(current(agreed(), terms(10), 5n, 83n, 24n)), "agreement cannot be used by the seller or for another invocation")
    Test.check(Bool.not(current(agreed(), terms(11), 5n, 82n, 24n)) && Bool.not(current(agreed(), terms(10), 5n, 82n, 23n)) && Bool.not(current(agreed(), terms(10), 5n, 82n, 100n)), "agreement is invalid outside its accepted time and current terms")
    IO.print("ALL PRICE NEGOTIATION MODEL TESTS PASSED")
