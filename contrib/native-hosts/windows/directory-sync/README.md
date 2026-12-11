# Sync a Windows folder with S3-compatible storage

Open Writ, choose **Settings → Connect / manage storage**, and enter an HTTPS
S3 endpoint, bucket, prefix, region and access credentials. For Cloudflare R2,
use the account's S3 API endpoint and region `auto`. Leave the prefix empty
to use a dedicated bucket, or choose a dedicated prefix within a shared bucket.
On Amazon S3, grant `s3:GetObject`, `s3:PutObject` and `s3:AbortMultipartUpload`
for the folder's objects. Writ also needs `s3:ListBucket` to discover keys under
`<prefix>/edits/`. A new folder requires the service to return 404 for its
absent manifest. [ListObjectsV2 permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html) · [GetObject permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html) · [Multipart permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html#mpuAndPermissions)

The desktop app stores keys in Windows Credential Manager.
Do not put keys in command arguments, source files, screenshots or issue reports.

After connecting, **Open folder** opens `%USERPROFILE%\Writ Cloud`. Put files and
nested folders there. Files remain fully available offline. This remote profile
uses ordinary hydrated NTFS files; the separate local `hello.txt` preview keeps
its original Cloud Files placeholders. OneDrive accounts are a later adapter;
this version does not sign into Microsoft accounts.

The tray applet and main window show activity, errors, pause/resume and recovery.
Closing the window leaves Writ in the notification area. Quit stops its owned
provider. Startup at Windows sign-in is opt-in. A completed scan confirms the
files observed during that scan; later local or remote changes require another
scan. Pausing does not promise that outstanding edits have uploaded.

## Files, conflicts and limits

Writ streams file bodies in 64 KiB buffers. Files through 8 MiB use a single
PUT. Larger files use multipart upload. Part sizes grow with the file so it
can use the full S3 allowance of 10,000 parts of up to 5 GiB each. Writ signs
each part, requires ordered ETags and checks the completion document before
publishing the file revision. The endpoint, local NTFS storage and available
staging space determine what fits. [Amazon S3 multipart limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html)

Two people can edit or create different files in the same directory at once.
Each edit creates one immutable revision object. A read-only check confirms
that its generation is still open. If two writers claim the same next revision
of one name, only one succeeds. Windows case variants share a revision slot.

A new client reads the latest whole-folder checkpoint and lists the revisions
published since it. Returning clients reuse verified pages and revisions from
their private disk cache. A checkpoint folds outstanding edits into the paged
tree and starts a new generation. Deleting a live directory or replacing it
with a file also requires a checkpoint so a concurrent child can keep its parent.

Allow local space for the index, scan queue, cache, staged transfers and
recovery copies. One provider visits files serially and checkpoints its
complete local baseline after a confirmed file effect. It polls five seconds
after a successful scan and fifteen seconds after an error.

Upgrade every client sharing a prefix before editing an existing folder with
this version. Reading a legacy manifest leaves it intact. The first edit checks
listing access, preserves existing revisions and tombstones, and installs the
new checkpoint using the observed ETag. Older clients stop on the new format.

Conflicting edits to the same file produce **Needs attention** and preserve the local
file and the previously published remote version. There is no automatic
last-writer overwrite. Resolve a conflict by retaining a copy of the local edit,
then placing the desired current remote content at the original name; matching
content is adopted on the next scan. A dedicated conflict-resolution interface
remains future work. Remote objects use Writ's own manifest/content format, so
this is a Writ-to-Writ sync folder, not a mirror of arbitrary existing S3 keys.

Before a verified remote replacement or deletion, Writ moves the exact retained
local object to **Settings → Open recovery copies**. Recovery is local to this
Windows profile and is retained on uninstall. Recovery copies consume local disk space until you move or remove them. Content-addressed remote objects
and tombstones are retained; automatic remote garbage collection is not provided.
Renames reconcile as creation and deletion, not a cross-path atomic transaction.
Case-only renames, junctions, symbolic links, hard-linked files, short-name aliases
and reserved Windows names are refused. NTFS permits 255 UTF-16 units in a
component. The providers opt into Win32 long paths on systems with long paths
enabled. Recovery gives each displaced object its own directory and retains
its original filename. [NTFS limits](https://learn.microsoft.com/en-us/windows/win32/fileio/filesystem-functionality-comparison#limits) · [Windows long paths](https://learn.microsoft.com/en-us/windows/win32/fileio/maximum-file-path-limitation)

The private history is bound to the connection, canonical folder path and NTFS
directory identity. A missing manifest or replaced local root with existing
history stops syncing. It does not infer a mass deletion. Disconnect removes the
active connection setting and its stored credential; it leaves local, recovery
and remote files intact. Switching to another connection uses a separate history
and syncs the files already present in Writ Cloud with that new connection.

## Source and trust boundary

| Source | Responsibility |
| --- | --- |
| `lib/Sha256Stream.bend` | Incremental SHA-256 with both words of the message length and independent padding vectors |
| `writfs/DirectorySync.bend` | Per-path three-way reconciliation, revision checks, stream verification, exact publication/application acknowledgements |
| `writfs/DirectoryNamespace.bend` | Folded identities, parent and child relationships, successor revisions and the decision to seal before removing a live directory |
| `connection.hpp`, `connection_dialog.hpp` | Windows settings, Credential Manager ownership, UTF conversion and native storage form |
| `index.hpp` | Windows SDK SQLite (WinSQLite3), private paged catalogs, exact folded-name lookups and ordered scan cursors |
| `catalog_record.hpp`, `catalog.hpp` | Snapshot framing and streamed legacy manifests and local checkpoints |
| `catalog_tree.hpp`, `checkpoint_pages.hpp`, `page_store.hpp` | Ordered checkpoint pages, changed-branch staging on disk, verified caching and immutable uploads |
| `directory_journal.hpp`, `journal_listing.hpp` | Immutable revision records, paginated discovery, predecessor checks and replay through the Bend monitor |
| `remote_catalog.hpp` | Conditional migration, independent publication, sealing and recovery of whole-folder checkpoints |
| `directory.hpp` | Windows filename facts, retained handles and private Bend pipe invocation |
| `s3.hpp` | WinHTTP HTTPS, SigV4 signing, conditional requests and streaming file bodies. `multipart.hpp` handles part sizing and parses S3 completion XML |
| `../file_stream.hpp` | BCrypt SHA-256 over exact retained ranges and native short-read/write handling |
| `provider.cpp` | Directory observations, frozen staging files, admitted S3/local effects, exact-handle recovery, durable local history |
| `s3_fixture.py`, `Smoke.ps1`, `DesktopSmoke.ps1` | Disposable native acceptance only; independent SigV4/CAS oracle and real desktop controls |

Native code is trusted to capture Windows names, object identities and bytes,
retain the exact handles across rechecks/effects, report HTTP completion honestly,
and keep each path transaction on a private Bend monitor. A completed
transaction can open the next path. A failed transaction retires its monitor.
For each namespace change, the binding reads the prior revision, parent kind
and presence of a live child from the private index. Bend checks the exact
parent and leaf, validates those facts against the requested change and
authorizes each stored edge. Only admitted rows enter the namespace index.
The monitor holds one pending name. Each private exchange fits in a
131,200-byte frame and has a deadline. File contents travel through retained
handles. A scan rebuilds its work tables from the durable baseline, local
observations, the checkpoint and its active journal. An exclusive reservation identifies
its disposable database and journal and its persistent page cache across scans. SQLite uses a 2 MiB
page-cache target and can spill dirty pages during a transaction. The flushed
baseline, S3 checkpoints and immutable revisions hold the durable history.
[SQLite page-cache settings](https://sqlite.org/pragma.html#pragma_cache_size)

The ordinary user's process, NTFS, OS credential store,
TLS certificate trust, strongly consistent S3 reads and listings, conditional
writes and remote account permissions remain in the trusted base. ETags are opaque compare-and-swap
tokens. Bend compares the observed SHA-256 and full file length for each decision.

Immutable file bodies live at `<prefix>/objects/<sha256>`. The whole key,
including the prefix, must fit in S3's 1,024 UTF-8 bytes. Both single PUT and
multipart completion require an absent key. For `<prefix>/manifest.writ`,
the first publication requires absence and a replacement requires the exact
observed ETag at commit. [S3 object keys](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-keys.html) · [S3 conditional writes](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)

`manifest.writ` contains `WRITDIR5`, an open or sealed flag, a random
128-bit generation and the optional SHA-256 of the checkpoint root. A revision
lives at `edits/<generation>/<slot>` inside the same prefix. Its slot hashes
the folded Windows path and its next Writ revision. The record contains the
original path, the previous snapshot's digest, the new metadata and a checksum
bound to its generation and slot.
The writer creates the slot with `If-None-Match: *`, then issues a signed
`HEAD manifest.writ` with the open checkpoint's `If-Match` before acknowledging.
If the response is lost, the next scan reconciles the observed revision.

Readers fetch just the active generation using paginated `ListObjectsV2`.
They stage records on disk, verify each predecessor, replay parents before
children and confirm the same checkpoint ETag before applying file effects.
A scan schedules a checkpoint after at least 64 revisions, or one revision per
64 checkpoint entries for larger folders. Writers can pass that threshold.
To checkpoint, one client conditionally seals the old generation, collects
its revisions and publishes the new open root with the sealed ETag. Any client
can finish an interrupted seal. A previously acknowledged edit is already
listable when the seal takes effect. [Amazon S3 consistency](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html#ConsistencyModel) · [Cloudflare R2 consistency](https://developers.cloudflare.com/r2/reference/consistency/)

Checkpoint pages live at `catalog/<sha256>`. A leaf holds up to 64 ordered
paths with kind, revision, 64-bit size and content hash. Branches identify
each child by its first path and digest. Pages split as the directory grows.
A checkpoint uploads changed branches and leaves and reuses the rest. Older
pages and generations remain in S3. The provider prunes its verified local
cache. Local baselines and legacy flat manifests use `WRITDIR1` through
`WRITDIR3`. A legacy `WRITDIR4` checkpoint already has reusable pages.

Failed/uncertain writes retain the old baseline, so a following scan must observe
the remote state again. Recovery plus exclusive retained handles prevents an
already-open local writer or newly created destination from being overwritten.
This is not a distributed transaction across several paths or a power-loss proof.

## Acceptance status

The native folder/S3 and cloud-desktop suites passed at released source `27d588aa` in
[run 43143997933](https://github.com/Spaceghost/writ/actions/runs/43143997933),
including competing conditional publishers, an open writer during a download,
retained-handle rename/recreated-target exclusion, root replacement, missing
manifest, desktop offline saves and native credential form submission. The
[verification record](../../../../verification/directory-s3-preview/README.md)
preserves earlier failures and the published asset hashes. Do not infer an execution
pass from a successful model check or executable build. The HTTPS
fixture verifies the S3 protocol on Windows without disabling TLS checks; it
does not establish execution against an actual Cloudflare R2 account. That
account-specific test requires separately provisioned credentials and remains
unrun. Protected-data host qualification and interactive editor acceptance are
separate gates.

The large-file tests cover a short final part, an aborted HTTP 200 response
containing an S3 error, and a competing conditional completion. The current
native and fixture results are recorded in [large-file verification](../../../../verification/file-sizes/README.md) and [catalog verification](../../../../verification/directory-capacity/README.md). The [disk-index tests](../../../../verification/directory-index/README.md) exercise memory pressure and interrupted scans.
The [WRITDIR4 tests](../../../../verification/directory-pages/README.md) cover the earlier paged format. The [journal tests](../../../../verification/directory-journal/README.md) measure independent writes, checkpoint contention, migration and interrupted publication.

The required S3 conditional semantics are documented by
[Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)
and [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/conditional-operations/).
