# Directory and S3-compatible sync

## Purpose
Sync Windows file and folder trees through S3-compatible storage using
shared Bend reconciliation, exact byte verification, conditional publication and
recovery-preserving native effects. This public preview does not qualify a
protected Writ host or implement OneDrive account sign-in.

## Requirements

### Requirement: DSS-001 Shared reconciliation decisions

Bend SHALL compare retained base, local bytes and remote metadata for each
path. Distinct concurrent edits SHALL produce conflict and preserve both sides.
A same-version remote content mutation or rollback SHALL be rejected.

#### Scenario: Both clients edit one file

- **WHEN** local content and the remote version both changed from retained base
- **THEN** a distinct local candidate is not published over the remote edit
- **AND** the local edit remains recoverable.

### Requirement: DSS-002 Exact bounded artifacts

Bend SHALL bind the complete file length and SHA-256 to the transaction before
publication or remote application. The trusted native binding SHALL measure the exact
bytes of a retained file in bounded buffers. Direct Bend stream updates SHALL
check their offsets and final length. Failed or replayed acknowledgments SHALL
not advance the baseline.

#### Scenario: Upload exceeds one part

- **WHEN** a file needs multipart upload
- **THEN** the provider uses part sizes that cover the file within S3's part size and count limits
- **AND** the manifest advances only after confirmed completion or verification of an identical existing object
- **AND** an embedded completion error leaves the prior manifest available for retry.

#### Scenario: Remote bytes disagree with manifest

- **WHEN** a downloaded object's bytes fail the advertised digest
- **THEN** Bend refuses the native apply effect
- **AND** the local file is retained.

### Requirement: DSS-003 Atomic remote publication and local exclusion

The native binding SHALL publish only against the exact observed remote state
using conditional operations. It SHALL preserve local edits across apply races,
including replacement saves and target recreation, and retain recovery bytes.

#### Scenario: Target is recreated during remote apply

- **WHEN** another process creates the local target after its prior object moved to recovery
- **THEN** the downloaded replacement does not overwrite that new target
- **AND** the race is reported with both versions retained.

#### Scenario: Two clients publish from one catalog root

- **WHEN** two clients change paths after reading the same remote root
- **THEN** each stages immutable pages for its changed leaf and ancestor branches
- **AND** splits SHALL add pages as needed and preserve unrelated subtrees
- **AND** only the writer whose head PUT satisfies the observed ETag SHALL commit
- **AND** the losing client SHALL retain its local edit and reread the winning root before retrying.

#### Scenario: Upgrade a legacy manifest

- **WHEN** a client opens an existing WRITDIR1, WRITDIR2 or WRITDIR3 manifest
- **THEN** opening it SHALL leave the remote format intact
- **AND** the first publication SHALL pack the existing records and the admitted change into pages
- **AND** the format switch SHALL require the legacy manifest's exact ETag
- **AND** the paged head SHALL be distinguishable from every legacy format.

### Requirement: DSS-004 Native connection and directory capacity

The app SHALL provide S3 endpoint/bucket/prefix/region settings and store secret
credentials through the OS. Network transfers SHALL use HTTPS and reject
redirects. Namespace traversal, unsupported objects and capacity failures SHALL
retain data and produce visible errors.

#### Scenario: Credentials fail or network disconnects

- **WHEN** the configured endpoint rejects credentials or becomes unavailable
- **THEN** local edits remain on disk and the app reports the failed connection
- **AND** secrets are absent from logs, files and process arguments.

#### Scenario: A manifest grows with the folder

- **WHEN** a folder grows beyond 2,048 tracked paths or its catalog exceeds 4 MiB
- **THEN** the provider SHALL stream local records and page the remote directory within filesystem and S3 capacity
- **AND** namespace validation SHALL retain exact folded identities, live parent relationships and revision checks
- **AND** a fresh client SHALL fetch the pages reachable from the current head and verify their digests and ordering before file effects
- **AND** a returning client SHALL reuse verified cached pages and retrieve missing pages by digest
- **AND** an unavailable or damaged page with no verified local copy SHALL halt the import and preserve the previous listing.

#### Scenario: The directory index exceeds available memory

- **WHEN** the catalog and traversal queue exceed the provider's available memory
- **THEN** the provider SHALL page listing records, namespace lookups and pending work through private local storage
- **AND** the namespace monitor SHALL retain only the path being checked and its protocol state
- **AND** a failed import or checkpoint SHALL preserve the last acknowledged baseline
- **AND** the next scan SHALL reconstruct its work index from the bound baseline, current local observations and the remote manifest.
