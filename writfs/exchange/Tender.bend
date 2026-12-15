import Base
import ../../Ledger.bend as L
import ../../Backplane.bend as B
import ../../lib/Sha256.bend as Sha
import ../../contrib/rclone/bend/Wire.bend as W
import ../drive/Checkout.bend as Checkout
import ../drive/SettlementCatalog.bend as Records
import ./Library.bend as I
import ./Delivery.bend as D
import ./Verify.bend as V

# A seller explicitly adds payment options for this exact version. A buyer
# chooses one. These amounts are test hundredths, never a conversion of the
# credit price, a standing order, or an instruction to send real funds.
type Option is Data:
  Option{listing: U32, version: U32, channels: String, cents: U32}

type Ticket is Data:
  Ticket{invoice: D.Invoice, channel: String, signer: String, destination: String, until: U32}

type Desk is Data:
  Desk{workspace: String, tokens: L.State, records: Records.State,
    prices: List<&2, Option>, pending: List<&2, Ticket>}

type Payment is Data:
  Payment{ticket: Ticket, authorization: B.ArtifactId, receipt: B.ArtifactId}

type Captured is Data:
  Captured{desk: Desk, payment: Payment}

def token_accounts(accounts: L.Accounts) -> L.Accounts:
  match accounts:
    case L.NoAccounts{}: L.NoAccounts{}
    case L.Accounts{L.Account{slot, _}, rest}: L.Accounts{L.Account{slot, 10000n}, token_accounts(rest)}

def start(domain: String, accounts: L.Accounts) -> Desk:
  Desk{domain, L.empty(token_accounts(accounts)), Records.empty(), [], []}

def id(ticket: Ticket) -> U32:
  Ticket{D.Invoice{_, _, _, _, _, _, serial, _, _}, _, _, _, _} = ticket
  serial

def owns(ticket: Ticket, actor: U32) -> Bool:
  Ticket{D.Invoice{_, _, _, _, buyer, _, _, _, _}, _, _, _, _} = ticket
  U32.is_eq(actor, buyer)

def same(+left: D.Invoice, +right: D.Invoice) -> Bool:
  D.Invoice{lf, lv, ls, la, lb, lp, ln, lh, li} = left
  D.Invoice{rf, rv, rs, ra, rb, rp, rn, rh, ri} = right
  U32.is_eq(lf, rf) && U32.is_eq(lv, rv) && U32.is_eq(ls, rs) && U32.is_eq(la, ra) &&
    U32.is_eq(lb, rb) && U32.is_eq(lp, rp) && U32.is_eq(ln, rn) &&
    B.ArtifactId.equal(lh, rh) && V.asset(li, ri)

def address(+text: String) -> Bool:
  String.eq(String.take(text, 2n), "0x") && W.exact_bytes(W.hex_bytes(String.drop(text, 2n), 20), 20)

def enabled(+choices: String, +channel: String) -> Bool:
  (String.eq(channel, "x402") || String.eq(channel, "invoice")) &&
    (String.eq(choices, "both") || String.eq(choices, channel))

def find(options: List<&2, Option>, +feed: U32, +version: U32) -> Maybe<&2, Option>:
  match options:
    case []: None{}
    case +option <> rest:
      Option{id, v, _, _} = option
      Bool.pick(Maybe<&2, Option>, U32.is_eq(id, feed) && U32.is_eq(v, version), Some{option}, find(rest, feed, version))

def option(desk: Desk, listing: U32, version: U32) -> Maybe<&2, Option>:
  Desk{_, _, _, prices, _} = desk
  find(prices, listing, version)

def exclude(options: List<&2, Option>, +listing: U32) -> List<&2, Option>:
  match options:
    case []: []
    case +head <> rest:
      Option{id, _, _, _} = head
      +tail = exclude(rest, listing)
      Bool.pick(List<&2, Option>, U32.is_eq(id, listing), tail, head <> tail)

def supports(option: Maybe<&2, Option>, channel: String, amount: U32) -> Bool:
  match option:
    case None{}: False{}
    case Some{Option{_, _, channels, cents}}: enabled(channels, channel) && U32.is_eq(cents, amount)

def missing(option: Maybe<&2, Option>) -> Bool:
  match option:
    case None{}: True{}
    case _: False{}

def enable(+desk: Desk, +feed: U32, +version: U32, +channels: String, +cents: U32) -> Maybe<&2, Desk>:
  Desk{+workspace, tokens, records, prices, pending} = desk
  do Maybe<&2, Desk>:
    _ : Unit <- W.require(W.token_ok(workspace) && (enabled(channels, "x402") || enabled(channels, "invoice")) &&
      U32.is_gt(cents, 0) && U32.is_le(cents, 10000) && missing(option(desk, feed, version)))
    return Desk{workspace, tokens, records, Option{feed, version, channels, cents} <> exclude(prices, feed), pending}

def lookup(items: List<&2, Ticket>, +serial: U32) -> Maybe<&2, Ticket>:
  match items:
    case []: None{}
    case +head <> rest: Bool.pick(Maybe<&2, Ticket>, U32.is_eq(id(head), serial), Some{head}, lookup(rest, serial))

def get(desk: Desk, serial: U32) -> Maybe<&2, Ticket>:
  Desk{_, _, _, _, pending} = desk
  lookup(pending, serial)

def remove(items: List<&2, Ticket>, +serial: U32) -> List<&2, Ticket>:
  match items:
    case []: []
    case +head <> rest:
      +tail = remove(rest, serial)
      Bool.pick(List<&2, Ticket>, U32.is_eq(id(head), serial), tail, head <> tail)

def expiry(ticket: Ticket) -> U32:
  Ticket{_, _, _, _, until} = ticket
  until

def active(items: List<&2, Ticket>, +now: U32) -> List<&2, Ticket>:
  match items:
    case []: []
    case +head <> rest:
      +tail = active(rest, now)
      Bool.pick(List<&2, Ticket>, U32.is_lt(now, expiry(head)), head <> tail, tail)

def duplicate(items: List<&2, Ticket>, +invoice: D.Invoice) -> Bool:
  match items:
    case []: False{}
    case Ticket{D.Invoice{id, version, _, _, buyer, _, _, _, _}, _, _, _, _} <> rest:
      D.Invoice{listing, head, _, _, actor, _, _, _, _} = invoice
      (U32.is_eq(id, listing) && U32.is_eq(version, head) && U32.is_eq(buyer, actor)) || duplicate(rest, invoice)

def count(items: List<&2, Ticket>, +actor: U32) -> U32:
  match items:
    case []: 0
    case head <> rest: (Bool.pick(U32, owns(head, actor), 1, 0) + count(rest, actor) : U32)

# The signed destination is unique to the entire purchase, including
# workspace, resource and buyer. An unrelated same-price listing cannot
# accept a replay by changing the unsigned HTTP resource metadata.
def destination(domain: String, channel: String, invoice: D.Invoice, signer: String, until: U32) -> String:
  D.Invoice{feed, version, seller, audience, buyer, cents, serial, hash, _} = invoice
  binding = I.identity(String.join(["WRIT-TEST-CHECKOUT1", domain, channel, U32.show(feed), U32.show(version),
    U32.show(seller), U32.show(audience), U32.show(buyer), U32.show(cents), U32.show(serial),
    Sha.artifact_hex(hash), signer, U32.show(until)], "\t"))
  "0x" ++ String.take(binding, 40n)

def issue(+desk: Desk, +invoice: D.Invoice, +channel: String, +signer: String, +now: U32) -> Maybe<&2, Desk>:
  Desk{+domain, tokens, records, prices, items} = desk
  D.Invoice{feed, version, _, _, buyer, cents, +serial, _, _} = invoice
  +pending = active(items, now)
  +token = String.eq(channel, "x402")
  +duration = Bool.pick(U32, token, 300, 86400)
  do Maybe<&2, Desk>:
    _ : Unit <- W.require(W.token_ok(domain) && supports(option(desk, feed, version), channel, cents) &&
      Bool.pick(Bool, token, address(signer), String.eq(signer, "-")) &&
      U32.is_gt(serial, 20000) && U32.is_le(serial, 21024) && U32.is_le(now, (4294967295 - duration : U32)) &&
      U32.is_lt(count(pending, buyer), 4) && Bool.not(duplicate(pending, invoice)))
    +until : U32 = (now + duration : U32)
    payee : String = destination(domain, channel, invoice, signer, until)
    return Desk{domain, tokens, records, prices, Ticket{invoice, channel, signer, payee, until} <> pending}

def cancel(desk: Desk, actor: U32, +serial: U32, now: U32) -> Maybe<&2, Desk>:
  Desk{domain, tokens, records, prices, +pending} = desk
  do Maybe<&2, Desk>:
    +ticket : Ticket <- lookup(pending, serial)
    _ : Unit <- W.require(owns(ticket, actor) && U32.is_lt(now, expiry(ticket)))
    return Desk{domain, tokens, records, prices, remove(pending, serial)}
