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
import ./LAWS.bend as Laws
import ./Bounties.bend as H
import ./Requests.bend as Q
import ../../Ledger.bend as L
import ../drive/Checkout.bend as Checkout
import ../drive/SettlementJournal.bend as J
import ../drive/SettlementCatalog.bend as Records
import ./PaymentProof.bend as Proof
import ./Receipt.bend as Sheet
import ./History.bend as History

def Laws.stale_member_sequence(rev, last, members, feeds, orders, book, needs, actor, now, sequence, command, stale):
  %Equal.sym(Bool, C.expected(members, actor, sequence), False{}, stale) : {M.ready(Bool.and(_, U32.is_ge(now, last)), U32.is_lt(rev, 1024), command, C.State{rev, last, members, feeds, orders, book, needs}, actor, now) == C.Change{C.State{rev, last, members, feeds, orders, book, needs}, "STALE_REQUEST"} : C.Change}
  {==}

def Laws.failed_batch_keeps_head_and_balances(state, actor, now, feed):
  {==}

def Laws.duplicate_purchase(state, feed, actor, now, funded):
  match funded:
    case True{}: {==}
    case False{}: {==}

def Laws.invisible_listing(before, hidden, after, actor, outside):
  match before:
    case []:
      %Equal.sym(Bool, C.visible(hidden, actor), False{}, outside) : {X.listing(_, hidden) ++ X.listings(after, actor) == X.listings(after, actor) : String}
      {==}
    case head <> tail:
      %Laws.invisible_listing(tail, hidden, after, actor, outside) : {X.listing(C.visible(head, actor), head) ++ X.listings(List.append(&2, C.Feed, tail, hidden <> after), actor) == X.listing(C.visible(head, actor), head) ++ _ : String}
      {==}

def Laws.wrong_inbox(feed, seller, audience, buyer, price, serial, digest, asset, actor,
    version, expected, recorded, body, session, plan, intended, wrong):
  %Equal.sym(Bool, U32.is_eq(actor, buyer), False{}, wrong) : {X.to_buyer(_, D.Invoice{feed, expected, seller, audience, buyer, price, serial, digest, asset}, version, recorded, body, session, plan, intended) == "" : String}
  {==}

def Laws.expired_order(id, seller, buyer, price, left, until, rest, feed, book, now, expired):
  %Equal.sym(Bool, U32.is_lt(now, until), False{}, expired) : {O.active(_, O.distribute(rest, feed, book, now), C.Order{id, seller, buyer, price, left, until}, U32.is_eq(id, C.feed_id(feed)), feed, now) == O.distribute(rest, feed, book, now) : Maybe<&2, O.Batch>}
  {==}

def Laws.stale_publisher_generation(grant, signer, generation, now, stale):
  %Equal.sym(Bool, S.current(grant, generation), False{}, stale) : {S.consume(Bool.and(_, S.authorized(grant, signer, now)), grant) == None{} : Maybe<&2, S.Grant>}
  {==}

def unauthorized(current: Bool, grant: S.Grant) -> {S.consume(Bool.and(current, False{}), grant) == None{} : Maybe<&2, S.Grant>}:
  match current:
    case True{}: {==}
    case False{}: {==}

def Laws.unapproved_publisher(grant, signer, generation, now, denied):
  %Equal.sym(Bool, S.authorized(grant, signer, now), False{}, denied) : {S.consume(Bool.and(S.current(grant, generation), _), grant) == None{} : Maybe<&2, S.Grant>}
  unauthorized(S.current(grant, generation), grant)

def Laws.retain_file_policy(place, scope, id, name, size, schema, secrecy, untrusted, kinds, origins,
    source_schema, original_secrecy, original_untrusted, original_kinds, original_origins):
  {==}

def Laws.file_needs_fresh_evidence(terms, version, time, size, digest, body, place, scope, id, name,
    length, policy, live, grant, number, head, price):
  {==}

def Laws.refusal_discards_staged_state(original, staged, code, refused):
  %Equal.sym(Bool, String.eq(code, "OK"), False{}, refused) : {C.Change{Bool.pick(C.State, _, staged, original), code} == C.Change{original, code} : C.Change}
  {==}

def Laws.expired_bounty(id, buyer, topic, title, detail, ceiling, until, replies, feed, actor, now, expired):
  %Equal.sym(Bool, U32.is_lt(now, until), False{}, expired) : {Bool.and(_, H.proposal(C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, feed, actor)) == False{} : Bool}
  {==}

def Laws.private_reply(id, buyer, topic, title, detail, ceiling, until, replies, seller, listing,
    rest, feeds, actor, outside):
  %Equal.sym(Bool, Bool.or(U32.is_eq(actor, buyer), U32.is_eq(actor, seller)), False{}, outside) : {Q.visible_reply(Bool.and(_, Q.still_live(C.find(feeds, listing), C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, seller)), id, seller, listing) ++ Q.answers(rest, C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, feeds, actor) == Q.answers(rest, C.Need{id, buyer, topic, title, detail, ceiling, until, replies}, feeds, actor) : String}
  {==}

def Laws.prepared_cannot_fund(request, offer, scale, at, invoice, credits):
  {==}

def Laws.dispatched_cannot_fund(request, offer, scale, at, invoice, credits):
  {==}

def Laws.observed_preserves_credits(record, offer, scale, at, invoice, credits, current, range):
  %Equal.sym(Bool, D.observed(record, offer, scale, at, invoice), True{}, current) : {Bool.pick(Maybe<&2, L.State>, Bool.and(_, D.external_id(invoice)), Some{credits}, None{}) == Some{credits} : Maybe<&2, L.State>}
  %Equal.sym(Bool, D.external_id(invoice), True{}, range) : {Bool.pick(Maybe<&2, L.State>, _, Some{credits}, None{}) == Some{credits} : Maybe<&2, L.State>}
  {==}

def Laws.authorization_conflict(key, second, provider, other, id, buyer, invocation, offer, until, new_id, member, new_invocation, replacement, deadline, same):
  %Equal.sym(Bool, B.ArtifactId.equal(key, second), True{}, same) : {Bool.or(Bool.or(_, Nat.is_eq(invocation, new_invocation)), Nat.is_eq(id, new_id)) == True{} : Bool}
  {==}

def Laws.no_pending_receipt(first, second, wanted, receipt, rest):
  {==}

def Laws.device_cannot_pair(sequence, id, version, key, count):
  {==}

def Laws.missing_receipt_scope(state, actor, serial, denied):
  %Equal.sym(Maybe<&2, Sheet.Draft>, Sheet.draft(state, actor, serial), None{}, denied) : {X.checked(_, state, serial) == "" : String}
  {==}

def Laws.missing_receipt_delivery(state, buyer, serial, text, denied):
  %Equal.sym(Bool, String.eq(X.inbox(state, buyer, serial), ""), True{}, denied) : {Bool.pick(String, _, "", text) == "" : String}
  {==}

def Laws.invalid_page_stays_invalid(input):
  match input:
    case None{}: {==}
    case Some{_}: {==}
