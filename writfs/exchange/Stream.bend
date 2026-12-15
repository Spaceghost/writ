import Base
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C
import ./Market.bend as M
import ./Source.bend as S

# This entry point is available only to the host after verifying the
# signature of the entire frame. A source has no member slot or sequence.
type Reading is Data:
  Reading{feed: C.Feed, next: S.Grant}

def allowed(+feed: C.Feed, signer: String, generation: U32, version: U32, now: U32) -> Maybe<&2, S.Grant>:
  C.Feed{_, _, live, grant} = feed
  do Maybe<&2, S.Grant>:
    _ : Unit <- W.require(live && C.streaming(feed) && U32.is_eq(C.head_version(feed), version))
    next : S.Grant <- S.use(grant, signer, generation, now)
    return next

def parse(fields: List<&2, String>, feeds: List<&2, C.Feed>, signer: String, now: U32) -> Maybe<&2, Reading>:
  match fields:
    case ["PUSH", id, serial, head]:
      do Maybe<&2, Reading>:
        target : U32 <- W.decimal(id)
        generation : U32 <- W.decimal(serial)
        version : U32 <- W.decimal(head)
        +feed : C.Feed <- C.find(feeds, target)
        grant : S.Grant <- allowed(feed, signer, generation, version, now)
        return Reading{feed, grant}
    case _: None{}

def append(input: Maybe<&2, Reading>, state: C.State, +now: U32, body: String) -> C.Change:
  match input:
    case None{}: C.Change{state, "UNAVAILABLE"}
    case Some{Reading{+feed, grant}}:
      C.Feed{terms, _, _, _} = feed
      M.append(C.update(body, (C.head_version(feed) + 1 : U32), now), state, 0, now, terms, grant)

def ready(ok: Bool, +state: C.State, signer: String, +now: U32, header: String, body: String) -> C.Change:
  match ok:
    case False{}: C.Change{state, "UNAVAILABLE"}
    case True{}:
      C.State{_, _, _, feeds, _, _, _} = state
      append(parse(String.split(header, '\t'), feeds, signer, now), state, now, body)

def push(+state: C.State, +signer: String, +now: U32, +header: String, +body: String) -> C.Change:
  C.State{revision, last, _, _, _, _, _} = state
  ok = W.bounded(header, 64) && W.bounded(body, 8192) && W.token_ok(signer) &&
    U32.is_ge(now, last) && U32.is_lt(revision, 1024)
  ready(ok, state, signer, now, header, body)

def scope(grant: S.Grant, version: U32) -> String:
  match grant:
    case S.Offline{}: ""
    case S.Connected{_, serial, remaining, until}:
      String.join([U32.show(serial), U32.show(version), U32.show(remaining), U32.show(until)], "\t")

def granted(found: Maybe<&2, C.Feed>, signer: String, now: U32) -> String:
  match found:
    case None{}: ""
    case Some{+feed}:
      C.Feed{_, _, live, +grant} = feed
      Bool.pick(String, live && S.authorized(grant, signer, now), scope(grant, C.head_version(feed)), "")

# Only the signer can see its own cursor. No seller session, browseable
# metadata, buyer identities, balances or update bytes are exposed here.
def info(state: C.State, +signer: String, +now: U32, id: U32) -> String:
  C.State{revision, last, _, feeds, _, _, _} = state
  ok = W.token_ok(signer) && U32.is_ge(now, last) && U32.is_lt(revision, 1024)
  Bool.pick(String, ok, granted(C.find(feeds, id), signer, now), "")
