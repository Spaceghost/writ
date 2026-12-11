# Incremental S3 directory publication

One deletion in a 32,768-path test folder uploaded 37,552 bytes of metadata.
The fixture counted four signed PUTs, covering the changed leaf, two branch
pages and the 72-byte root. The same directory occupied 9,163,942 bytes in
the legacy format. Each test path had a 195-byte stem and a numeric suffix.
Transfer size varies with the paths in the affected pages.

| Operation | Requests observed by the independent HTTPS fixture |
| --- | --- |
| Publish the deletion | Three page PUTs and one root PUT. No GETs. |
| Observe it from a second client with a warm cache | One root GET and three page GETs. |
| Scan the same root again | One root GET. |
| Repair one damaged local cache entry | One root GET and one page GET. |

The x64 Windows probe ran the production WinHTTP, BCrypt, WinSQLite3 and
catalog code under Wine 10 on Debian 13. It created a new one-page directory,
converted a legacy manifest and confirmed that a legacy multipart writer with
the old ETag received 412. Two clients then published from the same root.
The losing client retained its previous listing, reread the winner and retried
its insertion. Another fresh client imported all 32,769 records, including the
tombstone and a file size above 4 GiB. Its canonical listing matched the
winner byte for byte. A cold reader rejected a missing page and a damaged
page. The fixture also exercised a rejected root PUT and a committed root PUT
whose response lacked the acknowledgment ETag. [Captured observations](observations.txt) · [Signed probe](../../contrib/native-hosts/windows/directory-sync/native_probe.cpp) · [Independent fixture](../../contrib/native-hosts/windows/directory-sync/s3_fixture.py)

## Directory larger than memory

The portable storage probe packed 262,144 paths into 4,161 pages under a
32 MiB address-space limit. Inserting a new first path split every level and
created a new root in seven page writes. Both roots still imported with their
respective counts and file sizes. Truncated pages, trailing bytes, an incorrect
height and a mismatched child separator each rolled back the import.

| Host | Peak resident memory | SQLite database |
| --- | ---: | ---: |
| Debian 13 | 5,524 KiB | 439,091,200 bytes |
| Bazzite 44 | 7,960 KiB | 439,091,200 bytes |

Run with a fresh scratch directory and a C++17 compiler with SQLite development
files. The Windows package smoke suite passes its loopback endpoint and fixture
directory to `writ-directory-probe --catalog-s3`. [Portable probe](../../contrib/native-hosts/windows/directory-sync/index_pressure.cpp) · [Windows smoke suite](../../contrib/native-hosts/windows/directory-sync/Smoke.ps1)

```sh
c++ -std=c++17 -O2 contrib/native-hosts/windows/directory-sync/index_pressure.cpp \
    -lsqlite3 -o "$scratch/index-pressure"
(ulimit -v 32768 && "$scratch/index-pressure" "$scratch/scan.sqlite")
```

## Coverage

Bend 2.0.39 passed 3,338 core checks, 33 directory namespace checks, 48
reconciliation checks and the BendTT proof verdict. All 50 strict OpenSpec
items passed. The signed tests exercised a disposable loopback bucket. The full
provider stopped at startup under Wine because its Windows placeholder visibility
API was unavailable. Native Windows folder acceptance and live S3/R2 account
tests remain pending for this revision. [Directory contract](../../openspec/specs/directory-s3-sync/spec.md) · [Compatibility and storage layout](../../contrib/native-hosts/windows/directory-sync/README.md)
