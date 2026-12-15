import Base
import ./Library.bend as I
import ../../Backplane.bend as B
import ../../Negotiation.bend as N
import ../../Transfer.bend as T
import ./Catalog.bend as C
import ./Delivery.bend as D
import ./Orders.bend as O
import ./Source.bend as S
import ./Market.bend as M
import ./Exchange.bend as X
import ./Bounties.bend as H
import ./Requests.bend as Q
import ../drive/Authority.bend as A
import ../../Ledger.bend as L
import ../drive/Checkout.bend as Checkout
import ../drive/SettlementJournal.bend as J
import ../drive/SettlementCatalog.bend as Records
import ./PaymentProof.bend as Proof
import ./Receipt.bend as Sheet
import ./History.bend as History

# These laws concern the monitor's pure decisions on the supplied state.
# The host still owes session authentication, exact bytes and serialization.
law stale_member_sequence:
  for rev: U32
  for last: U32
  for members: List<&2, C.Member>
  for feeds: List<&2, C.Feed>
  for orders: List<&2, C.Order>
  for book: C.Book
  for needs: List<&2, C.Need>
  for actor: U32
  for now: U32
  for sequence: U32
  for command: M.Command
  for stale: {C.expected(members, actor, sequence) == False{} : Bool}
  {M.submitted(Some{M.Request{sequence, command}}, C.State{rev, last, members, feeds, orders, book, needs}, actor, now) ==
    C.Change{C.State{rev, last, members, feeds, orders, book, needs}, "STALE_REQUEST"} : C.Change}

# An expired head order contributes neither a charge nor a delivery to the
# batch, even when the tail has already admitted orders for other readers.
law expired_order:
  for id: U32
  for seller: U32
  for buyer: U32
  for price: U32
  for left: U32
  for until: U32
  for rest: List<&2, C.Order>
  for feed: C.Feed
  for book: C.Book
  for now: U32
  for expired: {U32.is_lt(now, until) == False{} : Bool}
  {O.distribute(C.Order{id, seller, buyer, price, left, until} <> rest, feed, book, now) ==
    O.distribute(rest, feed, book, now) : Maybe<&2, O.Batch>}

law failed_batch_keeps_head_and_balances:
  for state: C.State
  for actor: U32
  for now: U32
  for feed: C.Feed
  {M.published(None{}, state, actor, now, feed) == C.Change{state, "DELIVERY_REFUSED"} : C.Change}

law duplicate_purchase:
  for state: C.State
  for feed: C.Feed
  for actor: U32
  for now: U32
  for funded: Bool
  {M.buy(True{}, True{}, funded, state, feed, actor, now) == C.Change{state, "ALREADY_COLLECTED"} : C.Change}

# Equality of the projected listing text, given that the other feed records
# are fixed. This says nothing about timing or global identifier allocation.
law invisible_listing:
  for before: List<&2, C.Feed>
  for hidden: C.Feed
  for after: List<&2, C.Feed>
  for actor: U32
  for outside: {C.visible(hidden, actor) == False{} : Bool}
  {X.listings(List.append(&2, C.Feed, before, hidden <> after), actor) ==
    X.listings(List.append(&2, C.Feed, before, after), actor) : String}

law wrong_inbox:
  for feed: U32
  for seller: U32
  for audience: U32
  for buyer: U32
  for price: U32
  for serial: U32
  for digest: B.ArtifactId
  for asset: I.Asset
  for actor: U32
  for version: U32
  for expected: U32
  for recorded: B.ArtifactId
  for body: String
  for session: N.Session
  for plan: T.Plan
  for intended: B.ArtifactId
  for wrong: {U32.is_eq(actor, buyer) == False{} : Bool}
  {X.verify_delivery(D.Invoice{feed, expected, seller, audience, buyer, price, serial, digest, asset},
    actor, version, recorded, body, session, plan, intended) == "" : String}

# A previous approval cannot be revived by reuse of its public key.
law stale_publisher_generation:
  for grant: S.Grant
  for signer: String
  for generation: U32
  for now: U32
  for stale: {S.current(grant, generation) == False{} : Bool}
  {S.use(grant, signer, generation, now) == None{} : Maybe<&2, S.Grant>}

law unapproved_publisher:
  for +grant: S.Grant
  for signer: String
  for generation: U32
  for now: U32
  for denied: {S.authorized(grant, signer, now) == False{} : Bool}
  {S.use(grant, signer, generation, now) == None{} : Maybe<&2, S.Grant>}

# A sale adds a rule without dropping an origin or widening any inherited
# operation mask. This is the full policy used by D.policy on file invoices.
law retain_file_policy:
  for place: String
  for scope: String
  for id: U32
  for name: String
  for size: U32
  for schema: U32
  for secrecy: T.Bits64
  for untrusted: T.Bits64
  for kinds: U32
  for origins: T.Origins
  for source_schema: U32
  for original_secrecy: T.Bits64
  for original_untrusted: T.Bits64
  for original_kinds: U32
  for original_origins: T.Origins
  {I.inherited(I.File{place, scope, id, name, size,
      T.OutputPolicy{source_schema, original_secrecy, original_untrusted, original_kinds, original_origins}},
      T.OutputPolicy{schema, secrecy, untrusted, kinds, origins}) ==
    T.OutputPolicy{schema, T.Bits64.join(secrecy, original_secrecy),
      T.Bits64.join(untrusted, original_untrusted), U32.and(kinds, original_kinds),
      A.append_origins(origins, original_origins)} : T.OutputPolicy}

# No ordinary feed purchase can take a Drive asset without the storage path.
law file_needs_fresh_evidence:
  for terms: C.Terms
  for version: U32
  for time: U32
  for size: U32
  for digest: B.ArtifactId
  for body: String
  for place: String
  for scope: String
  for id: U32
  for name: String
  for length: U32
  for policy: T.OutputPolicy
  for live: Bool
  for grant: S.Grant
  for number: U32
  for head: U32
  for price: U32
  {M.ordinary(M.Buy{number, head, price}, C.Feed{terms, C.Update{version, time, size, digest, body,
    I.File{place, scope, id, name, length, policy}}, live, grant}) == False{} : Bool}

# All refusals keep the exact prior state. In particular a provisionally
# canceled hold cannot disappear on a failed award.
law refusal_discards_staged_state:
  for original: C.State
  for staged: C.State
  for code: String
  for refused: {String.eq(code, "OK") == False{} : Bool}
  {H.result(C.Change{staged, code}, original) == C.Change{original, code} : C.Change}

law expired_bounty:
  for id: U32
  for buyer: U32
  for topic: String
  for title: String
  for detail: String
  for ceiling: U32
  for until: U32
  for replies: List<&2, C.Reply>
  for feed: C.Feed
  for actor: U32
  for now: U32
  for expired: {U32.is_lt(now, until) == False{} : Bool}
  {H.matches(C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, feed, actor, now) == False{} : Bool}

# An unrelated member's request text is unchanged by adding a private reply.
law private_reply:
  for id: U32
  for buyer: U32
  for topic: String
  for title: String
  for detail: String
  for ceiling: U32
  for until: U32
  for replies: List<&2, C.Reply>
  for seller: U32
  for listing: U32
  for rest: List<&2, C.Reply>
  for feeds: List<&2, C.Feed>
  for actor: U32
  for outside: {Bool.or(U32.is_eq(actor, buyer), U32.is_eq(actor, seller)) == False{} : Bool}
  {Q.answers(C.Reply{seller, listing} <> rest, C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, feeds, actor) ==
    Q.answers(rest, C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, feeds, actor) : String}

# A mere reservation or dispatch cannot satisfy the payment precondition
# of D.funded. A successful observed charge returns the exact input credit
# ledger, including all unrelated buyer holds and invocation history.
law prepared_cannot_fund:
  for request: J.Request
  for offer: Checkout.Offer
  for scale: Nat
  for at: Nat
  for invoice: D.Invoice
  for credits: L.State
  {D.charge(D.Settled{J.Prepared{request}, offer, scale, at}, invoice, credits) == None{} : Maybe<&2, L.State>}

law dispatched_cannot_fund:
  for request: J.Request
  for offer: Checkout.Offer
  for scale: Nat
  for at: Nat
  for invoice: D.Invoice
  for credits: L.State
  {D.charge(D.Settled{J.Unresolved{request}, offer, scale, at}, invoice, credits) == None{} : Maybe<&2, L.State>}

law observed_preserves_credits:
  for record: J.Record
  for offer: Checkout.Offer
  for scale: Nat
  for at: Nat
  for invoice: D.Invoice
  for credits: L.State
  for current: {D.observed(record, offer, scale, at, invoice) == True{} : Bool}
  for range: {D.external_id(invoice) == True{} : Bool}
  {D.charge(D.Settled{record, offer, scale, at}, invoice, credits) == Some{credits} : Maybe<&2, L.State>}

# Canonical authorizations cannot be consumed twice, even if the second
# quote, receipt, facilitator and delivery resource are different.
law authorization_conflict:
  for key: B.ArtifactId
  for second: B.ArtifactId
  for provider: B.ArtifactId
  for other: B.ArtifactId
  for id: Nat
  for buyer: Nat
  for invocation: Nat
  for offer: Checkout.Offer
  for until: Nat
  for new_id: Nat
  for member: Nat
  for new_invocation: Nat
  for replacement: Checkout.Offer
  for deadline: Nat
  for same: {B.ArtifactId.equal(key, second) == True{} : Bool}
  {Records.conflicts(J.Request{key, provider, Checkout.Quote{id, buyer, invocation, offer, until}},
    J.Request{second, other, Checkout.Quote{new_id, member, new_invocation, replacement, deadline}}) == True{} : Bool}

law no_pending_receipt:
  for first: J.Request
  for second: J.Request
  for wanted: B.ArtifactId
  for receipt: B.ArtifactId
  for rest: List<&2, J.Record>
  {Proof.recorded(J.Prepared{first} <> J.Unresolved{second} <> rest, wanted, receipt) ==
    Proof.recorded(rest, wanted, receipt) : Maybe<&2, J.Request>}

# Even a well-formed pairing command must be rejected by device admission.
# Whether the host authenticates the actual device remains a separate check.
law device_cannot_pair:
  for sequence: U32
  for id: U32
  for version: U32
  for key: String
  for count: U32
  {X.device_command(Some{M.Request{sequence, M.Connect{id, version, key, count}}}) == False{} : Bool}

# Issuing portable evidence needs both a party-scoped draft and independent
# recovery of its buyer delivery. Missing either must yield no text to sign.
law missing_receipt_scope:
  for state: C.State
  for actor: U32
  for serial: U32
  for denied: {Sheet.draft(state, actor, serial) == None{} : Maybe<&2, Sheet.Draft>}
  {X.statement(state, actor, serial) == "" : String}

law missing_receipt_delivery:
  for state: C.State
  for buyer: U32
  for serial: U32
  for text: String
  for denied: {String.eq(X.inbox(state, buyer, serial), "") == True{} : Bool}
  {X.checked(Some{Sheet.Draft{buyer, text}}, state, serial) == "" : String}

# A well-formed suffix cannot restore a page invalidated by an earlier row.
law invalid_page_stays_invalid:
  for input: Maybe<&2, History.Entry>
  {History.advance(History.Invalid{}, input) == History.Invalid{} : History.Page}
