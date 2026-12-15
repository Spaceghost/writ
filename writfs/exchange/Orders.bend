import Base
import ../../Ledger.bend as L
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C
import ./Delivery.bend as D
import ./Tender.bend as P
import ./PaymentProof.bend as Proof

# A publication and all admitted deliveries form a single pure transition.
# Expired, exhausted or unaffordable orders are removed. A failure in the
# commit path rejects the batch instead of exposing a partial set of effects.
type Batch is Data:
  Batch{book: C.Book, orders: List<&2, C.Order>}

def record(sale: D.Sale, invoice: D.Invoice, count: U32, now: U32,
    method: C.Method, item: C.Update, receipts: List<&2, C.Receipt>, desk: P.Desk) -> C.Book:
  D.Sale{ledger, session, expense, intent} = sale
  C.Book{count, ledger, C.Receipt{invoice, now, method, item, session, expense, intent} <> receipts, desk}

def capacity(book: C.Book) -> Bool:
  C.Book{count, _, _, _} = book
  U32.is_lt(count, 256)

def invoice(method: C.Method, +feed: C.Feed, buyer: U32, next: U32) -> D.Invoice:
  match method:
    case C.External{P.Payment{P.Ticket{D.Invoice{_, _, _, _, _, cents, serial, _, _}, _, _, _, _}, _, _}}:
      C.bill(feed, buyer, cents, serial)
    case _: C.bill(feed, buyer, C.price(feed), next)

def funding(method: C.Method, desk: P.Desk, invoice: D.Invoice, now: U32) -> Maybe<&2, D.Funding>:
  match method:
    case C.External{payment}: Proof.funding(desk, payment, invoice, now)
    case _: Some{D.Local{}}

# Every sale enters here. Local receipts use the next book count. A settled
# ticket instead uses its previously allocated invocation above 20000.
# Neither can buy the same item twice for one inbox.
def purchase(+book: C.Book, +feed: C.Feed, +buyer: U32, +now: U32, +method: C.Method) -> Maybe<&2, C.Book>:
  C.Book{count, credits, receipts, +desk} = book
  C.Feed{_, item, _, _} = feed
  do Maybe<&2, C.Book>:
    _ : Unit <- W.require(capacity(book) && C.readable(feed, buyer) && Bool.not(C.bought(book, feed, buyer)))
    +next : U32 = (count + 1 : U32)
    +charge : D.Invoice = invoice(method, feed, buyer, next)
    approved : D.Funding <- funding(method, desk, charge, now)
    sale : D.Sale <- D.funded(charge, credits, D.registry(charge), approved)
    return record(sale, charge, next, now, method, item, receipts, desk)

def keep(batch: Batch, order: C.Order) -> Batch:
  Batch{book, tail} = batch
  Batch{book, order <> tail}

def after_sale(left: U32, book: C.Book, orders: List<&2, C.Order>,
    feed: U32, seller: U32, buyer: U32, price: U32, until: U32) -> Batch:
  match left:
    case 1: Batch{book, orders}
    case n: Batch{book, C.Order{feed, seller, buyer, price, (n - 1 : U32), until} <> orders}

def fill(can_pay: Bool, batch: Batch, order: C.Order, feed: C.Feed, now: U32) -> Maybe<&2, Batch>:
  match can_pay:
    case False{}: Some{batch}
    case True{}:
      Batch{book, orders} = batch
      C.Order{id, seller, +buyer, price, left, until} = order
      do Maybe<&2, Batch>:
        updated : C.Book <- purchase(book, feed, buyer, now, C.Recurring{})
        return after_sale(left, updated, orders, id, seller, buyer, price, until)

def apply(same: Bool, +batch: Batch, +order: C.Order, +feed: C.Feed, now: U32) -> Maybe<&2, Batch>:
  match same:
    case False{}: Some{keep(batch, order)}
    case True{}:
      Batch{book, _} = batch
      C.Order{_, seller, buyer, +price, +left, _} = order
      C.Feed{C.Terms{_, current, _, amount, _, _, _}, _, _, _} = feed
      do Maybe<&2, Batch>:
        _ : Unit <- W.require(U32.is_eq(seller, current) && U32.is_eq(price, amount) && U32.is_gt(left, 0))
        result : Batch <- fill(Nat.is_ge(C.balance(book, buyer), U32.to_nat(price)), batch, order, feed, now)
        return result

def active(live: Bool, tail: Maybe<&2, Batch>, order: C.Order, same: Bool, feed: C.Feed, now: U32) -> Maybe<&2, Batch>:
  match live:
    case False{}: tail
    case True{}:
      match tail:
        case None{}: None{}
        case Some{batch}: apply(same, batch, order, feed, now)

def distribute(orders: List<&2, C.Order>, +feed: C.Feed, book: C.Book, +now: U32) -> Maybe<&2, Batch>:
  match orders:
    case []: Some{Batch{book, []}}
    case +order <> rest:
      C.Order{id, _, _, _, _, until} = order
      active(U32.is_lt(now, until), distribute(rest, feed, book, now), order, U32.is_eq(id, C.feed_id(feed)), feed, now)
