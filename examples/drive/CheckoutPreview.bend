import Base
import ../../Backplane.bend as B
import ../../Transfer.bend as T
import ../../writfs/drive/Checkout.bend as M

# Synthetic example. These are display terms for two placeholder resources.
# They are not authenticated seller settings or a request to transfer funds.
def identity(word: U32) -> B.ArtifactId:
  B.ArtifactId{T.CodeId{word, 0, 0, 0, 0, 0, 0, 0}}
def selected(folder: Bool) -> M.Resource:
  match folder:
    case True{}: M.Folder{T.ObjectVersion{2n, 1n}, identity(2)}
    case False{}: M.File{T.ObjectVersion{1n, 1n}, identity(1)}
def cost(folder: Bool) -> Nat:
  match folder:
    case True{}: 500000n
    case False{}: 125000n
def offer(+folder: Bool) -> M.Offer:
  M.Offer{1n, selected(folder), M.Price{identity(3), identity(4), cost(folder)}, 120n}
def render(current: Bool, amount: Nat, until: Nat) -> String:
  match current:
    case False{}: ""
    case True{}:
      Nat.show(amount) ++ "\t" ++ Nat.show(until) ++ "\t" ++
        "eip155:31337\t0x0000000000000000000000000000000000000001\t0x0000000000000000000000000000000000000002\n"
def encoded(+quote: M.Quote, live: M.Offer, now: Nat) -> String:
  M.Quote{_, _, _, M.Offer{_, _, M.Price{_, _, amount}, _}, until} = quote
  render(M.current_quote(live, quote, 2n, 3n, now), amount, until)
def render_quote(result: Maybe<&2, M.Quote>, live: M.Offer, now: Nat) -> String:
  match result:
    case None{}: ""
    case Some{quote}: encoded(quote, live, now)

# The native preview passes only its elapsed time and a fixed resource choice.
def terms(+folder: Bool, elapsed: U32) -> String:
  +now = U32.to_nat(elapsed)
  render_quote(M.fixed_quote(offer(folder), 1n, 2n, 3n, 120n, now), offer(folder), now)
