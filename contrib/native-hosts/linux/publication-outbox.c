#define _GNU_SOURCE
#include "publication-outbox.h"
#include "sha256.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <unistd.h>

/* Magic, generation, record length, artifact length, artifact SHA-256.
   Integers are little-endian. The caller's record and artifact are opaque. */
static const unsigned char magic[8] = {'W', 'R', 'I', 'T', 'O', 'B', 'X', '1'};
enum { HEADER_SIZE = 64 };
static const uint64_t hash_limit = UINT64_MAX / 8;

static void put_u64(unsigned char *bytes, uint64_t value)
{
    for (size_t i = 0; i < 8; ++i) {
        bytes[i] = (unsigned char)value;
        value >>= 8;
    }
}

static uint64_t get_u64(const unsigned char *bytes)
{
    uint64_t value = 0;
    for (size_t i = 8; i > 0; --i) value = (value << 8) | bytes[i - 1];
    return value;
}

static int close_with_status(int fd, int status)
{
    int saved = errno;
    close(fd);
    errno = saved;
    return status;
}

static int lock_directory(int dirfd)
{
    /* A fresh open description gives each caller an independent flock. */
    int fd = openat(dirfd, ".", O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (fd < 0) return -1;
    struct stat st;
    if (fstat(fd, &st)) return close_with_status(fd, -1);
    if (st.st_uid != geteuid() || (st.st_mode & 0777) != 0700) {
        errno = EACCES;
        return close_with_status(fd, -1);
    }
    int locked;
    do locked = flock(fd, LOCK_EX); while (locked < 0 && errno == EINTR);
    return locked ? close_with_status(fd, -1) : fd;
}

static int read_exact(int fd, void *bytes, size_t length, off_t offset)
{
    unsigned char *out = bytes;
    for (size_t at = 0; at < length;) {
        ssize_t got = pread(fd, out + at, length - at, offset + (off_t)at);
        if (got < 0 && errno == EINTR) continue;
        if (got <= 0) {
            if (!got) errno = EIO;
            return -1;
        }
        at += (size_t)got;
    }
    return 0;
}

static int write_all(int fd, const void *bytes, size_t length)
{
    const unsigned char *in = bytes;
    for (size_t at = 0; at < length;) {
        size_t chunk = length - at;
        if (chunk > 65536) chunk = 65536;
        ssize_t put = write(fd, in + at, chunk);
        if (put < 0 && errno == EINTR) continue;
        if (put <= 0) {
            if (!put) errno = EIO;
            return -1;
        }
        at += (size_t)put;
    }
    return 0;
}

static int stream(int source, off_t offset, uint64_t length, int destination,
                  struct writ_sha256 *container, struct writ_sha256 *artifact)
{
    unsigned char buffer[65536];
    int status = 0;
    while (length) {
        size_t chunk = length > sizeof buffer ? sizeof buffer : (size_t)length;
        if (read_exact(source, buffer, chunk, offset) ||
            (destination >= 0 && write_all(destination, buffer, chunk))) {
            status = -1;
            break;
        }
        if (container) writ_sha256_update(container, buffer, chunk);
        if (artifact) writ_sha256_update(artifact, buffer, chunk);
        length -= chunk;
        offset += (off_t)chunk;
    }
    explicit_bzero(buffer, sizeof buffer);
    return status;
}

static int complete_artifact(struct writ_sha256 *artifact, const unsigned char expected[32])
{
    unsigned char actual[32];
    writ_sha256_final(artifact, actual);
    if (!memcmp(expected, actual, sizeof actual)) return 0;
    errno = EBADMSG;
    return -1;
}

static int read_slot(int directory, const char *name, struct writ_outbox_snapshot *snapshot)
{
    int file = openat(directory, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW | O_NONBLOCK);
    if (file < 0) return errno == ENOENT ? 0 : -1;
    struct stat st;
    if (fstat(file, &st)) return close_with_status(file, -1);
    if (!S_ISREG(st.st_mode) || st.st_uid != geteuid() || (st.st_mode & 0777) != 0600 ||
        st.st_nlink != 1 || st.st_size < HEADER_SIZE || (uint64_t)st.st_size > hash_limit) {
        errno = EBADMSG;
        return close_with_status(file, -1);
    }

    unsigned char header[HEADER_SIZE];
    if (read_exact(file, header, sizeof header, 0)) return close_with_status(file, -1);
    struct writ_outbox_snapshot found = {
        .file = file, .generation = get_u64(header + 8), .record_offset = HEADER_SIZE,
        .record_length = get_u64(header + 16), .artifact_length = get_u64(header + 24)
    };
    uint64_t remaining = (uint64_t)st.st_size - HEADER_SIZE;
    if (memcmp(header, magic, sizeof magic) || !found.generation || !found.record_length ||
        found.record_length > remaining || found.artifact_length != remaining - found.record_length) {
        errno = EBADMSG;
        return close_with_status(file, -1);
    }
    found.artifact_offset = HEADER_SIZE + (off_t)found.record_length;
    memcpy(found.artifact_digest, header + 32, sizeof found.artifact_digest);

    struct writ_sha256 container, artifact;
    writ_sha256_init(&container);
    writ_sha256_init(&artifact);
    writ_sha256_update(&container, header, sizeof header);
    if (stream(file, found.record_offset, found.record_length, -1, &container, NULL) ||
        stream(file, found.artifact_offset, found.artifact_length, -1, &container, &artifact) ||
        complete_artifact(&artifact, found.artifact_digest)) return close_with_status(file, -1);
    writ_sha256_final(&container, found.cookie);
    *snapshot = found;
    return 1;
}

static int observe(int dirfd, const char *name, struct writ_outbox_snapshot *snapshot)
{
    if (!snapshot) { errno = EINVAL; return -1; }
    int directory = lock_directory(dirfd);
    if (directory < 0) return -1;
    struct writ_outbox_snapshot found;
    int status = read_slot(directory, name, &found);
    /* A previous process may have crashed just after rename. Persist the
       directory before reporting the observed name or its absence. */
    if (status >= 0 && fsync(directory)) {
        if (status == 1) close_with_status(found.file, -1);
        status = -1;
    }
    if (status == 1) *snapshot = found;
    return close_with_status(directory, status);
}

int writ_outbox_read(int dirfd, struct writ_outbox_snapshot *snapshot)
{
    return observe(dirfd, "current", snapshot);
}

int writ_outbox_read_candidate(int dirfd, struct writ_outbox_snapshot *snapshot)
{
    return observe(dirfd, "candidate", snapshot);
}

static int build_pending(int file, uint64_t generation, const void *record, size_t length,
                         int source, uint64_t source_length, const unsigned char expected[32],
                         unsigned char cookie[32])
{
    unsigned char header[HEADER_SIZE];
    memcpy(header, magic, sizeof magic);
    put_u64(header + 8, generation);
    put_u64(header + 16, length);
    put_u64(header + 24, source_length);
    memcpy(header + 32, expected, 32);

    struct writ_sha256 container, artifact;
    writ_sha256_init(&container);
    writ_sha256_init(&artifact);
    if (fchmod(file, 0600) || write_all(file, header, sizeof header) || write_all(file, record, length)) return -1;
    writ_sha256_update(&container, header, sizeof header);
    if (stream(file, HEADER_SIZE, length, -1, &container, NULL) ||
        stream(source, 0, source_length, file, &container, &artifact) ||
        complete_artifact(&artifact, expected) || fsync(file)) return -1;
    writ_sha256_final(&container, cookie);
    return 0;
}

static int compare_slot(int directory, const char *name, const unsigned char expected[32], uint64_t *generation)
{
    struct writ_outbox_snapshot found;
    int status = read_slot(directory, name, &found);
    if (status < 0) return -1;
    if (!status) {
        *generation = 0;
        return expected ? 0 : 1;
    }
    close(found.file);
    *generation = found.generation;
    return expected && !memcmp(found.cookie, expected, 32);
}

static int store(int dirfd, const char *name, const unsigned char expected[32], const void *record,
                 size_t record_length, int artifact, const unsigned char digest[32], unsigned char cookie[32])
{
    if (!record || !record_length || !digest || !cookie) { errno = EINVAL; return -1; }
    int seals = fcntl(artifact, F_GET_SEALS);
    const int required = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK;
    if (seals < 0) return -1;
    if ((seals & required) != required) { errno = EACCES; return -1; }
    struct stat st;
    if (fstat(artifact, &st)) return -1;
    if (!S_ISREG(st.st_mode) || st.st_size < 0) { errno = EINVAL; return -1; }
    if (record_length > hash_limit - HEADER_SIZE ||
        (uint64_t)st.st_size > hash_limit - HEADER_SIZE - record_length) { errno = EFBIG; return -1; }

    int directory = lock_directory(dirfd);
    if (directory < 0) return -1;
    /* A cooperating writer must reconcile the candidate before any write. */
    struct stat candidate;
    if (!fstatat(directory, "candidate", &candidate, AT_SYMLINK_NOFOLLOW))
        return close_with_status(directory, 0);
    if (errno != ENOENT) return close_with_status(directory, -1);
    uint64_t parent;
    int status = compare_slot(directory, "current", expected, &parent);
    if (status != 1) return close_with_status(directory, status);
    if (parent == UINT64_MAX) { errno = EOVERFLOW; return close_with_status(directory, -1); }

    /* Pending is only a workspace file. Recovery observes current and candidate. */
    if (unlinkat(directory, "pending", 0) && errno != ENOENT) return close_with_status(directory, -1);
    int pending = openat(directory, "pending", O_RDWR | O_CREAT | O_EXCL | O_CLOEXEC, 0600);
    if (pending < 0) return close_with_status(directory, -1);
    unsigned char next[32];
    status = build_pending(pending, parent + 1, record, record_length, artifact,
                           (uint64_t)st.st_size, digest, next);
    if (status) close_with_status(pending, status);
    else if (close(pending)) status = -1;
    if (status || renameat(directory, "pending", directory, name)) {
        int saved = errno;
        (void)unlinkat(directory, "pending", 0);
        errno = saved;
        return close_with_status(directory, -1);
    }
    if (fsync(directory)) return close_with_status(directory, -1);
    memcpy(cookie, next, sizeof next);
    return close_with_status(directory, 1);
}

int writ_outbox_install(int dirfd, const unsigned char expected[32], const void *record, size_t record_length,
                        int artifact, const unsigned char digest[32], unsigned char cookie[32])
{
    return store(dirfd, "current", expected, record, record_length, artifact, digest, cookie);
}

int writ_outbox_stage(int dirfd, const unsigned char expected[32], const void *record, size_t record_length,
                      int artifact, const unsigned char digest[32], unsigned char cookie[32])
{
    return store(dirfd, "candidate", expected, record, record_length, artifact, digest, cookie);
}

int writ_outbox_promote(int dirfd, const unsigned char expected[32], const unsigned char candidate[32])
{
    if (!candidate) { errno = EINVAL; return -1; }
    int directory = lock_directory(dirfd);
    if (directory < 0) return -1;
    uint64_t current_generation, candidate_generation;
    int status = compare_slot(directory, "current", expected, &current_generation);
    if (status != 1) return close_with_status(directory, status);
    status = compare_slot(directory, "candidate", candidate, &candidate_generation);
    if (status != 1) return close_with_status(directory, status);
    if (current_generation == UINT64_MAX || candidate_generation != current_generation + 1)
        return close_with_status(directory, 0);
    if (renameat(directory, "candidate", directory, "current") || fsync(directory))
        return close_with_status(directory, -1);
    return close_with_status(directory, 1);
}

#ifndef MFD_NOEXEC_SEAL
#define MFD_NOEXEC_SEAL 0x0008u
#endif

int writ_outbox_restore_artifact(const struct writ_outbox_snapshot *snapshot, const unsigned char expected[32])
{
    if (!snapshot || !expected || snapshot->artifact_offset < HEADER_SIZE ||
        (uint64_t)snapshot->artifact_offset > hash_limit ||
        snapshot->artifact_length > hash_limit - (uint64_t)snapshot->artifact_offset) {
        errno = EINVAL;
        return -1;
    }
    if (memcmp(snapshot->artifact_digest, expected, 32)) { errno = EBADMSG; return -1; }
    int fd = memfd_create("writ-outbox-artifact", MFD_CLOEXEC | MFD_ALLOW_SEALING | MFD_NOEXEC_SEAL);
    if (fd < 0) return -1;
    struct writ_sha256 artifact;
    writ_sha256_init(&artifact);
    const int seals = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL;
    if (stream(snapshot->file, snapshot->artifact_offset, snapshot->artifact_length, fd, NULL, &artifact) ||
        complete_artifact(&artifact, expected) || fcntl(fd, F_ADD_SEALS, seals) || lseek(fd, 0, SEEK_SET) < 0)
        return close_with_status(fd, -1);
    return fd;
}
