import Base
import ../../Ledger.bend as L
import ../../contrib/rclone/bend/Wire.bend as W
import ./Bounties.bend as H
import ./Catalog.bend as C
import ./Delivery.bend as D
import ./Library.bend as I
import ./Source.bend as S
import ./Tender.bend as P

# Operator-only aggregate. Replay the already accepted journal in order.
# This projection has no effect on orders, eligibility or credit transfers.
type Activity is Data:
  Activity{events: U32, posted: U32, canceled: U32, signed: U32, answered: L.Ids}

def empty() -> Activity:
  Activity{0, 0, 0, 0, L.NoIds{}}

def remember(number: Maybe<&2, U32>, +seen: L.Ids) -> L.Ids:
  match number:
    case None{}: seen
    case Some{id}:
      +serial = U32.to_nat(id)
      Bool.pick(L.Ids, L.contains(seen, serial), seen, L.Id{serial, seen})

def member_event(fields: List<&2, String>, next: U32, posted: U32, canceled: U32, signed: U32, answered: L.Ids) -> Activity:
  match fields:
    case ["ASK", _, _, _, _, _]: Activity{next, (posted + 1 : U32), canceled, signed, answered}
    case ["ANSWER", id, _, _]: Activity{next, posted, canceled, signed, remember(W.decimal(id), answered)}
    case ["WITHDRAW", _]: Activity{next, posted, (canceled + 1 : U32), signed, answered}
    case _: Activity{next, posted, canceled, signed, answered}

def count(fields: List<&2, String>, next: U32, posted: U32, canceled: U32, signed: U32, answered: L.Ids) -> Activity:
  match fields:
    case ["PUSH", _, _, _]: Activity{next, posted, canceled, (signed + 1 : U32), answered}
    case _ <> rest: member_event(rest, next, posted, canceled, signed, answered)
    case _: Activity{next, posted, canceled, signed, answered}

def accepted(history: Activity, header: String) -> Activity:
  Activity{n, posted, canceled, signed, answered} = history
  count(String.split(header, '\t'), (n + 1 : U32), posted, canceled, signed, answered)

def ids(entries: L.Ids) -> U32:
  match entries:
    case L.NoIds{}: 0
    case L.Id{_, rest}: (1 + ids(rest) : U32)

def one(condition: Bool) -> U32:
  Bool.pick(U32, condition, 1, 0)

type Supply is Data:
  Supply{files: U32, feeds: U32, sources: U32}

def listing(prior: Supply, +stream: Bool, +live: Bool, connected: Bool) -> Supply:
  Supply{files, feeds, sources} = prior
  Supply{(files + one(live && Bool.not(stream)) : U32), (feeds + one(live && stream) : U32),
    (sources + one(live && connected) : U32)}

def supply(listings: List<&2, C.Feed>, +now: U32) -> Supply:
  match listings:
    case []: Supply{0, 0, 0}
    case C.Feed{_, C.Update{_, _, _, _, _, asset}, live, source} <> rest:
      listing(supply(rest, now), I.stream(asset), live, S.active(source, now))

def following(orders: List<&2, C.Order>, +now: U32) -> U32:
  match orders:
    case []: 0
    case C.Order{_, _, _, _, _, until} <> rest: (one(U32.is_lt(now, until)) + following(rest, now) : U32)

type Volume is Data:
  Volume{credits: Nat, x402: Nat, invoices: Nat}

def trade_value(prior: Volume, value: Nat, method: C.Method) -> Volume:
  Volume{credits, x402, invoices} = prior
  match method:
    case C.External{P.Payment{P.Ticket{_, "x402", _, _, _}, _, _}}:
      Volume{credits, Nat.add(x402, value), invoices}
    case C.External{_}:
      Volume{credits, x402, Nat.add(invoices, value)}
    case _:
      Volume{Nat.add(credits, value), x402, invoices}

type Sales is Data:
  Sales{paid: U32, free: U32, files: U32, recurring: U32, awards: U32, volume: Volume}

def automatic(method: C.Method) -> Bool:
  match method:
    case C.Recurring{}: True{}
    case _: False{}

def awarded(method: C.Method) -> Bool:
  match method:
    case C.Award{_}: True{}
    case _: False{}

def sale(prior: Sales, +amount: U32, asset: I.Asset, +method: C.Method) -> Sales:
  Sales{paid, free, files, recurring, awards, volume} = prior
  Sales{(paid + one(U32.is_gt(amount, 0)) : U32), (free + one(U32.is_eq(amount, 0)) : U32),
    (files + one(Bool.not(I.stream(asset))) : U32), (recurring + one(automatic(method)) : U32),
    (awards + one(awarded(method)) : U32), trade_value(volume, U32.to_nat(amount), method)}

def sales(items: List<&2, C.Receipt>) -> Sales:
  match items:
    case []: Sales{0, 0, 0, 0, 0, Volume{0n, 0n, 0n}}
    case C.Receipt{D.Invoice{_, _, _, _, _, amount, _, _, asset}, _, method, _, _, _, _} <> rest:
      sale(sales(rest), amount, asset, method)

# Count a person once, even when they trade on both sides or buy repeatedly.
type Trades is Data:
  Trades{bought: U32, sold: U32}

def trade(prior: Trades, +paid: Bool, buying: Bool, selling: Bool) -> Trades:
  Trades{bought, sold} = prior
  Trades{(bought + one(paid && buying) : U32), (sold + one(paid && selling) : U32)}

def trades(items: List<&2, C.Receipt>, +actor: U32) -> Trades:
  match items:
    case []: Trades{0, 0}
    case C.Receipt{D.Invoice{_, _, seller, _, buyer, amount, _, _, _}, _, _, _, _, _, _} <> rest:
      trade(trades(rest, actor), U32.is_gt(amount, 0), U32.is_eq(actor, buyer), U32.is_eq(actor, seller))

type Participants is Data:
  Participants{size: U32, buyers: U32, repeat: U32, sellers: U32, available: Nat}

def participant(prior: Participants, activity: Trades, balance: Nat) -> Participants:
  Participants{size, buyers, repeat, sellers, available} = prior
  Trades{+bought, sold} = activity
  Participants{(size + 1 : U32), (buyers + one(U32.is_gt(bought, 0)) : U32),
    (repeat + one(U32.is_gt(bought, 1)) : U32), (sellers + one(U32.is_gt(sold, 0)) : U32),
    Nat.add(available, balance)}

def participants(members: List<&2, C.Member>, +book: C.Book) -> Participants:
  match members:
    case []: Participants{0, 0, 0, 0, 0n}
    case C.Member{+actor, _, _, _} <> rest:
      C.Book{_, _, items, _} = book
      participant(participants(rest, book), trades(items, actor), C.balance(book, actor))

def reserved(holds: L.Holds) -> Nat:
  match holds:
    case L.NoHolds{}: 0n
    case L.Holds{L.Hold{_, _, _, amount, _}, rest}: Nat.add(amount, reserved(rest))

def hold_count(holds: L.Holds) -> Nat:
  match holds:
    case L.NoHolds{}: 0n
    case L.Holds{_, rest}: 1n+hold_count(rest)

def backed(needs: List<&2, C.Need>, +holds: L.Holds, +now: U32) -> Bool:
  match needs:
    case []: True{}
    case C.Need{id, buyer, _, _, _, ceiling, _, _} <> rest:
      +key = H.key(id)
      L.hold_matches(L.hold_find(holds, key), key, U32.to_nat(buyer), U32.to_nat(ceiling), U32.to_nat(now)) &&
        backed(rest, holds, now)

def row(key: String, value: U32) -> String:
  key ++ "\t" ++ U32.show(value) ++ "\n"

def token_total(members: List<&2, C.Member>, +ledger: L.State) -> Nat:
  match members:
    case []: 0n
    case C.Member{actor, _, _, _} <> rest:
      Nat.add(L.balance(ledger, U32.to_nat(actor)), token_total(rest, ledger))

def totals(history: Activity, +revision: U32, supply: Supply, +listed: U32, orders: U32, sales: Sales,
    participants: Participants, +count: U32, +open: U32, +held: Nat, +tokens: Nat, reconciled: Bool) -> String:
  Activity{+events, +posted, +canceled, signed, answered} = history
  Supply{files, streams, sources} = supply
  Sales{+paid, +free, delivered, recurring, +awards, Volume{volume, x402, invoices}} = sales
  Participants{+size, buyers, repeat, sellers, +available} = participants
  +resolved = (awards + canceled + open : U32)
  +replied = ids(answered)
  +issued = Nat.mul(U32.to_nat(size), 1000n)
  valid = reconciled && U32.is_le(revision, 1024) && U32.is_le(listed, 48) && U32.is_le(count, 256) &&
    U32.is_ge(size, 2) && U32.is_eq(revision, events) &&
    U32.is_eq(count, (paid + free : U32)) && U32.is_le(resolved, posted) &&
    U32.is_le(awards, replied) && U32.is_le(replied, posted) && Nat.is_eq(issued, Nat.add(available, held)) &&
    Nat.is_eq(tokens, Nat.mul(U32.to_nat(size), 10000n))
  Bool.pick(String, valid, String.join(["WRIT-EXCHANGE-REPORT1\n", row("events", events), row("members", size),
    row("events_remaining", (1024 - revision : U32)), row("listings_remaining", (48 - listed : U32)),
    row("deliveries_remaining", (256 - count : U32)),
    row("open_file_listings", files), row("open_feeds", streams), row("active_sources", sources),
    row("active_orders", orders), row("signed_updates", signed),
    row("bounties_posted", posted), row("bounties_ever_answered", replied),
    row("bounties_awarded", awards), row("bounties_canceled", canceled),
    row("bounties_expired", (posted - resolved : U32)), row("bounties_open", open),
    row("paying_buyers", buyers), row("repeat_paying_buyers", repeat), row("earning_sellers", sellers),
    row("paid_deliveries", paid), row("free_deliveries", free), row("file_deliveries", delivered),
    row("automatic_deliveries", recurring), "credits_traded\t", Nat.show(volume),
    "\ncredits_issued\t", Nat.show(issued), "\ncredits_available\t", Nat.show(available),
    "\ncredits_reserved\t", Nat.show(held), "\nx402_cents_traded\t", Nat.show(x402),
    "\ninvoice_cents_confirmed\t", Nat.show(invoices), "\ntoken_cents_available\t", Nat.show(tokens), "\n"], ""), "")

# Call with the same trusted clock and expiration projection as the board.
# The totals must reconcile before the operator sees the report.
def summary(state: C.State, history: Activity, +now: U32) -> String:
  C.State{revision, last, +members, +feeds, orders, +book, +needs} = state
  C.Book{count, +ledger, items, desk} = book
  L.State{_, _, +holds, _, _} = ledger
  P.Desk{_, +tokens, _, _, _} = desk
  +open = List.length(&2, C.Need, needs)
  valid = U32.is_ge(now, last) && L.valid(ledger) && L.valid(tokens) &&
    Nat.is_eq(hold_count(holds), open) && backed(needs, holds, now)
  totals(history, revision, supply(feeds, now), U32.from_nat(List.length(&2, C.Feed, feeds)), following(orders, now), sales(items),
    participants(members, book), count, U32.from_nat(open), reserved(holds), token_total(members, tokens), valid)
