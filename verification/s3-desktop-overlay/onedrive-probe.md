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
