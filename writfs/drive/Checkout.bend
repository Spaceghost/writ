import Base
import ../../Backplane.bend as B
import ../../Transfer.bend as T
import ../../contrib/rclone/bend/Wire.bend as Wire

# Metadata for an exact-price checkout. Folder identity includes the digest
# of the complete ordered manifest selected by the seller. Paths and display
# labels never identify what a paid request can receive.
type Resource is Data:
  File{object: T.ObjectVersion, content: B.ArtifactId}
  Folder{object: T.ObjectVersion, manifest: B.ArtifactId}
type Price is Data:
  Price{asset: B.ArtifactId, payee: B.ArtifactId, amount: Nat}
type Offer is Data:
  Offer{generation: Nat, resource: Resource, price: Price, valid_until: Nat}
type Quote is Data:
  Quote{id: Nat, buyer: Nat, invocation: Nat, offer: Offer, valid_until: Nat}

def identity_equal(ao: T.ObjectVersion, ah: B.ArtifactId, bo: T.ObjectVersion, bh: B.ArtifactId) -> Bool:
  T.ObjectVersion.equal(ao, bo) && B.ArtifactId.equal(ah, bh)

def same_resource(a: Resource, b: Resource) -> Bool:
  match a b:
    case File{ao, ah} File{bo, bh}: identity_equal(ao, ah, bo, bh)
    case Folder{ao, ah} Folder{bo, bh}: identity_equal(ao, ah, bo, bh)
    case _ _: False{}

def same_price(a: Price, b: Price) -> Bool:
  Price{asset, payee, amount} = a
  Price{basset, bpayee, bamount} = b
  B.ArtifactId.equal(asset, basset) && B.ArtifactId.equal(payee, bpayee) && Nat.is_eq(amount, bamount)

def same_offer(a: Offer, b: Offer) -> Bool:
  Offer{generation, resource, price, until} = a
  Offer{bgeneration, bresource, bprice, buntil} = b
  Nat.is_eq(generation, bgeneration) && Nat.is_eq(until, buntil) &&
    same_resource(resource, bresource) && same_price(price, bprice)

def possible(offer: Offer, +until: Nat, now: Nat) -> Bool:
  Offer{generation, _, Price{_, _, amount}, expires} = offer
  Nat.is_lt(0n, generation) && Nat.is_lt(0n, amount) &&
    Nat.is_lt(now, until) && Nat.is_le(until, expires)

def choice(ok: Bool, quote: Quote) -> Maybe<&2, Quote>:
  match ok:
    case True{}: Some{quote}
    case False{}: None{}

# The host supplies current seller settings, a live buyer and a fresh
# invocation. This model does not allocate identifiers, verify a payment
# signature, or create a payment witness.
def fixed_quote(+offer: Offer, +id: Nat, +buyer: Nat, +invocation: Nat, +until: Nat, now: Nat) -> Maybe<&2, Quote>:
  choice(possible(offer, until, now) && Nat.is_lt(0n, id) &&
    Nat.is_lt(0n, buyer) && Nat.is_lt(0n, invocation), Quote{id, buyer, invocation, offer, until})

# A quote stays bound to its buyer, invocation, asset, payee and resource.
# Admission and receipt consumption remain in Transfer and the ledger.
def current_quote(+current: Offer, quote: Quote, buyer: Nat, invocation: Nat, now: Nat) -> Bool:
  Quote{id, +actor, +request, agreed, until} = quote
  Nat.is_lt(0n, id) && Nat.is_lt(0n, actor) && Nat.is_lt(0n, request) &&
    Nat.is_eq(actor, buyer) && Nat.is_eq(request, invocation) &&
    same_offer(current, agreed) && possible(current, until, now)

# The desktop draft uses two decimal places. The amount is kept as integer
# hundredths and never gains a payout identity or a payment authorization.
def fraction(width: Nat, value: U32) -> Maybe<&2, U32>:
  match width:
    case 1n: Some{((value - 10) * 10 : U32)}
    case 2n: Some{(value - 100 : U32)}
    case _: None{}

def parts(value: List<&2, String>) -> Maybe<&2, U32>:
  match value:
    case [whole]:
      do Maybe<&2, U32>:
        +units : U32 <- Wire.decimal(whole)
        _ : Unit <- Wire.require(U32.is_le(units, 999999))
        return (units * 100 : U32)
    case [whole, +tail]:
      do Maybe<&2, U32>:
        +units : U32 <- Wire.decimal(whole)
        _ : Unit <- Wire.require(U32.is_le(units, 999999))
        digits : U32 <- Wire.decimal("1" ++ tail)
        cents : U32 <- fraction(String.length(tail), digits)
        return (units * 100 + cents : U32)
    case _: None{}

def parse_price(+value: String) -> Maybe<&2, U32>:
  do Maybe<&2, U32>:
    _ : Unit <- Wire.require(Wire.bounded(value, 9))
    +cents : U32 <- parts(String.split(value, '.'))
    _ : Unit <- Wire.require(U32.is_gt(cents, 0))
    return cents

def render_price(parsed: Maybe<&2, U32>) -> String:
  match parsed:
    case None{}: ""
    case Some{cents}: U32.show(cents)
def canonical_price(value: String) -> String:
  render_price(parse_price(value))
