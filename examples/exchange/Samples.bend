import Base
import ../../writfs/exchange/Library.bend as I
import ../../writfs/drive/Model.bend as Drive
import ../../lib/Sha256.bend as Sha
import ../../contrib/rclone/bend/Wire.bend as W

# Optional local demo. These are fictional public observations, recorded
# through the same submit path as an operator's new feed. No live source,
# authenticated external identity or real monetary account is implied.
def members() -> String:
  "Mara,Theo,Inez,Sol"

def sample(actor: String, sequence: String, topic: String, title: String, description: String,
    price: String, body: String) -> String:
  String.join([actor, sequence, "OPEN", topic, title, description, price, "0", "PUBLIC", W.hex_ascii(body)], "\t") ++ "\n"

def commands() -> String:
  sample("3", "0", "Community", "Seed library inventory",
    "Packets available at the community garden. One row per variety.", "0",
    "variety,packets\nRainbow chard,12\nSugar snap peas,7\nGenovese basil,4\n") ++
  sample("1", "0", "Environment", "Rooftop solar output",
    "Hourly production from the co-op roof, in kilowatt-hours.", "6",
    "hour,kWh\n09,2.7\n10,3.8\n11,4.3\n") ++
  sample("4", "0", "Mobility", "Harbor crossing times",
    "Observed ferry journey and boarding times for both directions.", "12",
    "direction,crossing_min,boarding_min\nEastbound,14,5\nWestbound,17,3\n") ++
  sample("3", "1", "Markets", "Orchard stand prices",
    "Morning fruit prices per kilogram across the three market stalls.", "8",
    "fruit,west,central,east\nPears,3.40,3.20,3.60\nApples,2.90,2.70,3.10\n") ++
  sample("4", "1", "Environment", "North pier tide watch",
    "Tide height in meters and water temperature at the harbor pier.", "0",
    "time,height_m,water_c\n10:30,1.8,13.6\n11:00,1.9,13.7\n") ++
  sample("1", "1", "Mobility", "Cedar Street bike docks",
    "Available bikes and empty docks at the three Cedar Street stations.", "4",
    "station,bikes,empty_docks\nPier,7,3\nMarket,4,8\nOrchard,11,1\n")

# Each demonstration file starts in a personal Drive, then its owner lists
# the exact confirmed version. Its digest and scope are computed here using
# the same Drive helpers used for a new workspace.
def offer(found: Maybe<&2, Drive.State>, slot: String, serial: String, name: String, size: U32,
    topic: String, title: String, description: String, price: String) -> String:
  match found:
    case None{}: "INVALID\n"
    case Some{drive}:
      scope = I.fingerprint(drive, 1, "local", name, size)
      String.join([slot, serial, "LIST", "local", "1", scope, topic, title, description, price, "0", "PUBLIC", "-"], "\t") ++ "\n"

def file(+slot: U32, +name: String, topic: String, title: String, description: String,
    price: String, +body: String) -> String:
  +size = U32.from_nat(String.length(body))
  +hash = I.hashed(Sha.digest_hex(W.hex_ascii(body)))
  personal = I.save(I.personal(slot), name, 0, False{}, size, hash, size, hash)
  String.join([U32.show(slot), "2", "ADD", name, "0", "open", "PUBLIC", W.hex_ascii(body)], "\t") ++ "\n" ++
    offer(personal, U32.show(slot), "3", name, size, topic, title, description, price)

def files() -> String:
  file(4, "pier-water.csv", "Environment", "Pier water temperatures",
    "A week of morning temperatures in degrees Celsius at the north and south piers.", "0",
    "day,north_c,south_c\nMon,13.6,14.1\nTue,14.0,14.4\nWed,14.1,14.3\nThu,14.2,14.4\nFri,13.9,14.0\nSat,14.2,14.5\nSun,14.6,14.8\n") ++
  file(3, "market-hours.json", "Markets", "Farmers market hours",
    "Opening times and trading days for the three neighborhood markets.", "7",
    "[{\"market\":\"Green\",\"day\":\"Sat\",\"opens\":\"08:00\"},{\"market\":\"Harbor\",\"day\":\"Sun\",\"opens\":\"09:00\"},{\"market\":\"East\",\"day\":\"Wed\",\"opens\":\"10:00\"}]\n") ++
  file(1, "bike-stations.csv", "Mobility", "Bike station inventory",
    "A station directory with dock capacity, repair stands and covered parking.", "12",
    "station,capacity,repair_stand,covered\nPier,10,yes,no\nMarket,12,no,yes\nOrchard,12,yes,yes\n")

# The six new feeds and three ADD/LIST pairs precede these requests.
# Inez can review Mara's offer, or cancel and get her entire budget back.
def requests() -> String:
  "3\t4\tASK\tMobility\tWhere can I park a bike?\tA table of station names, capacity and covered parking along Cedar Street. CSV preferred.\t20\tPUBLIC\n" ++
  "4\t4\tASK\tEnvironment\tAfternoon solar readings\tHourly generation from a neighborhood solar array. Include the local time and output in kWh.\t8\tPUBLIC\n" ++
  "4\t5\tASK\tCommunity\tSeeds for a school garden\tWhat vegetable varieties are available to collect this week? A short list with counts is ideal.\t0\tPUBLIC\n" ++
  "1\t4\tANSWER\t13\t9\t1\n" ++
  "1\t5\tPRICE\t9\t1\tboth\t1.05\n" ++
  "1\t6\tPRICE\t6\t1\tboth\t0.04\n"
