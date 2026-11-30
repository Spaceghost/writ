import Base
import ./Checkout.bend as Checkout
import ../../contrib/rclone/bend/Wire.bend as Wire

# In negotiated terms, the offer's nominal price is the seller's minimum.
type Terms is Data:
  Terms{minimum: Checkout.Offer, seller: Nat, buyer: Nat}
type Proposal is Data:
  Proposal{author: Nat, sequence: Nat, proposed_at: Nat, amount: Nat}
type Turn is Data:
  Turn{actor: Nat, expected: Nat, sequence: Nat, now: Nat}
type State is Data:
  Pending{terms: Terms, current: Proposal}
  Agreed{terms: Terms, accepted_at: Nat, quote: Checkout.Quote}

def same_terms(left: Terms, right: Terms) -> Bool:
  Terms{lo, ls, lb} = left
  Terms{ro, rs, rb} = right
  Checkout.same_offer(lo, ro) && Nat.is_eq(ls, rs) && Nat.is_eq(lb, rb)

# The monitor authenticates the buyer and supplies the seller's live terms,
# trusted time and sequence. Persist accepted transitions exactly once.
def propose(+terms: Terms, +sequence: Nat, +now: Nat, +amount: Nat) -> Maybe<&2, State>:
  Terms{+minimum, +seller, +buyer} = terms
  Checkout.Offer{_, _, _, expires} = minimum
  do Maybe<&2, State>:
    _ : Unit <- Wire.require(Nat.is_lt(0n, amount) && Nat.is_lt(0n, sequence) &&
      Nat.is_lt(0n, seller) && Nat.is_lt(0n, buyer) && Bool.not(Nat.is_eq(seller, buyer)) &&
      Checkout.possible(minimum, expires, now))
    return Pending{terms, Proposal{buyer, sequence, now, amount}}

def other_party(+actor: Nat, author: Nat, seller: Nat, buyer: Nat) -> Bool:
  Bool.not(Nat.is_eq(actor, author)) && (Nat.is_eq(actor, seller) || Nat.is_eq(actor, buyer))

def turn_ready(live: Terms, +terms: Terms, proposal: Proposal, turn: Turn) -> Bool:
  Terms{Checkout.Offer{_, _, _, expires}, seller, buyer} = terms
  Proposal{author, +previous, proposed_at, _} = proposal
  Turn{actor, expected, sequence, +now} = turn
  same_terms(live, terms) && Nat.is_eq(expected, previous) && Nat.is_lt(previous, sequence) &&
    Nat.is_le(proposed_at, now) && Nat.is_lt(now, expires) && other_party(actor, author, seller, buyer)

def allowed_counter(terms: Terms, actor: Nat, +amount: Nat) -> Bool:
  Terms{Checkout.Offer{_, _, Checkout.Price{_, _, minimum}, _}, _, buyer} = terms
  Nat.is_lt(0n, amount) && (Nat.is_eq(actor, buyer) || Nat.is_le(minimum, amount))

# Countering replaces the current proposal. Only the other party can respond.
def counter(live: Terms, state: State, +turn: Turn, +amount: Nat) -> Maybe<&2, State>:
  match state:
    case Agreed{_, _, _}: None{}
    case Pending{+terms, current}:
      Turn{+actor, _, sequence, now} = turn
      do Maybe<&2, State>:
        _ : Unit <- Wire.require(turn_ready(live, terms, current, turn) && allowed_counter(terms, actor, amount))
        return Pending{terms, Proposal{actor, sequence, now, amount}}

def seal(+terms: Terms, +amount: Nat, id: Nat, invocation: Nat, +now: Nat) -> Maybe<&2, State>:
  Terms{Checkout.Offer{generation, resource, Checkout.Price{asset, payee, minimum}, +expires}, _, buyer} = terms
  do Maybe<&2, State>:
    _ : Unit <- Wire.require(Nat.is_le(minimum, amount))
    quote : Checkout.Quote <- Checkout.fixed_quote(
      Checkout.Offer{generation, resource, Checkout.Price{asset, payee, amount}, expires}, id, buyer, invocation, expires, now)
    return Agreed{terms, now, quote}

# Accept the current proposal at its exact sequence and amount. The quote
# always names the buyer, regardless of which participant accepted.
def accept(live: Terms, state: State, +turn: Turn, id: Nat, invocation: Nat) -> Maybe<&2, State>:
  match state:
    case Agreed{_, _, _}: None{}
    case Pending{+terms, +current}:
      Proposal{_, _, _, amount} = current
      Turn{_, _, _, now} = turn
      do Maybe<&2, State>:
        _ : Unit <- Wire.require(turn_ready(live, terms, current, turn))
        agreed : State <- seal(terms, amount, id, invocation, now)
        return agreed

# A monitor verifies the durable agreement against its current seller terms
# before offering checkout. Agreement alone carries no payment or release.
def current_agreement(live: Terms, state: State, buyer: Nat, invocation: Nat, +now: Nat) -> Bool:
  match state:
    case Agreed{terms, accepted_at, +quote}:
      Checkout.Quote{_, _, _, offer, _} = quote
      same_terms(live, terms) && Nat.is_le(accepted_at, now) && Checkout.current_quote(offer, quote, buyer, invocation, now)
    case Pending{_, _}: False{}
