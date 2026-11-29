# OneDrive connection probe on the OptiPlex

On 2026-11-29, Windows build 26200 on OPTIPLEX3000 ran
`node.exe --test OneDriveTests.mjs` using the bundled Node 22.23.4 runtime.
All five tests passed. The sign-in tests used a real loopback listener.
Microsoft sign-in responses and Graph replies were synthetic.

The tests exercise PKCE exchange, rejection of mismatched or repeated callbacks,
cancellation and timeout, completion of a paginated inventory, rejection of
cross-drive or expired cursors, and a bounded historical download that carries
no Graph bearer token to the signed URL. The Windows build runs the same suite
before packaging. Live Microsoft sign-in, persistent credentials, the durable
delta catalog, current-version hydration, and migration remain open.

## Setup review and dashboard

On the same OptiPlex, six bundled Node fixture tests passed with the updated
OneDrive transport. They covered local cancellation, a completed metadata
summary that honors repeated items and tombstones, and no content requests
during the review. A separately cross-compiled Windows launcher forwarded
the quoted review option to packaged Node from a directory with spaces.

Edge 158.0.4370.45 passed all 24 dashboard checks with the updated review UI
and transport over the prior preview payload. The first run used same-document
fragment navigation to represent a fresh dashboard launch; the probe now
starts that check from a blank document. The successful run verified the
review deep link, Escape and reopening, separate sign-in, and the normal
dashboard entry point. The configured inventory presentation used synthetic
responses. All 30 native Writ Drive checks passed against SeaweedFS, and the
running OneDrive process stayed present through Writ shutdown.

This run did not exercise the installer wizard interactively or sign in to
an actual Microsoft account. The release package test requests the review
task during silent installation and checks that Writ Drive does not start.

The initial [hosted installer build](https://github.com/Spaceghost/writ/actions/runs/46315651790)
compiled the Windows executables but Inno Setup 6.7.4 rejected the hyphen in
the internal task name before producing Setup. The task uses an underscore
in the installer and the silent-install probe. The visible label and launcher
argument are unchanged.

The OptiPlex dashboard rerun passed 26 checks after adding the Windows
folder locations. It exercised native current-user lookup and refused
an API request that did not have the private local session. The configured
paths are for display. This probe does not establish file presence, sync
health or whether it is safe to redirect a folder.

The [corrected package from GitHub](https://github.com/Spaceghost/writ/actions/runs/46316105607)
passed its Windows and Linux release checks. On OPTIPLEX3000, the same
checksummed Setup skipped launch in silent mode with the review task
selected. The installed app hydrated one real S3 object and left another
online-only. Uninstall removed the active registration and the clean
placeholder, preserved the hydrated object and ordinary work, and left the
running OneDrive process in the console session. The disposable account was
disabled and its test task removed afterward.

An interactive wizard probe in the disposable account's noninteractive
session reached Setup but could not access its controls through Windows UI
Automation or top-level window enumeration. The wizard was stopped before
installation. The release test now checks actual task selection in the
installer log and checks that a reinstall defaults to unselected after
an explicit earlier selection. Physical wizard interaction remains open.

The OptiPlex then passed seven OneDrive protocol fixtures and 27 browser
checks for expandable folder previews. The fixtures cover the display limits
and refuse to include entries from another drive or a removed item. The
browser opened a folder with the keyboard and made no follow-up inventory
request. The cloud folder names in this run were synthetic.

The one-folder cutover model passed 17 synthetic checks on Bend 2.0.39. The
desktop suite matched across Bend, generated native CPU code and generated
JavaScript. The isolated migration suite also matched on the OptiPlex's
bundled Node runtime. The core suite passed 3,136 checks and
`bend PROOF.bend` checked the existing proof driver. These results do not
exercise Windows cutover, a real backup receipt, or a durable journal.

The OptiPlex exercised the top-level folder check with a separately
cross-compiled Windows Explorer helper, bundled Node and real S3 fixture
storage. All 33 native and 28 browser checks passed. The native check saw a
partially available placeholder without requesting its payload and counted a
junction without entering it. The browser displayed counts only after the
explicit check. The running OneDrive process stayed present. These are
bounded current metadata observations and cannot establish backup coverage.

The OptiPlex passed 39 native and 28 browser checks with the new one-file
recovery helper. The first copy attempt exposed a Windows reopen failure.
The passing helper opens the pinned path and compares the data handle's
volume and file ID with the metadata handle. A test copied a hydrated
placeholder without a download and independently verified the staged bytes.
Negative checks preserved an earlier copy and refused incomplete placeholders
and alternate data streams before producing an observation. The native helper
ran with test data, with no settings or OneDrive account changes.

The folder-tree probe passed 45 native and 28 browser checks on the
OptiPlex. It retained nested paths, Unicode names, empty files and empty
directories and reported the same SHA-256 as an independent hash of the
inventory. An overlong destination interrupted staging without a completion
marker. Junctions and incomplete placeholders were refused before creating
a bundle. The Windows helper was cross-compiled and run natively with
bundled Node and real S3 fixture storage. This is a local byte-tree staging
probe with no Windows cutover or restore step.

Writ Drive's **Create recovery copy** action was exercised on OPTIPLEX3000
under a disposable account. The browser called the real native helper for
a temporary Documents location and verified the resulting file against the
original. An earlier location was refused. The test restored the disposable
account's Documents setting, and the runner removed the temporary scheduled
task and disabled the account. The active OneDrive process stayed running.
Opening the copied files in an interactive Explorer window, a verified
cutover receipt, and live Microsoft sign-in remain separate acceptance work.

The recovery history build passed 45 native and 31 browser checks on the
OptiPlex. The review reopened a completed bundle from disk and omitted a
fixture directory without a completion marker. A separate app process
started after shutdown listed the completed copy, read its preserved test
bytes, and refused to open the incomplete bundle. The updated package
lifecycle probe also checks bundle and inventory retention after uninstall.

On the OptiPlex, the [checksummed Windows package from 715bb182](https://github.com/Spaceghost/writ/actions/runs/46319250249)
was installed, then given the updated recovery-history JavaScript in the
disposable profile. The installed app listed a real native bundle. The
uninstaller removed Writ with an Explorer view mounted and preserved that
bundle's payload and inventory. The active OneDrive process stayed present.

The current-content transport passed all ten OneDrive fixtures on the
OptiPlex's bundled Node runtime. The fixtures rejected a foreign drive,
different item, unsafe download URL and stale ETag before downloading.
They also rejected an intermediate replacement or loss of read access at
the post-download check. The Graph replies were synthetic. The result is a
private candidate and measured SHA-256, with provider qualification and
Writ content admission still open.
