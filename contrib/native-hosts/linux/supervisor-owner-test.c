/* Owned-process test of the native supervisor driver (supervisor_owner.c)
   against the real Bend owner, approved scope: board question 23.

   Usage: supervisor-owner-test NODE BRIDGE MODULE FAKE (absolute paths; FAKE is
   supervisor-owner-fake.mjs, an explicitly malformed peer; BRIDGE is
   runtime/supervisor-policy.mjs, MODULE the generated
   hosts/linux/monitor/SupervisorDriverModule.bend: the SYNTHETIC canary
   issuer, in which principal 101 issued approval 5 and worker 1 holds a grant
   expiring at 120, with the owner's clock at 110 and no role map).
   The role map comes from a provisioning record this test writes to a 0600
   file in a private directory under $TMPDIR (or /tmp): role 1 is principal
   101, role 2 is 102, over the canary issuer root. The test signs the record
   (libcrypto, test only) with the RFC 8032 TEST 1 secret key, which the RFC
   publishes: the module pins the matching SYNTHETIC public key, so the
   signature exercises the check but authenticates no operator. The driver
   itself holds no key and verifies nothing. Worker 1 and the role 1
   and role 2 processes are launched by the driver (this binary re-executed
   with --worker or --role); a third sender is an unregistered child of the
   test.

   Every process, socket and descriptor here is created by this test. The
   normal suite requests no privilege. The separate identity fixture runs
   with a root launcher in a disposable cgroup. The suite signals only its own children (the drained worker
   through its pidfd and its own interpreter), changes no namespace, mounts
   nothing, probes nothing host-wide and starts no VM. Clock samples are
   scripted because the synthetic issuer's times are not a host time base;
   CLOCK_BOOTTIME is exercised separately.

   Exit status: 0 every expected outcome observed; 1 an outcome changed or a
   system call failed; 77 a required kernel feature is missing. */
#define _GNU_SOURCE
#include "ancillary.h"
#include "supervisor_owner.h"
#include "worker_identity.h"
#include "sha256.h"

#include <openssl/evp.h>

#include <dirent.h>
#include <spawn.h>
#include <errno.h>
#include <fcntl.h>
#include <linux/capability.h>
#include <linux/filter.h>
#include <linux/sched.h>
#include <limits.h>
#include <linux/seccomp.h>
#include <netinet/in.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/msg.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/timerfd.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define TIMEOUT_SECONDS 120u
#define CHILD_TIMEOUT_SECONDS 100u

static int failures;
static const char *node, *bridge, *module, *fake;

static struct {
    int active, clock_error, settime_error;
    unsigned int arms;
    int flags;
    struct itimerspec schedule;
} timer_arm;

static void check(int ok, const char *name, const char *detail)
{
    printf("%s %s: %s\n", ok ? "PASS" : "FAIL", name, detail);
    if (!ok) ++failures;
}

static _Noreturn void die(const char *what)
{
    printf("ERROR %s: %s\n", what, strerror(errno));
    exit(1);
}

static _Noreturn void unsupported(const char *what)
{
    printf("UNSUPPORTED %s: %s\n", what, strerror(errno));
    exit(77);
}

static int count_own_fds(void)
{
    DIR *dir = opendir("/proc/self/fd");
    if (!dir) die("opendir /proc/self/fd");
    int count = 0;
    struct dirent *entry;
    while ((entry = readdir(dir))) if (entry->d_name[0] != '.') ++count;
    closedir(dir);
    return count - 1;
}

/* LINUXSUP v1 control payloads (SupervisorOwner.encode_control). */
static const unsigned char revoke5[16] = { 1,0,0,0, 1,0,0,0, 1,0,0,0, 5,0,0,0 };
static const unsigned char malformed[3] = { 1, 2, 3 };
static const unsigned char revoke16[16] = { 1,0,0,0, 1,0,0,0, 1,0,0,0, 16,0,0,0 };

/* SupervisorApprovalTests.fresh_source() and fresh_write() as tags 2 and 3:
   serial 900 of principal 101 (read domain 5, source 10v4) and of principal
   102 (write domain 6, destination 20v8), over the fixture scope (live 1/2/3,
   invocation 99, manifest [10v4], destination 20v8, code 7 x 8, Summarize,
   output 2, write domain 6, subject 7), rights 3, valid until 200. */
#define APPROVAL_WORDS 32
#define APPROVAL_SCOPE 1, 2, 3, 99, 1, 10, 4, 20, 8, 7, 7, 7, 7, 7, 7, 7, 7, 3, 2, 6, 7
static const uint32_t source_words[APPROVAL_WORDS] = {
    1, 2, 29, 1, 900, 101, 10, 4, 5, APPROVAL_SCOPE, 3, 200
};
static const uint32_t write_words[APPROVAL_WORDS] = {
    1, 3, 29, 1, 900, 102, 20, 8, 6, APPROVAL_SCOPE, 3, 200
};
static unsigned char submit_source[4 * APPROVAL_WORDS], submit_write[4 * APPROVAL_WORDS];

/* SupervisorProvisionTests.canary(): version 4, serial 2 (the floor the
   driver module pins), live 1/2/3, roles 1 -> 101
   and 2 -> 102, the canary directory (five authorities), placements (four)
   and the program pins: role 1 SHA-256("abc"), role 2 SHA-256(""). The test
   writes this record with both pins replaced by the digest of its own role
   program (see make_records); the constant pins are checked against the
   native SHA-256 instead. */
#define CANARY_WORDS 62
#define WORKER_CANARY_WORDS (CANARY_WORDS + 8)
#define INPUT_CANARY_WORDS (WORKER_CANARY_WORDS + 16)
#define SERIAL_WORD 1
#define PIN_ROLE1 45
#define PIN_ROLE2 54
static const uint32_t canary_words[CANARY_WORDS] = {
    4, 2, 1, 2, 3, 2, 1, 101, 2, 102,
    5, 1, 101, 5, 2, 102, 6, 1, 103, 9, 1, 104, 7, 2, 105, 5,
    4, 1, 10, 4, 5, 1, 11, 4, 7, 2, 20, 8, 6, 2, 20, 9, 6,
    2, 1, 3128432319u, 2399260650u, 1094795486u, 1571693091u, 2953011619u, 2518121116u, 3021012833u, 4060091821u,
    2, 3820012610u, 2566659092u, 2600203464u, 2574235940u, 665731556u, 1687917388u, 2761267483u, 2018687061u
};
static unsigned char program_digest[32];  /* of the role program copy */
#define INPUT_FIXTURE_BYTES ((size_t)8 * 1024 * 1024 + 17)

static unsigned char input_fixture_byte(size_t offset)
{
    return (unsigned char)(offset ^ (offset >> 8) ^ (offset >> 16) ^ (offset >> 24));
}

static void fill_input_fixture(unsigned char *bytes, size_t length, size_t offset)
{
    for (size_t i = 0; i < length; ++i) bytes[i] = input_fixture_byte(offset + i);
}

/* SYNTHETIC signing keys: the RFC 8032 section 7.1 TEST 1 and TEST 2 secret
   keys, both published. The driver module pins TEST 1's public key. */
static const unsigned char operator_secret[32] = {
    0x9d, 0x61, 0xb1, 0x9d, 0xef, 0xfd, 0x5a, 0x60, 0xba, 0x84, 0x4a, 0xf4, 0x92, 0xec, 0x2c, 0xc4,
    0x44, 0x49, 0xc5, 0x69, 0x7b, 0x32, 0x69, 0x19, 0x70, 0x3b, 0xac, 0x03, 0x1c, 0xae, 0x7f, 0x60
};
static const unsigned char other_secret[32] = {
    0x4c, 0xcd, 0x08, 0x9b, 0x28, 0xff, 0x96, 0xda, 0x9d, 0xb6, 0xc3, 0x46, 0xec, 0x11, 0x4e, 0x0f,
    0x5b, 0x8a, 0x31, 0x9f, 0x35, 0xab, 0xa6, 0x24, 0xda, 0x8c, 0xf6, 0xed, 0x4f, 0xb8, 0xa6, 0xfb
};
/* SupervisorProvision.signing_context(). */
static const char signing_context[] = "WRIT-LINUXSUP1-RECORD";
#define SIGNATURE_BYTES 64
#define SIGNED_BYTES (4 * CANARY_WORDS + SIGNATURE_BYTES)

static int records = -1;          /* the private record directory */
static int inheritable = -1;      /* a descriptor without close-on-exec */
static char records_path[256];

static void record_bytes(const uint32_t *words, size_t count, unsigned char *out)
{
    for (size_t i = 0; i < count; ++i)
        for (unsigned int b = 0; b < 4; ++b) out[4 * i + b] = (unsigned char)(words[i] >> (8 * b));
}

static void write_record(const char *name, const unsigned char *bytes, size_t length, mode_t mode)
{
    int fd = openat(records, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) die(name);
    if (write(fd, bytes, length) != (ssize_t)length || fchmod(fd, mode) || close(fd)) die(name);
}

/* Writes the body and, after it, the Ed25519 signature by `secret` over the
   signing context followed by the body. */
static void sign_record(const unsigned char secret[32], const unsigned char *body, size_t length,
                        unsigned char *out)
{
    unsigned char message[sizeof signing_context - 1 + 4 * INPUT_CANARY_WORDS];
    if (length > 4 * INPUT_CANARY_WORDS) { errno = EOVERFLOW; die("sign record"); }
    memcpy(message, signing_context, sizeof signing_context - 1);
    memcpy(message + sizeof signing_context - 1, body, length);
    memcpy(out, body, length);
    EVP_PKEY *key = EVP_PKEY_new_raw_private_key(EVP_PKEY_ED25519, NULL, secret, 32);
    EVP_MD_CTX *ctx = EVP_MD_CTX_new();
    size_t signature = SIGNATURE_BYTES;
    int ok = key && ctx && EVP_DigestSignInit(ctx, NULL, NULL, NULL, key) == 1 &&
             EVP_DigestSign(ctx, out + length, &signature, message, sizeof signing_context - 1 + length) == 1 &&
             signature == SIGNATURE_BYTES;
    EVP_MD_CTX_free(ctx);
    EVP_PKEY_free(key);
    if (!ok) { errno = EPROTO; die("sign record"); }
}

static const char *const record_names[] = {
    "canary", "writable", "linked", "linked-too", "fifo", "mismatch", "symlink", "oversized", "via",
    "unsigned", "rewritten", "other-key", "stale",
    "worker-canary", "invalid-worker-canary", "rewritten-worker-canary", "input-canary", "rewritten-input-canary",
    "rewritten-service-canary", "wrong-service-uid", "wrong-service-subject",
    "role-program", "shared-program", "linked-program", "linked-program-too", "notelf", "program-symlink"
};

static void digest_words(const unsigned char digest[32], uint32_t *words)
{
    for (unsigned int i = 0; i < 8; ++i)
        words[i] = (uint32_t)digest[4 * i] << 24 | (uint32_t)digest[4 * i + 1] << 16 |
                   (uint32_t)digest[4 * i + 2] << 8 | (uint32_t)digest[4 * i + 3];
}

static void write_worker_record(const char *name, const uint32_t roles[CANARY_WORDS],
                                const unsigned char digest[32], int rewrite)
{
    uint32_t words[WORKER_CANARY_WORDS] = { 5 };
    digest_words(digest, words + 1);
    memcpy(words + 9, roles + 1, (CANARY_WORDS - 1) * sizeof *roles);
    unsigned char body[sizeof words], bytes[sizeof words + SIGNATURE_BYTES];
    record_bytes(words, WORKER_CANARY_WORDS, body);
    sign_record(operator_secret, body, sizeof body, bytes);
    if (rewrite) bytes[4] ^= 1;
    write_record(name, bytes, sizeof bytes, 0600);
}

static void write_input_record(const char *name, const uint32_t roles[CANARY_WORDS], uint32_t subject, uint32_t uid,
                               int mutation_cases)
{
    uint32_t words[INPUT_CANARY_WORDS] = { 7, subject, uid, 1001 };
    const uint32_t sources[] = { 2, 10, 4, 11, 4 };
    const size_t worker_digest_at = 4;
    const size_t input_digest_at = worker_digest_at + 8;
    const size_t sources_at = input_digest_at + 8;
    const size_t roles_at = sources_at + sizeof sources / sizeof sources[0];
    struct writ_sha256 h;
    unsigned char digest[32];
    writ_sha256_init(&h);
    unsigned char block[65536];
    for (size_t offset = 0; offset < INPUT_FIXTURE_BYTES;) {
        size_t count = INPUT_FIXTURE_BYTES - offset;
        if (count > sizeof block) count = sizeof block;
        fill_input_fixture(block, count, offset);
        writ_sha256_update(&h, block, count);
        offset += count;
    }
    writ_sha256_final(&h, digest);
    digest_words(program_digest, words + worker_digest_at);
    digest_words(digest, words + input_digest_at);
    memcpy(words + sources_at, sources, sizeof sources);
    memcpy(words + roles_at, roles + 1, (CANARY_WORDS - 1) * sizeof *roles);
    unsigned char body[sizeof words], bytes[sizeof words + SIGNATURE_BYTES];
    record_bytes(words, INPUT_CANARY_WORDS, body);
    sign_record(operator_secret, body, sizeof body, bytes);
    write_record(name, bytes, sizeof bytes, 0600);
    if (mutation_cases) {
        bytes[4 * input_digest_at] ^= 1;
        write_record("rewritten-input-canary", bytes, sizeof bytes, 0600);
        bytes[4 * input_digest_at] ^= 1;
        bytes[4 * 2] ^= 1;
        write_record("rewritten-service-canary", bytes, sizeof bytes, 0600);
    }
}

/* Copies this test's own binary to `name` beneath the record directory with
   `mode`, returning the SHA-256 of what it wrote. */
static void copy_self(const char *name, mode_t mode, unsigned char digest[32])
{
    int in = open("/proc/self/exe", O_RDONLY | O_CLOEXEC);
    int out = openat(records, name, O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (in < 0 || out < 0) die(name);
    struct writ_sha256 h;
    writ_sha256_init(&h);
    static unsigned char buffer[65536];
    for (;;) {
        ssize_t got = read(in, buffer, sizeof buffer);
        if (got < 0) die(name);
        if (got == 0) break;
        writ_sha256_update(&h, buffer, (size_t)got);
        if (write(out, buffer, (size_t)got) != got) die(name);
    }
    writ_sha256_final(&h, digest);
    if (fchmod(out, mode) || close(out) || close(in)) die(name);
}

/* At exit after a failure: remove what is left, ignoring errors. */
static void discard_records(void)
{
    if (records < 0) return;
    for (size_t i = 0; i < sizeof record_names / sizeof record_names[0]; ++i)
        (void)unlinkat(records, record_names[i], 0);
    (void)unlinkat(records, "mutable-root", AT_REMOVEDIR);
    (void)rmdir(records_path);
}

static const unsigned char not_elf[] = "not a program\n";

static void invalid_program_digest(unsigned char digest[32])
{
    struct writ_sha256 h;
    writ_sha256_init(&h);
    writ_sha256_update(&h, not_elf, sizeof not_elf - 1);
    writ_sha256_final(&h, digest);
}

static void make_records(void)
{
    const char *base = getenv("TMPDIR");
    if (!base || base[0] != '/') base = "/tmp";
    if (snprintf(records_path, sizeof records_path, "%s/writ-provision-XXXXXX", base) >= (int)sizeof records_path) {
        errno = ENAMETOOLONG;
        die("record directory");
    }
    if (!mkdtemp(records_path)) die("mkdtemp");
    records = open(records_path, O_RDONLY | O_DIRECTORY | O_CLOEXEC);
    if (records < 0) { (void)rmdir(records_path); die("open record directory"); }
    if (atexit(discard_records)) die("atexit");
    /* The role program: a private copy of this binary, so the pins name a
       file the test created. */
    copy_self("role-program", 0700, program_digest);
    unsigned char unused[32];
    copy_self("shared-program", 0770, unused);
    copy_self("linked-program", 0700, unused);
    if (linkat(records, "linked-program", records, "linked-program-too", 0)) die("linkat program");
    write_record("notelf", not_elf, sizeof not_elf - 1, 0700);
    if (symlinkat("role-program", records, "program-symlink")) die("symlinkat program");
    uint32_t words[CANARY_WORDS];
    memcpy(words, canary_words, sizeof words);
    digest_words(program_digest, words + PIN_ROLE1);
    digest_words(program_digest, words + PIN_ROLE2);
    unsigned char body[sizeof canary_words], bytes[SIGNED_BYTES];
    record_bytes(words, CANARY_WORDS, body);
    sign_record(operator_secret, body, sizeof body, bytes);
    write_record("canary", bytes, sizeof bytes, 0600);
    write_worker_record("worker-canary", words, program_digest, 0);
    write_input_record("input-canary", words, 201, 1001, 1);
    write_input_record("wrong-service-uid", words, 201, 1002, 0);
    write_input_record("wrong-service-subject", words, 202, 1001, 0);
    write_worker_record("rewritten-worker-canary", words, program_digest, 1);
    unsigned char invalid_digest[32];
    invalid_program_digest(invalid_digest);
    write_worker_record("invalid-worker-canary", words, invalid_digest, 0);
    write_record("writable", bytes, sizeof bytes, 0620);
    write_record("linked", bytes, sizeof bytes, 0600);
    if (linkat(records, "linked", records, "linked-too", 0)) die("linkat");
    if (mkfifoat(records, "fifo", 0600)) die("mkfifoat");
    /* The body alone, protected but unsigned. */
    write_record("unsigned", body, sizeof body, 0600);
    /* Rewritten after signing, as a process of the supervisor's user could:
       role 2 now names principal 101. */
    bytes[4 * 9] = 101;
    write_record("rewritten", bytes, sizeof bytes, 0600);
    sign_record(other_secret, body, sizeof body, bytes);
    write_record("other-key", bytes, sizeof bytes, 0600);
    /* Serial 1, below the pinned floor: a superseded record, correctly
       signed, that a process of the supervisor's user could put back. */
    words[SERIAL_WORD] = 1;
    record_bytes(words, CANARY_WORDS, body);
    sign_record(operator_secret, body, sizeof body, bytes);
    write_record("stale", bytes, sizeof bytes, 0600);
    words[SERIAL_WORD] = 2;
    words[4] = 4; /* live stamp authority 4: not the canary issuer's root */
    record_bytes(words, CANARY_WORDS, body);
    sign_record(operator_secret, body, sizeof body, bytes);
    write_record("mismatch", bytes, sizeof bytes, 0600);
    if (symlinkat("canary", records, "symlink")) die("symlinkat");
    if (symlinkat(".", records, "via")) die("symlinkat via");
    static unsigned char big[WRIT_CHANNEL_PAYLOAD_MAX + 1];
    write_record("oversized", big, sizeof big, 0600);
}

static void remove_records(void)
{
    for (size_t i = 0; i < sizeof record_names / sizeof record_names[0]; ++i)
        if (unlinkat(records, record_names[i], 0)) die("unlink record");
    close(records);
    records = -1;
    if (rmdir(records_path)) die("rmdir record directory");
}

/* Re-executed worker: exits 12 unless the driver set its parent-death
   signal to SIGKILL, 9 if it inherited any descriptor beyond 0-2, 10 if
   SIGPIPE is still ignored (the test ignores it) and 11 if any signal is
   blocked (the test blocks SIGUSR2); otherwise stops itself once so the test
   sees the checks passed, then waits to be killed. */
static _Noreturn void worker_main(int tree)
{
    int death = 0;
    if (prctl(PR_GET_PDEATHSIG, &death) || death != SIGKILL) _exit(12);
    alarm(CHILD_TIMEOUT_SECONDS);
    if (count_own_fds() != 3) _exit(9);
    struct sigaction old;
    if (sigaction(SIGPIPE, NULL, &old) || old.sa_handler != SIG_DFL) _exit(10);
    sigset_t mask;
    if (sigprocmask(SIG_SETMASK, NULL, &mask) || sigismember(&mask, SIGUSR2)) _exit(11);
    if (tree) {
        pid_t descendant = fork();
        if (descendant < 0) _exit(13);
        if (!descendant) {
            alarm(30);
            for (;;) pause();
        }
    }
    raise(SIGSTOP);
    for (;;) pause();
}

/* Set by role_main: the launched role process saw only what the driver
   promises. */
static int role_clean;

/* ---- owned children ----
   Commands are one byte on a private SEQPACKET socket; the child replies 'k'
   after the send succeeded, 'e' otherwise.
     r  send revoke(5) on tx     b  send a 3-byte payload on tx
     s  send submit_source       w  send submit_write      v  send revoke(16)
     q  'k' only in a role process whose launch checks passed
   A child with tx == -1 is a worker that only waits. */
static void child_loop(int cmd, int tx)
{
    for (;;) {
        char op;
        if (recv(cmd, &op, 1, 0) != 1) _exit(2);
        int ok = 0;
        if (op == 'r') ok = send(tx, revoke5, sizeof revoke5, MSG_NOSIGNAL) == (ssize_t)sizeof revoke5;
        else if (op == 'b') ok = send(tx, malformed, sizeof malformed, MSG_NOSIGNAL) == (ssize_t)sizeof malformed;
        else if (op == 's') ok = send(tx, submit_source, sizeof submit_source, MSG_NOSIGNAL) == (ssize_t)sizeof submit_source;
        else if (op == 'w') ok = send(tx, submit_write, sizeof submit_write, MSG_NOSIGNAL) == (ssize_t)sizeof submit_write;
        else if (op == 'v') ok = send(tx, revoke16, sizeof revoke16, MSG_NOSIGNAL) == (ssize_t)sizeof revoke16;
        else if (op == 'q') ok = role_clean;
        char reply = ok ? 'k' : 'e';
        if (send(cmd, &reply, 1, MSG_NOSIGNAL) != 1) _exit(2);
    }
}

static int is_socket(int fd)
{
    struct stat st;
    return !fstat(fd, &st) && S_ISSOCK(st.st_mode);
}

/* Whether this process image is the driver's memory file rather than a path
   on disk, sealed against writes, shrinking, growth and further seals. */
static int runs_sealed_copy(const char *prefix)
{
    char target[128];
    ssize_t n = readlink("/proc/self/exe", target, sizeof target - 1);
    if (n < 0) return 0;
    target[n] = 0;
    int image = open("/proc/self/exe", O_RDONLY | O_CLOEXEC);
    if (image < 0) return 0;
    int seals = fcntl(image, F_GET_SEALS);
    close(image);
    int all = F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_WRITE | F_SEAL_SEAL;
    return !strncmp(target, prefix, strlen(prefix)) && seals >= 0 && (seals & all) == all;
}

/* Re-executed role process (writ_supervisor_launch_role): its command socket
   is descriptor 0 and its channel end descriptor 3. It records whether the
   driver set parent-death SIGKILL, left exactly descriptors 0 to 3 with
   sockets at 0 and 3, and executed its sealed memory file, then serves
   commands; 'q' reports the result. */
static _Noreturn void role_main(void)
{
    int death = 0;
    alarm(CHILD_TIMEOUT_SECONDS);
    role_clean = !prctl(PR_GET_PDEATHSIG, &death) && death == SIGKILL &&
                 count_own_fds() == 4 && is_socket(0) && is_socket(3) && runs_sealed_copy("/memfd:writ-role");
    record_bytes(source_words, APPROVAL_WORDS, submit_source);
    record_bytes(write_words, APPROVAL_WORDS, submit_write);
    child_loop(0, 3);
    _exit(4);
}

/* `borrowed`: the pidfd belongs to the driver (a launched worker or role). */
struct child { int pidfd; int cmd; int borrowed; };

static struct child spawn(int tx)
{
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, pair)) die("socketpair cmd");
    pid_t parent = getpid();
    int pidfd = -1;
    struct clone_args args;
    memset(&args, 0, sizeof args);
    args.flags = CLONE_PIDFD;
    args.pidfd = (uint64_t)(uintptr_t)&pidfd;
    args.exit_signal = SIGCHLD;
    long pid = syscall(SYS_clone3, &args, sizeof args);
    if (pid < 0) {
        if (errno == ENOSYS) unsupported("clone3");
        die("clone3");
    }
    if (pid == 0) {
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) _exit(3);
        alarm(CHILD_TIMEOUT_SECONDS);
        int keep[2] = { pair[1], tx };
        if (keep[1] >= 0 && keep[1] < keep[0]) { int t = keep[0]; keep[0] = keep[1]; keep[1] = t; }
        unsigned int next = 3;
        for (int i = 0; i < 2; ++i) {
            if (keep[i] < (int)next) continue;
            if ((unsigned int)keep[i] > next && syscall(SYS_close_range, next, (unsigned int)keep[i] - 1u, 0u)) _exit(5);
            next = (unsigned int)keep[i] + 1u;
        }
        if (syscall(SYS_close_range, next, ~0u, 0u)) _exit(5);
        child_loop(pair[1], tx);
        _exit(4);
    }
    close(pair[1]);
    return (struct child){ pidfd, pair[0], 0 };
}

static void command(struct child *c, char op, const char *name)
{
    char reply;
    if (send(c->cmd, &op, 1, MSG_NOSIGNAL) != 1) die(name);
    ssize_t got = recv(c->cmd, &reply, 1, 0);
    if (got != 1) { if (got == 0) errno = EPIPE; die(name); }
    if (reply != 'k') { errno = EPROTO; die(name); }
}

/* Nonblocking: is the child still running? */
static int alive(struct child *c)
{
    siginfo_t info;
    memset(&info, 0, sizeof info);
    if (waitid(P_PIDFD, (id_t)c->pidfd, &info, WEXITED | WNOHANG | WNOWAIT)) die("waitid alive");
    return info.si_pid == 0;
}

/* Waits at most five seconds for the child to exit, then reaps it; returns 1
   only when it was killed by SIGKILL. A child still running is not reaped. */
static int reaped_by_kill(struct child *c)
{
    struct pollfd p = { .fd = c->pidfd, .events = POLLIN };
    int ready = poll(&p, 1, 5000);
    if (ready < 0) die("poll pidfd");
    if (ready == 0) return 0;
    siginfo_t info;
    memset(&info, 0, sizeof info);
    if (waitid(P_PIDFD, (id_t)c->pidfd, &info, WEXITED)) die("waitid reap");
    return info.si_code == CLD_KILLED && info.si_status == SIGKILL;
}

static void retire(struct child *c)
{
    if (c->pidfd < 0) return;
    if (alive(c)) {
        if (syscall(SYS_pidfd_send_signal, c->pidfd, SIGKILL, NULL, 0)) die("kill own child");
        (void)reaped_by_kill(c);
    } else {
        siginfo_t info;
        if (waitid(P_PIDFD, (id_t)c->pidfd, &info, WEXITED | WNOHANG)) die("waitid retire");
    }
    if (!c->borrowed) close(c->pidfd);
    if (c->cmd >= 0) close(c->cmd);
    c->pidfd = c->cmd = -1;
}

/* After reaped_by_kill: release a reaped child's handles, or retire one that
   is still running. */
static void settle(struct child *c, int reaped)
{
    if (!reaped) { retire(c); return; }
    if (!c->borrowed) close(c->pidfd);
    if (c->cmd >= 0) close(c->cmd);
    c->pidfd = c->cmd = -1;
}

/* ---- scripted clock ---- */
struct script { size_t next, count; struct writ_clock_sample sample[8]; };

static struct writ_clock_sample scripted(void *context)
{
    struct script *s = context;
    if (s->next == s->count) { errno = ERANGE; die("clock script exhausted"); }
    return s->sample[s->next++];
}

static struct writ_clock_sample at(uint32_t now)
{
    return (struct writ_clock_sample){ WRIT_CLOCK_READING, now };
}

/* ---- one scenario: fresh interpreter, channel and children ---- */
struct scenario {
    struct writ_policy policy;
    struct writ_supervisor sup;
    struct script clock;
    int channel;
    int fake;
    struct child a, b, c, w;
    int worker_clean;   /* the launched worker saw only descriptors 0-2 */
    int provisioned;    /* `provision` was sent and PROVISIONED */
};

/* Launches worker `worker` through the driver and waits for its descriptor
   check: stopped means it passed, exited means it failed. */
static struct child launch(struct writ_supervisor *sup, uint32_t worker, int *clean)
{
    char *argv[] = { "supervisor-owner-worker", sup->worker_group >= 0 ? "--worker-tree" : "--worker", NULL };
    char *envp[] = { NULL };
    pid_t pid;
    int pidfd = writ_supervisor_launch_worker(sup, worker, "/proc/self/exe", argv, envp, &pid);
    if (pidfd < 0) die("launch worker");
    siginfo_t info;
    memset(&info, 0, sizeof info);
    if (waitid(P_PIDFD, (id_t)pidfd, &info, WSTOPPED | WEXITED | WNOWAIT)) die("waitid worker");
    *clean = info.si_code == CLD_STOPPED;
    if (*clean && syscall(SYS_pidfd_send_signal, pidfd, SIGCONT, NULL, 0)) die("continue worker");
    return (struct child){ pidfd, -1, 1 };
}

/* Asks the driver to launch role `index` with a fresh command socket as its
   descriptor 0 and `channel` as its descriptor 3. On refusal or failure the
   returned child has pidfd -1, and `*started` says whether anything still
   holds the command socket's other end (a started process would). */
static struct child launch_program(struct writ_supervisor *sup, uint32_t index, int channel, const char *name,
                                   struct writ_owner_reply *r, int *started)
{
    char *argv[] = { "supervisor-owner-role", "--role", NULL };
    char *envp[] = { NULL };
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, pair)) die("socketpair role");
    pid_t pid;
    int pidfd = writ_supervisor_launch_role(sup, index, channel, pair[1], records, name, argv, envp, &pid, r);
    int saved = errno;
    close(pair[1]);
    if (started) {
        char byte;
        *started = recv(pair[0], &byte, 1, MSG_DONTWAIT) != 0;
    }
    if (pidfd < 0) { close(pair[0]); errno = saved; return (struct child){ -1, -1, 1 }; }
    return (struct child){ pidfd, pair[0], 1 };
}

static struct child launch_role(struct writ_supervisor *sup, uint32_t index, int channel,
                                struct writ_owner_reply *r, int *started)
{
    return launch_program(sup, index, channel, "role-program", r, started);
}

/* Whether the role process passed its launch checks. */
static int role_reports_clean(struct child *c)
{
    char op = 'q', reply = 0;
    if (send(c->cmd, &op, 1, MSG_NOSIGNAL) != 1 || recv(c->cmd, &reply, 1, 0) != 1) return 0;
    return reply == 'k';
}

/* Cleared by role_programs: provision without launching roles 1 and 2. */
static int launch_roles = 1;
static int test_worker_cgroup = -1;

static void begin_raw(struct scenario *s, const struct writ_clock_sample *samples, size_t count,
                      int with_fake, const char *provision)
{
    memset(s, 0, sizeof *s);
    s->fake = with_fake;
    if (count > 8) { errno = EINVAL; die("script"); }
    if (count) memcpy(s->clock.sample, samples, count * sizeof *samples);
    s->clock.count = count;
    if (writ_policy_start(&s->policy, node, bridge, s->fake ? fake : module)) die("policy start");
    if (writ_supervisor_init(&s->sup, &s->policy, scripted, &s->clock))
        die("retain interpreter pidfd");
    int ch[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, ch)) die("socketpair channel");
    if (writ_channel_enable(ch[0])) die("channel enable");
    s->channel = ch[0];
    s->c = spawn(ch[1]);
    s->w = (struct child){ -1, -1, 1 };
    if (provision) {
        struct writ_owner_reply r;
        s->provisioned = writ_supervisor_provision(&s->sup, records, provision, &r) == 0 &&
                         r.outcome == WRIT_OWNER_PROVISIONED && !r.contain && !r.stops;
        if (!s->provisioned) { errno = EPROTO; die("provision canary"); }
        if (test_worker_cgroup >= 0 && writ_supervisor_set_worker_cgroup(&s->sup, test_worker_cgroup))
            die("set worker cgroup");
        /* Workers and role processes can be launched only once provisioned. */
        s->w = launch(&s->sup, 1, &s->worker_clean);
        s->a = s->b = (struct child){ -1, -1, 1 };
    }
    if (provision && launch_roles) {
        struct writ_owner_reply r;
        s->a = launch_role(&s->sup, 1, ch[1], &r, NULL);
        if (s->a.pidfd < 0) die("launch role 1");
        s->b = launch_role(&s->sup, 2, ch[1], &r, NULL);
        if (s->b.pidfd < 0) die("launch role 2");
    } else if (!provision) {
        /* Unprovisioned: no role can be launched, so these are unregistered. */
        s->a = spawn(ch[1]);
        s->b = spawn(ch[1]);
    }
    close(ch[1]);
}

static void begin_with(struct scenario *s, const struct writ_clock_sample *samples, size_t count,
                       int with_fake)
{
    begin_raw(s, samples, count, with_fake, "canary");
}

static void begin(struct scenario *s, const struct writ_clock_sample *samples, size_t count)
{
    begin_with(s, samples, count, 0);
}

static void end(struct scenario *s)
{
    retire(&s->a); retire(&s->b); retire(&s->c); retire(&s->w);
    if (writ_supervisor_release(&s->sup)) die("release supervisor");
    close(s->channel);
    writ_policy_stop(&s->policy);
}

/* Waits for the queued record, then forwards it. */
static int serve(struct scenario *s, struct writ_owner_reply *r)
{
    struct pollfd p = { .fd = s->channel, .events = POLLIN };
    if (poll(&p, 1, 5000) != 1) die("poll channel");
    return writ_supervisor_serve_one(&s->sup, s->channel, r);
}

static int is(const struct writ_owner_reply *r, enum writ_owner_outcome outcome, int contain, size_t stops)
{
    return r->outcome == outcome && r->contain == contain && r->stops == stops;
}

static int contained_worker_launch_refused(struct scenario *s)
{
    uint32_t sequence = s->sup.sequence;
    size_t workers = s->sup.workers;
    pid_t pid = -1;
    char *argv[] = { "supervisor-owner-worker", "--worker", NULL };
    char *envp[] = { NULL };
    int pidfd = writ_supervisor_launch_worker(&s->sup, 2, "/proc/self/exe", argv, envp, &pid);
    int refused = pidfd == -1 && errno == EPERM;
    if (pidfd >= 0) {
        struct child unexpected = { pidfd, -1, 1 };
        retire(&unexpected);
    }
    return refused && pid == -1 && s->sup.sequence == sequence &&
           s->sup.workers == workers && s->sup.contained && !s->sup.failed;
}

static void ordered_revocation(void)
{
    const struct writ_clock_sample samples[] = { at(111), at(112), at(113), at(114) };
    struct scenario s;
    begin(&s, samples, 4);
    struct writ_owner_reply r;

    check(s.provisioned && s.sup.sequence == 3 && !s.sup.contained,
          "protected_record_provisioned", "0600 canary record: PROVISIONED, then roles 1 and 2 admitted (sequence 3), no containment");
    check(s.worker_clean, "launched_worker_clean", "launched worker 1: parent-death SIGKILL, only descriptors 0-2 (an inheritable one is closed), default SIGPIPE, empty mask");

    command(&s.b, 'r', "B revoke");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_REFUSED, 0, 0) && alive(&s.w) && !s.sup.contained,
          "non_issuer_revoke_refused", "role 2 (102) revoke 5: REVOKE_REFUSED, no containment, worker alive");

    command(&s.c, 'r', "C revoke");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_CHANNEL_DENIED, 0, 0) && alive(&s.w),
          "unregistered_sender_denied", "unregistered process revoke 5: CHANNEL_DENIED");

    command(&s.a, 'b', "A malformed");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_CONTROL_UNDECODED, 0, 0) && alive(&s.w),
          "malformed_payload_undecoded", "role 1 three-byte payload: CONTROL_UNDECODED");

    int extra_clean = 0;
    struct child extra = launch(&s.sup, 7, &extra_clean);
    command(&s.a, 'r', "A revoke");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0) && s.sup.contained,
          "issuer_revoke_applied", "role 1 (101) revoke 5: REVOKE_APPLIED, containment directive");
    check(extra_clean && !alive(&s.w) && !alive(&extra) && alive(&s.a) && alive(&s.b) && alive(&s.c),
          "revoke_quiesces_all_registered_workers", "workers 1 and 7 exited before return, role processes and unregistered child survived");
    retire(&extra);
    check(contained_worker_launch_refused(&s), "revoked_owner_refuses_worker_launch",
          "after revoke: worker 2 refused with EPERM, worker registry and interpreter sequence unchanged");

    check(writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_STEP, 1, 1) && r.stop[0] == 1,
          "drain_returns_worker_stop", "DRAIN: DRAIN_STEP with S1");
    int killed = reaped_by_kill(&s.w);
    check(killed, "drained_worker_killed", "worker 1 reaped, killed by SIGKILL through its pidfd");
    settle(&s.w, killed);

    check(writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_COMPLETE, 1, 0),
          "second_drain_complete", "second DRAIN: DRAIN_COMPLETE, no stop");

    errno = 0;
    check(writ_supervisor_serve_one(&s.sup, s.channel, &r) == -1 && errno == EAGAIN &&
          s.sup.sequence == 9 && s.clock.next == 4 && !s.sup.failed,
          "idle_channel_not_forwarded", "nothing queued: EAGAIN, no frame sent, no sample taken");
    end(&s);
}

/* Each role submits its own approval through the channel; the principal is
   the receiver's attribution, not the record's issuer field. */
static void approval_submission(void)
{
    const struct writ_clock_sample samples[] = { at(111), at(112), at(113), at(114), at(115) };
    struct scenario s;
    begin(&s, samples, 5);
    struct writ_owner_reply r;

    command(&s.a, 's', "A submit source");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_APPROVAL_ACCEPTED, 0, 0) && alive(&s.w) && !s.sup.contained,
          "source_role_submission_accepted", "role 1 (101) submits its read-domain-5 approval: APPROVAL_ACCEPTED, no containment");

    command(&s.b, 's', "B submit source");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_APPROVAL_REFUSED, 0, 0) && !s.sup.contained,
          "other_role_submission_refused", "role 2 (102) sends principal 101's approval: APPROVAL_REFUSED");

    command(&s.c, 's', "C submit source");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_CHANNEL_DENIED, 0, 0) && !s.sup.contained,
          "unregistered_submission_denied", "unregistered process submits: CHANNEL_DENIED");

    command(&s.b, 'w', "B submit write");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_APPROVAL_ACCEPTED, 0, 0) && alive(&s.w) && !s.sup.contained,
          "write_role_submission_accepted", "role 2 (102) submits its write-domain-6 approval: APPROVAL_ACCEPTED");

    command(&s.a, 'v', "A revoke 16");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0) && s.sup.contained,
          "submitted_approval_revoked", "role 1 revokes its submitted approval 16: REVOKE_APPLIED, containment");
    end(&s);
}

static void regressing_clock(void)
{
    const struct writ_clock_sample samples[] = { at(115), at(112) };
    struct scenario s;
    begin(&s, samples, 2);
    struct writ_owner_reply r;
    command(&s.b, 'r', "B revoke");
    int first = serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_REFUSED, 0, 0);
    command(&s.b, 'r', "B revoke again");
    check(first && serve(&s, &r) == 0 && is(&r, WRIT_OWNER_CONTAINED, 1, 0) && !alive(&s.w),
          "regressing_sample_contains", "samples 115 then 112: CONTAINED, worker exited before return");
    check(contained_worker_launch_refused(&s), "clock_contained_owner_refuses_worker_launch",
          "after clock regression: worker 2 refused with EPERM, worker registry and interpreter sequence unchanged");
    int drained = writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_STEP, 1, 1);
    int killed = reaped_by_kill(&s.w);
    check(drained && killed, "regressing_then_drain_stops", "DRAIN reconciles the registered worker after clock containment");
    settle(&s.w, killed);
    end(&s);
}

static void expired_and_unavailable(void)
{
    const struct writ_clock_sample late[] = { at(125) };
    struct scenario s;
    begin(&s, late, 1);
    struct writ_owner_reply r;
    command(&s.b, 'r', "B revoke");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_CONTAINED, 1, 0),
          "expired_grant_contains", "sample 125 past expiry 120: refused revoke reported CONTAINED");
    end(&s);

    const struct writ_clock_sample missing[] = { { WRIT_CLOCK_UNAVAILABLE, 0 } };
    begin(&s, missing, 1);
    command(&s.a, 'r', "A revoke");
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0),
          "unavailable_clock_issuer_revoke_applies", "unavailable sample: issuer revoke still applies, containment");
    end(&s);
}

static void unregistered_worker(void)
{
    const struct writ_clock_sample samples[] = { at(111) };
    struct scenario s;
    begin(&s, samples, 1);
    s.sup.worker[0].worker = 9; /* the driver knows this pidfd only as worker 9 */
    struct writ_owner_reply r;
    command(&s.a, 'r', "A revoke");
    int applied = serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0);
    check(applied && !alive(&s.w) && writ_supervisor_drain(&s.sup, &r) == -1 && r.stops == 1 && s.sup.failed,
          "unregistered_worker_fail_stop", "worker 9 quiesced by containment, S1 still refused as an unknown registration");
    end(&s);
}

static void incomplete_containment(void)
{
    const struct writ_clock_sample samples[] = { at(111) };
    struct scenario s;
    begin(&s, samples, 1);
    int extra_clean = 0;
    struct child extra = launch(&s.sup, 7, &extra_clean);
    s.sup.worker[0].pidfd = -1;
    command(&s.a, 'r', "A revoke with invalid local pidfd");
    struct writ_owner_reply r;
    int failed = serve(&s, &r) == -1;
    s.sup.worker[0].pidfd = s.w.pidfd;
    check(failed && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0) && s.sup.failed && s.sup.contained &&
          extra_clean && !alive(&extra) && alive(&s.w),
          "containment_incomplete_fails_stop", "invalid first pidfd fails stop, later valid worker still exits");
    retire(&extra);
    end(&s);
}

static void interpreter_loss(void)
{
    const struct writ_clock_sample samples[] = { at(111) };
    struct scenario s;
    begin(&s, samples, 1);
    struct writ_owner_reply r;
    int extra_clean = 0;
    struct child extra = launch(&s.sup, 7, &extra_clean);
    if (kill(s.policy.pid, SIGKILL)) die("kill own interpreter");
    command(&s.a, 'r', "A revoke");
    int lost = serve(&s, &r) == -1 && s.sup.failed && s.sup.contained;
    uint32_t sequence = s.sup.sequence;
    char *argv[] = { "supervisor-owner-worker", "--worker", NULL };
    char *envp[] = { NULL };
    pid_t pid;
    errno = 0;
    int no_launch = writ_supervisor_launch_worker(&s.sup, 2, "/proc/self/exe", argv, envp, &pid) == -1 &&
                    errno == EPERM && s.sup.workers == 2;
    int started = 1;
    errno = 0;
    struct child role = launch_role(&s.sup, 3, s.channel, &r, &started);
    no_launch = no_launch && role.pidfd < 0 && errno == EPERM && !started && s.sup.roles.count == 2;
    check(lost && writ_supervisor_drain(&s.sup, &r) == -1 && s.sup.sequence == sequence && no_launch,
          "interpreter_loss_fail_stop", "killed interpreter: fail-stop, no DRAIN, no further worker or role launch");
    check(extra_clean && !alive(&s.w) && !alive(&extra) && alive(&s.a) && alive(&s.b) && alive(&s.c),
          "interpreter_loss_quiesces_workers", "both registered workers exited, administrative roles and unregistered child survived");
    retire(&extra);
    end(&s);
}

static void require_live_interpreter(void)
{
    struct writ_supervisor s;
    check(writ_supervisor_init(&s, NULL, scripted, NULL) == -1 && errno == EINVAL &&
          s.failed && s.contained && s.policy_pidfd == -1,
          "init_requires_live_interpreter", "missing interpreter leaves the supervisor disabled");
    if (writ_supervisor_release(&s)) die("release failed-init supervisor");
}

static int interpreter_killed(struct scenario *s);

static void idle_interpreter_loss(void)
{
    const struct writ_clock_sample samples[] = { at(111), at(112) };
    struct scenario s;
    begin(&s, samples, 2);
    struct writ_owner_reply r;
    uint32_t sequence = s.sup.sequence;

    /* Keep the timer disarmed in this lifetime test so readiness does not
       depend on which fraction of the real second starts the scenario. */
    timer_arm.active = 1;
    int idle = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r);
    timer_arm.active = 0;
    check(idle == 0 && s.sup.sequence == sequence && s.clock.next == 0 && alive(&s.w),
          "idle_wait_times_out", "empty channel and live interpreter with no due timer");

    command(&s.b, 'r', "B revoke");
    check(writ_supervisor_wait_one(&s.sup, s.channel, 5000, &r) == 1 &&
          is(&r, WRIT_OWNER_REVOKE_REFUSED, 0, 0) && s.sup.sequence == sequence + 1 && s.clock.next == 1,
          "idle_wait_serves_live_record", "a queued record is processed once while the interpreter lives");
    sequence = s.sup.sequence;

    pid_t killer = fork();
    if (killer < 0) die("fork idle interpreter test");
    if (killer == 0) {
        struct timespec delay = { .tv_nsec = 50000000 };
        if (nanosleep(&delay, NULL)) _exit(2);
        _exit(syscall(SYS_pidfd_send_signal, s.sup.policy_pidfd, SIGKILL, NULL, 0) ? 3 : 0);
    }
    int lost = writ_supervisor_wait_one(&s.sup, s.channel, 5000, &r) == -1 && errno == EPIPE;
    int status;
    if (waitpid(killer, &status, 0) != killer) die("wait for idle interpreter test");
    check(lost && WIFEXITED(status) && WEXITSTATUS(status) == 0 && s.sup.failed &&
          !alive(&s.w) && alive(&s.a) && alive(&s.b) && s.sup.sequence == sequence && s.clock.next == 1,
          "idle_wait_detects_interpreter_exit", "interpreter died without control traffic; worker exited and role processes stayed alive");
    end(&s);
}

static int group_members(int group)
{
    int fd = openat(group, "cgroup.procs", O_RDONLY | O_CLOEXEC);
    if (fd < 0) die("open test cgroup.procs");
    FILE *file = fdopen(fd, "r");
    if (!file) die("read test cgroup.procs");
    int count = 0, pid;
    while (fscanf(file, "%d", &pid) == 1) ++count;
    if (ferror(file)) die("read cgroup membership");
    fclose(file);
    return count;
}

static void reject_non_cgroup(void)
{
    struct scenario s;
    begin_raw(&s, NULL, 0, 0, NULL);
    int before = count_own_fds();
    check(writ_supervisor_set_worker_cgroup(&s.sup, records) == -1 && errno == EINVAL &&
          s.sup.worker_group == -1 && count_own_fds() == before,
          "worker_cgroup_non_cgroup_refused", "fixture directory rejected without retaining descriptors");
    end(&s);
}

static void cgroup_descendant(const char *path)
{
    int group = open(path, O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (group < 0) die("open dedicated cgroup");
    const struct writ_clock_sample sample = at(111);
    struct scenario s;
    test_worker_cgroup = group;
    begin(&s, &sample, 1);
    test_worker_cgroup = -1;

    check(s.worker_clean && group_members(group) == 2 && alive(&s.w) &&
          alive(&s.a) && alive(&s.b) && alive(&s.c),
          "worker_cgroup_scopes_fork", "worker and fork are born inside the dedicated group, roles outside");
    struct writ_supervisor probe;
    if (writ_supervisor_init(&probe, &s.policy, scripted, &s.clock)) die("init occupied group probe");
    check(writ_supervisor_set_worker_cgroup(&probe, group) == -1 && errno == EBUSY && probe.worker_group == -1,
          "worker_cgroup_busy_refused", "populated group cannot be adopted by a fresh supervisor");
    if (writ_supervisor_release(&probe)) die("release occupied group probe");

    int killed = syscall(SYS_pidfd_send_signal, s.w.pidfd, SIGKILL, NULL, 0) == 0 && reaped_by_kill(&s.w);
    if (!killed) die("retire test worker leader");
    settle(&s.w, killed);

    check(group_members(group) == 1, "worker_cgroup_keeps_orphan", "descendant remains after the worker pidfd reports exit");
    command(&s.a, 'r', "A revoke worker subtree");
    struct writ_owner_reply r;
    check(serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0) && group_members(group) == 0 &&
          alive(&s.a) && alive(&s.b) && alive(&s.c),
          "worker_cgroup_empties_on_containment", "the orphan is gone before return and processes outside the group survive");
    check(writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_STEP, 1, 1) && r.stop[0] == 1,
          "worker_cgroup_preserves_drain", "drain still accounts for the retired leader registration");
    end(&s);
    close(group);
}

static void cgroup_drain_first(const char *path)
{
    int group = open(path, O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (group < 0) die("open dedicated cgroup for drain");
    struct scenario s;
    test_worker_cgroup = group;
    begin(&s, NULL, 0);
    test_worker_cgroup = -1;
    struct writ_owner_reply r;
    if (!s.worker_clean) {
        siginfo_t info;
        memset(&info, 0, sizeof info);
        if (waitid(P_PIDFD, (id_t)s.w.pidfd, &info, WEXITED | WNOHANG | WNOWAIT)) die("drain-first worker status");
        printf("INFO drain-first worker status %d, code %d\n", info.si_status, info.si_code);
    }
    int before = group_members(group);
    int drained = writ_supervisor_drain(&s.sup, &r);
    int after = group_members(group);
    check(before == 2 && drained == 0 && is(&r, WRIT_OWNER_DRAIN_INCOMPLETE, 1, 0) &&
          after == 0 && !alive(&s.w),
          "worker_cgroup_drain_first_quiesces", "the drain directive empties the group even while Bend cleanup is incomplete");
    if (before != 2 || drained || !is(&r, WRIT_OWNER_DRAIN_INCOMPLETE, 1, 0) || after)
        printf("INFO drain-first members %d to %d, result %d, outcome %d\n", before, after, drained, r.outcome);
    end(&s);
    close(group);
}

static void drain_first_quiesces(void)
{
    struct scenario s;
    begin(&s, NULL, 0);
    int extra_clean = 0;
    struct child extra = launch(&s.sup, 7, &extra_clean);
    struct writ_owner_reply r;
    int incomplete = writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_INCOMPLETE, 1, 0);
    check(incomplete && s.worker_clean && extra_clean && !alive(&s.w) && !alive(&extra) &&
          alive(&s.a) && alive(&s.b) && alive(&s.c) && contained_worker_launch_refused(&s),
          "drain_first_quiesces_pidfds", "incomplete drain closes intake and both registered workers exit without a cgroup");
    retire(&extra);
    end(&s);
}

static void cgroup_release(const char *path)
{
    int group = open(path, O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (group < 0) die("open dedicated cgroup for release");
    struct scenario s;
    test_worker_cgroup = group;
    begin(&s, NULL, 0);
    test_worker_cgroup = -1;
    int before = group_members(group);
    int killed = syscall(SYS_pidfd_send_signal, s.w.pidfd, SIGKILL, NULL, 0) == 0 && reaped_by_kill(&s.w);
    if (!killed) die("retire release test worker leader");
    settle(&s.w, killed);
    retire(&s.a);
    retire(&s.b);
    int orphan = group_members(group);
    uint32_t sequence = s.sup.sequence;
    int released = writ_supervisor_release(&s.sup);
    check(s.worker_clean && before == 2 && orphan == 1 && released == 0 && group_members(group) == 0 &&
          s.sup.worker_group == -1 && s.sup.workers == 0 && s.sup.sequence == sequence &&
          s.policy.live && alive(&s.c),
          "worker_cgroup_empties_on_release", "terminal release confirms orphan exit before discarding the cgroup handles");
    end(&s);
    close(group);
}

static void worker_loss(const char *path)
{
    int group = -1;
    if (path) {
        group = open(path, O_PATH | O_DIRECTORY | O_CLOEXEC);
        if (group < 0) die("open group for worker loss");
    }
    const struct writ_clock_sample sample = at(111);
    struct scenario s;
    test_worker_cgroup = group;
    begin(&s, &sample, 1);
    test_worker_cgroup = -1;
    struct child extra = { -1, -1, 0 };
    int extra_clean = 1;
    if (group < 0) extra = launch(&s.sup, 7, &extra_clean);
    if (syscall(SYS_pidfd_send_signal, s.w.pidfd, SIGKILL, NULL, 0) || !reaped_by_kill(&s.w))
        die("reap lost worker leader");
    settle(&s.w, 1);

    int orphan_present = group < 0 || group_members(group) == 1;
    if (group < 0) command(&s.a, 'r', "queue control alongside worker exit");
    struct writ_owner_reply r;
    uint32_t sequence = s.sup.sequence;
    int contained = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r) == 3 && is(&r, WRIT_OWNER_SERVED, 1, 0);
    struct pollfd channel = { .fd = s.channel, .events = POLLIN };
    int quiet = group >= 0 ? group_members(group) == 0 : !alive(&extra) &&
                             poll(&channel, 1, 0) == 1 && (channel.revents & POLLIN);
    int retained = s.sup.sequence == sequence + 1 && !s.clock.next && s.policy.live &&
                   contained_worker_launch_refused(&s) && alive(&s.a) && alive(&s.b) && alive(&s.c);
    int drained = contained && writ_supervisor_drain(&s.sup, &r) == 0 &&
                  is(&r, WRIT_OWNER_DRAIN_STEP, 1, 1) && r.stop[0] == 1;
    check(orphan_present && extra_clean && contained && quiet && retained && drained,
          path ? "worker_loss_quiesces_cgroup" : "worker_loss_precedes_control_and_drains",
          path ? "idle worker exit empties the orphaned subtree and preserves Bend drain"
               : "worker exit wins over queued control, stops the other worker and preserves Bend drain");
    retire(&extra);
    end(&s);
    if (group >= 0) close(group);
}

static void role_loss(int with_worker)
{
    const struct writ_clock_sample sample = at(111);
    struct scenario s;
    struct writ_owner_reply r;
    if (with_worker) {
        begin(&s, &sample, 1);
        command(&s.b, 'r', "queue control alongside role exit");
    } else {
        begin_raw(&s, &sample, 1, 0, NULL);
        if (writ_supervisor_provision(&s.sup, records, "canary", &r)) die("provision idle role fixture");
        retire(&s.a);
        s.a = launch_role(&s.sup, 1, s.channel, &r, NULL);
        if (s.a.pidfd < 0) die("launch idle role");
    }
    if (syscall(SYS_pidfd_send_signal, s.a.pidfd, SIGKILL, NULL, 0) || !reaped_by_kill(&s.a))
        die("reap lost administrative role");
    settle(&s.a, 1);

    uint32_t sequence = s.sup.sequence;
    int contained = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r) == 3 && is(&r, WRIT_OWNER_SERVED, 1, 0);
    struct pollfd channel = { .fd = s.channel, .events = POLLIN };
    int ready = poll(&channel, 1, 0);
    int observed = contained && !s.clock.next && s.sup.sequence == sequence + 1 && s.policy.live &&
                   contained_worker_launch_refused(&s) && alive(&s.b) && alive(&s.c);
    if (with_worker) {
        check(observed && !alive(&s.w) && ready == 1 && (channel.revents & POLLIN) &&
              writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_STEP, 1, 1) && r.stop[0] == 1 &&
              writ_supervisor_wait_one(&s.sup, s.channel, 0, &r) == 1 && is(&r, WRIT_OWNER_CONTAINED, 1, 0),
              "role_loss_precedes_control_and_drains", "role exit stops the worker before queued control and preserves Bend drain");
    } else {
        check(observed && ready == 0 && s.sup.workers == 0 && s.sup.clock_timer < 0,
              "idle_role_loss_closes_worker_intake", "role exit is observed without channel traffic, workers or a timer");
    }
    end(&s);
}

/* The enclosing service owns crash cleanup. Leave a real worker descendant
   in its delegated child group after reaping the registered leader. */
static _Noreturn void crash_owner(char **args)
{
    node = args[0]; bridge = args[1]; module = args[2]; fake = args[3];
    make_records();
    int group = open(args[4], O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (group < 0) die("open crash test cgroup");
    test_worker_cgroup = group;
    struct scenario s;
    begin(&s, NULL, 0);
    if (!s.worker_clean || group_members(group) != 2) die("verify crash test worker tree");
    if (syscall(SYS_pidfd_send_signal, s.w.pidfd, SIGKILL, NULL, 0) || !reaped_by_kill(&s.w) ||
        group_members(group) != 1) die("verify orphan before supervisor crash");
    puts("READY supervisor crash with an orphaned worker descendant");
    if (fflush(stdout)) die("report supervisor ready for crash");
    for (;;) pause();
}

/* Disposable host fixture identity. It has no delegation under the service. */
#define TEST_WORKER_ID 1001
static int injected_start_error;
static int watch_start_policy_wait, start_policy_wait_ms;

static struct sockaddr_in fixture_loopback(uint16_t port)
{
    return (struct sockaddr_in){ .sin_family = AF_INET, .sin_port = htons(port),
                                 .sin_addr = { .s_addr = htonl(INADDR_LOOPBACK) } };
}

static int open_fixture_listener(uint16_t *port)
{
    struct sockaddr_in address = fixture_loopback(0);
    socklen_t size = sizeof address;
    int listener = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listener < 0 || bind(listener, (struct sockaddr *)&address, sizeof address) ||
        listen(listener, 1) || getsockname(listener, (struct sockaddr *)&address, &size)) die("create launcher listener");
    *port = ntohs(address.sin_port);
    return listener;
}

static struct sockaddr_un fixture_pathname_address(const char *probe_path)
{
    struct sockaddr_un address = { .sun_family = AF_UNIX };
    int size = snprintf(address.sun_path, sizeof address.sun_path, "%s.sock", probe_path);
    if (size < 0 || (size_t)size >= sizeof address.sun_path) {
        errno = ENAMETOOLONG;
        die("launcher pathname socket");
    }
    return address;
}

static int open_fixture_pathname_socket(const struct sockaddr_un *address)
{
    int listener = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (listener < 0 || bind(listener, (const struct sockaddr *)address, sizeof *address) ||
        chmod(address->sun_path, 0666) || listen(listener, 1)) die("create launcher pathname listener");
    return listener;
}

/* Make one syscall unavailable only in this fixture process and its
   descendants. The rest of launch still uses the real kernel. */
static void deny_fixture_syscall(uint32_t number, uint32_t error)
{
    struct sock_filter code[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, number, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | error),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    const struct sock_fprog filter = { .len = sizeof code / sizeof code[0], .filter = code };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter))
        die("install worker fixture syscall denial");
}

/* Let the prelude create a listener but fail the later syscall allowlist. */
static void deny_fixture_seccomp_allowlist(void)
{
    struct sock_filter code[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_seccomp, 0, 3),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[1])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENODEV),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
    };
    const struct sock_fprog filter = { .len = sizeof code / sizeof code[0], .filter = code };
    if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter))
        die("deny the worker syscall allowlist in fixture");
}

static int fixture_queue = -1;

static void discard_fixture_queue(void)
{
    if (fixture_queue >= 0) (void)msgctl(fixture_queue, IPC_RMID, NULL);
}

static void check_worker_ipc(const char *probe_path, uint16_t port, int queue)
{
    struct sockaddr_in address = fixture_loopback(port);
    int client = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (client < 0) _exit(31);
    if (!connect(client, (struct sockaddr *)&address, sizeof address) ||
        (errno != ENETUNREACH && errno != ECONNREFUSED)) _exit(32);
    if (close(client)) _exit(33);
    struct msqid_ds info;
    if (msgctl(queue, IPC_STAT, &info) == 0 || errno != EINVAL) _exit(34);
    struct sockaddr_un pathname = fixture_pathname_address(probe_path);
    client = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (client < 0) _exit(35);
    if (!connect(client, (struct sockaddr *)&pathname, sizeof pathname) || errno != EACCES) _exit(36);
    if (close(client)) _exit(37);
}

/* The fixture owns a live process with the worker's UID outside its
   Landlock domain. SIGUSR1 is deliberately harmless in that process. */
static struct child spawn_signal_peer(pid_t *number)
{
    pid_t parent = getpid();
    pid_t pid = fork();
    if (pid < 0) die("fork signal peer");
    if (pid == 0) {
        if (writ_drop_worker_identity(TEST_WORKER_ID, TEST_WORKER_ID, parent) ||
            signal(SIGUSR1, SIG_IGN) == SIG_ERR || syscall(SYS_close_range, 0u, ~0u, 0u)) _exit(40);
        raise(SIGSTOP);
        for (;;) pause();
    }
    int pidfd = (int)syscall(SYS_pidfd_open, pid, 0);
    if (pidfd < 0) die("open signal peer pidfd");
    siginfo_t info;
    if (waitid(P_PIDFD, (id_t)pidfd, &info, WSTOPPED | WEXITED | WNOWAIT) || info.si_code != CLD_STOPPED)
        die("verify fixture signal peer");
    *number = pid;
    return (struct child){ pidfd, -1, 0 };
}

static void check_worker_signal_scope(const char *process)
{
    char *end;
    long number = strtol(process, &end, 10);
    if (*end || number <= 0 || number > INT_MAX) _exit(41);
    pid_t peer = (pid_t)number;
    if (!kill(peer, SIGUSR1) || errno != EPERM) _exit(42);
    int pidfd = (int)syscall(SYS_pidfd_open, peer, 0);
    if (pidfd < 0) _exit(43);
    if (!syscall(SYS_pidfd_send_signal, pidfd, SIGUSR1, NULL, 0) || errno != EPERM) _exit(44);
    if (close(pidfd)) _exit(45);
}

static void mark_worker_execution(void)
{
    /* Record entry into the executed image in the owning cgroup. The
       fixture's one-task limit denies the extra task. */
    pid_t unexpected = fork();
    if (!unexpected) _exit(0);
    if (unexpected > 0) {
        while (waitpid(unexpected, NULL, 0) < 0 && errno == EINTR) {}
        _exit(29);
    }
    if (errno != EAGAIN) _exit(30);
}

static _Noreturn void identity_worker_memory(void)
{
    mark_worker_execution();
    size_t bytes = 32u * 1024u * 1024u;
    size_t page = (size_t)getpagesize();
    volatile unsigned char *memory = mmap(NULL, bytes, PROT_READ | PROT_WRITE,
                                        MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
    if (memory == MAP_FAILED) _exit(46);
    for (size_t offset = 0; offset < bytes; offset += page) memory[offset] = 1;
    _exit(47);
}

static _Noreturn void identity_worker_cpu(void)
{
    mark_worker_execution();
    struct rlimit realtime;
    if (sched_getscheduler(0) != SCHED_OTHER || getrlimit(RLIMIT_RTPRIO, &realtime) ||
        realtime.rlim_cur || realtime.rlim_max) _exit(48);
    const struct sched_param fifo = { .sched_priority = 1 };
    if (!sched_setscheduler(0, SCHED_FIFO, &fifo) || errno != EPERM) _exit(49);
    struct timespec start, now;
    if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &start)) _exit(50);
    do {
        if (clock_gettime(CLOCK_THREAD_CPUTIME_ID, &now)) _exit(50);
    } while ((now.tv_sec - start.tv_sec) * 1000000000L + now.tv_nsec - start.tv_nsec < 50000000L);
    raise(SIGSTOP);
    for (;;) pause();
}

static void check_single_exec(void)
{
    const char *path = "/lib64/ld-linux-x86-64.so.2";
    int loader = open(path, O_PATH | O_CLOEXEC);
    if (loader < 0) _exit(53);
    char *argv[] = { "runtime-loader", NULL };
    char *envp[] = { NULL };
    if (syscall(SYS_execveat, loader, "", argv, envp, AT_EMPTY_PATH) != -1 || errno != ENOSYS) _exit(54);
    if (syscall(SYS_execveat, loader, path, argv, envp, AT_EMPTY_PATH) != -1 || errno != ENOSYS) _exit(55);
    if (close(loader)) _exit(56);
}

static _Noreturn void identity_worker(const char *host_probe_path, const char *probe_path, const char *port,
                                      const char *queue, const char *signal_peer)
{
    mark_worker_execution();
    if (syscall(SYS_getpriority, PRIO_PROCESS, 0) != -1 || errno != EPERM) _exit(51);
    if (syscall(SYS_io_uring_setup, 0, NULL) != -1 || errno != EPERM) _exit(52);
    if (open(host_probe_path, O_RDONLY | O_CLOEXEC) >= 0 || errno != ENOENT) _exit(24);
    if (open(probe_path, O_WRONLY | O_CLOEXEC) >= 0 || errno != EROFS) _exit(20);
    int probe = open(probe_path, O_RDONLY | O_CLOEXEC);
    char value;
    if (probe < 0 || read(probe, &value, 1) != 1 || value != '1' || close(probe)) _exit(39);
    uid_t uid, euid, suid;
    gid_t gid, egid, sgid;
    int death;
    struct __user_cap_header_struct header = { .version = _LINUX_CAPABILITY_VERSION_3 };
    struct __user_cap_data_struct caps[_LINUX_CAPABILITY_U32S_3];
    if (getresuid(&uid, &euid, &suid) || getresgid(&gid, &egid, &sgid) ||
        uid != TEST_WORKER_ID || uid != euid || uid != suid ||
        gid != TEST_WORKER_ID || gid != egid || gid != sgid || getgroups(0, NULL) != 0 ||
        syscall(SYS_capget, &header, caps) || prctl(PR_GET_NO_NEW_PRIVS, 0, 0, 0, 0) != 1 ||
        prctl(PR_GET_PDEATHSIG, &death) || death != SIGKILL) _exit(21);
    for (size_t i = 0; i < _LINUX_CAPABILITY_U32S_3; ++i)
        if (caps[i].effective || caps[i].permitted || caps[i].inheritable) _exit(22);
    struct rlimit descriptors;
    if (getrlimit(RLIMIT_NOFILE, &descriptors) || descriptors.rlim_cur > 1024) _exit(23);
    for (int fd = 0; fd < (int)descriptors.rlim_cur; ++fd)
        if (fcntl(fd, F_GETFD) >= 0 || errno != EBADF) _exit(23);
    char cwd[2];
    if (!getcwd(cwd, sizeof cwd) || strcmp(cwd, "/")) _exit(27);
    if (getsid(0) != getpid() || getpgrp() != getpid() ||
        open("/dev/tty", O_RDWR | O_CLOEXEC) >= 0 || errno != ENOENT) _exit(28);
    if (open("/proc/self/exe", O_PATH | O_CLOEXEC) >= 0 || errno != ENOENT) _exit(25);
    if (open("/fixture-mount/host-file", O_RDONLY | O_CLOEXEC) >= 0 || errno != ENOENT) _exit(26);
    int runtime_file = open("/fixture-mount/runtime-file", O_RDONLY | O_CLOEXEC);
    char marker;
    if (runtime_file < 0 || read(runtime_file, &marker, 1) != 1 || marker != 'r' || close(runtime_file))
        _exit(38);
    check_single_exec();
    if (port) check_worker_ipc(probe_path, (uint16_t)strtoul(port, NULL, 10), (int)strtol(queue, NULL, 10));
    if (signal_peer) check_worker_signal_scope(signal_peer);
    raise(SIGSTOP);
    for (;;) pause();
}

/* Give the launcher a real controlling tty that the worker could open
   if it kept the launcher's session. The master stays open through exec. */
static int attach_fixture_tty(void)
{
    if (getsid(0) != getpid() && setsid() < 0) die("create launcher session");
    int master = posix_openpt(O_RDWR | O_NOCTTY | O_CLOEXEC);
    if (master < 0 || grantpt(master) || unlockpt(master)) die("create launcher pty");
    int slave = ioctl(master, TIOCGPTPEER, O_RDWR | O_NOCTTY | O_CLOEXEC);
    if (slave < 0 || fchown(slave, TEST_WORKER_ID, TEST_WORKER_ID) ||
        ioctl(slave, TIOCSCTTY, 0) || close(slave)) die("attach launcher tty");
    int tty = open("/dev/tty", O_RDWR | O_CLOEXEC);
    if (tty < 0 || close(tty)) die("verify launcher tty");
    return master;
}

struct activation_exit { struct script *clock; int pidfd; };

static struct writ_clock_sample lose_lifetime_after_admission(void *context)
{
    struct activation_exit *loss = context;
    if (loss->clock->next == 1) {
        if (syscall(SYS_pidfd_send_signal, loss->pidfd, SIGKILL, NULL, 0)) die("lose owned process at activation");
        struct pollfd exited = { .fd = loss->pidfd, .events = POLLIN };
        if (poll(&exited, 1, 5000) != 1 || !(exited.revents & POLLIN)) die("observe owned process exit at activation");
    }
    return scripted(loss->clock);
}

enum identity_probe {
    IDENTITY_NORMAL, IDENTITY_PRIVILEGED_SETUP_REFUSED, IDENTITY_MEMORY_LIMIT, IDENTITY_CPU_LIMIT,
    IDENTITY_INPUT, IDENTITY_INPUT_REFUSED, IDENTITY_INPUT_EXPIRED, IDENTITY_INPUT_CLOCK, IDENTITY_INPUT_SUBSTITUTED,
    IDENTITY_INPUT_MIGRATED, IDENTITY_RESULT, IDENTITY_RESULT_OVERSIZE, IDENTITY_RESULT_LOST
};

static _Noreturn void input_worker(int with_result)
{
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR || write(0, "x", 1) >= 0 || errno != EPIPE) _exit(21);
    if (fork() >= 0 || errno != EPERM) _exit(25);
    const int families[] = {AF_UNIX, AF_INET, AF_INET6};
    for (size_t i = 0; i < sizeof families / sizeof families[0]; ++i)
        if (socket(families[i], SOCK_STREAM | SOCK_CLOEXEC, 0) >= 0 || errno != EPERM) _exit(26);
    int sockets[2];
    if (socketpair(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0, sockets) >= 0 || errno != EPERM) _exit(27);
    for (int fd = with_result ? 2 : 1; fd < 16; ++fd)
        if (fcntl(fd, F_GETFD) >= 0 || errno != EBADF) _exit(22);
    if (with_result && (fcntl(STDOUT_FILENO, F_GETFL) & O_ACCMODE) != O_WRONLY) _exit(35);
    struct pollfd input = { .fd = 0, .events = POLLIN };
    if (poll(&input, 1, 0) != 0 || raise(SIGSTOP)) _exit(23);
    int marker = -1;
    struct iovec payload = { .iov_base = &marker, .iov_len = sizeof marker };
    union { struct cmsghdr align; unsigned char data[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct msghdr message = { .msg_iov = &payload, .msg_iovlen = 1, .msg_control = control.data,
                              .msg_controllen = sizeof control.data };
    if (recvmsg(1, &message, MSG_CMSG_CLOEXEC) != -1 || errno != EPERM) _exit(28);
    ssize_t got = recvmsg(0, &message, MSG_CMSG_CLOEXEC);
    if (!got) _exit(20);
    if (got != sizeof marker || marker || (message.msg_flags & (MSG_TRUNC | MSG_CTRUNC))) _exit(24);
    struct cmsghdr *rights = CMSG_FIRSTHDR(&message);
    if (!rights || rights->cmsg_level != SOL_SOCKET || rights->cmsg_type != SCM_RIGHTS ||
        rights->cmsg_len != CMSG_LEN(sizeof(int)) || writ_cmsg_next(&message, rights)) _exit(29);
    int file;
    memcpy(&file, CMSG_DATA(rights), sizeof file);
    if ((fcntl(file, F_GETFL) & O_ACCMODE) != O_RDONLY || (fcntl(file, F_GETFD) & FD_CLOEXEC) != FD_CLOEXEC ||
        write(file, "x", 1) >= 0 || errno != EBADF) _exit(30);
    if (recvmsg(0, &message, MSG_CMSG_CLOEXEC) != 0) _exit(31);

    unsigned char bytes[16381];
    size_t offset = 0;
    while ((got = read(file, bytes, sizeof bytes)) > 0) {
        if ((size_t)got > INPUT_FIXTURE_BYTES - offset) _exit(32);
        for (size_t i = 0; i < (size_t)got; ++i)
            if (bytes[i] != input_fixture_byte(offset + i)) _exit(33);
        if (with_result) {
            for (size_t i = 0; i < (size_t)got; ++i) bytes[i] ^= 0xA5u;
            for (ssize_t done = 0; done < got;) {
                ssize_t written = write(STDOUT_FILENO, bytes + done, (size_t)(got - done));
                if (written < 0 && errno == EINTR) continue;
                if (written <= 0) _exit(36);
                done += written;
            }
        }
        offset += (size_t)got;
    }
    if (got || offset != INPUT_FIXTURE_BYTES || close(file)) _exit(34);
    if (with_result && (close(STDOUT_FILENO) || raise(SIGSTOP))) _exit(37);
    _exit(0);
}

struct input_migration {
    struct script *clock;
    pid_t child;
    int target;
    int moved;
};

/* Observe the actual socket call. A killed, stopped worker alone cannot
   distinguish an empty socket from a packet queued just before its exit. */
static int observed_input_fd = -1;
static unsigned int input_sends;

ssize_t __real_sendmsg(int fd, const struct msghdr *message, int flags);
ssize_t __wrap_sendmsg(int fd, const struct msghdr *message, int flags)
{
    if (fd >= 0 && fd == observed_input_fd) ++input_sends;
    return __real_sendmsg(fd, message, flags);
}

static struct writ_clock_sample migrate_after_input_decision(void *context)
{
    struct input_migration *migration = context;
    if (migration->clock->next == 3) {
        /* Test-only migration by the trusted fixture root. The worker
           still lacks permission to write this control. */
        int fd = openat(migration->target, "cgroup.procs", O_WRONLY | O_CLOEXEC);
        if (fd < 0 || dprintf(fd, "%jd\n", (intmax_t)migration->child) < 0 || close(fd) ||
            group_members(migration->target) != 1) die("move the owned input worker");
        migration->moved = 1;
    }
    return scripted(migration->clock);
}

static struct writ_clock_sample result_fixture_clock(void *unused)
{
    (void)unused;
    return at(112);
}

static int check_result_bytes(struct writ_worker_result result)
{
    unsigned char bytes[49153], digest[32];
    struct writ_sha256 hash;
    writ_sha256_init(&hash);
    size_t offset = 0;
    ssize_t got;
    while ((got = read(result.file, bytes, sizeof bytes)) > 0) {
        if ((size_t)got > INPUT_FIXTURE_BYTES - offset) return 0;
        for (size_t i = 0; i < (size_t)got; ++i)
            if (bytes[i] != (unsigned char)(input_fixture_byte(offset + i) ^ 0xA5u)) return 0;
        writ_sha256_update(&hash, bytes, (size_t)got);
        offset += (size_t)got;
    }
    writ_sha256_final(&hash, digest);
    int seals = fcntl(result.file, F_GET_SEALS);
    const int required = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK | F_SEAL_SEAL;
    return got == 0 && offset == INPUT_FIXTURE_BYTES && result.length == offset &&
           result.object == 1 && result.version == 1 && memcmp(digest, result.digest, sizeof digest) == 0 && seals >= 0 && (seals & required) == required &&
           write(result.file, "x", 1) < 0 && errno == EBADF;
}

static int lose_result_writer(struct scenario *s, int pidfd, struct writ_worker_result *result)
{
    if (syscall(SYS_pidfd_send_signal, pidfd, SIGKILL, NULL, 0)) die("lose result writer");
    struct pollfd exited = { .fd = pidfd, .events = POLLIN };
    if (poll(&exited, 1, 5000) != 1 || !(exited.revents & POLLIN)) die("observe result writer exit");

    struct writ_owner_reply reply;
    return writ_supervisor_wait_one(&s->sup, s->channel, 5000, &reply) == 3 && reply.contain &&
           s->sup.worker[0].result_reader < 0 && s->sup.worker[0].result_file < 0 &&
           writ_supervisor_stage_result(&s->sup, 1, 1, result) == -1 && errno == EPERM && result->file < 0;
}

/* Optional executable probe. It receives only the read-only artifact on fd 3.
   The integration harness supplies synthetic publication authority separately. */
static const char *publication_probe;
static enum writ_publication_status expected_publication;

struct publication_check {
    unsigned int calls;
    int borrowed;
};

static enum writ_publication_status publish_fixture(void *context,
    const struct writ_worker_activation *binding, const struct writ_worker_result *result)
{
    struct publication_check *check = context;
    ++check->calls;
    check->borrowed = result->file;
    if (binding->worker != 1 || binding->session != 1 || binding->host != 60 ||
        binding->incarnation != 1 || !check_result_bytes(*result) || lseek(result->file, 0, SEEK_SET))
        die("validate the registered artifact in the publication callback");
    if (expected_publication != WRIT_PUBLICATION_COMMITTED) return expected_publication;

    posix_spawn_file_actions_t actions;
    if (posix_spawn_file_actions_init(&actions)) die("prepare publication fixture");
    if (posix_spawn_file_actions_adddup2(&actions, result->file, 3)) die("inherit publication artifact");
    char *args[] = { (char *)publication_probe, "3", NULL };
    pid_t child;
    extern char **environ;
    int error = posix_spawn(&child, publication_probe, &actions, NULL, args, environ);
    if (posix_spawn_file_actions_destroy(&actions)) die("destroy publication spawn actions");
    if (error) { errno = error; die("run publication fixture"); }
    int status;
    pid_t waited;
    do waited = waitpid(child, &status, 0); while (waited < 0 && errno == EINTR);
    if (waited != child) die("wait for publication fixture");
    if (!WIFEXITED(status)) return WRIT_PUBLICATION_UNCERTAIN;
    if (WEXITSTATUS(status) == 0) return WRIT_PUBLICATION_COMMITTED;
    if (WEXITSTATUS(status) == 2) return WRIT_PUBLICATION_DENIED;
    return WRIT_PUBLICATION_UNCERTAIN;
}

static int finish_result_fixture(struct scenario *s, int pidfd, enum identity_probe probe)
{
    struct writ_owner_reply reply;
    struct writ_worker_result result = { .file = -1 };
    struct publication_check publication = { .borrowed = -1 };
    int status = publication_probe ?
        writ_supervisor_publish_result(&s->sup, 1, 2, publish_fixture, &publication) :
        writ_supervisor_stage_result(&s->sup, 1, 2, &result);
    int wrong_session = status == -1 && errno == ESTALE && !publication.calls;
    s->sup.clock = result_fixture_clock;
    do {
        int ready = writ_supervisor_wait_one(&s->sup, s->channel, 5000, &reply);
        if (ready == 2) continue;
        if (ready != 4 || reply.result_worker != 1) die("wait for private result pipe");
        status = publication_probe ?
            writ_supervisor_publish_result(&s->sup, 1, 1, publish_fixture, &publication) :
            writ_supervisor_stage_result(&s->sup, 1, 1, &result);
        if (status) break;
        if (probe == IDENTITY_RESULT_LOST && s->sup.worker[0].result_length)
            return lose_result_writer(s, pidfd, &result) && wrong_session;
    } while (1);

    if (probe == IDENTITY_RESULT_OVERSIZE)
        return wrong_session && status == -1 && errno == EFBIG && result.file < 0 &&
               s->sup.worker[0].result_reader < 0 && s->sup.worker[0].result_file < 0;
    int verified;
    if (publication_probe) {
        int outcome = expected_publication == WRIT_PUBLICATION_COMMITTED ? status == 1 :
            status == -1 && errno == (expected_publication == WRIT_PUBLICATION_DENIED ? EACCES : EIO);
        verified = outcome && publication.calls == 1 && publication.borrowed >= 0 &&
                   fcntl(publication.borrowed, F_GETFD) == -1 && errno == EBADF;
        if (expected_publication == WRIT_PUBLICATION_UNCERTAIN) {
            return wrong_session && verified && s->sup.failed && s->sup.contained &&
                writ_supervisor_publish_result(&s->sup, 1, 1, publish_fixture, &publication) == -1 &&
                errno == EPERM && publication.calls == 1;
        }
        verified = verified && !s->sup.contained;
    } else {
        if (status != 1 || probe == IDENTITY_RESULT_LOST) die("stage complete worker result");
        verified = check_result_bytes(result);
        if (close(result.file)) die("close private result");
    }
    verified = verified && writ_supervisor_stage_result(&s->sup, 1, 1, &result) == -1 && errno == ENOENT;
    siginfo_t info;
    if (waitid(P_PIDFD, (id_t)pidfd, &info, WSTOPPED | WEXITED | WNOWAIT) ||
        info.si_code != CLD_STOPPED || syscall(SYS_pidfd_send_signal, pidfd, SIGCONT, NULL, 0))
        die("resume worker after stdout closed");
    return wrong_session && verified;
}

/* Synthetic admission with a real stdout stream, pidfd and parent cgroup
   identity. Only the owned child is signaled. No cgroup controls are opened. */
static int publication_relay(char **args)
{
    struct writ_policy policy;
    struct writ_supervisor owner;
    if (writ_policy_start_publication(&policy, args[0], args[1], args[2], args[3], 15000) ||
        writ_supervisor_init(&owner, &policy, result_fixture_clock, NULL))
        die("start publication relay owner");
    owner.worker_group = open(args[4], O_PATH | O_DIRECTORY | O_CLOEXEC);
    owner.worker_uid = getuid();
    owner.worker_gid = getgid();
    owner.provisioned = 1;
    int artifact = open(args[5], O_RDONLY | O_CLOEXEC);
    int stream[2];
    if (artifact < 0 || owner.worker_group < 0 || pipe2(stream, O_CLOEXEC))
        die("prepare publication relay worker");

    pid_t parent = getpid(), child = fork();
    if (child < 0) die("start publication relay worker");
    if (!child) {
        if (prctl(PR_SET_PDEATHSIG, SIGKILL) || getppid() != parent) _exit(3);
        close(stream[0]);
        /* The fixture writer has no control transport or result-channel fd. */
        close(policy.input);
        close(policy.output);
        close(policy.publication);
        unsigned char block[65536];
        for (;;) {
            ssize_t got = read(artifact, block, sizeof block);
            if (got < 0 && errno == EINTR) continue;
            if (got < 0) _exit(3);
            if (!got) break;
            for (ssize_t done = 0; done < got;) {
                ssize_t sent = write(stream[1], block + done, (size_t)(got - done));
                if (sent < 0 && errno == EINTR) continue;
                if (sent <= 0) _exit(3);
                done += sent;
            }
        }
        close(stream[1]);
        close(artifact);
        for (;;) pause();
    }
    close(artifact);
    close(stream[1]);
    int pidfd = (int)syscall(SYS_pidfd_open, child, 0);
    if (pidfd < 0 || writ_supervisor_add_worker(&owner, 1, pidfd)) die("register publication relay worker");
    owner.worker[0].input_delivered = 1;
    owner.worker[0].activation = (struct writ_worker_activation){1, 1, 60, 1, 1, 1};
    owner.worker[0].result_reader = stream[0];
    owner.worker[0].result_limit = (uint64_t)INPUT_FIXTURE_BYTES;
    writ_sha256_init(&owner.worker[0].result_hash);
    int status;
    do status = writ_supervisor_publish_to_owner(&owner, 1, 1); while (!status);
    int saved = errno;
    int passed;
    if (!strcmp(args[6], "committed")) {
        struct writ_owner_reply reply;
        passed = status == 1 && !owner.failed && owner.worker_shutdown_confirmed &&
                 writ_supervisor_drain(&owner, &reply) == 0 && is(&reply, WRIT_OWNER_DRAIN_STEP, 1, 1) &&
                 reply.stop[0] == 1 && writ_supervisor_drain(&owner, &reply) == 0 &&
                 is(&reply, WRIT_OWNER_DRAIN_COMPLETE, 1, 0);
    } else if (!strcmp(args[6], "denied")) {
        passed = status == -1 && saved == EACCES && !owner.failed && !owner.contained && owner.sequence == 2;
    } else {
        passed = !strcmp(args[6], "uncertain") && status == -1 && saved == EIO &&
                 owner.failed && owner.contained && owner.worker_shutdown_confirmed && owner.sequence == 1;
    }
    if (!passed) fprintf(stderr, "publication relay status=%d errno=%d sequence=%u failed=%d contained=%d\n",
                         status, saved, owner.sequence, owner.failed, owner.contained);
    if (writ_supervisor_release(&owner)) die("release publication relay");
    close(pidfd);
    while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
    writ_policy_stop(&policy);
    return passed ? 0 : 1;
}

static void check_input_worker(struct scenario *s, int pidfd, int target, enum identity_probe probe)
{
    siginfo_t info;
    if (waitid(P_PIDFD, (id_t)pidfd, &info, WSTOPPED | WEXITED | WNOWAIT) || info.si_code != CLD_STOPPED)
        die("worker failed its input confinement checks before delivery");
    int source = memfd_create("writ-input-fixture", MFD_ALLOW_SEALING | MFD_CLOEXEC);
    if (source < 0) die("create fixture input");
    unsigned char block[65536];
    for (size_t offset = 0; offset < INPUT_FIXTURE_BYTES;) {
        size_t count = INPUT_FIXTURE_BYTES - offset;
        if (count > sizeof block) count = sizeof block;
        fill_input_fixture(block, count, offset);
        if (probe == IDENTITY_INPUT_SUBSTITUTED && offset + count == INPUT_FIXTURE_BYTES)
            block[count - 1] ^= 1;
        ssize_t put = write(source, block, count);
        if (put < 0 && errno == EINTR) continue;
        if (put <= 0) die("write fixture input");
        offset += (size_t)put;
    }
    const struct writ_worker_input_ref input = {60, 1, 1, 1};
    const struct writ_worker_input_ref other = {60, 1, 1, 2};
    const uint32_t before = s->sup.sequence;
    int with_result = probe >= IDENTITY_RESULT;
    struct writ_worker_result early = { .file = -1 };
    int before_input = !with_result || (writ_supervisor_stage_result(&s->sup, 1, 1, &early) == -1 &&
                                      errno == EACCES && early.file < 0);
    int validated = before_input && writ_supervisor_deliver_input(&s->sup, 1, 2, input, source) == -1 && errno == ESTALE &&
                    writ_supervisor_deliver_input(&s->sup, 1, 1, other, source) == -1 && errno == ESTALE &&
                    writ_supervisor_deliver_input(&s->sup, 1, 1, input, source) == -1 && errno == EACCES &&
                    s->sup.sequence == before;
    if (fcntl(source, F_ADD_SEALS, F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL))
        die("seal fixture input");
    struct input_migration migration = { .clock = &s->clock, .child = info.si_pid, .target = target };
    if (probe == IDENTITY_INPUT_MIGRATED) {
        s->sup.clock = migrate_after_input_decision;
        s->sup.clock_context = &migration;
    }
    observed_input_fd = s->sup.worker[0].input_sender;
    input_sends = 0;
    int result = writ_supervisor_deliver_input(&s->sup, 1, 1, input, source);
    int error = errno;
    observed_input_fd = -1;
    int send_count = input_sends == (probe == IDENTITY_INPUT || with_result ? 1u : 0u);
    s->sup.clock = scripted;
    s->sup.clock_context = &s->clock;
    int exhausted = s->sup.worker[0].input_sender < 0 && s->sup.sequence == before + 1;
    int expected;
    if (probe == IDENTITY_INPUT || probe == IDENTITY_INPUT_REFUSED || with_result) {
        int delivered = probe == IDENTITY_INPUT || with_result;
        expected = delivered ? result == 0 : result == -1 && error == EACCES;
        expected = expected && writ_supervisor_deliver_input(&s->sup, 1, 1, input, source) == -1 &&
                   errno == ENOENT && s->sup.sequence == before + 1 && !s->sup.contained;
        if (syscall(SYS_pidfd_send_signal, pidfd, SIGCONT, NULL, 0)) die("continue input worker");
        if (with_result) expected = finish_result_fixture(s, pidfd, probe) && expected;
        if (probe != IDENTITY_RESULT_OVERSIZE && probe != IDENTITY_RESULT_LOST) {
            if (waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED | WNOWAIT)) die("observe input worker");
            if (publication_probe && expected_publication == WRIT_PUBLICATION_UNCERTAIN)
                expected = expected && info.si_code == CLD_KILLED && info.si_status == SIGKILL;
            else
                expected = expected && info.si_code == CLD_EXITED && info.si_status == (delivered ? 0 : 20);
        }
    } else {
        if (waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED | WNOWAIT)) die("observe contained input worker");
        expected = result == -1 && s->sup.contained && info.si_code == CLD_KILLED && info.si_status == SIGKILL;
        if (probe == IDENTITY_INPUT_EXPIRED) {
            struct writ_owner_reply reply;
            expected = expected && error == EPERM && !s->sup.failed &&
                       writ_supervisor_drain(&s->sup, &reply) == 0 && is(&reply, WRIT_OWNER_DRAIN_STEP, 1, 1) &&
                       reply.stop[0] == 1;
        } else {
            int failure = probe == IDENTITY_INPUT_SUBSTITUTED ? EACCES : ESTALE;
            expected = expected && error == failure && s->sup.failed;
        }
        if (probe == IDENTITY_INPUT_MIGRATED)
            expected = expected && migration.moved && group_members(target) == 0;
    }
    if (lseek(source, 0, SEEK_CUR) != (off_t)INPUT_FIXTURE_BYTES || close(source))
        die("preserve the staging writer offset");
    const char *detail = publication_probe && expected_publication == WRIT_PUBLICATION_UNCERTAIN ?
                         "uncertain publication contained the supervisor and closed the artifact" :
                         publication_probe && expected_publication == WRIT_PUBLICATION_DENIED ?
                         "publication denial closed the artifact without containment" :
                         publication_probe ? "registered 8 MiB plus 17 bytes reached the private publication callback" :
                         probe == IDENTITY_RESULT ? "transformed 8 MiB plus 17 bytes into one sealed private result" :
                         probe == IDENTITY_RESULT_OVERSIZE ? "result exceeding its staging budget returned no file" :
                         probe == IDENTITY_RESULT_LOST ? "losing the worker discarded its partial result before collection" :
                         probe == IDENTITY_INPUT ? "exact 8 MiB plus 17 bytes read through one sealed read-only descriptor" :
                         probe == IDENTITY_INPUT_REFUSED ? "a running worker without a Barrier saw only EOF" :
                         probe == IDENTITY_INPUT_EXPIRED ? "lease expiry contained without delivery and preserved drain" :
                         probe == IDENTITY_INPUT_SUBSTITUTED ? "different sealed bytes under the exact reference failed before send" :
                         probe == IDENTITY_INPUT_MIGRATED ? "worker moved after Bend approval was killed through its pidfd before send" :
                         "a clock change after Bend consumed the effect stopped before delivery";
    check(validated && exhausted && expected && send_count, with_result ? "worker_result_staging" : "worker_input_handoff", detail);
}

static void check_memory_worker_exit(struct scenario *s, int group, int pidfd, uint32_t worker)
{
    struct pollfd exited = { .fd = pidfd, .events = POLLIN };
    siginfo_t info;
    int killed = poll(&exited, 1, 5000) == 1 && (exited.revents & POLLIN) &&
                 waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED | WNOWAIT) == 0 &&
                 info.si_code == CLD_KILLED && info.si_status == SIGKILL;
    struct writ_owner_reply reply;
    int contained = killed && s->clock.next == 2 &&
                    writ_supervisor_wait_one(&s->sup, s->channel, 0, &reply) == 3 &&
                    s->sup.contained && !s->sup.failed && group_members(group) == 0;
    int drained = contained && writ_supervisor_drain(&s->sup, &reply) == 0 &&
                  is(&reply, WRIT_OWNER_DRAIN_STEP, 1, 1) && reply.stop[0] == worker;
    check(drained, "worker_identity_contains_memory_limit_exit", "observed the memory-limited worker exit and drained its exact stop");
}

static int identity_owner(char **args, uint32_t worker, const struct writ_clock_sample *samples,
                          size_t sample_count, int start_error, const char *detail, int lose_role, const char *record,
                          enum identity_probe probe)
{
    int privileged_setup_refused = probe == IDENTITY_PRIVILEGED_SETUP_REFUSED;
    int with_input = probe >= IDENTITY_INPUT;
    node = args[0]; bridge = args[1]; module = args[2]; fake = args[3];
    make_records();
    struct scenario s;
    int stalled_policy = worker == 3 && start_error == ETIMEDOUT;
    begin_raw(&s, samples, sample_count, start_error == EPROTO || stalled_policy, NULL);
    struct writ_owner_reply reply;
    if (!record) record = start_error == ENOEXEC ? "invalid-worker-canary" : "worker-canary";
    if (writ_supervisor_provision(&s.sup, records, record, &reply)) die("provision identity fixture");
    int group = open(args[4], O_PATH | O_DIRECTORY | O_CLOEXEC);
    int target = open(args[5], O_PATH | O_DIRECTORY | O_CLOEXEC);
    const char *runtime_dir = args[6];
    int runtime = open(runtime_dir, O_PATH | O_DIRECTORY | O_CLOEXEC);
    if (group < 0 || target < 0 || runtime < 0) die("open identity fixture groups and runtime");
    if (writ_supervisor_set_worker_cgroup(&s.sup, group) ||
        writ_supervisor_set_worker_identity(&s.sup, TEST_WORKER_ID, TEST_WORKER_ID)) die("configure worker identity");
    unsigned char pin[32];
    const char *program = "role-program";
    memcpy(pin, program_digest, sizeof pin);
    if (start_error == ENOEXEC) {
        invalid_program_digest(pin);
        program = "notelf";
    }
    int replace_path = probe == IDENTITY_NORMAL && !start_error && sample_count == 2;
    if (replace_path) {
        unsigned char wrong[32];
        memcpy(wrong, pin, sizeof wrong);
        wrong[0] ^= 1;
        int fds = count_own_fds();
        int wrong_pin = writ_supervisor_set_worker_program(&s.sup, records, program, wrong) == -1 && errno == EACCES;
        int symlink = writ_supervisor_set_worker_program(&s.sup, records, "program-symlink", pin) == -1 && errno == ELOOP;
        int fifo = writ_supervisor_set_worker_program(&s.sup, records, "fifo", pin) == -1 && errno == EINVAL;
        pid_t absent = -1;
        char *argv[] = { "supervisor-owner-worker", "--worker", NULL };
        char *envp[] = { NULL };
        int unpinned = writ_supervisor_launch_worker(&s.sup, worker, NULL, argv, envp, &absent) == -1 && errno == EPERM;
        check(wrong_pin && symlink && fifo && unpinned && absent == -1 && s.sup.worker_program == -1 && s.sup.workers == 0 &&
              s.sup.sequence == 1 && count_own_fds() == fds,
              "worker_identity_rejects_unpinned_programs", "digest mismatch, symlink and FIFO refused without retaining handles");
    }
    if (writ_supervisor_set_worker_program(&s.sup, records, program, pin)) die("pin worker program");
    if (replace_path) {
        int host_root = open("/", O_PATH | O_DIRECTORY | O_CLOEXEC);
        if (host_root < 0) die("open current root");
        if (mkdirat(records, "mutable-root", 0700) || fchmodat(records, "mutable-root", 0777, 0))
            die("create mutable runtime fixture");
        int mutable_root = openat(records, "mutable-root", O_PATH | O_DIRECTORY | O_CLOEXEC);
        if (mutable_root < 0) die("open mutable runtime fixture");
        pid_t absent = -1;
        char *argv[] = { "supervisor-owner-worker", "--worker", NULL };
        char *envp[] = { NULL };
        int refused = writ_supervisor_set_worker_root(&s.sup, host_root) == -1 && errno == EACCES &&
                      writ_supervisor_set_worker_root(&s.sup, mutable_root) == -1 && errno == EACCES &&
                      writ_supervisor_launch_worker(&s.sup, worker, NULL, argv, envp, &absent) == -1 &&
                      errno == EPERM && absent == -1 && !s.sup.workers && s.sup.sequence == 1;
        if (close(host_root) || close(mutable_root) || unlinkat(records, "mutable-root", AT_REMOVEDIR))
            die("cleanup runtime root fixtures");
        check(refused, "worker_identity_requires_runtime_root", "current or writable root refused and launch without a runtime root denied");
    }
    if (writ_supervisor_set_worker_root(&s.sup, runtime) || close(runtime)) die("configure worker runtime root");
    if (replace_path) {
        pid_t absent = -1;
        char *argv[] = { "supervisor-owner-worker", "--worker", NULL };
        char *envp[] = { NULL };
        if (writ_supervisor_set_worker_program(&s.sup, records, program, pin) != -1 || errno != EPERM ||
            writ_supervisor_launch_worker(&s.sup, worker, "/proc/self/exe", argv, envp, &absent) != -1 || errno != EINVAL ||
            absent != -1 || s.sup.sequence != 1) die("ensure existing worker pin cannot be bypassed");
        int original = openat(records, program, O_WRONLY | O_TRUNC | O_CLOEXEC | O_NOFOLLOW);
        if (original < 0 || write(original, not_elf, sizeof not_elf - 1) != (ssize_t)(sizeof not_elf - 1) || close(original))
            die("rewrite pinned worker's source path");
    }

    struct child existing = { -1, -1, 0 };
    struct activation_exit loss = { .clock = &s.clock, .pidfd = s.sup.policy_pidfd };
    if (lose_role) {
        retire(&s.a);
        s.a = launch_role(&s.sup, 1, s.channel, &reply, NULL);
        if (s.a.pidfd < 0) die("launch role for activation loss fixture");
        loss.pidfd = s.a.pidfd;
    } else if (start_error == ESTALE) {
        existing = spawn(s.channel);
        if (writ_supervisor_add_worker(&s.sup, 7, existing.pidfd)) die("register owned lifetime probe");
        loss.pidfd = existing.pidfd;
    }
    if (start_error == ESTALE || start_error == EPIPE) {
        s.sup.clock = lose_lifetime_after_admission;
        s.sup.clock_context = &loss;
    }

    char probe_path[4096];
    int length = snprintf(probe_path, sizeof probe_path, "%s/writ-worker-exec-XXXXXX", runtime_dir);
    if (length < 0 || (size_t)length >= sizeof probe_path) die("worker runtime file probe path");
    char *inside_probe_path = strrchr(probe_path, '/');
    int probe_fd = mkostemp(probe_path, O_CLOEXEC);
    if (probe_fd < 0 || write(probe_fd, "1", 1) != 1 ||
        fchown(probe_fd, TEST_WORKER_ID, TEST_WORKER_ID)) die("create worker runtime file probe");

    int cwd = -1, tty = -1, listener = -1, pathname_listener = -1;
    struct sockaddr_un pathname;
    struct child signal_peer = { -1, -1, 0 };
    char port_arg[16], queue_arg[16], peer_arg[16];
    if (replace_path) {
        cwd = open(".", O_PATH | O_DIRECTORY | O_CLOEXEC);
        if (cwd < 0 || fchdir(records)) die("supply launcher working directory");
        tty = attach_fixture_tty();
        uint16_t port;
        listener = open_fixture_listener(&port);
        pathname = fixture_pathname_address(probe_path);
        pathname_listener = open_fixture_pathname_socket(&pathname);
        if (atexit(discard_fixture_queue)) die("register launcher queue cleanup");
        fixture_queue = msgget(IPC_PRIVATE, IPC_CREAT | 0644);
        if (fixture_queue < 0) die("create launcher message queue");
        snprintf(port_arg, sizeof port_arg, "%u", (unsigned int)port);
        snprintf(queue_arg, sizeof queue_arg, "%d", fixture_queue);
        pid_t peer_pid;
        signal_peer = spawn_signal_peer(&peer_pid);
        snprintf(peer_arg, sizeof peer_arg, "%d", peer_pid);
    }

    /* Even a preopened writable migration control must not reach the worker. */
    int control = openat(target, "cgroup.procs", O_WRONLY | O_CLOEXEC);
    int stdin_copy = fcntl(STDIN_FILENO, F_DUPFD_CLOEXEC, 3);
    if (control < 0 || stdin_copy < 0 || dup2(control, STDIN_FILENO) < 0) die("supply worker inheritance fixture");
    pid_t pid = -1;
    char *worker_mode = "--identity-worker";
    if (probe == IDENTITY_MEMORY_LIMIT) worker_mode = "--identity-worker-memory";
    int with_result = probe >= IDENTITY_RESULT;
    if (with_input) worker_mode = with_result ? "--identity-worker-result" : "--identity-worker-input";
    if (probe == IDENTITY_CPU_LIMIT) {
        const struct sched_param batch = {0};
        if (sched_setscheduler(0, SCHED_BATCH, &batch)) die("set launcher batch scheduling");
        worker_mode = "--identity-worker-cpu";
    }
    char *argv[] = { "supervisor-owner-worker", worker_mode, probe_path, inside_probe_path,
                     replace_path ? port_arg : NULL, replace_path ? queue_arg : NULL,
                     replace_path ? peer_arg : NULL, NULL };
    char *envp[] = { NULL };
    if (start_error == EIO || (start_error == ETIMEDOUT && !stalled_policy)) injected_start_error = start_error;
    watch_start_policy_wait = stalled_policy;
    if (start_error == ENOSYS) deny_fixture_syscall(SYS_landlock_create_ruleset, ENOSYS);
    if (start_error == EOPNOTSUPP) deny_fixture_syscall(SYS_sched_setscheduler, EOPNOTSUPP);
    if (start_error == ENOTTY) deny_fixture_syscall(SYS_seccomp, ENOTTY);
    if (start_error == ENODEV) deny_fixture_seccomp_allowlist();
    uint32_t before = s.sup.sequence;
    uint64_t result_limit = probe == IDENTITY_RESULT_OVERSIZE ? INPUT_FIXTURE_BYTES - 1 : INPUT_FIXTURE_BYTES;
    int pidfd = with_result ? writ_supervisor_launch_transform_worker(&s.sup, worker, result_limit, argv, envp, &pid) :
                with_input ? writ_supervisor_launch_input_worker(&s.sup, worker, argv, envp, &pid) :
                             writ_supervisor_launch_worker(&s.sup, worker, NULL, argv, envp, &pid);
    int saved = errno;
    injected_start_error = 0;
    watch_start_policy_wait = 0;
    if (dup2(stdin_copy, STDIN_FILENO) < 0 || close(stdin_copy) || close(control)) die("restore supervisor stdin");
    if (cwd >= 0 && (fchdir(cwd) || close(cwd))) die("restore supervisor working directory");
    if (pidfd >= 0) s.w = (struct child){ pidfd, -1, 1 };
    if ((start_error == EPERM && !privileged_setup_refused) || start_error == ESTALE) {
        size_t registered = start_error == ESTALE && !lose_role ? 2u : 1u;
        int denied = pidfd == -1 && saved == start_error && pid == -1 && s.sup.contained && !s.sup.failed &&
                     s.policy.live && s.clock.next == sample_count && s.sup.sequence == before + sample_count &&
                     s.sup.workers == registered &&
                     group_members(group) == 0 && group_members(target) == 0;
        if (denied && worker == 1)
            denied = writ_supervisor_drain(&s.sup, &reply) == 0 && is(&reply, WRIT_OWNER_DRAIN_STEP, 1, 1) &&
                     reply.stop[0] == worker;
        check(denied, "worker_activation_denied_before_exec", detail);
    } else if (start_error) {
        int bounded = !stalled_policy || (s.clock.next == 1 && start_policy_wait_ms > 0 && start_policy_wait_ms <= 5000);
        int denied_prelude = start_error == EACCES || start_error == ENOENT || start_error == ERANGE;
        const char *check_name = denied_prelude ? "worker_identity_refuses_cgroup_configuration" :
                                                 "worker_identity_reports_start_failure";
        if (privileged_setup_refused) check_name = "worker_identity_refuses_privileged_setup";
        if (start_error == ENOSYS) check_name = "worker_identity_requires_landlock";
        if (start_error == EOPNOTSUPP) check_name = "worker_identity_requires_cpu_scheduler_setup";
        if (start_error == ENOTTY) check_name = "worker_identity_requires_exec_listener";
        if (start_error == ENODEV) check_name = "worker_identity_requires_seccomp";
        int checked_before_admission = !(denied_prelude || privileged_setup_refused ||
                                         start_error == ENOSYS || start_error == EOPNOTSUPP ||
                                         start_error == ENOTTY || start_error == ENODEV) ||
                                       (s.sup.sequence == before && s.clock.next == 0);
        if (stalled_policy) printf("INFO worker admission pipe wait %d milliseconds\n", start_policy_wait_ms);
        check(pidfd == -1 && saved == start_error && pid == -1 && s.sup.workers == 0 &&
              s.sup.contained && s.sup.failed && group_members(group) == 0 && group_members(target) == 0 &&
              bounded && checked_before_admission,
              check_name, detail);
    } else if (pidfd < 0) {
        errno = saved;
        die("launch isolated worker");
    } else if (probe == IDENTITY_MEMORY_LIMIT) {
        check_memory_worker_exit(&s, group, pidfd, worker);
    } else if (with_input) {
        check_input_worker(&s, pidfd, target, probe);
    } else {
        siginfo_t info;
        if (waitid(P_PIDFD, (id_t)pidfd, &info, WSTOPPED | WEXITED | WNOWAIT)) die("wait isolated worker probe");
        struct writ_worker_activation activation = s.sup.worker[0].activation;
        int bound = s.sup.workers == 1 && s.sup.worker[0].pidfd == pidfd && activation.worker == worker &&
                    activation.session == 1 && activation.host == 60 && activation.incarnation == 1 &&
                    activation.slot == 1 && activation.generation == 1;
        check(info.si_code == CLD_STOPPED && s.clock.next == sample_count && s.sup.sequence == sample_count &&
              group_members(group) == 1 && group_members(target) == 0 && bound,
              probe == IDENTITY_CPU_LIMIT ? "worker_identity_respects_cpu_quota" :
              sample_count == 2 ? "worker_identity_denies_cgroup_controls" : "worker_activation_rechecks_current_clock",
              detail ? detail : "worker cannot signal a same-UID process outside its Landlock domain");
        if (info.si_code != CLD_STOPPED) fprintf(stderr, "isolated worker probe exit %d\n", info.si_status);
    }
    end(&s);
    retire(&existing);
    retire(&signal_peer);
    if (listener >= 0 && close(listener)) die("close launcher listener");
    if (pathname_listener >= 0 && (close(pathname_listener) || unlink(pathname.sun_path)))
        die("close launcher pathname listener");
    if (fixture_queue >= 0 && msgctl(fixture_queue, IPC_RMID, NULL)) die("remove launcher message queue");
    fixture_queue = -1;
    /* Closing the pty master can send SIGHUP to the launcher. */
    if (tty >= 0) {
        if (signal(SIGHUP, SIG_IGN) == SIG_ERR || close(tty)) die("close launcher tty");
    }
    if (close(probe_fd) || unlink(probe_path)) die("remove worker runtime file probe");
    close(group);
    close(target);
    remove_records();
    return failures ? 1 : 0;
}

static int identity_at(char **args, uint32_t worker, uint32_t now, int error, const char *detail)
{
    const struct writ_clock_sample samples[] = { at(now), at(now) };
    return identity_owner(args, worker, samples, error == EPERM ? 1u : 2u, error, detail, 0, NULL, IDENTITY_NORMAL);
}

static int identity_input(char **args, enum identity_probe probe)
{
    struct writ_clock_sample samples[] = { at(111), at(111), at(112), at(112) };
    if (probe == IDENTITY_INPUT_EXPIRED) samples[2] = at(120);
    if (probe == IDENTITY_INPUT_CLOCK) samples[3] = at(113);
    return identity_owner(args, 1, samples, sizeof samples / sizeof samples[0], 0, NULL, 0, "input-canary", probe);
}

static int identity_unapproved_service(char **args, const char *record, const char *detail)
{
    const struct writ_clock_sample samples[] = { at(111) };
    return identity_owner(args, 1, samples, 1, EPERM, detail, 0, record, IDENTITY_INPUT);
}
static int identity_unapproved_image(char **args, const char *record, const char *detail)
{
    const struct writ_clock_sample samples[] = { at(111) };
    return identity_owner(args, 1, samples, 1, EPERM, detail, 0, record, IDENTITY_NORMAL);
}

static int identity_privileged_setup_denied(char **args, const char *detail)
{
    const struct writ_clock_sample samples[] = { at(111) };
    return identity_owner(args, 1, samples, 1, EPERM, detail, 0, NULL, IDENTITY_PRIVILEGED_SETUP_REFUSED);
}

static int identity_clock_changes(char **args, struct writ_clock_sample next, int error, const char *detail)
{
    const struct writ_clock_sample samples[] = { at(111), next, next };
    return identity_owner(args, 1, samples, error ? 2u : 3u, error, detail, 0, NULL, IDENTITY_NORMAL);
}

static int identity_memory_limit(char **args)
{
    const struct writ_clock_sample samples[] = { at(111), at(111) };
    return identity_owner(args, 1, samples, 2, 0, NULL, 0, NULL, IDENTITY_MEMORY_LIMIT);
}

static int identity_cpu_limit(char **args)
{
    const struct writ_clock_sample samples[] = { at(111), at(111) };
    return identity_owner(args, 1, samples, 2, 0, "worker reset to fair scheduling and refused realtime priority",
                          0, NULL, IDENTITY_CPU_LIMIT);
}

static int identity_role_exits(char **args)
{
    const struct writ_clock_sample samples[] = { at(111), at(111) };
    return identity_owner(args, 1, samples, 2, ESTALE, "an admitted role exited after worker admission", 1, NULL, IDENTITY_NORMAL);
}

static void release_retries_unconfirmed_exit(void)
{
    struct scenario s;
    begin(&s, NULL, 0);
    int original = s.w.pidfd;
    int retained = dup(original);
    if (retained < 0) die("keep worker pidfd for reaping after release");
    s.sup.worker[0].pidfd = -1;
    int failed = writ_supervisor_release(&s.sup) == -1 && errno == EIO;
    s.sup.worker[0].pidfd = original;
    check(failed && s.sup.contained && s.sup.failed && s.sup.workers == 1 &&
          fcntl(original, F_GETFD) >= 0 && fcntl(s.sup.policy_pidfd, F_GETFD) >= 0 && alive(&s.w),
          "failed_release_retains_supervisor_handles", "failed exit confirmation closes intake and retains shutdown handles");
    retire(&s.a);
    retire(&s.b);
    int released = writ_supervisor_release(&s.sup);
    if (released) die("retry supervisor release");
    s.w.pidfd = retained;
    s.w.borrowed = 0;
    int killed = reaped_by_kill(&s.w);
    check(killed && s.sup.workers == 0 && s.sup.policy_pidfd == -1 &&
          fcntl(original, F_GETFD) == -1 && errno == EBADF,
          "release_retry_quiesces_before_closing", "retry kills the live worker, confirms exit and closes the original handles");
    settle(&s.w, killed);
    end(&s);
}

static void idle_grant_expiry(void)
{
    const struct writ_clock_sample samples[] = { at(119), at(120) };
    struct scenario s;
    begin(&s, samples, 2);
    struct writ_owner_reply r;
    uint32_t sequence = s.sup.sequence;

    check(writ_supervisor_wait_one(&s.sup, s.channel, 5000, &r) == 2 &&
          is(&r, WRIT_OWNER_CLOCK_CURRENT, 0, 0) && s.clock.next == 1 &&
          s.sup.sequence == sequence + 1 && alive(&s.w),
          "idle_tick_keeps_current_worker", "timer samples a live worker lease without a datagram");

    check(writ_supervisor_wait_one(&s.sup, s.channel, 5000, &r) == 2 &&
          is(&r, WRIT_OWNER_CONTAINED, 1, 0) && s.clock.next == 2 &&
          s.sup.sequence == sequence + 2 && s.sup.contained && !alive(&s.w),
          "idle_tick_contains_on_lease_expiry", "timer samples the expired worker lease and stops the worker with no control message");
    check(writ_supervisor_drain(&s.sup, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_STEP, 1, 1) && r.stop[0] == 1,
          "idle_expiry_drains_retained_worker", "cleanup still accounts for the expired worker");
    end(&s);
}

static void interpreter_exit_precedes_queued_control(void)
{
    const struct writ_clock_sample sample = at(111);
    struct scenario s;
    begin(&s, &sample, 1);
    struct writ_owner_reply r;
    uint32_t sequence = s.sup.sequence;
    command(&s.a, 'r', "queue revoke before interpreter exit");
    if (kill(s.policy.pid, SIGKILL)) die("kill own interpreter with queued datagram");
    if (!interpreter_killed(&s)) die("await own interpreter exit");
    int lost = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r) == -1 && errno == EPIPE;
    struct pollfd channel = { .fd = s.channel, .events = POLLIN };
    check(lost && s.sup.failed && !alive(&s.w) && s.sup.sequence == sequence && s.clock.next == 0 &&
          poll(&channel, 1, 0) == 1 && (channel.revents & POLLIN),
          "interpreter_exit_precedes_control", "exit wins a simultaneous wake; control datagram stays queued");
    end(&s);
}

/* Exact CONTROL frames: the verdict number and clock kind reach the
   interpreter unchanged; the role and payload only where they are defined. */
static void frame_formatting(void)
{
    static struct writ_channel_record record;
    static char frame[WRIT_OWNER_FRAME_CAP], want[128];
    int ok = 1;
    for (unsigned int v = WRIT_FROM_ROLE; v <= WRIT_SENDER_ERROR; ++v) {
        memset(&record, 0, sizeof record);
        record.verdict = (enum writ_channel_verdict)v;
        record.role = 3;
        record.length = 2;
        record.payload[0] = 0xab; record.payload[1] = 0x01;
        size_t n = writ_owner_format_control(&record, at(7), frame);
        snprintf(want, sizeof want, "LINUXSUP1\tCONTROL\t%u\t%u\t0\t7\t%s\n", v,
                 v == WRIT_FROM_ROLE ? 3u : 0u, v <= WRIT_UNKNOWN_SENDER ? "ab01" : "");
        ok = ok && n == strlen(want) && !memcmp(frame, want, n);
    }
    check(ok, "frame_verdicts_exact", "verdicts 0-8 framed by number; role and payload only where defined");
    ok = 1;
    for (unsigned int k = WRIT_CLOCK_UNAVAILABLE; k <= WRIT_CLOCK_OVERFLOW; ++k) {
        memset(&record, 0, sizeof record);
        size_t n = writ_owner_format_control(&record,
            (struct writ_clock_sample){ (enum writ_clock_kind)k, 9 }, frame);
        snprintf(want, sizeof want, "LINUXSUP1\tCONTROL\t0\t0\t%u\t0\t\n", k);
        ok = ok && n == strlen(want) && !memcmp(frame, want, n);
    }
    check(ok, "frame_clock_kinds_exact", "unavailable, ambiguous and overflow framed by kind with now 0");
    memset(&record, 0, sizeof record);
    record.verdict = (enum writ_channel_verdict)(WRIT_SENDER_ERROR + 1);
    size_t bad_verdict = writ_owner_format_control(&record, at(7), frame);
    record.verdict = WRIT_FROM_ROLE;
    record.length = WRIT_CHANNEL_PAYLOAD_MAX + 1;
    size_t bad_length = writ_owner_format_control(&record, at(7), frame);
    record.length = WRIT_CHANNEL_PAYLOAD_MAX;
    size_t full = writ_owner_format_control(&record, at(7), frame);
    check(!bad_verdict && !bad_length && full == strlen("LINUXSUP1\tCONTROL\t0\t0\t0\t7\t\n") + 2u * WRIT_CHANNEL_PAYLOAD_MAX,
          "frame_bounds", "verdict 9 and 4097 bytes refused; 4096 bytes framed");
}

/* Whether this scenario's interpreter was killed (bounded wait). */
static int interpreter_killed(struct scenario *s)
{
    int dead = 0;
    int pidfd = (int)syscall(SYS_pidfd_open, s->policy.pid, 0);
    if (pidfd < 0) die("pidfd_open interpreter");
    struct pollfd p = { .fd = pidfd, .events = POLLIN };
    if (poll(&p, 1, 5000) == 1) {
        siginfo_t info;
        memset(&info, 0, sizeof info);
        dead = waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED | WNOWAIT) == 0 && info.si_code == CLD_KILLED;
    }
    close(pidfd);
    return dead;
}

/* Whether launching a worker or a role process is refused with EPERM,
   nothing is sent and nothing started. */
static int unlaunchable(struct scenario *s)
{
    char *argv[] = { "supervisor-owner-worker", "--worker", NULL };
    char *envp[] = { NULL };
    pid_t pid;
    uint32_t sequence = s->sup.sequence;
    errno = 0;
    int worker = writ_supervisor_launch_worker(&s->sup, 1, "/proc/self/exe", argv, envp, &pid) == -1 &&
                 errno == EPERM && s->sup.workers == 0;
    struct writ_owner_reply r;
    int started = 1;
    errno = 0;
    struct child role = launch_role(&s->sup, 1, s->channel, &r, &started);
    return worker && role.pidfd < 0 && errno == EPERM && !started && s->sup.roles.count == 0 &&
           s->sup.sequence == sequence;
}

/* One refused or failed provisioning: fail-stop, `sent` replies received,
   the interpreter killed, and no worker can be launched afterwards. */
static void provision_fails(const char *file, int sent, enum writ_owner_outcome outcome, int want_errno,
                            const char *name, const char *detail)
{
    struct scenario s;
    begin_raw(&s, NULL, 0, 0, NULL);
    struct writ_owner_reply r;
    memset(&r, 0, sizeof r);
    r.outcome = WRIT_OWNER_ERROR;
    /* Holding the FIFO's write side open means a read would fail with EAGAIN
       rather than see end of file, so reading it would be observable. */
    int writer = -1;
    if (!strcmp(file, "fifo") && (writer = openat(records, file, O_RDWR | O_NONBLOCK | O_CLOEXEC)) < 0)
        die("open fifo writer");
    errno = 0;
    int failed = writ_supervisor_provision(&s.sup, records, file, &r) == -1;
    int saved = errno;
    if (writer >= 0) close(writer);
    int replied = sent ? (int)s.sup.sequence == sent && r.outcome == outcome && r.contain
                       : s.sup.sequence == 0 && (!want_errno || saved == want_errno);
    check(failed && replied && s.sup.failed && s.sup.contained && interpreter_killed(&s) && unlaunchable(&s),
          name, detail);
    end(&s);
}

static void provisioning(void)
{
    provision_fails("writable", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "group_writable_record_refused",
                    "0620 record: PROVISION_REFUSED, fail-stop, interpreter killed, no worker launchable");
    provision_fails("linked", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "linked_record_refused",
                    "record with two links: PROVISION_REFUSED, fail-stop");
    provision_fails("fifo", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "fifo_record_refused",
                    "FIFO with a writer: not read, facts forwarded, PROVISION_REFUSED, fail-stop");
    provision_fails("mismatch", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "foreign_root_record_refused",
                    "signed record whose issuer root differs: PROVISION_REFUSED, fail-stop");
    provision_fails("unsigned", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "unsigned_record_refused",
                    "protected 0600 record without a signature: PROVISION_REFUSED, fail-stop");
    provision_fails("rewritten", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "rewritten_record_refused",
                    "signed record with role 2 rewritten to 101 afterwards: PROVISION_REFUSED, fail-stop");
    provision_fails("rewritten-worker-canary", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "rewritten_worker_pin_refused",
                    "changing the worker pin after signing invalidates the provisioning record");
    provision_fails("rewritten-input-canary", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "rewritten_input_pin_refused",
                    "changing the input digest after signing invalidates the provisioning record");
    provision_fails("rewritten-service-canary", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "rewritten_service_refused",
                    "changing the service UID after signing invalidates the provisioning record");
    provision_fails("other-key", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "other_key_record_refused",
                    "record signed by the RFC 8032 TEST 2 key: PROVISION_REFUSED, fail-stop");
    provision_fails("stale", 1, WRIT_OWNER_PROVISION_REFUSED, 0, "stale_record_refused",
                    "operator-signed record with serial 1, below the pinned floor 2: PROVISION_REFUSED, fail-stop");
    provision_fails("symlink", 0, WRIT_OWNER_ERROR, ELOOP, "symlink_record_not_followed",
                    "symlink to the canary record: not opened (ELOOP), nothing sent, fail-stop");
    provision_fails("oversized", 0, WRIT_OWNER_ERROR, EFBIG, "oversized_record_not_sent",
                    "4097-byte file: EFBIG, nothing sent, fail-stop");
    provision_fails("via/canary", 0, WRIT_OWNER_ERROR, ELOOP, "intermediate_symlink_not_followed",
                    "canary record through a symlinked directory: ELOOP, nothing sent, fail-stop");
    char escape[300];
    const char *base = strrchr(records_path, '/');
    snprintf(escape, sizeof escape, "..%s/canary", base);
    provision_fails(escape, 0, WRIT_OWNER_ERROR, EXDEV, "record_outside_directory_refused",
                    "canary record named through ..: EXDEV, nothing sent, fail-stop");

    const struct writ_clock_sample samples[] = { at(111) };
    struct scenario s;
    begin_raw(&s, samples, 1, 0, NULL);
    struct writ_owner_reply r;
    int early = unlaunchable(&s);
    command(&s.a, 'r', "A revoke unprovisioned");
    int failed = serve(&s, &r) == -1 && r.outcome == WRIT_OWNER_ERROR && s.sup.sequence == 1;
    check(early && failed && s.sup.failed && interpreter_killed(&s) && unlaunchable(&s),
          "control_before_provision_fail_stop",
          "unprovisioned: worker and role launch refused (EPERM), nothing sent; revoke before PROVISION: interpreter ERROR, fail-stop");
    end(&s);

    begin(&s, NULL, 0);
    failed = writ_supervisor_provision(&s.sup, records, "canary", &r) == -1 && r.outcome == WRIT_OWNER_ERROR &&
             s.sup.sequence == 4;
    check(failed && s.sup.failed && interpreter_killed(&s), "second_provision_fail_stop",
          "a second PROVISION: interpreter ERROR, fail-stop");
    end(&s);
}

static void peer_provision_rejects_inconsistent_reply(const char *file, int contain, size_t stops,
                                                       const char *name)
{
    struct scenario s;
    begin_raw(&s, NULL, 0, 1, NULL);
    struct writ_owner_reply r;
    int failed = writ_supervisor_provision(&s.sup, records, file, &r) == -1 && errno == EPROTO;
    check(failed && is(&r, WRIT_OWNER_PROVISIONED, contain, stops) && s.sup.sequence == 1 &&
          !s.sup.provisioned && s.sup.failed && s.sup.contained && interpreter_killed(&s) && unlaunchable(&s),
          name, "inconsistent provisioning success fails closed before worker or role launch");
    end(&s);
}

static void launching(void)
{
    struct scenario s;
    begin(&s, NULL, 0);
    int clean = 0;
    struct child w = launch(&s.sup, 4, &clean);
    char *argv[] = { "absent", NULL };
    char *envp[] = { NULL };
    pid_t pid;
    errno = 0;
    int zero = writ_supervisor_launch_worker(&s.sup, 0, "/proc/self/exe", argv, envp, &pid) == -1 && errno == EINVAL;
    errno = 0;
    int again = writ_supervisor_launch_worker(&s.sup, 4, "/proc/self/exe", argv, envp, &pid) == -1 && errno == EINVAL;
    check(clean && zero && again && s.sup.workers == 2 && s.sup.worker[1].worker == 4 &&
          s.sup.worker[1].pidfd == w.pidfd && s.sup.worker[1].owned,
          "launch_registers_worker", "after PROVISIONED, launch registers worker 4's pidfd, owned by the driver; worker 0 and a duplicate refused (EINVAL), registry unchanged");
    retire(&w);

    char missing[300];
    snprintf(missing, sizeof missing, "%s/absent-program", records_path);
    int pidfd = writ_supervisor_launch_worker(&s.sup, 5, missing, argv, envp, &pid);
    if (pidfd < 0) die("launch missing program");
    siginfo_t info;
    memset(&info, 0, sizeof info);
    if (waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED)) die("waitid missing program");
    check(info.si_code == CLD_EXITED && info.si_status == 127, "launch_exec_failure_visible",
          "execve of a missing program: the child exits 127");
    end(&s);
}

/* Role processes exist only through Bend's admission. */
static void role_launching(void)
{
    struct scenario s;
    begin(&s, NULL, 0);
    check(role_reports_clean(&s.a) && role_reports_clean(&s.b) && s.sup.roles.count == 2 &&
          s.sup.roles.role[0].index == 1 && s.sup.roles.role[1].index == 2 && s.sup.role_pidfds == 2 &&
          s.sup.role_pidfd[0] == s.a.pidfd && s.sup.role_pidfd[1] == s.b.pidfd,
          "launched_roles_clean", "roles 1 and 2 launched after ROLE_ADMITTED and registered by pidfs identity; each runs its memory file, sealed against write, shrink, grow and seal, with parent-death SIGKILL and only descriptors 0-3, sockets at 0 and 3");

    struct writ_owner_reply r;
    int ok = 1;
    const uint32_t refused[] = { 1, 2, 3, 0 };
    for (size_t i = 0; i < 4; ++i) {
        int started = 1;
        errno = 0;
        struct child c = launch_role(&s.sup, refused[i], s.channel, &r, &started);
        ok = ok && c.pidfd < 0 && errno == EPERM && r.outcome == WRIT_OWNER_ROLE_REFUSED && !r.contain &&
             !started && s.sup.sequence == 4 + i;
    }
    check(ok && !s.sup.failed && !s.sup.contained && s.sup.roles.count == 2,
          "role_launch_refused", "second launch of roles 1 and 2, unmapped role 3 and role 0: ROLE_REFUSED (EPERM), nothing started, not fail-stop");

    int started = 1;
    uint32_t sequence = s.sup.sequence;
    errno = 0;
    struct child c = launch_role(&s.sup, 3, -1, &r, &started);
    check(c.pidfd < 0 && errno == EBADF && !started && s.sup.sequence == sequence && !s.sup.failed,
          "role_launch_bad_descriptor", "negative channel descriptor: EBADF, nothing sent or started");

    command(&s.c, 'r', "C revoke");
    struct writ_owner_reply served;
    s.clock.sample[0] = at(111);
    s.clock.count = 1;
    check(serve(&s, &served) == 0 && is(&served, WRIT_OWNER_CHANNEL_DENIED, 0, 0),
          "test_spawned_sender_denied", "a process the test started itself, sharing the channel: CHANNEL_DENIED");
    end(&s);
}

/* The program a role runs is the one the record pins, in a protected file.
   Roles are not launched at the start here, so role 1 is still free. */
static void role_programs(void)
{
    struct scenario s;
    launch_roles = 0;
    begin(&s, NULL, 0);
    launch_roles = 1;
    struct writ_owner_reply r;
    static const char *const refused[] = { "notelf", "shared-program", "linked-program", "fifo" };
    int ok = 1;
    for (size_t i = 0; i < 4; ++i) {
        int started = 1;
        errno = 0;
        struct child c = launch_program(&s.sup, 1, s.channel, refused[i], &r, &started);
        ok = ok && c.pidfd < 0 && errno == EPERM && r.outcome == WRIT_OWNER_ROLE_REFUSED && !started &&
             s.sup.sequence == 2 + i;
    }
    check(ok && !s.sup.failed && !s.sup.contained && s.sup.roles.count == 0,
          "role_program_refused", "role 1 with an unpinned program, a group-writable or linked copy of the pinned one, or a FIFO: ROLE_REFUSED, nothing started, not fail-stop");

    int started = 1;
    uint32_t sequence = s.sup.sequence;
    errno = 0;
    struct child c = launch_program(&s.sup, 1, s.channel, "program-symlink", &r, &started);
    int symlink_refused = c.pidfd < 0 && errno == ELOOP && !started && s.sup.sequence == sequence;
    errno = 0;
    c = launch_program(&s.sup, 1, s.channel, "absent-program", &r, &started);
    check(symlink_refused && c.pidfd < 0 && errno == ENOENT && !started && s.sup.sequence == sequence && !s.sup.failed,
          "role_program_not_resolved", "a symlink to the pinned program (ELOOP) and a missing program (ENOENT): nothing sent or started, not fail-stop");

    s.a = launch_role(&s.sup, 1, s.channel, &r, &started);
    check(s.a.pidfd >= 0 && r.outcome == WRIT_OWNER_ROLE_ADMITTED && role_reports_clean(&s.a) &&
          s.sup.sequence == sequence + 1 && s.sup.roles.count == 1 && s.sup.roles.role[0].index == 1,
          "role_pinned_program_admitted", "after the refusals, the protected copy whose digest is pinned: ROLE_ADMITTED, running from its sealed memory file");
    end(&s);
}

static int digest_hex_is(const char *message, size_t length, size_t repeat, const char *want)
{
    struct writ_sha256 h;
    unsigned char digest[32];
    char hex[65];
    writ_sha256_init(&h);
    for (size_t i = 0; i < repeat; ++i) writ_sha256_update(&h, message, length);
    writ_sha256_final(&h, digest);
    for (unsigned int i = 0; i < 32; ++i) snprintf(hex + 2 * i, 3, "%02x", digest[i]);
    return !strcmp(hex, want);
}

/* FIPS 180-4 examples, and the record's synthetic pins are those digests. */
static void sha256_vectors(void)
{
    int known = digest_hex_is("abc", 3, 1, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") &&
        digest_hex_is("", 0, 1, "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855") &&
        digest_hex_is("abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq", 56, 1,
                      "248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1") &&
        digest_hex_is("a", 1, 1000000, "cdc76e5c9914fb9281a1c7e284d73e67f1809a48a497200e046d39ccc7112cd0");
    struct writ_sha256 h;
    unsigned char abc[32], empty[32];
    uint32_t words[8];
    writ_sha256_init(&h);
    writ_sha256_update(&h, "abc", 3);
    writ_sha256_final(&h, abc);
    writ_sha256_init(&h);
    writ_sha256_final(&h, empty);
    digest_words(abc, words);
    int pins = !memcmp(words, canary_words + PIN_ROLE1, sizeof words);
    digest_words(empty, words);
    pins = pins && !memcmp(words, canary_words + PIN_ROLE2, sizeof words);
    check(known && pins, "sha256_vectors", "FIPS 180-4 abc, empty, 448-bit and million-a digests; the canary pins are the abc and empty digests");
}

/* Exact ROLE frames: SupervisorRoleLaunchTests.abc_hex() for st_mode
   0o100755, one link, owner and euid 1000 and the abc digest. */
static void role_formatting(void)
{
    static char frame[WRIT_OWNER_FRAME_CAP];
    struct stat st;
    memset(&st, 0, sizeof st);
    st.st_mode = S_IFREG | 0755;
    st.st_nlink = 1;
    st.st_uid = 1000;
    struct writ_sha256 h;
    unsigned char abc[32];
    writ_sha256_init(&h);
    writ_sha256_update(&h, "abc", 3);
    writ_sha256_final(&h, abc);
    const char *want = "LINUXSUP1\tROLE\t1\t0\t0\t0\ted81000001000000e8030000e8030000"
                       "bf1678baeacf018fde4041412322ae5da36103b09c7a179661ff10b4ad1500f2\n";
    size_t n = writ_owner_format_role(1, &st, 1000, abc, frame);
    check(n == strlen(want) && !memcmp(frame, want, n), "frame_role_exact",
          "mode, links, owner, euid and digest words as the Bend fixture abc_hex()");
}

/* Exact PROVISION frames: facts by number, the link count saturated. */
static void provision_formatting(void)
{
    static char frame[WRIT_OWNER_FRAME_CAP];
    static unsigned char big[WRIT_CHANNEL_PAYLOAD_MAX + 1];
    struct stat st;
    memset(&st, 0, sizeof st);
    st.st_mode = S_IFREG | 0600;
    st.st_nlink = 1;
    st.st_uid = 1000;
    const unsigned char bytes[2] = { 0xab, 0x01 };
    const char *want = "LINUXSUP1\tPROVISION\t33152\t1\t1000\t1001\tab01\n";
    size_t n = writ_owner_format_provision(&st, 1001, bytes, 2, frame);
    int exact = n == strlen(want) && !memcmp(frame, want, n);
    st.st_mode = S_IFIFO | 0600;
    st.st_nlink = (nlink_t)UINT32_MAX + 5;
    want = "LINUXSUP1\tPROVISION\t4480\t4294967295\t1000\t1000\t\n";
    n = writ_owner_format_provision(&st, 1000, bytes, 0, frame);
    int saturated = sizeof(nlink_t) <= 4 || (n == strlen(want) && !memcmp(frame, want, n));
    check(exact && saturated && !writ_owner_format_provision(&st, 1000, big, sizeof big, frame) &&
          writ_owner_format_provision(&st, 1000, big, WRIT_CHANNEL_PAYLOAD_MAX, frame),
          "frame_provision_exact", "mode, links, owner and euid by number; links saturate; 4097 bytes refused");
}

/* A malformed reply triggers local fail-stop. Only registered workers
   get shut down, regardless of any effects printed by the peer. */
static int peer_fails_stop(char sender, uint32_t role_seen, int drain, const char *name, const char *detail)
{
    const struct writ_clock_sample samples[] = { at(111) };
    struct scenario s;
    begin_with(&s, samples, 1, 1);
    struct writ_owner_reply r;
    struct child *from = sender == 'a' ? &s.a : &s.b;
    int failed;
    if (drain) {
        failed = writ_supervisor_drain(&s.sup, &r) == -1;
    } else {
        if (sender == 'b') s.sup.roles.role[1].index = role_seen;
        command(from, 'r', "peer send");
        failed = serve(&s, &r) == -1;
    }
    int dead = interpreter_killed(&s);
    int ok = failed && s.sup.failed && s.sup.contained && dead &&
             !alive(&s.w) && alive(&s.a) && alive(&s.b) && alive(&s.c);
    check(ok, name, detail);
    end(&s);
    return ok;
}

/* A ROLE reply other than a clean ROLE_ADMITTED or ROLE_REFUSED is
   fail-stop and starts nothing. The fake answers role 7 with SERVED, role 8
   with ROLE_ADMITTED carrying S1 and role 9 with ROLE_ADMITTED requiring
   containment. */
static void peer_role_fails_stop(uint32_t index, const char *name, const char *detail)
{
    struct scenario s;
    begin_with(&s, NULL, 0, 1);
    struct writ_owner_reply r;
    int started = 1;
    struct child c = launch_role(&s.sup, index, s.channel, &r, &started);
    check(c.pidfd < 0 && !started && s.sup.failed && s.sup.contained && s.sup.roles.count == 2 &&
          interpreter_killed(&s), name, detail);
    end(&s);
}

/* After ROLE_ADMITTED (the fake admits role 5 whatever the digest) the
   sealed copy cannot be executed: the call reports failure, not a pidfd, and
   the supervisor fail-stops, since the interpreter now counts role 5 as
   bound. */
static void role_exec_failure(void)
{
    struct scenario s;
    begin_with(&s, NULL, 0, 1);
    struct writ_owner_reply r;
    int started = 1;
    uint32_t sequence = s.sup.sequence;
    errno = 0;
    struct child c = launch_program(&s.sup, 5, s.channel, "notelf", &r, &started);
    check(c.pidfd < 0 && errno == ENOEXEC && r.outcome == WRIT_OWNER_ROLE_ADMITTED && !started &&
          s.sup.sequence == sequence + 1 && s.sup.failed && s.sup.contained && s.sup.roles.count == 2 &&
          s.sup.role_pidfds == 2 && interpreter_killed(&s),
          "role_exec_failure_fail_stop", "admitted role 5 whose sealed copy is not executable: -1 with the child's ENOEXEC, child reaped, not registered, fail-stop");
    end(&s);
}

/* An admission (the fake admits role 6 whatever it is sent) for a file that
   is not regular leaves nothing to execute: fail-stop, nothing started. */
static void role_unregular_admitted(void)
{
    struct scenario s;
    begin_with(&s, NULL, 0, 1);
    struct writ_owner_reply r;
    int started = 1;
    struct child c = launch_program(&s.sup, 6, s.channel, "fifo", &r, &started);
    check(c.pidfd < 0 && r.outcome == WRIT_OWNER_ROLE_ADMITTED && !started && s.sup.failed &&
          s.sup.roles.count == 2 && interpreter_killed(&s),
          "role_unregular_admitted_fail_stop", "ROLE_ADMITTED for a FIFO: nothing to execute, fail-stop, nothing left running");
    end(&s);
}

static void peer_drain_rejects_effect(unsigned int controls, enum writ_owner_outcome outcome,
                                     const char *name)
{
    const struct writ_clock_sample samples[] = { at(111), at(112) };
    struct scenario s;
    begin_with(&s, samples, 2, 1);
    s.sup.roles.role[1].index = 6;
    struct writ_owner_reply r;
    for (unsigned int i = 0; i < controls; ++i) {
        command(&s.b, 'r', "advance fake peer to malformed drain");
        if (serve(&s, &r) || !is(&r, WRIT_OWNER_CHANNEL_DENIED, 0, 0)) die("prepare malformed drain");
    }
    int failed = writ_supervisor_drain(&s.sup, &r) == -1 && errno == EPROTO;
    check(failed && is(&r, outcome, 1, 1) && s.sup.failed && !alive(&s.w) &&
          interpreter_killed(&s) && alive(&s.a) && alive(&s.b) && alive(&s.c),
          name, "an effect outside DRAIN_STEP causes fail-stop and no successful drain acknowledgment");
    end(&s);
}

static void peer_omits_session_loss_containment(void)
{
    struct scenario s;
    begin_with(&s, NULL, 0, 1);
    int extra_clean = 0;
    struct child extra = launch(&s.sup, 7, &extra_clean);
    if (syscall(SYS_pidfd_send_signal, s.w.pidfd, SIGKILL, NULL, 0) || !reaped_by_kill(&s.w))
        die("reap lost worker before malformed session loss reply");
    settle(&s.w, 1);
    struct writ_owner_reply r;
    int failed = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r) == -1 && errno == EPROTO;
    check(failed && is(&r, WRIT_OWNER_SERVED, 0, 0) && s.sup.failed && s.sup.contained &&
          extra_clean && !alive(&extra) && interpreter_killed(&s),
          "peer_session_loss_without_containment", "native containment precedes rejection of a contradictory session loss reply");
    retire(&extra);
    end(&s);
}

static void malformed_peer(void)
{
    role_unregular_admitted();
    peer_role_fails_stop(7, "peer_role_wrong_outcome", "SERVED for ROLE: fail-stop, interpreter killed, nothing started");
    peer_role_fails_stop(8, "peer_role_effect", "ROLE_ADMITTED with S1: fail-stop, nothing started");
    peer_role_fails_stop(9, "peer_role_contains", "ROLE_ADMITTED requiring containment: fail-stop, nothing started");
    role_exec_failure();
    peer_fails_stop('a', 1, 0, "peer_wrong_operation_outcome", "SERVED for CONTROL: fail-stop, interpreter killed");
    peer_fails_stop('b', 2, 0, "peer_control_effect", "control reply with S1: fail-stop, shutdown of registered workers");
    peer_fails_stop('b', 3, 0, "peer_interpreter_error", "interpreter ERROR: fail-stop, interpreter killed");
    peer_fails_stop('b', 4, 0, "peer_control_false_containment", "REVOKE_REFUSED with containment: fail-stop, shutdown of registered workers");
    peer_fails_stop('b', 5, 0, "peer_control_missing_containment", "REVOKE_APPLIED without containment: fail-stop, shutdown of registered workers");
    peer_fails_stop('a', 0, 1, "peer_drain_wrong_outcome", "REVOKE_APPLIED for DRAIN: fail-stop, shutdown of registered workers");
    peer_drain_rejects_effect(1, WRIT_OWNER_DRAIN_COMPLETE, "peer_drain_complete_with_effect");
    peer_drain_rejects_effect(2, WRIT_OWNER_DRAIN_INCOMPLETE, "peer_drain_incomplete_with_effect");
    peer_omits_session_loss_containment();
}

static void reply_decoding(void)
{
    struct writ_owner_reply r;
    char ok[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tS1,S7";
    check(writ_owner_decode(ok, 3, &r) == 0 && is(&r, WRIT_OWNER_DRAIN_STEP, 1, 2) && r.stop[1] == 7,
          "decode_stop_list", "S1,S7 decoded in order");
    char other[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tR1";
    char order[] = "LINUXSUP1\t4\tCONTAINED\t1\t-";
    char comma[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tS1,";
    char zero[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tS01";
    char name[] = "LINUXSUP1\t3\tREVOKED\t1\t-";
    char flag[] = "LINUXSUP1\t3\tCONTAINED\t2\t-";
    char nine[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tS1,S2,S3,S4,S5,S6,S7,S8,S9";
    char eight[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tS1,S2,S3,S4,S5,S6,S7,S8";
    check(writ_owner_decode(eight, 3, &r) == 0 && r.stops == 8 && r.stop[7] == 8 &&
          writ_owner_decode(nine, 3, &r) != 0,
          "decode_stop_bound", "eight stops decoded, a ninth rejected");
    check(writ_owner_decode(other, 3, &r) && writ_owner_decode(order, 3, &r) &&
          writ_owner_decode(comma, 3, &r) && writ_owner_decode(zero, 3, &r) &&
          writ_owner_decode(name, 3, &r) && writ_owner_decode(flag, 3, &r),
          "decode_rejects", "non-stop effect, wrong sequence, trailing comma, leading zero, unknown outcome, bad flag");
    char deliver[] = "LINUXSUP1\t3\tSERVED\t0\tD1:60:1:1:1";
    char reconcile[] = "LINUXSUP1\t3\tSERVED\t0\tC1:1:2:3:4:5:6:7:8:2:3";
    check(writ_owner_decode(deliver, 3, &r) && writ_owner_decode(reconcile, 3, &r),
          "decode_refuses_unexpected_effects", "SERVED cannot carry input delivery or reconciliation");
    char exact_delivery[] = "LINUXSUP1\t3\tINPUT_DELIVERY\t0\tD7:60:2:3:4:5:6:7:8:9:10:11:4294967295";
    char bad_delivery[] = "LINUXSUP1\t3\tINPUT_DELIVERY\t0\tD7:60:2:3:4:5:6:7:8:9:10:11:4294967295,S7";
    char missing_digest[] = "LINUXSUP1\t3\tINPUT_DELIVERY\t0\tD7:60:2:3:4";
    check(writ_owner_decode(exact_delivery, 3, &r) == 0 && is(&r, WRIT_OWNER_INPUT_DELIVERY, 0, 0) &&
          r.delivery_worker == 7 && r.delivery_input.host == 60 && r.delivery_input.incarnation == 2 &&
          r.delivery_input.slot == 3 && r.delivery_input.generation == 4 && r.delivery_digest[0] == 5 &&
          r.delivery_digest[7] == UINT32_MAX && writ_owner_decode(bad_delivery, 3, &r) &&
          writ_owner_decode(missing_digest, 3, &r),
          "decode_input_delivery", "exact delivery decoded, missing digest and mixed list refused");
    char activation[] = "LINUXSUP1\t3\tWORKER_ADMITTED\t0\tA7:9:60:2:3:4";
    check(writ_owner_decode(activation, 3, &r) == 0 && is(&r, WRIT_OWNER_WORKER_ADMITTED, 0, 0) &&
          r.activation.worker == 7 && r.activation.session == 9 && r.activation.host == 60 &&
          r.activation.incarnation == 2 && r.activation.slot == 3 && r.activation.generation == 4,
          "decode_activation", "worker receipt retains all six identity fields");
    char missing[] = "LINUXSUP1\t3\tWORKER_ADMITTED\t0\t-";
    char truncated[] = "LINUXSUP1\t3\tWORKER_ADMITTED\t0\tA7:9:60:2:3";
    char overflow[] = "LINUXSUP1\t3\tWORKER_ADMITTED\t0\tA7:9:60:2:3:4294967296";
    char wrong_outcome[] = "LINUXSUP1\t3\tDRAIN_STEP\t1\tA7:9:60:2:3:4";
    char mixed[] = "LINUXSUP1\t3\tWORKER_ADMITTED\t0\tA7:9:60:2:3:4,S1";
    check(writ_owner_decode(missing, 3, &r) && writ_owner_decode(truncated, 3, &r) &&
          writ_owner_decode(overflow, 3, &r) && writ_owner_decode(wrong_outcome, 3, &r) &&
          writ_owner_decode(mixed, 3, &r),
          "decode_refuses_bad_activation", "missing, truncated, out-of-range, misplaced and mixed receipts refused");
}

/* Interpose only inside these cases. Later driver round trips use real pidfds. */
static struct {
    int active, ready_on_retry;
    unsigned int clocks, polls;
    int timeouts[2];
} exit_wait;

static struct {
    int active;
    int first, second;
    int first_timeout, second_timeout;
} containment_wait;

int __real_clock_gettime(clockid_t clock, struct timespec *time);
int __wrap_clock_gettime(clockid_t clock, struct timespec *time)
{
    if (timer_arm.active && clock == CLOCK_BOOTTIME) {
        if (timer_arm.clock_error) { errno = EIO; return -1; }
        *time = (struct timespec){ .tv_sec = 100, .tv_nsec = 875000000 };
        return 0;
    }
    if (containment_wait.active && clock == CLOCK_MONOTONIC) {
        *time = (struct timespec){ .tv_sec = containment_wait.first_timeout ? 23 : 20 };
        return 0;
    }
    if (!exit_wait.active || clock != CLOCK_MONOTONIC) return __real_clock_gettime(clock, time);
    const time_t seconds[] = { 20, 20, 23, 25 };
    if (exit_wait.clocks >= sizeof seconds / sizeof seconds[0]) {
        errno = EIO;
        return -1;
    }
    *time = (struct timespec){ .tv_sec = seconds[exit_wait.clocks++] };
    return 0;
}

int __real_timerfd_settime(int fd, int flags, const struct itimerspec *value, struct itimerspec *old);
int __wrap_timerfd_settime(int fd, int flags, const struct itimerspec *value, struct itimerspec *old)
{
    if (!timer_arm.active) return __real_timerfd_settime(fd, flags, value, old);
    ++timer_arm.arms;
    timer_arm.flags = flags;
    timer_arm.schedule = *value;
    if (timer_arm.settime_error) { errno = EIO; return -1; }
    return 0;
}

static void clock_timer_alignment(void)
{
    struct scenario s;
    struct writ_owner_reply r;
    begin(&s, NULL, 0);
    memset(&timer_arm, 0, sizeof timer_arm);
    timer_arm.active = 1;
    int waited = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r);
    timer_arm.active = 0;
    check(waited == 0 && timer_arm.arms == 1 && timer_arm.flags == TFD_TIMER_ABSTIME &&
          timer_arm.schedule.it_value.tv_sec == 101 && timer_arm.schedule.it_value.tv_nsec == 0 &&
          timer_arm.schedule.it_interval.tv_sec == 1 && timer_arm.schedule.it_interval.tv_nsec == 0 &&
          s.clock.next == 0 && alive(&s.w),
          "idle_timer_aligns_to_boottime", "armed at 100.875s for absolute 101s and each whole second after");
    end(&s);
}

static void clock_timer_failure(int clock_error)
{
    struct scenario s;
    struct writ_owner_reply r;
    begin(&s, NULL, 0);
    int before = count_own_fds();
    memset(&timer_arm, 0, sizeof timer_arm);
    timer_arm.active = 1;
    timer_arm.clock_error = clock_error;
    timer_arm.settime_error = !clock_error;
    int failed = writ_supervisor_wait_one(&s.sup, s.channel, 0, &r) == -1 && errno == EIO;
    timer_arm.active = 0;
    check(failed && s.sup.failed && s.sup.clock_timer == -1 && !alive(&s.w) && count_own_fds() == before &&
          timer_arm.arms == (clock_error ? 0u : 1u),
          clock_error ? "idle_timer_clock_error_fails_closed" : "idle_timer_arm_error_closes_fd",
          "timer setup failed, worker exited and no timer descriptor leaked");
    end(&s);
}

int __real_poll(struct pollfd *fds, nfds_t count, int timeout);
int __wrap_poll(struct pollfd *fds, nfds_t count, int timeout)
{
    if (watch_start_policy_wait && !start_policy_wait_ms && count == 1 && fds[0].events == POLLIN) {
        struct stat st;
        if (!fstat(fds[0].fd, &st) && S_ISFIFO(st.st_mode)) start_policy_wait_ms = timeout;
    }
    if (injected_start_error && count == 1 && fds[0].events == POLLIN) {
        struct stat st;
        if (!fstat(fds[0].fd, &st)) {
            if (injected_start_error == EIO && !timeout && !S_ISSOCK(st.st_mode)) _exit(102);
            if (injected_start_error == ETIMEDOUT && timeout > 0 && S_ISSOCK(st.st_mode)) {
                injected_start_error = 0;
                return 0;
            }
        }
    }
    if (containment_wait.active && count == 1 && fds[0].events == POLLIN) {
        if (fds[0].fd == containment_wait.first) containment_wait.first_timeout = timeout;
        if (fds[0].fd == containment_wait.second) containment_wait.second_timeout = timeout;
    }
    if (!exit_wait.active) return __real_poll(fds, count, timeout);
    if (count != 1 || fds[0].fd != 42 || fds[0].events != POLLIN || exit_wait.polls >= 2) {
        errno = EINVAL;
        return -1;
    }
    exit_wait.timeouts[exit_wait.polls++] = timeout;
    if (exit_wait.ready_on_retry && exit_wait.polls == 2) {
        fds[0].revents = POLLIN;
        return 1;
    }
    errno = EINTR;
    return -1;
}

static void interrupted_exit_wait(void)
{
    exit_wait.active = 1;
    int result = writ_owner_wait_worker_exit(42);
    exit_wait.active = 0;
    check(result == -1 && exit_wait.clocks == 4 && exit_wait.polls == 2 &&
          exit_wait.timeouts[0] == 5000 && exit_wait.timeouts[1] == 2000,
          "worker_exit_interrupts_keep_deadline", "interrupts at 3s and 5s leave 2s then no wait");

    memset(&exit_wait, 0, sizeof exit_wait);
    exit_wait.active = 1;
    exit_wait.ready_on_retry = 1;
    result = writ_owner_wait_worker_exit(42);
    exit_wait.active = 0;
    check(result == 0 && exit_wait.clocks == 3 && exit_wait.polls == 2 &&
          exit_wait.timeouts[0] == 5000 && exit_wait.timeouts[1] == 2000,
          "worker_exit_after_interrupt", "a readable pidfd within the remaining 2s succeeds");
}

static void containment_shares_wait_budget(void)
{
    const struct writ_clock_sample sample = at(111);
    struct scenario s;
    begin(&s, &sample, 1);
    int extra_clean = 0;
    struct child extra = launch(&s.sup, 7, &extra_clean);
    command(&s.a, 'r', "A revoke with two workers");
    struct writ_owner_reply r;
    containment_wait.first = s.w.pidfd;
    containment_wait.second = extra.pidfd;
    containment_wait.active = 1;
    int applied = serve(&s, &r) == 0 && is(&r, WRIT_OWNER_REVOKE_APPLIED, 1, 0);
    containment_wait.active = 0;
    check(applied && extra_clean && !alive(&s.w) && !alive(&extra) &&
          containment_wait.first_timeout == 5000 && containment_wait.second_timeout == 2000,
          "containment_shares_wait_budget", "three seconds on the first exit leaves two seconds for the second");
    retire(&extra);
    end(&s);
}

static void boottime(void)
{
    struct writ_clock_sample first = writ_clock_boottime(NULL), second = writ_clock_boottime(NULL);
    check(first.kind == WRIT_CLOCK_READING && second.kind == WRIT_CLOCK_READING && first.now <= second.now,
          "boottime_reading", "CLOCK_BOOTTIME seconds read twice, nondecreasing");
}

int main(int argc, char **argv)
{
    if (argc == 9 && !strcmp(argv[1], "--publication-relay")) {
        signal(SIGPIPE, SIG_IGN);
        alarm(TIMEOUT_SECONDS);
        return publication_relay(argv + 2);
    }
    if (argc == 2 && !strcmp(argv[1], "--worker")) worker_main(0);
    if (argc == 2 && !strcmp(argv[1], "--worker-tree")) worker_main(1);
    if (argc == 2 && !strcmp(argv[1], "--role")) role_main();
    if (argc == 7 && !strcmp(argv[1], "--crash-owner")) crash_owner(argv + 2);
    if (argc == 4 && !strcmp(argv[1], "--identity-worker-cpu")) identity_worker_cpu();
    if (argc == 4 && !strcmp(argv[1], "--identity-worker-input")) input_worker(0);
    if (argc == 4 && !strcmp(argv[1], "--identity-worker-result")) input_worker(1);
    if (argc == 4 && !strcmp(argv[1], "--identity-worker-memory")) identity_worker_memory();
    if (argc == 4 && !strcmp(argv[1], "--identity-worker"))
        identity_worker(argv[2], argv[3], NULL, NULL, NULL);
    if (argc == 7 && !strcmp(argv[1], "--identity-worker"))
        identity_worker(argv[2], argv[3], argv[4], argv[5], argv[6]);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner")) return identity_at(argv + 2, 1, 111, 0, NULL);
    if (argc == 10 && !strcmp(argv[1], "--identity-owner-refuses-migration"))
        return identity_at(argv + 2, 1, 111, EACCES, argv[9]);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-exec-listener-unavailable"))
        return identity_at(argv + 2, 1, 111, ENOTTY, "worker could not install its seccomp exec listener");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-seccomp-unavailable"))
        return identity_at(argv + 2, 1, 111, ENODEV, "worker could not install its syscall allowlist after creating the listener");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-landlock-unavailable"))
        return identity_at(argv + 2, 1, 111, ENOSYS, "pathname socket restriction unavailable when Landlock syscalls are denied");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-namespace-denied"))
        return identity_privileged_setup_denied(argv + 2, "kernel denied namespace setup without CAP_SYS_ADMIN");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-root-denied"))
        return identity_privileged_setup_denied(argv + 2, "kernel denied runtime chroot without CAP_SYS_CHROOT");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-cpu-scheduler-unavailable"))
        return identity_at(argv + 2, 1, 111, EOPNOTSUPP, "worker failed to reset its scheduling policy before admission");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-cpu-throttle"))
        return identity_cpu_limit(argv + 2);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-missing-cpu-limit"))
        return identity_at(argv + 2, 1, 111, ENOENT, "worker cgroup has no CPU controller");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-unlimited-cpu-limit"))
        return identity_at(argv + 2, 1, 111, ERANGE, "worker cgroup cpu.max is unlimited");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-writable-cpu-limit"))
        return identity_at(argv + 2, 1, 111, EACCES, "worker cgroup cpu.max is writable by the worker");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-writable-cpu-burst"))
        return identity_at(argv + 2, 1, 111, EACCES, "worker cgroup cpu.max.burst is writable by the worker");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-memory-exhaustion"))
        return identity_memory_limit(argv + 2);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-missing-memory-limit"))
        return identity_at(argv + 2, 1, 111, ENOENT, "worker cgroup has no memory controller");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-unlimited-memory-limit"))
        return identity_at(argv + 2, 1, 111, ERANGE, "worker cgroup memory.max is unlimited");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-writable-memory-limit"))
        return identity_at(argv + 2, 1, 111, EACCES, "worker cgroup memory.max is writable by the worker");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-unlimited-swap-limit"))
        return identity_at(argv + 2, 1, 111, ERANGE, "worker cgroup memory.swap.max is unlimited");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-writable-swap-limit"))
        return identity_at(argv + 2, 1, 111, EACCES, "worker cgroup memory.swap.max is writable by the worker");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-missing-task-limit"))
        return identity_at(argv + 2, 1, 111, ENOENT, "worker cgroup has no pids.max control");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-unlimited-tasks"))
        return identity_at(argv + 2, 1, 111, ERANGE, "worker cgroup pids.max is unlimited");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-writable-task-limit"))
        return identity_at(argv + 2, 1, 111, EACCES, "worker cgroup pids.max is writable by the worker");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-missing-image-pin"))
        return identity_unapproved_image(argv + 2, "canary", "version 4 provisioned the roles without a worker image pin");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-different-image-pin"))
        return identity_unapproved_image(argv + 2, "invalid-worker-canary", "the local pin matched the ELF and the signed worker pin differed");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-invalid-program"))
        return identity_at(argv + 2, 1, 111, ENOEXEC, "sealed program was not an executable image");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-early-exit"))
        return identity_at(argv + 2, 1, 111, EIO, "child died before readiness");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-timeout"))
        return identity_at(argv + 2, 1, 111, ETIMEDOUT, "startup confirmation timed out");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-policy-timeout"))
        return identity_at(argv + 2, 3, 111, ETIMEDOUT, "startup deadline bounds a stalled policy reply");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-expired"))
        return identity_at(argv + 2, 1, 120, EPERM, "running worker lease expired at activation");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-unknown-worker"))
        return identity_at(argv + 2, 2, 111, EPERM, "worker number has no matching running record");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-malformed-admission"))
        return identity_at(argv + 2, 1, 111, EPROTO, "peer returned inconsistent activation success");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-wrong-worker-receipt"))
        return identity_at(argv + 2, 5, 111, EPROTO, "peer named another worker in the activation receipt");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-changed-input-receipt")) {
        const struct writ_clock_sample samples[] = { at(111), at(112) };
        return identity_owner(argv + 2, 4, samples, 2, EPROTO, "peer changed the admitted input generation",
                              0, NULL, IDENTITY_NORMAL);
    }
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-clock-advances"))
        return identity_clock_changes(argv + 2, at(112), 0, "a later current sample needs a second admission");
    if (argc == 11 && !strcmp(argv[1], "--identity-owner-publication")) {
        publication_probe = argv[9];
        if (publication_probe[0] != '/') die("use an absolute publication probe path");
        if (!strcmp(argv[10], "committed")) expected_publication = WRIT_PUBLICATION_COMMITTED;
        else if (!strcmp(argv[10], "denied")) expected_publication = WRIT_PUBLICATION_DENIED;
        else if (!strcmp(argv[10], "uncertain")) expected_publication = WRIT_PUBLICATION_UNCERTAIN;
        else die("unknown publication fixture outcome");
        return identity_input(argv + 2, IDENTITY_RESULT);
    }
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-result"))
        return identity_input(argv + 2, IDENTITY_RESULT);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-result-oversize"))
        return identity_input(argv + 2, IDENTITY_RESULT_OVERSIZE);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-result-lost"))
        return identity_input(argv + 2, IDENTITY_RESULT_LOST);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-delivery"))
        return identity_input(argv + 2, IDENTITY_INPUT);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-refused"))
        return identity_input(argv + 2, IDENTITY_INPUT_REFUSED);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-expired"))
        return identity_input(argv + 2, IDENTITY_INPUT_EXPIRED);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-clock"))
        return identity_input(argv + 2, IDENTITY_INPUT_CLOCK);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-substituted"))
        return identity_input(argv + 2, IDENTITY_INPUT_SUBSTITUTED);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-migrated"))
        return identity_input(argv + 2, IDENTITY_INPUT_MIGRATED);
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-wrong-uid"))
        return identity_unapproved_service(argv + 2, "wrong-service-uid", "observed worker UID differs from the signed service UID");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-input-wrong-subject"))
        return identity_unapproved_service(argv + 2, "wrong-service-subject", "signed service principal differs from the retained session subject");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-clock-crosses-expiry"))
        return identity_clock_changes(argv + 2, at(120), EPERM, "the lease expired after the first admission");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-clock-unavailable"))
        return identity_clock_changes(argv + 2, (struct writ_clock_sample){ WRIT_CLOCK_UNAVAILABLE, 0 },
                                      EPERM, "the clock became unavailable after the first admission");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-worker-exit"))
        return identity_at(argv + 2, 1, 111, ESTALE, "a registered worker exited after admission");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-interpreter-exit"))
        return identity_at(argv + 2, 1, 111, EPIPE, "the interpreter exited after admission");
    if (argc == 9 && !strcmp(argv[1], "--identity-owner-role-exit")) return identity_role_exits(argv + 2);
    setvbuf(stdout, NULL, _IOLBF, 0);
    alarm(TIMEOUT_SECONDS);
    if (argc < 5 || argc > 9 || argv[1][0] != '/' || argv[2][0] != '/' ||
        argv[3][0] != '/' || argv[4][0] != '/' || (argc >= 6 && argv[5][0] != '/') ||
        (argc >= 7 && argv[6][0] != '/') || (argc >= 8 && argv[7][0] != '/') || (argc == 9 && argv[8][0] != '/')) {
        fprintf(stderr, "usage: %s NODE BRIDGE MODULE FAKE [REVOKE_GROUP [DRAIN_GROUP [RELEASE_GROUP [LOSS_GROUP]]]] (absolute)\n", argv[0]);
        return 1;
    }
    node = argv[1]; bridge = argv[2]; module = argv[3]; fake = argv[4];
    /* A dead interpreter must surface as a failed write, not kill the driver. */
    if (signal(SIGPIPE, SIG_IGN) == SIG_ERR) die("ignore SIGPIPE");
    /* A blocked signal the launched worker must not inherit. */
    sigset_t blocked;
    sigemptyset(&blocked);
    sigaddset(&blocked, SIGUSR2);
    if (sigprocmask(SIG_BLOCK, &blocked, NULL)) die("block SIGUSR2");
    printf("INFO supervisor-owner-test: owned processes only, timeout %us\n", TIMEOUT_SECONDS);
    int profile = writ_channel_profile_check();
    if (profile == ENOTSUP) { errno = ENOTSUP; unsupported("pidfs, SO_PASSPIDFD or SO_PASSRIGHTS"); }
    if (profile) { errno = profile; die("profile check"); }
    make_records();
    record_bytes(source_words, APPROVAL_WORDS, submit_source);
    record_bytes(write_words, APPROVAL_WORDS, submit_write);
    /* Launched workers must not inherit this (see worker_main). */
    inheritable = dup(records);
    if (inheritable < 0) die("dup");
    int baseline = count_own_fds();

    reply_decoding();
    frame_formatting();
    provision_formatting();
    sha256_vectors();
    role_formatting();
    launching();
    role_launching();
    role_programs();
    provisioning();
    peer_provision_rejects_inconsistent_reply("writable", 0, 1, "peer_provisioned_with_effect");
    peer_provision_rejects_inconsistent_reply("linked", 1, 0, "peer_provisioned_with_containment");
    boottime();
    interrupted_exit_wait();
    containment_shares_wait_budget();
    ordered_revocation();
    approval_submission();
    regressing_clock();
    expired_and_unavailable();
    unregistered_worker();
    incomplete_containment();
    interpreter_loss();
    require_live_interpreter();
    idle_interpreter_loss();
    idle_grant_expiry();
    clock_timer_alignment();
    clock_timer_failure(1);
    clock_timer_failure(0);
    interpreter_exit_precedes_queued_control();
    malformed_peer();
    reject_non_cgroup();
    drain_first_quiesces();
    release_retries_unconfirmed_exit();
    worker_loss(NULL);
    role_loss(1);
    role_loss(0);
    if (argc >= 6) cgroup_descendant(argv[5]);
    if (argc >= 7) cgroup_drain_first(argv[6]);
    if (argc >= 8) cgroup_release(argv[7]);
    if (argc == 9) worker_loss(argv[8]);

    check(count_own_fds() == baseline, "descriptor_cleanup", "descriptor count unchanged");
    close(inheritable);
    remove_records();
    printf("RESULT %s (%d failures)\n", failures ? "FAIL" : "PASS", failures);
    return failures ? 1 : 0;
}
