import Base
import ./Library.bend as I
import ../../Core.bend as C
import ../../Dlm.bend as D
import ../../Transfer.bend as T
import ../../Negotiation.bend as N
import ../../Ledger.bend as L
import ../../Frontend.bend as F
import ../../Backplane.bend as B
import ../../DataOS.bend as OS
import ../../contrib/rclone/bend/Wire.bend as W
import ../../contrib/rclone/bend/Authority.bend as Copy
import ../drive/Checkout.bend as Checkout
import ../drive/SettlementJournal.bend as Journal

# Internal to the local exchange. The monitor resolves this record from one
# live offer and a buyer action or a current standing order. No wire request
# supplies an invoice, grant, payment witness, balance or capability.
type Invoice is Data:
  Invoice{feed: U32, version: U32, seller: U32, audience: U32, buyer: U32,
    price: U32, serial: U32, artifact: B.ArtifactId, asset: I.Asset}

type Sale is Data:
  Sale{credits: L.State, session: N.Session, expense: L.State, intent: B.WriteIntent}

# Only an observed record from the monitor's durable settlement catalog
# can satisfy the second branch. The browser cannot submit either value.
type Funding is Data:
  Local{}
  Settled{record: Journal.Record, offer: Checkout.Offer, scale: Nat, at: Nat}

# Each serial identifies one committed sale in the store. The source object
# namespace is separate from the buyer inbox namespace. Each inbox version
# is immutable, including when the publisher later replaces the feed head.
def source(invoice: Invoice) -> T.ObjectVersion:
  Invoice{feed, version, _, _, _, _, _, _, asset} = invoice
  I.source(asset, feed, version)

def destination(invoice: Invoice) -> T.ObjectVersion:
  Invoice{_, _, _, _, buyer, _, serial, _, _} = invoice
  T.ObjectVersion{Nat.add(10000n, U32.to_nat(buyer)), U32.to_nat(serial)}

def id(invoice: Invoice) -> Nat:
  Invoice{_, _, _, _, _, _, serial, _, _} = invoice
  U32.to_nat(serial)

def reader(invoice: Invoice) -> Nat:
  Invoice{_, _, _, _, buyer, _, _, _, _} = invoice
  U32.to_nat(buyer)

# One serialized, in-process copy has three logical instants. The outer
# monitor checks wall time on the order. A capability lives only inside this
# transaction. The serial pins the policy/authority snapshot in both cores.
def stamp(+invoice: Invoice) -> T.Stamp:
  T.Stamp{1n, id(invoice), id(invoice)}

def core_stamp(invoice: Invoice) -> C.Stamp:
  Invoice{_, _, _, _, _, _, +serial, _, _} = invoice
  C.Stamp{C.Bits64{1, 0}, C.Bits64{serial, 0}, C.Bits64{serial, 0}}

def plan(+invoice: Invoice) -> T.Plan:
  T.Plan{stamp(invoice), id(invoice), T.OCons{source(invoice), T.OEnd{}},
    destination(invoice), Copy.copy_code(), T.Copy{}, C.bytes_type()}

# Asset and member identifiers are local to this credit pool. They have no
# monetary value or meaning as external network or payout credentials.
def offer(+invoice: Invoice) -> Checkout.Offer:
  Invoice{_, _, seller, _, _, price, _, artifact, _} = invoice
  asset = {B.ArtifactId{T.CodeId{1465010516, 10, 1, 0, 0, 0, 0, 0}} : B.ArtifactId}
  payee = {B.ArtifactId{T.CodeId{1465010516, 11, seller, 0, 0, 0, 0, 0}} : B.ArtifactId}
  Checkout.Offer{id(invoice), Checkout.File{source(invoice), artifact},
    Checkout.Price{asset, payee, U32.to_nat(price)}, 4n}

def terms(price: U32, +invoice: Invoice) -> Maybe<&2, Unit>:
  match price:
    case 0: Some{Unit{}}
    case _:
      do Maybe<&2, Unit>:
        quote : Checkout.Quote <- Checkout.fixed_quote(offer(invoice), id(invoice), reader(invoice), id(invoice), 4n, 1n)
        _ : Unit <- W.require(Checkout.current_quote(offer(invoice), quote, reader(invoice), id(invoice), 3n))
        return Unit{}

def applied(change: L.Outcome) -> Maybe<&2, L.State>:
  match change:
    case L.Applied{next}: Some{next}
    case _: None{}

def credit(+paid: L.State, +payee: Nat, +amount: Nat) -> Maybe<&2, L.State>:
  L.State{+rev, +accounts, holds, seen, committed} = paid
  +previous = L.balance(paid, payee)
  do Maybe<&2, L.State>:
    _ : Unit <- W.require(L.account_present(L.account_find(accounts, payee)) &&
      L.has_successor(rev) && L.add_fits(previous, amount))
    return L.State{L.bounded_successor(rev), L.account_set(accounts, payee,
      L.bounded_add(previous, amount)), holds, seen, committed}

# The source fee and the zero-cost compute reservation are distinct. This
# provisional accounting becomes durable only together with the write intent.
def move(+invoice: Invoice, +credits: L.State) -> Maybe<&2, L.State>:
  Invoice{_, _, seller, _, _, price, _, _, _} = invoice
  +payee = U32.to_nat(seller)
  +amount = U32.to_nat(price)
  do Maybe<&2, L.State>:
    +held : L.State <- applied(L.reserve(credits, L.revision(credits),
      L.Hold{id(invoice), id(invoice), reader(invoice), amount, 4n}, 1n))
    +paid : L.State <- applied(L.commit(held, L.revision(held), id(invoice), id(invoice), reader(invoice), amount, 3n))
    updated : L.State <- credit(paid, payee, amount)
    return updated

def observed(record: Journal.Record, +live: Checkout.Offer, +scale: Nat, at: Nat,
    +invoice: Invoice) -> Bool:
  match record:
    case Journal.Observed{+request, proof}:
      Journal.Request{authorization, provider, Checkout.Quote{quote, _, _, _, _}} = request
      Checkout.Offer{_, resource, Checkout.Price{_, _, amount}, _} = live
      Invoice{_, _, _, _, _, +cents, _, artifact, _} = invoice
      Journal.nonzero(authorization) && Journal.nonzero(provider) && Journal.nonzero(proof) &&
        Nat.is_eq(quote, id(invoice)) && Journal.request_current(request, live, reader(invoice), id(invoice), at) &&
        Checkout.same_resource(resource, Checkout.File{source(invoice), artifact}) &&
        U32.is_gt(cents, 0) && U32.is_le(cents, 10000) && (Nat.is_eq(scale, 1n) || Nat.is_eq(scale, 10000n)) &&
        Nat.is_eq(amount, Nat.mul(U32.to_nat(cents), Bool.pick(Nat, Nat.is_eq(scale, 10000n), 10000n, 1n)))
    case _: False{}

def external_id(invoice: Invoice) -> Bool:
  Invoice{_, _, _, _, _, _, +serial, _, _} = invoice
  U32.is_gt(serial, 20000) && U32.is_le(serial, 21024)

def charge(funding: Funding, +invoice: Invoice, credits: L.State) -> Maybe<&2, L.State>:
  match funding:
    case Local{}:
      Invoice{_, _, _, _, _, +price, +serial, _, _} = invoice
      do Maybe<&2, L.State>:
        _ : Unit <- W.require(U32.is_le(price, 1000) && U32.is_le(serial, 256))
        _ : Unit <- terms(price, invoice)
        updated : L.State <- move(invoice, credits)
        return updated
    case Settled{record, live, scale, at}:
      Bool.pick(Maybe<&2, L.State>, observed(record, live, scale, at, invoice) &&
        external_id(invoice), Some{credits}, None{})

def rule(price: U32, quote: Nat) -> T.PaymentRule:
  match price:
    case 0: T.Free{}
    case _: T.Charge{quote, Copy.copy_kind()}

def payments(price: U32, +invoice: Invoice) -> T.Payments:
  match price:
    case 0: T.PayEnd{}
    case _: T.PayCons{T.PaymentWitness{id(invoice), source(invoice), id(invoice), Copy.copy_code(),
      T.Copy{}, destination(invoice), id(invoice), 4n}, T.PayEnd{}}

def restriction(member: U32) -> T.Bits64:
  match member:
    case 0: T.Bits64.zero()
    case n: T.Bits64{U32.shln(1, U32.to_nat(n)), 0}

def label(seller: U32, audience: U32) -> D.Label:
  match audience:
    case 0: D.public_untrusted()
    case member: D.Label{D.Rule{D.Named{(seller - 1 : U32)}, D.Named{(member - 1 : U32)}},
      D.Rule{D.Bottom{}, D.Bottom{}}}

def sale_rule(+invoice: Invoice) -> T.OutputPolicy:
  Invoice{_, _, _, +audience, _, price, _, _, _} = invoice
  T.OutputPolicy{C.bytes_type(), restriction(audience), Copy.untrusted(), Copy.copy_kind(),
    T.RCons{T.OriginRule{source(invoice), restriction(audience), Copy.untrusted(), Copy.copy_kind(),
      T.CCons{Copy.copy_code(), T.CEnd{}}, rule(price, id(invoice))}, T.REnd{}}}

def policy(+invoice: Invoice) -> T.OutputPolicy:
  Invoice{_, _, _, _, _, _, _, _, asset} = invoice
  I.inherited(asset, sale_rule(invoice))

def transfer(+invoice: Invoice, now: Nat, paid: T.Payments) -> T.Context:
  Invoice{_, _, +seller, _, buyer, _, _, _, _} = invoice
  +scope = {T.GrantScope{id(invoice), T.OCons{source(invoice), T.OEnd{}}, destination(invoice),
    T.WriteDomain{reader(invoice)}, Copy.copy_code(), T.Copy{}, stamp(invoice), 4n} : T.GrantScope}
  T.Context{stamp(invoice), now,
    T.SCons{T.OutputPolicy.as_source(policy(invoice), source(invoice),
      T.ReadDomain{U32.to_nat(seller)}, id(invoice)), T.SEnd{}},
    T.DestinationPolicy{destination(invoice), T.WriteDomain{reader(invoice)}, id(invoice),
      C.bytes_type(), restriction(buyer), Copy.untrusted(), Copy.copy_kind()},
    T.ApprovedOperation{Copy.copy_code(), T.Copy{}, id(invoice), T.TCons{C.bytes_type(), T.TEnd{}}, C.bytes_type()},
    T.ReadCons{T.ReadGrant{source(invoice), T.ReadDomain{U32.to_nat(seller)}, scope}, T.ReadEnd{}},
    T.WriteCons{T.WriteGrant{destination(invoice), T.WriteDomain{reader(invoice)}, scope}, T.WriteEnd{}}, paid}

def request(+invoice: Invoice) -> N.Request:
  N.Request{plan(invoice), reader(invoice), id(invoice), 0n, 4n}

# Only a fixed local identity copy is registered. Like the reference copy
# profile, the nonce distinguishes a transaction. No external worker, random
# challenge protocol or untrusted execution result participates.
def negotiation(+invoice: Invoice, now: Nat, paid: T.Payments) -> N.Context:
  Invoice{_, _, _, _, _, _, serial, _, _} = invoice
  +nonce = Copy.nonce(serial)
  +context = transfer(invoice, now, paid)
  N.Context{context,
    Copy.resolved_approvals(T.required_origins(plan(invoice), context), plan(invoice)),
    N.Challenges{N.Challenge{id(invoice), plan(invoice), nonce, 2n, 4n}, N.NoChallenges{}},
    N.Samples{N.Sample{id(invoice), plan(invoice), id(invoice), nonce, True{}, 4n}, N.NoSamples{}},
    N.Budgets{N.Budget{id(invoice), plan(invoice), reader(invoice), id(invoice), 0n, 4n}, N.NoBudgets{}}}

def reserve(+invoice: Invoice, +context: N.Context) -> N.ReservationStep:
  +opened = N.open(request(invoice))
  +pinned = N.Step.session(N.pin(opened, N.Session.revision(opened), Copy.copy_code(),
    negotiation(invoice, 1n, T.PayEnd{})))
  +challenged = N.Step.session(N.challenge(pinned, N.Session.revision(pinned), id(invoice), context))
  +sampled = N.Step.session(N.sample(challenged, N.Session.revision(challenged), id(invoice), context))
  +approved = N.Step.session(N.approve(sampled, N.Session.revision(sampled), context))
  +expense = L.empty(L.Accounts{L.Account{reader(invoice), 0n}, L.NoAccounts{}})
  N.reserve(approved, N.Session.revision(approved), L.revision(expense), id(invoice), context, expense)

def caller(+invoice: Invoice) -> F.Caller:
  Invoice{_, _, _, _, _, _, serial, _, _} = invoice
  F.Caller{reader(invoice), Copy.internal_token(serial)}

def registry(+invoice: Invoice) -> F.Registry:
  Invoice{_, _, _, _, _, _, serial, _, _} = invoice
  F.Registered{F.Capability{Copy.internal_token(serial), reader(invoice), plan(invoice),
    F.request_rights(F.Execute{}), id(invoice), 4n}, F.EmptyRegistry{}}

def open(change: F.Change, +invoice: Invoice) -> F.Change:
  match change:
    case F.Rejected{old}: F.Rejected{old}
    case F.Changed{+mounted, handle}:
      F.open(mounted, registry(invoice), F.revision(mounted), F.Ref{caller(invoice), handle},
        F.request_rights(F.Execute{}), F.Live{id(invoice), 3n})

def descriptor(+invoice: Invoice) -> F.Change:
  +empty = F.empty()
  open(F.mount(empty, registry(invoice), F.revision(empty), caller(invoice),
    F.request_rights(F.Execute{}), F.Live{id(invoice), 3n}), invoice)

def graph(+invoice: Invoice) -> C.Graph:
  +rules = policy(invoice)
  C.Graph{core_stamp(invoice),
    [C.State{C.bytes_type(), Copy.core_bits(Copy.policy_secrecy(rules)),
      Copy.core_bits(Copy.policy_untrusted(rules)), C.read_effect()}, C.State.typed(C.bytes_type())],
    [C.Edge{0, 1}], [], [C.Edge{0, 1}]}

def sink(buyer: U32) -> C.Sink:
  C.Sink{1, Copy.core_bits(restriction(buyer)), Copy.core_bits(Copy.untrusted()),
    C.Bits64.join(C.read_effect(), B.backend_effect(B.Network{})), C.write_effect()}

def result(committed: B.CommitResult, credits: L.State) -> Maybe<&2, Sale>:
  match committed:
    case B.Committed{session, expense, intent}: Some{Sale{credits, session, expense, intent}}
    case B.Rejected{_, _}: None{}

def finish(reservation: N.ReservationStep, handle: F.Change, solved: C.SolveResult,
    principals: Maybe<&2, D.Snapshot>, +invoice: Invoice, +context: N.Context,
    current: F.Registry, credits: L.State) -> Maybe<&2, Sale>:
  match reservation handle solved principals:
    case N.ReservationAdvanced{+reserved, +ledger} F.Changed{+frontend, fd} C.Solved{candidate, _} Some{world}:
      Invoice{_, _, +seller, audience, +buyer, _, _, artifact, _} = invoice
      +session = N.Step.session(N.start(reserved, N.Session.revision(reserved), context, ledger))
      binding = {B.Binding{request(invoice), graph(invoice), sink(buyer), label(seller, audience),
        label(seller, buyer), B.Network{}, artifact} : B.Binding}
      backplane = {B.Context{context, core_stamp(invoice), world, B.Bindings{binding, B.NoBindings{}}} : B.Context}
      result(OS.commit_from_capability(session, N.Session.revision(session),
        L.revision(ledger), ledger, candidate, F.Ref{caller(invoice), fd}, F.revision(frontend),
        OS.Context{backplane, frontend, current}), credits)
    case _ _ _ _: None{}

def member(+slot: U32) -> Bool:
  U32.is_ge(slot, 1) && U32.is_le(slot, 8)

# The caller supplies the monitor's current ledger and registry. No proposed
# balance or witness may be installed if any downstream check fails.
def funded(+invoice: Invoice, credits: L.State, current: F.Registry, funding: Funding) -> Maybe<&2, Sale>:
  Invoice{+feed, +version, +seller, +audience, +buyer, +price, +serial, _, _} = invoice
  do Maybe<&2, Sale>:
    _ : Unit <- W.require(member(seller) && member(buyer) && U32.is_ne(seller, buyer) &&
      (U32.is_eq(audience, 0) || U32.is_eq(audience, buyer)) && U32.is_gt(feed, 0) && U32.is_le(feed, 10000) &&
      U32.is_gt(version, 0) && U32.is_gt(serial, 0))
    next : L.State <- charge(funding, invoice, credits)
    +context : N.Context = negotiation(invoice, 3n, payments(price, invoice))
    sale : Sale <- finish(reserve(invoice, context), descriptor(invoice), C.solve_cpu(graph(invoice), 0n),
      D.prepare(id(invoice), 8, D.NoEdges{}), invoice, context, current, next)
    return sale

def deliver(invoice: Invoice, credits: L.State, current: F.Registry) -> Maybe<&2, Sale>:
  funded(invoice, credits, current, Local{})

def asset(invoice: Invoice) -> I.Asset:
  Invoice{_, _, _, _, _, _, _, _, original} = invoice
  original
