# Writ files and rules

Copy a client document to an approved archive, refuse its export to a public-only
destination before any destination payload is sent, then restore an older draft
without dropping a restriction added later. This app exercises those Writ rules
against actual S3 storage and ordinary desktop files.

This is an evaluation profile for a trusted local workspace owner, using public
sample data. It is not a protected desktop or authenticated multi-organization
issuer. The shared app has a local browser interface and an ordinary working
folder on Linux and Windows. Windows also offers **Browse online files**, a
read-only Cloud Files snapshot of the currently readable S3 workspace. Open a
file from the dashboard to edit and sync it. Linux uses the ordinary folder.
The separate Windows tray/folder-sync app and local Cloud Files/FUSE canaries
remain included. Their storage formats and qualification are separate.

Select a storage connection to browse its folders. Use the folder path to
return to a parent. **Add files** uploads into the folder you have open.
Open the **Actions** button on a file or folder, or right-click its row, and
choose **Set price**. A file draft covers that exact version. A folder draft
shows its included files and revisions before saving. The open folder's
toolbar also has **Set folder price**. Choose a fixed price, a minimum for
offers, or an auction reserve with a one-, three-, or seven-day duration.
Adding a file or changing
a member's revision creates a different snapshot. Saving a draft leaves file
rules in place. The
[x402 proposal](../../../openspec/changes/add-x402-checkout/proposal.md)
describes the pending paid workflow.

To try a single public file sale, [link a dedicated Drive to Writ Exchange](../exchange/README.md#link-an-existing-writ-drive).
The trusted operator maps an owner to a read-only source. The owner chooses
the listing terms separately. The test exchange never publishes a private
price draft. It checks the current S3 revision and its rules before delivery.

## Preview a move from OneDrive on Windows

Select **Review a move from OneDrive (preview)** during setup, or choose
**Review OneDrive** in Writ Drive. With a Microsoft registration configured,
sign in to see the drive type and owner when Microsoft provides them, the
number of files and folders, and the names of top-level folders. Expand the
top-level files or a folder to preview up to 20 names. The review also shows
where Windows currently points Desktop,
Documents and Pictures, even before sign-in. OneDrive keeps syncing while you
review its inventory. Moving folders and mounting OneDrive in Explorer remain
in development.

Choose **Check sync providers and files** to see the Cloud Files provider
Windows reports for each folder. For example, a plain folder named
`OneDrive` can show **No Cloud Files provider found**. The same check counts
top-level placeholders that are incomplete or have yet to be marked in sync,
and skips links. The provider status and file attributes describe what Windows
reported at the time of the check. A backup and comparison are separate steps.

Choose a folder under **Back up a folder from this PC** and select
**Create recovery copy**. After verification, the copy appears under
**Recent recovery copies**, where you can open its files even after Writ
restarts. Writ saves the bundles under `%LOCALAPPDATA%\WritDrive\Recovery`
and leaves the original folder in place. Windows Setup keeps that directory
when uninstalling Writ. The preview can copy locally available files, up to
4,096 entries and 1 GiB in total.

Choose **Check changes** beside a recovery copy to see whether files or
folders were added, removed, or changed. Writ reads local contents to catch
edits that keep the same file size. If the original folder matches its saved
inventory, Writ also checks the copy for changes. Online-only items must
already be available on this device. The check leaves both folders in place.

After signing in, choose a recovery copy and a OneDrive folder under
**Compare a saved folder with OneDrive**. To choose a folder such as
`Archive / Pictures`, select **Archive**, choose **Browse inside**, and
select **Pictures**. The review displays the full selected path. If you
changed a document without changing its length, Writ still counts it as different.
The review shows matching items, changed items and items present on only one
side. Writ checks the Windows folder and recovery copy again before it shows
the result. Sign in again if the inventory expires or OneDrive changes during
the review. The comparison preview can check up to 128 same-path files and
128 MiB of cloud content in one run.

Use **Restore a file** to recover one missing file into its original folder.
Choose the saved file and select **Restore missing file**. Writ checks the
saved inventory and file bytes and requires the original Windows folder and
parent to still be present. If a file already occupies that name, it stays
in place. A restored file gets a new Windows file identity.

To enable sign-in for a development build, launch Writ Drive with
`WRIT_ONEDRIVE_CLIENT_ID` in its environment. Restart Writ Drive if it is
already running so it can read the new setting.

## OneDrive connection probe for development

The Windows package includes a one-shot Graph probe for testing a public-client
registration. It opens Microsoft sign-in and reports metadata observations
without listing names or retaining tokens. Configure a desktop registration
that accepts the accounts you intend to test and the redirect URI
`http://localhost/onedrive/callback`. The probe requests delegated
`Files.Read`. Run the following command from the extracted Windows package.

```powershell
.\node.exe .\drive\OneDriveProbe.mjs <application-client-id>
```

On a disposable account, add `--create-test-copy` to exercise the write
transport. This requests separate delegated `Files.ReadWrite` consent and
creates one short `Writ-test-…txt` file in the selected drive's root. The
probe prints the generated name so you can find it, including if the remote
outcome could not be confirmed. The file stays in OneDrive for inspection.
The default dashboard review continues to request `Files.Read`.

The fixture suite, `node --test OneDriveTests.mjs` from this source directory,
checks actual loopback callback handling and simulated Graph responses.
Live account acceptance and managed OneDrive syncing remain open.

[Microsoft redirect URI registration](https://learn.microsoft.com/en-us/entra/identity-platform/reply-url)

## Try the actual workflow

Launch `WritDrive.exe` on Windows (Start menu: **Writ Drive**) or
`./writ-linux` on Linux. The installer adds a Linux application launcher. The
complete portable package includes Node and the generated Bend modules.

1. Connect an S3-compatible endpoint, bucket, region and dedicated prefix. Enter
   credentials in the local connection form. Cloudflare R2 uses its account S3
   endpoint and region `auto`. The app probes conditional writes using one fresh
   temporary object; it refuses endpoints that ignore those conditions.
2. Give this destination permission to receive private and approved-region files.
   Add a second destination approved for public files only. Different providers,
   buckets or prefixes can be used; test with public sample data initially.
3. Select the private destination and choose **Try with sample files**. The
   public bytes are authored in `examples/drive/Samples.bend` and written to
   actual storage. Browse the file list without downloading file payloads.
4. Select `Examples/project-notes.txt` and copy it to the public-only destination.
   The app explains the refusal; Activity records it. Copy to an approved
   destination and inspect the original source retained on the new version.
5. Choose **Open in desktop app** or **Keep offline**. Edit the actual file under
   `~/Writ Drive/<connection-id>/` in a normal editor. The watcher checks every
   five seconds and publishes admitted changes with verified readback.
6. Add the approved-region restriction, then restore an earlier version. The
   historical bytes return while both private and region restrictions remain.
   **Open separate copy** leaves the current version unchanged.

On Windows, **Browse online files** opens Explorer with the current catalog
without downloading file contents. Opening a placeholder retrieves and verifies
the requested revision. A replacement or disabled source can make an old
placeholder fail. Choose **Refresh**, then **Browse online files**, for a new
view. Earlier downloaded files stay under `Writ Online`. Writ stops the
provider and removes its registration on quit or uninstall. Downloaded files
remain under `Writ Online` in your user folder. Writ retries interrupted cleanup
only for a matching recorded registration and retains uncertain local files.

Approvals are declarations by the workspace owner, not detection of S3 ACLs,
proof of physical residency, or a compliance guarantee. Ordinary desktop apps
can read downloaded files; copying them outside Writ is outside this profile.
No claim of arbitrary-worker confinement is made.

## Storage, recovery and limits

The first connection stores the authoritative `catalog.json` (a versioned text
format, despite the suffix). Additional connections store their own immutable
payloads. Preserve access to the first connection. A new device can connect to
the same first prefix and reconstruct history and policy without downloading
payloads; it must supply credentials for the other bindings it will use.

The catalog contains references to earlier records, not serialized caller-made
policy. Bend reconstructs full `OutputPolicy` origins and checks exact expected
versions. Every publication passes the existing capability-to-commit path, is
reserved by catalog ETag compare-and-swap, writes an immutable payload, reads it
back and confirms the exact version/size/digest. One pending operation serializes
the workspace. Configuration changes wait for it. Retry/reconcile completes
that original intent; uncertain outcomes do not become fresh overwrites.

The private candidate is flushed before reservation. Process termination after
reservation is recoverable by a new process. Competing local edits remain in
place with a conflict status. Cloud replacement first retains the old local
inode in Recovery; a new working file is created exclusively. The app preserves
locally removed files in cloud history and reports their local absence. Automatic
remote deletion, folder renames, conflict-resolution choices and history pruning
are not implemented in this shared profile. Keep a separate copy of a conflict
before explicitly choosing the cloud version. Power-loss behavior is unqualified.

Bounds: 64 MiB per file, 512 retained versions per workspace, 16 connections,
128 retained origin rules per version, 256 activity entries and 2,048 files per
working-folder scan. Repeated restores can reach the origin bound sooner.
Portable names are printable ASCII, at most 512 characters overall and 120 per
component. Windows reserved names, case aliases, ancestor-file collisions,
symlinks and linked working directories are rejected. Empty directories do not
produce cloud records. UI import lists at most 500 objects; narrow the prefix
for additional objects. Imports preserve the original object and pin its ETag.

Credentials and app state live under `%LOCALAPPDATA%\WritDrive` on Windows or
`${XDG_DATA_HOME:-~/.local/share}/WritDrive` on Linux. Windows protects the
credential file with DPAPI CurrentUser; Linux requires owner-private directories
and mode 0600 files. Status, activity and published evidence omit credentials.
The browser control service binds loopback only, validates Host and mutation
Origin, and uses an HttpOnly SameSite cookie established by the native launcher.
There is no arbitrary shell-command or policy-record input endpoint.

Closing the browser leaves the watcher running. **Quit Writ** stops it;
`WritDrive.exe --stop` or `./writ-linux app --stop` does the same. Installers stop
the app before removing its files and retain working data and recovery. The
Windows tray application's independent **Quit Writ** controls that older app;
use the files-and-rules Quit button for this workspace.

## Source and trust inventory

| Source | Boundary and responsibility |
| --- | --- |
| `writfs/drive/Authority.bend` | Standing local-owner profile; full origin preservation; existing `DataOS.commit_from_capability` is the release gate. No external grant issuer. |
| `writfs/drive/Model.bend` | Connection identity, portable paths, immutable records, reconstruction, version expectations, pending reservation and exact confirmation. Public entry points: `empty`, `configure`, `reserve`, `confirm`, `load_file`, `readable`, `dump`, `provenance`, `samples`; remaining exports support those functions. |
| `writfs/DirectorySync.bend`, `lib/Sha256Stream.bend` | Shared reconciliation decision and streaming payload digest verification. |
| `policy.mjs` | Mechanical primitive codec and Bend calls. Canonical serialization must round-trip exactly. No reconstructed native policy or native admission path. |
| `s3.mjs` | SigV4 HMAC/SHA crypto, bounded HTTP(S), ETags and XML transport; no redirects, TLS downgrade or unconditional catalog fallback. |
| `broker.mjs` | Local-owner configuration, private files, snapshots, S3 effects, durable observations and fixed Windows open, DPAPI and known-folder calls. The review displays configured paths only. Native observations used by policy are translated into Bend inputs. No confined-worker claim. |
| `app.mjs` | Bounded loopback control requests, private process session, singleton and watcher lifetime. APIs name files and operations, not authority contexts. |
| `launcher.cpp`, Linux `public-sync/provider.cpp` | Native process launch into the same packaged app; no policy decisions. Windows uses hidden `CreateProcessW`; Linux uses literal `execl`. |
| `explorer.mjs`, Windows `cloud-files/explorer.cpp` | Windows Explorer read projection. The bridge sends a bounded snapshot of currently readable revisions via private stdio. The native process creates placeholders and releases verified bytes through Cloud Files. A private lease binds cleanup to one native registration. The review queries the provider through an attributes-only directory handle and counts immediate Windows file attributes for display. It passes no provider handle or credential to the browser. Native recovery probes stage a file or bounded folder tree in a new private directory and verify bytes before recording an observation. The read-only comparison reports differences against that observation and, when the source still matches, against the staged tree. |
| `OneDriveProbe.mjs`, `onedrive-auth.mjs`, `onedrive.mjs` | One-shot system-browser sign-in and Graph I/O. The desktop review keeps its read token and inventory in memory for up to five minutes. The browser receives display data, an opaque review key and comparison counts. Signed download and upload URLs receive no Graph bearer. The opt-in write probe creates a distinct synthetic file, requires conflict failure, and independently compares the current item's bytes and revision. |
| `ui/*` | Presentation and requests only. These controls are not authorization. |
| `Smoke.mjs`, `BrowserSmoke.mjs`, `Lifecycle.mjs`, `S3Fixture.py`, `fixture-pins.json`, `browser-tools/*` | Native S3/disk/process/browser/installer probes. SeaweedFS and the Playwright probe dependency are pinned with integrity hashes. They are test infrastructure, not shipped runtime dependencies or Writ reference policy services. |

The OS, same-account broker/configuration, packaged runtime, S3 service's
conditional semantics and protected catalog credentials are trusted. A writer
with direct catalog access can replace owner-controlled history; this is not an
untrusted-storage authentication protocol. Filename/hash identity does not
authenticate a human or a native process. No payment or declassification profile
is implemented. Local credentials, generated policy/binaries and fixture data
stay outside the source tree.

## Validation

Use pinned Bend 2.0.39, generate outside the checkout, and run
`bend writfs/drive/Tests.bend`, its generated native CPU executable, root
`bend Tests.bend`, and `bend PROOF.bend`. The release generator compares repeated
policy output; packaged Windows and Linux Node execute the generated tests.

`Smoke.mjs POLICY_DIR PRIVATE_CONNECTION_JSON NEW_EVIDENCE_DIR` exercises actual
signed S3 calls, file edits, denial before destination payload, copy provenance,
current-rule restoration, competing clients, corrupted policy decoding, revoked
sources, process termination/recovery, exact-ETag import and local removal.
`S3Fixture.py --package PACKAGE --output NEW_PRIVATE_DIR --logs EVIDENCE_DIR`
provisions the pinned real service and runs this probe with the packaged Node.
Raw fixture credentials/server logs are never published. `BrowserSmoke.mjs`
drives the actual controls against that service; `Lifecycle.mjs` checks native
launch and uninstall byte retention in unused account paths.

CI installs the locked browser-probe tools outside the checkout with scripts
disabled, then passes `--playwright PATH_TO_INDEX_MJS` to the fixture driver.
The probe uses the runner's installed Edge on Windows and Chrome on Linux and
records the observed browser version; no browser is bundled in Writ. Screenshots
are taken after the connection form is cleared, and navigation errors redact
local session bearers as well as storage credentials.

The contract and remaining shell-integration work are in
`openspec/changes/add-s3-desktop-overlay/`; evidence is tracked in
`verification/s3-desktop-overlay/`. Passing this evaluation profile does not
complete any protected-host qualification.
