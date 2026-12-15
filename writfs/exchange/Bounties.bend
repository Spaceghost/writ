import Base
import ../../Ledger.bend as L
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C
import ./Orders.bend as O
import ./Requests.bend as Q

# A request can reserve credits. A reply can never consume them. The ledger
# keys for bounty holds are disjoint from the 1..256 delivery serials.
type Revision is Data:
  Revision{needs: List<&2, C.Need>, book: C.Book}

def key(id: U32) -> Nat:
  Nat.add(10000n, U32.to_nat(id))

def installed(result: L.Outcome, book: C.Book) -> Maybe<&2, C.Book>:
  match result:
    case L.Rejected{_, _}: None{}
    case L.Applied{credits}:
      C.Book{n, _, receipts, desk} = book
      Some{C.Book{n, credits, receipts, desk}}

def reserve(+book: C.Book, id: U32, actor: U32, amount: U32, +now: U32) -> Maybe<&2, C.Book>:
  C.Book{_, +credits, _, _} = book
  +serial = key(id)
  hold = {L.Hold{serial, serial, U32.to_nat(actor), U32.to_nat(amount), U32.to_nat((now + 86400 : U32))} : L.Hold}
  do Maybe<&2, C.Book>:
    _ : Unit <- W.require(O.capacity(book) && U32.is_le(now, 4294880895))
    next : C.Book <- installed(L.reserve(credits, L.revision(credits), hold, U32.to_nat(now)), book)
    return next

def refund(need: C.Need, +book: C.Book, now: U32) -> Maybe<&2, C.Book>:
  C.Need{id, buyer, _, _, _, maximum, _, _} = need
  C.Book{_, +credits, _, _} = book
  +serial = key(id)
  installed(L.cancel(credits, L.revision(credits), serial, serial,
    U32.to_nat(buyer), U32.to_nat(maximum), U32.to_nat(now)), book)

def expire(due: Bool, +book: C.Book, id: U32, now: U32) -> Maybe<&2, C.Book>:
  match due:
    case False{}: Some{book}
    case True{}:
      C.Book{_, +credits, _, _} = book
      installed(L.expire(credits, L.revision(credits), key(id), U32.to_nat(now)), book)

def clear(needs: List<&2, C.Need>, book: C.Book, +now: U32) -> Maybe<&2, C.Book>:
  match needs:
    case []: Some{book}
    case C.Need{id, _, _, _, _, _, until, _} <> rest:
      do Maybe<&2, C.Book>:
        next : C.Book <- expire(U32.is_ge(now, until), book, id, now)
        result : C.Book <- clear(rest, next, now)
        return result

# Reads project refunds as of trusted time. Only an accepted command
# installs the projection. A refused action must return the original state.
def reconciled(result: Maybe<&2, C.Book>, state: C.State, now: U32) -> C.State:
  match result:
    case None{}: C.boot(False{}, [])
    case Some{book}:
      C.State{revision, last, members, feeds, orders, _, needs} = state
      C.State{revision, last, members, feeds, orders, book, Q.current(needs, now)}

def as_of(+state: C.State, +now: U32) -> C.State:
  C.State{_, _, _, _, _, book, needs} = state
  reconciled(clear(needs, book, now), state, now)

def result(change: C.Change, prior: C.State) -> C.Change:
  C.Change{state, +code} = change
  C.Change{Bool.pick(C.State, String.eq(code, "OK"), state, prior), code}

def funding(action: Q.Action, needs: List<&2, C.Need>, book: C.Book,
    actor: U32, now: U32, serial: U32) -> Maybe<&2, C.Book>:
  match action:
    case Q.Ask{_, _, _, ceiling}: reserve(book, serial, actor, ceiling, now)
    case Q.Withdraw{id}:
      do Maybe<&2, C.Book>:
        need : C.Need <- Q.lookup(needs, id)
        released : C.Book <- refund(need, book, now)
        return released
    case _: Some{book}

def update(+action: Q.Action, state: C.State, +actor: U32, +now: U32) -> Maybe<&2, Revision>:
  C.State{revision, _, _, feeds, _, book, +needs} = state
  +id = (revision + 1 : U32)
  do Maybe<&2, Revision>:
    next : List<&2, C.Need> <- Q.update(action, needs, feeds, actor, now, id)
    changed : C.Book <- funding(action, needs, book, actor, now, id)
    return Revision{next, changed}

def proposed(replies: List<&2, C.Reply>, +seller: U32, +listing: U32) -> Bool:
  match replies:
    case []: False{}
    case C.Reply{owner, feed} <> rest:
      (U32.is_eq(owner, seller) && U32.is_eq(feed, listing)) || proposed(rest, seller, listing)

def proposal(+need: C.Need, +feed: C.Feed, buyer: U32) -> Bool:
  C.Need{_, actor, _, _, _, _, _, replies} = need
  C.Feed{C.Terms{listing, +seller, _, _, _, _, _}, _, _, _} = feed
  U32.is_eq(actor, buyer) && proposed(replies, seller, listing) && Q.eligible(need, feed, seller)

def matches(+need: C.Need, feed: C.Feed, buyer: U32, now: U32) -> Bool:
  C.Need{_, _, _, _, _, _, deadline, _} = need
  U32.is_lt(now, deadline) && proposal(need, feed, buyer)

# Cancel the entire hold provisionally, then use ordinary full-price
# checkout. The unused difference remains with the reader. A failed checkout
# installs neither the refund nor the removal of the bounty.
def select(state: C.State, +id: U32, feed: C.Feed, actor: U32, +now: U32) -> Maybe<&2, C.State>:
  C.State{rev, time, members, feeds, orders, book, +needs} = state
  do Maybe<&2, C.State>:
    +need : C.Need <- Q.lookup(needs, id)
    _ : Unit <- W.require(matches(need, feed, actor, now))
    released : C.Book <- refund(need, book, now)
    return C.State{rev, time, members, feeds, orders, released, Q.remove(needs, id)}
