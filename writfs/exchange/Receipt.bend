import Base
import ../../Ledger.bend as L
import ../../Backplane.bend as B
import ../../lib/Sha256.bend as Sha
import ../../contrib/rclone/bend/Wire.bend as W
import ./Catalog.bend as C
import ./Delivery.bend as D
import ./Library.bend as I
import ./Tender.bend as P
import ./PaymentProof.bend as Proof

# A signed statement records a historical observation. It grants no
# capability. The host signs only the string returned by Exchange.statement.
type Draft is Data:
  Draft{buyer: U32, text: String}

def banner() -> String:
  "WRIT-EXCHANGE-RECEIPT1"

def member(members: List<&2, C.Member>, +actor: U32) -> String:
  match members:
    case []: ""
    case C.Member{slot, name, _, _} <> rest:
      Bool.pick(String, U32.is_eq(actor, slot), name, member(rest, actor))

def line(fields: List<&2, String>) -> String:
  String.join(fields, "\t") ++ "\n"

def issuer(domain: String) -> String:
  "Issuer\t" ++ domain

def artifact(size: U32, hash: String) -> String:
  String.join(["Artifact", U32.show(size), hash], "\t")

def item(asset: I.Asset) -> String:
  match asset:
    case I.Observation{}: line(["Asset", "feed"])
    case I.File{place, _, _, name, _, _}: line(["Asset", "drive", place, name])

def order(method: C.Method) -> String:
  match method:
    case C.Award{number}: line(["Order", "bounty", U32.show(number)])
    case C.Recurring{}: line(["Order", "automatic"])
    case _: line(["Order", "single"])

def payment(method: C.Method, +amount: U32) -> String:
  match method:
    case C.External{P.Payment{P.Ticket{_, channel, _, _, _}, _, digest}}:
      line(["Payment", channel, U32.show(amount), "test-usd-cents", Sha.artifact_hex(digest)])
    case _: line(["Payment", Bool.pick(String, U32.is_eq(amount, 0), "free", "credits"), U32.show(amount), "credits", "-"])

def party(+seller: U32, +buyer: U32, +actor: U32) -> Bool:
  U32.is_eq(actor, seller) || U32.is_eq(actor, buyer)

def describe(feed: Maybe<&2, C.Feed>, domain: String, +members: List<&2, C.Member>, invoice: D.Invoice,
    +method: C.Method, size: U32, +published: U32, +at: U32) -> Maybe<&2, Draft>:
  match feed:
    case None{}: None{}
    case Some{C.Feed{C.Terms{listing, owner, target, _, _, title, _}, _, _, _}}:
      D.Invoice{+id, version, +seller, +audience, +buyer, price, serial, digest, asset} = invoice
      +from = member(members, seller)
      +to = member(members, buyer)
      ok = U32.is_eq(id, listing) && U32.is_eq(owner, seller) && U32.is_eq(audience, target) &&
        Bool.not(String.eq(from, "")) && Bool.not(String.eq(to, "")) && U32.is_le(published, at)
      text = banner() ++ "\n" ++ issuer(domain) ++ "\n" ++ line(["Receipt", U32.show(serial)]) ++
        line(["Listing", U32.show(id), U32.show(version), title]) ++ item(asset) ++
        line(["Seller", U32.show(seller), from]) ++ line(["Buyer", U32.show(buyer), to]) ++
        line(["Audience", U32.show(audience)]) ++ line(["Published", U32.show(published)]) ++
        line(["Delivered", U32.show(at)]) ++ order(method) ++ payment(method, price) ++
        artifact(size, Sha.artifact_hex(digest)) ++ "\n"
      Bool.pick(Maybe<&2, Draft>, ok, Some{Draft{buyer, text}}, None{})

def select(items: List<&2, C.Receipt>, +members: List<&2, C.Member>, +feeds: List<&2, C.Feed>, +domain: String,
    +actor: U32, +wanted: U32) -> Maybe<&2, Draft>:
  match items:
    case []: None{}
    case C.Receipt{+invoice, at, method, reading, _, _, _} <> rest:
      D.Invoice{id, _, seller, _, buyer, _, serial, _, _} = invoice
      C.Update{_, published, size, _, _, _} = reading
      Bool.pick(Unit -> Maybe<&2, Draft>, U32.is_eq(wanted, serial) && party(seller, buyer, actor),
        _ => describe(C.find(feeds, id), domain, members, invoice, method, size, published, at),
        _ => select(rest, members, feeds, domain, actor, wanted))(Unit{})

def draft(state: C.State, actor: U32, wanted: U32) -> Maybe<&2, Draft>:
  C.State{_, _, members, feeds, _, C.Book{_, _, items, P.Desk{+domain, _, _, _, _}}, _} = state
  Bool.pick(Unit -> Maybe<&2, Draft>, W.token_ok(domain),
    _ => select(items, members, feeds, domain, actor, wanted), _ => None{})(Unit{})

# The native verifier checks the Ed25519 signature before passing the ASCII
# statement, verified public-key hash and measured bytes. The trusted issuer
# must come from outside the receipt itself. This never returns authority.
def matches(fields: List<&2, String>, +expected: String, actual: String, +size: U32, +digest: String) -> Bool:
  match fields:
    case [tag, key, _, _, _, _, _, _, _, _, _, _, payload, ""]:
      W.token_ok(expected) && String.eq(expected, actual) && String.eq(key, issuer(expected)) &&
        String.eq(tag, banner()) && I.within_limit(size) && W.token_ok(digest) && String.eq(payload, artifact(size, digest))
    case _: False{}

def find_invoice(items: List<&2, C.Receipt>, +target: B.ArtifactId) -> String:
  match items:
    case []: ""
    case C.Receipt{D.Invoice{id, v, seller, _, buyer, cents, serial, _, _}, at,
      C.External{P.Payment{P.Ticket{_, "invoice", _, _, _}, _, +proof}}, _, _, _, _} <> rest:
      Bool.pick(String, B.ArtifactId.equal(target, proof),
        line(["Confirmed", U32.show(serial), U32.show(buyer), U32.show(seller), U32.show(cents),
          U32.show(id), U32.show(v), U32.show(at), Sha.artifact_hex(proof)]), find_invoice(rest, target))
    case _ <> rest: find_invoice(rest, target)

def confirmation(target: Maybe<&2, B.ArtifactId>, items: List<&2, C.Receipt>) -> String:
  match target:
    case None{}: ""
    case Some{proof}: find_invoice(items, proof)

def invoice(state: C.State, +reference: String) -> String:
  C.State{_, _, _, _, _, C.Book{_, _, items, _}, _} = state
  Bool.pick(Unit -> String, W.token_ok(reference),
    _ => confirmation(Proof.invoice_receipt(reference), items), _ => "")(Unit{})

def debited(ledger: L.State, +serial: Nat) -> Bool:
  L.State{_, _, _, seen, committed} = ledger
  L.contains(seen, serial) && L.contains(committed, serial)

def accounted(method: C.Method, desk: P.Desk, credits: L.State, +invoice: D.Invoice) -> Bool:
  match method:
    case C.External{P.Payment{P.Ticket{_, "x402", _, _, _}, _, _}}:
      P.Desk{_, tokens, _, _, _} = desk
      debited(tokens, D.id(invoice))
    case C.External{_}: True{}
    case _: debited(credits, D.id(invoice))
