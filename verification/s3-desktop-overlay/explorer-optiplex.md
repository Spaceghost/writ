# Windows Cloud Files read projection on the OptiPlex

On 2026-11-29, OPTIPLEX3000 running Windows build 26200 opened a nested
S3-backed file through a fresh Cloud Files root. The fixture used the pinned
SeaweedFS 4.53 server and bundled Windows Node 22.23.4. The Windows provider was
cross-built for x86-64 with Zig 0.16.0, using Microsoft's published Cloud Files
declarations and imported Windows system APIs. The executable SHA-256 was
`35bed27fb0d3f675ade4de64bb73ead7299460c93b82d871a1b6225fb4651ec1`.

The fixture exercised four new Windows cases in the 28 passing native checks:

- Listing the native placeholder reports the file size and fetches no S3 bytes.
- A normal Windows file open through `System.IO.File.ReadAllBytes` hydrates the
  exact S3 payload.
- A concurrent S3 replacement after listing makes Windows refuse the old
  placeholder. The requested revision reaches Bend and no stale S3 bytes are
  downloaded.
- Unregistration leaves the fully hydrated file readable as an ordinary file.

The bundled Node/libuv open path returned `UV_UNKNOWN` for a cloud-only file
before the provider got a callback. The Windows test therefore uses a separate
PowerShell process for the actual open while the broker stays responsive. This
records Windows filesystem behavior without claiming interactive Explorer or
Notepad acceptance.

The initial package probe registered a fresh root through a private, bounded
stdio bridge and removed its registration at graceful exit.

## Dashboard and interrupted cleanup

The subsequent OptiPlex run used a cross-build of the lifecycle provider with
SHA-256 `20a448f1b8cade43765f5d9d3f696895e22e2274e30575c210d369b0a5bfa098`.
It passed 30 native storage checks and 17 browser checks. The Windows dashboard
showed **Browse online files** and its authenticated action registered a native
root. A second request opened the same root. The browser harness suppresses
automatic Explorer launch and verifies the resulting native paths.

The fixture forced the native provider to terminate, verified that Windows
refused cleanup for a mismatched registration identity, then recovered the
abandoned projection using the original lease. The hydrated file survived
as an ordinary file. The browser fixture separately stopped Writ Drive with
an active online view and verified that the recovery lease was removed.

## Refresh without losing downloads

The next OptiPlex fixture passed 31 native storage checks and 18 browser
checks. It mounted a view, downloaded a file, published an additional file
from another client, and refreshed through Writ. The new view listed the
additional file and the earlier downloaded file remained readable in the
previous view. The browser verified that its Refresh action changes which
native folder the next **Browse online files** action opens.

Automatic refresh within an open Explorer window, interactive
Explorer/Notepad checks, writeback, Linux parity, and OneDrive remain open.

## Installer and uninstall with an active online view

The OptiPlex installed the exact Windows package from GitHub Actions
run [46313347566](https://github.com/Spaceghost/writ/actions/runs/46313347566)
at source `a2ee021da57c2b5d12371b713aa0c86a23782752`. Setup SHA-256 was
`0730a27c535fd56bdfdb65a97d3b70fc175484f3cafda645f5962160626fc28b`.
The disposable standard-user run started the installed Writ Drive, connected
to SeaweedFS, hydrated one placeholder through Windows, and left a second
one online only. With the projection still mounted, Uninstall removed the
app and online-only placeholder, cleared the recovery lease, and retained
both the hydrated S3 bytes and an ordinary working file. These install actions
used silent Setup. The existing console session's OneDrive continued running.

Hosted run [46314105459](https://github.com/Spaceghost/writ/actions/runs/46314105459)
failed before installing. The tray fixture had already used default Writ paths,
and the installer probe correctly refused a used profile. The workflow now
runs the installer probe first while the same S3 fixture is still available.

## Folder sale drafts and recovery through uninstall

OPTIPLEX3000 installed the exact Windows package from
[run 46326851827](https://github.com/Spaceghost/writ/actions/runs/46326851827),
source `84c5881d08624de8a0de27aa8521bf7cc9eb8d63`. The Setup SHA-256 was
`b5b1780a339660cfaa8482ef0139907182cff61b6c36dfe8ed25956fd8ca24aa`.
The automation used a disposable standard-user profile and checksum-verified
packages from the development branch.

Silent Setup skipped the OneDrive review with the task selected. The installed
app started with an empty profile, connected to the fixture, showed the
completed recovery copy, and saved and reopened the exact two-file folder
auction draft. It hydrated one S3 placeholder and left the other online only.
Uninstall stopped the app, removed its binaries and the online-only entry,
and cleared the projection lease. It preserved the ordinary working file,
the hydrated file, the recovery bundle and the saved price draft. The existing
OneDrive process stayed running and the disposable account was disabled after
the run.

The native Windows and Linux package jobs both passed for this source.
An earlier Linux run, [46325422178](https://github.com/Spaceghost/writ/actions/runs/46325422178),
caught a nested path overflowing a narrow Activity row. The subsequent packages
passed the narrow browser check after allowing long paths to wrap.
