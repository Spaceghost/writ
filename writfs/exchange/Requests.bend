import Base
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C

# These commands can only change a bounded list of public requests and
# private recommendations. They never construct a purchase or an order.
type Action is Data:
  Ask{topic: String, title: String, detail: String, ceiling: U32}
  Answer{id: U32, feed: U32, version: U32}
  Retract{id: U32}
  Withdraw{id: U32}

def parse(fields: List<&2, String>) -> Maybe<&2, Action>:
  match fields:
    case ["ASK", topic, title, detail, maximum, "PUBLIC"]:
      do Maybe<&2, Action>:
        ceiling : U32 <- W.decimal(maximum)
        return Ask{topic, title, detail, ceiling}
    case ["ANSWER", id, feed, version]:
      do Maybe<&2, Action>:
        need : U32 <- W.decimal(id)
        listing : U32 <- W.decimal(feed)
        head : U32 <- W.decimal(version)
        return Answer{need, listing, head}
    case ["RETRACT", id]:
      do Maybe<&2, Action>:
        need : U32 <- W.decimal(id)
        return Retract{need}
    case ["WITHDRAW", id]:
      do Maybe<&2, Action>:
        need : U32 <- W.decimal(id)
        return Withdraw{need}
    case _: None{}

def current(needs: List<&2, C.Need>, +now: U32) -> List<&2, C.Need>:
  match needs:
    case []: []
    case +need <> rest:
      C.Need{_, _, _, _, _, _, until, _} = need
      +tail = current(rest, now)
      Bool.pick(List<&2, C.Need>, U32.is_lt(now, until), need <> tail, tail)

def count(needs: List<&2, C.Need>, +actor: U32) -> U32:
  match needs:
    case []: 0
    case C.Need{_, buyer, _, _, _, _, _, _} <> rest:
      (Bool.pick(U32, U32.is_eq(actor, buyer), 1, 0) + count(rest, actor) : U32)

def lookup(needs: List<&2, C.Need>, +wanted: U32) -> Maybe<&2, C.Need>:
  match needs:
    case []: None{}
    case +need <> rest:
      C.Need{id, _, _, _, _, _, _, _} = need
      Bool.pick(Maybe<&2, C.Need>, U32.is_eq(id, wanted), Some{need}, lookup(rest, wanted))

def remove(needs: List<&2, C.Need>, +wanted: U32) -> List<&2, C.Need>:
  match needs:
    case []: []
    case +need <> rest:
      C.Need{id, _, _, _, _, _, _, _} = need
      +tail = remove(rest, wanted)
      Bool.pick(List<&2, C.Need>, U32.is_eq(id, wanted), tail, need <> tail)

def owns(need: C.Need, actor: U32) -> Bool:
  C.Need{_, buyer, _, _, _, _, _, _} = need
  U32.is_eq(actor, buyer)

# Updating an answer must not reorder the public list for other members.
def replace(needs: List<&2, C.Need>, +new: C.Need) -> List<&2, C.Need>:
  match needs:
    case []: []
    case +old <> rest:
      C.Need{id, _, _, _, _, _, _, _} = old
      C.Need{target, _, _, _, _, _, _, _} = new
      Bool.pick(C.Need, U32.is_eq(id, target), new, old) <> replace(rest, new)

def answered(replies: List<&2, C.Reply>, +actor: U32) -> Bool:
  match replies:
    case []: False{}
    case C.Reply{seller, _} <> rest: U32.is_eq(actor, seller) || answered(rest, actor)

def except(replies: List<&2, C.Reply>, +actor: U32) -> List<&2, C.Reply>:
  match replies:
    case []: []
    case +reply <> rest:
      C.Reply{seller, _} = reply
      +tail = except(rest, actor)
      Bool.pick(List<&2, C.Reply>, U32.is_eq(seller, actor), tail, reply <> tail)

def eligible(need: C.Need, +feed: C.Feed, actor: U32) -> Bool:
  C.Need{_, buyer, topic, _, _, ceiling, _, _} = need
  C.Feed{C.Terms{_, seller, _, price, category, _, _}, _, _, _} = feed
  U32.is_eq(actor, seller) && C.readable(feed, buyer) &&
    String.eq(topic, category) && U32.is_le(price, ceiling)

def suggest(need: C.Need, +seller: U32, feed: U32) -> C.Need:
  C.Need{id, buyer, topic, title, detail, ceiling, until, replies} = need
  C.Need{id, buyer, topic, title, detail, ceiling, until, C.Reply{seller, feed} <> except(replies, seller)}

def retract(need: C.Need, +actor: U32) -> Maybe<&2, C.Need>:
  C.Need{id, buyer, topic, title, detail, ceiling, until, +replies} = need
  do Maybe<&2, C.Need>:
    _ : Unit <- W.require(answered(replies, actor))
    return C.Need{id, buyer, topic, title, detail, ceiling, until, except(replies, actor)}

def update(action: Action, +needs: List<&2, C.Need>, feeds: List<&2, C.Feed>,
    +actor: U32, +now: U32, serial: U32) -> Maybe<&2, List<&2, C.Need>>:
  match action:
    case Ask{+topic, +title, +detail, +ceiling}:
      do Maybe<&2, List<&2, C.Need>>:
        _ : Unit <- W.require(C.topic_ok(topic) && C.field(title, 56) && C.field(detail, 160) &&
          U32.is_le(ceiling, 1000) && U32.is_le(now, 4294880895) && U32.is_lt(count(needs, actor), 3))
        return C.Need{serial, actor, topic, title, detail, ceiling, (now + 86400 : U32), []} <> needs
    case Answer{+id, +feed, version}:
      do Maybe<&2, List<&2, C.Need>>:
        +need : C.Need <- lookup(needs, id)
        +listing : C.Feed <- C.find(feeds, feed)
        _ : Unit <- W.require(eligible(need, listing, actor) && U32.is_eq(C.head_version(listing), version))
        return replace(needs, suggest(need, actor, feed))
    case Retract{+id}:
      do Maybe<&2, List<&2, C.Need>>:
        need : C.Need <- lookup(needs, id)
        changed : C.Need <- retract(need, actor)
        return replace(needs, changed)
    case Withdraw{+id}:
      do Maybe<&2, List<&2, C.Need>>:
        need : C.Need <- lookup(needs, id)
        _ : Unit <- W.require(owns(need, actor))
        return remove(needs, id)

def visible_reply(allowed: Bool, id: U32, seller: U32, feed: U32) -> String:
  match allowed:
    case False{}: ""
    case True{}: String.join(["A", U32.show(id), U32.show(seller), U32.show(feed)], "\t") ++ "\n"

def still_live(found: Maybe<&2, C.Feed>, need: C.Need, seller: U32) -> Bool:
  match found:
    case None{}: False{}
    case Some{feed}: eligible(need, feed, seller)

# No reply count or identity is shown to unrelated members. Closing a feed
# removes it from discovery even if the request is still open.
def answers(replies: List<&2, C.Reply>, +need: C.Need, +feeds: List<&2, C.Feed>, +actor: U32) -> String:
  match replies:
    case []: ""
    case C.Reply{+seller, +feed} <> rest:
      C.Need{id, buyer, _, _, _, _, _, _} = need
      parties = U32.is_eq(actor, buyer) || U32.is_eq(actor, seller)
      visible_reply(parties && still_live(C.find(feeds, feed), need, seller), id, seller, feed) ++
        answers(rest, need, feeds, actor)

def rows(needs: List<&2, C.Need>, +feeds: List<&2, C.Feed>, +actor: U32) -> String:
  match needs:
    case []: ""
    case +need <> rest:
      C.Need{id, buyer, topic, title, detail, ceiling, until, replies} = need
      String.join(["Q", U32.show(id), U32.show(buyer), topic, title, detail, U32.show(ceiling), U32.show(until)], "\t") ++ "\n" ++
        answers(replies, need, feeds, actor) ++ rows(rest, feeds, actor)
