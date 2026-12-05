# Linux public sync and desktop release traceability

Contract: [LPS requirements](../changes/add-linux-public-sync-release/specs/linux-public-sync-release/spec.md).

| Requirement | Implementation | Evidence |
| --- | --- | --- |
| LPS001 | Shared PublicSync Bend monitor; Linux public FUSE binding | [Fedora native parity pass](../../verification/linux-release/fedora-native-parity.txt); existing Windows evidence retained |
| LPS002 | Retained native callback guard, store lock and recovery files | Competing writer/rename, failure/retry and stale-base probes pass in the same native record |
| LPS003 | Per-user installer, portable payload and owned-mount cleanup | [Ubuntu](../../verification/linux-release/ubuntu-package-smoke.txt) and [the same package on Fedora](../../verification/linux-release/ubuntu-package-on-fedora-install.txt) pass; busy removal aborts and bytes remain |
| LPS004 | Combined desktop release workflow and pinned packaging | [Both-platform tag build and publication pass](https://github.com/Spaceghost/writ/actions/runs/43114127708); [anonymous asset/payload verification](../../verification/linux-release/release-downloads.json) passes |

The Linux provider uses bounded streams for hydration, saved snapshots and
post-persistence verification. The native smoke exercises an 8 MiB plus
17-byte binary replacement, checks its independent recovery copy and reads
the committed bytes from a fresh root. Bend cases cover offset, length,
and persistence ordering alongside the existing one-shot protocol. The
Windows public provider retains its existing 64 KiB file bound.
[Native smoke](../../contrib/native-hosts/linux/public-sync/Smoke.py) ·
[Monitor tests](../../writfs/PublicSyncTests.bend)

Interactive desktop editors, additional architectures/distros, power-loss and
protected-host qualification remain separate from the public preview.
