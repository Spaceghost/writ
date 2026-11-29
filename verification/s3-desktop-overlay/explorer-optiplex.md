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

The package probe registers a fresh root through a private, bounded stdio bridge
and removes its registration at graceful exit. This proof covers a read
projection only. Dashboard start/stop, crash or abandoned-root recovery,
writeback, Linux parity, and OneDrive are open.
