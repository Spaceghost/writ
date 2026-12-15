import Base
import ../../Test.bend as Test
import ../../Transfer.bend as T
import ../../Backplane.bend as B
import ../../Dlm.bend as Dlm
import ../drive/Model.bend as Drive
import ./Exchange.bend as X
import ./Catalog.bend as C
import ./Library.bend as I
import ./MarketTests.bend as Market

# Synthetic owner slots, catalog and storage observations. The native probes
# separately exercise real byte readback, signature verification and S3.
def abc() -> String:
  "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"

def changed() -> String:
  "88d4266fd4e6338d13b845fcf289579d209c897823b9217da3e161936f031589"

def file(state: C.State, actor: U32, header: String, +size: U32, +hash: String) -> C.Change:
  X.file_submit(state, actor, 100, header, Drive.empty(), size, hash, size, hash)

def add() -> String:
  "0\tADD\tdocks.csv\t0\topen\tPUBLIC"

def stored() -> C.State:
  X.next(file(Market.start(), 1, add(), 3, abc()))

def drive(state: C.State) -> Drive.State:
  match state:
    case C.State{_, _, C.Member{1, _, _, catalog} <> _, _, _, _, _}: catalog
    case _: Drive.empty()

def offer(state: C.State, sequence: String, audience: String) -> String:
  scope = I.fingerprint(drive(state), 1, "local", "docks.csv", 3)
  String.join([sequence, "LIST", "local", "1", scope, "Mobility", "Docks", "Count per station",
    "12", audience, "PUBLIC"], "\t")

def listing() -> C.State:
  X.next(file(stored(), 1, offer(stored(), "1", "0"), 0, ""))

def take() -> String:
  "0\tTAKE\t1\t1\t12"

def bought() -> C.State:
  X.next(file(listing(), 2, take(), 3, abc()))

def refused(+state: C.State, actor: U32, header: String, size: U32, hash: String) -> Bool:
  Market.unchanged(file(state, actor, header, size, hash), state, "FILE_UNAVAILABLE")

def private_catalog() -> Bool:
  +saved = stored()
  U32.is_eq(X.current(saved), 1) && String.contains(X.local_files(saved, 1), abc()) &&
    String.eq(X.local_files(saved, 2), "WRIT-DRIVE-PICKER1\n") &&
    String.eq(X.local_files(saved, 9), "") && String.eq(X.view(saved, 2, 101), X.view(Market.start(), 2, 101))

def protected() -> Bool:
  +saved = X.next(file(Market.start(), 1, "0\tADD\tdocks.csv\t0\trestricted\tPUBLIC", 3, abc()))
  +edited = X.next(file(saved, 1, "1\tADD\tdocks.csv\t1\topen\tPUBLIC", 4, changed()))
  fingerprint = I.fingerprint(drive(edited), 2, "local", "docks.csv", 4)
  header = "2\tLIST\tlocal\t2\t" ++ fingerprint ++ "\tMobility\tDocks\tCount\t12\t2\tPUBLIC"
  String.contains(X.local_files(saved, 1), "RESTRICTED") && refused(saved, 1, offer(saved, "1", "2"), 0, "") &&
    String.contains(X.local_files(edited, 1), "RESTRICTED") && refused(edited, 1, header, 0, "")

def proof_of_origin(state: C.State) -> Bool:
  match state:
    case C.State{_, _, _, _, _, C.Book{1, _, [C.Receipt{_, _, _, _, _, _,
      B.WriteIntent{_, T.OutputPolicy{_, _, _, 1, T.RCons{
        T.OriginRule{T.ObjectVersion{sale, 1n}, _, _, _, _, T.Charge{1n, 1}},
        T.RCons{T.OriginRule{T.ObjectVersion{source, 1n}, _, _, _, _, T.Free{}}, T.REnd{}}}},
        _, B.Network{}, _}}], _}, _}: Nat.is_eq(sale, 1000001n) && Nat.is_eq(source, 100001n)
    case _: False{}

def swapped_label(state: C.State) -> Bool:
  match state:
    case C.State{_, _, _, _, _, C.Book{_, credits, [C.Receipt{invoice, at, flag, item, session, ledger,
        B.WriteIntent{plan, policy, _, backend, artifact}}], desk}, _}:
      String.eq(X.recover(C.Receipt{invoice, at, flag, item, session, ledger,
        B.WriteIntent{plan, policy, Dlm.public_untrusted(), backend, artifact}}, 2, desk, credits), "")
    case _: False{}

def edit(state: C.State) -> C.State:
  X.next(file(state, 1, "2\tADD\tdocks.csv\t1\topen\tPUBLIC", 4, changed()))

def recovered() -> Bool:
  +sale = bought()
  +after = edit(sale)
  U32.is_eq(X.current(after), 4) && String.eq(X.inbox(after, 2, 1), "FILE\t3\t" ++ abc()) &&
    String.eq(X.inbox(after, 1, 1), "") && String.eq(X.inbox(after, 3, 1), "") &&
    Nat.is_eq(Market.fee(sale, 1), 1012n) && Nat.is_eq(Market.fee(sale, 2), 988n) &&
    refused(after, 3, take(), 3, abc())

def relisted() -> Bool:
  stopped = Market.step(bought(), 1, 100, "2\tCLOSE\t1\t1", "")
  +again = X.next(file(stopped, 1, offer(stored(), "3", "0"), 0, ""))
  U32.is_eq(X.current(again), 5) && refused(again, 2, "1\tTAKE\t2\t1\t12", 3, abc()) &&
    String.contains(X.view(again, 2, 101), "K\t2\t1\n") && Bool.not(String.contains(X.view(again, 3, 101), "\nK\t"))

def single_buyer() -> Bool:
  +only = X.next(file(stored(), 1, offer(stored(), "1", "2"), 0, ""))
  String.eq(X.view(only, 3, 101), X.view(Market.start(), 3, 101)) &&
    refused(only, 3, take(), 3, abc()) && String.eq(X.status(file(only, 2, take(), 3, abc())), "OK")

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(private_catalog(), "Drive ingress alone never lists a file or shares its catalog")
    Test.check(String.eq(X.status(X.file_submit(Market.start(), 1, 100, add(), Drive.empty(),
      3, abc(), 3, changed())), "INVALID_FILE"), "a mismatched private storage readback keeps the prior catalog")
    Test.check(String.eq(X.status(file(Market.start(), 1, add(), 16777217, abc())), "INVALID_FILE") &&
      String.eq(X.status(file(Market.start(), 1, add(), 0, abc())), "INVALID_FILE"), "local files are nonempty and bounded")
    Test.check(String.eq(X.status(file(stored(), 1, "1\tADD\tdocks.csv\t0\topen\tPUBLIC", 4, changed())), "INVALID_FILE"),
      "a blind edit cannot replace a confirmed file")
    Test.check(protected(), "directed sale and later open edit cannot drop an inherited Drive restriction")
    Test.check(refused(stored(), 2, offer(stored(), "0", "0"), 0, ""), "a member cannot offer another person's Drive snapshot")
    Test.check(refused(listing(), 1, offer(stored(), "2", "0"), 0, ""), "a second live offer for one revision is refused")
    Test.check(String.contains(X.view(listing(), 2, 100), "D\t1\tlocal\tdocks.csv") &&
      Bool.not(String.contains(X.view(listing(), 2, 100), abc())), "market metadata exposes the selected name without the content hash")
    Test.check(single_buyer(), "only the named reader sees or purchases a directed Drive file")
    Test.check(Market.rejected(listing(), 2, "0\tBUY\t1\t1\t12", "", "UNAVAILABLE") &&
      Market.rejected(listing(), 2, "0\tFOLLOW\t1\t1\t12\t1", "", "UNAVAILABLE") &&
      Market.rejected(listing(), 1, "2\tPOST\t1\t1\tPUBLIC", "61", "UNAVAILABLE"), "ordinary feed commands cannot bypass Drive revalidation")
    Test.check(refused(listing(), 2, "0\tTAKE\t1\t1\t11", 3, abc()) &&
      refused(listing(), 2, "0\tTAKE\t1\t2\t12", 3, abc()), "a buyer must review the exact credit price and file version")
    Test.check(refused(listing(), 2, take(), 4, abc()) && refused(listing(), 2, take(), 3, changed()),
      "substituted file size or digest cannot debit the buyer")
    Test.check(proof_of_origin(bought()), "a file receipt retains its Drive ingress alongside the exact sale charge")
    Test.check(swapped_label(bought()), "recovery checks the committed label including the named destination")
    Test.check(recovered(), "an edit closes the old offer but preserves the original buyer's sealed inbox")
    Test.check(relisted(), "relisting the same Drive snapshot cannot charge its buyer twice")
    IO.print("ALL EXCHANGE FILE TESTS PASSED")
