#ifndef WRIT_PUBLICATION_OUTBOX_H
#define WRIT_PUBLICATION_OUTBOX_H

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

struct writ_outbox_snapshot {
    int file;                      /* caller-owned, read-only snapshot */
    uint64_t generation;           /* local storage generation */
    off_t record_offset, artifact_offset;
    uint64_t record_length, artifact_length;
    unsigned char artifact_digest[32];
    unsigned char cookie[32];     /* SHA-256 of the whole native container */
};

/* dirfd names a private directory owned by the supervisor. All cooperating
   processes must use this API for the directory. An open snapshot remains
   pinned to its generation across replacement. Returns 1 with a synced
   snapshot, 0 when no outbox exists, or -1 if the observation failed. */
int writ_outbox_read(int dirfd, struct writ_outbox_snapshot *snapshot);
int writ_outbox_read_candidate(int dirfd, struct writ_outbox_snapshot *snapshot);

/* Store the caller's canonical record and the sealed artifact in one private
   file. The caller supplies the artifact digest from its authorization.
   Expected is the last observed cookie, or NULL for an unborn outbox.
   Returns 1 after syncing file and directory, 0 when the comparison fails,
   or -1 when the caller must re-observe. A failed return leaves *cookie
   untouched. These calls provide storage observations. The caller must
   authenticate the record and reconcile the independent authority witness. */
int writ_outbox_install(int dirfd, const unsigned char expected[32],
                        const void *record, size_t record_length, int artifact,
                        const unsigned char artifact_digest[32], unsigned char cookie[32]);

/* Durably stage one candidate while retaining the previous current record.
   A candidate is never overwritten. After the independent witness confirms
   it, promote compares both observed cookies and moves it to current. */
int writ_outbox_stage(int dirfd, const unsigned char expected[32],
                      const void *record, size_t record_length, int artifact,
                      const unsigned char artifact_digest[32], unsigned char cookie[32]);
int writ_outbox_promote(int dirfd, const unsigned char expected[32], const unsigned char candidate[32]);

/* Copy the artifact into a new non-executable sealed file at offset zero.
   Expected comes from the authenticated publication record. The descriptor
   is owned by the caller after success. */
int writ_outbox_restore_artifact(const struct writ_outbox_snapshot *snapshot, const unsigned char expected[32]);

#endif
