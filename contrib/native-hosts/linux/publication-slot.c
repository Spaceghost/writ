#define _GNU_SOURCE
#include "publication-outbox.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

/* Launcher-owned directory on fd 3. Only install needs a sealed fd 4.
   The slot can be created once. The caller interprets its record in Bend. */
enum { DIR_FD = 3, ARTIFACT_FD = 4, DIGEST = 32, RECORD_LIMIT = 65536 };
enum { FAILED = 1, MISSING = 3, CONFLICT = 4 };

static int read_record(const struct writ_outbox_snapshot *snapshot, unsigned char *record)
{
    if (snapshot->record_length > RECORD_LIMIT) return -1;
    size_t length = (size_t)snapshot->record_length;
    for (size_t offset = 0; offset < length;) {
        ssize_t got = pread(snapshot->file, record + offset, length - offset,
                            snapshot->record_offset + (off_t)offset);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) return -1;
        offset += (size_t)got;
    }
    return 0;
}

static size_t read_request(unsigned char request[DIGEST + RECORD_LIMIT + 1])
{
    size_t length = fread(request, 1, DIGEST + RECORD_LIMIT + 1, stdin);
    if (ferror(stdin) || length <= DIGEST || length > DIGEST + RECORD_LIMIT) return 0;
    return length - DIGEST;
}

static int observe(const struct writ_outbox_snapshot *snapshot, const unsigned char *record)
{
    if (fwrite(snapshot->artifact_digest, 1, DIGEST, stdout) != DIGEST ||
        fwrite(record, 1, (size_t)snapshot->record_length, stdout) != snapshot->record_length ||
        fflush(stdout)) return FAILED;
    return 0;
}

static int copy_artifact(const struct writ_outbox_snapshot *snapshot, const unsigned char *record)
{
    unsigned char request[DIGEST + RECORD_LIMIT + 1];
    size_t length = read_request(request);
    if (!length || length != snapshot->record_length || memcmp(record, request + DIGEST, length))
        return CONFLICT;

    int artifact = writ_outbox_restore_artifact(snapshot, request);
    if (artifact < 0) return FAILED;
    unsigned char chunk[65536];
    int status = 0;
    for (;;) {
        ssize_t got = read(artifact, chunk, sizeof chunk);
        if (got < 0 && errno == EINTR) continue;
        if (got < 0 || (got > 0 && fwrite(chunk, 1, (size_t)got, stdout) != (size_t)got)) {
            status = FAILED;
            break;
        }
        if (!got) break;
    }
    close(artifact);
    if (fflush(stdout)) status = FAILED;
    return status;
}

static int read_slot(int copy)
{
    struct writ_outbox_snapshot snapshot;
    int status = writ_outbox_read(DIR_FD, &snapshot);
    if (status < 0) return FAILED;
    if (!status) return MISSING;
    unsigned char record[RECORD_LIMIT];
    status = FAILED;
    if (!read_record(&snapshot, record))
        status = copy ? copy_artifact(&snapshot, record) : observe(&snapshot, record);
    close(snapshot.file);
    return status;
}

static int install(void)
{
    unsigned char request[DIGEST + RECORD_LIMIT + 1], cookie[DIGEST];
    size_t length = read_request(request);
    if (!length) return FAILED;
    int status = writ_outbox_install(DIR_FD, NULL, request + DIGEST, length, ARTIFACT_FD, request, cookie);
    if (status < 0) return FAILED;
    return status ? 0 : CONFLICT;
}

int main(int argc, char **argv)
{
    if (argc == 2 && !strcmp(argv[1], "observe")) return read_slot(0);
    if (argc == 2 && !strcmp(argv[1], "copy")) return read_slot(1);
    if (argc == 2 && !strcmp(argv[1], "install")) return install();
    return FAILED;
}
