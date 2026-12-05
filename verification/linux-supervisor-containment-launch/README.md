# Native supervisor worker launch after containment

A source approval is revoked while worker 1 is registered with the local
supervisor. Bend orders containment. The driver refuses to launch worker 2
and still drains worker 1 through its registered pidfd. A regressing clock
sample produces the same launch refusal and drain.

## Results

The base was `af29ded6ea4a4ae90d580755b396e795592a5a30` with the changes in
this commit applied. The native test ran on Linux 7.2.11-ogc4.1.fc44.x86_64
as an unprivileged user with no effective capabilities. It used Bend 2.0.39
and Clang 23.1.5. All 66 native supervisor checks passed. Rebuilding the
same test with the baseline `supervisor_owner.c` failed exactly
`revoked_owner_refuses_worker_launch` and
`clock_contained_owner_refuses_worker_launch`.

Both new checks require `EPERM`, an untouched output PID, unchanged worker
registrations and interpreter sequence, and a contained owner still able to
drain. The adjacent checks observe the registered worker exit after the
driver executes the Bend stop effect. The Bend role-launch test continues
to allow provisioned administrative role launch for cleanup.

The complete Bend suite passed all 3,289 assertions. Ordinary proof checks
and the Lean-built BendTT verdict passed. A verdict run selecting
`BENDTT=/bin/false` failed. Strict OpenSpec 1.16.0 validation passed all 50
items. The full native CPU corpus generated C successfully on Alienware.
I stopped the local Clang build during heavy paging. In a disposable
Fedora 44 guest limited to 24 GiB, Clang 22.1.8 compiled the same generated
C at `-O0`. The binary passed all 3,289 assertions with
`+RTS --threads 4 --gpu off`. Its complete output matched the Bend output
byte for byte. See [the Fedora CPU run](fedora-cpu.txt).

## Reproduce

Use the absolute path to Node as `NODE`, and set `OUT` and `TMPDIR` to
writable directories outside the checkout.

```sh
bend hosts/linux/monitor/SupervisorDriverModule.bend -o "$OUT/supervisor-driver.mjs"
make -C contrib/native-hosts/linux CC=clang OUT="$OUT" "$OUT/supervisor-owner-test"
"$OUT/supervisor-owner-test" "$NODE" "$PWD/contrib/native-hosts/runtime/supervisor-policy.mjs" \
  "$OUT/supervisor-driver.mjs" "$PWD/contrib/native-hosts/linux/supervisor-owner-fake.mjs"
```

The issuer, operator key and sampled times are synthetic. This run exercises
the driver's worker launch gate and registered-worker drain on Linux.
Synchronous whole-instance containment, session binding and protected-host
qualification remain open under LH-010 through LH-017.

## Worker exit deadline

Follow-up on `e822981`. The native driver gives each worker one
five-second monotonic exit wait. If `poll` is interrupted, it recomputes
the remaining time from the original start. It still requires the pidfd
to report exit. The stop caller handles expiry as a failed stop.

The test executable's link wrappers simulate poll and monotonic time
during two focused checks. All 68 native supervisor checks passed on the
recorded Linux host. In a build that reset the full timeout on retries,
exactly the two new cases failed. Outside those cases the wrappers call
the real system functions, including during the existing pidfd drain
tests. The Bend inputs for the recorded Fedora CPU run match this change.

Containment now uses the same five-second wait budget for the optional
cgroup and every worker pidfd. An individual drain stop keeps its own
budget. In a real revoke of an instance with two workers, the test clock
advances three seconds at the first pidfd poll. The second poll receives
two seconds, and both polls observe real exits. A variant that restores a
fresh wait for each worker failed this check. All 92 native checks passed
in the delegated cgroup service, including both subtree cleanup scenarios.

## Registered worker quiescence on CONTROL

A valid containment reply from the synthetic Bend owner now makes the
driver send SIGKILL through each retained worker pidfd and wait for exit
before reporting success. It retains the identities for the separate Bend
drain and for the caller to reap. In the revoke test, workers 1 and 7 both
exit while the two administrative roles and the unregistered test child
stay alive. In the incomplete case the first pidfd is invalid, and the
later worker still exits while the driver returns failure.

The flag must agree with the CONTROL outcome. Both malformed peers with
inconsistent flags fail without signaling a worker. The registered
worker tests cover the driver boundary. Worker descendants, session
binding, native effect handoff, and the interpreter-loss host procedure
remain outside this coverage.

All 72 native supervisor checks passed. A variant that visited only the
first registration failed exactly the multi-worker and incomplete-stop
checks. See [the captured cases](registered-worker-quiescence.txt).

## Registered worker shutdown on fail-stop

After an interpreter loss or a malformed reply, the driver independently
stops its registered workers as local cleanup. It attempts shutdown once,
bounds each exit wait, retains the registrations, and returns the
original failure. A second request cannot replay the failed exchange.
The interpreter-loss test runs two registered workers. Both exit before
the failed call returns. The two role processes and an unregistered
child survive.

The malformed peer checks cover the same native cleanup. They still
reject protocol effects and verify that only registered workers are
affected. This path covers failures observed by the driver. Detection
during silence, recovery of the issuer, and containment of worker
descendants remain open.

All 73 native supervisor checks passed. Disabling the emergency worker
shutdown failed seven checks, including interpreter loss and malformed
replies. See the [captured cases](fail-stop-workers.txt).

## Interpreter lifetime during an idle wait

The serialized wait polls the retained interpreter pidfd and the control
channel together. With the interpreter live, timeout leaves the clock and
request sequence unchanged, and an available datagram is processed once.
The idle-loss test terminates the interpreter through its pidfd while no
datagram is sent. The driver fails closed and the registered worker exits.
If the channel is also readable, the driver leaves its datagram queued
and takes no clock sample. Initialization without a live interpreter
leaves the supervisor disabled.

The entry point handles callers that use it in the control loop. Grant
expiry during silence, worker descendant containment, and recovery of
the policy owner remain open.

All 78 native supervisor checks passed. Ignoring the interpreter pidfd
failed the idle-loss and simultaneous-readiness checks. See
[the captured cases](idle-interpreter-lifetime.txt).

## Selected grant expiry during idle waits

The provisioned supervisor arms a periodic CLOCK_BOOTTIME timer when
the wait loop has registered workers. Each due timer consumes one
pending expiration count and sends a fresh sample by the private
`LINUXSUP1 TICK` operation. Bend rechecks joint authority and the shared
clock watermark. The operation carries neither a role nor a worker
payload. The native test exercises the real timer with scripted issuer
times. Sample 124 leaves the worker alive. Sample 125 expires the selected
grant and the worker exits before the wait call returns. Cleanup still
accounts for its registered pidfd.

The timer checks current joint authority in a driven control loop.
Precise enforcement of each worker lease deadline, scheduling latency,
and a real issuer clock epoch remain separate host work.

All 81 native supervisor checks and all 3,293 Bend core checks passed.
All 12 SupervisorWire checks passed in the focused native CPU build.
Ignoring the timer fd failed the two timer checks and their cleanup
check. See the [captured cases](idle-grant-expiry.txt).

## Running worker lease expiry

The joint owner re-resolves the input of each running worker on the
worker's retained session. If any resolution fails, the joint owner
requires containment. This check runs for both clock-only ticks and
ordinary control requests. An unconsumed issued slot and a worker
past Running do not enter this worker-lease check.

The synthetic input lease is live at 119 and expires at 120, five
seconds before the selected grant. An idle timer sample at 120 now
stops the worker and leaves its registration available for drain.
In the two-worker Bend fixture, the older lease expires at 120 while
the newest remains current through 122. Both stop effects are
retained for drain. A separate test observes the selected grant
expiring at 125 with no running workers. These results cover the
authorization cutoff at a sample. The native loop still samples
once per second and completes shutdown through pidfds.

All 81 native supervisor checks and all 3,296 Bend core checks passed.
A variant that inspected only the newest running worker failed the
older-worker expiry test. See the [captured cases](running-worker-lease-expiry.txt).

## Native clock boundary alignment

The timer uses absolute CLOCK_BOOTTIME time and repeats every second.
The test clock reads 100.875 seconds, so the first requested expiration
is 101 seconds with an interval of one second. The native source's
whole-second sample then matches that scheduling phase. Actual wakeup
and exit latency still depend on the control loop and the kernel.
A failed clock read or timer setup triggers fail-stop. The setup
failure test also checks that the attempted timer descriptor closes.

The alignment and error cases interpose the clock and timer setup
functions. The existing idle lease test continues to exercise the
real kernel timer.

All 84 native supervisor checks passed. Restoring relative one-second
arming failed exactly the alignment and clock-read-error checks.
See the [captured cases](native-clock-boundary.txt).

## Worker cgroup containment

The optional worker cgroup uses Linux `CLONE_INTO_CGROUP` to place a
worker at creation. Containment uses the retained group's
`cgroup.kill` and waits for its recursive `populated` flag to clear.
The supervisor retains the worker pidfds for drain and reaping. The
trusted host must supply an empty, dedicated group, prevent migration
out, and keep other processes outside. See the
[Linux cgroup v2 documentation](https://docs.kernel.org/admin-guide/cgroup-v2.html).

The owned-process test ran under a user systemd service with
`Delegate=yes` and `TasksMax=30`. It created one dedicated child group,
launched a worker that forked, and killed and reaped the registered
leader. The remaining descendant occupied the group on its own.
A real CONTROL revoke required containment. The descendant exited before
the call returned. The roles and unregistered child survived. Drain
still accounted for the registered leader. The driver rejected a normal
filesystem directory and refused to adopt a populated group.

Reproduce with the command above and append two absolute paths to
fresh, empty cgroups in a disposable delegated service. The first is
for the revoke case and the second is for the drain-first case. On
Linux 7.2.11-ogc4.1.fc44.x86_64, an early test that reused the group
after killing it observed a new child exit by SIGKILL. The final
run uses a fresh group per scenario and removes each after the test.
The drain-first case empties its group while Bend reports cleanup
incomplete. These cases demonstrate cleanup of members of the supplied
groups. Preventing migration and qualifying a protected host remain open.

All 91 native checks passed in the delegated service. A variant that
omitted the group signal failed three descendant and cleanup checks.
See the [captured cases](worker-cgroup.txt).

The Fedora workflow now invokes the same native suite through a delegated
user service. The runner creates fresh cgroups for both scenarios and
retains the output in `supervisor-owner.log`. A disposable Fedora 44 guest
verified all 92 checks as UID 1000, including the orphan cleanup and the
drain-first case. The guest used its own systemd 259.10 user manager.

Terminal release is also tested with a third fresh group. The test reaps
the registered worker, checks that its descendant remains and then calls
release without a policy message. Release confirms the subtree is empty
before closing its handles. A separate case supplies an invalid local
worker pidfd, verifies that release fails and keeps the handles, then
restores the pidfd and verifies real worker exit on retry. All 95 checks
passed in the delegated service. Omitting cgroup cleanup on release
failed the orphan cleanup case.

## First drain containment

A first drain can return `DRAIN_INCOMPLETE` with no new stop effects while
requiring whole-instance worker containment. The owned-process test sends
this drain before any revoke. Both registered workers exit via their
pidfds and further worker launch is refused. The administrative roles
and the unrelated child remain alive. The existing grouped case also
requires the worker's descendant to exit.

`DRAIN_COMPLETE` and `DRAIN_INCOMPLETE` carry no effects in Bend's wire
contract. A test peer sending `S1` with either outcome causes a protocol
failure and shuts down the registered worker via the native fail-stop path.
All 98 native cases passed in the delegated service. Compiling the same
tests against the previous driver reproduced exactly the three regressions.

## Supervisor service crash

The Fedora harness starts a separate delegated service with the supervisor
as its main process and the worker cgroup beneath the service's cgroup.
The supervisor launches a worker tree and reaps its leader. The observer
outside the service confirms that the worker cgroup remains populated,
sends SIGKILL only to the main process, and checks that the unit failed
with that signal and the worker cgroup is empty or gone. The service
manager performs cleanup with `KillMode=control-group`. The test uses
owned processes and exercises one abrupt shutdown under systemd.
The local suite passed all 100 driver checks and the service crash check.
Selecting `KillMode=process` reproduced a populated worker cgroup after
the same supervisor crash.

## Dedicated worker identity

A disposable root-owned service creates two empty sibling cgroups, then
runs `supervisor-owner-test --identity-owner NODE BRIDGE MODULE FAKE
WORKER_GROUP SIBLING_GROUP`. Use a guest where UID and GID 1001 are reserved
for the fixture and the sibling's `cgroup.procs` and `cgroup.threads`
are writable only by the service owner. The test deliberately places an
open writable cgroup descriptor in the supervisor's stdin slot during
launch. The worker checks it inherited no descriptors, verifies its real,
effective and saved IDs and empty groups and capabilities, and checks
for `no_new_privs` and a re-armed parent-death signal. The sibling denies
both write opens and remains empty. The usual Fedora CI suite uses the
unprivileged runner and exercises the original launch path.
The identity fixture passed in a disposable Fedora 44 guest. The native
GCC build and synthetic retirement-error suite passed in that guest.

Run `bash contrib/native-hosts/ci/check-supervisor-identity.sh OWNER_TEST
NODE BRIDGE MODULE FAKE` as guest root to reproduce the protected fixture
and both deliberately misconfigured cases. The harness creates and owns
the test subtrees. In each negative case the leaf is protected and one
different migration control on the common ancestor is writable by the
worker UID. The launch call reports `EACCES` and reaps the tentative child
before returning. This checks the supplied mount at launch time. Other mounted
views and later permission changes remain host responsibilities.

To include input handoff, compile
`bend hosts/linux/monitor/SupervisorInputDriverModule.bend -o "$TMPDIR/supervisor-input-driver.mjs"`
and pass that generated file as the final `INPUT_MODULE` argument. The module
stages a real Bend Barrier under the synthetic issuer. The worker receives
one sealed, read-only descriptor over its one-way socket only after native
activation and Bend's fresh handoff decision. The test writes and reads
8 MiB plus 17 bytes in chunks and checks every byte. Before handoff the
worker checks that the kernel refuses Unix, IPv4 and IPv6 socket creation,
Unix socketpair creation and descriptor receipt outside fd 0.
The version 7 test record signs the
ordered manifest, bundle digest, and local service principal and identity.
Separate cases cover a signed UID or principal that differs from the
observed identity or retained session, absence of a
Barrier, lease expiry, a clock change after the authorization reply, and
substitution of a different sealed bundle under the exact reference.
The migration case moves the real stopped worker to the sibling cgroup after
Bend authorizes delivery. The worker's pidfd still identifies it, and the
cgroup check stops it before a descriptor is sent.

The transform fixture writes a transformed copy to the private stdout
pipe. The supervisor collects it through the same wait loop used for
lifetime, timer and control events. The fixture compares the 8 MiB plus
17-byte result and digest, checks the read-only descriptor and file seals,
and verifies that the same result cannot be collected twice. With the budget
reduced by one byte, the supervisor discards the partial staging file and
returns `EFBIG`. Killing the worker after the first staged bytes exercises
lifetime-loss containment and confirms that it discards the partial file.
After closing stdout, the supervisor submits the sealed file's digest on
the private `SEAL_RESULT` command. Bend records it under the worker number
and host incarnation before the broker can collect the file. The fixture
uses synthetic authority and exercises artifact registration. Durable
publication is a separate open integration step.

The privileged fixture uses the Linux kernel's cgroup v2 delegation and
Landlock ABI 9. The harness creates its own launcher leaf within the delegated
service cgroup before enabling controllers. On Debian 13 with Linux
`6.18.54-0-lts`, the channel and supervisor tests ran, and the kernel
reported Landlock ABI 7. The dedicated launch refused with `EOPNOTSUPP`.
Debian 12 userspace with GCC 12, Node 18 and systemd 252 passed the channel
and supervisor tests and all 50 privileged checks on the Fedora host's
Linux `7.1.10-200.fc44.x86_64` kernel. The receiver and its test share the
Linux `SCM_PIDFD` value for builds with older libc headers.
With artifact registration enabled, both userspaces passed all 53 privileged
checks on that kernel, including collection of the large registered result.
The sealed descriptor handoff passed all 50 privileged checks in Fedora 44
and Debian 12 userspace on that kernel. The earlier socket creation probe
failed before delivery when rebuilt with the filter that allowed new sockets.

The same harness checks a missing executable (`ENOENT`), a child that
dies before its startup marker (`EIO`), and an injected timeout
(`ETIMEDOUT`). The caller gets an error, the supervisor enters fail-stop,
and no worker registration remains after the tentative child is reaped.
The normal unisolated launch keeps its asynchronous exit-status contract.
All six dedicated-launch cases passed in a fresh Fedora 44 guest. The
104 ordinary supervisor and service checks passed locally.

## Dedicated worker activation in Bend

A dedicated worker finishes the trusted prelude and waits for the native
supervisor before executing. The supervisor sends the worker number and a
fresh clock sample to Bend. The fixture checks current worker 1 at time
111, the same worker at its expiry at 120, and an unknown worker number.
Only the current worker executes. Both denials contain the group and
leave Bend available for cleanup. The expired-worker case also executes
the exact `S1` drain against the retained, exited pidfd. A contradictory
admission reply stops the interpreter and leaves the group empty.
The fixture verifies that the worker's first write happens only in the
admitted case. All nine dedicated launch cases passed in a Fedora 44 guest.

The session-loss and worker-activation framing checks use one dispatch
case per helper. The earlier combined session-loss check hit the Bend
native continuation arity limit in Fedora CI. Splitting the check retains
the same assertions and order. Native C generation passed for the full
suite, and all 20 wire checks produced byte-identical native and Bend
output.

The activation fixture also scripts a clock change after Bend's first
admission. A move from 111 to 112 requires a second admission before the
first worker write. A move from 111 to the expiry at 120, or an unavailable
second reading, leaves the receipt empty and preserves the `S1` drain.
The handoff checks a trusted clock sample immediately before releasing the
child. Bend owns the retained clock and authorization decision. All 12
dedicated launch cases passed in a fresh Fedora 44 guest.

## Admission exchange deadline

The prepared worker waits behind the execution gate while the test peer
holds a well-formed admission reply for 12 seconds. The driver gives the
policy pipe the remaining five-second startup budget. It returns
`ETIMEDOUT`, abandons the interpreter and reaps the tentative child. The
fixture checks the actual timeout passed to the pipe poll and the empty
first-write receipt. All 16 dedicated launch cases passed in a Fedora 44
guest. The prior driver armed a 15,000 ms pipe wait and failed the deadline
check. The current driver armed a 5,000 ms wait and passed.

The handoff also checks retained pidfds. The fixture kills a registered
process after Bend admits a prepared worker and before it can receive
permission to execute. With worker loss, the driver empties the cgroup,
reports `SESSION_LOST`, returns `ESTALE` and retains Bend for the exact
`S1` drain. With interpreter loss, it returns `EPIPE` and fails closed.
In both scenarios the worker's first-write receipt stays empty. All 14
dedicated launch cases passed in a fresh Fedora 44 guest.

## Administrative role lifetime loss

A role index remains bound while its owner lives. The wait loop observes
the admitted role's pidfd before containment, including when no workers
are registered and the clock timer is idle. With a live worker and a
queued datagram from the other role, the loss stops the worker first and
preserves the healthy interpreter and surviving role for drain. The
dedicated-launch fixture kills an admitted role after worker admission
and verifies that the waiting child never writes its execution receipt.
All 15 dedicated launch cases passed in a Fedora 44 guest. The previous
driver failed both native wait cases and the dedicated handoff case.

## Worker lifetime loss

The wait loop observes a reaped worker's retained pidfd. In the ungrouped
case it stops a second worker before consuming a queued control datagram.
In the grouped case the leader is already reaped, its orphan still
populates the group, and the wait empties the subtree. Both cases report
the loss to Bend without sampling the clock. The supervisor keeps the worker
registration and Bend's existing transition preserves the lineage, so the
healthy interpreter can return `DRAIN_STEP` with `S1`. A malformed peer with a clear
containment flag causes fail-stop after the native shutdown.
All 104 supervisor and service checks passed locally. The preceding native
driver failed exactly the three new lifetime-loss checks.

## Dedicated worker program pin

The supervisor takes an operator-supplied SHA-256 and seals a copy of the
worker ELF before comparing its bytes to the pin. The fixture rejects a
wrong digest, a symlink, a FIFO, and a launch before a pin is installed.
Once installed, the pin rejects replacement and the launch rejects a
pathname. The fixture overwrites the original ELF with non-executable
bytes and checks that the worker runs the sealed copy. A separate case
pins a non-ELF fixture and gets `ENOEXEC` from the confirmed launch path.
Bend checks the measured SHA-256 against the worker pin in the version 5
signed record before giving permission to exec. The privileged fixture
installs the correct local pin and exercises both a version 4 record with
no worker pin and a version 5 record with a different worker pin. In each
case the child's execution receipt stays empty, the cgroup clears, and
drain returns the exact worker stop. An unprivileged case changes the
worker pin after signing and verifies that provisioning fails.
The executable's loader, libraries and launch parameters remain under
trusted host configuration.
The launcher enters its private record directory and attaches a
pseudoterminal before the positive launch. The worker verifies that it runs
from `/`, has its own session and process group, and receives `ENXIO`
from `/dev/tty`. All 19 dedicated launch checks passed in a disposable
Fedora guest.
Removing the working-directory reset or the session creation separately
made the worker probe fail at the corresponding assertion.

## Dedicated worker task limit

The host supplies a finite positive `pids.max` on the worker cgroup. The
prelude verifies the value and checks that the worker UID cannot write the
control before asking Bend to admit the worker. The identity fixture
denies a missing control, the default unlimited value, and a control
owned by the worker. Each refusal precedes the first clock sample and
leaves the execution receipt empty.

With `pids.max=1`, the authorized image runs and the worker's single fork
attempt returns `EAGAIN`. The launcher confirms a matching event in the
worker cgroup's `pids.events`. The host configures and maintains the limit.
See the [kernel PID controller documentation](https://docs.kernel.org/admin-guide/cgroup-v2.html#pid).

## Dedicated worker network and IPC namespaces

The dedicated child creates private network and IPC namespaces before it
drops capabilities and reports readiness. The launcher opens a TCP
listener on loopback and creates a System V message queue that the worker
UID could ordinarily read. The executed probe cannot connect to the
listener or query the queue ID. Another launch drops `CAP_SYS_ADMIN`
before setup. The kernel refuses namespace creation and the supervisor
contains the launch without taking a clock sample or running the sealed
image. All 23 dedicated launch checks passed in a disposable Fedora
guest. Removing either namespace flag separately made the corresponding
loopback or queue check fail.

Shared files still require a filesystem confinement profile.
See [Linux network namespaces](https://man7.org/linux/man-pages/man7/network_namespaces.7.html)
and [Linux IPC namespaces](https://man7.org/linux/man-pages/man7/ipc_namespaces.7.html).

## Dedicated worker pathname Unix sockets

The worker enters a Landlock ABI 9 domain with
`LANDLOCK_ACCESS_FS_RESOLVE_UNIX` and no exceptions before it reports
readiness. The executed worker receives `EACCES` from connecting to a
launcher pathname Unix listener with mode 0666. A separate launch makes
the Landlock syscall unavailable with a fixture-only seccomp filter.
The supervisor returns the kernel error and retires the child before
sampling the clock, requesting admission or executing the sealed image.
All 24 dedicated launch checks passed in a disposable Fedora guest.
Skipping the Landlock restriction made the pathname socket probe fail.
See [Linux Landlock pathname Unix sockets](https://docs.kernel.org/userspace-api/landlock.html#pathname-unix-sockets-abi-9).

## Dedicated worker runtime root

The trusted launcher supplies a separate root-owned runtime directory.
The prelude enters a detached, nonrecursive mount with `nodev` and
`nosuid` and sets its working directory to the runtime root. It then
drops capabilities and closes inherited descriptors on exec. The host
prepares and protects the files inside the runtime directory.

The Fedora fixture stages the dynamic loader and libraries in a disposable
runtime tree. The authorized image writes its receipt through a path in
that tree and cannot open the same file by its launcher-side pathname.
It also finds no procfs inside the runtime and scans for inherited
descriptors. The launcher rejects its own root and a writable directory.
It denies a missing runtime root even after pinning an image, and fails
before admission when `CAP_SYS_CHROOT` is unavailable. The fixture also
overmounts a runtime directory in the launcher. The worker reads the
underlying runtime file and cannot see the file supplied by the bind
mount. All 26 dedicated launch checks passed in a disposable Fedora guest.
Skipping the root change failed the host-path probe. Cloning the mount
recursively failed the bind-mount probe.
See [Linux detached mounts](https://man7.org/linux/man-pages/man2/open_tree.2.html)
and [Linux pathname root changes](https://man7.org/linux/man-pages/man2/chroot.2.html).

## Read-only worker runtime mount

The detached runtime mount enables `MOUNT_ATTR_RDONLY` alongside
`nodev` and `nosuid`. The worker reads a file owned by its UID and gets
`EROFS` when it opens the same file for writing. Its absolute path in the
launcher remains outside the worker's view. The host still prepares and
protects the backing files.

The fixture now records execution through the cgroup PID event counter.
The executed image attempts a fork as its first operation. A one-task
limit denies the fork and records one event. The fixture checks for
exactly one event after each successful launch and zero after each
refused launch. A limit on the fixture's parent cgroup also covers the
cases where the child cgroup has a missing or unlimited task limit. All
26 dedicated launch checks passed in a disposable Fedora guest. Removing
`MOUNT_ATTR_RDONLY` made the write-open probe fail.
See [Linux mount attributes](https://man7.org/linux/man-pages/man2/mount_setattr.2.html)
and [the cgroup PID controller](https://docs.kernel.org/admin-guide/cgroup-v2.html#pid).

## Dedicated worker signal scope

Each dedicated launch installs `LANDLOCK_SCOPE_SIGNAL` in its existing
Landlock ruleset before reporting readiness. Workers can signal processes
within their own or a nested domain. The fixture creates an owned same-UID
process outside the worker's domain that ignores `SIGUSR1`. The worker
gets `EPERM` from both `kill` and `pidfd_send_signal`. The supervisor's
own pidfd-based containment and reaping still work. All 26 dedicated
launch checks passed in Fedora. Removing the signal scope made both
probes fail in separate runs.
See [Landlock IPC scoping](https://docs.kernel.org/userspace-api/landlock.html#ipc-scoping).

## Dedicated worker memory and swap limits

The launcher checks that the worker can read and cannot write a finite
positive `memory.max` and a finite `memory.swap.max` before Bend admission.
The host chooses the limits. The fixture refuses a missing memory
controller and independently tests unlimited and worker-writable values
for both memory controls.

A worker with a 16 MiB `memory.max` and zero swap touches pages in a bounded
32 MiB anonymous allocation. The kernel records a local cgroup OOM kill.
The supervisor observes the exited worker through its pidfd, contains the
instance and obtains the exact worker stop from Bend's drain. A separate
successful launch uses a finite nonzero swap limit. All 32 dedicated launch
checks passed in Fedora.
See the [Linux cgroup memory controller](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory).

## Dedicated worker CPU bandwidth

The prelude requires a finite positive quota and period from `cpu.max`.
The worker must be able to read both `cpu.max` and `cpu.max.burst` and
must lack permission to change them. The launcher resets the worker to
`SCHED_OTHER` and sets both realtime priority limits to zero. The host
selects the cgroup quota and a scheduler that applies it.

The Fedora fixture rejects a missing, unlimited, or worker-writable
`cpu.max` and a worker-writable burst control before admission. A
fixture-only syscall filter also confirms launch stops before admission
if the scheduler reset fails. In the successful case the launcher starts with `SCHED_BATCH`. The worker checks
the reset to `SCHED_OTHER` and gets `EPERM` when requesting realtime
scheduling. It runs for 50 ms of thread CPU time with a 5 ms quota per
20 ms period. The worker cgroup's `cpu.stat` recorded 10 throttled periods
in the verified run. All 38 dedicated launch checks passed in Fedora.
See the [Linux cgroup CPU controller](https://docs.kernel.org/admin-guide/cgroup-v2.html#cpu).

## Dedicated worker syscall allowlist

The trusted prelude installs seccomp on x86-64 before reporting readiness.
It denies unlisted syscalls, checks the syscall architecture, and rejects
the x32 table. The allowlist covers the validated loader and worker probe.
It limits resource queries and scheduling changes to the calling process,
restricts socket families, and allows ordinary clone flags without
namespace creation. The sealed launch uses `execveat`. The listener below
now limits this call to the trusted launch.

The executed worker gets `EPERM` from an unlisted priority query and from
`io_uring_setup`. A separate fixture disables the seccomp installation
syscall. Launch then stops before the clock sample, Bend admission, or
execution. All 39 dedicated launch checks passed in Fedora. Skipping the
filter made the priority-query probe fail. See [Linux seccomp filters](https://docs.kernel.org/userspace-api/seccomp_filter.html).

## Single dedicated worker exec

The trusted prelude transfers a seccomp notification listener to its
supervisor and closes its own copy. It installs the syscall allowlist and
parks the sealed-image `execveat`. The supervisor verifies the request's
process, syscall, descriptor, pathname pointer and flags. It continues
exactly that trusted request after Bend admission and a current clock
check, then closes the listener before waiting for exec confirmation.
The supervisor does not continue requests from running worker code.

The authorized worker probes both a descriptor and an absolute pathname
for the real runtime loader. Both later `execveat` calls return `ENOSYS`.
Separate fixtures force failure during listener creation and during the
subsequent allowlist installation. Both stop before admission. All 40
dedicated launch checks passed in Fedora.
See [Linux seccomp notification listeners](https://man7.org/linux/man-pages/man2/seccomp_unotify.2.html).
