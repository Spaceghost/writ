# Directory capacity and readback

A 32,768-entry folder manifest occupied 9,163,942 bytes. The Windows S3 client
published it in two signed parts, replaced it against its ETag and read it back
with the same SHA-256 after two losing publication attempts. The fixture ran on
loopback over verified TLS. [Native observations](native.txt)

| Execution on December 10, 2026 | Result |
| --- | --- |
| Windows x64 codec and filesystem binding under Wine 10 | Old and wide layouts round-tripped. A truncated 64-bit record count, an impossible name length and trailing bytes were rejected. Holding the baseline against replacement forced a bulk checkpoint to fail. The original index survived and the retry persisted every adoption. |
| Windows WinHTTP, BCrypt and signed HTTPS fixture under Wine | The winning ETag came from the multipart completion document. The fixture checked the signed conditions at completion. A stale replacement and a create-only upload both received 412. A fresh GET reproduced every byte of the winner. |
| Windows x64 private pipe and pinned Windows Node 22.23.4 under Wine | The packaged monitor protocol admitted 4,097 files and a deep tombstone in one listing. A case alias of the final file was denied at its original revision. |
| Bend 2.0.39 JavaScript and native CPU | All 29 namespace and 48 reconciliation checks matched. Tests include deep keys, parent and sibling transitions, terminal and pending transactions, and exact count and sequence replies across 2³². A separate JavaScript dispatch processed a 128,132-character folded key and rejected its duplicate. |
| Bazzite 44 on Btrfs and Debian 13.8 on ZFS | Each locally built Linux FUSE provider passed 81 checks. A write crossed offset 2³². The complete 4 GiB + 17-byte revision and its recovery copy passed independent checks on fresh reads. |
| Shared validation | The 3,338-check core transcript matched on JavaScript and native CPU. The native run reused the existing core suite executables. The Lean-built BendTT proof verdict, nine private-bridge checks and all 50 strict OpenSpec items passed. |

The directory probe accepts `--formats` for codec checks and `--namespace PACKAGE`
for the real private monitor. The Windows smoke suite also invokes
`--catalog-s3 ENDPOINT` on its own disposable HTTPS fixture after setting up
credentials and local TLS trust. The Linux suite accepts `--wide` on a fresh
mount. [Windows smoke](../../contrib/native-hosts/windows/directory-sync/Smoke.ps1) · [Linux smoke](../../contrib/native-hosts/linux/public-sync/Smoke.py)

The 64-bit catalog count was exercised with synthetic framing and monitor
state. The largest materialized catalog in this run contained 32,768 paths.
The complete Windows provider stopped at Wine's missing placeholder-visibility
API. Native NTFS and desktop execution of this revision, a released installer
and an actual AWS S3 or R2 transfer remain unverified. The public preview.3
has its own [release record](../directory-s3-preview/README.md).
