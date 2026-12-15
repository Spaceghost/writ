import Base
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C
import ./Delivery.bend as D

# One offline page of a buyer's signed readings. There can be gaps between
# purchases. This authenticates each copy, never completeness or freshness.
type Page is Data:
  Empty{}
  Readings{scope: String, last: U32, published: U32, delivered: U32, count: U32}
  Invalid{}

type Entry is Data:
  Entry{scope: String, version: U32, published: U32, delivered: U32}

def reading(fields: List<&2, String>, issuer: String) -> Maybe<&2, Entry>:
  match fields:
    case [listing, +id, version, +title, source, +seller, +from, target, +buyer, +to, audience, +who, published, time, delivered, stamp]:
      do Maybe<&2, Entry>:
        _ : Unit <- W.require(String.eq(listing, "Listing") && String.eq(source, "Seller") && String.eq(target, "Buyer") &&
          String.eq(audience, "Audience") && String.eq(published, "Published") && String.eq(delivered, "Delivered"))
        +feed : U32 <- W.decimal(id)
        owner : U32 <- W.decimal(seller)
        member : U32 <- W.decimal(buyer)
        +v : U32 <- W.decimal(version)
        +posted : U32 <- W.decimal(time)
        +at : U32 <- W.decimal(stamp)
        _ : Unit <- W.require(U32.is_gt(feed, 0) && U32.is_le(feed, 48) && U32.is_gt(v, 0) && U32.is_le(posted, at) &&
          D.member(owner) && D.member(member) && Bool.not(String.eq(seller, buyer)) &&
          (String.eq(who, "0") || String.eq(who, buyer)) && C.field(title, 56) && C.field(from, 24) && C.field(to, 24))
        return Entry{String.join([issuer, id, title, seller, from, buyer, to, who], "\t"), v, posted, at}
    case _: None{}

def parse(lines: List<&2, String>) -> Maybe<&2, Entry>:
  match lines:
    case [_, issuer, _, listing, asset, seller, buyer, audience, published, delivered, _, _, _, ""]:
      Bool.pick(Unit -> Maybe<&2, Entry>, String.eq(asset, "Asset\tfeed"),
        _ => reading(String.split(String.join([listing, seller, buyer, audience, published, delivered], "\t"), '\t'), issuer),
        _ => None{})(Unit{})
    case _: None{}

def advance(page: Page, input: Maybe<&2, Entry>) -> Page:
  match page input:
    case Empty{} Some{Entry{scope, v, posted, at}}: Readings{scope, v, posted, at, 1}
    case Readings{prior, last, first, second, +count} Some{Entry{+scope, +v, +posted, +at}}:
      ok = U32.is_lt(count, 25) && String.eq(prior, scope) && U32.is_gt(v, last) &&
        U32.is_ge(posted, first) && U32.is_ge(at, second)
      Bool.pick(Page, ok, Readings{scope, v, posted, at, (count + 1 : U32)}, Invalid{})
    case _ _: Invalid{}

def count(page: Page) -> U32:
  match page:
    case Readings{_, _, _, _, n}: n
    case _: 0
