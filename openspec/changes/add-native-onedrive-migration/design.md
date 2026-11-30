## Example

Jules chooses **Use Writ instead of OneDrive** during setup. Writ opens a review
after installation. Jules signs in with Microsoft and selects Documents. The
review shows that Desktop has unsynced changes and leaves it under OneDrive.
Jules opens a cloud-only document from the separate Writ root in Explorer. A
later confirmation switches only the reviewed folder if its inventory and
settings still match the review.

The setup preview now opens a separate metadata review. Writ Drive also opens
it on demand. Sign-in is a distinct action and requires a configured public
client. Writ requests the Microsoft account picker each time. The browser
receives a display summary and an opaque review key for an eligible comparison.
It shows the drive type and optional owner display name. It previews up to
20 root files and up to 20 immediate children per top-level folder from the
same completed metadata scan. Expanding either requests no additional data.
The review makes no cutover decision. It shows the current Windows locations of Desktop,
Documents and Pictures using the Windows known-folder API. On request it
can inspect up to 4,096 entries at the top of each folder. It reports
Cloud Files metadata flags and skips linked entries and incomplete
directories. An attributes-only Windows handle queries the registered
provider and its status. This distinguishes a directory inside a Cloud Files
sync root from an ordinary directory that happens to be named OneDrive.
The read-only query gives a separate provider observation even when the target
directory's placeholder metadata is incomplete. The observed settings and
counts do not establish identity, a complete comparison, sync health,
or eligibility for cutover.

## Account and content identity

Use Microsoft-supported desktop authorization code flow with PKCE and a
delegated public-client registration. Begin preview with the permissions needed
for reads. Enable writes only after the owner grants them separately. Keep
credentials in account-private native storage. The dashboard receives account
labels, readiness and errors without receiving credentials.

Bind Graph operations to drive and item IDs. Paths are display and placement
names. Capture the item revision and a verified content identity for each
materialized version. Persist a delta cursor after applying the complete batch
it represents. Keep the last complete inventory and rescan if the cursor expires.
A placeholder opens the exact approved version or reports a retryable error.
Disable writeback unless the selected Graph operation can enforce the reviewed
base revision and the adapter can confirm the exact resulting item and bytes.

Graph's historical-version content route does not serve the current version.
Graph also does not supply a supported SHA-256 item hash. The S3 projection
requires a SHA-256 before creating a placeholder, so a Graph listing must not
be inserted into that projection with a substitute digest. Establish a
separately qualified current-version read binding before opening Graph files
through Cloud Files. The transport probe's historical bytes are candidates,
and carry no release authority.

The current-version transport obtains a short-lived download URL from the
metadata for the reviewed drive, item, ETag and length. It downloads into
private memory without the Graph bearer, then asks Graph to confirm the same
ETag through a conditional content request. It discards the bytes if Graph
reports a change or no longer authorizes the read. Its computed SHA-256 is a
measurement of received bytes. This transport check does not establish that a
signed URL is immutable or qualify any Explorer release. The eventual Writ
gate still requires a trusted binding to the authorized content identity.

The write probe exercises a distinct new file. It obtains separate delegated
write consent and requests conflict behavior `fail` on a new-file upload
session bound to the chosen drive and parent item. It sends bounded,
sequential fragments without the Graph bearer. It accepts a creation only
after independent readback matches the drive, item, parent, name, ETag and
SHA-256. A conflict or unknown outcome produces no automatic replay. The
probe writes only its own synthetic bytes. Managed files still require the
Bend publication gate and durable local staging.

Replacement is still disabled. Graph's documented `If-Match` at session
creation checks the initial version. The explicit commit example addresses a
path. A final, item-ID-bound replacement precondition still needs provider
evidence for the targeted account types. [Microsoft Graph upload sessions](https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession?view=graph-rest-1.0)

## Cutover and recovery

Use a separately registered Writ root until cutover. Compare local file and
sync-root identities, relevant known-folder settings, and the remote inventory.
Include offline-only, local-only, conflicted, pending and unsupported items in
the review. Stage any required local bytes durably before switching ownership.
Present the folder, account, pending work and exact settings to be changed.

The comparison preview lets the owner choose a completed Windows recovery copy
and a folder from the signed-in inventory. For example, select **Archive**,
choose **Browse inside**, and select **Pictures** to compare
`OneDrive / Archive / Pictures`. The private inventory resolves a local,
session-scoped folder number to the selected item's observed parent chain.
The browser displays names and page controls. Browsing a page makes no Graph
request. The adapter compares
relative paths, file and directory kinds, lengths and SHA-256 of matching file
paths. The native scanner checks the original folder and saved payload before
and after reading OneDrive. The adapter checks the Graph delta cursor and asks
for a fresh sign-in if the drive reports any intervening change. It rejects
unsupported or ambiguous cloud entries and limits downloads to 128 files and
128 MiB. The token and private Graph IDs and cursor last up to five minutes in
memory and are discarded when the review closes. The comparison returns counts
for the owner to inspect. Live sync health and an atomic cutover observation
remain open.

Bend admits a cutover only for the current confirmed plan. An intervening change
requires another review. Keep a durable, bounded record of the admitted plan,
expected previous and next settings, and confirmed native outcomes. After
interruption, compare current observations to that record before resuming or
rolling back. If a setting changed independently, present the discrepancy and
leave it in place. Preserve hydrated files, unsynced edits and recovery during
uninstall, and stop Writ before unregistering its roots.

The [Bend cutover model](../../../writfs/drive/OneDriveMigration.bend) compares
one folder at a time. For example, after a restart Writ may find Documents
still points to the original directory. The journal can record that outcome
without replaying the attempt. A new attempt requires a fresh confirmed review.
The current app stops at comparison and local recovery.

The journal prepares a confirmed review with the digest of the specific
verified backup bundle. It checks the original settings, scope, generation,
both inventories and that bundle again before it can enter the unresolved
phase. The host must persist that transition atomically against the previous
record and allow only the process that installed it to attempt the effect.
The effect still needs a final native comparison before changing settings.

Recovery requires the host to fence the original effect worker and bind that
evidence to the same review, scope and generation. Independently observed
settings and inventories then record the original, target or diverged state.
That terminal record is evidence for review. It does not confer ownership or
authorize retry or rollback. Authentication and collection of the observations,
durable storage, worker fencing and the Windows effect remain host work.

The Windows host can stage a local folder tree as a browsable copy. For
example, a draft and its empty subfolder appear under the same relative
names in a new private directory. The probe holds the source entries open,
checks the staged bytes and checks the source bytes and directory membership
again before publishing its observation. The manifest records local volume,
file identity, path, length and SHA-256, and an existing copy is never replaced.
Incomplete placeholders, unsupported links and additional data streams are
refused. The preview is limited to 4,096 entries, 32 levels, 64 MiB per file
and 1 GiB total. The probe does not duplicate Windows security metadata,
prove an atomic filesystem snapshot, or issue a Bend receipt.

The local dashboard starts staging only after the owner selects a known
folder and requests a copy. It rereads the Windows location and refuses a
stale selection. Each attempt uses a new private recovery directory. Closing
the review cancels an active copy. The review rediscovers completed copies
from their native completion markers, including after app restart. Incomplete
copies are not offered for opening. The private recovery directory remains
across uninstall.

A recovery copy can be checked on demand against the current Windows folder.
For example, an edited draft with the same byte count shows one changed item.
The native helper verifies bounded inventories with local SHA-256 reads,
including relative paths and empty directories. It reports differences in
the original folder first. If the original matches, it checks the staged
tree's paths and bytes as well. Incomplete placeholders and links are refused.
The result describes the observation during that check. Cutover admission
still requires authenticated evidence and revalidation at the effect.

For a missing file, the owner can select the saved relative path and restore
it to its original Windows folder. Bend binds the confirmation to the live
folder and exact saved inventory. The Windows helper checks the saved member's
size and SHA-256, pins the original folder and parent, and rechecks the
current known-folder location before installing the verified bytes. The
rename uses the pinned parent and fails if the name is already occupied.
Existing files and recovery copies stay in place. A restored file has a new
Windows identity. [Windows rename contract](https://learn.microsoft.com/windows-hardware/drivers/ddi/ntifs/ns-ntifs-_file_rename_information) [Native file information call](https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/content/ntifs/nf-ntifs-ntsetinformationfile)

## Evidence

Exercise the read and write adapters with dedicated, non-production personal
and work/school OneDrive accounts. Record provider differences per account type.
Run upgrade, file open, interrupted transition, rollback and uninstall on a
real Windows desktop with disposable roots. Keep mocked protocol fixtures,
native setup smoke tests and live provider acceptance distinct.

References: [Microsoft desktop authorization code flow][auth],
[Graph drive changes][delta], [Graph conditional upload sessions][upload],
[Graph version content][version], [Graph hashes][hashes], and
[Windows Cloud Files placeholders][cfapi]. See also the
[Graph current-content conditional request][content].

[auth]: https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow
[delta]: https://learn.microsoft.com/en-us/graph/api/driveitem-delta
[upload]: https://learn.microsoft.com/en-us/graph/api/driveitem-createuploadsession
[version]: https://learn.microsoft.com/en-us/graph/api/driveitemversion-get-contents
[hashes]: https://learn.microsoft.com/en-us/graph/api/resources/hashes
[content]: https://learn.microsoft.com/en-us/graph/api/driveitem-get-content
[cfapi]: https://learn.microsoft.com/en-us/windows/win32/cfapi/build-a-cloud-file-sync-engine
