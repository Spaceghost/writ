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
- **THEN** local and remote catalog I/O SHALL stream the records within filesystem and S3 capacity
- **AND** namespace validation SHALL retain exact folded identities, live parent relationships and revision checks
- **AND** a multipart manifest replacement SHALL require the observed ETag at completion
- **AND** a lost comparison SHALL preserve the winning manifest.

#### Scenario: The directory index exceeds available memory

- **WHEN** the catalog and traversal queue exceed the provider's available memory
- **THEN** the provider SHALL page listing records, namespace lookups and pending work through private local storage
- **AND** the namespace monitor SHALL retain only the path being checked and its protocol state
- **AND** a failed import or checkpoint SHALL preserve the last acknowledged baseline
- **AND** the next scan SHALL reconstruct its work index from the bound baseline, current local observations and the remote manifest.
