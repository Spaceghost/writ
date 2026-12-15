import Base
import ./Library.bend as I
import ../drive/Model.bend as Drive
import ../../Backplane.bend as B
import ../../Ledger.bend as L
import ../../Negotiation.bend as N
import ../../contrib/rclone/bend/Wire.bend as W
import ../../lib/Sha256.bend as Sha
import ./Delivery.bend as D
import ./Source.bend as S
import ./Tender.bend as P

# Only admitted events build the monitor's state. A publisher supplies one
# original public sample at a time or selects an authorized Drive version.
# There is no transition for changing a published listing's terms.
type Member is Data:
  Member{slot: U32, name: String, sequence: U32, drive: Drive.State}

type Terms is Data:
  Terms{id: U32, seller: U32, audience: U32, price: U32, topic: String, title: String, description: String}

type Update is Data:
  Update{version: U32, time: U32, size: U32, digest: B.ArtifactId, body: String, asset: I.Asset}

type Feed is Data:
  Feed{terms: Terms, head: Update, live: Bool, source: S.Grant}

type Order is Data:
  Order{feed: U32, seller: U32, buyer: U32, price: U32, remaining: U32, until: U32}

type Method is Data:
  Manual{}
  Recurring{}
  Award{request: U32}
  External{paid: P.Payment}

type Receipt is Data:
  Receipt{invoice: D.Invoice, time: U32, method: Method, item: Update,
    session: N.Session, expense: L.State, intent: B.WriteIntent}

type Book is Data:
  Book{count: U32, credits: L.State, receipts: List<&2, Receipt>, desk: P.Desk}

# A request is a public expression of demand. Replies name only existing
# listings. Neither record is an order, an invoice or a receipt.
type Reply is Data:
  Reply{seller: U32, feed: U32}

type Need is Data:
  Need{id: U32, buyer: U32, topic: String, title: String, detail: String,
    ceiling: U32, until: U32, replies: List<&2, Reply>}

type State is Data:
  State{revision: U32, time: U32, members: List<&2, Member>, feeds: List<&2, Feed>,
    orders: List<&2, Order>, book: Book, needs: List<&2, Need>}

# Change.code is the only indication of success. A refusal always carries
# the exact old state, including the submitter's sequence and all balances.
type Change is Data:
  Change{state: State, code: String}

def printable(text: String) -> Bool:
  match text:
    case SNil{}: True{}
    case SCon{+head, tail}:
      U32.is_ge(Char.to_u32(head), 32) && U32.is_le(Char.to_u32(head), 126) && printable(tail)

def field(+text: String, maximum: U32) -> Bool:
  W.bounded(text, maximum) && printable(text) && Bool.not(String.eq(text, "")) &&
    String.eq(text, String.trim(text))

def topic_ok(+topic: String) -> Bool:
  String.eq(topic, "Environment") || String.eq(topic, "Mobility") ||
    String.eq(topic, "Markets") || String.eq(topic, "Community") || String.eq(topic, "Other")

def known(members: List<&2, Member>, +actor: U32) -> Bool:
  match members:
    case []: False{}
    case Member{slot, _, _, _} <> rest: U32.is_eq(slot, actor) || known(rest, actor)

def unique_name(members: List<&2, Member>, +name: String) -> Bool:
  match members:
    case []: True{}
    case Member{_, other, _, _} <> rest: Bool.not(String.eq(other, name)) && unique_name(rest, name)

def valid_roster(members: List<&2, Member>) -> Bool:
  match members:
    case []: True{}
    case Member{slot, +name, _, _} <> +rest:
      D.member(slot) && field(name, 24) && unique_name(rest, name) && valid_roster(rest)

def roster(names: List<&2, String>, +slot: U32) -> List<&2, Member>:
  match names:
    case []: []
    case name <> rest: Member{slot, name, 0, I.personal(slot)} <> roster(rest, (slot + 1 : U32))

def accounts(members: List<&2, Member>) -> L.Accounts:
  match members:
    case []: L.NoAccounts{}
    case Member{slot, _, _, _} <> rest: L.Accounts{L.Account{U32.to_nat(slot), 1000n}, accounts(rest)}

def boot(ok: Bool, +members: List<&2, Member>) -> State:
  match ok:
    case False{}: State{0, 0, [], [], [], Book{0, L.empty(L.NoAccounts{}), [], P.start("", L.NoAccounts{})}, []}
    case True{}: State{0, 0, members, [], [], Book{0, L.empty(accounts(members)), [], P.start("", accounts(members))}, []}

def initial(+names: String) -> State:
  +members = roster(String.split(names, ','), 1)
  boot(W.bounded(names, 199) && known(members, 2) && valid_roster(members), members)

def with_desk(state: State, desk: P.Desk) -> State:
  State{revision, time, members, feeds, orders, Book{n, ledger, items, _}, needs} = state
  State{revision, time, members, feeds, orders, Book{n, ledger, items, desk}, needs}

def desk(state: State) -> P.Desk:
  State{_, _, _, _, _, Book{_, _, _, desk}, _} = state
  desk

def bill(feed: Feed, buyer: U32, price: U32, serial: U32) -> D.Invoice:
  Feed{Terms{id, seller, audience, _, _, _, _}, Update{version, _, _, digest, _, asset}, _, _} = feed
  D.Invoice{id, version, seller, audience, buyer, price, serial, digest, asset}

def expected(members: List<&2, Member>, +actor: U32, +sequence: U32) -> Bool:
  match members:
    case []: False{}
    case Member{slot, _, counter, _} <> rest:
      (U32.is_eq(slot, actor) && U32.is_eq(counter, sequence)) || expected(rest, actor, sequence)

def advance(members: List<&2, Member>, +actor: U32) -> List<&2, Member>:
  match members:
    case []: []
    case Member{+slot, name, +sequence, drive} <> rest:
      Member{slot, name, Bool.pick(U32, U32.is_eq(slot, actor), (sequence + 1 : U32), sequence), drive} <> advance(rest, actor)

def head_version(feed: Feed) -> U32:
  Feed{_, Update{version, _, _, _, _, _}, _, _} = feed
  version

def feed_id(feed: Feed) -> U32:
  Feed{Terms{id, _, _, _, _, _, _}, _, _, _} = feed
  id

def streaming(feed: Feed) -> Bool:
  Feed{_, Update{_, _, _, _, _, asset}, _, _} = feed
  I.stream(asset)

def price(feed: Feed) -> U32:
  Feed{Terms{_, _, _, amount, _, _, _}, _, _, _} = feed
  amount

def drive(members: List<&2, Member>, +actor: U32) -> Maybe<&2, Drive.State>:
  match members:
    case []: None{}
    case Member{slot, _, _, catalog} <> rest:
      Bool.pick(Maybe<&2, Drive.State>, U32.is_eq(slot, actor), Some{catalog}, drive(rest, actor))

def install(members: List<&2, Member>, +actor: U32, +catalog: Drive.State) -> List<&2, Member>:
  match members:
    case []: []
    case Member{+slot, name, seq, prior} <> rest:
      Member{slot, name, seq, Bool.pick(Drive.State, U32.is_eq(slot, actor), catalog, prior)} <>
        install(rest, actor, catalog)

def visible(feed: Feed, +actor: U32) -> Bool:
  Feed{Terms{_, seller, +audience, _, _, _, _}, _, _, _} = feed
  U32.is_eq(seller, actor) || U32.is_eq(audience, 0) || U32.is_eq(audience, actor)

def readable(feed: Feed, +actor: U32) -> Bool:
  Feed{Terms{_, seller, +audience, _, _, _, _}, _, live, _} = feed
  live && U32.is_ne(seller, actor) && (U32.is_eq(audience, 0) || U32.is_eq(audience, actor))

def find(feeds: List<&2, Feed>, +id: U32) -> Maybe<&2, Feed>:
  match feeds:
    case []: None{}
    case +feed <> rest:
      Bool.pick(Maybe<&2, Feed>, U32.is_eq(feed_id(feed), id), Some{feed}, find(rest, id))

def replace(feeds: List<&2, Feed>, +new: Feed) -> List<&2, Feed>:
  match feeds:
    case []: []
    case +old <> rest:
      Bool.pick(Feed, U32.is_eq(feed_id(old), feed_id(new)), new, old) <> replace(rest, new)

def update(+body: String, version: U32, now: U32) -> Maybe<&2, Update>:
  do Maybe<&2, Update>:
    +size : U32 <- W.hex_bytes(body, 4096)
    _ : Unit <- W.require(U32.is_gt(size, 0))
    digest : B.ArtifactId <- Sha.digest_hex(body)
    return Update{version, now, size, digest, body, I.Observation{}}

def balance(book: Book, actor: U32) -> Nat:
  Book{_, credits, _, _} = book
  L.balance(credits, U32.to_nat(actor))

def owns(receipts: List<&2, Receipt>, +id: U32, +version: U32, +buyer: U32) -> Bool:
  match receipts:
    case []: False{}
    case Receipt{D.Invoice{feed, v, _, _, who, _, _, _, _}, _, _, _, _, _, _} <> rest:
      (U32.is_eq(feed, id) && U32.is_eq(v, version) && U32.is_eq(who, buyer)) ||
        owns(rest, id, version, buyer)

# The old receipt remains the only copy even when a seller makes a new
# listing of the same file. Zero is outside both receipt namespaces.
def prior_file(receipts: List<&2, Receipt>, +buyer: U32, +seller: U32, +scope: String) -> U32:
  match receipts:
    case []: 0
    case Receipt{D.Invoice{_, _, owner, _, who, _, serial, _, I.File{_, key, _, _, _, _}}, _, _, _, _, _, _} <> rest:
      Bool.pick(U32, U32.is_eq(owner, seller) && U32.is_eq(who, buyer) && String.eq(key, scope),
        serial, prior_file(rest, buyer, seller, scope))
    case _ <> rest: prior_file(rest, buyer, seller, scope)

def bought(book: Book, +feed: Feed, buyer: U32) -> Bool:
  Book{_, _, receipts, _} = book
  match feed:
    case Feed{Terms{_, seller, _, _, _, _, _}, Update{_, _, _, _, _, I.File{_, key, _, _, _, _}}, _, _}:
      U32.is_gt(prior_file(receipts, buyer, seller, key), 0)
    case _: owns(receipts, feed_id(feed), head_version(feed), buyer)

def matches(order: Order, feed: U32, buyer: U32) -> Bool:
  Order{id, _, agent, _, _, _} = order
  U32.is_eq(id, feed) && U32.is_eq(agent, buyer)

def active(orders: List<&2, Order>, +id: U32, +actor: U32, +now: U32) -> Bool:
  match orders:
    case []: False{}
    case +order <> rest:
      Order{_, _, _, _, _, until} = order
      (matches(order, id, actor) && U32.is_lt(now, until)) || active(rest, id, actor, now)

# buyer zero is reserved for a publisher closing the whole feed.
def remove(orders: List<&2, Order>, +id: U32, +buyer: U32) -> List<&2, Order>:
  match orders:
    case []: []
    case +order <> rest:
      Order{feed, _, who, _, _, _} = order
      +tail = remove(rest, id, buyer)
      Bool.pick(List<&2, Order>, U32.is_eq(id, feed) && (U32.is_eq(buyer, 0) || U32.is_eq(buyer, who)),
        tail, order <> tail)

def current(state: State) -> U32:
  State{revision, _, _, _, _, _, _} = state
  revision

def member(state: State, actor: U32) -> Bool:
  State{_, _, members, _, _, _, _} = state
  known(members, actor)

def status(change: Change) -> String:
  Change{_, code} = change
  code

def next(change: Change) -> State:
  Change{state, _} = change
  state
