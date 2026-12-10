# Large-file read and write verification

A 4 GiB + 17-byte file crossed the 32-bit boundary through both mounted Linux
filesystems and the Windows S3 transport on 2026-12-10. The local providers
preserve the legacy framing for small files. Bend uses both length words, the
digest and the expected revision when admitting publication or readback.

| Execution | Observations |
| --- | --- |
| Bazzite 44, Btrfs, real FUSE mount | A write straddled byte 2³². A replacement save survived process termination. Listing a fresh mount fetched zero payload. Independent SHA-256 checks covered every byte of the fresh read and recovery copy. |
| Alpine Linux 3.25.0_rc1, musl, ZFS, real FUSE mount | The same native suite passed, including 260 open editor files and enumeration across directory replies. A small FUSE thread stack exposed a stack overflow during earlier testing. The copy and comparison buffers now live on the heap. |
| Alpine, disposable 48 MiB ext4 filesystem | A host file-size limit returned `EFBIG` while the mount remained available. A mounted writer received `ENOSPC` during recovery staging and again during version staging. At each failure its edit and the previous head survived, and temporary files were cleaned up. Freeing space allowed the same descriptor to publish with one recovery copy. |
| Windows x64 S3 binding under Wine 10, disposable HTTPS fixture | The production WinHTTP/SigV4 transport uploaded and downloaded 4,294,967,313 bytes in 513 upload parts. The fixture independently checked signatures, part order, ETags and the whole-object hash. The downloaded digest matched the input. The 8 MiB + 17 case exercised an embedded HTTP 200 error, abort and a competing create-only completion. |
| Windows x64 format probe under Wine | Old and wide public and directory frames round-tripped. S3's largest legal object and the first illegal byte exercised the part-size calculation. XML checks covered keep-alive whitespace, entity decoding and embedded errors. |
| Bend 2.0.39 | JavaScript and emitted native CPU code passed 42 public sync, 45 directory reconciliation, 24 namespace, 22 SHA-256, 70 mount and 8 mount-stream checks. The SHA-256 cases include an independently calculated high-word padding vector. The full 3,338-check core transcript matched byte for byte on JavaScript and native CPU. The native build ran the test driver in 14 groups to fit compiler memory. The pinned Lean-built BendTT verdict passed the proof driver. Strict OpenSpec validation passed all 50 items. |

The read and write providers trust the native binding to hash exact bytes from
retained handles. The Bend monitor owns the expected revision, full length and
digest comparisons, persistence acknowledgment and in-sync decision. The S3
client conditions both single PUT and multipart completion on object absence,
then conditions the catalog update on its observed ETag. [S3 multipart limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html) · [S3 completion semantics](https://docs.aws.amazon.com/AmazonS3/latest/API/API_CompleteMultipartUpload.html)

For Linux, run `Smoke.py --package PACKAGE --base NEW_ROOT --wide` with the
provider, generated policy and runtime in `PACKAGE`. The package acceptance
script includes the wide case. To exercise exhaustion, pass `--capacity`
instead and put `NEW_ROOT` directly under a dedicated small disposable mount.
The Windows directory smoke accepts `-Wide` for the same 4 GiB + 17 transfer.
The packaged directory probe accepts `--formats` for standalone codec checks.
[Linux smoke](../../contrib/native-hosts/linux/public-sync/Smoke.py) · [Windows S3 smoke](../../contrib/native-hosts/windows/directory-sync/Smoke.ps1)

Both Windows providers and the desktop cross-compiled for x64. PowerShell
parsed the three changed smoke scripts. Native NTFS/Cloud Files execution of
this revision and an actual AWS S3 or R2 account transfer are pending. The
previous desktop release has its own source-bound evidence. [Native output excerpts](native.txt) · [Previous release](../directory-s3-preview/README.md)
