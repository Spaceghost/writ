import Base
import ../../Backplane.bend as B
import ../../Transfer.bend as T
import ../../Test.bend as Test
import ./Checkout.bend as M

# Synthetic terms and identities for an exact checkout. These are not
# authenticated seller settings, a blockchain transaction, or a receipt.
def identity(value: U32) -> B.ArtifactId:
  B.ArtifactId{T.CodeId{value, 0, 0, 0, 0, 0, 0, 0}}
def file(version: Nat) -> M.Resource:
  M.File{T.ObjectVersion{1n, version}, identity(10)}
def folder(digest: U32) -> M.Resource:
  M.Folder{T.ObjectVersion{1n, 1n}, identity(digest)}
def offer(resource: M.Resource) -> M.Offer:
  M.Offer{2n, resource, M.Price{identity(1), identity(2), 125n}, 100n}

def issued(result: Maybe<&2, M.Quote>) -> Bool:
  match result:
    case None{}: False{}
    case Some{_}: True{}
def matching(quote: Maybe<&2, M.Quote>, live: M.Offer, buyer: Nat, invocation: Nat, now: Nat) -> Bool:
  match quote:
    case None{}: False{}
    case Some{value}: M.current_quote(live, value, buyer, invocation, now)
def quote(resource: M.Resource) -> Maybe<&2, M.Quote>:
  M.fixed_quote(offer(resource), 3n, 4n, 5n, 75n, 50n)
def file_quote(live: M.Offer) -> Bool:
  matching(quote(file(1n)), live, 4n, 5n, 51n)

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(file_quote(offer(file(1n))), "exact x402 file checkout terms remain current")
    Test.check(Bool.not(file_quote(offer(file(2n)))), "another file revision invalidates the checkout")
    Test.check(Bool.not(file_quote(offer(folder(10)))), "file checkout cannot pay for a folder with the same identifiers")
    Test.check(matching(quote(folder(10)), offer(folder(10)), 4n, 5n, 51n), "folder checkout names its full immutable manifest")
    Test.check(Bool.not(matching(quote(folder(10)), offer(folder(11)), 4n, 5n, 51n)), "changing the folder manifest invalidates checkout")
    Test.check(Bool.not(file_quote(M.Offer{3n, file(1n), M.Price{identity(1), identity(2), 125n}, 100n})), "revoking and reissuing the same price invalidates the old checkout")
    Test.check(Bool.not(file_quote(M.Offer{2n, file(1n), M.Price{identity(1), identity(2), 126n}, 100n})), "a changed amount requires new checkout terms")
    Test.check(Bool.not(file_quote(M.Offer{2n, file(1n), M.Price{identity(1), identity(3), 125n}, 100n})), "a changed payee requires new checkout terms")
    Test.check(Bool.not(file_quote(M.Offer{2n, file(1n), M.Price{identity(7), identity(2), 125n}, 100n})), "a different network or asset identity cannot reuse the quote")
    Test.check(Bool.not(matching(quote(file(1n)), offer(file(1n)), 6n, 5n, 51n)), "checkout cannot be used by another buyer")
    Test.check(Bool.not(matching(quote(file(1n)), offer(file(1n)), 4n, 6n, 51n)), "checkout cannot be used for another invocation")
    Test.check(Bool.not(matching(quote(file(1n)), offer(file(1n)), 4n, 5n, 75n)), "checkout expires at its exact deadline")
    Test.check(Bool.not(issued(M.fixed_quote(offer(file(1n)), 3n, 4n, 5n, 101n, 50n))), "checkout cannot outlive current seller settings")
    Test.check(Bool.not(issued(M.fixed_quote(M.Offer{2n, file(1n), M.Price{identity(1), identity(2), 0n}, 100n}, 3n, 4n, 5n, 75n, 50n))), "zero is not a paid checkout")
    Test.check(String.eq(M.canonical_price("1.05"), "105") && String.eq(M.canonical_price("0.5"), "50"), "draft prices preserve exact decimal hundredths")
    Test.check(String.eq(M.canonical_price("999999.99"), "99999999"), "largest draft price remains an exact integer")
    Test.check(String.eq(M.canonical_price("0"), "") && String.eq(M.canonical_price("-1"), "") &&
      String.eq(M.canonical_price("1e2"), "") && String.eq(M.canonical_price("1.001"), ""), "invalid or sub-cent draft prices are refused")
    Test.check(String.eq(M.canonical_draft("fixed", "1.05", "0"), "fixed\t105\t0") &&
      String.eq(M.canonical_draft("offers", "3.00", "0"), "offers\t300\t0"), "fixed and negotiable drafts preserve their mode and price")
    Test.check(String.eq(M.canonical_draft("auction", "6.25", "72"), "auction\t625\t72"), "auction drafts retain a duration and exact reserve")
    Test.check(String.eq(M.canonical_draft("auction", "6.25", "1"), "") &&
      String.eq(M.canonical_draft("fixed", "6.25", "24"), "") &&
      String.eq(M.canonical_draft("unknown", "6.25", "0"), ""), "draft sale formats refuse invalid modes and durations")
    Test.check(String.eq(M.stored_draft("105"), "fixed\t105\t0") &&
      String.eq(M.stored_draft("auction\t625\t72"), "auction\t625\t72"), "existing draft amounts reopen as fixed prices")
    Test.check(String.eq(M.stored_draft("auction\t0\t72"), "") &&
      String.eq(M.stored_draft("offers\t100000000\t0"), "") &&
      String.eq(M.stored_draft("fixed\t05\t0"), ""), "invalid stored draft data is refused")
    IO.print("ALL EXACT CHECKOUT MODEL TESTS PASSED")
