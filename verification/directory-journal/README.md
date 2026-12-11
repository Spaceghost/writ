# Parallel S3 directory commits

Eight independent clients opened the same checkpoint and created 64 files in
one directory. The HTTPS fixture held each round of eight revision requests
until all eight had arrived. The checkpoint ETag stayed the same through all
64 commits. A client then checkpointed the directory. Another opened the new
generation, found all 64 files and needed zero earlier journal entries.

| Operation | Observed result |
| --- | --- |
| Two clients edit `dir/a` and `dir/b`, then create `dir/c` and `dir/d` | Four immutable revision PUTs totaling 900 bytes, four conditional HEADs, zero checkpoint or page PUTs |
| Two clients claim the same next revision, including case variants of a new name | One success and one HTTP 412 for each pair |
| A child commits before a stale writer seals its parent for deletion | The checkpoint retains the directory and child |
| A child PUT reaches storage after its parent was removed | Its generation check returns 412 and the fresh directory has no orphan |
| A client stops after sealing a checkpoint | A second client reopens it with the acknowledged revisions and tombstones |

The four short test paths each produced a 225-byte metadata record. File bodies
transfer separately. The signed probe uses a private database, cache, S3
connection and Bend namespace monitor per client. It also checks migration from
flat and paged manifests, stale writers, lost acknowledgments, damaged pages
and revisions, a damaged cache entry and a skipped predecessor in a paginated
listing. A stable gap leaves the prior listing intact. [Captured observations](observations.txt) · [Native probe](../../contrib/native-hosts/windows/directory-sync/native_probe.cpp) · [HTTPS fixture](../../contrib/native-hosts/windows/directory-sync/s3_fixture.py)

## Directory larger than memory

The portable C++/SQLite probe built and read a 262,144-path directory with a
32 MiB address-space limit. It also exercised a root split, rejected malformed
pages and visited the disk-backed work queue. These measurements cover the
local index and checkpoint tree.

| Host | Peak resident memory | SQLite database |
| --- | ---: | ---: |
| Debian 13 | 5,504 KiB | 439,353,344 bytes |
| Bazzite 44 | 7,672 KiB | 439,353,344 bytes |

## Reproduction and coverage

The Windows x64 catalog executable ran under Wine 10 on Debian 13 with
WinHTTP, BCrypt, Microsoft's WinSQLite3 DLL and the packaged Bend monitors.
The fixture used loopback HTTPS, SigV4 and three-key listing pages. On a Windows
test host the package smoke suite sets up the certificate and disposable
credentials, then invokes the same probe. [Windows smoke suite](../../contrib/native-hosts/windows/directory-sync/Smoke.ps1) · [Format and permissions](../../contrib/native-hosts/windows/directory-sync/README.md)

```text
writ-directory-probe.exe --catalog-s3 ENDPOINT FIXTURE_DIRECTORY PACKAGE_DIRECTORY
writ-directory-probe.exe --namespace PACKAGE_DIRECTORY
writ-directory-probe.exe --formats
```

For the portable storage test, use a fresh scratch directory with a C++17
compiler and SQLite development files. [Storage probe](../../contrib/native-hosts/windows/directory-sync/index_pressure.cpp)

```sh
c++ -std=c++17 -O2 contrib/native-hosts/windows/directory-sync/index_pressure.cpp \
    -lsqlite3 -o "$scratch/index-pressure"
(ulimit -v 32768 && "$scratch/index-pressure" "$scratch/scan.sqlite")
```

Bend 2.0.39 passed 3,338 core checks on its JavaScript backend and the BendTT
proof verdict. The 36 namespace and 48 reconciliation checks passed on both
JavaScript and native CPU. A separate clean native build of the full core suite
was stopped under host memory pressure. Strict OpenSpec validation passed all
50 items. Wine ran the catalog, credential setup and namespace probes.
The full provider stopped at its Windows placeholder visibility check. Native
Windows/NTFS acceptance and live S3 or R2 runs remain pending for this revision.
