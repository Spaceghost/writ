#define _GNU_SOURCE
#include "publication-outbox.h"
#include "sha256.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

#ifndef MFD_NOEXEC_SEAL
#define MFD_NOEXEC_SEAL 0x0008u
#endif

/* Private carrier for the witness state. The head codec and every advance
   decision are in Bend. The launcher supplies the private directory on fd 3. */
enum { DIR_FD = 3, COOKIE = 32, STATE = 80, MISSING = 3, CONFLICT = 4 };
static const unsigned char marker[] = {'W', 'R', 'I', 'T', 'W', 'H', 'D', '1'};

static void state_digest(const unsigned char bytes[STATE], unsigned char digest[32])
{
    struct writ_sha256 hash;
    writ_sha256_init(&hash);
    writ_sha256_update(&hash, bytes, STATE);
    writ_sha256_final(&hash, digest);
}

static int observe(void)
{
    struct writ_outbox_snapshot snapshot;
    int status = writ_outbox_read(DIR_FD, &snapshot);
    if (status < 0) return 1;
    if (!status) return MISSING;
    unsigned char reply[COOKIE + STATE];
    memcpy(reply, snapshot.cookie, COOKIE);
    ssize_t got = -1;
    unsigned char type[sizeof marker];
    if (snapshot.record_length == sizeof marker && snapshot.artifact_length == STATE &&
        pread(snapshot.file, type, sizeof type, snapshot.record_offset) == (ssize_t)sizeof type &&
        !memcmp(type, marker, sizeof type)) {
        do got = pread(snapshot.file, reply + COOKIE, STATE, snapshot.artifact_offset);
        while (got < 0 && errno == EINTR);
    }
    close(snapshot.file);
    if (got != STATE) return 1;
    unsigned char digest[32];
    state_digest(reply + COOKIE, digest);
    if (memcmp(digest, snapshot.artifact_digest, sizeof digest)) return 1;
    return fwrite(reply, 1, sizeof reply, stdout) != sizeof reply || fflush(stdout);
}

static int install(void)
{
    unsigned char request[1 + COOKIE + STATE], installed[COOKIE], digest[32];
    if (fread(request, 1, sizeof request, stdin) != sizeof request ||
        fgetc(stdin) != EOF || ferror(stdin) || request[0] > 1) return 1;
    int file = memfd_create("writ-witness-state", MFD_CLOEXEC | MFD_ALLOW_SEALING | MFD_NOEXEC_SEAL);
    if (file < 0) return 1;
    const unsigned char *state = request + 1 + COOKIE;
    state_digest(state, digest);
    int status = -1;
    if (write(file, state, STATE) == STATE &&
        !fcntl(file, F_ADD_SEALS, F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL)) {
        const unsigned char *cookie = request[0] == 1 ? request + 1 : NULL;
        status = writ_outbox_install(DIR_FD, cookie, marker, sizeof marker, file, digest, installed);
    }
    close(file);
    if (status < 0) return 1;
    return status ? 0 : CONFLICT;
}

int main(int argc, char **argv)
{
    if (argc == 2 && !strcmp(argv[1], "read")) return observe();
    if (argc == 2 && !strcmp(argv[1], "install")) return install();
    return 1;
}
