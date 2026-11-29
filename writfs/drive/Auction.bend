import Base
import ./Checkout.bend as Checkout
import ../../contrib/rclone/bend/Wire.bend as Wire

# The offer's price is the reserve. Its expiry bounds the winner's checkout.
type Terms is Data:
  Terms{offer: Checkout.Offer, closes_at: Nat}
type Bid is Data:
  Bid{buyer: Nat, amount: Nat}
type State is Data:
  Open{terms: Terms, last_sequence: Nat, last_time: Nat, high: Maybe<&2, Bid>}
  Closed{terms: Terms, closed_at: Nat, award: Maybe<&2, Checkout.Quote>}

def same_terms(left: Terms, right: Terms) -> Bool:
  Terms{loffer, lclose} = left
  Terms{roffer, rclose} = right
  Checkout.same_offer(loffer, roffer) && Nat.is_eq(lclose, rclose)

# A monitor authenticates the seller and owns the event sequence, time and
# state. Persist each accepted transition against the previous state once.
def open(+terms: Terms, +now: Nat) -> Maybe<&2, State>:
  Terms{+offer, +closes} = terms
  Checkout.Offer{_, _, _, expires} = offer
  do Maybe<&2, State>:
    _ : Unit <- Wire.require(Nat.is_lt(closes, expires) && Checkout.possible(offer, closes, now))
    return Open{terms, 0n, now, None{}}

def prefer(new_is_higher: Bool, first: Bid, next: Bid) -> Maybe<&2, Bid>:
  match new_is_higher:
    case True{}: Some{next}
    case False{}: Some{first}

def highest(old: Maybe<&2, Bid>, +new: Bid) -> Maybe<&2, Bid>:
  match old:
    case None{}: Some{new}
    case Some{+first}:
      Bid{_, first_amount} = first
      Bid{_, next_amount} = new
      prefer(Nat.is_lt(first_amount, next_amount), first, new)

# The first admitted bid wins a tie. Losing bids carry no payment effect.
def admit(live: Terms, state: State, +sequence: Nat, +now: Nat, +bid: Bid) -> Maybe<&2, State>:
  match state:
    case Closed{_, _, _}: None{}
    case Open{+terms, previous, last_time, high}:
      Terms{_, closes} = terms
      Bid{buyer, amount} = bid
      do Maybe<&2, State>:
        _ : Unit <- Wire.require(same_terms(live, terms) && Nat.is_lt(previous, sequence) &&
          Nat.is_le(last_time, now) && Nat.is_lt(now, closes) && Nat.is_lt(0n, buyer) && Nat.is_lt(0n, amount))
        return Open{terms, sequence, now, highest(high, bid)}

def award(eligible: Bool, terms: Terms, +winning: Checkout.Offer, buyer: Nat, id: Nat, invocation: Nat, +now: Nat) -> Maybe<&2, State>:
  match eligible:
    case False{}: Some{Closed{terms, now, None{}}}
    case True{}:
      Checkout.Offer{_, _, _, +expires} = winning
      do Maybe<&2, State>:
        quote : Checkout.Quote <- Checkout.fixed_quote(winning, id, buyer, invocation, expires, now)
        return Closed{terms, now, Some{quote}}

def finish(+terms: Terms, high: Maybe<&2, Bid>, id: Nat, invocation: Nat, +now: Nat) -> Maybe<&2, State>:
  Terms{Checkout.Offer{generation, resource, Checkout.Price{asset, payee, reserve}, +expires}, _} = terms
  match high:
    case None{}: Some{Closed{terms, now, None{}}}
    case Some{Bid{buyer, +amount}}:
      winning : Checkout.Offer = Checkout.Offer{generation, resource, Checkout.Price{asset, payee, amount}, expires}
      award(Nat.is_le(reserve, amount) && Nat.is_lt(now, expires), terms, winning, buyer, id, invocation, now)

# Allocate the quote identifier and invocation in the trusted monitor.
# Persist the closed state and its optional quote before exposing a result.
def close(live: Terms, state: State, +now: Nat, id: Nat, invocation: Nat) -> Maybe<&2, State>:
  match state:
    case Closed{_, _, _}: None{}
    case Open{+terms, _, _, high}:
      Terms{_, closes} = terms
      do Maybe<&2, State>:
        _ : Unit <- Wire.require(same_terms(live, terms) && Nat.is_le(closes, now))
        result : State <- finish(terms, high, id, invocation, now)
        return result

# Test the persisted award against live settings and the checkout request.
def current_award(live: Terms, state: State, buyer: Nat, invocation: Nat, +now: Nat) -> Bool:
  match state:
    case Closed{terms, closed_at, Some{+quote}}:
      Checkout.Quote{_, _, _, offer, _} = quote
      same_terms(live, terms) && Nat.is_le(closed_at, now) && Checkout.current_quote(offer, quote, buyer, invocation, now)
    case _: False{}
