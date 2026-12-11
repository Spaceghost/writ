# Folder indexes larger than memory

A 262,144-path folder used 439,025,664 bytes of SQLite storage in the portable
probe. Both Linux runs completed with a 32 MiB process address-space limit.
The probe filled the local and remote catalogs, stored folded-name records,
walked the work queue and recorded every adoption. Each lookup checked the
stored revision. [Storage probe](../../contrib/native-hosts/windows/directory-sync/index_pressure.cpp)

| Execution | Observation |
| --- | --- |
| Bazzite on Btrfs | The process peaked at 11,464 KiB resident. |
| Debian 13 on ZFS | The process peaked at 8,996 KiB resident using Debian's SQLite library. |
| Windows x64 under Wine 10 | The codec streamed a 73,551,366-byte manifest. The packaged Bend monitor sealed all 262,144 records. The final index occupied 711,458,816 bytes. The native probe added a path during traversal and visited the original queue exactly once in dependency order. |
| Private Bend monitor | The disk-backed namespace retained folded aliases, parent relationships and live siblings. Checking a proposed deletion left the live edge intact. The generated module also sealed 131,072 entries with a 24 MiB V8 old-generation limit and accepted a 128,132-character folded key. The heap setting applies to that generation of V8. |
| Recovery | A simulated full database rolled back the entire interrupted write. A held baseline blocked a checkpoint and the retry retained every adoption. An incomplete import preserved the prior listing. Restart reclaimed the reserved scratch file and journal. A concurrent scan could not acquire the reservation. |
| Remote publication | The signed HTTPS fixture accepted the conditional multipart update, rejected stale and create-only replacements, and returned the winning bytes and ETag. |
| Control transport | All 22 Windows transport checks and nine private-bridge checks passed, including fragmented replies, extra bytes, wrong sequence, blocked reads and blocked writes. |

The Windows probes used the pinned 10.0.26100.0 SDK SQLite header and import
library, Microsoft's x64 WinSQLite3 3.53.4 and the packaged Windows Node
22.23.4. The full probe took 885 seconds under Wine. Its own peak working set
was 18.3 MiB. Sampling the separate namespace process's Linux high-water mark
during validation recorded 149.4 MiB. The native process owned the database
and returned its stored facts over the private pipe. [Windows observations](native.txt)

Bend 2.0.39 passed 33 namespace checks and 48 reconciliation checks on
JavaScript and native CPU. The core passed 3,338 checks on both backends
using the existing core CPU suite executables. The Lean-built BendTT proof
verdict and all 50 strict OpenSpec items passed.

## Reproduce

On Linux, set `scratch` to a fresh directory with room for the test database.
From the project root, build with a C++17 compiler and SQLite development files,
then run under the address-space limit.

```sh
c++ -std=c++17 -O2 contrib/native-hosts/windows/directory-sync/index_pressure.cpp \
    -lsqlite3 -o "$scratch/index-pressure"
(ulimit -v 32768 && "$scratch/index-pressure" "$scratch/scan.sqlite")
```

On Windows, run `writ-directory-probe.exe --formats` for rollback and recovery
and `--disk-index` for the large streaming round trip. Pass the packaged policy
directory after `--disk-index` to validate every entry through the production
private pipe. `--namespace PACKAGE` checks incremental changes and folded
names. The Windows smoke suite owns the TLS and credential setup for
`--catalog-s3`. [Native probe](../../contrib/native-hosts/windows/directory-sync/native_probe.cpp) · [Smoke suite](../../contrib/native-hosts/windows/directory-sync/Smoke.ps1)

Wine lacks the placeholder-visibility API required to start the complete
provider. Native Windows/NTFS and desktop acceptance and live S3/R2 execution
remain pending for this source. Each changed path still republishes the whole
remote manifest. [Directory sync contract](../../openspec/specs/directory-s3-sync/spec.md)
