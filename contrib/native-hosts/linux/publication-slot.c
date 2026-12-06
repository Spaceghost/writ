#define _GNU_SOURCE
#include "publication-channel.h"
#include "publication-outbox.h"

#include <errno.h>
#include <stdio.h>
#include <string.h>
#include <unistd.h>

/* Launcher-owned directory on fd 3. Install takes a sealed artifact on fd 4.
   Recover takes a private source directory there instead. The caller
   interprets the record in Bend before requesting a native effect. */
enum { DIR_FD = 3, SOURCE_FD = 4, DIGEST = 32, RECORD_LIMIT = 65536 };
enum { FAILED = 1, MISSING = 3, CONFLICT = 4 };
enum read_mode { OBSERVE, COPY, SNAPSHOT };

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

static int observe(const struct writ_outbox_snapshot *snapshot, const unsigned char *record, int with_cookie)
{
    if (with_cookie && fwrite(snapshot->cookie, 1, DIGEST, stdout) != DIGEST) return FAILED;
    if (fwrite(snapshot->artifact_digest, 1, DIGEST, stdout) != DIGEST ||
        fwrite(record, 1, (size_t)snapshot->record_length, stdout) != snapshot->record_length ||
        fflush(stdout)) return FAILED;
    return 0;
}

static int matches(const struct writ_outbox_snapshot *snapshot, const unsigned char *record,
                   const unsigned char *request, size_t length)
{
    return length == snapshot->record_length && !memcmp(record, request + DIGEST, length) &&
           !memcmp(snapshot->artifact_digest, request, DIGEST);
}

static int copy_artifact(const struct writ_outbox_snapshot *snapshot, const unsigned char *record)
{
    unsigned char request[DIGEST + RECORD_LIMIT + 1];
    size_t length = read_request(request);
    if (!matches(snapshot, record, request, length)) return CONFLICT;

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

static int read_slot(enum read_mode mode, int candidate)
{
    struct writ_outbox_snapshot snapshot;
    int status = candidate ? writ_outbox_read_candidate(DIR_FD, &snapshot) : writ_outbox_read(DIR_FD, &snapshot);
    if (status < 0) return FAILED;
    if (!status) return MISSING;
    unsigned char record[RECORD_LIMIT];
    status = FAILED;
    if (!read_record(&snapshot, record))
        status = mode == COPY ? copy_artifact(&snapshot, record) : observe(&snapshot, record, mode == SNAPSHOT);
    close(snapshot.file);
    return status;
}

static int store_slot(const unsigned char *expected, const unsigned char *request, size_t length, int artifact)
{
    unsigned char cookie[DIGEST];
    int status = writ_outbox_install(DIR_FD, expected, request + DIGEST, length, artifact, request, cookie);
    if (status < 0) return FAILED;
    return status ? 0 : CONFLICT;
}

static int recover(const unsigned char *request, size_t length)
{
    struct writ_outbox_snapshot snapshot;
    int status = writ_outbox_read(SOURCE_FD, &snapshot);
    if (status < 0) return FAILED;
    if (!status) return MISSING;

    unsigned char record[RECORD_LIMIT];
    int artifact = -1;
    status = FAILED;
    if (!read_record(&snapshot, record)) {
        if (matches(&snapshot, record, request, length))
            artifact = writ_outbox_restore_artifact(&snapshot, request);
        else
            status = CONFLICT;
    }
    close(snapshot.file);
    if (artifact < 0) return status;
    status = store_slot(NULL, request, length, artifact);
    close(artifact);
    return status;
}

static int recover_request(void)
{
    unsigned char request[DIGEST + RECORD_LIMIT + 1];
    size_t length = read_request(request);
    if (!length) return FAILED;
    return recover(request, length);
}

static int write_slot(int replace, int from_channel)
{
    unsigned char expected[DIGEST], request[DIGEST + RECORD_LIMIT + 1];
    if (replace && fread(expected, 1, DIGEST, stdin) != DIGEST) return FAILED;
    size_t length = read_request(request);
    if (!length) return FAILED;
    int artifact = from_channel ? writ_publication_receive(SOURCE_FD) : SOURCE_FD;
    if (artifact < 0) return FAILED;
    int status = store_slot(replace ? expected : NULL, request, length, artifact);
    if (from_channel) close(artifact);
    return status;
}

/* A stage or promotion starts with an explicit current-cookie presence
   byte, followed by that cookie when present. */
static int read_expected(unsigned char expected[DIGEST])
{
    int flag = fgetc(stdin);
    if (flag == 0) return 0;
    if (flag == 1 && fread(expected, 1, DIGEST, stdin) == DIGEST) return 1;
    return -1;
}

static int stage_slot(int from_channel)
{
    unsigned char expected[DIGEST], request[DIGEST + RECORD_LIMIT + 1], cookie[DIGEST];
    int present = read_expected(expected);
    if (present < 0) return FAILED;
    size_t length = read_request(request);
    if (!length) return FAILED;
    int artifact = from_channel ? writ_publication_receive(SOURCE_FD) : SOURCE_FD;
    if (artifact < 0) return FAILED;
    int status = writ_outbox_stage(DIR_FD, present ? expected : NULL,
                                   request + DIGEST, length, artifact, request, cookie);
    if (from_channel) close(artifact);
    if (status < 0) return FAILED;
    if (!status) return CONFLICT;
    return fwrite(cookie, 1, DIGEST, stdout) == DIGEST && !fflush(stdout) ? 0 : FAILED;
}

static int promote_slot(void)
{
    unsigned char expected[DIGEST], candidate[DIGEST];
    int present = read_expected(expected);
    if (present < 0 || fread(candidate, 1, DIGEST, stdin) != DIGEST || fgetc(stdin) != EOF || ferror(stdin))
        return FAILED;
    int status = writ_outbox_promote(DIR_FD, present ? expected : NULL, candidate);
    return status < 0 ? FAILED : status ? 0 : CONFLICT;
}

int main(int argc, char **argv)
{
    if (argc != 2) return FAILED;
    if (!strcmp(argv[1], "observe")) return read_slot(OBSERVE, 0);
    if (!strcmp(argv[1], "copy")) return read_slot(COPY, 0);
    if (!strcmp(argv[1], "recover")) return recover_request();
    if (!strcmp(argv[1], "snapshot")) return read_slot(SNAPSHOT, 0);
    if (!strcmp(argv[1], "candidate")) return read_slot(SNAPSHOT, 1);
    if (!strcmp(argv[1], "stage")) return stage_slot(0);
    if (!strcmp(argv[1], "stage-received")) return stage_slot(1);
    if (!strcmp(argv[1], "promote")) return promote_slot();
    if (!strcmp(argv[1], "install")) return write_slot(0, 0);
    if (!strcmp(argv[1], "replace")) return write_slot(1, 0);
    if (!strcmp(argv[1], "install-received")) return write_slot(0, 1);
    if (!strcmp(argv[1], "replace-received")) return write_slot(1, 1);
    if (!strcmp(argv[1], "discard-received")) {
        int file = writ_publication_receive(SOURCE_FD);
        if (file < 0) return FAILED;
        close(file);
        return 0;
    }
    return FAILED;
}
