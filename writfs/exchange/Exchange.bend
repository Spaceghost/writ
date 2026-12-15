import Base
import ../../contrib/rclone/bend/Wire.bend as W
import ./Library.bend as I
import ../../Backplane.bend as B
import ../../Transfer.bend as T
import ../../Negotiation.bend as N
import ../../lib/Sha256.bend as Sha
import ./Catalog.bend as C
import ./Delivery.bend as D
import ./Market.bend as M
import ./Source.bend as S
import ./Stream.bend as Stream
import ./Requests.bend as Q
import ../drive/Model.bend as Drive
import ./Files.bend as Files
import ./Verify.bend as V
import ./Bounties.bend as H
import ./Report.bend as R
import ./Tender.bend as P
import ./Billing.bend as Billing
import ./PaymentProof.bend as Proof
import ./Receipt.bend as Sheet
import ./History.bend as History
import ../../Ledger.bend as Ledger

# Host API. Provision the roster once from the operator, never from a browser
# action. Only a successful submission may advance the private journal. The
# host persists before making next(change) visible to any member.
def initial(names: String) -> C.State:
  C.initial(names)

def provision(+state: C.State, +domain: String) -> C.State:
  C.State{revision, _, members, _, _, _, _} = state
  Bool.pick(C.State, U32.is_eq(revision, 0) && W.token_ok(domain),
    C.with_desk(state, P.start(domain, C.accounts(members))), C.boot(False{}, []))

# The host creates a fresh random workspace identity once and pins it in
# the private journal. No client can select this namespace.
def workspace(names: String, domain: String) -> C.State:
  provision(initial(names), domain)

def current(state: C.State) -> U32:
  C.current(state)

def member(state: C.State, actor: U32) -> Bool:
  C.member(state, actor)

def submit(+state: C.State, actor: U32, +now: U32, header: String, body: String) -> C.Change:
  H.result(M.dispatch(H.as_of(state, now), actor, now, header, body), state)

# Only a local member session can pair a line publisher. A device may
# revoke its owner's grant. This restriction never authorizes a command,
# which must still pass ordinary admission under the authenticated slot.
def device_command(request: Maybe<&2, M.Request>) -> Bool:
  match request:
    case Some{M.Request{_, M.Connect{_, _, _, _}}}: False{}
    case Some{_}: True{}
    case None{}: False{}

def device_allowed(+header: String, +body: String) -> Bool:
  Bool.pick(Unit -> Bool, W.bounded(header, 384) && W.bounded(body, 8192),
    _ => device_command(M.request(String.split(header, '\t'), body)), _ => False{})(Unit{})

# File actions use a separate authenticated storage adapter. The host
# supplies its own Drive catalog, byte measurements and exact readback.
def file_plan(state: C.State, actor: U32, +now: U32, header: String) -> String:
  Files.plan(H.as_of(state, now), actor, now, header)

def file_submit(+state: C.State, actor: U32, +now: U32, header: String, catalog: Drive.State,
    size: U32, digest: String, read_size: U32, read_digest: String) -> C.Change:
  H.result(Files.submit(H.as_of(state, now), actor, now, header,
    Files.Evidence{catalog, size, digest, read_size, read_digest}), state)

def local_files(state: C.State, actor: U32) -> String:
  Files.local(state, actor)

def linked_files(state: C.State, actor: U32, catalog: Drive.State) -> String:
  Files.linked(state, actor, catalog)

# Authenticated source operations. Never use a browser-supplied key here.
def push(+state: C.State, signer: String, +now: U32, header: String, body: String) -> C.Change:
  H.result(Stream.push(H.as_of(state, now), signer, now, header, body), state)

def source_info(state: C.State, signer: String, now: U32, id: U32) -> String:
  Stream.info(state, signer, now, id)

def status(change: C.Change) -> String:
  C.status(change)

def next(change: C.Change) -> C.State:
  C.next(change)

# Operator command only. Fold every already verified header from the same
# read transaction. The report supplies no inputs to admission or recovery.
def report_start() -> R.Activity:
  R.empty()

def report_event(history: R.Activity, header: String) -> R.Activity:
  R.accepted(history, header)

def report(state: C.State, history: R.Activity, +now: U32) -> String:
  R.summary(H.as_of(state, now), history, now)

def yes(flag: Bool) -> String:
  Bool.pick(String, flag, "1", "0")

def line(fields: List<&2, String>) -> String:
  String.join(fields, "\t") ++ "\n"

def people(members: List<&2, C.Member>, +actor: U32, +book: C.Book) -> String:
  match members:
    case []: ""
    case C.Member{+slot, name, seq, _} <> rest:
      line(["M", U32.show(slot), name]) ++
        Bool.pick(String, U32.is_eq(actor, slot),
          line(["ME", U32.show(actor), U32.show(seq), Nat.show(C.balance(book, actor))]), "") ++
        people(rest, actor, book)

def file_row(asset: I.Asset, id: U32) -> String:
  match asset:
    case I.Observation{}: ""
    case I.File{place, _, _, name, _, _}: line(["D", U32.show(id), place, name])

# The offered metadata is separate from the delivery. Even a hash can
# reveal a low-entropy reading, so only parties to a receipt get its digest.
def listing(allowed: Bool, feed: C.Feed) -> String:
  match allowed:
    case False{}: ""
    case True{}:
      C.Feed{C.Terms{+id, seller, audience, price, topic, title, description},
        C.Update{version, time, size, _, _, asset}, live, _} = feed
      line(["F", U32.show(id), U32.show(seller), U32.show(audience), U32.show(price),
        topic, title, description, U32.show(version), U32.show(time), U32.show(size), yes(live)]) ++ file_row(asset, id)

def listings(feeds: List<&2, C.Feed>, +actor: U32) -> String:
  match feeds:
    case []: ""
    case +feed <> rest: listing(C.visible(feed, actor), feed) ++ listings(rest, actor)

def copy_row(id: U32, serial: U32) -> String:
  match serial:
    case 0: ""
    case n: line(["K", U32.show(id), U32.show(n)])

def copies(feeds: List<&2, C.Feed>, +actor: U32, +receipts: List<&2, C.Receipt>) -> String:
  match feeds:
    case []: ""
    case C.Feed{C.Terms{id, seller, +audience, _, _, _, _},
      C.Update{_, _, _, _, _, I.File{_, key, _, _, _, _}}, True{}, _} <> rest:
      Bool.pick(String, U32.is_eq(audience, 0) || U32.is_eq(audience, actor),
        copy_row(id, C.prior_file(receipts, actor, seller, key)), "") ++ copies(rest, actor, receipts)
    case _ <> rest: copies(rest, actor, receipts)

def source_row(grant: S.Grant, id: U32) -> String:
  match grant:
    case S.Offline{}: ""
    case S.Connected{key, serial, remaining, until}:
      line(["L", U32.show(id), U32.show(serial), U32.show(remaining), U32.show(until), key])

def sources(feeds: List<&2, C.Feed>, +actor: U32, +now: U32) -> String:
  match feeds:
    case []: ""
    case C.Feed{C.Terms{id, seller, _, _, _, _, _}, _, live, +grant} <> rest:
      Bool.pick(String, live && U32.is_eq(actor, seller) && S.active(grant, now),
        source_row(grant, id), "") ++ sources(rest, actor, now)

def standing(orders: List<&2, C.Order>, +actor: U32, +now: U32) -> String:
  match orders:
    case []: ""
    case C.Order{id, _, buyer, price, left, +until} <> rest:
      Bool.pick(String, U32.is_eq(actor, buyer) && U32.is_lt(now, until),
        line(["O", U32.show(id), U32.show(price), U32.show(left), U32.show(until)]), "") ++
        standing(rest, actor, now)

def method(kind: C.Method) -> String:
  match kind:
    case C.Manual{}: "0"
    case C.Recurring{}: "1"
    case C.Award{id}: "B" ++ U32.show(id)
    case C.External{_}: "P"

def sale_row(receipt: C.Receipt, +actor: U32) -> String:
  C.Receipt{D.Invoice{feed, version, +seller, _, +buyer, price, +serial, digest, _}, at, +kind,
    C.Update{_, published, size, _, _, _}, _, _, _} = receipt
  Bool.pick(String, U32.is_eq(actor, buyer) || U32.is_eq(actor, seller),
    line(["R", U32.show(serial), U32.show(feed), U32.show(version), U32.show(seller), U32.show(buyer),
      U32.show(price), U32.show(at), method(kind), U32.show(size), Sha.artifact_hex(digest), U32.show(published)]) ++
      Billing.paid(kind, serial), "")

def sales(receipts: List<&2, C.Receipt>, +actor: U32) -> String:
  match receipts:
    case []: ""
    case head <> rest: sale_row(head, actor) ++ sales(rest, actor)

def projection(valid: Bool, state: C.State, +actor: U32, +now: U32) -> String:
  match valid:
    case False{}: ""
    case True{}:
      C.State{_, _, members, +feeds, orders, +book, needs} = state
      C.Book{_, _, +receipts, _} = book
      "WRIT-EXCHANGE1\n" ++ people(members, actor, book) ++ listings(feeds, actor) ++
        copies(feeds, actor, receipts) ++ sources(feeds, actor, now) ++ Billing.rows(book, feeds, actor, now) ++
        Q.rows(Q.current(needs, now), feeds, actor) ++
        standing(orders, actor, now) ++ sales(receipts, actor)

# Public metadata boundary. Another member's sequence, orders, balances and
# unrelated transactions never enter the returned string.
def view(+state: C.State, +actor: U32, +now: U32) -> String:
  C.State{_, last, _, _, _, _, _} = state
  +current = H.as_of(state, now)
  projection(member(current, actor) && U32.is_ge(now, last), current, actor, now)

def verified(actual: Maybe<&2, B.ArtifactId>, expected: B.ArtifactId, body: String) -> String:
  match actual:
    case None{}: ""
    case Some{digest}: Bool.pick(String, B.ArtifactId.equal(digest, expected), body, "")

def content(asset: I.Asset, expected: B.ArtifactId, +body: String) -> String:
  match asset:
    case I.Observation{}: verified(Sha.digest_hex(body), expected, body)
    case I.File{_, _, _, _, +size, _}:
      Bool.pick(String, String.eq(body, "") && I.within_limit(size),
        String.join(["FILE", U32.show(size), Sha.artifact_hex(expected)], "\t"), "")

def original(ok: Bool, asset: I.Asset, expected: B.ArtifactId, body: String) -> String:
  match ok:
    case False{}: ""
    case True{}: content(asset, expected, body)

def verify_artifact(+invoice: D.Invoice, version: U32, recorded: B.ArtifactId,
    body: String, +session: N.Session, plan: T.Plan, intended: B.ArtifactId) -> String:
  D.Invoice{_, expected, _, _, _, _, _, +digest, asset} = invoice
  ok = U32.is_eq(version, expected) &&
    N.Session.is(session, N.Committed{}) && N.Request.equal(N.Session.request(session), D.request(invoice)) &&
    T.Plan.equal(plan, D.plan(invoice)) && B.ArtifactId.equal(recorded, digest) && B.ArtifactId.equal(intended, digest)
  original(ok, asset, digest, body)

def to_buyer(same: Bool, invoice: D.Invoice, version: U32, recorded: B.ArtifactId,
    body: String, session: N.Session, plan: T.Plan, intended: B.ArtifactId) -> String:
  match same:
    case False{}: ""
    case True{}: verify_artifact(invoice, version, recorded, body, session, plan, intended)

def verify_delivery(+invoice: D.Invoice, actor: U32, version: U32, recorded: B.ArtifactId,
    body: String, session: N.Session, plan: T.Plan, intended: B.ArtifactId) -> String:
  D.Invoice{_, _, _, _, buyer, _, _, _, _} = invoice
  to_buyer(U32.is_eq(actor, buyer), invoice, version, recorded, body, session, plan, intended)

# Verify the recorded observation at the original sale time. Reopening a
# receipt after the quote expired does not spend the authorization again.
def observed(funding: Maybe<&2, D.Funding>, invoice: D.Invoice) -> Bool:
  match funding:
    case Some{D.Settled{record, offer, scale, at}}: D.observed(record, offer, scale, at, invoice)
    case _: False{}

def paid(method: C.Method, desk: P.Desk, +invoice: D.Invoice, at: U32) -> Bool:
  match method:
    case C.External{payment}: observed(Proof.funding(desk, payment, invoice, at), invoice)
    case _: Nat.is_le(D.id(invoice), 256n)

# Recover exactly the existing buyer's committed delivery. No new transfer,
# new destination, or lookup of the current seller head is permitted.
def recover(receipt: C.Receipt, actor: U32, +desk: P.Desk, ledger: Ledger.State) -> String:
  match receipt:
    case C.Receipt{+invoice, at, +kind, C.Update{version, _, size, recorded, +body, +asset}, session, expense,
      B.WriteIntent{plan, output, label, B.Network{}, intended}}:
      ok = Sheet.accounted(kind, desk, ledger, invoice) && paid(kind, desk, invoice, at) && V.size(asset, size, body) &&
        V.asset(asset, D.asset(invoice)) && V.policy(output, D.policy(invoice)) &&
        V.recipient(label, invoice) && V.expense(expense, invoice)
      Bool.pick(Unit -> String, ok,
        _ => verify_delivery(invoice, actor, version, recorded, body, session, plan, intended), _ => "")(Unit{})
    case _: ""

def lookup(receipts: List<&2, C.Receipt>, +actor: U32, +wanted: U32, +desk: P.Desk, +ledger: Ledger.State) -> String:
  match receipts:
    case []: ""
    case +receipt <> rest:
      C.Receipt{D.Invoice{_, _, _, _, _, _, serial, _, _}, _, _, _, _, _, _} = receipt
      Bool.pick(Unit -> String, U32.is_eq(serial, wanted), _ => recover(receipt, actor, desk, ledger),
        _ => lookup(rest, actor, wanted, desk, ledger))(Unit{})

# Public buyer inbox boundary. An absent or unauthorized receipt and an
# inconsistent artifact all produce the same empty result. Files return a
# size and SHA-256 for an exact local readback, observations return hex.
def inbox(state: C.State, +actor: U32, serial: U32) -> String:
  C.State{_, _, members, _, _, C.Book{_, ledger, receipts, desk}, _} = state
  Bool.pick(Unit -> String, C.known(members, actor), _ => lookup(receipts, actor, serial, desk, ledger),
    _ => "")(Unit{})

def checked(draft: Maybe<&2, Sheet.Draft>, state: C.State, serial: U32) -> String:
  match draft:
    case None{}: ""
    case Some{Sheet.Draft{buyer, text}}:
      Bool.pick(String, String.eq(inbox(state, buyer, serial), ""), "", text)

# No payload is returned here. Revalidate the committed buyer delivery
# before signing its bounded metadata for either participant.
def statement(+state: C.State, actor: U32, +serial: U32) -> String:
  checked(Sheet.draft(state, actor, serial), state, serial)

def check_statement(expected: String, verified: String, +text: String, size: U32, digest: String) -> Bool:
  Bool.pick(Unit -> Bool, W.bounded(text, 1536),
    _ => Sheet.matches(String.split(text, '\n'), expected, verified, size, digest), _ => False{})(Unit{})

# Offline only. The host checks every Ed25519 signature and measures the
# original bytes before supplying each row. Any bad row invalidates the page.
def history_start() -> History.Page:
  History.Empty{}

def history_line(page: History.Page, expected: String, verified: String, +text: String,
    +size: U32, digest: String) -> History.Page:
  Bool.pick(Unit -> History.Page, U32.is_le(size, 4096) && check_statement(expected, verified, text, size, digest),
    _ => History.advance(page, History.parse(String.split(text, '\n'))), _ => History.Invalid{})(Unit{})

def history_count(page: History.Page) -> U32:
  History.count(page)

# Operator only. The input is the digest of an opaque confirmation reference.
def confirmation(state: C.State, reference: String) -> String:
  Sheet.invoice(state, reference)

def transaction(receipts: List<&2, C.Receipt>, +actor: U32, +wanted: U32) -> String:
  match receipts:
    case []: ""
    case C.Receipt{D.Invoice{_, _, _, _, buyer, _, serial, _, _}, _,
      C.External{P.Payment{_, _, proof}}, _, _, _, _} <> rest:
      Bool.pick(String, U32.is_eq(serial, wanted) && U32.is_eq(actor, buyer),
        Sha.artifact_hex(proof), transaction(rest, actor, wanted))
    case _ <> rest: transaction(rest, actor, wanted)

# The local payment response identifies just this buyer's receipt.
def transaction_id(state: C.State, actor: U32, serial: U32) -> String:
  C.State{_, _, _, _, _, C.Book{_, _, receipts, _}, _} = state
  transaction(receipts, actor, serial)

# A private S3 read requires a current checked file. Its result still goes
# through file_submit with a fresh catalog and the observed artifact.
def file_fetch(state: C.State, actor: U32, +now: U32, +header: String, external: Drive.State) -> Bool:
  +current = H.as_of(state, now)
  Files.fetchable(Files.decode(W.bounded(header, 384), current, actor, now, header), current, external)

# Application-facing observation endpoints. The native operator uses
# invoices locally, never via an HTTP route.
def challenge(state: C.State, actor: U32, +now: U32, serial: U32) -> String:
  Billing.required(Billing.ticket(H.as_of(state, now), actor, now, serial))

def invoices(state: C.State, +now: U32) -> String:
  Billing.invoices(H.as_of(state, now), now)

# Separate trusted payment boundary. All steps re-evaluate the proposal,
# and only the final submission can issue a change. The byte path is shared
# with other Drive handoffs. No member action provides these proofs.
def payment_plan(state: C.State, +actor: U32, +now: U32, header: String, proof: String) -> String:
  Files.route(Files.payment(H.as_of(state, now), actor, now, header, proof), actor)

def payment_fetch(state: C.State, actor: U32, +now: U32, header: String, proof: String, external: Drive.State) -> Bool:
  +current = H.as_of(state, now)
  Files.fetchable(Files.payment(current, actor, now, header, proof), current, external)

def payment_submit(+state: C.State, +actor: U32, +now: U32, header: String, proof: String,
    catalog: Drive.State, size: U32, digest: String, read_size: U32, read_digest: String) -> C.Change:
  +current = H.as_of(state, now)
  action = Files.payment(current, actor, now, header, proof)
  H.result(Files.execute(action, current, actor, now, Files.Evidence{catalog, size, digest, read_size, read_digest}), state)
