# Durable publication design

## Context

Backplane.commit produces updated pure state and a scoped intent. The host still must durably consume authorization and publish the exact artifact without crash windows or duplicate spending.

## Goals and boundaries

Implement the requested capability while preserving existing admission and verification. Policy and authority logic stay in Bend. This change does not imply that external dependencies or the entire host OS are implemented in this repository.

## Decisions

### One durable authorization point

Use a transaction or durable outbox to record the accepted intent, exact sealed artifact, output policy, session transition, and ledger consumption together. No output is exposed before this record is durable.

The live binding checks the pinned bootstrap head against an absent outbox,
or the complete previous acknowledgement against a witnessed outbox. It
runs preparation against the monitor's current inputs and installs the
exact record and sealed artifact using the observed storage cookie. The
witness advance follows the synced install. Delivery starts only after
Bend confirms the record against a fresh witness observation. A failure
between these steps requires reconciliation before another transaction.

### Current authority at commit

Immediately before that authorization point, obtain current state and rerun all backplane/facade checks. Revocation ordered before the commit blocks it; later revocation does not retroactively erase an already committed record.

For a dispatched provider, preparation first resolves the worker input and
checks the sealed output against that plan. A distinct reader supplies an
independently authenticated session and descriptor through the monitor.
Preparation resolves that descriptor at the same commit time, requires
read, write and execute rights for the same plan, and checks the normal
reader identity and capability in the DataOS gate. The provider's execution
grant alone cannot authorize publication as the reader.

### Idempotent physical publication

Key delivery and receiver deduplication by invocation and artifact identity. Recovering the outbox resumes the same intent rather than rerunning authorization against copied old state. Exactly-once external visibility is claimed only for a sink that supports the required idempotency protocol.

The private Linux slot retains the full record and sealed artifact in one
create-only operation. A trusted monitor selects the directory for the
composite event key. Bend checks the registered destination, exact delivery
and signed head before producing an install effect. A retry re-observes the
slot and returns the same receipt only after matching the witnessed record
and the stored artifact digest. The sender must recover or finish this
delivery before permitting a successor to advance the current-head witness.
The slot binding covers the current record. Reading historical versions
requires a separately authorized reader with durable record authentication.

At cold start, the binding resumes a witnessed record using a trusted fresh
host. The outbox provides the sealed bytes when the worker is gone. The
native helper compares the exact admitted record and digest again on the
open snapshot before copying any payload into the receiver. An outbox
record that the witness has yet to confirm requires separate reconciliation.
A local record alone cannot advance the witness during recovery.

### Protected metadata

Persist source-origin records, operation rights, confidentiality/integrity labels, schema, and artifact identity inseparably from output. Object names, existence, length, and audit references receive their own appropriate access policy.

### Rollback resistance

Monotonic authority/replay state must survive recovery. Recovery from a backup with uncertain high-water marks disables new publication until reconciled with an authoritative witness.

### Signed current-head observation

The monitor pins the witness key and a store identity. Each query uses a
fresh, unpredictable, single-use challenge. The witness signs a transcript
with the `WRITWIT1` domain tag, store identity, challenge, epoch, revision
and digest. The digest is SHA-256 of the canonical publication record.
The signed record binds its artifact digest and parent head. The native
outbox cookie tracks local replacement and remains separate from this digest.

A cold read must verify the signature against its currently pending
challenge and match the record bytes to the signed digest before decoding
the record for recovery. The monitor consumes the challenge on any reply
and treats a mismatch as unknown.

The Linux witness runner loads its store identity and head from private
storage. An advance takes a complete canonical record from the trusted
commit caller. Bend derives the successor only when the record names the
exact current parent. The native store compares against the observed storage
cookie, installs the new head and synchronizes storage. A lost reply can be
retried against that exact record as long as it is still current. Observation
starts from the stored head and signs it for the supplied challenge.

The launcher provides the private witness storage and key. Deployment must
put them outside the publication outbox's rollback domain, authenticate the
commit caller and serialize all relevant authority changes through the
witness. The local process runner requires a trusted launcher and leaves
remote transport and commit serialization to that integration.

## Risks and trade-offs

A storage or network sink may not offer idempotent delivery. Such a sink needs an acknowledged deduplication protocol or remains unsupported for exactly-once publication; a local log alone is not enough. Crash recovery must never reuse a paid receipt.

## Migration and rollback

Introduce the capability behind explicit versioned registration. Admit no protected work until acceptance evidence exists. On rollback, disable new work, reconcile in-flight records through their original scopes, and preserve consumed receipts and authority epochs. Never fall back to an unchecked output path.
