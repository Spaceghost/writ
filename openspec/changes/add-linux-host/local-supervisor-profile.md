# Proposed local Linux supervisor profile

A local supervisor starts one reader for the existing public canary. The reader
is allowed to use the view only while its separately provisioned source-read
and destination-write approvals, exact descriptor and worker session remain
current. If either approval is revoked after the one Copy commits, later
observations must stop without replaying the Copy or discarding its committed
session, ledger, intent or provenance.

Josh selected a local operator/supervisor as the first design direction. This
file specifies a proposed development profile under
[LH-011–LH-017](specs/linux-host/spec.md), alongside the existing
[local owner ordering](live-owner-ordering.md). It does not install a trust
root, authenticate a principal, start a broker, implement a live authority
feed or qualify a Linux host. The current canary is still the fixed, separately
qualified public fixture, and the combined bridge remains unimplemented.

## Trust and ownership

The operator controls the supervisor's launch, configuration and protected
administrative channel. The exact mechanism that authenticates the operator,
protects configuration and recovers it after restart is an implementation and
acceptance requirement; a pathname, root UID or process owning a socket is not
by itself proof of that mechanism. The supervisor admits no protected work if it
cannot establish the selected trust boundary and exclusive ownership.

The operator or another explicitly authenticated local authority provisions
source-read and destination-write authority as separate roles in the issuer's
directory, together with the exact object-version placements. A person may
hold both roles only when both were deliberately provisioned; being the local
operator, owning the destination or launching a worker does not silently create
source consent. Issuance's existing authenticated submit/register/revoke
transitions decide the approved scope in Bend. No new audit approver, price,
settlement rule or authority veto is inferred from this profile.

The supervisor must authenticate the local service principal for a worker and
bind that principal to its precise launched process lifetime, session,
incarnation and profile. UID, PID, start time, pidfd and kernel peer facts are
local observations that may help bind a lifetime; none alone proves the original
human or a portable credential. `Reference.caller(1)` and its deterministic
internal token are synthetic canary data, not a provisioned local identity.
The actual authentication mechanism, session transport, protected channels and
lifetime correlation are not implemented by the current model.

## Proposed first bootstrap and updates

1. An operator explicitly launches a trusted supervisor with protected local
   configuration naming its local service principal, source and destination
   placements, separate source-read and destination-write roles, and its
   protected administration endpoint. The supervisor establishes exclusive
   instance ownership and verifies its configuration and administrative channel
   before admitting protected work. The authentication, authorization and
   configuration protection, channel provenance and non-transfer mechanisms
   still need a concrete implementation and acceptance evidence; launching with a UID or knowing an endpoint is not
   sufficient by itself.
2. Through authenticated administrative channels, the separately provisioned
   source and destination roles submit and revoke their respective approvals
   through the existing Issuance transitions. The supervisor attaches each
   `from` from the authenticated channel's provisioned role, never from an
   administrator-supplied principal field, and serializes transitions with its
   retained issuer state. A single operator may hold both roles only if
   independently provisioned for both, and two approvals must be accepted;
   launching the worker does not itself create either approval.

3. The supervisor launches and owns its reader, binds the precise observed
   process lifetime and session to the configured local service principal, and
   supplies the resulting correlation to the sole owner. Ordinary worker
   requests cannot assert or replace the principal, issuer, registry, clock or
   retained state. Native peer/lifetime checks and a request-correlated session
   receipt still have to be implemented and tested for that binding.
4. Once that binding is established, and before any protected worker input,
   registration derives `from` from the authenticated subject/service-session
   binding and uses a supervisor-owned fresh capability token from a
   cryptographically secure source, never from the requester, with exact scope
   checks. The token does not replace authenticated subject binding. An
   administrator acting for the subject requires an explicit authenticated
   delegation contract; either approval role alone does not supply one.
5. On a missing or unauthenticated channel, invalid configuration, ambiguous
   instance ownership, or uncertain restart, the supervisor leaves the profile
   incomplete and refuses protected effects. Restart must reconcile any prior
   commit and replay state as well as authority and clock continuity; fresh
   authorization alone is insufficient. Safe revocation and cleanup remain
   available according to their authenticated control paths.

This is an implementable sequence of responsibilities, not an assertion that
any current endpoint, trusted configuration store or authenticated channel
already exists. The channel mechanism, exclusivity and recovery design are
separate implementation and host-qualification work.

## Candidate administrative transport: source constraints

Consider a separate local `AF_UNIX` `SOCK_SEQPACKET` channel for each explicitly
provisioned authority role, with `SO_PASSPIDFD` enabled on the receiver before
it accepts messages, and `SO_PASSRIGHTS` set to 0 (Linux 6.16+) so a sender's
`SCM_RIGHTS` is refused at its `sendmsg` rather than installed in the receiver
(closing a sender-supplied descriptor can block indefinitely and would stall
revocation). Josh selected this restricted profile in
[board question 24](../../../docs/superpowers/records/questions/q24.html)
(`select-scm-pidfd`, recorded on the board; its answer files are kept out of
the tree, so the committed question page is the in-tree reference). It is a selected transport, not an implemented or
qualified authentication method: the Bend attribution
([`LocalChannel.bend`](../../../hosts/linux/monitor/LocalChannel.bend), Task 1)
and the bounded native receiver
([`supervisor_channel.c`](../../../contrib/native-hosts/linux/supervisor_channel.c), Task 2)
exist and are tested separately, and nothing connects them. Their
[evidence record](../../../verification/linux-supervisor-channel/README.md)
lists what remains unproven. The operator's protected bootstrap must
first bind each role to a trusted program and exact process lifetime; a public
path, inherited socket, UID, PID or received pidfd alone cannot create that
binding. Source- and destination-role submissions and revocations must attach
`Issuance.from` from the supervisor's retained mapping, never from a message.
Registration instead derives the subject from its authenticated worker session.
All of these actions still need the sole serialized state owner and the existing
Bend issuance transitions.

In upstream Linux v6.5, `SO_PASSPIDFD` and `SCM_PIDFD` were introduced by
[commit 5e2ff670](https://github.com/torvalds/linux/commit/5e2ff6704a275be009be8979af17c52361b79b89).
In that version the [UNIX send path](https://github.com/torvalds/linux/blob/v6.5/net/unix/af_unix.c)
captures a process reference when it queues a message, and the
[receive path](https://github.com/torvalds/linux/blob/v6.5/include/net/scm.h)
constructs the returned pidfd from that stored reference. A transferred socket
used by a different ordinary process is therefore distinguishable from the
original process at the message boundary, assuming the receiver checks the
pidfd against an independently retained, matching lifetime. A connection-time
`SO_PEERCRED` snapshot or an endpoint's possession alone does not establish
which process sent a later message. Queued data may outlive its sender: the
owner must specify how exit, revocation and effect admission are ordered; a
pidfd by itself does not serialize those events.

**This is not an unforgeable sender identity.** In the v6.5
[SCM credential handling](https://github.com/torvalds/linux/blob/v6.5/net/core/scm.c),
a sender with `CAP_SYS_ADMIN` in the user namespace owning its active PID
namespace can supply a different visible PID; the kernel replaces the same
stored PID reference from which it then creates `SCM_PIDFD`. UID/GID values
may also be supplied from the sender's real, effective or saved IDs, or more
broadly with the applicable `CAP_SETUID`/`CAP_SETGID` in its user namespace.
A candidate deployment must establish that unauthorized senders cannot obtain
those relevant capabilities, control the role process, or proxy its actions;
namespace creation, visibility, mappings, ptrace and other process-control
channels must be included in that argument. The kernel does not establish a
human's identity, the integrity of the configured role program, or what that
program approved. A process can execute a different image without changing its
process lifetime; close-on-exec handling and executable/control confinement
therefore require separate design and evidence.

The received descriptor number is not the retained descriptor number or a
portable identity. Linux 6.5 support for `SCM_PIDFD` alone does not justify
comparing `fstat` inode values: older anonymous-inode pidfds shared an inode.
Upstream [v6.9 pidfs](https://github.com/torvalds/linux/blob/v6.9/fs/pidfs.c)
changes the representation, and the [v6.18 pidfs implementation](https://github.com/torvalds/linux/blob/v6.18/fs/pidfs.c)
explains 64-bit inode comparison and its 32-bit generation issue; v6.9 uses a
different 32-bit allocation strategy.
A possible restricted 64-bit profile would retain both pidfds, verify their
actual pidfs provenance, compare the appropriate device/inode identity, and
fail closed if the required semantics cannot be established. The exact kernel,
architecture, backport behavior, lifetime and namespace semantics need review
and native acceptance; version numbers alone do not qualify a host. The
[pidfd API](https://man7.org/linux/man-pages/man2/pidfd_open.2.html) describes
exit polling and the precautions required when opening a child pidfd after
creation. A `clone`-created pidfd or a carefully protected child-reaping
protocol can prevent the initial numeric-PID reuse window, subject to its own
validation. Polling is not an atomic authorization-and-handoff operation.

A prospective receiver must use one bounded record per request, reject missing,
duplicate, malformed or negative pidfd control data, payload or ancillary
truncation (`MSG_TRUNC`/`MSG_CTRUNC`), unexpected control messages and all
identity, system-call or resource errors. It must close every installed
received descriptor on every path, including unexpected `SCM_RIGHTS`, and set
close-on-exec where applicable. `SCM_PIDFD` creation can itself fail; a control
message's presence is not sufficient. Authorization must not advance on an
incomplete receive, and cleanup and revocation remain available. Protected
configuration, trustworthy startup, namespace/capability isolation, message
provenance under descriptor transfer, exec and process control, FD lifetime,
clock, serialization and restart all remain unimplemented and require
adversarial testing for the exact combined profile. No such combined test or
privileged identity probe has run. One bounded, unprivileged
[owned-process channel test](../../../verification/linux-channel-identity/README.md)
observed on Linux 7.2.9 that `SCM_PIDFD` names the actual sender after an
endpoint transfer, names an exited and reaped sender for its queued message,
and that the receive rejections above fail closed; it does not test a
capable sender, exec, namespace isolation or any part of the combined profile.

## One state owner and one effect path

The combined profile needs one serialized owner of the issuer, current
Frontend and descriptor, Linux session/incarnation, canary phase, exact
immutable artifact, clock state and the retained committed Copy result. At
each admitted use it must rebuild `Issuance.reads`, `Issuance.writes` and
`Issuance.registry` from the same current issuer, subject, time and epoch;
`Frontend.checked_plan` must re-resolve the descriptor and paired plan. The
applicable original graph, integrity, provenance, operation, destination,
budget and confinement obligations remain independent requirements. A
successful Frontend check is not the complete host or publication gate.

The single existing `DataOS.commit_from_capability` path commits the exact
Copy. It is not repeated for every observation. The owner retains the exact
returned committed session, ledger, intent and original policy, including
through later denial, setup failure and recovery. A raw descriptor, a cached
registry, a diagnostic table row or a locally constructed record is not a new
commit or a release permit. An effect can be handed off only after the owner
retains its accepted state and orders that handoff against revocation. If the
old standalone `Mount.dispatch` remains reachable around the joint checks, the
combined profile is not admitted.

The current [`MountAuthority.descriptor`](../../../writfs/MountAuthority.bend)
uses the full DataOS commit and retains its exact historical Frontend input and
reference, but does not own a live registry or worker session. Those historical
values do not establish current authority. [`LinuxHost`](../../../hosts/linux/monitor/LinuxHost.bend)
retains synthetic launch credentials and an exact in-memory session result; its
diagnostic response is not a request-correlated native receipt.
[`HostPrimitives.issue`](../../../HostPrimitives.bend) is not a substitute for
current Frontend/registry checks. Neither worker input nor a caller-controlled
boolean can supply the missing current authority. The operator selection does
not change these facts.

## Synthetic Rendezvous owner slice

The Linux monitor model has a stricter, separately initialized Rendezvous
variant for testing one selected worker. A trusted in-process bootstrap gives
it an Issuance state, an undispatched Rendezvous selection, a Running
Negotiation session and fixed non-grant policy facts. It starts with an empty
host and Frontend; it rejects an imported dispatch. The owner opens a synthetic
session, performs the real Rendezvous dispatch against that session, and uses
`Rendezvous.provider_registry` to open and issue an input. It retains the
selection ID, selected grant ID and exact slot returned by `P.issue_result`.
A Barrier checks the actual session/incarnation, unique root lineage, current
selection and descriptor before the existing shared `P.admit_worker` effect.
The separate standalone model variant retains its old trusted snapshot input;
the R variant does not use that input. Worker frames cannot switch variants.
A trusted real host would still have to choose the correct profile and prevent
access to the standalone and native Mount paths; the model cannot infer from a
plan whether a deployment requires Rendezvous.

At every sampled request the variant rechecks the selected provider and the
retained Running Negotiation session. It rebuilds the reader's Transfer grants
for the reader subject from the retained issuer and sampled time, and separately
projects the selected provider's exact grant. The reader projection is
subject-wide: a different current, same-scope reader grant may satisfy it; the
model does not retain the original reader grant ID. `N.ready` and the reader
Transfer check do not revalidate trial evidence/sample expiration, a budget or
committed ledger. This slice does not perform original-graph verification or
commit a Copy.
Its non-grant policy records are frozen synthetic inputs. The
[supervisor owner](../../../hosts/linux/monitor/SupervisorOwner.bend) model now
serializes live issuer changes, approval submission and revocation, with
monitor frames: each step samples the clock first, attributes a channel
datagram to its sender role's principal, and passes a decoded revoke to the
same joint revoke, which stays available, with the drain, after containment.
A decoded source-read or destination-write approval is submitted through
Issuance's existing submit transitions as that principal; the record's issuer
field is only a claim those transitions check, and nothing is submitted on a
contained owner. A native
driver (`supervisor_owner.c`) now runs it in a private interpreter over the
receiver. Its role-index-to-principal map is installed from a protected
configuration record (`SupervisorProvision.bend`): the driver forwards the
file's `fstat` facts and bytes, and Bend accepts only a regular, singly linked
file owned by the supervisor's user and writable by no one else, holding a
consistent record whose issuer root equals the retained issuer's. That root
match is a consistency check, not authority: the canary root is public. Record
versions 4 through 7 are signed. The provisioning module pins the operator's
Ed25519 public key, and Bend verifies the trailing signature over a fixed
context and the body before parsing it (`lib/Ed25519.bend`), so a process
of the supervisor's user cannot install a record the operator key did not
sign. The signed body carries a serial, and the module also pins a floor:
a signed record whose serial is below it is refused (`RecordStale`). The
floor lives in the module rather than a state file, because a file the
supervisor's user could write would let the process that substitutes an old
record also lower the mark. A superseded record at or above the floor is
still accepted until the operator raises the floor, which means launching an
updated module; no high-water mark is kept between runs. The key in every
test is the RFC 8032 TEST 1 key, whose secret is published.
Through
the driver's API, workers are registered only as it launches them, after
provisioning, and role processes only as it launches them after Bend admits
their provisioned index (`SupervisorRoleLaunch.bend`); the receiver attributes
through that table. The record also pins each role's program by
SHA-256: the driver hashes a sealed copy of the named file and executes only
that copy, and Bend admits it only when the file is protected and the digest
is the pin. Rollback to a signed record at or above the floor, protecting and
rotating the pinned key and floor, and binding each worker lifetime and session to its principal
(LH-011) remain open. The issuer itself is still the synthetic canary with its
in-process approvals, the submitting role is not told a new approval's id, and
the clock samples are scripted. A deployment must serialize every relevant
authority/policy change or treat the owner as incomplete.
The native driver opens worker and role launch only after a `PROVISIONED`
reply with a clear containment flag and an empty effect list. A contradictory
success reply triggers fail-stop before either launch path opens.

Every accepted issuer revoke, including an unrelated one, immediately returns
a sticky whole-instance containment directive after retaining the updated
issuer. Clock fault, expiry, unknown current state or a direct R-mode revoke
also require containment. On a valid CONTROL containment reply, the native
driver refuses further worker launch, signals all registered worker pidfds,
and confirms their exit before acknowledging the reply. The optional
cgroup and all worker pidfds share one five-second wait budget after
signal dispatch. The driver retains the registrations for the drain and
keeps the provisioned administrative role
path available for cleanup. If a call loses its interpreter or receives
an invalid reply, the driver fails the call and independently attempts
one bounded shutdown of the registered workers. It does not replay the
failed policy exchange or acknowledge any stop effects from it.
A serialized caller using `writ_supervisor_wait_one` observes the
interpreter, registered worker and admitted role pidfds alongside channel
readiness.
Interpreter exit takes priority and enters fail-stop without consuming a
datagram or sampling the policy clock. Before containment, a worker or
admitted role exit takes priority over the timer and channel. The driver closes worker
intake and confirms native quiescence, then reports `SESSION_LOST` over
the private pipe. The existing Bend session-loss transition retains the
history and requires containment with an empty effect list. An admitted
role that exits remains bound for the interpreter's lifetime. Surviving
roles and a healthy interpreter stay available for cleanup.
A trusted drain can then retire recorded roots using
`HostPublication.revoke`, returning only each call's actual new `StopEffects`
and retaining the history. Every drain reply requires whole-instance worker
containment, including a first drain that reports incomplete cleanup. Only
`DRAIN_STEP` can carry new stops. An opt-in cgroup v2 mode places workers
into a dedicated subtree at clone time. During containment the native driver
signals that subtree, checks that it is empty, and retains the worker pidfds for drain. The
interpreter and administrative roles run outside it. The host must
establish exclusive membership and block migration out. It must also
correlate lifetimes with sessions and order protected effect handoffs.
Those host obligations remain open.

On the private supervisor pipe, a Barrier for worker 1 can retain an input
delivery for host 60, incarnation 1, slot 1 and generation 1. For example,
version 7 can bind service principal 201 to UID and GID 1001. The
supervisor sends the IDs it observed through the pidfd and the sealed
image digest in `INPUT_WORKER`. Bend checks the signed IDs and the
principal of the worker's retained session before arming delivery.
`WORKER` admits an exec without arming delivery. The supervisor submits
`DELIVER` with the worker, session and full input reference after startup
confirmation. Bend rechecks the current clock, worker lease, selected grant,
issue lineage, Frontend descriptor and transfer. The provisioning record
signs the input bundle's SHA-256 alongside its ordered list of
source object versions. Bend compares that list with the currently
authorized plan, preserving order and repetitions, and includes the signed
digest in the delivery reply. On success it consumes the retained delivery
before returning the exact effect. A retry returns no effect.
Containment discards pending delivery and leaves the recorded worker for drain.

`writ_supervisor_launch_input_worker` leaves one receive-only Unix packet
socket on descriptor 0. The input worker cannot create another task or pass
the endpoint. The supervisor owns the only sender and keeps it empty through
startup. `writ_supervisor_deliver_input` compares the broker's session and
reference with the activation receipt retained on the pidfd. It pins a file
of 1 to 4096 bytes with write, growth and shrink seals. After the exact Bend
effect it reads the bytes and compares their SHA-256 with the reply. It
checks liveness, the clock, and the pidfd's credentials and cgroup again
before sending one packet. The sender closes on delivery,
refusal, or containment. An uncertain handoff after consumption stops the
instance without retransmission. The operator must authenticate the
source-version-to-bundle mapping when signing the record. The production
broker still needs to supply authenticated live Barrier facts. The
privileged fixture uses test provisioning and synthetic issuer state.

A reconciliation effect includes the invocation, all eight words of the code
digest and the destination object version. Reconciliation still requires a
native consumer.

A root supervisor can configure a dedicated worker UID and GID through
`writ_supervisor_set_worker_identity` after configuring the group and
before launching workers. It supplies a separate root-owned runtime
directory with `writ_supervisor_set_worker_root`. It then pins one worker ELF
with
`writ_supervisor_set_worker_program`, using the SHA-256 from its trusted
configuration. The driver seals a bounded copy before comparing the hash.
The child executes that copy with `execveat`. A source file change after
pinning leaves the executable image intact. Dedicated activation requires a
version 5 or later record, which signs the worker image SHA-256. Version 4
provisions the administrative roles, and input handoff requires version 7.
The host owns the ELF interpreter and
libraries in that directory and the argument and environment policy. The
worker enters the cgroup at clone time. The trusted prelude creates private
network and IPC namespaces and enters a detached, nonrecursive mount of the
pinned runtime directory with `ro`, `nodev` and `nosuid`. The mount exposes
the directory's backing files and omits submounts.
The prelude clears supplementary groups and capabilities, enables
`no_new_privs`, re-arms the parent-death signal and checks the launch
thread's pidfd. It starts a new session and closes inherited descriptors
on exec. Before execution it checks `cgroup.procs` and `cgroup.threads`
on the supplied group and each ancestor in the same mount under the final
worker credentials, and exits if write denial cannot be confirmed.
The host sets finite `pids.max`, `memory.max`, `memory.swap.max` and
`cpu.max` in the worker cgroup. The task and memory limits and the CPU
quota and period must be positive. A zero swap limit disables worker
swap. The prelude verifies these controls and `cpu.max.burst` using the
worker's final credentials and requires read access and write denial
before reporting readiness. It resets inherited scheduling to
`SCHED_OTHER` and clears the realtime priority allowance. The host uses a
scheduler that applies cgroup CPU bandwidth limits to this policy.
The child also
requires Landlock ABI 9 with the pathname Unix socket right and signal
scope enabled. Each launch gets its own domain. Pathname sockets created
outside the domain are inaccessible, and the worker can send signals only
within its own domain or a nested domain. The supervisor still signals
workers through its retained pidfds. The prelude installs an x86-64
seccomp allowlist before reporting readiness. The filter covers the
loader and validated worker operations and denies unlisted syscalls.
The prelude transfers a seccomp listener over the private close-on-exec
socket, installs the syscall allowlist and parks its sealed-image
`execveat` as a notification. The supervisor checks the request against
the prepared child and the exact native exec arguments. It samples the
clock and sends `WORKER` over the private pipe with the measured digest
of the sealed image.
Bend checks the current joint owner, the exact running worker number and the
signed image pin. It returns the worker number, session and full input
reference from the retained running worker. The supervisor checks that the
receipt names the prepared worker. If the clock forces another admission,
every field must agree with the first receipt. The driver retains the receipt
with the worker's pidfd after startup confirmation. A missing or different
digest pin contains the instance and keeps drain available.
The supervisor continues the parked syscall only
after an admission within the native startup window and a matching
clock reading at handoff. It closes the listener immediately after
continuation. A later `execveat` from the worker or a descendant fails
with `ENOSYS`. An advanced or failed clock read goes
back to Bend while the child waits. The same five-second monotonic startup
deadline bounds each admission exchange and the child status waits. If
the policy pipe times out, the supervisor abandons the exchange, closes
worker intake and shuts down the tentative child and registered workers.
At handoff the driver checks the
interpreter, registered worker and admitted role pidfds. Observed worker
or role loss contains the instance and reports `SESSION_LOST` while the
child is still gated.
Observed interpreter loss enters fail-stop. Expiry or
a mismatched worker number requires containment with no effects. The driver
reaps the tentative child and preserves the interpreter for drain on a
valid containment reply. A refused prelude, failed exec, unconfirmed startup
or inconsistent policy reply instead enters fail-stop.
The dedicated path uses `PIDFD_GET_INFO` before asking Bend to admit
the parked exec and again before continuing it. It compares the kernel's
process and thread-group IDs with the notification PID, the real, effective,
saved and filesystem IDs with the configured worker IDs, and the cgroup ID
with the inode of the retained cgroup directory. The input handoff repeats
the credential and cgroup checks, including after Bend returns delivery
approval. Incomplete kernel observations and mismatches stop the instance.
The service binding names UID and GID in the supervisor's user namespace.
The production broker still needs to open the service's session and
feed authenticated launch and confinement facts to the Barrier.
[Linux pidfd UAPI](https://github.com/torvalds/linux/blob/v7.1/include/uapi/linux/pidfd.h).

The host must reserve the UID, preserve the resource limits and control
permissions after launch, and account for any other mounted view of the
hierarchy.
The host supplies and protects the runtime backing files. The read-only
worker mount leaves the host's access to those files intact. Session
binding and other I/O restrictions remain host responsibilities.
See the [kernel's cgroup delegation rules](https://docs.kernel.org/admin-guide/cgroup-v2.html#delegation-containment).

Terminal supervisor release also closes intake and confirms worker exit
and optional cgroup emptiness before disposing of the retained handles.
If confirmation fails, release returns an error and keeps the handles so
the caller can retry. The caller still handles role shutdown, child reaping
and interpreter transport disposal. Local release reports no policy effect.

For abrupt supervisor death, a systemd deployment runs the supervisor as
the main process of a service with `Delegate=yes` and
`KillMode=control-group`. Keep the dedicated worker cgroup below that
service's cgroup. The service manager owns cleanup of the whole subtree
when the main process dies, including descendants of already reaped
workers. The host still owns migration controls and restart reconciliation.
See [systemd's service termination options](https://www.freedesktop.org/software/systemd/man/latest/systemd.kill.html).

Joint-mode `LINUXMON1` replies redact ordinary details and all session tables;
FAILSTOP remains visible. The line does not carry stop identities, so a
line-only consumer cannot operate this variant. When the serialized
control loop uses `writ_supervisor_wait_one`, a CLOCK_BOOTTIME timer
supplies a sample on each whole boot-time second over the private pipe
even without a datagram.
Bend rechecks the selected provider, reader, and each running worker's
retained input lease with the same checks used for control. Each lease
must still resolve on its recorded session. The driver shuts down its
registered workers on the resulting containment directive. The lease
cutoff is exact at the sampled time. Detection and worker exit can lag
wall-clock expiry because sampling, scheduling, and shutdown take time.
Aligning the host clock with the issuer and guaranteeing whole-instance
progress remain open.

## Clock, denial and recovery

The owner samples a trusted monotone clock before handling untrusted requests,
including malformed requests and requests later denied by policy. It retains
the high-water mark separately from Issuance, Frontend, session and ledger
state. Thus observing time 150 can advance only the clock owner while an
expired policy request leaves those policy states unchanged. A subsequent
sample of 149, an unavailable clock, overflow or ambiguous continuity poisons
new grants, metadata or byte observations, input delivery, publication and
effect handoff. Revocation, retirement, quiescence and STOP remain available
for safe cleanup. Poisoning cannot recall an effect already handed to the host.

The Linux monitor model now retains a separate sampled watermark at its own
`dispatch` and `serve` entry points and rejects poisoned protected actions.
Both monitor variants are synthetic model behavior: neither samples a host
clock or gates the existing FUSE canary. The Rendezvous variant retains its
issuer and checks it at sampled uses; it does not establish an authenticated
live feed. Equal samples cannot detect a stale or frozen clock that does not
regress.

The existing Linux `CLOCK_MONOTONIC` use is for private-pipe deadlines; it is
not an Issuance time source. A monotone clock may restart at a lower origin on
reboot. The profile needs an independently justified continuity and
rollback-resistant recovery scheme for the watermark, issuer transitions,
committed ledger and invocation replay state. If those cannot be established,
the instance remains incomplete and cannot revive old grants or replay the
Copy. A new authorization does not eliminate the need to reconcile a possibly
committed earlier operation. This proposal does not assert durable storage,
crash atomicity or cleanup of an uncertain host.

## Evidence and staged implementation

[`LocalSupervisorTests.bend`](../../../LocalSupervisorTests.bend) constructs
synthetic separate source and destination authorities for the exact canary Copy
plan. It passes the exact issuer-projected Frontend change and context to the
existing canary authority helper, observes its DataOS commit, then revokes each
approval in turn. Fresh projections deny the same descriptor; both cached
commit-time projections still resolve. A retry with the returned committed
session and ledger is rejected with those two states unchanged, and the original
intent's provenance is inspected. The fixture is Free with zero charge; this
trace does not demonstrate nonzero-charge replay. These checks do not invoke
`Mount.dispatch`,
observe bytes, authenticate an operator or establish a serialized host owner.

Before enabling the combined profile, implement and independently review: the
protected administrator/worker channels; the current issuer and clock owner;
exact binding of issued session, descriptor owner, reader domain and native
lifetime; one common gated observation/effect consumer; revocation and
stop/quiescence ordering; and rollback-resistant recovery. Tests must include
source and destination revocation, stale projections, expired and regressing
clock samples, denied and malformed requests that advance the clock watermark,
transferred endpoints, prior committed Copy preservation, interrupted effect
handoff and uncertain restart. Native identity, confinement, mount and recovery
evidence must then be run for the exact combined profile under LH-010 and
[NM001–NM008](../../specs/native-host-canary-mounts/spec.md). Existing model or
historical public-canary tests do not substitute for those host results.
