import Base
import ./LinuxHost.bend as LH
import ./LinuxJointAuthority.bend as JA
import ./LocalChannel.bend as C
import ./SupervisorOwner.bend as O
import ./SupervisorRoleLaunch.bend as SR
import ../../../Issuance.bend as Iss
import ../../../Transfer.bend as T
import ../../../lib/Ed25519.bend as Ed

# Protected bootstrap provisioning for the local supervisor profile (LH-011).
#
# Authority direction. The operator controls the supervisor's launch, which
# includes the provisioning module that pins the operator's Ed25519 public key
# and the lowest record serial it still accepts (`Anchor`), and signs each
# provisioning record with the matching secret key outside the supervisor. The native driver opens the record file without
# following a symlink, reports what `fstat` says about it (`ConfigFacts`) and
# forwards its bytes; it judges neither, and it never holds a key. This module
# decides:
#   1. whether the facts describe a file only the supervisor's own user can
#      change (`config_fault`);
#   2. whether the file is at most `max_record_bytes()` bytes and ends in a
#      signature that verifies, under the pinned key, over the signing context
#      and every byte before it (`signature_fault`, lib/Ed25519.bend). Nothing
#      in the record is parsed before this;
#   3. whether the signed bytes are one well-formed provisioning record (`decode`);
#   4. whether the record's serial is at least the anchor's floor
#      (`fresh_fault`), so a record the operator has superseded by raising the
#      floor is refused (`RecordStale`);
#   5. whether the record is internally consistent (`record_fault`): a valid,
#      nonempty role map whose every principal is an authority in the record's
#      own directory, unambiguous placements, and exactly one program digest
#      for each role and none for anything else;
#   6. whether the record's issuer root (live stamp, directory, placements)
#      is exactly the root of the issuer the owner retains (`adopt`).
# Only then does the role map become the owner's, and the program digests the
# wire's launch admission (`SupervisorRoleLaunch`). Nothing else installs
# either, and a record never adds an approval, a grant or a clock reading.
#
# Failure behavior. Any refusal leaves the profile unprovisioned; the wire
# (SupervisorWire) then stops the interpreter, so no control message is ever
# attributed against a map that was not adopted.
#
# What the signature establishes. Only a holder of the operator's secret key
# can choose a role map, a directory, placements or role programs; a process
# running as the supervisor's user that rewrites the file produces a record
# that is refused (`SignatureInvalid`). The file facts are still required.
#
# Rollback. The serial is signed with the rest of the record, and the floor
# is pinned beside the key, not stored anywhere the supervisor's user can
# write: a state file that user could rewrite would let the same process that
# substitutes an old record also lower the mark. So a substituted record whose
# serial is below the floor is refused (`RecordStale`), whatever key signed it.
#
# Not established. The pinned key and floor are as trustworthy as the
# provisioning module the operator launches; nothing here protects or rotates
# them. A record at or above the floor is accepted even when the operator has
# since signed a newer one: rollback is detected only once the operator raises
# the floor, which means launching an updated module. No high-water mark is
# kept between runs. The issuer that runs is still the synthetic canary issuer
# grown from this root.
#
# --- Record layout ---------------------------------------------------------------
#
# The file is the record body followed by a 64-byte Ed25519 signature (RFC
# 8032) over `signing_context()` followed by the body. The body is
# little-endian U32 words, as the control codec (SupervisorOwner):
#   version (4 for roles, 5 adds a worker, 6 adds a sealed input,
#       7 adds an input worker's service binding)
#   version 7: service principal, UID and GID
#   versions 5 through 7: the worker SHA-256, as eight big-endian words
#   versions 6 and 7: eight input SHA-256 words, source count, then ordered
#       (object, version) pairs. The digest covers the full input bundle.
#   serial: nonzero, chosen by the operator, larger for each newer record
#   live stamp: graph, policy, authority
#   role count R, then R x (role index, principal)
#   authority count A, then A x (kind, principal, domain)
#       kind 1 ReadAuthority (read domain), 2 WriteAuthority (write domain)
#   placement count P, then P x (kind, object, version, domain)
#       kind 1 SourceAt (read domain), 2 DestinationAt (write domain)
#   program count G, then G x (role index, 8 digest words)
#       the SHA-256 of the program that role runs, as big-endian words
# Nothing may follow the programs. Versions 1 (no programs), 2 (unsigned) and 3
# (no serial) are refused. At most `max_record_bytes()` bytes with the signature. A
# principal is never 0.
# Check order: too long -> RecordTooLong; a byte above 255 -> RecordRange;
# fewer bytes than a signature, or a signature that does not verify ->
# SignatureInvalid; then, in the signed body: a remainder of bytes ->
# RecordMisaligned; version -> RecordVersion; a section
# shorter than its count, or trailing words -> RecordLength; an unknown kind ->
# RecordKind; a zero serial or principal -> RecordZero. Then, in the decoded
# record: a serial below the anchor's floor -> RecordStale.
# A zero service principal, zero UID or GID, or an unmapped UID/GID
# sentinel in the version 7 header yields RecordService.

# What the native driver observed about the opened configuration file. `mode`
# is `st_mode`, `links` `st_nlink` (saturated at 2^32 - 1), `owner` `st_uid`
# and `euid` the supervisor's effective user ID.
type ConfigFacts is Data:
  ConfigFacts{mode: U32, links: U32, owner: U32, euid: U32}

type ProvisionError is Data:
  ConfigNotRegular{}
  ConfigLinked{}
  ConfigForeignOwner{}
  ConfigWritable{}
  RecordTooLong{}
  RecordRange{}
  RecordMisaligned{}
  RecordVersion{}
  RecordLength{}
  RecordKind{}
  RecordZero{}
  RolesInvalid{}
  RolesEmpty{}
  RoleWithoutAuthority{}
  PlacementsInvalid{}
  ProgramsInvalid{}
  NoIssuer{}
  IssuerMismatch{}
  SignatureInvalid{}
  RecordStale{}
  RecordService{}

# The operator's Ed25519 public key (32 bytes) and the lowest record serial
# still accepted (`floor`), both pinned by the provisioning module the
# operator launches. Neither is ever read from the record, a frame or a file.
type Anchor is Data:
  Anchor{key: +List<U32>, floor: U32}

type WorkerService is Data:
  WorkerService{principal: U32, uid: U32, gid: U32}

type InputPin is Data:
  InputPin{sources: T.Objects, digest: SR.Digest, service: Maybe<&2, WorkerService>}

type Record is Data:
  Record{serial: U32, live: T.Stamp, roles: C.RoleMap, directory: Iss.Authorities, placements: Iss.Placements,
    programs: SR.Programs, input: Maybe<&2, InputPin>}

type RecordRead is Data:
  RecordRead{record: Record}
  RecordBad{reason: ProvisionError}

# The installed bootstrap: the role map, the role programs and the issuer root
# they were checked with.
type Installed is Data:
  Installed{roles: C.RoleMap, programs: SR.Programs, root: Iss.State, input: Maybe<&2, InputPin>}
  Refused{reason: ProvisionError}

type Adoption is Data:
  Adopted{owner: O.Owner, programs: SR.Programs, input: Maybe<&2, InputPin>}
  NotAdopted{reason: ProvisionError}

def record_version() -> U32:
  4

# The whole file: body and signature.
def max_record_bytes() -> Nat:
  4096n

def signature_bytes() -> Nat:
  64n

# The body alone.
def max_body_bytes() -> Nat:
  Nat.sub(max_record_bytes(), signature_bytes())

# ASCII "WRIT-LINUXSUP1-RECORD": signed before the body, so a signature made
# for this record cannot be presented as a signature over any other message
# that the same key signs with a different context.
def signing_context() -> +List<U32>:
  [87, 82, 73, 84, 45, 76, 73, 78, 85, 88, 83, 85, 80, 49, 45, 82, 69, 67, 79, 82, 68]

# An anchor that authenticates nothing (no 32-byte key verifies under it),
# for interpreters that are never provisioned from a record.
def no_anchor() -> Anchor:
  Anchor{[], 0}

# --- Configuration facts ------------------------------------------------------------

def file_type_mask() -> U32:
  61440

def regular_file() -> U32:
  32768

# Group- or other-write permission (0o022).
def shared_write_bits() -> U32:
  18

def first_fault(fault: Bool, reason: ProvisionError, later: Maybe<&2, ProvisionError>) -> Maybe<&2, ProvisionError>:
  match fault:
    case True{}: Some{reason}
    case False{}: later

# Public entry point (exported for tests): None when the facts describe one
# regular file with a single link, owned by the supervisor's user and writable
# by no group or other user; otherwise the first fault in that order.
def config_fault(facts: ConfigFacts) -> Maybe<&2, ProvisionError>:
  match facts:
    case ConfigFacts{+mode, +links, +owner, +euid}:
      first_fault(Bool.not(U32.is_eq(U32.and(mode, file_type_mask()), regular_file())), ConfigNotRegular{},
        first_fault(Bool.not(U32.is_eq(links, 1)), ConfigLinked{},
          first_fault(Bool.not(U32.is_eq(owner, euid)), ConfigForeignOwner{},
            first_fault(Bool.not(U32.is_eq(U32.and(mode, shared_write_bits()), 0)), ConfigWritable{}, None{}))))

# --- Sections ----------------------------------------------------------------------
#
# Each section reader takes the remaining words first (so recursion is on a
# shrinking list) and a U32 count, never a unary Nat built from a word.

type RolesTaken is Data:
  RolesTaken{roles: C.RoleMap, rest: +List<U32>}
  RolesBad{reason: ProvisionError}

type AuthoritiesTaken is Data:
  AuthoritiesTaken{directory: Iss.Authorities, rest: +List<U32>}
  AuthoritiesBad{reason: ProvisionError}

type PlacementsTaken is Data:
  PlacementsTaken{placements: Iss.Placements, rest: +List<U32>}
  PlacementsBad{reason: ProvisionError}

def principal(+word: U32) -> Iss.Principal:
  Iss.Principal{U32.to_nat(word)}

def role_then(zero: Bool, +index: U32, +who: U32, taken: RolesTaken) -> RolesTaken:
  match zero taken:
    case True{} _: RolesBad{RecordZero{}}
    case False{} RolesTaken{roles, rest}: RolesTaken{C.Role{U32.to_nat(index), principal(who), roles}, rest}
    case False{} RolesBad{reason}: RolesBad{reason}

def take_roles(+words: +List<U32>, done: Bool, +count: U32) -> RolesTaken:
  match words done:
    case w True{}: RolesTaken{C.NoRoles{}, w}
    case +index <> +who <> +rest False{}:
      role_then(U32.is_eq(who, 0), index, who, take_roles(rest, U32.is_eq(count, 1), (count - 1 : U32)))
    case _ False{}: RolesBad{RecordLength{}}

def authority_of(+kind: U32, +who: U32, +domain: U32) -> Maybe<&2, Iss.Authority>:
  match kind:
    case 1: Some{Iss.ReadAuthority{principal(who), T.ReadDomain{U32.to_nat(domain)}}}
    case 2: Some{Iss.WriteAuthority{principal(who), T.WriteDomain{U32.to_nat(domain)}}}
    case _: None{}

def authority_then(entry: Maybe<&2, Iss.Authority>, zero: Bool, taken: AuthoritiesTaken) -> AuthoritiesTaken:
  match entry zero taken:
    case None{} _ _: AuthoritiesBad{RecordKind{}}
    case Some{_} True{} _: AuthoritiesBad{RecordZero{}}
    case Some{head} False{} AuthoritiesTaken{tail, rest}: AuthoritiesTaken{Iss.Authorities{head, tail}, rest}
    case Some{_} False{} AuthoritiesBad{reason}: AuthoritiesBad{reason}

def take_authorities(+words: +List<U32>, done: Bool, +count: U32) -> AuthoritiesTaken:
  match words done:
    case w True{}: AuthoritiesTaken{Iss.NoAuthorities{}, w}
    case +kind <> +who <> +domain <> +rest False{}:
      authority_then(authority_of(kind, who, domain), U32.is_eq(who, 0),
        take_authorities(rest, U32.is_eq(count, 1), (count - 1 : U32)))
    case _ False{}: AuthoritiesBad{RecordLength{}}

def placed(+kind: U32, +at: T.ObjectVersion, +domain: U32) -> Maybe<&2, Iss.Placement>:
  match kind:
    case 1: Some{Iss.SourceAt{at, T.ReadDomain{U32.to_nat(domain)}}}
    case 2: Some{Iss.DestinationAt{at, T.WriteDomain{U32.to_nat(domain)}}}
    case _: None{}

def placement_of(+kind: U32, +object: U32, +version: U32, +domain: U32) -> Maybe<&2, Iss.Placement>:
  placed(kind, T.ObjectVersion{U32.to_nat(object), U32.to_nat(version)}, domain)

def placement_then(entry: Maybe<&2, Iss.Placement>, taken: PlacementsTaken) -> PlacementsTaken:
  match entry taken:
    case None{} _: PlacementsBad{RecordKind{}}
    case Some{head} PlacementsTaken{tail, rest}: PlacementsTaken{Iss.Placements{head, tail}, rest}
    case Some{_} PlacementsBad{reason}: PlacementsBad{reason}

def take_placements(+words: +List<U32>, done: Bool, +count: U32) -> PlacementsTaken:
  match words done:
    case w True{}: PlacementsTaken{Iss.NoPlacements{}, w}
    case +kind <> +object <> +version <> +domain <> +rest False{}:
      placement_then(placement_of(kind, object, version, domain),
        take_placements(rest, U32.is_eq(count, 1), (count - 1 : U32)))
    case _ False{}: PlacementsBad{RecordLength{}}

type ProgramsTaken is Data:
  ProgramsTaken{programs: SR.Programs, rest: +List<U32>}
  ProgramsBad{reason: ProvisionError}

def program_then(+index: U32, +digest: SR.Digest, taken: ProgramsTaken) -> ProgramsTaken:
  match taken:
    case ProgramsTaken{programs, rest}: ProgramsTaken{SR.Program{U32.to_nat(index), digest, programs}, rest}
    case ProgramsBad{reason}: ProgramsBad{reason}

def take_programs(+words: +List<U32>, done: Bool, +count: U32) -> ProgramsTaken:
  match words done:
    case w True{}: ProgramsTaken{SR.NoPrograms{}, w}
    case +index <> +a <> +b <> +c <> +d <> +e <> +f <> +g <> +h <> +rest False{}:
      program_then(index, SR.Digest{a, b, c, d, e, f, g, h},
        take_programs(rest, U32.is_eq(count, 1), (count - 1 : U32)))
    case _ False{}: ProgramsBad{RecordLength{}}

# --- Record ------------------------------------------------------------------------

def finish(+serial: U32, +live: T.Stamp, +roles: C.RoleMap, +directory: Iss.Authorities, +placements: Iss.Placements,
    taken: ProgramsTaken) -> RecordRead:
  match taken:
    case ProgramsTaken{programs, []}: RecordRead{Record{serial, live, roles, directory, placements, programs, None{}}}
    case ProgramsTaken{_, _}: RecordBad{RecordLength{}}
    case ProgramsBad{reason}: RecordBad{reason}

def after_placements(+serial: U32, +live: T.Stamp, +roles: C.RoleMap, +directory: Iss.Authorities, taken: PlacementsTaken) -> RecordRead:
  match taken:
    case PlacementsTaken{placements, +count <> +rest}:
      finish(serial, live, roles, directory, placements, take_programs(rest, U32.is_eq(count, 0), count))
    case PlacementsTaken{_, _}: RecordBad{RecordLength{}}
    case PlacementsBad{reason}: RecordBad{reason}

def after_authorities(+serial: U32, +live: T.Stamp, +roles: C.RoleMap, taken: AuthoritiesTaken) -> RecordRead:
  match taken:
    case AuthoritiesTaken{directory, +count <> +rest}:
      after_placements(serial, live, roles, directory, take_placements(rest, U32.is_eq(count, 0), count))
    case AuthoritiesTaken{_, _}: RecordBad{RecordLength{}}
    case AuthoritiesBad{reason}: RecordBad{reason}

def after_roles(+serial: U32, +live: T.Stamp, taken: RolesTaken) -> RecordRead:
  match taken:
    case RolesTaken{roles, +count <> +rest}:
      after_authorities(serial, live, roles, take_authorities(rest, U32.is_eq(count, 0), count))
    case RolesTaken{_, _}: RecordBad{RecordLength{}}
    case RolesBad{reason}: RecordBad{reason}

def record_serial(zero: Bool, +serial: U32, +live: T.Stamp, +count: U32, +rest: +List<U32>) -> RecordRead:
  match zero:
    case True{}: RecordBad{RecordZero{}}
    case False{}: after_roles(serial, live, take_roles(rest, U32.is_eq(count, 0), count))

def record_header(+words: +List<U32>) -> RecordRead:
  match words:
    case +serial <> +graph <> +policy <> +authority <> +count <> +rest:
      record_serial(U32.is_eq(serial, 0), serial,
        T.Stamp{U32.to_nat(graph), U32.to_nat(policy), U32.to_nat(authority)}, count, rest)
    case _: RecordBad{RecordLength{}}

def with_worker_program(digest: SR.Digest, input: Maybe<&2, InputPin>, read: RecordRead) -> RecordRead:
  match read:
    case RecordRead{Record{serial, live, roles, directory, placements, programs, _}}:
      RecordRead{Record{serial, live, roles, directory, placements, SR.WorkerProgram{digest, programs}, input}}
    case RecordBad{reason}: RecordBad{reason}

def record_worker(+words: +List<U32>) -> RecordRead:
  match words:
    case a <> b <> c <> d <> e <> f <> g <> h <> +rest:
      with_worker_program(SR.Digest{a, b, c, d, e, f, g, h}, None{}, record_header(rest))
    case _: RecordBad{RecordLength{}}

type SourcesTaken is Data:
  SourcesTaken{sources: T.Objects, rest: +List<U32>}
  SourcesShort{}

def with_source(object: U32, version: U32, taken: SourcesTaken) -> SourcesTaken:
  match taken:
    case SourcesTaken{sources, rest}:
      SourcesTaken{T.OCons{T.ObjectVersion{U32.to_nat(object), U32.to_nat(version)}, sources}, rest}
    case SourcesShort{}: SourcesShort{}

def take_sources(+words: +List<U32>, done: Bool, +count: U32) -> SourcesTaken:
  match words done:
    case rest True{}: SourcesTaken{T.OEnd{}, rest}
    case object <> version <> rest False{}:
      with_source(object, version, take_sources(rest, U32.is_eq(count, 1), (count - 1 : U32)))
    case _ False{}: SourcesShort{}

def input_header(worker: SR.Digest, digest: SR.Digest, service: Maybe<&2, WorkerService>, taken: SourcesTaken) -> RecordRead:
  match taken:
    case SourcesTaken{T.OCons{head, tail}, rest}:
      with_worker_program(worker, Some{InputPin{T.OCons{head, tail}, digest, service}}, record_header(rest))
    case _: RecordBad{RecordLength{}}

def record_input(+words: +List<U32>, service: Maybe<&2, WorkerService>) -> RecordRead:
  match words:
    case a <> b <> c <> d <> e <> f <> g <> h <> i <> j <> k <> l <> m <> n <> o <> p <> +count <> rest:
      input_header(SR.Digest{a, b, c, d, e, f, g, h}, SR.Digest{i, j, k, l, m, n, o, p}, service,
        take_sources(rest, U32.is_eq(count, 0), count))
    case _: RecordBad{RecordLength{}}

def record_service(words: +List<U32>) -> RecordRead:
  match words:
    case +subject <> +uid <> +gid <> +rest:
      run = Bool.pick(Unit -> RecordRead,
        U32.is_eq(subject, 0) || U32.is_eq(uid, 0) || U32.is_eq(gid, 0)
          || U32.is_eq(uid, 4294967295) || U32.is_eq(gid, 4294967295),
        x => RecordBad{RecordService{}},
        x => record_input(rest, Some{WorkerService{subject, uid, gid}}))
      run(Unit{})
    case _: RecordBad{RecordLength{}}

def record_words(+words: +List<U32>) -> RecordRead:
  match words:
    case 4 <> +rest: record_header(rest)
    case 5 <> +rest: record_worker(rest)
    case 6 <> +rest: record_input(rest, None{})
    case 7 <> +rest: record_service(rest)
    case _ <> _: RecordBad{RecordVersion{}}
    case []: RecordBad{RecordLength{}}

def record_packed(packed: LH.Packed) -> RecordRead:
  match packed:
    case LH.Packed{words}: record_words(words)
    case LH.Unpacked{_}: RecordBad{RecordMisaligned{}}

def record_in_range(in_range: Bool, +bytes: +List<U32>) -> RecordRead:
  match in_range:
    case False{}: RecordBad{RecordRange{}}
    case True{}: record_packed(LH.pack(bytes))

# A branch keeps generated backends from parsing an oversized record.
def record_bounded(within: Bool, +bytes: +List<U32>) -> RecordRead:
  match within:
    case False{}: RecordBad{RecordTooLong{}}
    case True{}: record_in_range(LH.all_bytes(bytes), bytes)

# Exported for tests: decode with an explicit byte maximum, so the bound is
# checked without building a 4 KiB record.
def decode_bounded(+bytes: +List<U32>, maximum: Nat) -> RecordRead:
  record_bounded(LH.frame_within(maximum, bytes), bytes)

# Exported implementation helper (and for tests): decode one record body (see
# the layout above). It authenticates nothing; `install` calls it only on
# signed bytes.
def decode(+bytes: +List<U32>) -> RecordRead:
  decode_bounded(bytes, max_body_bytes())

# --- Consistency -------------------------------------------------------------------

def holds_authority(directory: Iss.Authorities, +who: Iss.Principal) -> Bool:
  match directory:
    case Iss.NoAuthorities{}: False{}
    case Iss.Authorities{Iss.ReadAuthority{held, _}, tail}:
      Iss.Principal.equal(held, who) || holds_authority(tail, who)
    case Iss.Authorities{Iss.WriteAuthority{held, _}, tail}:
      Iss.Principal.equal(held, who) || holds_authority(tail, who)

# Every role names a principal the directory holds as some authority; a role
# that could approve nothing is a provisioning mistake, not a harmless entry.
def roles_backed(roles: C.RoleMap, +directory: Iss.Authorities) -> Bool:
  match roles:
    case C.NoRoles{}: True{}
    case C.Role{_, who, rest}: holds_authority(directory, who) && roles_backed(rest, directory)

def roles_empty(roles: C.RoleMap) -> Bool:
  match roles:
    case C.NoRoles{}: True{}
    case C.Role{_, _, _}: False{}

def role_total(roles: C.RoleMap) -> Nat:
  match roles:
    case C.NoRoles{}: 0n
    case C.Role{_, _, rest}: (1n + role_total(rest) : Nat)

def program_total(programs: SR.Programs) -> Nat:
  match programs:
    case SR.NoPrograms{}: 0n
    case SR.Program{_, _, rest}: (1n + program_total(rest) : Nat)
    case SR.WorkerProgram{_, rest}: program_total(rest)

def each_role_once(roles: C.RoleMap, +programs: SR.Programs) -> Bool:
  match roles:
    case C.NoRoles{}: True{}
    case C.Role{index, _, rest}: Nat.is_eq(SR.program_count(programs, index), 1n) && each_role_once(rest, programs)

# Every role has exactly one program and no program names anything else:
# with one entry per role, equal totals leave no room for a stray entry.
def programs_consistent(+roles: C.RoleMap, +programs: SR.Programs) -> Bool:
  each_role_once(roles, programs) && Nat.is_eq(role_total(roles), program_total(programs))

# Public entry point (exported for tests): None when the record is consistent.
def record_fault(record: Record) -> Maybe<&2, ProvisionError>:
  match record:
    case Record{_, _, +roles, +directory, +placements, +programs, _}:
      first_fault(Bool.not(C.valid_roles(roles)), RolesInvalid{},
        first_fault(roles_empty(roles), RolesEmpty{},
          first_fault(Bool.not(roles_backed(roles, directory)), RoleWithoutAuthority{},
            first_fault(Bool.not(Iss.placements_valid(placements)), PlacementsInvalid{},
              first_fault(Bool.not(programs_consistent(roles, programs)), ProgramsInvalid{}, None{})))))

def install_record(fault: Maybe<&2, ProvisionError>, record: Record) -> Installed:
  match fault record:
    case Some{reason} _: Refused{reason}
    case None{} Record{_, live, roles, directory, placements, programs, input}:
      Installed{roles, programs, Iss.empty(live, directory, placements), input}

# Exported for tests: None when the record's serial reaches `floor` and the
# record is consistent. Staleness is reported first: a superseded record is
# refused as stale whatever else is wrong with it.
def fresh_fault(+floor: U32, +record: Record) -> Maybe<&2, ProvisionError>:
  match record:
    case Record{+serial, _, _, _, _, _, _}: first_fault(U32.is_lt(serial, floor), RecordStale{}, record_fault(record))

def install_read(+floor: U32, read: RecordRead) -> Installed:
  match read:
    case RecordRead{+record}: install_record(fresh_fault(floor, record), record)
    case RecordBad{reason}: Refused{reason}

# Exported implementation helper (and for tests): the body checks `install`
# applies once the signature has verified, with the anchor's `floor`. It is
# not an entry point: bytes that were not authenticated go through `install`.
def install_body(+floor: U32, +body: +List<U32>) -> Installed:
  install_read(floor, decode(body))

# --- Signature -----------------------------------------------------------------------

type Signed is Data:
  Signed{body: +List<U32>}
  Unsigned{reason: ProvisionError}

def body_first(+b: U32, pair: +List<U32> & +List<U32>) -> +List<U32> & +List<U32>:
  match pair:
    case (front, back): (b <> front, back)

# The first `count` bytes and the rest.
def split_bytes(+count: Nat, bytes: +List<U32>) -> +List<U32> & +List<U32>:
  match count:
    case 0n: ([], bytes)
    case 1n+m:
      match bytes:
        case []: ([], [])
        case +b <> rest: body_first(b, split_bytes(m, rest))

def signed_verified(verified: Bool, +body: +List<U32>) -> Signed:
  match verified:
    case True{}: Signed{body}
    case False{}: Unsigned{SignatureInvalid{}}

def signed_split(pair: +List<U32> & +List<U32>, +anchor: Anchor) -> Signed:
  match pair anchor:
    case (+body, +signature) Anchor{+key, _}:
      signed_verified(Ed.verify(key, List.append(&2, U32, signing_context(), body), signature), body)

def signed_sized(long_enough: Bool, +bytes: +List<U32>, +anchor: Anchor) -> Signed:
  match long_enough:
    case False{}: Unsigned{SignatureInvalid{}}
    case True{}:
      signed_split(split_bytes(Nat.sub(List.length(&2, U32, bytes), signature_bytes()), bytes), anchor)

def signed_ranged(in_range: Bool, +bytes: +List<U32>, +anchor: Anchor) -> Signed:
  match in_range:
    case False{}: Unsigned{RecordRange{}}
    case True{}: signed_sized(Nat.is_ge(List.length(&2, U32, bytes), signature_bytes()), bytes, anchor)

def signed_bounded(within: Bool, +bytes: +List<U32>, +anchor: Anchor) -> Signed:
  match within:
    case False{}: Unsigned{RecordTooLong{}}
    case True{}: signed_ranged(LH.all_bytes(bytes), bytes, anchor)

# Exported for tests: the signed body of a file of at most `maximum` bytes, or
# why there is none.
def signed_body(+bytes: +List<U32>, +anchor: Anchor, maximum: Nat) -> Signed:
  signed_bounded(LH.frame_within(maximum, bytes), bytes, anchor)

def anchor_floor(anchor: Anchor) -> U32:
  match anchor:
    case Anchor{_, floor}: floor

def install_signed(+floor: U32, signed: Signed) -> Installed:
  match signed:
    case Signed{body}: install_body(floor, body)
    case Unsigned{reason}: Refused{reason}

def install_checked(fault: Maybe<&2, ProvisionError>, +anchor: Anchor, +bytes: +List<U32>) -> Installed:
  match fault:
    case Some{reason}: Refused{reason}
    case None{}: install_signed(anchor_floor(anchor), signed_body(bytes, anchor, max_record_bytes()))

# Public entry point: the file facts first (the bytes of a file that fails them
# are never examined), then the signature under the pinned `anchor` (no
# unsigned byte is parsed), then the record, its serial against the anchor's
# floor, and its consistency.
def install(+anchor: Anchor, facts: ConfigFacts, +bytes: +List<U32>) -> Installed:
  install_checked(config_fault(facts), anchor, bytes)

# --- Adoption ----------------------------------------------------------------------

def stamp_equal(a: T.Stamp, b: T.Stamp) -> Bool:
  match a b:
    case T.Stamp{ag, ap, aa} T.Stamp{bg, bp, ba}: Nat.is_eq(ag, bg) && Nat.is_eq(ap, bp) && Nat.is_eq(aa, ba)

def authority_equal(a: Iss.Authority, b: Iss.Authority) -> Bool:
  match a b:
    case Iss.ReadAuthority{ap, T.ReadDomain{ad}} Iss.ReadAuthority{bp, T.ReadDomain{bd}}:
      Iss.Principal.equal(ap, bp) && Nat.is_eq(ad, bd)
    case Iss.WriteAuthority{ap, T.WriteDomain{ad}} Iss.WriteAuthority{bp, T.WriteDomain{bd}}:
      Iss.Principal.equal(ap, bp) && Nat.is_eq(ad, bd)
    case _ _: False{}

def authorities_equal(a: Iss.Authorities, b: Iss.Authorities) -> Bool:
  match a b:
    case Iss.NoAuthorities{} Iss.NoAuthorities{}: True{}
    case Iss.Authorities{ah, at} Iss.Authorities{bh, bt}: authority_equal(ah, bh) && authorities_equal(at, bt)
    case _ _: False{}

def object_equal(a: T.ObjectVersion, b: T.ObjectVersion) -> Bool:
  match a b:
    case T.ObjectVersion{ao, av} T.ObjectVersion{bo, bv}: Nat.is_eq(ao, bo) && Nat.is_eq(av, bv)

def placement_equal(a: Iss.Placement, b: Iss.Placement) -> Bool:
  match a b:
    case Iss.SourceAt{ao, T.ReadDomain{ad}} Iss.SourceAt{bo, T.ReadDomain{bd}}:
      object_equal(ao, bo) && Nat.is_eq(ad, bd)
    case Iss.DestinationAt{ao, T.WriteDomain{ad}} Iss.DestinationAt{bo, T.WriteDomain{bd}}:
      object_equal(ao, bo) && Nat.is_eq(ad, bd)
    case _ _: False{}

def placements_equal(a: Iss.Placements, b: Iss.Placements) -> Bool:
  match a b:
    case Iss.NoPlacements{} Iss.NoPlacements{}: True{}
    case Iss.Placements{ah, at} Iss.Placements{bh, bt}: placement_equal(ah, bh) && placements_equal(at, bt)
    case _ _: False{}

# Public entry point (exported for tests): the installed root is the root of
# `issuer` (same live stamp, directory and placements, in order).
def same_root(+root: Iss.State, +issuer: Iss.State) -> Bool:
  stamp_equal(Iss.live(root), Iss.live(issuer)) && authorities_equal(Iss.directory(root), Iss.directory(issuer))
    && placements_equal(Iss.placements(root), Iss.placements(issuer))

def retained_issuer(state: LH.State) -> Maybe<&2, Iss.State>:
  match state:
    case LH.State{_, _, _, JA.Joint{issuer, _, _, _, _, _, _, _, _}}: Some{issuer}
    case _: None{}

def adopt_matched(matched: Bool, +roles: C.RoleMap, +programs: SR.Programs, +state: LH.State, input: Maybe<&2, InputPin>) -> Adoption:
  match matched:
    case True{}: Adopted{O.Owner{roles, state}, programs, input}
    case False{}: NotAdopted{IssuerMismatch{}}

def adopt_issuer(issuer: Maybe<&2, Iss.State>, +roles: C.RoleMap, +programs: SR.Programs, +root: Iss.State,
    +state: LH.State, input: Maybe<&2, InputPin>) -> Adoption:
  match issuer:
    case None{}: NotAdopted{NoIssuer{}}
    case Some{+held}: adopt_matched(same_root(root, held), roles, programs, state, input)

# Public entry point: the owner the supervisor runs, when `installed` was
# accepted and its root is the root of the issuer `state` retains. The state
# itself is unchanged; only the role map (and the programs, returned beside
# the owner for launch admission) is new.
def adopt(+state: LH.State, installed: Installed) -> Adoption:
  match installed:
    case Installed{+roles, +programs, +root, input}: adopt_issuer(retained_issuer(state), roles, programs, root, state, input)
    case Refused{reason}: NotAdopted{reason}

# --- Encoding (trusted test writer) --------------------------------------------------

def words_bytes(words: +List<U32>) -> +List<U32>:
  match words:
    case []: []
    case word <> rest: List.append(&2, U32, O.word_bytes(word), words_bytes(rest))

def nat_word(+n: Nat) -> U32:
  U32.from_nat(n)

def role_words(roles: C.RoleMap) -> +List<U32>:
  match roles:
    case C.NoRoles{}: []
    case C.Role{index, Iss.Principal{id}, rest}: nat_word(index) <> nat_word(id) <> role_words(rest)

def role_count(roles: C.RoleMap) -> U32:
  match roles:
    case C.NoRoles{}: 0
    case C.Role{_, _, rest}: (1 + role_count(rest) : U32)

def authority_words(directory: Iss.Authorities) -> +List<U32>:
  match directory:
    case Iss.NoAuthorities{}: []
    case Iss.Authorities{Iss.ReadAuthority{Iss.Principal{id}, T.ReadDomain{d}}, rest}:
      1 <> nat_word(id) <> nat_word(d) <> authority_words(rest)
    case Iss.Authorities{Iss.WriteAuthority{Iss.Principal{id}, T.WriteDomain{d}}, rest}:
      2 <> nat_word(id) <> nat_word(d) <> authority_words(rest)

def authority_count(directory: Iss.Authorities) -> U32:
  match directory:
    case Iss.NoAuthorities{}: 0
    case Iss.Authorities{_, rest}: (1 + authority_count(rest) : U32)

def placement_words(placements: Iss.Placements) -> +List<U32>:
  match placements:
    case Iss.NoPlacements{}: []
    case Iss.Placements{Iss.SourceAt{T.ObjectVersion{o, v}, T.ReadDomain{d}}, rest}:
      1 <> nat_word(o) <> nat_word(v) <> nat_word(d) <> placement_words(rest)
    case Iss.Placements{Iss.DestinationAt{T.ObjectVersion{o, v}, T.WriteDomain{d}}, rest}:
      2 <> nat_word(o) <> nat_word(v) <> nat_word(d) <> placement_words(rest)

def placement_count(placements: Iss.Placements) -> U32:
  match placements:
    case Iss.NoPlacements{}: 0
    case Iss.Placements{_, rest}: (1 + placement_count(rest) : U32)

def program_words(programs: SR.Programs) -> +List<U32>:
  match programs:
    case SR.NoPrograms{}: []
    case SR.WorkerProgram{_, rest}: program_words(rest)
    case SR.Program{index, digest, rest}:
      nat_word(index) <> List.append(&2, U32, SR.digest_words(digest), program_words(rest))

def program_word_count(programs: SR.Programs) -> U32:
  match programs:
    case SR.NoPrograms{}: 0
    case SR.Program{_, _, rest}: (1 + program_word_count(rest) : U32)
    case SR.WorkerProgram{_, rest}: program_word_count(rest)

def source_count(sources: T.Objects) -> U32:
  match sources:
    case T.OEnd{}: 0
    case T.OCons{_, rest}: (1 + source_count(rest) : U32)

def source_words(sources: T.Objects) -> +List<U32>:
  match sources:
    case T.OEnd{}: []
    case T.OCons{T.ObjectVersion{object, version}, rest}: nat_word(object) <> nat_word(version) <> source_words(rest)

def input_prefix(service: Maybe<&2, WorkerService>) -> +List<U32>:
  match service:
    case None{}: [6]
    case Some{WorkerService{principal, uid, gid}}: [7, principal, uid, gid]

def record_prefix(pin: Maybe<&2, SR.Digest>, input: Maybe<&2, InputPin>) -> +List<U32>:
  match pin input:
    case Some{program} Some{InputPin{+sources, digest, service}}:
      List.append(&2, U32, input_prefix(service), List.append(&2, U32, SR.digest_words(program),
        List.append(&2, U32, SR.digest_words(digest), source_count(sources) <> source_words(sources))))
    case Some{digest} None{}: 5 <> SR.digest_words(digest)
    case None{} None{}: [record_version()]
    case None{} Some{_}: [0]

# Exported test helper: the words a trusted writer produces for `record`.
def record_words_of(record: Record) -> +List<U32>:
  match record:
    case Record{serial, T.Stamp{g, p, a}, +roles, +directory, +placements, +programs, input}:
      List.append(&2, U32, List.append(&2, U32, record_prefix(SR.worker_pin(programs), input),
        [serial, nat_word(g), nat_word(p), nat_word(a), role_count(roles)]),
        List.append(&2, U32, role_words(roles),
          List.append(&2, U32, [authority_count(directory)],
            List.append(&2, U32, authority_words(directory),
              List.append(&2, U32, placement_count(placements) <> placement_words(placements),
                program_word_count(programs) <> program_words(programs))))))

# Exported test helper: the bytes of `record`.
def encode(record: Record) -> +List<U32>:
  words_bytes(record_words_of(record))
