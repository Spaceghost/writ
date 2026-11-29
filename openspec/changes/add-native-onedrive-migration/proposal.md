## Why

An owner who keeps Documents in OneDrive should be able to install Writ, connect
that same drive, open a cloud-only document in Explorer, and decide whether
Writ should take over the selected folders. Today Writ's Windows package can sync
an S3-compatible folder and exercise a local Cloud Files demo. It cannot connect
to a OneDrive account or safely take over a OneDrive-managed folder.

## What Changes

- Add an opt-in route from Windows setup to an in-app migration review.
- Connect to OneDrive through Microsoft Graph using delegated desktop sign-in.
- Present selected OneDrive folders in a separate Writ Cloud Files root and
  preview the cutover before changing any existing folder or client settings.
- Preserve local work, remote revisions and a recovery record through cutover,
  restart, rollback and uninstall.

## Impact

Affected capabilities are the Windows desktop application, remote workspace
filesystem presentation and the proposed OneDrive migration capability.
Microsoft OAuth identifies the remote account, the Windows host attests native
facts, and Bend decides what Writ may read, write, switch or restore. The native
integration performs admitted effects and supplies verified results.
