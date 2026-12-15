import Base
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C
import ./Orders.bend as O
import ./Source.bend as S
import ./Requests.bend as Q
import ./Bounties.bend as H
import ./Billing.bend as Billing
import ./Tender.bend as P

# Requests contain only member choices. The host supplies the authenticated
# slot, trusted seconds and the latest state under its journal write lock.
type Command is Data:
  Publish{topic: String, title: String, description: String, price: U32, audience: U32, body: String}
  Append{id: U32, version: U32, body: String}
  Buy{id: U32, version: U32, price: U32}
  Follow{id: U32, version: U32, price: U32, quantity: U32}
  Cancel{id: U32}
  CloseFeed{id: U32, version: U32}
  Connect{id: U32, version: U32, key: String, count: U32}
  Disconnect{id: U32, generation: U32}
  Demand{action: Q.Action}
  Checkout{action: Billing.Action}

type Request is Data:
  Request{sequence: U32, command: Command}

def extra(parsed: Maybe<&2, Billing.Action>, fields: List<&2, String>) -> Maybe<&2, Command>:
  match parsed:
    case Some{action}: Some{Checkout{action}}
    case None{}:
      do Maybe<&2, Command>:
        action : Q.Action <- Q.parse(fields)
        return Demand{action}

def parse(+fields: List<&2, String>, +body: String) -> Maybe<&2, Command>:
  match fields:
    case ["OPEN", topic, title, description, price, audience, "PUBLIC"]:
      do Maybe<&2, Command>:
        amount : U32 <- W.decimal(price)
        target : U32 <- W.decimal(audience)
        return Publish{topic, title, description, amount, target, body}
    case ["POST", id, version, "PUBLIC"]:
      do Maybe<&2, Command>:
        feed : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        return Append{feed, head, body}
    case ["LINK", id, version, key, quantity, "PUBLIC"]:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        feed : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        count : U32 <- W.decimal(quantity)
        return Connect{feed, head, key, count}
    case ["UNLINK", id, generation]:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        feed : U32 <- W.decimal(id)
        serial : U32 <- W.decimal(generation)
        return Disconnect{feed, serial}
    case ["BUY", id, version, price]:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        feed : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        amount : U32 <- W.decimal(price)
        return Buy{feed, head, amount}
    case ["FOLLOW", id, version, price, quantity]:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        feed : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        amount : U32 <- W.decimal(price)
        count : U32 <- W.decimal(quantity)
        return Follow{feed, head, amount, count}
    case ["CANCEL", id]:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        feed : U32 <- W.decimal(id)
        return Cancel{feed}
    case ["CLOSE", id, version]:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        feed : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        return CloseFeed{feed, head}
    case _:
      do Maybe<&2, Command>:
        _ : Unit <- W.require(String.eq(body, ""))
        action : Command <- extra(Billing.parse(fields), fields)
        return action

def request(fields: List<&2, String>, body: String) -> Maybe<&2, Request>:
  match fields:
    case []: None{}
    case sequence <> rest:
      do Maybe<&2, Request>:
        counter : U32 <- W.decimal(sequence)
        action : Command <- parse(rest, body)
        return Request{counter, action}

def accepted(state: C.State, actor: U32, now: U32, feeds: List<&2, C.Feed>,
    orders: List<&2, C.Order>, book: C.Book) -> C.Change:
  C.State{revision, _, members, _, _, _, needs} = state
  C.Change{C.State{(revision + 1 : U32), now, C.advance(members, actor), feeds, orders, book, needs}, "OK"}

def requested(result: Maybe<&2, H.Revision>, state: C.State, actor: U32, now: U32) -> C.Change:
  match result:
    case None{}: C.Change{state, "INVALID_MATCH"}
    case Some{H.Revision{needs, +book}}:
      C.State{revision, time, members, +feeds, +orders, _, _} = state
      accepted(C.State{revision, time, members, feeds, orders, book, needs}, actor, now, feeds, orders, book)

def configured(result: Maybe<&2, P.Desk>, +state: C.State, actor: U32, now: U32) -> C.Change:
  match result:
    case None{}: C.Change{state, "INVALID_CHECKOUT"}
    case Some{desk}:
      C.State{_, _, _, feeds, orders, C.Book{n, ledger, items, _}, _} = state
      accepted(state, actor, now, feeds, orders, C.Book{n, ledger, items, desk})

def publish(item: Maybe<&2, C.Update>, +state: C.State, +actor: U32, +now: U32,
    +topic: String, +title: String, +description: String, +price: U32, +audience: U32) -> C.Change:
  match item:
    case None{}: C.Change{state, "INVALID_DATA"}
    case Some{head}:
      C.State{_, _, members, +feeds, orders, book, _} = state
      +count = List.length(&2, C.Feed, feeds)
      terms = {C.Terms{U32.from_nat(1n+count), actor, audience, price, topic, title, description} : C.Terms}
      ok = C.topic_ok(topic) && C.field(title, 56) && C.field(description, 160) &&
        U32.is_le(price, 1000) && Nat.is_lt(count, 48n) && U32.is_ne(audience, actor) &&
        (U32.is_eq(audience, 0) || C.known(members, audience))
      Bool.pick(C.Change, ok, accepted(state, actor, now, C.Feed{terms, head, True{}, S.Offline{}} <> feeds,
        orders, book), C.Change{state, "INVALID_FEED"})

def published(batch: Maybe<&2, O.Batch>, +state: C.State, actor: U32, now: U32, feed: C.Feed) -> C.Change:
  match batch:
    case None{}: C.Change{state, "DELIVERY_REFUSED"}
    case Some{O.Batch{book, orders}}:
      C.State{_, _, _, feeds, _, _, _} = state
      accepted(state, actor, now, C.replace(feeds, feed), orders, book)

def append(item: Maybe<&2, C.Update>, +state: C.State, actor: U32, +now: U32,
    terms: C.Terms, grant: S.Grant) -> C.Change:
  match item:
    case None{}: C.Change{state, "INVALID_DATA"}
    case Some{head}:
      C.State{_, _, _, _, orders, book, _} = state
      +feed = {C.Feed{terms, head, True{}, grant} : C.Feed}
      published(O.distribute(orders, feed, book, now), state, actor, now, feed)

def manual(linked: Bool, +state: C.State, actor: U32, +now: U32, +feed: C.Feed, body: String) -> C.Change:
  match linked:
    case True{}: C.Change{state, "SOURCE_ACTIVE"}
    case False{}:
      C.Feed{terms, _, _, _} = feed
      append(C.update(body, (C.head_version(feed) + 1 : U32), now), state, actor, now, terms, S.Offline{})

def link(result: Maybe<&2, S.Grant>, +state: C.State, actor: U32, now: U32, feed: C.Feed) -> C.Change:
  match result:
    case None{}: C.Change{state, "INVALID_SOURCE"}
    case Some{grant}:
      C.State{_, _, _, feeds, orders, book, _} = state
      C.Feed{terms, head, live, _} = feed
      accepted(state, actor, now, C.replace(feeds, C.Feed{terms, head, live, grant}), orders, book)

def purchased(result: Maybe<&2, C.Book>, +state: C.State, actor: U32, now: U32) -> C.Change:
  match result:
    case None{}: C.Change{state, "DELIVERY_REFUSED"}
    case Some{book}:
      C.State{_, _, _, feeds, orders, _, _} = state
      accepted(state, actor, now, feeds, orders, book)

def buy(same_price: Bool, already: Bool, funded: Bool, +state: C.State, feed: C.Feed, +actor: U32, +now: U32) -> C.Change:
  match same_price already funded:
    case False{} _ _: C.Change{state, "STALE_OFFER"}
    case _ True{} _: C.Change{state, "ALREADY_COLLECTED"}
    case _ _ False{}: C.Change{state, "INSUFFICIENT_CREDITS"}
    case True{} False{} True{}:
      C.State{_, _, _, _, _, book, _} = state
      purchased(O.purchase(book, feed, actor, now, C.Manual{}), state, actor, now)

# Follow authorizes only subsequent versions. The count and immutable unit
# price bound cumulative cost. Enrollment never charges or reserves funds.
def follow(ok: Bool, +state: C.State, +actor: U32, +now: U32, +id: U32, seller: U32, +price: U32, +quantity: U32) -> C.Change:
  match ok:
    case False{}: C.Change{state, "INVALID_ORDER"}
    case True{}:
      C.State{_, _, _, feeds, +orders, +book, _} = state
      order = {C.Order{id, seller, actor, price, quantity, (now + 86400 : U32)} : C.Order}
      funded = Nat.is_ge(C.balance(book, actor), U32.to_nat((quantity * price : U32)))
      Bool.pick(C.Change, funded, accepted(state, actor, now, feeds, order <> C.remove(orders, id, actor), book),
        C.Change{state, "INSUFFICIENT_CREDITS"})

def act(command: Command, +state: C.State, +actor: U32, +now: U32, +feed: C.Feed) -> C.Change:
  match command:
    case Append{_, _, body}:
      C.Feed{_, _, _, grant} = feed
      manual(S.active(grant, now), state, actor, now, feed, body)
    case Connect{_, _, key, count}:
      C.Feed{_, _, _, grant} = feed
      link(S.approve(grant, key, (C.current(state) + 1 : U32), count, now), state, actor, now, feed)
    case Disconnect{_, _}:
      link(Some{S.Offline{}}, state, actor, now, feed)
    case CloseFeed{id, _}:
      C.State{_, _, _, feeds, orders, book, _} = state
      C.Feed{terms, head, _, _} = feed
      accepted(state, actor, now, C.replace(feeds, C.Feed{terms, head, False{}, S.Offline{}}), C.remove(orders, id, 0), book)
    case Buy{_, _, offered}:
      C.State{_, _, _, _, _, +book, _} = state
      C.Feed{C.Terms{_, _, _, +price, _, _, _}, _, _, _} = feed
      buy(U32.is_eq(price, offered), C.bought(book, feed, actor),
        Nat.is_ge(C.balance(book, actor), U32.to_nat(price)), state, feed, actor, now)
    case Follow{+id, _, amount, +quantity}:
      C.State{_, _, _, _, orders, book, _} = state
      C.Feed{C.Terms{_, seller, _, +price, _, _, _}, _, _, _} = feed
      ok = U32.is_eq(amount, price) && U32.is_ge(quantity, 1) && U32.is_le(quantity, 25) &&
        U32.is_le(now, 4294880895) && Bool.not(C.active(orders, id, actor, now)) && O.capacity(book)
      follow(ok, state, actor, now, id, seller, price, quantity)
    case _: C.Change{state, "INVALID_REQUEST"}

def checked(allowed: Bool, current: Bool, command: Command, state: C.State, actor: U32, now: U32, feed: C.Feed) -> C.Change:
  match allowed current:
    case False{} _: C.Change{state, "UNAVAILABLE"}
    case True{} False{}: C.Change{state, "STALE_OFFER"}
    case True{} True{}: act(command, state, actor, now, feed)

def unchanged(command: Command, +feed: C.Feed, version: U32) -> Bool:
  match command:
    # A racing append must not invalidate a seller's revocation. A new
    # approval, even of the same key, must invalidate an old revocation.
    case Disconnect{_, generation}:
      C.Feed{_, _, _, grant} = feed
      S.current(grant, generation)
    case _: U32.is_eq(C.head_version(feed), version)

# File checkout needs fresh Drive evidence. No generic feed operation can
# overwrite a listed file, attach a source or buy it without that evidence.
def ordinary(command: Command, feed: C.Feed) -> Bool:
  match command:
    case CloseFeed{_, _}: True{}
    case _: C.streaming(feed)

def resolve(found: Maybe<&2, C.Feed>, owner: Bool, version: U32, +command: Command,
    state: C.State, +actor: U32, now: U32) -> C.Change:
  match found:
    case None{}: C.Change{state, "UNAVAILABLE"}
    case Some{+feed}:
      C.Feed{C.Terms{_, seller, _, _, _, _, _}, _, live, _} = feed
      allowed = Bool.pick(Bool, owner, live && U32.is_eq(seller, actor), C.readable(feed, actor))
      checked(allowed && ordinary(command, feed), unchanged(command, feed, version), command, state, actor, now, feed)

def execute(+command: Command, +state: C.State, +actor: U32, +now: U32) -> C.Change:
  match command:
    case Checkout{action}:
      configured(Billing.update(action, state, actor, now), state, actor, now)
    case Demand{action}:
      requested(H.update(action, state, actor, now), state, actor, now)
    case Publish{topic, title, description, price, target, body}:
      publish(C.update(body, 1, now), state, actor, now, topic, title, description, price, target)
    case Cancel{+id}:
      C.State{_, _, _, feeds, +orders, book, _} = state
      Bool.pick(C.Change, C.active(orders, id, actor, now),
        accepted(state, actor, now, feeds, C.remove(orders, id, actor), book),
        C.Change{state, "UNAVAILABLE"})
    case Append{id, version, _}:
      C.State{_, _, _, feeds, _, _, _} = state
      resolve(C.find(feeds, id), True{}, version, command, state, actor, now)
    case Connect{id, version, _, _}:
      C.State{_, _, _, feeds, _, _, _} = state
      resolve(C.find(feeds, id), True{}, version, command, state, actor, now)
    case Disconnect{id, generation}:
      C.State{_, _, _, feeds, _, _, _} = state
      resolve(C.find(feeds, id), True{}, generation, command, state, actor, now)
    case CloseFeed{id, version}:
      C.State{_, _, _, feeds, _, _, _} = state
      resolve(C.find(feeds, id), True{}, version, command, state, actor, now)
    case Buy{id, version, _}:
      C.State{_, _, _, feeds, _, _, _} = state
      resolve(C.find(feeds, id), False{}, version, command, state, actor, now)
    case Follow{id, version, _, _}:
      C.State{_, _, _, feeds, _, _, _} = state
      resolve(C.find(feeds, id), False{}, version, command, state, actor, now)

def ready(fresh: Bool, room: Bool, command: Command, state: C.State, actor: U32, now: U32) -> C.Change:
  match fresh:
    case False{}: C.Change{state, "STALE_REQUEST"}
    case True{}:
      match room:
        case False{}: C.Change{state, "FULL"}
        case True{}: execute(command, state, actor, now)

def submitted(parsed: Maybe<&2, Request>, +state: C.State, +actor: U32, +now: U32) -> C.Change:
  match parsed:
    case None{}: C.Change{state, "INVALID_REQUEST"}
    case Some{Request{sequence, command}}:
      C.State{revision, last, members, _, _, _, _} = state
      ready(C.expected(members, actor, sequence) && U32.is_ge(now, last),
        U32.is_lt(revision, 1024), command, state, actor, now)

def bounded(ok: Bool, state: C.State, actor: U32, now: U32, header: String, body: String) -> C.Change:
  match ok:
    case False{}: C.Change{state, "INVALID_REQUEST"}
    case True{}: submitted(request(String.split(header, '\t'), body), state, actor, now)

# Public mutation boundary. Validate the short header before splitting it.
# Payloads are separate bounded lowercase hex, never request fields.
def dispatch(state: C.State, actor: U32, now: U32, +header: String, +body: String) -> C.Change:
  bounded(W.bounded(header, 384) && W.bounded(body, 8192), state, actor, now, header, body)
