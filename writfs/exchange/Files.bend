import Base
import ../../Backplane.bend as B
import ../../lib/Sha256.bend as Sha
import ../../contrib/rclone/bend/Wire.bend as W
import ../drive/Model.bend as Drive
import ./Library.bend as I
import ./Catalog.bend as C
import ./Market.bend as M
import ./Orders.bend as O
import ./Source.bend as S
import ./Verify.bend as V
import ./Bounties.bend as H
import ./Billing.bend as Billing

# Plan storage reads from the monitor's own listing. The host never uses a
# buyer-supplied seller, connection, pathname, blob identity or request URL.
type Action is Data:
  Add{path: String, prior: U32, restricted: Bool}
  ListFile{place: String, version: U32, expected: String, topic: String,
    title: String, description: String, price: U32, audience: U32}
  Take{feed: C.Feed, staged: C.State, method: C.Method}

type Evidence is Data:
  Evidence{external: Drive.State, size: U32, digest: String, read_size: U32, read_digest: String}

def take(+state: C.State, +actor: U32, number: U32, head: U32, +price: U32) -> Maybe<&2, Action>:
  C.State{_, _, _, feeds, _, +book, _} = state
  do Maybe<&2, Action>:
    +feed : C.Feed <- C.find(feeds, number)
    _ : Unit <- W.require(C.readable(feed, actor) && Bool.not(C.streaming(feed)) &&
      U32.is_eq(C.head_version(feed), head) && U32.is_eq(C.price(feed), price) && O.capacity(book) &&
      Bool.not(C.bought(book, feed, actor)) && Nat.is_ge(C.balance(book, actor), U32.to_nat(price)))
    return Take{feed, state, C.Manual{}}

def award(+state: C.State, +actor: U32, now: U32, +id: U32, number: U32,
    head: U32, price: U32) -> Maybe<&2, Action>:
  C.State{_, _, _, feeds, _, +book, _} = state
  do Maybe<&2, Action>:
    +feed : C.Feed <- C.find(feeds, number)
    _ : Unit <- W.require(U32.is_eq(C.head_version(feed), head) && U32.is_eq(C.price(feed), price) &&
      O.capacity(book) && Bool.not(C.bought(book, feed, actor)))
    staged : C.State <- H.select(state, id, feed, actor, now)
    return Take{feed, staged, C.Award{id}}

def parse(fields: List<&2, String>, state: C.State, actor: U32, now: U32) -> Maybe<&2, Action>:
  match fields:
    case ["ADD", path, prior, +mode, "PUBLIC"]:
      do Maybe<&2, Action>:
        serial : U32 <- W.decimal(prior)
        _ : Unit <- W.require(String.eq(mode, "open") || String.eq(mode, "restricted"))
        return Add{path, serial, String.eq(mode, "restricted")}
    case ["LIST", +place, serial, +expected, topic, title, description, price, audience, "PUBLIC"]:
      do Maybe<&2, Action>:
        _ : Unit <- W.require((String.eq(place, "local") || String.eq(place, "s3")) && W.token_ok(expected))
        version : U32 <- W.decimal(serial)
        amount : U32 <- W.decimal(price)
        target : U32 <- W.decimal(audience)
        return ListFile{place, version, expected, topic, title, description, amount, target}
    case ["TAKE", id, version, price]:
      do Maybe<&2, Action>:
        number : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        amount : U32 <- W.decimal(price)
        action : Action <- take(state, actor, number, head, amount)
        return action
    case ["AWARD", bounty, id, version, price]:
      do Maybe<&2, Action>:
        wanted : U32 <- W.decimal(bounty)
        number : U32 <- W.decimal(id)
        head : U32 <- W.decimal(version)
        amount : U32 <- W.decimal(price)
        action : Action <- award(state, actor, now, wanted, number, head, amount)
        return action
    case _: None{}

def request(fields: List<&2, String>, +state: C.State, +actor: U32, +now: U32) -> Maybe<&2, Action>:
  match fields:
    case []: None{}
    case sequence <> rest:
      C.State{revision, last, members, _, _, _, _} = state
      do Maybe<&2, Action>:
        expected : U32 <- W.decimal(sequence)
        _ : Unit <- W.require(U32.is_lt(revision, 1024) && C.expected(members, actor, expected) && U32.is_ge(now, last))
        command : Action <- parse(rest, state, actor, now)
        return command

def decode(ok: Bool, state: C.State, actor: U32, now: U32, header: String) -> Maybe<&2, Action>:
  match ok:
    case False{}: None{}
    case True{}: request(String.split(header, '\t'), state, actor, now)

def checked_payment(approval: Maybe<&2, Billing.Approval>) -> Maybe<&2, Action>:
  match approval:
    case Some{Billing.Approval{feed, staged, method}}: Some{Take{feed, staged, method}}
    case None{}: None{}

def payment(state: C.State, actor: U32, now: U32, +header: String, +proof: String) -> Maybe<&2, Action>:
  Bool.pick(Unit -> Maybe<&2, Action>, W.bounded(header, 64) && W.bounded(proof, 640),
    _ => checked_payment(Billing.authorize(String.split(header, '\t'), state, actor, now, proof)),
    _ => None{})(Unit{})

def route(action: Maybe<&2, Action>, actor: U32) -> String:
  match action:
    case Some{Add{_, _, _}}: "ADD"
    case Some{ListFile{place, _, _, _, _, _, _, _}}:
      String.join(["LIST", place, U32.show(actor)], "\t")
    case Some{Take{C.Feed{C.Terms{_, seller, _, _, _, _, _},
        C.Update{version, _, size, digest, _, I.File{place, _, _, _, _, _}}, _, _}, _, _}}:
      String.join(["TAKE", place, U32.show(seller), U32.show(version),
        Sha.artifact_hex(digest), U32.show(size)], "\t")
    case Some{Take{_, _, C.Award{_}}}: "COLLECT"
    case Some{Take{_, _, C.External{_}}}: "COLLECT"
    case _: ""

def plan(state: C.State, +actor: U32, now: U32, +header: String) -> String:
  route(decode(W.bounded(header, 384), state, actor, now, header), actor)

def catalog(place: String, state: C.State, actor: U32, external: Drive.State) -> Maybe<&2, Drive.State>:
  match place:
    case "local":
      C.State{_, _, members, _, _, _, _} = state
      C.drive(members, actor)
    case "s3": Some{external}
    case _: None{}

def picker(found: Maybe<&2, Drive.State>, place: String) -> String:
  match found:
    case None{}: ""
    case Some{drive}: I.picker(drive, place)

def local(state: C.State, actor: U32) -> String:
  C.State{_, _, members, _, _, _, _} = state
  picker(C.drive(members, actor), "local")

def linked(state: C.State, actor: U32, external: Drive.State) -> String:
  Bool.pick(Unit -> String, C.member(state, actor), _ => I.picker(external, "s3"), _ => "")(Unit{})

def supersede(+feed: C.Feed, +owner: U32, prior: U32) -> C.Feed:
  match feed:
    case C.Feed{+terms, +item, _, _}:
      C.Terms{_, seller, _, _, _, _, _} = terms
      C.Update{version, _, _, _, _, asset} = item
      Bool.pick(C.Feed, U32.is_eq(owner, seller) && U32.is_eq(version, prior) && I.local(asset),
        C.Feed{terms, item, False{}, S.Offline{}}, feed)

def retire(feeds: List<&2, C.Feed>, +owner: U32, +prior: U32) -> List<&2, C.Feed>:
  match feeds:
    case []: []
    case feed <> rest: supersede(feed, owner, prior) <> retire(rest, owner, prior)

def saved(result: Maybe<&2, Drive.State>, state: C.State, +actor: U32, now: U32, prior: U32) -> C.Change:
  match result:
    case None{}: C.Change{state, "INVALID_FILE"}
    case Some{drive}:
      C.State{rev, time, members, +feeds, +orders, +book, needs} = state
      next = {C.State{rev, time, C.install(members, actor, drive), feeds, orders, book, needs} : C.State}
      M.accepted(next, actor, now, retire(feeds, actor, prior), orders, book)

def save(+state: C.State, +actor: U32, now: U32, path: String, +prior: U32, restricted: Bool,
    observation: Evidence) -> C.Change:
  C.State{_, _, members, _, _, _, _} = state
  Evidence{_, size, digest, read_size, read_digest} = observation
  result = do Maybe<&2, Drive.State>:
    drive : Drive.State <- C.drive(members, actor)
    fresh : Drive.State <- I.save(drive, path, prior, restricted, size, digest, read_size, read_digest)
    return fresh
  saved(result, state, actor, now, prior)

def listed(feeds: List<&2, C.Feed>, +actor: U32, +scope: String) -> Bool:
  match feeds:
    case []: False{}
    case C.Feed{C.Terms{_, owner, _, _, _, _, _},
        C.Update{_, _, _, _, _, I.File{_, key, _, _, _, _}}, True{}, _} <> rest:
      (U32.is_eq(actor, owner) && String.eq(scope, key)) || listed(rest, actor, scope)
    case _ <> rest: listed(rest, actor, scope)

def listing(found: Maybe<&2, I.Snapshot>, state: C.State, actor: U32, +now: U32, version: U32,
    topic: String, title: String, detail: String, price: U32, audience: U32) -> C.Change:
  match found:
    case None{}: C.Change{state, "FILE_UNAVAILABLE"}
    case Some{I.Snapshot{asset, digest, size}}:
      M.publish(Some{C.Update{version, now, size, digest, "", asset}}, state, actor, now, topic, title, detail, price, audience)

def review(+state: C.State, seller: U32, +place: String, version: U32, expected: String,
    id: U32, external: Drive.State) -> Maybe<&2, I.Snapshot>:
  do Maybe<&2, I.Snapshot>:
    drive : Drive.State <- catalog(place, state, seller, external)
    file : I.Snapshot <- I.capture(drive, version, place, expected, id)
    return file

def deliver(+state: C.State, +actor: U32, +now: U32, feed: C.Feed, method: C.Method) -> C.Change:
  C.State{_, _, _, _, _, book, _} = state
  M.purchased(O.purchase(book, feed, actor, now, method), state, actor, now)

def rechecked(found: Maybe<&2, I.Snapshot>, +state: C.State, actor: U32, now: U32, +feed: C.Feed,
    observed_size: U32, observed_digest: String, method: C.Method) -> C.Change:
  match found:
    case None{}: C.Change{state, "FILE_UNAVAILABLE"}
    case Some{I.Snapshot{asset, +digest, +size}}:
      C.Feed{_, C.Update{_, _, expected_size, expected_digest, _, expected_asset}, _, _} = feed
      ok = V.asset(asset, expected_asset) && U32.is_eq(expected_size, size) && U32.is_eq(observed_size, size) &&
        B.ArtifactId.equal(expected_digest, digest) && String.eq(Sha.artifact_hex(digest), observed_digest)
      Bool.pick(Unit -> C.Change, ok,
        _ => deliver(state, actor, now, feed, method),
        _ => C.Change{state, "FILE_UNAVAILABLE"})(Unit{})

def checkout(+feed: C.Feed, +state: C.State, actor: U32, now: U32, observation: Evidence, method: C.Method) -> C.Change:
  match feed:
    case C.Feed{C.Terms{id, seller, _, _, _, _, _},
        C.Update{version, _, _, _, _, I.File{place, expected, _, _, _, _}}, _, _}:
      Evidence{external, _, _, size, digest} = observation
      rechecked(review(state, seller, place, version, expected, id, external), state, actor, now, feed, size, digest, method)
    case _:
      match method:
        case C.Award{id}: deliver(state, actor, now, feed, C.Award{id})
        case C.External{paid}: deliver(state, actor, now, feed, C.External{paid})
        case _: C.Change{state, "FILE_UNAVAILABLE"}

def execute(action: Maybe<&2, Action>, +state: C.State, +actor: U32, now: U32, observation: Evidence) -> C.Change:
  match action:
    case None{}: C.Change{state, "FILE_UNAVAILABLE"}
    case Some{Add{path, prior, restricted}}: save(state, actor, now, path, prior, restricted, observation)
    case Some{ListFile{place, +version, +expected, topic, title, description, price, audience}}:
      C.State{_, _, _, +feeds, _, _, _} = state
      Evidence{external, _, _, _, _} = observation
      id = U32.from_nat(1n+List.length(&2, C.Feed, feeds))
      found = Bool.pick(Maybe<&2, I.Snapshot>, listed(feeds, actor, expected), None{},
        review(state, actor, place, version, expected, id, external))
      listing(found, state, actor, now, version, topic, title, description, price, audience)
    case Some{Take{feed, staged, method}}: checkout(feed, staged, actor, now, observation, method)

def submit(+state: C.State, +actor: U32, +now: U32, +header: String, observation: Evidence) -> C.Change:
  H.result(execute(decode(W.bounded(header, 384), state, actor, now, header), state, actor, now, observation), state)

def same(found: Maybe<&2, I.Snapshot>, asset: I.Asset, size: U32, digest: B.ArtifactId) -> Bool:
  match found:
    case None{}: False{}
    case Some{I.Snapshot{fresh, artifact, observed}}:
      V.asset(fresh, asset) && B.ArtifactId.equal(artifact, digest) && U32.is_eq(observed, size)

def fetchable(action: Maybe<&2, Action>, state: C.State, external: Drive.State) -> Bool:
  match action:
    case Some{Take{C.Feed{C.Terms{id, seller, _, _, _, _, _},
        C.Update{version, _, size, digest, _, +asset}, _, _}, _, _}}:
      match asset:
        case I.File{"s3", expected, _, _, _, _}:
          same(review(state, seller, "s3", version, expected, id, external), asset, size, digest)
        case _: False{}
    case _: False{}
