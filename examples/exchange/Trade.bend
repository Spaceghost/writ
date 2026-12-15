import Base
import ../Expect.bend as Expect
import ../../contrib/rclone/bend/Wire.bend as W
import ../../lib/Sha256.bend as Sha
import ../../writfs/drive/Model.bend as Drive
import ../../writfs/exchange/Library.bend as I
import ../../writfs/exchange/Catalog.bend as C
import ../../writfs/exchange/Exchange.bend as X

# Synthetic operator roster, clock and storage observations for a public
# sample. A real host must establish the caller and measure its own readback.
def mara() -> U32:
  1

def theo() -> U32:
  2

def inez() -> U32:
  3

def stations() -> String:
  "station,capacity\nPier,10\nMarket,12\n"

def size() -> U32:
  U32.from_nat(String.length(stations()))

def digest() -> String:
  I.hashed(Sha.digest_hex(W.hex_ascii(stations())))

def balance(state: C.State, member: U32) -> Nat:
  C.State{_, _, _, _, _, book, _} = state
  C.balance(book, member)

def request() -> C.State:
  initial = X.initial("Mara,Theo,Inez")
  X.next(X.submit(initial, theo(), 100, "0\tASK\tMobility\tBike stations\tCapacities by station\t20\tPUBLIC", ""))

def offer(catalog: Maybe<&2, Drive.State>) -> String:
  match catalog:
    case None{}: ""
    case Some{drive}:
      scope = I.fingerprint(drive, 1, "local", "stations.csv", size())
      String.join(["1", "LIST", "local", "1", scope, "Mobility", "Bike station inventory",
        "Station names and dock capacities", "12", U32.show(theo()), "PUBLIC"], "\t")

def answer(+saved: C.State) -> C.State:
  C.State{_, _, members, _, _, _, _} = saved
  listed = X.next(X.file_submit(saved, mara(), 102, offer(C.drive(members, mara())), Drive.empty(), 0, "", 0, ""))
  X.next(X.submit(listed, mara(), 103, "2\tANSWER\t1\t1\t1", ""))

def award(state: C.State, readback: String) -> C.Change:
  X.file_submit(state, theo(), 104, "1\tAWARD\t1\t1\t1\t12", Drive.empty(), 0, "", size(), readback)

def follow(state: C.State) -> C.State:
  published = X.next(X.submit(state, mara(), 105,
    "3\tOPEN\tMobility\tEmpty docks\tNumber available at the pier\t4\t0\tPUBLIC", W.hex_ascii("Pier,3")))
  X.next(X.submit(published, theo(), 106, "2\tFOLLOW\t2\t1\t4\t2", ""))

def observations(state: C.State) -> C.State:
  first = X.next(X.submit(state, mara(), 107, "4\tPOST\t2\t1\tPUBLIC", W.hex_ascii("Pier,4")))
  second = X.next(X.submit(first, mara(), 108, "5\tPOST\t2\t2\tPUBLIC", W.hex_ascii("Pier,5")))
  X.next(X.submit(second, mara(), 109, "6\tPOST\t2\t3\tPUBLIC", W.hex_ascii("Pier,6")))

def main() -> IO(Unit):
  saved = X.next(X.file_submit(request(), mara(), 101, "0\tADD\tstations.csv\t0\topen\tPUBLIC",
    Drive.empty(), size(), digest(), size(), digest()))
  +pending = answer(saved)
  +rejected = award(pending, "")
  +paid = X.next(award(X.next(rejected), digest()))
  +end = observations(follow(paid))
  do IO<Unit>:
    IO.print("Writ Exchange. A station directory and two new readings.")
    Expect.natural(balance(pending, theo()), 980n, "Theo reserves 20 credits for a bounty and sees a reply")
    Expect.boolean(String.eq(X.status(rejected), "FILE_UNAVAILABLE"), True{}, "missing storage evidence blocks the award")
    Expect.natural(balance(X.next(rejected), theo()), 980n, "the failed award keeps the entire hold")
    Expect.boolean(String.eq(X.inbox(paid, theo(), 1), "FILE\t" ++ U32.show(size()) ++ "\t" ++ digest()),
      True{}, "the award names the exact reviewed file")
    Expect.natural(balance(paid, theo()), 988n, "the 12-credit sale returns 8 unused credits")
    Expect.boolean(String.eq(X.inbox(paid, inez(), 1), ""), True{}, "Inez cannot use Theo's receipt")
    Expect.boolean(String.eq(X.inbox(end, theo(), 2), W.hex_ascii("Pier,4")) &&
      String.eq(X.inbox(end, theo(), 3), W.hex_ascii("Pier,5")), True{}, "both ordered readings reach Theo")
    Expect.boolean(U32.is_eq(X.current(end), 10) && String.eq(X.inbox(end, theo(), 4), ""),
      True{}, "the third reading publishes without an automatic sale")
    Expect.natural(balance(end, theo()), 980n, "Theo paid for one file and two readings")
    Expect.natural(balance(end, mara()), 1020n, "Mara received exactly those payments")
