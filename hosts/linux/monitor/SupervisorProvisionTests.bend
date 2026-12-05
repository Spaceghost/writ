import Base
import ./SupervisorProvision.bend as SP
import ./SupervisorWire.bend as SW
import ./SupervisorRoleLaunch.bend as SR
import ./SupervisorWireTests.bend as OTW
import ../../../Transfer.bend as T
import ./SupervisorOwner.bend as O
import ./SupervisorOwnerTests.bend as OT
import ./LinuxJointOwnerTests.bend as JO
import ./LinuxHost.bend as LH
import ./LocalChannel.bend as C
import ../../../Issuance.bend as Iss
import ../../../IssuanceTests.bend as IT
import ../../../TransferTests.bend as TF
import ../../../Test.bend as Test

# Provisioning records over the canary issuer root (live stamp 1/2/3, the
# IssuanceTests directory and placements), serial 2, with roles 1 -> 101 (read authority
# for domain 5) and 2 -> 102 (write authority for domain 6). The records are
# SYNTHETIC test bootstrap data written by a trusted test writer.

# SYNTHETIC program digests: role 1 is pinned to SHA-256("abc") and role 2 to
# SHA-256(""), the FIPS 180-4 test vectors the native SHA-256 is checked with.
def abc_digest() -> SR.Digest:
  SR.Digest{3128432319, 2399260650, 1094795486, 1571693091, 2953011619, 2518121116, 3021012833, 4060091821}

def empty_digest() -> SR.Digest:
  SR.Digest{3820012610, 2566659092, 2600203464, 2574235940, 665731556, 1687917388, 2761267483, 2018687061}

def programs() -> SR.Programs:
  SR.Program{1n, abc_digest(), SR.Program{2n, empty_digest(), SR.NoPrograms{}}}

def canary() -> SP.Record:
  SP.Record{2, TF.stamp(), OT.roles(), IT.directory(), IT.placements(), programs(), None{}}

# `canary()` as the C test writes it (supervisor-owner-test.c), in hex.
def canary_hex() -> String:
  "040000000200000001000000020000000300000002000000010000006500000002000000660000000500000001000000650000000500000002000000660000000600000001000000670000000900000001000000680000000700000002000000690000000500000004000000010000000a0000000400000005000000010000000b000000040000000700000002000000140000000800000006000000020000001400000009000000060000000200000001000000bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f20200000042c4b0e3141cfc98c8f4fb9a24b96f99e441ae274c939b641b9995a455b85278"

# SYNTHETIC OPERATOR KEY: the RFC 8032 section 7.1 TEST 1 public key. Its
# secret key is published in the RFC, so a signature under it authenticates
# nobody; it stands in for the operator's key in tests and the driver module.
def operator_key() -> +List<U32>:
  [215, 90, 152, 1, 130, 177, 10, 183, 213, 75, 254, 211, 201, 100, 7, 58, 14, 225, 114, 243, 218, 166, 35, 37, 175, 2, 26, 104, 247, 7, 81, 26]

# SYNTHETIC floor: the canary's serial, so the canary is the oldest record
# accepted.
def floor() -> U32:
  2

def anchor() -> SP.Anchor:
  SP.Anchor{operator_key(), floor()}

# `canary_hex()` followed by the TEST 1 secret key's signature over
# "WRIT-LINUXSUP1-RECORD" and the body (made with Python `cryptography`).
def canary_signed_hex() -> String:
  "040000000200000001000000020000000300000002000000010000006500000002000000660000000500000001000000650000000500000002000000660000000600000001000000670000000900000001000000680000000700000002000000690000000500000004000000010000000a0000000400000005000000010000000b000000040000000700000002000000140000000800000006000000020000001400000009000000060000000200000001000000bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f20200000042c4b0e3141cfc98c8f4fb9a24b96f99e441ae274c939b641b9995a455b85278cd93a38977f4f9edde57061a70afe22aa195a15ab4b47e7d260c58d00f3a5f91fc322818b98b42d860efde982b0906db6c6abcb4f1616e704510347e36526c01"

# The same body signed by the RFC 8032 TEST 2 key instead.
def canary_other_key_hex() -> String:
  "040000000200000001000000020000000300000002000000010000006500000002000000660000000500000001000000650000000500000002000000660000000600000001000000670000000900000001000000680000000700000002000000690000000500000004000000010000000a0000000400000005000000010000000b000000040000000700000002000000140000000800000006000000020000001400000009000000060000000200000001000000bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f20200000042c4b0e3141cfc98c8f4fb9a24b96f99e441ae274c939b641b9995a455b852783b974102f306454b8ccdcc1097b55ee752bb5669f00a3fa92d4c0074aae0376684d74aea9cae78c94cacbfc6c67f50fd2774f7ff4a5d89d60d4b3d3f54112802"

# The canary body as version 3 (no serial), correctly signed by the TEST 1
# key: the signature is necessary, not sufficient.
def canary_v3_signed_hex() -> String:
  "0300000001000000020000000300000002000000010000006500000002000000660000000500000001000000650000000500000002000000660000000600000001000000670000000900000001000000680000000700000002000000690000000500000004000000010000000a0000000400000005000000010000000b000000040000000700000002000000140000000800000006000000020000001400000009000000060000000200000001000000bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f20200000042c4b0e3141cfc98c8f4fb9a24b96f99e441ae274c939b641b9995a455b85278b922226e02953660ee3829dd62dd69dd2d80b34022faff288fac9b52dc09fbb61a761994f036199a6db32a9e8ef55b246a2930c0153311d315d7a176bb5ac302"

# The same body signed by the TEST 1 key without the signing context.
def canary_no_context_hex() -> String:
  "040000000200000001000000020000000300000002000000010000006500000002000000660000000500000001000000650000000500000002000000660000000600000001000000670000000900000001000000680000000700000002000000690000000500000004000000010000000a0000000400000005000000010000000b000000040000000700000002000000140000000800000006000000020000001400000009000000060000000200000001000000bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f20200000042c4b0e3141cfc98c8f4fb9a24b96f99e441ae274c939b641b9995a455b85278793c5696f8dfa3820271b7158e451e55579956badf1f49ac4d0bd95b2774319be2635908abce70634194236ff68ee88dc03f5c82234a45bfe6b92a952af61501"

# The canary at serial 1, below the floor, correctly signed by the TEST 1 key:
# a superseded record an attacker could substitute.
def canary_stale_signed_hex() -> String:
  "040000000100000001000000020000000300000002000000010000006500000002000000660000000500000001000000650000000500000002000000660000000600000001000000670000000900000001000000680000000700000002000000690000000500000004000000010000000a0000000400000005000000010000000b000000040000000700000002000000140000000800000006000000020000001400000009000000060000000200000001000000bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f20200000042c4b0e3141cfc98c8f4fb9a24b96f99e441ae274c939b641b9995a455b852782bd4d48314059cfb4c786106b506552bf71939cdabb805a3b52af59db9bb5e34c2366f4f47b9aa94157dbc9628de84362af096878067e8793a7295f94746da08"


# st_mode 0o100600, one link, owner 1000 = euid.
def protected() -> SP.ConfigFacts:
  SP.ConfigFacts{33152, 1, 1000, 1000}

def same_bytes(a: +List<U32>, b: +List<U32>) -> Bool:
  match a b:
    case Nil{} Nil{}: True{}
    case Con{x, xs} Con{y, ys}: U32.is_eq(x, y) && same_bytes(xs, ys)
    case _ _: False{}

def error_index(e: SP.ProvisionError) -> U32:
  match e:
    case SP.ConfigNotRegular{}: 1
    case SP.ConfigLinked{}: 2
    case SP.ConfigForeignOwner{}: 3
    case SP.ConfigWritable{}: 4
    case SP.RecordTooLong{}: 5
    case SP.RecordRange{}: 6
    case SP.RecordMisaligned{}: 7
    case SP.RecordVersion{}: 8
    case SP.RecordLength{}: 9
    case SP.RecordKind{}: 10
    case SP.RecordZero{}: 11
    case SP.RolesInvalid{}: 12
    case SP.RolesEmpty{}: 13
    case SP.RoleWithoutAuthority{}: 14
    case SP.PlacementsInvalid{}: 15
    case SP.NoIssuer{}: 16
    case SP.IssuerMismatch{}: 17
    case SP.ProgramsInvalid{}: 18
    case SP.SignatureInvalid{}: 19
    case SP.RecordStale{}: 20
    case SP.RecordService{}: 21

def error_equal(a: SP.ProvisionError, b: SP.ProvisionError) -> Bool:
  U32.is_eq(error_index(a), error_index(b))

def fault_is(found: Maybe<&2, SP.ProvisionError>, expected: SP.ProvisionError) -> Bool:
  match found:
    case Some{reason}: error_equal(reason, expected)
    case None{}: False{}

def refused_with(installed: SP.Installed, expected: SP.ProvisionError) -> Bool:
  match installed:
    case SP.Refused{reason}: error_equal(reason, expected)
    case SP.Installed{_, _, _, _}: False{}

# Body checks, applied as `install` applies them once the signature verified.
def bytes_refused(bytes: +List<U32>, expected: SP.ProvisionError) -> Bool:
  refused_with(SP.install_body(floor(), bytes), expected)

def record_refused(record: SP.Record, expected: SP.ProvisionError) -> Bool:
  bytes_refused(SP.encode(record), expected)

def attributed_to(attribution: C.Attribution, +principal: Nat) -> Bool:
  match attribution:
    case C.Attributed{Iss.Principal{id}}: Nat.is_eq(id, principal)
    case C.Denied{_}: False{}

def denied(attribution: C.Attribution) -> Bool:
  match attribution:
    case C.Attributed{_}: False{}
    case C.Denied{_}: True{}

def names(+roles: C.RoleMap, +role: Nat, +principal: Nat) -> Bool:
  attributed_to(C.attribute(roles, C.FromRole{role}), principal)

def unattributed(+roles: C.RoleMap, +role: Nat) -> Bool:
  denied(C.attribute(roles, C.FromRole{role}))

def pinned_is(pin: Maybe<&2, SR.Digest>, want: SR.Digest) -> Bool:
  match pin:
    case Some{found}: SR.digest_equal(found, want)
    case None{}: False{}

def pins(+installed: SR.Programs, +index: Nat, want: SR.Digest) -> Bool:
  pinned_is(SR.pinned(installed, index), want)

def installed_canary(installed: SP.Installed) -> Bool:
  match installed:
    case SP.Installed{+roles, +installed_programs, +root, None{}}:
      SP.same_root(root, IT.initial()) && Iss.valid(root) && names(roles, 1n, 101n) && names(roles, 2n, 102n)
        && unattributed(roles, 3n) && pins(installed_programs, 1n, abc_digest()) && pins(installed_programs, 2n, empty_digest())
    case _: False{}

def hex_is(hexed: Maybe<&2, +List<U32>>, +bytes: +List<U32>) -> Bool:
  match hexed:
    case Some{found}: same_bytes(found, bytes)
    case None{}: False{}

def hex_bytes(hexed: Maybe<&2, +List<U32>>) -> +List<U32>:
  match hexed:
    case Some{found}: found
    case None{}: []

def signed_canary() -> +List<U32>:
  hex_bytes(SW.payload(canary_signed_hex()))

# The body the C writer produces is `encode(canary())`, and signed under the
# pinned key it installs the canary role map over exactly the canary issuer
# root.
def canary_installs() -> Bool:
  installed_canary(SP.install(anchor(), protected(), signed_canary())) &&
  hex_is(SW.payload(canary_hex()), SP.encode(canary())) &&
  hex_is(SW.payload(String.take(canary_signed_hex(), 496n)), SP.encode(canary()))

def facts(+mode: U32, +links: U32, +owner: U32) -> SP.ConfigFacts:
  SP.ConfigFacts{mode, links, owner, 1000}

def config_faults() -> Bool:
  fault_is(SP.config_fault(facts(16832, 1, 1000)), SP.ConfigNotRegular{}) &&
  fault_is(SP.config_fault(facts(4480, 1, 1000)), SP.ConfigNotRegular{}) &&
  fault_is(SP.config_fault(facts(33152, 2, 1000)), SP.ConfigLinked{}) &&
  fault_is(SP.config_fault(facts(33152, 1, 0)), SP.ConfigForeignOwner{}) &&
  fault_is(SP.config_fault(facts(33168, 1, 1000)), SP.ConfigWritable{}) &&
  fault_is(SP.config_fault(facts(33154, 1, 1000)), SP.ConfigWritable{}) &&
  Bool.not(Maybe.is_some(&2, SP.ProvisionError, SP.config_fault(facts(33152, 1, 1000)))) &&
  Bool.not(Maybe.is_some(&2, SP.ProvisionError, SP.config_fault(facts(33188, 1, 1000)))) &&
  refused_with(SP.install(anchor(), facts(33168, 1, 1000), [1, 2, 3]), SP.ConfigWritable{})

def without_last(bytes: +List<U32>) -> +List<U32>:
  match bytes:
    case []: []
    case _ <> []: []
    case b <> rest: b <> without_last(rest)

def without_last_word(+bytes: +List<U32>) -> +List<U32>:
  without_last(without_last(without_last(without_last(bytes))))

def too_long(read: SP.RecordRead) -> Bool:
  match read:
    case SP.RecordBad{SP.RecordTooLong{}}: True{}
    case _: False{}

def read_ok(read: SP.RecordRead) -> Bool:
  match read:
    case SP.RecordRead{_}: True{}
    case _: False{}

def bounded_refused(+bytes: +List<U32>, maximum: Nat) -> Bool:
  too_long(SP.decode_bounded(bytes, maximum))

def bounded_accepted(+bytes: +List<U32>, maximum: Nat) -> Bool:
  read_ok(SP.decode_bounded(bytes, maximum))

def byte_faults() -> Bool:
  +bytes = SP.encode(canary())
  bounded_refused(bytes, 247n) && bounded_accepted(bytes, 248n) &&
  bytes_refused([1, 0, 0, 256], SP.RecordRange{}) &&
  bytes_refused([1, 0, 0], SP.RecordMisaligned{}) &&
  bytes_refused(without_last_word(bytes), SP.RecordLength{}) &&
  bytes_refused(List.append(&2, U32, bytes, [0, 0, 0, 0]), SP.RecordLength{}) &&
  bytes_refused([4, 0, 0, 0, 2, 0, 0, 0], SP.RecordLength{}) &&
  bytes_refused(SP.words_bytes([1, 1, 2, 3, 0, 0, 0]), SP.RecordVersion{}) &&
  bytes_refused(SP.words_bytes([2, 1, 2, 3, 0, 0, 0]), SP.RecordVersion{}) &&
  bytes_refused(SP.words_bytes([3, 1, 2, 3, 0, 0, 0, 0]), SP.RecordVersion{}) &&
  bytes_refused(SP.words_bytes([5, 2, 1, 2, 3, 0, 0, 0]), SP.RecordLength{}) &&
  bytes_refused([6, 0, 0, 0], SP.RecordLength{}) &&
  bytes_refused([7, 0, 0, 0], SP.RecordLength{}) &&
  bytes_refused([8, 0, 0, 0], SP.RecordVersion{}) &&
  bytes_refused([4, 0, 0, 0], SP.RecordLength{}) &&
  bytes_refused([], SP.RecordLength{})

def raw_programs(roles: +List<U32>, authorities: +List<U32>, placements: +List<U32>, programs: +List<U32>) -> +List<U32>:
  SP.words_bytes(List.append(&2, U32, [4, 2, 1, 2, 3], List.append(&2, U32, roles,
    List.append(&2, U32, authorities, List.append(&2, U32, placements, programs)))))

def raw_record(roles: +List<U32>, authorities: +List<U32>, placements: +List<U32>) -> +List<U32>:
  raw_programs(roles, authorities, placements, [0])

def abc_words() -> +List<U32>:
  SR.digest_words(abc_digest())

# A program entry shorter than nine words, a count beyond the entries and a
# word after the programs are length faults.
def program_words_faults() -> Bool:
  bytes_refused(raw_programs([1, 1, 101], [1, 1, 101, 5], [0], [1, 1, 7]), SP.RecordLength{}) &&
  bytes_refused(raw_programs([1, 1, 101], [1, 1, 101, 5], [0], 2 <> 1 <> abc_words()), SP.RecordLength{}) &&
  bytes_refused(raw_programs([1, 1, 101], [1, 1, 101, 5], [0], List.append(&2, U32, 1 <> 1 <> abc_words(), [9])),
    SP.RecordLength{})

def word_faults() -> Bool:
  bytes_refused(SP.words_bytes([4, 0, 1, 2, 3, 1, 1, 101, 1, 1, 101, 5, 0, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0]), SP.RecordZero{}) &&
  bytes_refused(raw_record([1, 1, 101], [1, 3, 101, 5], [0]), SP.RecordKind{}) &&
  bytes_refused(raw_record([1, 1, 101], [1, 1, 101, 5], [1, 3, 10, 4, 5]), SP.RecordKind{}) &&
  bytes_refused(raw_record([1, 1, 0], [1, 1, 101, 5], [0]), SP.RecordZero{}) &&
  bytes_refused(raw_record([1, 1, 101], [1, 1, 0, 5], [0]), SP.RecordZero{}) &&
  bytes_refused(raw_programs([2, 1, 101], [1, 1, 101, 5], [0], []), SP.RecordLength{}) &&
  Bool.not(bytes_refused(raw_record([1, 1, 101], [1, 1, 101, 5], [0]), SP.RecordLength{})) &&
  program_words_faults()

def with_roles(roles: C.RoleMap) -> SP.Record:
  SP.Record{2, TF.stamp(), roles, IT.directory(), IT.placements(), programs(), None{}}

def with_programs(given: SR.Programs) -> SP.Record:
  SP.Record{2, TF.stamp(), OT.roles(), IT.directory(), IT.placements(), given, None{}}

def source_record(sources: T.Objects, service: Maybe<&2, SP.WorkerService>) -> SP.Record:
  SP.Record{2, TF.stamp(), OT.roles(), IT.directory(), IT.placements(),
    SR.WorkerProgram{abc_digest(), programs()}, Some{SP.InputPin{sources, empty_digest(), service}}}

def input_service_installed(service: Maybe<&2, SP.WorkerService>, version_seven: Bool) -> Bool:
  match service version_seven:
    case Some{SP.WorkerService{subject, uid, gid}} True{}:
      U32.is_eq(subject, 201) && U32.is_eq(uid, 1001) && U32.is_eq(gid, 1002)
    case None{} False{}: True{}
    case _ _: False{}

def source_installed(installed: SP.Installed, version_seven: Bool) -> Bool:
  match installed:
    case SP.Installed{_, programs, _, Some{SP.InputPin{sources, digest, service}}}:
      T.Objects.equal(sources, T.Plan.sources(IT.plan_two())) && SR.digest_equal(digest, empty_digest())
        && pinned_is(SR.worker_pin(programs), abc_digest()) && input_service_installed(service, version_seven)
    case _: False{}

def source_records() -> Bool:
  +sources = T.Plan.sources(IT.plan_two())
  source_installed(SP.install_body(floor(), SP.encode(source_record(sources, None{}))), False{}) &&
  source_installed(SP.install_body(floor(), SP.encode(source_record(sources,
    Some{SP.WorkerService{201, 1001, 1002}}))), True{}) &&
  record_refused(source_record(T.OEnd{}, None{}), SP.RecordLength{}) &&
  record_refused(SP.Record{2, TF.stamp(), OT.roles(), IT.directory(), IT.placements(), programs(),
    Some{SP.InputPin{sources, empty_digest(), None{}}}}, SP.RecordVersion{}) &&
  bytes_refused(SP.words_bytes([7, 201, 0, 1001]), SP.RecordService{}) &&
  bytes_refused(SP.words_bytes([7, 201, 1001, 4294967295]), SP.RecordService{}) &&
  bytes_refused(SP.words_bytes([6, 1, 2, 3, 4, 5, 6, 7, 8, 1, 2, 3, 4, 5, 6, 7, 8, 2, 10, 4]), SP.RecordLength{})

def one(+index: Nat, rest: SR.Programs) -> SR.Programs:
  SR.Program{index, abc_digest(), rest}

# Each role exactly one program, and none for anything else.
def program_consistency() -> Bool:
  record_refused(with_programs(SR.NoPrograms{}), SP.ProgramsInvalid{}) &&
  record_refused(with_programs(one(1n, SR.NoPrograms{})), SP.ProgramsInvalid{}) &&
  record_refused(with_programs(one(1n, one(1n, SR.NoPrograms{}))), SP.ProgramsInvalid{}) &&
  record_refused(with_programs(one(1n, one(2n, one(3n, SR.NoPrograms{})))), SP.ProgramsInvalid{}) &&
  record_refused(with_programs(one(1n, one(2n, one(2n, SR.NoPrograms{})))), SP.ProgramsInvalid{}) &&
  record_refused(with_programs(one(1n, one(3n, SR.NoPrograms{}))), SP.ProgramsInvalid{})

def consistency() -> Bool:
  record_refused(with_roles(C.Role{1n, Iss.Principal{101n}, C.Role{1n, Iss.Principal{102n}, C.NoRoles{}}}), SP.RolesInvalid{}) &&
  record_refused(with_roles(C.Role{0n, Iss.Principal{101n}, C.NoRoles{}}), SP.RolesInvalid{}) &&
  record_refused(with_roles(C.NoRoles{}), SP.RolesEmpty{}) &&
  record_refused(with_roles(C.Role{1n, Iss.Principal{101n}, C.Role{2n, Iss.Principal{999n}, C.NoRoles{}}}), SP.RoleWithoutAuthority{}) &&
  record_refused(SP.Record{2, TF.stamp(), OT.roles(), IT.directory(),
    Iss.Placements{Iss.SourceAt{TF.source_object(), IT.read9()}, IT.placements()}, programs(), None{}}, SP.PlacementsInvalid{}) &&
  program_consistency() &&
  installed_canary(SP.install_body(floor(), SP.encode(with_roles(OT.roles()))))

def adopted_roles(adoption: SP.Adoption) -> Bool:
  match adoption:
    case SP.Adopted{O.Owner{+roles, _}, +adopted_programs, None{}}:
      names(roles, 1n, 101n) && names(roles, 2n, 102n) && pins(adopted_programs, 2n, empty_digest())
    case _: False{}

def not_adopted(adoption: SP.Adoption, expected: SP.ProvisionError) -> Bool:
  match adoption:
    case SP.NotAdopted{reason}: error_equal(reason, expected)
    case SP.Adopted{_, _, _}: False{}

def install_record(record: SP.Record) -> SP.Installed:
  SP.install_body(floor(), SP.encode(record))

def adoption(+s: JO.Stages) -> Bool:
  +running = JO.stage_running(s)
  adopted_roles(SP.adopt(running, install_record(canary()))) &&
  not_adopted(SP.adopt(running, install_record(SP.Record{2, TF.stamp(), C.Role{1n, Iss.Principal{102n}, C.NoRoles{}},
    IT.directory_without_source(), IT.placements(), one(1n, SR.NoPrograms{}), None{}})), SP.IssuerMismatch{}) &&
  not_adopted(SP.adopt(running, install_record(SP.Record{2, T.Stamp{1n, 2n, 4n}, OT.roles(), IT.directory(), IT.placements(), programs(), None{}})),
    SP.IssuerMismatch{}) &&
  not_adopted(SP.adopt(running, install_record(SP.Record{2, TF.stamp(), OT.roles(), IT.directory(),
    Iss.Placements{Iss.SourceAt{TF.source_object(), IT.read5()}, Iss.NoPlacements{}}, programs(), None{}})), SP.IssuerMismatch{}) &&
  not_adopted(SP.adopt(LH.initial(), install_record(canary())), SP.NoIssuer{}) &&
  not_adopted(SP.adopt(running, SP.install(anchor(), facts(33152, 2, 1000), signed_canary())), SP.ConfigLinked{})

# --- Signature -----------------------------------------------------------------------

def hex_refused(hex: String, expected: SP.ProvisionError) -> Bool:
  refused_with(SP.install(anchor(), protected(), hex_bytes(SW.payload(hex))), expected)

def signed_too_long(signed: SP.Signed) -> Bool:
  match signed:
    case SP.Unsigned{SP.RecordTooLong{}}: True{}
    case _: False{}

# The first byte of the signed canary changed from version 4 to 2: a body the
# signature does not cover.
def replace_first(bytes: +List<U32>) -> +List<U32>:
  match bytes:
    case _ <> rest: 2 <> rest
    case []: []

def tampered() -> +List<U32>:
  replace_first(signed_canary())

def zeros(n: Nat, rest: +List<U32>) -> +List<U32>:
  match n:
    case 0n: rest
    case 1n+m: zeros(m, 0 <> rest)

# Another key, a missing signing context, an altered body, the body alone and
# files shorter than a signature are SignatureInvalid; a signed version 3 body
# is still refused by the body checks; an empty anchor verifies nothing; the
# size and byte range are checked before the signature.
def signature_faults() -> Bool:
  hex_refused(canary_other_key_hex(), SP.SignatureInvalid{}) &&
  hex_refused(canary_no_context_hex(), SP.SignatureInvalid{}) &&
  hex_refused(canary_v3_signed_hex(), SP.RecordVersion{}) &&
  refused_with(SP.install(anchor(), protected(), tampered()), SP.SignatureInvalid{}) &&
  hex_refused(canary_hex(), SP.SignatureInvalid{}) &&
  refused_with(SP.install(anchor(), protected(), []), SP.SignatureInvalid{}) &&
  refused_with(SP.install(anchor(), protected(), zeros(63n, [])), SP.SignatureInvalid{}) &&
  refused_with(SP.install(SP.no_anchor(), protected(), signed_canary()), SP.SignatureInvalid{}) &&
  refused_with(SP.install(anchor(), protected(), 256 <> zeros(63n, [])), SP.RecordRange{}) &&
  signed_too_long(SP.signed_body(signed_canary(), anchor(), 311n))

# --- Freshness -----------------------------------------------------------------------

def with_serial(+serial: U32) -> SP.Record:
  SP.Record{serial, TF.stamp(), OT.roles(), IT.directory(), IT.placements(), programs(), None{}}

def no_fault(found: Maybe<&2, SP.ProvisionError>) -> Bool:
  Bool.not(Maybe.is_some(&2, SP.ProvisionError, found))

# A record below the floor is RecordStale and one at or above it installs;
# raising the floor past the canary retires it; staleness is reported before
# any consistency fault; the U32 limits hold at both ends. These run on bodies
# (each signature verification costs about 40 s in the Genode lane's QEMU);
# `stale_stops` sends the signed stale record through `install` and the wire.
def freshness_faults() -> Bool:
  bytes_refused(SP.encode(with_serial(1)), SP.RecordStale{}) &&
  installed_canary(SP.install_body(floor(), SP.encode(with_serial(3)))) &&
  refused_with(SP.install_body(3, SP.encode(canary())), SP.RecordStale{}) &&
  installed_canary(SP.install_body(1, SP.encode(canary()))) &&
  fault_is(SP.fresh_fault(3, with_roles(C.NoRoles{})), SP.RecordStale{}) &&
  fault_is(SP.fresh_fault(2, with_roles(C.NoRoles{})), SP.RolesEmpty{}) &&
  no_fault(SP.fresh_fault(0, canary())) &&
  no_fault(SP.fresh_fault(4294967295, with_serial(4294967295))) &&
  fault_is(SP.fresh_fault(4294967295, with_serial(4294967294)), SP.RecordStale{}) &&
  installed_canary(SP.install_body(4294967295, SP.encode(with_serial(4294967295))))

# --- Wire ----------------------------------------------------------------------------

def fresh(+s: JO.Stages) -> SW.State:
  SW.unprovisioned(JO.stage_running(s), OT.authority(), anchor())

def provision_frame(mode: String, links: String, record: String) -> String:
  String.join(["LINUXSUP1", "PROVISION", mode, links, "1000", "1000", record], "\t")

def good() -> String:
  provision_frame("33152", "1", canary_signed_hex())

def provisioned_flow(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [good(), OTW.from_role("2", "112", OTW.revoke5()), OTW.from_role("1", "113", OTW.revoke5()),
      OTW.drain(), OTW.drain()]),
    OTW.line("1", "PROVISIONED", "0", "-") ++ OTW.line("2", "REVOKE_REFUSED", "0", "-") ++
    OTW.line("3", "REVOKE_APPLIED", "1", "-") ++ OTW.line("4", "DRAIN_STEP", "1", "S1") ++
    OTW.line("5", "DRAIN_COMPLETE", "1", "-"))

def control_first(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [OTW.from_role("1", "113", OTW.revoke5()), good()]),
    OTW.line("1", "ERROR", "1", "-") ++ OTW.line("2", "STOPPED", "1", "-"))

def drain_first(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [OTW.drain(), good()]),
    OTW.line("1", "ERROR", "1", "-") ++ OTW.line("2", "STOPPED", "1", "-"))

def refused_stops(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [provision_frame("33168", "1", canary_signed_hex()), good()]),
    OTW.line("1", "PROVISION_REFUSED", "1", "-") ++ OTW.line("2", "STOPPED", "1", "-"))

# A protected file holding the record body without a signature.
def unsigned_stops(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [provision_frame("33152", "1", canary_hex()), good()]),
    OTW.line("1", "PROVISION_REFUSED", "1", "-") ++ OTW.line("2", "STOPPED", "1", "-"))

def reprovision_stops(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [good(), good(), OTW.drain()]),
    OTW.line("1", "PROVISIONED", "0", "-") ++ OTW.line("2", "ERROR", "1", "-") ++ OTW.line("3", "STOPPED", "1", "-"))

def bad_hex_stops(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [provision_frame("33152", "1", "0g"), good()]),
    OTW.line("1", "ERROR", "1", "-") ++ OTW.line("2", "STOPPED", "1", "-"))

# A protected file holding a correctly signed record below the floor: the
# floor reaches `install` through the anchor the wire holds.
def stale_stops(+s: JO.Stages) -> Bool:
  String.eq(OTW.run(fresh(s), [provision_frame("33152", "1", canary_stale_signed_hex()), good()]),
    OTW.line("1", "PROVISION_REFUSED", "1", "-") ++ OTW.line("2", "STOPPED", "1", "-"))

def wire_refusals(+s: JO.Stages) -> Bool:
  control_first(s) && drain_first(s) && refused_stops(s) && unsigned_stops(s) && stale_stops(s) && reprovision_stops(s) &&
    bad_hex_stops(s)

def provision_checks(+s: JO.Stages) -> IO(Unit):
  do IO<Unit>:
    Test.check(canary_installs(), "SupervisorProvision canary record installs its role map and program digests over the canary issuer root")
    Test.check(config_faults(), "SupervisorProvision refuses unprotected configuration facts before decoding")
    Test.check(signature_faults(), "SupervisorProvision refuses records not signed by the pinned operator key over the signing context")
    Test.check(freshness_faults(), "SupervisorProvision refuses records whose serial is below the pinned floor before any consistency fault")
    Test.check(byte_faults(), "SupervisorProvision refuses oversized, out-of-range, misaligned and short records")
    Test.check(source_records(), "SupervisorProvision decodes the input manifest and version 7 service binding and rejects invalid records")
    Test.check(word_faults(), "SupervisorProvision refuses unknown kinds, zero serials or principals and short sections")
    Test.check(consistency(), "SupervisorProvision refuses invalid, empty or unbacked role maps, ambiguous placements and unpinned role programs")
    Test.check(adoption(s), "SupervisorProvision adopts only a record whose root is the retained issuer's root")
    Test.check(provisioned_flow(s), "SupervisorWire provisions first, then attributes revokes through the installed map")
    Test.check(wire_refusals(s), "SupervisorWire refuses unprovisioned frames, refused, unsigned or stale records and reprovisioning")
    IO.print("SupervisorProvision: 11 checks passed")

def main() -> IO(Unit):
  provision_checks(JO.owner_stages())
