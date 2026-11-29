import Base
import ../../Test.bend as Test
import ./Checkout.bend as Checkout
import ./CheckoutTests.bend as Fixture
import ./Auction.bend as Auction

# Synthetic monitor inputs. No bids are funded, recorded or transmitted.
def terms(digest: U32) -> Auction.Terms:
  Auction.Terms{Fixture.offer(Fixture.folder(digest)), 70n}

def opened() -> Maybe<&2, Auction.State>:
  Auction.open(terms(10), 20n)

def bid(state: Maybe<&2, Auction.State>, buyer: Nat, amount: Nat, sequence: Nat, now: Nat) -> Maybe<&2, Auction.State>:
  do Maybe<&2, Auction.State>:
    value : Auction.State <- state
    next : Auction.State <- Auction.admit(terms(10), value, sequence, now, Auction.Bid{buyer, amount})
    return next

def close(state: Maybe<&2, Auction.State>, live: Auction.Terms, now: Nat) -> Maybe<&2, Auction.State>:
  do Maybe<&2, Auction.State>:
    value : Auction.State <- state
    next : Auction.State <- Auction.close(live, value, now, 81n, 82n)
    return next

def absent(state: Maybe<&2, Auction.State>) -> Bool:
  match state:
    case None{}: True{}
    case Some{_}: False{}

def unsold(state: Maybe<&2, Auction.State>) -> Bool:
  match state:
    case Some{Auction.Closed{_, _, None{}}}: True{}
    case _: False{}

def awarded(state: Maybe<&2, Auction.State>, buyer: Nat, amount: Nat) -> Bool:
  match state:
    case Some{Auction.Closed{_, _, Some{Checkout.Quote{81n, winner, 82n, offer, 100n}}}}:
      price : Checkout.Price = Checkout.Price{Fixture.identity(1), Fixture.identity(2), amount}
      Nat.is_eq(winner, buyer) && Checkout.same_offer(offer, Checkout.Offer{2n, Fixture.folder(10), price, 100n})
    case _: False{}

def valid(state: Maybe<&2, Auction.State>, live: Auction.Terms, buyer: Nat, invocation: Nat, now: Nat) -> Bool:
  match state:
    case Some{value}: Auction.current_award(live, value, buyer, invocation, now)
    case None{}: False{}

def first() -> Maybe<&2, Auction.State>:
  bid(opened(), 5n, 150n, 1n, 30n)

def winner() -> Maybe<&2, Auction.State>:
  close(bid(first(), 6n, 200n, 2n, 30n), terms(10), 70n)

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(absent(Auction.open(terms(10), 70n)), "an auction must open before its deadline")
    Test.check(absent(Auction.open(Auction.Terms{Fixture.offer(Fixture.folder(10)), 100n}, 20n)), "auction settings must leave time for winner checkout")
    Test.check(absent(bid(opened(), 0n, 150n, 1n, 30n)) && absent(bid(opened(), 5n, 0n, 1n, 30n)), "auction refuses missing buyer identity and zero bids")
    Test.check(absent(bid(first(), 6n, 200n, 1n, 30n)), "auction refuses a replayed bid sequence")
    Test.check(absent(bid(first(), 6n, 200n, 2n, 29n)), "auction refuses a backwards clock")
    Test.check(absent(bid(first(), 6n, 200n, 2n, 70n)), "auction refuses bids at its deadline")
    Test.check(absent(close(first(), terms(10), 69n)), "auction cannot close early")
    Test.check(absent(close(first(), terms(11), 70n)), "a changed folder cannot receive the original auction award")
    Test.check(unsold(close(opened(), terms(10), 70n)), "auction with no bids closes without a quote")
    Test.check(unsold(close(bid(opened(), 5n, 124n, 1n, 30n), terms(10), 70n)), "auction below reserve closes without a quote")
    Test.check(awarded(close(bid(opened(), 5n, 125n, 1n, 30n), terms(10), 70n), 5n, 125n), "a bid equal to the reserve can win")
    Test.check(awarded(close(bid(first(), 6n, 150n, 2n, 30n), terms(10), 70n), 5n, 150n), "first admitted bidder wins a tie at the same clock time")
    Test.check(awarded(winner(), 6n, 200n), "highest bid becomes a quote for its buyer and exact folder snapshot")
    Test.check(unsold(close(first(), terms(10), 100n)), "auction cannot create an award after its checkout window")
    Test.check(absent(close(winner(), terms(10), 71n)) && absent(bid(winner(), 6n, 201n, 3n, 71n)), "closed auction cannot accept more bids or mint a second quote")
    Test.check(valid(winner(), terms(10), 6n, 82n, 71n), "winning buyer can use the exact current quote")
    Test.check(Bool.not(valid(close(first(), terms(10), 71n), terms(10), 5n, 82n, 70n)), "award cannot be used before its recorded closing time")
    Test.check(Bool.not(valid(winner(), terms(10), 5n, 82n, 71n)) && Bool.not(valid(winner(), terms(10), 6n, 83n, 71n)), "auction quote refuses a losing bidder or another invocation")
    Test.check(Bool.not(valid(winner(), terms(11), 6n, 82n, 71n)) && Bool.not(valid(winner(), terms(10), 6n, 82n, 100n)), "changed terms or expiry invalidate the award")
    IO.print("ALL AUCTION MODEL TESTS PASSED")
