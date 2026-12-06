#define _GNU_SOURCE
#include "publication-outbox.h"
#include "sha256.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

enum fault { NO_FAULT, FILE_SYNC, DIRECTORY_SYNC, BEFORE_RENAME, AFTER_RENAME };
static enum fault fault;
static const size_t artifact_length = 8u * 1024u * 1024u + 17u;
static unsigned char artifact_digest[32];
static const char record_a[] = "record\0with policy and spend A";
static const char record_b[] = "record\0with policy and spend B";
static const char record_c[] = "record\0with policy and spend C";

int __real_fsync(int fd);
int __wrap_fsync(int fd)
{
    struct stat st;
    if (fstat(fd, &st)) return -1;
    if ((fault == FILE_SYNC && S_ISREG(st.st_mode)) || (fault == DIRECTORY_SYNC && S_ISDIR(st.st_mode))) {
        errno = EIO;
        return -1;
    }
    return __real_fsync(fd);
}

int __real_renameat(int from, const char *src, int to, const char *dst);
int __wrap_renameat(int from, const char *src, int to, const char *dst)
{
    if (fault == BEFORE_RENAME) raise(SIGKILL);
    int status = __real_renameat(from, src, to, dst);
    if (!status && fault == AFTER_RENAME) raise(SIGKILL);
    return status;
}

static void require(int ok, const char *description)
{
    if (ok) return;
    fprintf(stderr, "FAIL %s (errno %d)\n", description, errno);
    exit(1);
}

static unsigned char artifact_byte(size_t offset)
{
    return (unsigned char)(offset ^ (offset >> 8) ^ (offset >> 16));
}

static int build_artifact(void)
{
    int file = memfd_create("writ-outbox-test-input", MFD_ALLOW_SEALING | MFD_CLOEXEC);
    require(file >= 0, "create fixture artifact");
    struct writ_sha256 hash;
    writ_sha256_init(&hash);
    unsigned char buffer[32768];
    for (size_t offset = 0; offset < artifact_length;) {
        size_t chunk = artifact_length - offset;
        if (chunk > sizeof buffer) chunk = sizeof buffer;
        for (size_t i = 0; i < chunk; ++i) buffer[i] = artifact_byte(offset + i);
        ssize_t count = write(file, buffer, chunk);
        require(count > 0, "write fixture artifact");
        writ_sha256_update(&hash, buffer, (size_t)count);
        offset += (size_t)count;
    }
    writ_sha256_final(&hash, artifact_digest);
    return file;
}

static void check_snapshot(struct writ_outbox_snapshot snapshot, uint64_t generation,
                           const void *record, size_t length)
{
    require(snapshot.generation == generation && snapshot.record_length == length &&
            snapshot.artifact_length == artifact_length, "exact outbox envelope");
    unsigned char bytes[32768];
    require(length <= sizeof bytes &&
            pread(snapshot.file, bytes, length, snapshot.record_offset) == (ssize_t)length &&
            !memcmp(bytes, record, length), "exact opaque record");
    require(!memcmp(snapshot.artifact_digest, artifact_digest, 32), "exact artifact digest");
    for (size_t offset = 0; offset < artifact_length;) {
        ssize_t count = pread(snapshot.file, bytes, sizeof bytes, snapshot.artifact_offset + (off_t)offset);
        require(count > 0 && (size_t)count <= artifact_length - offset, "read committed artifact");
        for (size_t i = 0; i < (size_t)count; ++i)
            require(bytes[i] == artifact_byte(offset + i), "exact committed artifact bytes");
        offset += (size_t)count;
    }
    require(pread(snapshot.file, bytes, 1, snapshot.artifact_offset + (off_t)artifact_length) == 0,
            "artifact ends at the container boundary");
    require(write(snapshot.file, bytes, 1) < 0 && errno == EBADF, "snapshot descriptor is read-only");
}

static void crash_install(int directory, int artifact, const unsigned char cookie[32], enum fault injection)
{
    pid_t child = fork();
    require(child >= 0, "fork crash fixture");
    if (!child) {
        unsigned char next[32];
        fault = injection;
        writ_outbox_install(directory, cookie, record_b, sizeof record_b, artifact, artifact_digest, next);
        _exit(1);
    }
    int status;
    require(waitpid(child, &status, 0) == child && WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL,
            "the child died at the injected crash boundary");
}

static int contender(int directory, int artifact, int start, const unsigned char cookie[32])
{
    unsigned char next[32];
    char signal_byte;
    if (read(start, &signal_byte, 1) != 1) return 2;
    int status = writ_outbox_install(directory, cookie, record_c, sizeof record_c, artifact, artifact_digest, next);
    return status < 0 ? 2 : status;
}

static void concurrent_install(int directory, int artifact, const unsigned char cookie[32])
{
    int start[2];
    require(pipe(start) == 0, "create concurrent start gate");
    pid_t children[2];
    for (size_t i = 0; i < sizeof children / sizeof children[0]; ++i) {
        children[i] = fork();
        require(children[i] >= 0, "fork concurrent committer");
        if (!children[i]) {
            close(start[1]);
            _exit(contender(directory, artifact, start[0], cookie));
        }
    }
    require(!close(start[0]) && write(start[1], "xx", 2) == 2 && !close(start[1]), "start concurrent commits");
    int winners = 0;
    for (size_t i = 0; i < sizeof children / sizeof children[0]; ++i) {
        int status;
        require(waitpid(children[i], &status, 0) == children[i] && WIFEXITED(status) && WEXITSTATUS(status) < 2,
                "each process completed the comparison");
        winners += WEXITSTATUS(status);
    }
    require(winners == 1, "exactly one process installed against the shared cookie");
}

static void staged_replacement(int dir, int artifact, const unsigned char current_cookie[32])
{
    unsigned char candidate_cookie[32], discarded[32], wrong[32] = {0};
    struct writ_outbox_snapshot current, candidate;
    require(writ_outbox_stage(dir, current_cookie, record_b, sizeof record_b, artifact, artifact_digest,
                              candidate_cookie) == 1, "stage second record");
    require(writ_outbox_stage(dir, current_cookie, record_c, sizeof record_c, artifact, artifact_digest,
                              discarded) == 0, "an outstanding candidate blocks another stage");
    require(writ_outbox_read(dir, &current) == 1 && !memcmp(current.cookie, current_cookie, 32) &&
            writ_outbox_read_candidate(dir, &candidate) == 1 && !memcmp(candidate.cookie, candidate_cookie, 32),
            "stage preserves the prior current and exact candidate");
    check_snapshot(current, 4, record_c, sizeof record_c);
    check_snapshot(candidate, 5, record_b, sizeof record_b);
    require(writ_outbox_promote(dir, wrong, candidate_cookie) == 0 &&
            writ_outbox_promote(dir, current_cookie, wrong) == 0,
            "promotion compares both cookies");
    require(!close(current.file) && !close(candidate.file), "close stage observations");

    pid_t child = fork();
    require(child >= 0, "fork promotion crash fixture");
    if (!child) {
        fault = AFTER_RENAME;
        writ_outbox_promote(dir, current_cookie, candidate_cookie);
        _exit(1);
    }
    int status;
    require(waitpid(child, &status, 0) == child && WIFSIGNALED(status) && WTERMSIG(status) == SIGKILL,
            "crash after promotion rename");
    require(writ_outbox_read(dir, &current) == 1 && !memcmp(current.cookie, candidate_cookie, 32) &&
            writ_outbox_read_candidate(dir, &candidate) == 0, "reopen and sync the promoted generation");
    check_snapshot(current, 5, record_b, sizeof record_b);
    require(!close(current.file), "close promoted observation");
    puts("PASS: candidate preserves the prior generation and promotion survives process loss");
}

int main(void)
{
    const char *scratch = getenv("TMPDIR");
    require(scratch && scratch[0] == '/', "set an absolute TMPDIR for the test");
    char path[4096];
    int length = snprintf(path, sizeof path, "%s/writ-outbox.XXXXXX", scratch);
    require(length > 0 && (size_t)length < sizeof path && mkdtemp(path), "create private fixture directory");
    int dir = open(path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    require(dir >= 0, "open private fixture directory");

    struct writ_outbox_snapshot first, current;
    unsigned char cookie[32], next[32], wrong[32];
    require(!fchmod(dir, 0755) && writ_outbox_read(dir, &current) < 0 && errno == EACCES &&
            !fchmod(dir, 0700), "shared directory cannot hold protected records");
    require(writ_outbox_read(dir, &current) == 0, "unborn outbox");
    int artifact = build_artifact();
    require(writ_outbox_install(dir, NULL, record_a, sizeof record_a, artifact, artifact_digest, cookie) < 0 &&
            errno == EACCES && writ_outbox_read(dir, &current) == 0, "mutable artifact refused");
    require(!fcntl(artifact, F_ADD_SEALS, F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK), "seal fixture artifact");
    memcpy(wrong, artifact_digest, sizeof wrong);
    wrong[0] ^= 1;
    require(writ_outbox_install(dir, NULL, record_a, sizeof record_a, artifact, wrong, cookie) < 0 &&
            errno == EBADMSG && writ_outbox_read(dir, &current) == 0, "wrong digest refused");
    fault = FILE_SYNC;
    require(writ_outbox_install(dir, NULL, record_a, sizeof record_a, artifact, artifact_digest, cookie) < 0 &&
            errno == EIO, "failed file synchronization fails closed");
    fault = NO_FAULT;
    require(writ_outbox_read(dir, &current) == 0, "failed file synchronization installs nothing");
    require(writ_outbox_install(dir, NULL, record_a, sizeof record_a, artifact, artifact_digest, cookie) == 1,
            "install first complete generation");
    require(lseek(artifact, 0, SEEK_CUR) == (off_t)artifact_length, "source offset unchanged by installation");
    require(writ_outbox_read(dir, &first) == 1 && !memcmp(first.cookie, cookie, sizeof cookie), "read committed cookie");
    check_snapshot(first, 1, record_a, sizeof record_a);
    puts("PASS: sealed 8 MiB plus 17 bytes and opaque record survive a new open");

    crash_install(dir, artifact, cookie, BEFORE_RENAME);
    require(writ_outbox_read(dir, &current) == 1 && !memcmp(current.cookie, cookie, sizeof cookie) &&
            !close(current.file), "crash before rename leaves the old commit");
    crash_install(dir, artifact, cookie, AFTER_RENAME);
    require(writ_outbox_read(dir, &current) == 1, "observe and sync after post-rename crash");
    check_snapshot(current, 2, record_b, sizeof record_b);
    memcpy(cookie, current.cookie, sizeof cookie);
    require(!close(current.file), "close recovered generation");
    check_snapshot(first, 1, record_a, sizeof record_a);
    require(!close(first.file), "close pinned first generation");
    puts("PASS: process crashes on either side of rename preserve a complete generation");

    memset(next, 0xAB, sizeof next);
    fault = DIRECTORY_SYNC;
    require(writ_outbox_install(dir, cookie, record_c, sizeof record_c, artifact, artifact_digest, next) < 0 &&
            errno == EIO && next[0] == 0xAB, "directory sync failure returns no commit cookie");
    require(writ_outbox_read(dir, &current) < 0 && errno == EIO, "read cannot claim durability while sync fails");
    fault = NO_FAULT;
    require(writ_outbox_read(dir, &current) == 1 && current.generation == 3, "re-observe the installed transaction");
    memcpy(cookie, current.cookie, sizeof cookie);
    require(!close(current.file), "close third generation");
    concurrent_install(dir, artifact, cookie);
    require(writ_outbox_read(dir, &current) == 1, "read concurrent winner");
    check_snapshot(current, 4, record_c, sizeof record_c);
    puts("PASS: ambiguous sync needs re-observation and concurrent commits get one winner");
    staged_replacement(dir, artifact, current.cookie);
    require(!close(current.file) && writ_outbox_read(dir, &current) == 1, "observe promoted record");

    int restored = writ_outbox_restore_artifact(&current, artifact_digest);
    require(restored >= 0 && lseek(restored, 0, SEEK_CUR) == 0, "restore sealed artifact at offset zero");
    require(write(restored, "!", 1) < 0 && errno == EPERM, "restored artifact is immutable");
    require(writ_outbox_restore_artifact(&current, wrong) < 0 && errno == EBADMSG, "reject different authenticated digest");

    int owned = openat(dir, "current", O_WRONLY | O_CLOEXEC);
    require(owned >= 0 && pwrite(owned, "!", 1, current.record_offset) == 1, "alter opaque fixture record");
    require(writ_outbox_install(dir, current.cookie, record_c, sizeof record_c, artifact, artifact_digest, next) == 0,
            "the cookie covers metadata as well as the payload");
    require(pwrite(owned, record_b, 1, current.record_offset) == 1 &&
            pwrite(owned, "!", 1, current.artifact_offset) == 1 && !close(owned), "alter fixture payload");
    require(writ_outbox_restore_artifact(&current, artifact_digest) < 0 && errno == EBADMSG,
            "corruption after open cannot create an artifact handle");
    require(writ_outbox_read(dir, &current) < 0 && errno == EBADMSG, "reject changed payload");
    unsigned char byte;
    require(read(restored, &byte, 1) == 1 && byte == artifact_byte(0), "restored artifact is independent of disk changes");
    require(!close(restored) && !close(current.file) && !close(artifact) && !unlinkat(dir, "current", 0) && !close(dir) && !rmdir(path), "remove fixture");
    puts("PASS: a damaged payload cannot produce a recovery snapshot");
    return 0;
}
