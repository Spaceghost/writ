# Native host canary mount traceability

Contract: [native-host-canary-mounts](../specs/native-host-canary-mounts/spec.md).
Implementation and scope: [native contribution](../../contrib/native-hosts/README.md).
Execution: [common and native records](../../contrib/native-hosts/VERIFICATION.md).

The profile is one immutable public fixture, one retained native reader lifetime
and read-only observation. The fixed local standing policy is not an external
issuer. This table separates executable checks from reviewed mechanics and
broader product gaps. Earlier failed native runs remain in the platform records.

| Requirement | Bend/source mapping | Named evidence and limits |
| --- | --- | --- |
| NM001 Shared Bend decisions | `MountAuthority.authorize`, `Mount.dispatch`; private generated-module calls in Node/QuickJS | `check_full_capability_commit_admits_reader`, retained receipt checks, 69 shared decision vectors; per-host execution records identify the actual runtime. Native source inventories identify ABI/resource/probe code; general machine-code Bend portability is not claimed. |
| NM002 Exact immutable public input | `Mount.initialize`, shared `Sha256.digest_hex`; Linux sealed memfd, Windows frozen buffer, Genode private ROM copy | `check_actual_sha_256_binds_init_bytes`, `check_different_payload_changes_seal`, `check_full_64_kib_payload_accepted`, `check_payload_byte_cap_enforced_before_hashing`, `check_init_cannot_replace_registered_bytes`; native exact-byte reads and Linux sealing probes. Independent original-path mutation is reviewed from retained-buffer ownership, not claimed as a universal source-version transaction. |
| NM003 Full commit before observation | `MountAuthority.descriptor` calls `DataOS.commit_from_capability` once; `Granted` retains the accepted result and the exact historical Frontend state/reference passed to that call | `check_complete_commit_and_origin_policy_retained`, `check_source_seal_matches_retained_intent`, `check_revoked_registry_refused_at_commit`, `duplicate admission denied and commit evidence retained`, `public destination and forged rejected commit refused`, `STOP is terminal and retains commit/frontend evidence`, and `local Copy commit retains exact nonfirst frontend descriptor and denies rejected inputs`. No fresh issuer, time feed or public-record authentication is inferred. |
| NM004 Native identity and metadata | `Mount.admitted`, `metadata_checked`, per-host process/session binding and fixed-name ABI handling | Model actor/stat/list/open denials; Linux real same-UID caller denials before/after warm lookup; Windows actual token/PID/lifetime and wrong-process probes; Genode stranger/forged-prefix sessions, exact names and foreign handles. PID recycling itself is not forced by the fixture; lifetime checking is reviewed. Windows retained read context is not fresh per-read PID authentication. |
| NM005 Bounded handles and revocation | `has_capacity`, `open_limit`, `find_handle`, `read_count`, `close`, `revoke`, `dispatch_budget` | Shared closed/foreign/root handles, range/EOF, counter limits and terminal phase tests; native retained-handle revocation and cleanup. Genode raw RPC/packet tests exercise malformed descriptors and the 32-handle limit. No claim of erased plaintext or unrestricted mappings is made. |
| NM006 Private canonical transport | `Mount.parse`; Node bounded input; native pipe readers; Genode `Policy::parse/command` | Nine real Node subprocess tests; Linux native malformed/sequence/timeout probes; Windows native fake-peer and bounded real-Bend probes; Genode in-process strict replies and poisoned runtime. The worker has no generic monitor-dispatch route. |
| NM007 Native presentation evidence | Windows WinFsp callbacks, Linux libfuse callbacks, Genode File_system RPC/packet streams and libc/VFS | Each platform's native record links actual reads and denials, pinned source and OS/base. Passing compilation or the common model alone is never counted as mounted support. [Native Genode run 43091571073](../../contrib/native-hosts/genode/VERIFICATION.md#current-complete-corpus-result-on-2026-11-11) at `7edf561` passes the complete 3072-core corpus, all 69 mount vectors and 24 allocator assertions, plus 56 filesystem-session and eight libc/VFS assertions. The historical Linux CI record covers its 782-check core. Windows mounted reads and revocation pass within an overall failed workflow; confinement is reported separately. |
| NM008 Scope confinement and cleanup claims | Per-host launch/resource inventory and fixed native probes; explicit refusal/teardown paths | Linux configured kernel controls, real interpreter/broker death and missing-control refusal; Windows separately recorded LPAC/WFP and ordinary-process controls, with byte-worker network/clipboard/COM evidence incomplete; Genode explicit supervisor routes and diagnostic-client limits. Windows' no-data diagnostic helper has a different profile and does not qualify the byte worker. Cleanup only removes resources owned by the fixture. Durable audit, production enrollment, arbitrary applications and broader host gates remain pending. |

## Evidence interpretation

Linux freezes the source in bounded chunks and initializes the monitor by
hashing the sealed descriptor. The streaming tests reject excessive sizes,
offset changes, short completion and admission before the final digest.
The Linux FUSE probe read every byte of an 8 MiB-plus-17-byte fixture and a
64 MiB fixture, checked a range straddling the 64 KiB boundary, and refused a
later read on the retained duplicate after revocation. The first 64 MiB
run reached the correct digest after the worker's startup wait expired.
The successful rerun used a 180-second initial wait for hashing and a
4,096-entry bound for the volatile host event queue. The older one-shot path keeps its
64 KiB bound and other hosts keep using it. The fixture is operator-designated
public data. The test does not qualify production protected input or native
writeback through the mount.
[Model checks](../../writfs/MountStreamingTests.bend) ·
[Linux binding](../../contrib/native-hosts/linux/writfs.c)

The [Windows network evidence record](../../verification/windows-network-evidence-20261111/README.md)
at `7fc0967` strengthens NM008 classification: initialization, nonblocking
setup, readiness inspection and status-query failures cannot count as observed
network denial. The version-2 report separates startup from endpoint results
and rejects inconsistent stage/error/mask claims. MSVC controls pass 739
synthetic assertions and four real ordinary-process loopback deliveries;
ordinary mount/revocation and 22 native transport assertions pass. The full
workflow remains **failed** because the actual strict worker still cannot
initialize Winsock/clipboard/COM. Its separate diagnostic does not qualify it.
No broader host task is completed by the stronger evidence checks.

Native Genode run 43091571073 on 2026-11-11 executes the complete **3072-check**
reviewed suite, all 69 mount vectors and both filesystem boots at `7edf561`.
Its [manifest](../../contrib/native-hosts/genode/evidence/ci-7edf561-success.json)
pins the exact source, native configuration and artifacts. The preceding
[failed run](../../contrib/native-hosts/genode/evidence/ci-09ed0bb-failure.json)
reached only 2679 core assertions at its 600-second deadline. Only the diagnostic
deadline changed to 1200 seconds; all acceptance and production resource limits
remain. These results refresh NM001/NM007 execution evidence without qualifying
the broader NM008 host obligations. The following smaller counts are historical.

The 69 pure vectors produce 70 PASS lines through `MountTests.main` because it
also verifies that its exported count matches the test list. After integrating
master `58cdbfa4c239de048467bd838e636fe2eab490c6`, the local JavaScript and
native CPU core runs separately produce 782 PASS lines and 41 HostBinding
vectors, with byte-identical outputs. Its six ordinary laws do not prove the
C/C++ bindings, native confinement, issuer or durable publication. The prior
638-core and 764-core native snapshots remain historical evidence for their
exact sources. Linux run 41776660115 and native Genode run 41776659987 provide
separate native CI evidence of the integrated 782-check core.

Windows run 41778041710 is retained as an overall failure despite passing
mounted-read and revocation checks. Its byte-worker network, clipboard and COM
probes remain incomplete. The separate no-data LPAC helper, with registry-read
capability and Win32k enabled, passes seven configured diagnostic probes both
with and without WFP; that result does not replace the byte worker's missing
qualification.

The separate [Windows 10 VM Node record](../../verification/windev-model-bridge-20261107/README.md)
adds execution of the 70 model and nine JavaScript bridge checks, plus the
2,809-check library suite. It does not add native mounting, native C transport,
LPAC, or host-confinement evidence.

The separate [Server 2025 VirtualBox native record](../../verification/windows-server2025-vbox-20261107/README.md)
at `efcfba8` reports 22 native C transport assertions and an ordinary mounted
read/revocation pass. Strict LPAC exits 1 with direct byte-worker channels
incomplete, despite mounted/revoked and separate no-data diagnostic passes.
It is not CI identity, independent failure-path cleanup, or host qualification.

The native canary contribution does not complete `add-portable-host-contract`,
`add-windows-host`, `add-linux-host`, `add-genode-host`,
`add-genode-capability-adoption`, the machine-code runtime proposals, or the
WritFS namespace/issuer/durable-publication changes. Their task lists retain
their independently established evidence and remaining gaps.

The [Linux handoff-order record](../../verification/linux-canary-handoff/README.md)
adds nonprivileged tests for the actual callback and supervisor lock sites
against NM003–NM006. It forces a paused modeled read decision through reply
attempt before REVOKE, checks the opposite order, cleanup and failure paths,
and tests owned policy-process loss separately at the private pipe. This is
not a mounted concurrency test or proof that a client consumed a reply. The
fixed worker's native overlap has not been observed. The follow-up
[reader-retirement record](../../verification/linux-reader-retirement/README.md)
addresses the previously identified shared reader PID/pidfd mutation at the
source and mocked-scheduling level. Its fail-stop and busy paths remain
unqualified as native teardown; blocked FUSE replies, unmount, join and
retirement, as well as mutex fairness, leave progress and cleanup unproven.
The [cleanup lock wait record](../../verification/linux-cleanup-lock-wait/README.md)
replaces the immediate busy check with a bounded two-second wait after a CI
diagnostic showed a FUSE RELEASE callback holding the lock for 1 ms at every
ordinary teardown; contention past the deadline keeps the busy path.
The [child retirement error record](../../verification/linux-child-retirement-errors/README.md)
adds synthetic signal, ownership, wait and close fault injection against the
production helper and checks failure propagation through cleanup. It does not
establish native process cleanup, bounded progress or mounted qualification.
