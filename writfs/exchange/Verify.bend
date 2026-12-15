import Base
import ../../Dlm.bend as Dlm
import ../../Ledger.bend as Ledger
import ../../Transfer.bend as T
import ../../contrib/rclone/bend/Wire.bend as W
import ./Library.bend as I
import ./Delivery.bend as D

# Structural equality at the snapshot and inbox boundaries. Comparing only
# aggregate secrecy would lose the operation and charge on each origin.
def codes(left: T.Codes, right: T.Codes) -> Bool:
  match left right:
    case T.CEnd{} T.CEnd{}: True{}
    case T.CCons{l, lr} T.CCons{r, rr}: T.CodeId.equal(l, r) && codes(lr, rr)
    case _ _: False{}

def payment(left: T.PaymentRule, right: T.PaymentRule) -> Bool:
  match left right:
    case T.Free{} T.Free{}: True{}
    case T.Charge{l, lk} T.Charge{r, rk}: Nat.is_eq(l, r) && U32.is_eq(lk, rk)
    case _ _: False{}

def origins(left: T.Origins, right: T.Origins) -> Bool:
  match left right:
    case T.REnd{} T.REnd{}: True{}
    case T.RCons{T.OriginRule{lo, ls, lu, lk, lc, lp}, lr}
      T.RCons{T.OriginRule{ro, rs, ru, rk, rc, rp}, rr}:
      T.ObjectVersion.equal(lo, ro) && T.Bits64.equal(ls, rs) && T.Bits64.equal(lu, ru) &&
        U32.is_eq(lk, rk) && codes(lc, rc) && payment(lp, rp) && origins(lr, rr)
    case _ _: False{}

def policy(left: T.OutputPolicy, right: T.OutputPolicy) -> Bool:
  T.OutputPolicy{lt, ls, lu, lk, lo} = left
  T.OutputPolicy{rt, rs, ru, rk, ro} = right
  U32.is_eq(lt, rt) && T.Bits64.equal(ls, rs) && T.Bits64.equal(lu, ru) &&
    U32.is_eq(lk, rk) && origins(lo, ro)

def asset(left: I.Asset, right: I.Asset) -> Bool:
  match left right:
    case I.Observation{} I.Observation{}: True{}
    case I.File{lp, lh, li, ln, ls, lr} I.File{rp, rh, ri, rn, rs, rr}:
      String.eq(lp, rp) && String.eq(lh, rh) && U32.is_eq(li, ri) &&
        String.eq(ln, rn) && U32.is_eq(ls, rs) && policy(lr, rr)
    case _ _: False{}

def size(asset: I.Asset, +amount: U32, body: String) -> Bool:
  match asset:
    case I.Observation{}: U32.is_gt(amount, 0) && W.exact_bytes(W.hex_bytes(body, 4096), amount)
    case I.File{_, _, _, _, expected, _}: U32.is_eq(amount, expected) && String.eq(body, "")

def principal(left: Dlm.Principal, right: Dlm.Principal) -> Bool:
  match left right:
    case Dlm.Bottom{} Dlm.Bottom{}: True{}
    case Dlm.Named{l} Dlm.Named{r}: U32.is_eq(l, r)
    case _ _: False{}

# This profile always produces one join of two basic rules per component.
def rule(left: Dlm.Policy, right: Dlm.Policy) -> Bool:
  match left right:
    case Dlm.Rule{lo, ld} Dlm.Rule{ro, rd}: principal(lo, ro) && principal(ld, rd)
    case _ _: False{}

def joined(left: Dlm.Policy, right: Dlm.Policy) -> Bool:
  match left right:
    case Dlm.Join{lo, ld} Dlm.Join{ro, rd}: rule(lo, ro) && rule(ld, rd)
    case _ _: False{}

def labels(actual: Dlm.Label, wanted: Dlm.Label) -> Bool:
  Dlm.Label{conf, integ} = actual
  Dlm.Label{expected, writers} = wanted
  joined(conf, expected) && joined(integ, writers)

def recipient(actual: Dlm.Label, invoice: D.Invoice) -> Bool:
  D.Invoice{_, _, +seller, audience, buyer, _, _, _, _} = invoice
  labels(actual, Dlm.join(D.label(seller, audience), D.label(seller, buyer)))

def expense(ledger: Ledger.State, +invoice: D.Invoice) -> Bool:
  match ledger:
    case Ledger.State{2n, Ledger.Accounts{Ledger.Account{reader, 0n}, Ledger.NoAccounts{}},
        Ledger.NoHolds{}, Ledger.Id{seen, Ledger.NoIds{}}, Ledger.Id{committed, Ledger.NoIds{}}}:
      Nat.is_eq(reader, D.reader(invoice)) && Nat.is_eq(seen, D.id(invoice)) && Nat.is_eq(committed, D.id(invoice))
    case _: False{}
