## 1. Native OneDrive connection

- [ ] 1.1 Establish a Microsoft public-client registration for desktop delegated sign-in and store tokens privately.
- [ ] 1.2 Add bounded Graph inventory, versioned reads and durable delta application.
- [ ] 1.3 Present selected files through Cloud Files without downloading on listing.
- [ ] 1.4 Add conditional upload and content confirmation through the existing Bend publication gate.

## 2. Windows setup and recovery

- [ ] 2.1 Add the unchecked setup option and migration review.
- [ ] 2.2 Implement inventory comparison, durable recovery staging and Bend cutover admission.
- [ ] 2.3 Exercise interrupted cutover, rollback and uninstall without losing local edits.

## 3. Acceptance

- [ ] 3.1 Run Graph read, competing save and credential-isolation checks with dedicated personal and work/school test drives.
- [ ] 3.2 Exercise silent install, intentional cutover, Explorer and Notepad, and uninstall on native Windows with OneDrive available.
- [ ] 3.3 Record exact source, executable tests and remaining qualification gaps.

The packaged metadata probe and fixture suite now cover PKCE, callback binding,
bounded delta batching and credential-free historical downloads. The fixture
does not establish a live Microsoft account, durable catalog application,
current-revision hydration or migration acceptance.
The current-content fixture also checks pre-download revision and drive
matching, reuse of one delegated token, and discard on a changed or revoked
read. Exact content admission and live Graph acceptance remain open.

The development write probe creates a distinct synthetic file after separate
consent. `OneDriveTests.mjs` exercises conflict refusal at session creation
and final upload, sequential fragments, bearer isolation, exact return
identity and byte readback, and an unknown result without another write.
Seventeen fixture checks passed on Linux and OPTIPLEX3000. The managed
publication gate, replacement and live provider checks remain open.

ODW-001 has an unchecked Setup entry and a review window with a separate
Microsoft sign-in button. `BrowserSmoke.mjs` covers review launch, dismissing
and reopening the review, and the normal launch. The browser probe also checks
reading local Windows settings with the private session and refusing requests
without it. `OneDriveTests.mjs` covers the metadata summary and cancellation.
The fixtures check the displayed drive owner and type, bounded names at the
root, and expanding the root file list without a content request. They also
check the account-picker request and that closing the review clears the drive
name and file preview. The OptiPlex passed 10 protocol checks, 41 browser
checks and 45 native checks. These checks used a synthetic Graph account.
Live sign-in and the final confirmation flow remain open.

ODW-003 has a synthetic one-folder Bend model exercised by
`OneDriveMigrationTests.bend`: exact confirmation, stale snapshots, pending
work, receipt scope and conservative interrupted recovery. Native evidence
for manifest construction, staging, journaling and applying or rolling back
Windows settings is still required.

`Smoke.mjs` exercises the local review probe against a real Windows
placeholder and a junction. The dashboard displays the bounded observations
on request. This is a top-level check, with complete comparison and backup
coverage still open.

The native suite checks recovery staging for individual files and folder
trees. It covers exact readback, repeat attempts, empty and nested entries,
unsupported links, incomplete placeholders and a missing completion marker
after a failed write. Binding the staged folder to an authenticated review,
issuing a verified recovery receipt and restoring native settings remain open.
The dashboard recovery action now calls that native staging primitive after
rechecking the Windows setting. `BrowserSmoke.mjs` verifies stale-location
refusal and exercises the copy with an explicitly prepared disposable folder.
It also rediscovers a completed copy and hides an interrupted attempt.
The Windows release lifecycle probe checks recovery-bundle retention on
uninstall alongside the active Explorer view.

The recovery comparison reuses the native traversal and checks the Windows
folder location before and after the scan. `Smoke.mjs` checks additions,
removals, copied bytes edited in place, and refusal without hydrating an
incomplete placeholder. `BrowserSmoke.mjs` checks stale-location refusal,
an unchanged copy, a same-length edit to the source, and changes made inside
the copy. OPTIPLEX3000 passed 47 native checks and 48 browser checks with the
disposable Windows profile. Authenticated cutover evidence and a live OneDrive
comparison remain open.

The local file restore binds the selected inventory and live Windows path in
`OneDriveMigrationTests.bend`. `BrowserSmoke.mjs` exercises a successful
restore to a disposable Documents folder, preservation of an existing file,
and refusal of changed recovery bytes. The first success-path test hit
Windows error 87 when renaming relative to the target directory through the
Win32 wrapper. The corrected directory-relative native call passed on
OPTIPLEX3000 with 51 browser checks and 47 native checks. This evidence covers
local recovery, with cloud writeback and migration cutover still open.

The comparison preview checks a completed Windows recovery copy against a
selected top-level OneDrive folder. `OneDriveTests.mjs` exercises exact scoped
paths, same-length byte changes, stale revision and delta observations, and
refusal before reading unsupported entries or oversized files. OPTIPLEX3000
passed all 20 Graph fixture checks, 53 browser checks and 47 native drive
checks. `BrowserSmoke.mjs` verifies the selected folders, result counts and
discard request on close using a synthetic OneDrive inventory. A separate
OptiPlex run exercised the real desktop API and native Windows scanner with a
simulated Graph transport. Exact and same-length changed cloud bytes produced
distinct results, a local edit invalidated the comparison, and closing the
review invalidated its key. Live provider comparison, sync-health evidence and
cutover admission remain open.

The Windows folder review now includes the provider and status reported by
Cloud Files. `Smoke.mjs` checks a real registered Writ root, a plain directory
whose name contains OneDrive, and the payload-fetch counters. `BrowserSmoke.mjs`
checks the read-only review action and the unregistered disposable Documents
folder. An independent attributes-only API probe on OPTIPLEX3000 observed
OneDrive - Personal for the existing Desktop, Documents and Pictures.
Provider metadata supplies no proof of current sync completion or cutover
eligibility.

The comparison picker browses nested folders from the signed-in inventory.
`OneDriveTests.mjs` checks bounded folder pages, two folders with the same
name under different parents, disallowed shortcuts and cross-drive entries,
and exact byte comparison in the selected branch. `BrowserSmoke.mjs` exercises
browsing down, returning to the parent, displaying the full selected path,
and submitting the selected nested folder to comparison. On OPTIPLEX3000,
21 Graph fixture checks, 59 browser checks and 49 native drive checks passed.
A desktop API test used native recovery bytes and simulated Graph responses
to verify nested selection, refusal of an unknown folder number, same-length
byte changes and invalidation of folder browsing when the review closes.

The Bend cutover journal binds the exact reviewed recovery bundle and checks
it again immediately before transitioning to an unresolved attempt. The
transition can only be installed once against the current durable record.
`OneDriveMigrationTests.bend` checks stale inventories, replaced backups,
replay refusal, worker fence scope and the three terminal observations.
All 37 migration checks matched across Bend-generated C on Linux and
JavaScript on Linux and OPTIPLEX3000. `LAWS.bend` and `PROOF.bend` cover
the inability to replay an unresolved attempt or overwrite a terminal
observation.
The storage and fencing adapters, authenticated receipt issuance and actual
Windows cutover are still open.
