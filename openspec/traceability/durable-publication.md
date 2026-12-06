# Durable publication traceability

The proposed [DP-001–008 contract](../changes/add-durable-publication/specs/durable-publication/spec.md)
is not qualified on a native host. The shared protocol in
`DurablePublication.bend` and complete logical record in
`PublicationRecord.bend` implement the model tranche below. Test names refer to
`DurablePublicationTests.bend`; store, witness and receiver inputs are synthetic.

| Requirement | Implemented model evidence | Native acceptance still needed |
| --- | --- | --- |
| DP-001 Durable before visibility | Preparation emits only conditional Persist; original host/session/ledger remain current; exact durable record plus witness admits one Deliver; missing witness and unknown outcome emit none | Authenticate and wire the bounded record codec and atomic outbox into the monitor, then verify crash behavior through delivery |
| DP-002 Current revisions | Existing live host/capability gate reused once; waiting and uncertain states block concurrent preparation; changed head on absence requires reconciliation | Global serialized CAS including every authority mutation, concurrent independent monitor attempts |
| DP-003 Commit/revocation order | Revoked registry rejected before preparation; post-commit retry uses stored result and never reauthorizes | Real revocation/store race; current protocol blocks head changes until authoritative reconciliation, which remains unimplemented |
| DP-004 Exact recovery | Record equality binds complete plan/output policy, label, backend, artifact/locator, sink identity/generation, next session/ledger, host replay projection and event/policy; substitutions rejected at confirmation, private receiver reconciliation and acknowledgement; cold restore requires an empty newer host incarnation | Authenticated reload with no caller-controlled record, artifact re-opening/sealing, actual cross-process recovery |
| DP-005 Receiver idempotency | First acceptance and exact duplicate distinguished; crash-window retry modeled; changed records rejected | Real receiver atomic compare-and-apply, authenticated receipts, crash after acceptance before acknowledgement |
| DP-006 Inherited policy | Full origin rules and audit influences retained and compared; stripped origins, changed labels or audit policy rejected | Inseparable payload/policy storage and protected copy/rename/reload |
| DP-007 Rollback resistance | Stale, missing, inconsistent or newer independent witness blocks local recovery; same revision/different digest refused; unknown cannot become fresh authorization | Independent current witness custody, authenticated hash chain, backup restoration, witness loss and compromise tests |
| DP-008 Unsupported sinks | Unsupported contract, wrong backend or unregistered receiver refused | Versioned, administrator-owned registration and verification of each real receiver contract |

The version 1 publication codec writes the complete typed record using
little-endian words and explicit variant tags. Its bounds are 64 KiB of
metadata, 512 entries per list, 32 levels of label policy and 48-bit natural
numbers. Artifact bytes remain in the outbox payload. The codec fixture
round-trips a record emitted by `DurablePublication.prepare`, checks that
re-encoding returns the same bytes, and uses the decoded record for
confirmation and cold restore. Mutations cover origin payments and approved
code, balances, spent receipts, host replay state, labels and audit policy.
The same codec checks passed with generated JavaScript and generated native C,
including the native suite on Alpine with Linux 6.18.54.
[Codec](../../PublicationRecordCodec.bend) · [Tests](../../PublicationRecordCodecTests.bend)

A cross-process integration probe prepared a synthetic publication with the
actual SHA-256 of an 8 MiB-plus-17-byte artifact. Generated Bend JavaScript
encoded the prepared record, the native Linux outbox stored and reopened
the bytes and restored the matching sealed artifact, and Bend confirmed and
cold-restored the decoded record with a fixture witness. The fixture stops
before external publishing.

The Linux outbox implements the private file operations for DP-001, DP-002,
DP-004 and DP-006. Its fixture writes an opaque record and **8 MiB plus 17 bytes** of
sealed payload to one file. It kills an owned process before and after
rename, injects file and directory sync failures, and races two independent
processes using the same prior cookie. A concurrent loser receives a
comparison failure. An ambiguous sync requires a fresh synced observation.
The recovery fixture verifies that the recorded digest governs which bytes
can be copied into a new sealed artifact, including corruption after open.
[Implementation](../../contrib/native-hosts/linux/publication-outbox.c)

The fixture passed on Btrfs with Debian 12 userspace and Linux 7.1.10, and
on ZFS with Alpine userspace and Linux 6.18.54. It also passed under
AddressSanitizer and UndefinedBehaviorSanitizer on the Btrfs host.
Build the Linux Makefile's `$(OUT)/publication-outbox-test` target and
run it with `TMPDIR` on the filesystem under test.

The fixture uses opaque record bytes and native process loss. It covers
neither a power cut nor authentication of a Bend publication record.
The file layer's cookie supports local comparison and includes both
record and artifact bytes. Authority still depends on connecting the codec to the monitor,
authenticating the independent witness, serializing every authority
mutation, and verifying the receiver contract. No task box is promoted by the file-layer evidence.

The witness adapter verifies the Ed25519 signature over a fresh challenge,
the pinned store and the exact current head. It consumes the pending
challenge on acceptance or failure. Its stored-record path computes
SHA-256 over the same bytes it decodes, then hands the record and witness
to the existing confirmation or cold-restore checks. Tests refuse a
different challenge, a different store, malformed frames and a substituted
replay record. The native tests passed on Linux including Alpine on 6.18.54.
The Linux witness runner now uses a persistent head and an Ed25519 key
supplied by its launcher. Its process tests on Btrfs and on Alpine with
ZFS covered explicit bootstrap, restart, fresh signed observations, one
winner across competing advances, exact retry, stale-parent refusal and
corrupted head refusal. A separate large-artifact probe persisted a matching
8 MiB-plus-17-byte outbox and head, then confirmed and restored the record
in Bend using a fresh response. The probes run both stores on the test
machine. Production still needs independent custody, an authenticated
commit transport, and end-to-end authority serialization.
[Verifier](../../PublicationWitness.bend) · [Witness authority](../../PublicationWitnessAuthority.bend) · [Process tests](../../contrib/native-hosts/runtime/check-publication-witness.mjs)

The private Linux slot binds its create-only effect to the complete witnessed
record, the registered sink and the expected event key in Bend. The process
probe stored an 8 MiB-plus-17-byte artifact, discarded the receipt, reopened
the slot, recovered the Bend sender, and retried. The original slot inode
survived. A fresh witnessed read staged the original bytes and verified the
length and SHA-256. A stale witness reply, a changed record, a different
slot key or sink, and damaged artifact bytes were refused. The probe
passed on Btrfs and Alpine/ZFS. The backing outbox suite separately injects
process loss around rename and synchronization. The probe uses one private
slot and the current witness head. Production still needs slot routing,
monitor lifecycle integration, and authorized reads of older bucket versions.
[Receiver checks](../../PublicationReceiver.bend) · [Integration probe](../../contrib/native-hosts/runtime/check-publication-slot.mjs)

Cold recovery now resumes the receiver effect from the persisted outbox.
The probe closes the original sealed artifact descriptor and opens the
outbox and receiver directories again. Bend restores durable state from
the current witness and issues the existing retry effect. The helper
rechecks the admitted record bytes and digest against a pinned outbox
snapshot, reseals the artifact and creates the receiver slot. The
8 MiB-plus-17-byte artifact survives retry and read-back on Btrfs and
Alpine/ZFS. A disk record swapped after witness verification leaves
the receiver empty. The writer now durably stages a successor separately
from the last witnessed file. On restart, Bend authenticates both
observations against one signed head. A matching candidate is promoted
by comparing both storage cookies. If only the previous current file
matches, recovery can acknowledge that file and keeps the candidate for
reconciliation. The probe interrupts before and after witness advance
and checks exact read-back and an empty receiver before authorization.
The probe still supplies the
fresh host state, the slot registration and the same-machine witness.
[Recovery checks](../../PublicationRecovery.bend) ·
[Recovery binding](../../contrib/native-hosts/runtime/publication-recovery.mjs)

The live private binding now checks a signed current head before running
Bend preparation. A populated outbox must match the previous acknowledged
record. Its cookie guards replacement. The large-file probe checked that
the outbox was durable and the receiver still empty before witness advance,
then read back all 8 MiB plus 17 bytes after acknowledgement. A wrong host
revision left the outbox empty, a stale cookie lost the compare, and a
second use of the genesis state was refused. The probe uses synthetic
authority and tests the first authorized publication plus native CAS
replacement. A second authorized publication, supervisor integration,
and deployed independent witness transport still require evidence.
[Commit checks](../../PublicationCommit.bend) ·
[Live binding](../../contrib/native-hosts/runtime/publication-commit.mjs)

The Linux supervisor's synchronous publication handoff borrows the exact
sealed result only after registration in Bend. A confined worker in the
identity fixture transforms 8 MiB plus 17 bytes. The publication callback
passes that descriptor to the private commit probe, which verifies the
complete write and read-back. Separate callback cases verify denial closes
the descriptor without containment and uncertainty closes it and stops the
supervisor. Those cases passed on Fedora 44 and Debian 12 userspace with the
same Linux 7.1.10 kernel. The publication probe required additional room
for nested Node processes in the Debian test service. The fixture uses a
synthetic authority snapshot for the commit probe and a same-machine witness. A deployed monitor must supply its own
live session, ledger and authority inputs and run publication and revocation
through the same serialized owner. The probe does not exercise that
deployment or a revocation interleaving at the durable commit point.
The supervisor and control-socket suites now build and pass on Alpine/musl
with Linux 6.18.54. The common interpreter launch uses Linux close-on-exec
descriptor isolation and reports exec failures through a private status
pipe. The Alpine transport probe verified both properties. The separate
publication helpers already have Alpine execution coverage. Privileged
worker publication on Alpine still needs an integrated run.
[Handoff ABI](../../contrib/native-hosts/linux/supervisor_owner.h) ·
[Native identity harness](../../contrib/native-hosts/ci/check-supervisor-identity.sh)

The private commit binding can accept an independently authenticated reader
descriptor for output from a dispatched provider. Preparation still checks
the worker's seal, lease and plan, then resolves the reader's descriptor
under the current identity table. Both descriptors must name the same
plan. The separate-provider model verifies a valid preparation, rejection
when the provider presents the reader's descriptor or an execute-only
descriptor, and refusal after either side is revoked. The large-artifact
process probe exercises the explicit reader entry point.
[Caller cases](../../PublicationCallerTests.bend) ·
[Preparation](../../HostPublication.bend)

The typed Linux owner entry point takes a fresh clock sample and checks the
borrowed result against the active worker and retained seal. It projects
current dispatch approvals, reader grants and the reader registry from the
retained joint owner and uses them with the protected ledger and graph to
stage the durable record. The owner fixture exercises a separately bound
reader, a signed head, seal and session mismatches, reader revocation after
sealing, and clock regression and expiry. The synchronous runtime binding
now carries this owner's preparation through the native outbox, witness
and receiver. Acknowledgement installs only the prospective host state
from the matching preparation and retires the completed joint trial for
drain. The process probe verifies the read-back digest of the same 8 MiB
plus 17 byte sealed result, a denied reader with an empty outbox, and
rejection of a pending state or substituted head at installation.
The publication-enabled supervisor now connects the borrowed descriptor
to the same serialized interpreter through a private socket. The process
probe starts an owned writer, checks its pidfd and cgroup identity
through native staging, and reads the resulting acknowledged artifact
back byte for byte. An interrupted witness advance stops the worker and
leaves the receiver empty while the outbox retains the sealed result.
The probe uses synthetic admission and reader
authority. Deployment still needs an installed reader profile and
authenticated witness outside the local rollback domain.
[Owner entry point](../../hosts/linux/monitor/SupervisorPublication.bend) ·
[Owner cases](../../hosts/linux/monitor/SupervisorPublicationTests.bend) ·
[Runtime binding](../../contrib/native-hosts/runtime/publication-commit.mjs)

Five ordinary laws cover the actual resolve/prepare/retry/restore entry points:
`durable_unknown_emits_nothing`, `durable_unknown_preserves_current`,
`durable_uncertain_blocks_preparation`, and
`durable_unconfirmed_cannot_retry`, and `durable_unknown_cannot_restore`.
They establish pure transition properties,
not storage or endpoint enforcement.

The existing `HostPublication.publish` remains a compatibility API for the
earlier pure host model. A future protected binding must import only the
durable entry points and must have a structural boundary check excluding the
legacy Publish/Reconcile effects. No protected native binding exists here.
The combined implementation/native tasks remain unchecked.

Delivery envelopes intentionally omit ledger, audit and replay history.
`reconcile_receiver` operates on private monitor storage; no external wire
protocol for full records is implied. Audit idempotency is keyed by host,
store epoch and sequence. Review found missing cold-recovery replay metadata,
an omitted artifact locator, ambiguous event numbering and an overly broad
delivery payload; the record projection, restore transition, composite key
and narrow Delivery type address those findings.
