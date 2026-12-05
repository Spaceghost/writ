# Native Linux WritFS canary

For writable public desktop files and downloadable Linux packages, see the
[separate public sync preview](public-sync/README.md). This document covers the
protected-reader canary contribution.

Mount one frozen object as `data`, let its admitted worker read it, and refuse
another process using the same Unix account. Revoke the object and test both the
original descriptor and a duplicate. This contribution implements that real
Linux/FUSE boundary with the shared Bend policy. It is a **public-canary
bring-up profile**, not an installed protected-data service or an external grant
issuer. Native acceptance is recorded separately from compilation/model tests.

The [native execution record](verification/README.md) captures the passing
Linux VM run, exact sources, observed controls, and earlier failures.

## What runs

`writfs-linux` owns the FUSE connection, sealed memory file, child lifetimes,
native handle table and two private pipes to the generated Bend interpreter.
The interpreter executes the complete capability-to-commit gate at admission,
retains the committed state, and decides later observations through
[WRITFS1](../PROTOCOL.md). The C adapter does not recreate those decisions.

The only file is read-only `data`, containing 1–65536 bytes from an explicit
`--public-fixture`. The input is read once, copied into a memfd, sealed against
write/growth/shrink, and read back for Bend's SHA-256 initialization. Native
callbacks serve only that retained sealed descriptor. The original path is
never used during a read. This freezes the bytes collected by the broker; it
does not assert an atomic source-file version while another writer changes it.

This presentation can live alongside the existing
[Btrfs/ZFS staging backend](../../../writfs/README.md). It does not yet expose
an entire cloned dataset, invent a disk format, or implement the proposed
WritFS data/view/job namespace.

## The bounded native profile

| Boundary | Implemented behavior |
| --- | --- |
| Request identity | Kernel FUSE UID/GID/PID must match the broker's launched reader, retained pidfd, and full `/proc/PID/stat` start time. Only that lifetime maps to actor slot 1. Unknown callers map to slot 0. |
| Data and metadata | Data lookup, stat, listing, open and read call Bend. Fixed public mount-root structure is the only metadata available without admission. Directory/attribute caches have zero lifetime; file opens use direct I/O. |
| Native handles | At most 32 live handles. Bend handle numbers are monotone and are never reused. Every read rechecks the native lifetime and Bend state. Release uses the retained binding as resource cleanup, including after revocation. |
| Worker setup | Dedicated non-root UID/GID; empty supplementary groups and capabilities; private mount, network, IPC and UTS namespaces; chroot containing only the mounted view; `no_new_privs`; nondumpable process; resource limits and parent-death termination. |
| Effects | Landlock ABI 3 or newer with all filesystem rights through `TRUNCATE` handled, read-only access inside the chroot, and an x86_64-checked syscall allowlist. Network/socket creation, fork/exec, tracing, shared memory, `io_uring`, mapping, ioctl and descriptor transfer are denied. |
| Output and failure | Only private command/result pipes survive in the worker. Native result bytes are bounded, compared privately, and never dumped to the log. Policy framing errors/timeouts stop serving; no automatic interpreter restart or replay occurs. |

Both test children are forked **before** the source is loaded or Bend authority
is created. Otherwise the fork itself would deliver a copy of broker memory
before admission. Their environment bytes are cleared, standard streams and
all unlisted descriptors are closed, and the full worker profile is installed
before the first input request. The second child deliberately remains outside
that profile, under the same UID/GID, to exercise foreign-caller rejection and
same-user tracing denial. Foreign opens, stat and listing are repeated after the
admitted reader has populated the filesystem's lookup/attribute paths; the tests
require actual kernel-derived actor-0 denial events from Bend.

The worker runs a pinned native probe in the same executable, not an arbitrary
application. Its limits are 128 MiB address space, five CPU seconds, 16 FDs,
zero core/file-output/process-creation allowance, and a bounded command wait.
The trusted Node policy process has a 256 MiB JavaScript heap limit; requests
have 15-second deadlines. These are distinct bounds: the JavaScript heap limit
is not a whole-process RSS or kernel-memory limit.

Linux direct I/O bypasses the FUSE page cache and read-ahead; shared mmap is
disabled unless explicitly enabled. This adapter does not enable that option,
and its worker additionally cannot issue mmap. Revocation denies subsequent
mediated reads, including through a retained duplicate. It cannot erase bytes
already observed. See the [kernel FUSE I/O documentation](https://docs.kernel.org/filesystems/fuse/fuse-io.html).

## Build and exercise

The initial FUSE target is Linux x86_64 with libfuse 3.14+, glibc 2.30+
(for the monotonic cleanup lock), Node 22.23.4, and Bend 2.0.39. The
supervisor and its pipe transport also build and run on musl. Starting the
interpreter requires Linux `close_range` with `CLOSE_RANGE_CLOEXEC`. Native
Bend test executables use clang 19. Generated JavaScript and binaries stay
outside the checkout.

```sh
export BEND_NO_TELEMETRY=1
export WRIT_BUILD=/absolute/path/outside/writ
mkdir -p "$WRIT_BUILD"
bend writfs/Mount.bend -o "$WRIT_BUILD/mount.mjs"
make -C contrib/native-hosts/linux OUT="$WRIT_BUILD"
"$WRIT_BUILD/transport-probe" /absolute/path/to/node \
  "$PWD/contrib/native-hosts/runtime/node-policy.mjs" "$WRIT_BUILD/mount.mjs"
```

The transport probe checks that the interpreter reports missing executables
synchronously, inherits only its standard streams, and receives a fixed
environment. The native supervisor, its socket receiver and the transport
probe passed on Alpine/musl with Linux 6.18.54 alongside the glibc builds.
That run exercised owned processes and control sockets. Privileged worker
confinement is tested separately.

The Linux canary accepts a public fixture up to 64 MiB. It freezes the
file before streaming 64 KiB chunks from the sealed descriptor to Bend.
Until Bend verifies the declared length and retains the SHA-256 digest,
admission is closed. Native FUSE reads remain capped per request and every
read still passes the existing handle and revocation checks.

Use a disposable native Linux VM for the privileged launch tests. A container
without `/dev/fuse`, the necessary privileges, namespaces, Landlock or seccomp
must fail; there is no weaker fallback. Create a dedicated test user and an
operator-owned, empty work directory with traversable ancestors. The work
directory, interpreter files, binaries and ancestors are trusted configuration.
Do not point this experimental root launcher at paths maintained by an adversary.

Run as root, substituting that test account's numeric UID/GID:

```sh
"$WRIT_BUILD/writfs-linux" \
  --node /absolute/path/to/node \
  --bridge /absolute/path/to/writ/contrib/native-hosts/runtime/node-policy.mjs \
  --module "$WRIT_BUILD/mount.mjs" \
  --public-fixture /absolute/path/to/public-canary.bin \
  --work-dir /tmp/root-owned-writfs-test \
  --uid 12345 --gid 12345 --case revoke
```

`--case policy-exit` serializes supervisor-requested policy termination with
in-flight FUSE reply attempts, marks the host fatal, and checks that existing
and new reads fail. Because the fatal flag is set deliberately, this case does
not demonstrate pipe-detected loss or an unsolicited interpreter death. The
separate nonprivileged transport probe kills its own policy child after a valid
request and checks actual pipe poisoning and retry denial; it is not mounted
host acceptance evidence. `--require-landlock 4294967294` is an
intentional setup-refusal probe; no canary is loaded or admitted. `--case hold`
and its private `--ready-file` are only for the external broker-crash test.

The nonprivileged callback interleaving test compiles the actual callbacks with
mocked FUSE, policy and OS boundaries. It does not mount or probe process identity:

```sh
make -C contrib/native-hosts/linux OUT="$WRIT_BUILD" "$WRIT_BUILD/handoff-order-test"
timeout 35 "$WRIT_BUILD/handoff-order-test"
```

`crash-probe HOST NODE BRIDGE MODULE PUBLIC-FIXTURE WORK-DIR UID GID` starts the
real harness, pins its child lifetimes with pidfds, kills the broker after a
successful mounted read, checks worker/policy termination and `ENOTCONN`, and
unmounts only the newly created recorded fixture. Readiness is published
atomically. It does not signal processes identified by an ambiguous stale record.

The [native CI lane](../../../.github/workflows/writfs-linux-native.yml) runs
these tests on an Ubuntu VM, alongside shared Bend vectors, native transport
failure probes, both CPU core suites, and ordinary proof checks. It records the
actual kernel, library/runtime versions, source hashes and failed outcomes.

## Native source and trust inventory

| File | Responsibility |
| --- | --- |
| `writfs.c` | libfuse callbacks, sealed memfd ownership, native requester/lifetime mapping, serialized reader detachment, bounded event capture and canary orchestration |
| `policy_pipe.c`, `policy_pipe.h` | Private process/pipe setup, sanitized environment, canonical bounded replies, sequence checks, deadlines and teardown; `writ_policy_exchange` carries one raw LINUXSUP1 line with the same deadline and kill-on-failure |
| `worker.c`, `worker.h` | Trusted launch prelude and fixed native escape/read/revocation probes; these do not decide Writ authority |
| `worker_identity.h` | Shared child-only credential drop for the canary reader and the supervisor's dedicated worker identity. The host supplies the UID and GID and controls the worker's cgroup delegation. |
| `transport_probe.c` | Real C-to-Bend transport checks, owned policy-process loss and explicitly malformed test peers with no filesystem/data-serving route |
| `handoff-order-test.c` | Nonprivileged mocked scheduling and failure checks of the real callbacks and supervisor helpers; no native identity or mount claim |
| `channel-identity-test.c` | Unprivileged owned-process kernel test of `SCM_PIDFD` attribution across endpoint transfer and receive rejections ([record](../../../verification/linux-channel-identity/README.md)); no broker, mount or authority decision |
| `supervisor_channel.c`, `supervisor_channel.h`, `supervisor-channel-test.c` | Bounded `SOCK_SEQPACKET` receiver that classifies one record by per-message `SCM_PIDFD` pidfs identity against a supervisor-provisioned role table (observations for `LocalChannel.bend`), and its unprivileged owned-process test; translates kernel facts only, makes no authority decision and does not qualify a host; refuses sender `SCM_RIGHTS` via `SO_PASSRIGHTS=0` (Linux 6.16+); matching on the pidfs `dev` is reviewed-only (one device for all unprivileged pidfds) |
| `supervisor_owner.c`, `supervisor_owner.h`, `sha256.c`, `sha256.h`, `supervisor-owner-test.c`, `supervisor-owner-fake.mjs` | Supervisor driver for the Bend `SupervisorOwner`: forwards one received channel record's verdict number, role word and payload with one `CLOCK_BOOTTIME` sample over the private LINUXSUP1 pipe ([`SupervisorWire.bend`](../../../hosts/linux/monitor/SupervisorWire.bend), bridge [`runtime/supervisor-policy.mjs`](../runtime/supervisor-policy.mjs)), and applies accepted containment directives and exact drain stops through registered worker pidfds. An optional empty, dedicated cgroup v2 subtree is supplied by the trusted runtime before any worker is launched. The driver places workers with `CLONE_INTO_CGROUP`, retains its cgroup descriptors, and confirms `populated 0` after writing `cgroup.kill` during containment. The caller remains responsible for exclusive membership and denying migration out of that subtree. The driver retains the interpreter pidfd so `writ_supervisor_wait_one` can detect exit while the control channel is idle. On exit or a failed exchange the driver fails closed and attempts registered-worker shutdown. The `.mjs` is an explicitly malformed test peer with no policy. Provisioning: `writ_supervisor_provision` resolves one configuration file beneath a directory with `openat2` as `O_PATH` (no symlink, no escape), forwards its `fstat` facts and, for a regular file only, at most 4096 bytes read through a reopen, as LINUXSUP1 `PROVISION`, where Bend ([`SupervisorProvision.bend`](../../../hosts/linux/monitor/SupervisorProvision.bend)) decides. Through the API, workers are registered only by `writ_supervisor_launch_worker` after `PROVISIONED` (clone3 with `CLONE_PIDFD` with every signal blocked, then in the child default dispositions, parent-death `SIGKILL`, empty mask, descriptors 0 to 2 only, execve); the driver owns those pidfds until `writ_supervisor_release`. Control replies include `APPROVAL_ACCEPTED` and `APPROVAL_REFUSED` for approvals a role submits on the channel, decided in Bend ([`SupervisorApproval.bend`](../../../hosts/linux/monitor/SupervisorApproval.bend)); the driver parses no payload. Channel role processes are started only by `writ_supervisor_launch_role` after Bend replies `ROLE_ADMITTED` to LINUXSUP1 `ROLE` ([`SupervisorRoleLaunch.bend`](../../../hosts/linux/monitor/SupervisorRoleLaunch.bend)): the child gets the input as descriptor 0 and its channel end as descriptor 3 and nothing else beyond 1 and 2, a close-on-exec status pipe confirms `execve`, and its pidfs identity goes into the driver's own role table, which `writ_supervisor_serve_one` uses; a failure after admission is fail-stop. The program is resolved beneath a directory with `openat2` (no symlink), copied into a sealed memory file and hashed with SHA-256 (`sha256.c`, FIPS 180-4); `ROLE` carries its file facts and digest, Bend compares them with the record's pin, and the driver executes exactly that sealed copy with `execveat`. The record must carry an Ed25519 signature that Bend verifies under the operator key the provisioning module pins, and a signed serial no lower than the floor the module pins beside the key; the driver forwards the bytes, holds no key and keeps no serial. Its unprivileged owned-process test, which alone links libcrypto (building it needs the libcrypto headers and pkg-config file) to sign its SYNTHETIC records with the RFC 8032 TEST 1 secret key, runs against a module holding the synthetic canary issuer ([driver record](../../../verification/linux-supervisor-driver/README.md), [provisioning record](../../../verification/linux-supervisor-provision/README.md), [approval record](../../../verification/linux-supervisor-approvals/README.md), [role launch record](../../../verification/linux-supervisor-roles/README.md), [role program record](../../../verification/linux-supervisor-role-programs/README.md), [record signature record](../../../verification/linux-supervisor-record-signature/README.md), [record serial record](../../../verification/linux-supervisor-record-serial/README.md)); no real operator key, freshness above the pinned floor, installed issuer, clock alignment, mount or host qualification |
| `witness-store.c`, `runtime/publication-witness.mjs` | The native helper carries bounded bytes to the outbox CAS. The runner invokes the Bend witness authority and signs only its head response under the launcher-supplied key. |
| `publication-slot.c`, `runtime/publication-slot.mjs` | Private, create-once receiver slot. The binding asks Bend to reconcile the signed record, registered sink, expected key and delivery. The helper stores the canonical record and sealed artifact together, or copies the verified artifact to a trusted staging descriptor. |
| `runtime/publication-commit.mjs` | Live private binding from a trusted snapshot and sealed result to the outbox, witness and receiver. Bend decides whether a new record may be installed and when it can be delivered. |
| `runtime/publication-recovery.mjs` | Cold-start binding. It queries the pinned witness, invokes Bend recovery and resumes delivery from the persisted outbox without a live worker descriptor. |
| `publication-outbox.c`, `publication-outbox.h`, `publication-outbox-test.c` | Private durable single-slot storage for an opaque publication record and its sealed artifact. Compares the previous storage cookie under a directory lock, syncs the complete replacement before atomic rename, and syncs the directory before reporting success. Recovery can rebuild a non-executable sealed artifact against the digest supplied by the publication monitor. |
| `crash_probe.c`, `Makefile` | Native lifecycle probe and build glue |

The dedicated-identity path in `supervisor_owner.c` installs the x86-64
worker seccomp filter before requesting Bend admission. It applies to the
sealed program, its runtime, and descendant processes. See the
[dedicated launch evidence](../../../verification/linux-supervisor-containment-launch/README.md#dedicated-worker-syscall-allowlist).

The dedicated worker receives input on the preopened socket at fd 0. It
calls `recvmsg` with `MSG_CMSG_CLOEXEC` and accepts one native `int` of
value zero with one `SCM_RIGHTS` descriptor. The supervisor hashes the
sealed file in 64 KiB reads, then checks the new Bend decision and worker
lifetime before passing the descriptor. The worker reads the file from
offset zero and closes it when finished. The 4 KiB limit applies to
supervisor control records. The protected input file has its own descriptor
and its size is independent of the socket packet or hash buffer.

A transform worker can read an 8 MiB input and write a same-size result
to stdout. The transform launcher gives stdout a private pipe, and the
supervisor event loop drains bounded buffers into a non-executable memory
file with a caller-configured byte limit. The worker closes stdout and
stays alive while the supervisor seals the file. The private
`SEAL_RESULT` request checks the worker's current authority with Bend and
records the digest under the worker number and host incarnation. The
trusted broker receives a read-only descriptor, length, digest and artifact
key only after registration. Publication still requires the durable commit
path.

`writ_supervisor_publish_result` is the serialized handoff for that path.
It stages one chunk at a time and calls the trusted publication binding
only after Bend registers the sealed result. The binding borrows the
descriptor and receives the supervisor's exact worker/session activation.
It must obtain the current authority inputs and finish synchronously in
the same owner loop that handles revocation. A denial closes the file.
An uncertain outcome also contains the supervisor so it can reconcile
the outbox before accepting further work.

`writ_policy_start_publication` enables the interpreter's direct publication
path with an absolute operator-owned profile and a publication deadline in
milliseconds. Call `writ_supervisor_publish_to_owner` from the serialized
owner loop. Its `PUBLISH` request carries the existing worker activation,
clock sample and SHA-256. The sealed file travels as one `SCM_RIGHTS`
descriptor on a private socket. The slot helper consumes it directly after
authorization, and a refusal discards it. A committed reply stops the
completed trial's workers before the caller drains its roots. An uncertain
reply or timeout requires reconciliation before reuse.

The profile supplies `supervisorPublicationHandler` with the retained
reader authority, graph, ledger, witness and receiver registration. Its
clock callback samples the same clock as the supervisor during preparation.
The profile and generated policy are trusted bootstrap inputs.

The private outbox can store the complete record beside an 8 MiB artifact
in one file. Only the trusted publication monitor should supply its record
bytes and artifact digest. After an interrupted install, read the current
outbox to obtain a synced observation. The returned cookie identifies the
whole local file and its storage generation. The Bend publication record
codec now supplies a canonical format for those record bytes. The monitor
still needs to authenticate recovered records against an independent
authority witness. [Record codec](../../../PublicationRecordCodec.bend)

### Publication witness runner

The witness has its own private state directory and Ed25519 key. A trusted
launcher runs `publication-witness.mjs AUTHORITY_MODULE STORE_HELPER STORE_HEX OP`
with the directory open on fd 3 and the PKCS#8 DER key open on fd 4 for
`observe`. `STORE_HEX` is the configured 32-byte store identity in wire
order. The key must be an owner-only regular file. Standard input contains
one binary request per invocation.

| Operation | Input and effect |
| --- | --- |
| `initialize` | An administrator supplies the 48-byte starting head and creates the witness only against an absent store. |
| `advance` | The trusted commit caller supplies the canonical publication record after persisting its outbox. The witness derives and durably installs the successor of its exact current head. A retry of the record still at the current head succeeds. |
| `observe` | A 32-byte challenge yields the 112-byte signed response for the durable head. |

Exit 0 reports success, 2 reports a refused request, and 4 reports a storage
comparison conflict. Exit 1 requires re-observation and reconciliation.
Launchers must expose `initialize` only to the operator, restrict `advance`
to the authenticated commit path, and keep witness state and key outside
the publication outbox's rollback domain.

Build the Linux Makefile's `$(OUT)/writ-witness-store` target and generate
JavaScript modules from `PublicationWitnessAuthority.bend` and
`PublicationWitnessAuthorityTests.bend`. Run the integration harness with
those module paths and the store executable as its three arguments. Use
`TMPDIR` on the filesystem under test. [Runner](../runtime/publication-witness.mjs) ·
[Integration harness](../runtime/check-publication-witness.mjs)

### Private publication slot

The integration probe writes and reads back an 8 MiB plus 17-byte sealed file
without replacing a committed receiver slot when its acknowledgement is lost.
The launcher selects a private directory for each composite event key, keeps
it inaccessible to workers and recipients, and provides a trusted sink
registration. The current implementation gives the monitor a slot binding.
The Linux supervisor still needs to provision slots, drive the authenticated
witness exchange, and connect staging reads to authorized bucket access.

The helper receives the private directory on fd 3. `observe` writes the
artifact SHA-256 bytes followed by the canonical record. `install`, `copy`
and `recover` take that frame on standard input. Install takes a sealed
source on fd 4. Recover takes the private outbox directory on fd 4, checks the
same record and digest against one open snapshot, and rebuilds a sealed source
before creating the receiver slot. The 64 KiB frame limit applies to the
record. Artifact I/O uses 64 KiB chunks. Copy stages only bytes verified
against the admitted digest. Exit 0 reports success, 3 reports absence,
4 reports a comparison conflict, and 1 requires re-observation. These are
private effects authorized by Bend.

A trusted serialized monitor can call `commitPublication` with its live
snapshot, admission inputs and sealed worker result. If the provider and
reader differ, it also passes the authenticated reader session and descriptor
as `ReaderCaller`. Bend re-resolves that descriptor, checks its rights and
requires the exact same plan before the final capability commit. At bootstrap
the monitor provides
the pinned genesis head and an empty outbox. For a successor it provides the
previous acknowledged state. The helper's outbox-only `snapshot` operation
prefixes the observed record frame with the 32-byte storage cookie.
`replace` takes that cookie before the artifact digest and record, and
compares it atomically. The receiver still uses create-only effects. Writ
asks the witness to advance only after the outbox is durable, then checks
a fresh observation before resuming delivery. When an outcome is uncertain,
the monitor must reconcile it before admitting more work.

`resumePublication` needs a trusted fresh host and a pinned witness anchor
and observation transport. It verifies the stored record before resolving
a registered receiver slot. It obtains a new challenge response before the
receiver effect. A successful recovery returns the sender's acknowledged
state in memory. The durable receiver slot supports the same acknowledgement
after another restart. Absent or unconfirmed records cannot resume delivery,
and a refusal by itself grants no authority to start new work.

Build `$(OUT)/writ-publication-slot` and `$(OUT)/writ-witness-store`. Generate
`.mjs` modules from `PublicationReceiver.bend`, `PublicationRecovery.bend`,
`PublicationCommit.bend`, `PublicationWitnessAuthority.bend` and
`PublicationWitnessAuthorityTests.bend` with `bend FILE -o FILE.mjs`. Run
`python3 contrib/native-hosts/runtime/check-publication-slot.py` from the
repository root with the five absolute module paths in that order, then the
slot and witness executables. Set `TMPDIR` on the filesystem under test.
To exercise the retained supervisor owner through acknowledgement, generate
`SupervisorPublicationTests.bend` from `hosts/linux/monitor` as a sixth
module and pass its absolute path after the two executables. The optional
probe also checks the completed trial's drain. Pass the absolute path to
`supervisor-owner-test` as the final argument to exercise the native
descriptor relay with a separately owned writer. This uses synthetic
admission and reader authority, a real kernel pidfd and file seal, and
the same interpreter for seal, publication, and drain.
[Slot binding](../runtime/publication-slot.mjs) ·
[Commit binding](../runtime/publication-commit.mjs) ·
[Recovery binding](../runtime/publication-recovery.mjs) ·
[Probe](../runtime/check-publication-slot.py)

The native identity harness accepts a final optional absolute path to an
executable publication probe after its input driver module. The executable
receives the inherited artifact descriptor number as its only argument.
To test the live handoff, have it invoke `check-publication-slot.mjs` with
the same five modules and two executables, followed by that descriptor
number and, optionally, the supervisor test module. The identity harness
supplies the real confined worker output in place of the Python probe's
synthetic file. The commit uses synthetic
authority in both cases. [Identity harness](../ci/check-supervisor-identity.sh)

### Host events and profile limits

Host events record the observed kernel identity, actor match, operation, handle,
status and fixed reason code. They contain no raw filename or payload. Their
in-memory queue is bounded at 4,096 entries; exhaustion stops serving bytes.
**The journal is not durable** and broker crash can lose events. A denial under
a process context is evidence of that operation, not a finding of human intent.

The current profile does not qualify general applications, external grant
issuance, multi-user authorization, durable publication/recovery, persistent
audit, host-wide DLP, or hostile-administrator/kernel resistance. UID/PID values
are local observations, never portable credentials. Physical GPU execution and
other CPU architectures are unverified. The private publication helpers
and the unprivileged supervisor suites have Alpine/musl coverage. The
privileged worker and FUSE profiles still need Alpine execution evidence.

Primary interface references: [libfuse low-level API](https://libfuse.github.io/doxygen/structfuse__lowlevel__ops.html),
[Landlock](https://docs.kernel.org/userspace-api/landlock.html),
[seccomp filtering](https://docs.kernel.org/userspace-api/seccomp_filter.html),
and [`no_new_privs`](https://docs.kernel.org/userspace-api/no_new_privs.html).

## Handoff ordering and teardown limits

A single FUSE loop thread handles callbacks while the supervisor can issue
REVOKE. An instance mutex now orders each protected callback's policy decision
and FUSE reply **attempt** before the supervisor can commit REVOKE; intentional
policy termination uses the same ordering. It does not recall a reply already
submitted to the kernel or establish when a client observed it. The fixed probe
worker waits for the supervisor before its post-revocation reads; the historical
VM record did not demonstrate an actual overlapping authorized read and REVOKE.
The new mock schedules that overlap without mounting FUSE.

This mutex is held across the FUSE reply attempt. A stalled reply can delay
revocation, POSIX mutex fairness gives no bounded progress guarantee, and the
change does not qualify teardown, crash recovery or spontaneous interpreter
death.

During cleanup, if the FUSE thread exists, the supervisor waits at most two
seconds (`CLOCK_MONOTONIC`) to acquire the effect mutex. The kernel delivers
FUSE RELEASE/FLUSH after the reader's last `close()` has returned, so an
ordinary callback can still hold the mutex when cleanup begins. Once acquired,
the supervisor detaches the entire reader record under that mutex,
invalidates the shared record, then retires the detached copy without the lock.
If the mutex is still held at the deadline, cleanup marks the instance fatal
and incomplete, requests FUSE exit/unmount, checks join and retires the
original record only afterward. An in-flight callback that already passed the
fatal check may still obtain a later allowed policy decision and reply while
shutdown proceeds; no completed REVOKE is implied by this cleanup path.
Before waiting, cleanup sets a `closing` flag so no new callback maps to the
reader. The mutex is error-checking, so cleanup on a thread that already holds
it fails with `EDEADLK`. Unexpected lock or unlock errors, and failed join,
immediately fail-stop without claiming resource cleanup. The bounded wait uses
`pthread_mutex_clocklock` (glibc 2.30 or newer). See the
[cleanup lock wait record](../../../verification/linux-cleanup-lock-wait/README.md).

Join success establishes only that the loop thread no longer uses the host; it
does not establish that the loop succeeded. The dedicated supervisor sets
SIGCHLD to its default before forking workers and is their sole reaper. A
retirement checks pidfd child ownership before signaling and reports signal,
wait and descriptor-close failures. Missing or unverified pidfds cause no
numeric-PID signal or wait; a failed signal uses a nonblocking wait. Each
descriptor is closed at most once, including after EINTR. Partial startup
leaves the child record to the caller for cleanup. A reported failure leaves
cleanup incomplete, even if another resource was subsequently retired.
When the child is still alive, waitid's zero-info response confirms a child
but not its numeric PID. The pidfd/PID pairing relies on the supervisor's
original fork and protected pidfd acquisition and its unmodified record; an
arbitrarily corrupted record is not independently authenticated here.
This does not check all pipe-close errors in pre-child launch failure paths,
policy-process teardown, or all other supervisor resource releases. The
SIGCHLD failure path is source-reviewed, not fault-injected. Lock acquisition,
unmount, join and a successful-signal retirement wait may block, and fail-stop
does not prove that children, pipes or mounts were cleaned up. No new native mounted acceptance, crash
recovery or protected-host qualification is claimed for the changed source.
