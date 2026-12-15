import Base
import ../../Backplane.bend as B
import ../../Transfer.bend as T
import ../../lib/Sha256.bend as Sha
import ../../contrib/rclone/bend/Wire.bend as W
import ../drive/Model.bend as Drive
import ../drive/Authority.bend as Authority

# A listed Drive file retains the complete policy admitted for the public
# snapshot. The human-readable name is never used as the storage identity.
type Asset is Data:
  Observation{}
  File{place: String, scope: String, id: U32, name: String, size: U32, policy: T.OutputPolicy}

type Snapshot is Data:
  Snapshot{asset: Asset, digest: B.ArtifactId, size: U32}

def stream(asset: Asset) -> Bool:
  match asset:
    case Observation{}: True{}
    case _: False{}

def local(asset: Asset) -> Bool:
  match asset:
    case File{"local", _, _, _, _, _}: True{}
    case _: False{}

def inherited(asset: Asset, policy: T.OutputPolicy) -> T.OutputPolicy:
  match asset:
    case Observation{}: policy
    case File{_, _, _, _, _, original}: Authority.combine(policy, original)

def snapshot_object(listing: U32, version: U32) -> T.ObjectVersion:
  T.ObjectVersion{Nat.add(1000000n, U32.to_nat(listing)), U32.to_nat(version)}

def source(asset: Asset, listing: U32, version: U32) -> T.ObjectVersion:
  match asset:
    case Observation{}: Drive.object(listing, version)
    case File{_, _, _, _, _, _}: snapshot_object(listing, version)

def max_file() -> U32:
  16777216

def within_limit(+size: U32) -> Bool:
  U32.is_gt(size, 0) && U32.is_le(size, max_file())

def hashed(value: Maybe<&2, B.ArtifactId>) -> String:
  match value:
    case None{}: ""
    case Some{digest}: Sha.artifact_hex(digest)

def identity(value: String) -> String:
  hashed(Sha.digest_hex(W.hex_ascii(value)))

# A private single-connection workspace local to one exchange member.
def personal(slot: U32) -> Drive.State:
  binding = identity("Writ Exchange local Drive v1/" ++ U32.show(slot))
  Drive.next(Drive.configure(Drive.empty(), 1, "Personal Drive", binding, 3, True{}))

def applied(change: Drive.Change) -> Maybe<&2, Drive.State>:
  match change:
    case Drive.Change{state, "OK"}: Some{state}
    case _: None{}

# Only trusted host measurements enter this path. The local bytes are
# staged inside the same private transaction and reread before visibility.
def save(+catalog: Drive.State, +path: String, expected: U32, restricted: Bool,
    +size: U32, digest: String, observed_size: U32, observed_digest: String) -> Maybe<&2, Drive.State>:
  Drive.State{_, _, _, _, version} = catalog
  do Maybe<&2, Drive.State>:
    _ : Unit <- W.require(within_limit(size) && Bool.not(String.contains(path, "/")))
    reserved : Drive.State <- applied(Drive.reserve(catalog, 1, path, size, digest, 0, expected,
      Bool.pick(U32, restricted, 1, 0), "save"))
    confirmed : Drive.State <- applied(Drive.confirm(reserved, version, observed_size, observed_digest))
    return confirmed

def root(found: Maybe<&2, Drive.Connection>) -> String:
  match found:
    case Some{Drive.Connection{1, _, binding, _, True{}}}: binding
    case _: ""

def name(parts: List<&2, String>) -> String:
  match parts:
    case []: ""
    case [part]: part
    case _ <> tail: name(tail)

def available(+catalog: Drive.State, version: U32) -> Bool:
  Drive.State{connections, _, pending, _, _} = catalog
  Drive.idle(pending) && W.token_ok(root(Drive.connection(connections, 1))) &&
    String.eq(Drive.workspace_read_status(catalog, version), "OK")

# Include the catalog root as well as the Drive draft's exact selected
# connection, object, version and digest. Drive reconstructs the policies
# from immutable parent records. The scope also pins the complete ancestry.
def fingerprint(+catalog: Drive.State, +version: U32, place: String, path: String, size: U32) -> String:
  Drive.State{connections, _, _, _, _} = catalog
  identity(String.join(["WRIT-EXCHANGE-FILE1", place, root(Drive.connection(connections, 1)),
    Drive.price_draft_scope(catalog, version), path, U32.show(size), Drive.provenance(catalog, version)], "\t"))

def snapshot(found: Maybe<&2, Drive.Record>, +catalog: Drive.State, +place: String,
    +expected: String, +listing: U32) -> Maybe<&2, Snapshot>:
  match found:
    case None{}: None{}
    case Some{Drive.Record{+id, +version, _, +path, +size, hash, _, _, _, _, policy}}:
      do Maybe<&2, Snapshot>:
        _ : Unit <- W.require(within_limit(size) && W.token_ok(expected) &&
          String.eq(fingerprint(catalog, version, place, path, size), expected))
        +artifact : B.ArtifactId <- Drive.artifact(hash)
        # A private offer must pass the very same zero-clearance export
        # check as a public one. A buyer bit cannot waive a Drive restriction.
        original : T.OutputPolicy <- Authority.output(Authority.authorize(Drive.object(id, version), policy,
          snapshot_object(listing, version), 0, listing, artifact, available(catalog, version)))
        return Snapshot{File{place, expected, id, name(String.split(path, '/')), size, original}, artifact, size}

def checked(ok: Bool, +catalog: Drive.State, version: U32, place: String,
    expected: String, listing: U32) -> Maybe<&2, Snapshot>:
  match ok:
    case False{}: None{}
    case True{}:
      Drive.State{_, files, _, _, _} = catalog
      snapshot(Drive.version(files, version), catalog, place, expected, listing)

def capture(+catalog: Drive.State, +version: U32, +place: String, expected: String,
    listing: U32) -> Maybe<&2, Snapshot>:
  checked((String.eq(place, "local") || String.eq(place, "s3")) && available(catalog, version),
    catalog, version, place, expected, listing)

def row(ok: Bool, +catalog: Drive.State, place: String, file: Drive.Record) -> String:
  match ok:
    case False{}: ""
    case True{}:
      Drive.Record{id, +version, connection, +path, +size, hash, _, _, _, _, policy} = file
      label = Bool.pick(String, U32.is_ne(Authority.secrecy(policy), 0), "RESTRICTED",
        Bool.pick(String, within_limit(size), "READY", "SIZE"))
      String.join(["P", U32.show(connection), U32.show(id), U32.show(version), path, U32.show(size),
        hash, fingerprint(catalog, version, place, path, size), label], "\t") ++ "\n"

def rows(files: Drive.Records, +catalog: Drive.State, +place: String) -> String:
  match files:
    case Drive.NoRecords{}: ""
    case Drive.Records{+file, rest}:
      row(available(catalog, Drive.file_version(file)), catalog, place, file) ++ rows(rest, catalog, place)

def picker(+catalog: Drive.State, place: String) -> String:
  Drive.State{_, files, _, _, _} = catalog
  "WRIT-DRIVE-PICKER1\n" ++ rows(files, catalog, place)
