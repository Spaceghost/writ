# Directory and S3-compatible sync

## Purpose
Sync Windows file and folder trees through S3-compatible storage using
shared Bend reconciliation, exact byte verification, conditional publication and
recovery-preserving native effects. This public preview does not qualify a
protected Writ host or implement OneDrive account sign-in.

## Requirements

### Requirement: DSS-001 Shared reconciliation decisions

Bend SHALL compare retained base, local bytes and remote metadata for each
path. Divergent concurrent edits to the same path SHALL produce a conflict and preserve both sides.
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
- **AND** the file revision advances only after confirmed completion or verification of an identical existing object
- **AND** an embedded completion error leaves the prior revision available for retry.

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

#### Scenario: Independent changes from one checkpoint

- **WHEN** two clients edit distinct files or create distinct siblings from the same open checkpoint
- **THEN** each SHALL be able to publish its own immutable path revision without writing a shared object
- **AND** each SHALL confirm the checkpoint generation before acknowledging its edit
- **AND** another client SHALL discover both revisions before the next checkpoint.

#### Scenario: Two writers claim the same successor

- **WHEN** two writers propose the same next revision of a Windows-folded path
- **THEN** the service SHALL atomically admit at most one create at that revision slot
- **AND** the unsuccessful writer SHALL retain its local edit for reconciliation against the winner.

#### Scenario: The first child races with directory removal

- **WHEN** a client deletes or replaces a live directory while another adds its first child
- **THEN** the remover SHALL seal the generation and recheck the directory and its live children
- **AND** a confirmed child SHALL veto the removal
- **AND** a child that misses an accepted removal SHALL receive no acknowledgment against the old generation.

#### Scenario: A checkpoint publisher stops

- **WHEN** a client stops after sealing a generation
- **THEN** another client SHALL be able to finish a whole-folder checkpoint containing all previously acknowledged changes
- **AND** it SHALL publish against the exact sealed ETag and open a new generation.

#### Scenario: Upgrade a legacy manifest

- **WHEN** a client opens a flat WRITDIR1 through WRITDIR3 manifest or a paged WRITDIR4 root
- **THEN** opening it SHALL leave the remote format intact
- **AND** the first publication SHALL preserve prior revisions, tombstones and file sizes in a whole-folder checkpoint
- **AND** the format switch SHALL require permission to list journal revisions and the legacy manifest's exact ETag
- **AND** stale writers SHALL be unable to replace the new checkpoint using their earlier precondition.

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
- **AND** a fresh client SHALL verify the reachable checkpoint pages and replay just the current generation, following listing pagination
- **AND** a returning client SHALL reuse verified pages and revisions from its private cache
- **AND** an incomplete revision chain or an unavailable or damaged object with no verified copy SHALL preserve the previous listing
- **AND** a checkpoint SHALL reuse unchanged subtrees.

#### Scenario: The directory index exceeds available memory

- **WHEN** the catalog and traversal queue exceed the provider's available memory
- **THEN** the provider SHALL page listing records, namespace lookups and pending work through private local storage
- **AND** the namespace monitor SHALL retain only the path being checked and its protocol state
- **AND** a failed import or checkpoint SHALL preserve the last acknowledged baseline
- **AND** the next scan SHALL reconstruct its work index from the bound baseline, current local observations and the remote manifest.
