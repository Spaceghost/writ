# Sync a Windows folder with S3-compatible storage

Open Writ, choose **Settings → Connect / manage storage**, and enter an HTTPS
S3 endpoint, bucket, prefix, region and access credentials. For Cloudflare R2,
use the account's S3 API endpoint and region `auto`. Use a dedicated bucket or
prefix. Writ reads and writes objects there and aborts unfinished multipart
uploads. On Amazon S3 this uses `s3:GetObject`, `s3:PutObject` and
`s3:AbortMultipartUpload`. For an empty prefix, Writ needs S3 to return 404
for the missing manifest. Amazon S3 returns that status when the principal
has `s3:ListBucket` on the bucket. [Multipart permissions](https://docs.aws.amazon.com/AmazonS3/latest/userguide/mpuoverview.html#mpuAndPermissions) · [GetObject permissions](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)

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
publishing the manifest. The endpoint, local NTFS storage and available
staging space determine what fits. [Amazon S3 multipart limits](https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html)

The folder catalog is a single metadata document. It holds up to 2,048 tracked
paths including deletion records and occupies up to 4 MiB. Scans are serial,
with five seconds between successful scans and fifteen seconds after an error.

Concurrent different edits produce **Needs attention** and preserve the local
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
Case-only renames, junctions, symbolic links, hard-linked files, short-name aliases,
reserved Windows names and paths outside the supported bounds are refused.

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
| `writfs/DirectoryNamespace.bend` | Unique native namespace identities, verified parent relationships, live directory ancestry, incremental revision/mutation checks |
| `connection.hpp`, `connection_dialog.hpp` | Windows settings, Credential Manager ownership, UTF conversion and native storage form |
| `directory.hpp` | Bounded catalog codec, Windows filename/namespace facts, retained native handles and private Bend pipe invocation |
| `s3.hpp` | WinHTTP HTTPS, SigV4 signing, conditional requests and streaming file bodies. `multipart.hpp` handles part sizing and parses S3 completion XML |
| `../file_stream.hpp` | BCrypt SHA-256 over exact retained ranges and native short-read/write handling |
| `provider.cpp` | Directory observations, frozen staging files, admitted S3/local effects, exact-handle recovery, durable local history |
| `s3_fixture.py`, `Smoke.ps1`, `DesktopSmoke.ps1` | Disposable native acceptance only; independent SigV4/CAS oracle and real desktop controls |

Native code is trusted to capture Windows names, object identities and bytes,
retain the exact handles across rechecks/effects, report HTTP completion honestly,
and bind one private Bend monitor to one path transaction. Folded UTF-16 component
keys are Windows comparison facts, not capabilities. The native layer never
chooses conflict winners. The ordinary user's process, NTFS, OS credential store,
TLS certificate trust, S3 service conditional-write semantics and remote account
permissions remain in the trusted base. S3 ETags are opaque compare-and-swap
tokens; Bend compares the observed SHA-256 and full file length for each decision.

Immutable file bodies are stored at `<prefix>/objects/<sha256>`; a bounded
`<prefix>/manifest.writ` uses the original `WRITDIR1` format for sizes below 4 GiB and `WRITDIR2` with a second length word when needed. Single PUT and multipart completion use
`If-None-Match: *`. Manifest updates use the observed exact `If-Match` ETag.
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
native and fixture results are recorded in [large-file verification](../../../../verification/file-sizes/README.md).

The required S3 conditional semantics are documented by
[Amazon S3](https://docs.aws.amazon.com/AmazonS3/latest/userguide/conditional-writes.html)
and [Cloudflare R2](https://developers.cloudflare.com/r2/api/s3/conditional-operations/).
