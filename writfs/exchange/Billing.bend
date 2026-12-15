import Base
import ../../Ledger.bend as L
import ../../contrib/rclone/bend/Wire.bend as W
import ../../lib/Sha256.bend as Sha
import ../drive/Checkout.bend as Checkout
import ./Catalog.bend as C
import ./Delivery.bend as D
import ./Orders.bend as O
import ./Tender.bend as P
import ./PaymentProof.bend as Proof

# Only the listing owner can publish additional payment methods. A member
# can request or cancel a ticket, but cannot mark it settled.
type Action is Data:
  Price{listing: U32, version: U32, channels: String, cents: U32}
  Bill{listing: U32, version: U32, channel: String, cents: U32, signer: String}
  Void{serial: U32}

type Approval is Data:
  Approval{listing: C.Feed, staged: C.State, method: C.Method}

def parse(fields: List<&2, String>) -> Maybe<&2, Action>:
  match fields:
    case ["PRICE", id, version, channels, price]:
      do Maybe<&2, Action>:
        listing : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        cents : U32 <- Checkout.parse_price(price)
        return Price{listing, head, channels, cents}
    case ["BILL", id, version, channel, amount, signer]:
      do Maybe<&2, Action>:
        listing : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        cents : U32 <- W.decimal(amount)
        return Bill{listing, head, channel, cents, signer}
    case ["VOID", id]:
      do Maybe<&2, Action>:
        serial : U32 <- W.decimal(id)
        return Void{serial}
    case _: None{}

def edit(found: Maybe<&2, C.Feed>, desk: P.Desk, actor: U32, version: U32, channels: String, cents: U32) -> Maybe<&2, P.Desk>:
  match found:
    case None{}: None{}
    case Some{C.Feed{C.Terms{id, seller, _, price, _, _, _}, C.Update{+head, _, _, _, _, _}, live, _}}:
      do Maybe<&2, P.Desk>:
        _ : Unit <- W.require(live && U32.is_eq(seller, actor) && U32.is_eq(head, version) && U32.is_gt(price, 0))
        next : P.Desk <- P.enable(desk, id, head, channels, cents)
        return next

def live(found: Maybe<&2, C.Feed>, +book: C.Book, +expected: D.Invoice) -> Bool:
  match found:
    case None{}: False{}
    case Some{+feed}:
      D.Invoice{_, _, _, _, +buyer, cents, serial, _, _} = expected
      C.readable(feed, buyer) && Bool.not(C.bought(book, feed, buyer)) && P.same(C.bill(feed, buyer, cents, serial), expected)

def ready(+ticket: P.Ticket, feeds: List<&2, C.Feed>, +book: C.Book, now: U32) -> Bool:
  P.Ticket{+invoice, channel, _, _, until} = ticket
  D.Invoice{+listing, version, _, _, _, cents, _, _, _} = invoice
  C.Book{_, _, _, desk} = book
  U32.is_lt(now, until) && O.capacity(book) && P.supports(P.option(desk, listing, version), channel, cents) &&
    live(C.find(feeds, listing), book, invoice)

def current(pending: List<&2, P.Ticket>, +feeds: List<&2, C.Feed>, +book: C.Book, +now: U32) -> List<&2, P.Ticket>:
  match pending:
    case []: []
    case +ticket <> rest:
      +tail = current(rest, feeds, book, now)
      Bool.pick(List<&2, P.Ticket>, ready(ticket, feeds, book, now), ticket <> tail, tail)

def pruned(desk: P.Desk, feeds: List<&2, C.Feed>, book: C.Book, now: U32) -> P.Desk:
  P.Desk{domain, tokens, records, prices, pending} = desk
  P.Desk{domain, tokens, records, prices, current(pending, feeds, book, now)}

def update(action: Action, state: C.State, +actor: U32, +now: U32) -> Maybe<&2, P.Desk>:
  match action:
    case Price{id, version, channels, cents}:
      C.State{_, _, _, feeds, _, C.Book{_, _, _, desk}, _} = state
      edit(C.find(feeds, id), desk, actor, version, channels, cents)
    case Bill{id, version, channel, cents, signer}:
      C.State{+revision, _, _, +feeds, _, +book, _} = state
      C.Book{_, _, _, desk} = book
      do Maybe<&2, P.Desk>:
        +feed : C.Feed <- C.find(feeds, id)
        _ : Unit <- W.require(O.capacity(book) && C.readable(feed, actor) && U32.is_eq(C.head_version(feed), version) &&
          Bool.not(C.bought(book, feed, actor)) && U32.is_lt(revision, 1024))
        opened : P.Desk <- P.issue(pruned(desk, feeds, book, now), C.bill(feed, actor, cents,
          (20001 + revision : U32)), channel, signer, now)
        return opened
    case Void{serial}:
      P.cancel(C.desk(state), actor, serial, now)

def ticket(state: C.State, actor: U32, +now: U32, serial: U32) -> Maybe<&2, P.Ticket>:
  C.State{revision, last, _, feeds, _, +book, _} = state
  C.Book{_, _, _, desk} = book
  do Maybe<&2, P.Ticket>:
    +target : P.Ticket <- P.get(desk, serial)
    _ : Unit <- W.require(U32.is_lt(revision, 1024) && U32.is_ge(now, last) &&
      P.owns(target, actor) && ready(target, feeds, book, now))
    return target

def required(found: Maybe<&2, P.Ticket>) -> String:
  match found:
    case None{}: ""
    case Some{ticket}: Proof.required(ticket)

def approved(result: P.Captured, state: C.State, feed: C.Feed) -> Approval:
  P.Captured{desk, payment} = result
  Approval{feed, C.with_desk(state, desk), C.External{payment}}

def chosen(target: P.Ticket, record: P.Captured, state: C.State, feeds: List<&2, C.Feed>) -> Maybe<&2, Approval>:
  P.Ticket{D.Invoice{id, _, _, _, _, _, _, _, _}, _, _, _, _} = target
  do Maybe<&2, Approval>:
    feed : C.Feed <- C.find(feeds, id)
    return approved(record, state, feed)

def settle(+state: C.State, +actor: U32, +now: U32, id: U32, proof: String) -> Maybe<&2, Approval>:
  C.State{_, _, _, feeds, _, C.Book{_, _, _, desk}, _} = state
  do Maybe<&2, Approval>:
    +target : P.Ticket <- ticket(state, actor, now, id)
    record : P.Captured <- Proof.capture(desk, target, proof, now)
    result : Approval <- chosen(target, record, state, feeds)
    return result

# This entry point is only invoked after native verification. The operator
# confirms a pending invoice, independent of other buyer actions since issue.
# A token payment additionally requires a fresh buyer sequence.
def authorize(fields: List<&2, String>, +state: C.State, +actor: U32, now: U32, +proof: String) -> Maybe<&2, Approval>:
  match fields:
    case [seq, "PAY", serial]:
      C.State{_, _, members, _, _, _, _} = state
      do Maybe<&2, Approval>:
        number : U32 <- W.decimal(seq)
        id : U32 <- W.decimal(serial)
        _ : Unit <- W.require(C.expected(members, actor, number) && String.starts_with(proof, "exact\t"))
        payment : Approval <- settle(state, actor, now, id, proof)
        return payment
    case [verb, serial]:
      do Maybe<&2, Approval>:
        id : U32 <- W.decimal(serial)
        _ : Unit <- W.require(String.eq(verb, "CONFIRM") && String.starts_with(proof, "confirmed\t"))
        payment : Approval <- settle(state, actor, now, id, proof)
        return payment
    case _: None{}

def price_row(found: Maybe<&2, C.Feed>, option: P.Option, actor: U32) -> String:
  match found:
    case None{}: ""
    case Some{+feed}:
      C.Feed{_, _, live, _} = feed
      P.Option{id, +version, channels, cents} = option
      Bool.pick(String, live && C.visible(feed, actor) && U32.is_eq(C.head_version(feed), version),
        String.join(["E", U32.show(id), U32.show(version), channels, U32.show(cents)], "\t") ++ "\n", "")

def prices(options: List<&2, P.Option>, +feeds: List<&2, C.Feed>, +actor: U32) -> String:
  match options:
    case []: ""
    case +option <> rest:
      P.Option{id, _, _, _} = option
      price_row(C.find(feeds, id), option, actor) ++ prices(rest, feeds, actor)

def ticket_row(target: P.Ticket, +actor: U32) -> String:
  P.Ticket{D.Invoice{id, v, +seller, _, +buyer, cents, serial, _, _}, +method, _, payee, until} = target
  allowed = U32.is_eq(actor, buyer) || (String.eq(method, "invoice") && (U32.is_eq(actor, seller) || U32.is_eq(actor, 0)))
  Bool.pick(String, allowed, String.join(["J", U32.show(serial), U32.show(id), U32.show(v), method,
    U32.show(seller), U32.show(buyer), U32.show(cents), payee, U32.show(until)], "\t") ++ "\n", "")

def pending(tickets: List<&2, P.Ticket>, +actor: U32) -> String:
  match tickets:
    case []: ""
    case head <> rest: ticket_row(head, actor) ++ pending(rest, actor)

def rows(+book: C.Book, +feeds: List<&2, C.Feed>, +actor: U32, now: U32) -> String:
  C.Book{_, _, _, P.Desk{domain, tokens, _, options, tickets}} = book
  Bool.pick(String, W.token_ok(domain), "T\t" ++ Nat.show(L.balance(tokens, U32.to_nat(actor))) ++ "\n" ++
    prices(options, feeds, actor) ++ pending(current(tickets, feeds, book, now), actor), "")

def invoices(state: C.State, +now: U32) -> String:
  C.State{revision, last, _, +feeds, _, +book, _} = state
  C.Book{_, _, _, P.Desk{_, _, _, _, tickets}} = book
  Bool.pick(String, U32.is_ge(now, last) && U32.is_lt(revision, 1024),
    pending(current(tickets, feeds, book, now), 0), "")

def paid(method: C.Method, serial: U32) -> String:
  match method:
    case C.External{P.Payment{P.Ticket{_, channel, _, _, _}, _, proof}}:
      String.join(["P", U32.show(serial), channel, Sha.artifact_hex(proof)], "\t") ++ "\n"
    case _: ""
