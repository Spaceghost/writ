import Base
import ./Library.bend as I
import ../../Test.bend as Test
import ../../Negotiation.bend as N
import ../../Backplane.bend as B
import ../../Frontend.bend as F
import ../../Transfer.bend as T
import ../../Ledger.bend as L
import ./Delivery.bend as M

# Synthetic monitor records for the copy and credit boundary.
def artifact() -> B.ArtifactId:
  B.ArtifactId{T.CodeId{1, 2, 3, 4, 5, 6, 7, 8}}

def bill(audience: U32, buyer: U32, price: U32) -> M.Invoice:
  M.Invoice{4, 3, 1, audience, buyer, price, 9, artifact(), I.Observation{}}

def balances(seller: Nat, buyer: Nat) -> L.State:
  L.empty(L.Accounts{L.Account{1n, seller}, L.Accounts{L.Account{2n, buyer}, L.NoAccounts{}}})

def paid() -> M.Invoice:
  bill(2, 2, 8)

def sell(+invoice: M.Invoice, credits: L.State) -> Maybe<&2, M.Sale>:
  M.deliver(invoice, credits, M.registry(invoice))

def denied(sale: Maybe<&2, M.Sale>) -> Bool:
  match sale:
    case None{}: True{}
    case _: False{}

def exact(sale: Maybe<&2, M.Sale>, seller: Nat, buyer: Nat) -> Bool:
  match sale:
    case Some{M.Sale{+credits, +session, +expense, B.WriteIntent{plan, _, _, B.Network{}, digest}}}:
      Nat.is_eq(L.balance(credits, 1n), seller) && Nat.is_eq(L.balance(credits, 2n), buyer) &&
        L.valid(credits) && L.valid(expense) && Nat.is_eq(L.revision(expense), 2n) &&
        N.Session.is(session, N.Committed{}) && Nat.is_eq(N.Request.units(N.Session.request(session)), 0n) &&
        T.Plan.equal(plan, M.plan(paid())) && B.ArtifactId.equal(digest, artifact())
    case _: False{}

def retained(sale: Maybe<&2, M.Sale>) -> Bool:
  match sale:
    case Some{M.Sale{_, _, _, B.WriteIntent{_, T.OutputPolicy{_, mask, _, 1, T.RCons{
      T.OriginRule{origin, original, _, 1, _, T.Charge{9n, 1}}, T.REnd{}}}, _, _, _}}}:
      T.ObjectVersion.equal(origin, T.ObjectVersion{4n, 3n}) &&
        T.Bits64.equal(mask, M.restriction(2)) && T.Bits64.equal(original, M.restriction(2))
    case _: False{}

def replay_denied(sale: Maybe<&2, M.Sale>) -> Bool:
  match sale:
    case Some{M.Sale{credits, _, _, _}}: denied(sell(paid(), credits))
    case _: False{}

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(exact(sell(paid(), balances(3n, 8n)), 11n, 0n), "paid network copy transfers the exact balance once with zero compute cost")
    Test.check(retained(sell(paid(), balances(3n, 8n))), "committed delivery retains origin version, reader restriction and charge")
    Test.check(exact(sell(bill(0, 2, 0), balances(3n, 8n)), 3n, 8n), "free copy commits without changing either balance")
    Test.check(denied(sell(paid(), balances(3n, 7n))), "source credit shortfall refuses sale")
    Test.check(denied(sell(paid(), balances(L.max_nat(), 8n))), "unrepresentable seller credit refuses entire delivery")
    Test.check(denied(sell(bill(3, 2, 8), balances(3n, 8n))), "unlisted reader cannot buy a targeted offer")
    Test.check(denied(sell(bill(0, 1, 8), balances(9n, 8n))), "seller cannot create self sales")
    Test.check(denied(sell(bill(0, 3, 0), balances(3n, 8n))), "free copy requires a registered account")
    Test.check(denied(M.deliver(paid(), balances(3n, 8n), F.EmptyRegistry{})), "revocation at the final gate discards provisional payment")
    Test.check(denied(M.deliver(paid(), balances(3n, 8n), M.registry(bill(0, 3, 8)))), "a different reader capability cannot redirect the copy")
    Test.check(Bool.not(T.accepted(T.admit(M.plan(paid()), M.transfer(paid(), 3n, T.PayEnd{})))), "scope alone never satisfies a charged origin")
    Test.check(Bool.not(T.accepted(T.admit(M.plan(paid()), M.transfer(paid(), 3n, M.payments(8, bill(0, 3, 8)))))), "payment for a different inbox is rejected")
    Test.check(Bool.not(T.accepted(T.admit(M.plan(paid()), M.transfer(paid(), 4n, M.payments(8, paid()))))), "transfer expires at the transaction boundary")
    Test.check(replay_denied(sell(paid(), balances(3n, 20n))), "consumed receipt cannot pay again even with sufficient balance")
    IO.print("ALL EXCHANGE DELIVERY TESTS PASSED")
