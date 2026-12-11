# Directory/S3 preview traceability

Contract: [directory/S3 sync](../specs/directory-s3-sync/spec.md).
The [release record](../../verification/directory-s3-preview/README.md) and [catalog verification](../../verification/directory-capacity/README.md) identify the source and execution platform.
This ordinary Windows file-sync profile does not qualify a protected Writ host.

| Requirement | Implementation and executable evidence | Remaining scope |
| --- | --- | --- |
| DSS-001 | `writfs/DirectorySync.bend`; `DirectorySyncTests.bend` checks distinct edits, rollback, same-version mutation and exact base; native `Smoke.ps1` exercises offline edits, competing clients and stale ETags | No dedicated conflict-resolution UI; user files and remote versions are retained |
| DSS-002 | Retained-handle SHA-256, exact 64-bit comparisons and independent stream padding vectors. `DirectorySyncTests.bend` rejects truncated local rechecks, incomplete downloads and replay. | The [large-file record](../../verification/file-sizes/README.md) distinguishes model, transport and Windows coverage. |
| DSS-003 | `directory.hpp` retains handles across local recovery and installation. The [signed journal probe](../../verification/directory-journal/README.md) covers independent sibling writes, folded-name conflicts, both orders of child creation versus directory removal, legacy migration and checkpoint recovery. | Older generations remain in the bucket. Power-loss qualification remains open. |
| DSS-004 | 36 Bend namespace checks cover exact identities, live edges, revisions and directory removal. The [disk-index probes](../../verification/directory-index/README.md) exercise paging and crash recovery. The [journal tests](../../verification/directory-journal/README.md) cover paginated replay, damaged records, automatic checkpoints and a directory larger than process memory. | Local staging and index space grow with the folder. Native Windows and live S3/R2 acceptance for this revision remain pending. |

The HTTPS fixture stages each signed part, enforces ordered completion and
can return an error inside HTTP 200. The Windows smoke exercises retry, aborted
uploads and a short final part. The full Windows release record above belongs
to its tagged source. [Current large-file evidence](../../verification/file-sizes/README.md)
