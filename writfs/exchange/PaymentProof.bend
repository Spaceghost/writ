import Base
import ../../Backplane.bend as B
import ../../Ledger.bend as L
import ../../lib/Sha256.bend as Sha
import ../../contrib/rclone/bend/Wire.bend as W
import ../drive/Checkout.bend as Checkout
import ../drive/SettlementCatalog.bend as Records
import ../drive/SettlementJournal.bend as J
import ./Tender.bend as P
import ./Delivery.bend as D

# Trusted boundary. Only the native signature verifier or the private
# operator can supply these observations. No member command parses them.
type Evidence is Data:
  Evidence{authorization: B.ArtifactId, provider: B.ArtifactId, receipt: B.ArtifactId}

def network() -> String:
  "eip155:31337"

def asset() -> String:
  "0x5752495400000000000000000000000000000001"

def token_name() -> String:
  "Writ Test USD"

def scale(channel: String) -> Nat:
  Bool.pick(Nat, String.eq(channel, "x402"), 10000n, 1n)

def amount(channel: String, cents: U32) -> Nat:
  Nat.mul(U32.to_nat(cents), scale(channel))

def identity(text: String) -> Maybe<&2, B.ArtifactId>:
  Sha.digest_hex(W.hex_ascii(text))

# Typed transfer fields are compared in Bend after the host recovers the
# signer. The signed message does not cover HTTP metadata. Both must agree.
def authorization(fields: List<&2, String>, +from: String, +payee: String, +value: String,
    until: U32, +now: U32) -> Maybe<&2, Evidence>:
  match fields:
    case [sender, target, units, lower, upper, +nonce, recovered]:
      do Maybe<&2, Evidence>:
        after : U32 <- W.decimal(lower)
        +before : U32 <- W.decimal(upper)
        _ : Unit <- W.require(String.eq(sender, from) && String.eq(recovered, from) &&
          String.eq(target, payee) && String.eq(units, value) && W.token_ok(nonce) &&
          U32.is_lt(after, now) && U32.is_lt(now, before) && U32.is_le(before, until) &&
          U32.is_le((before - now : U32), 60))
        # No facilitator, signature or quote in this replay key.
        +key : B.ArtifactId <- identity(String.join(["X402-AUTH1", network(), asset(), from, nonce], "\t"))
        provider : B.ArtifactId <- identity("WRIT-LOCAL-EIP3009")
        receipt : B.ArtifactId <- identity(String.join(["X402-LOCAL-RECEIPT1", Sha.artifact_hex(key), payee, value], "\t"))
        return Evidence{key, provider, receipt}
    case _: None{}

def evm(fields: List<&2, String>, from: String, +payee: String, +value: String, until: U32, now: U32) -> Maybe<&2, Evidence>:
  match fields:
    case "exact" <> chain <> token <> target <> units <> "60" <> "eip3009" <> name <> "1" <> rest:
      do Maybe<&2, Evidence>:
        _ : Unit <- W.require(String.eq(chain, network()) && String.eq(token, asset()) &&
          String.eq(target, payee) && String.eq(units, value) && String.eq(name, token_name()))
        proof : Evidence <- authorization(rest, from, payee, value, until, now)
        return proof
    case _: None{}

def invoice_receipt(reference: String) -> Maybe<&2, B.ArtifactId>:
  identity("WRIT-INVOICE-RECEIPT1/" ++ reference)

# The operator confirms an exact invoice using a unique external reference.
# Only its canonical digest is retained. Recording never calls a bank.
def confirmation(fields: List<&2, String>, seller: U32, +cents: U32, payee: String) -> Maybe<&2, Evidence>:
  match fields:
    case ["confirmed", recipient, paid, code, +reference]:
      do Maybe<&2, Evidence>:
        _ : Unit <- W.require(String.eq(recipient, U32.show(seller)) && String.eq(paid, U32.show(cents)) &&
          String.eq(code, payee) && W.token_ok(reference))
        key : B.ArtifactId <- identity("WRIT-INVOICE-REFERENCE1/" ++ reference)
        provider : B.ArtifactId <- identity("WRIT-LOCAL-INVOICE")
        receipt : B.ArtifactId <- invoice_receipt(reference)
        return Evidence{key, provider, receipt}
    case _: None{}

def check(channel: String, fields: List<&2, String>, from: String, seller: U32, cents: U32,
    payee: String, until: U32, now: U32) -> Maybe<&2, Evidence>:
  match channel:
    case "x402": evm(fields, from, payee, Nat.show(amount("x402", cents)), until, now)
    case "invoice": confirmation(fields, seller, cents, payee)
    case _: None{}

def offer(ticket: P.Ticket) -> Maybe<&2, Checkout.Offer>:
  P.Ticket{+invoice, +channel, _, destination, until} = ticket
  D.Invoice{_, _, _, _, _, cents, _, hash, _} = invoice
  do Maybe<&2, Checkout.Offer>:
    unit : B.ArtifactId <- identity(Bool.pick(String, String.eq(channel, "x402"), network() ++ "/" ++ asset(), "WRIT-INVOICE-USD"))
    payee : B.ArtifactId <- identity(destination)
    return Checkout.Offer{D.id(invoice), Checkout.File{D.source(invoice), hash},
      Checkout.Price{unit, payee, amount(channel, cents)}, U32.to_nat(until)}

def revision(state: Records.State) -> Nat:
  Records.State{rev, _} = state
  rev

# Both local payment methods can be recorded synchronously with the payload.
# There is no outside effect between reserve, dispatch and observation.
def settle(+prior: Records.State, +ticket: P.Ticket, evidence: Evidence, +now: Nat,
    +tokens: L.State, desk: P.Desk) -> Maybe<&2, P.Captured>:
  P.Ticket{+invoice, +channel, _, _, +until} = ticket
  Evidence{+auth, provider, +receipt} = evidence
  P.Desk{domain, _, _, prices, pending} = desk
  +serial = D.id(invoice)
  +buyer = D.reader(invoice)
  do Maybe<&2, P.Captured>:
    +live : Checkout.Offer <- offer(ticket)
    quote : Checkout.Quote <- Checkout.fixed_quote(live, serial, buyer, serial, U32.to_nat(until), now)
    +request : J.Request = J.Request{auth, provider, quote}
    +prepared : Records.State <- Records.reserve(prior, revision(prior), request, live, buyer, serial, now)
    +started : Records.State <- Records.advance(prepared, revision(prepared),
      Records.Dispatch{request, live, buyer, serial, now})
    records : Records.State <- Records.advance(started, revision(started), Records.Resolve{J.Observation{request, receipt}})
    updated : L.State <- Bool.pick(Unit -> Maybe<&2, L.State>, String.eq(channel, "x402"),
      _ => D.move(invoice, tokens), _ => Some{tokens})(Unit{})
    return P.Captured{P.Desk{domain, updated, records, prices, P.remove(pending, P.id(ticket))},
      P.Payment{ticket, auth, receipt}}

def capture(+desk: P.Desk, +ticket: P.Ticket, +proof: String, +now: U32) -> Maybe<&2, P.Captured>:
  P.Desk{domain, tokens, records, _, _} = desk
  P.Ticket{+invoice, +channel, +from, +payee, +until} = ticket
  D.Invoice{feed, version, seller, _, _, +cents, _, _, _} = invoice
  do Maybe<&2, P.Captured>:
    _ : Unit <- W.require(W.bounded(proof, 640) && U32.is_lt(now, until) &&
      P.supports(P.option(desk, feed, version), channel, cents) && P.address(payee) &&
      String.eq(payee, P.destination(domain, channel, invoice, from, until)))
    verified : Evidence <- check(channel, String.split(proof, '\t'), from, seller, cents, payee, until, now)
    next : P.Captured <- settle(records, ticket, verified, U32.to_nat(now), tokens, desk)
    return next

# Keep a single authoritative quote in the catalog. The receipt indexes it
# by both authorization and observed proof. A pending record cannot match.
def recorded(records: List<&2, J.Record>, +key: B.ArtifactId, +receipt: B.ArtifactId) -> Maybe<&2, J.Request>:
  match records:
    case []: None{}
    case J.Observed{+request, proof} <> rest:
      Bool.pick(Maybe<&2, J.Request>, B.ArtifactId.equal(key, Records.key(request)) && B.ArtifactId.equal(receipt, proof),
        Some{request}, recorded(rest, key, receipt))
    case _ <> rest: recorded(rest, key, receipt)

def provider(request: J.Request) -> B.ArtifactId:
  J.Request{_, key, _} = request
  key

# Recheck the exact observed transfer in this catalog at the release gate.
def funding(desk: P.Desk, payment: P.Payment, expected: D.Invoice, now: U32) -> Maybe<&2, D.Funding>:
  P.Desk{domain, _, Records.State{_, records}, _, _} = desk
  P.Payment{+ticket, key, +receipt} = payment
  P.Ticket{+actual, +channel, signer, payee, until} = ticket
  do Maybe<&2, D.Funding>:
    +request : J.Request <- recorded(records, key, receipt)
    issuer : B.ArtifactId <- identity(Bool.pick(String, String.eq(channel, "x402"), "WRIT-LOCAL-EIP3009", "WRIT-LOCAL-INVOICE"))
    _ : Unit <- W.require(P.same(actual, expected) && B.ArtifactId.equal(provider(request), issuer) &&
      P.enabled("both", channel) && String.eq(payee, P.destination(domain, channel, actual, signer, until)))
    live : Checkout.Offer <- offer(ticket)
    return D.Settled{J.Observed{request, receipt}, live, scale(channel), U32.to_nat(now)}

def required(ticket: P.Ticket) -> String:
  match ticket:
    case P.Ticket{D.Invoice{_, _, _, _, _, cents, serial, _, _}, "x402", signer, payee, until}:
      String.join([U32.show(serial), network(), asset(), payee, Nat.show(amount("x402", cents)), "60",
        token_name(), "1", "eip3009", signer, U32.show(until)], "\t")
    case _: ""
