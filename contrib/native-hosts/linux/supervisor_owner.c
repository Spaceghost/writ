#define _GNU_SOURCE
#include "ancillary.h"
#include "supervisor_owner.h"
#include "sha256.h"
#include "worker_identity.h"

#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/landlock.h>
#include <linux/magic.h>
#include <linux/mount.h>
#include <linux/openat2.h>
#include <linux/sched.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdio.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/timerfd.h>
#include <sys/vfs.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

/* A stop is acknowledged only after the worker has exited. */
#define STOP_WAIT_MILLISECONDS 5000

static const char *const outcome_names[] = {
    [WRIT_OWNER_REVOKE_APPLIED] = "REVOKE_APPLIED",
    [WRIT_OWNER_REVOKE_REFUSED] = "REVOKE_REFUSED",
    [WRIT_OWNER_CHANNEL_DENIED] = "CHANNEL_DENIED",
    [WRIT_OWNER_CONTROL_UNDECODED] = "CONTROL_UNDECODED",
    [WRIT_OWNER_CONTAINED] = "CONTAINED",
    [WRIT_OWNER_SERVED] = "SERVED",
    [WRIT_OWNER_NOT_FRAMED] = "NOT_FRAMED",
    [WRIT_OWNER_DRAIN_STEP] = "DRAIN_STEP",
    [WRIT_OWNER_DRAIN_COMPLETE] = "DRAIN_COMPLETE",
    [WRIT_OWNER_DRAIN_INCOMPLETE] = "DRAIN_INCOMPLETE",
    [WRIT_OWNER_ERROR] = "ERROR",
    [WRIT_OWNER_STOPPED] = "STOPPED",
    [WRIT_OWNER_EXHAUSTED] = "EXHAUSTED",
    [WRIT_OWNER_PROVISIONED] = "PROVISIONED",
    [WRIT_OWNER_PROVISION_REFUSED] = "PROVISION_REFUSED",
    [WRIT_OWNER_APPROVAL_ACCEPTED] = "APPROVAL_ACCEPTED",
    [WRIT_OWNER_APPROVAL_REFUSED] = "APPROVAL_REFUSED",
    [WRIT_OWNER_ROLE_ADMITTED] = "ROLE_ADMITTED",
    [WRIT_OWNER_ROLE_REFUSED] = "ROLE_REFUSED",
    [WRIT_OWNER_CLOCK_CURRENT] = "CLOCK_CURRENT",
    [WRIT_OWNER_WORKER_ADMITTED] = "WORKER_ADMITTED",
    [WRIT_OWNER_INPUT_DELIVERY] = "INPUT_DELIVERY",
    [WRIT_OWNER_DELIVERY_REFUSED] = "DELIVERY_REFUSED",
    [WRIT_OWNER_RESULT_SEALED] = "RESULT_SEALED",
    [WRIT_OWNER_RESULT_REFUSED] = "RESULT_REFUSED",
    [WRIT_OWNER_PUBLICATION_COMMITTED] = "PUBLICATION_COMMITTED",
    [WRIT_OWNER_PUBLICATION_DENIED] = "PUBLICATION_DENIED",
};

struct writ_clock_sample writ_clock_boottime(void *unused)
{
    (void)unused;
    struct timespec ts;
    if (clock_gettime(CLOCK_BOOTTIME, &ts) || ts.tv_sec < 0)
        return (struct writ_clock_sample){ WRIT_CLOCK_UNAVAILABLE, 0 };
    if ((uint64_t)ts.tv_sec > UINT32_MAX)
        return (struct writ_clock_sample){ WRIT_CLOCK_OVERFLOW, 0 };
    return (struct writ_clock_sample){ WRIT_CLOCK_READING, (uint32_t)ts.tv_sec };
}

int writ_supervisor_init(struct writ_supervisor *s, struct writ_policy *policy,
                         writ_clock_source clock, void *clock_context)
{
    memset(s, 0, sizeof *s);
    s->policy = policy;
    s->clock = clock;
    s->clock_context = clock_context;
    s->policy_pidfd = -1;
    s->clock_timer = -1;
    s->worker_group = s->worker_group_kill = s->worker_group_events = -1;
    s->worker_program = s->worker_root = -1;
    if (!policy || !policy->live || policy->pid <= 0) errno = EINVAL;
    else {
        /* The policy owns this child and has not reaped it. */
        s->policy_pidfd = (int)syscall(SYS_pidfd_open, policy->pid, 0);
        if (s->policy_pidfd >= 0) return 0;
    }
    s->failed = 1;
    s->contained = 1;
    return -1;
}

/* The recursive populated flag stays set while any live member remains.
   Accept only the kernel's complete populated line, even if other keys
   are added to the control file. */
static int group_populated(int events)
{
    char text[128];
    ssize_t size = pread(events, text, sizeof text - 1, 0);
    if (size < 0) return -1;
    text[size] = 0;
    for (const char *line = text; line;) {
        if (!strncmp(line, "populated 0\n", 12)) return 0;
        if (!strncmp(line, "populated 1\n", 12)) return 1;
        line = strchr(line, '\n');
        if (line) ++line;
    }
    errno = EPROTO;
    return -1;
}

int writ_supervisor_set_worker_cgroup(struct writ_supervisor *s, int dirfd)
{
    if (s->contained || s->workers || s->worker_group >= 0) { errno = EPERM; return -1; }
    struct statfs fs;
    if (fstatfs(dirfd, &fs)) return -1;
    if (fs.f_type != CGROUP2_SUPER_MAGIC) { errno = EINVAL; return -1; }
    int group = fcntl(dirfd, F_DUPFD_CLOEXEC, 3);
    if (group < 0) return -1;
    int events = openat(group, "cgroup.events", O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    int kill_fd = -1;
    if (events >= 0) {
        int populated = group_populated(events);
        if (populated > 0) errno = EBUSY;
        if (populated == 0) kill_fd = openat(group, "cgroup.kill", O_WRONLY | O_CLOEXEC | O_NOFOLLOW);
    }
    if (kill_fd < 0) {
        int saved = errno;
        if (events >= 0) close(events);
        close(group);
        errno = saved;
        return -1;
    }
    s->worker_group = group;
    s->worker_group_kill = kill_fd;
    s->worker_group_events = events;
    return 0;
}

int writ_supervisor_set_worker_identity(struct writ_supervisor *s, uid_t uid, gid_t gid)
{
    if (!uid || !gid || uid == (uid_t)-1 || gid == (gid_t)-1) { errno = EINVAL; return -1; }
    if (s->contained || s->workers || s->worker_group < 0 || s->worker_uid || geteuid() != 0) {
        errno = EPERM;
        return -1;
    }
    s->worker_uid = uid;
    s->worker_gid = gid;
    return 0;
}

int writ_supervisor_set_worker_root(struct writ_supervisor *s, int dirfd)
{
    if (!s->worker_uid || s->contained || s->workers || s->worker_root >= 0) { errno = EPERM; return -1; }
    struct stat directory, current_root;
    if (fstat(dirfd, &directory) || stat("/", &current_root)) return -1;
    if (!S_ISDIR(directory.st_mode)) { errno = ENOTDIR; return -1; }
    if (directory.st_uid != 0 || (directory.st_mode & 0022) ||
        (directory.st_dev == current_root.st_dev && directory.st_ino == current_root.st_ino)) {
        errno = EACCES;
        return -1;
    }
    int retained = fcntl(dirfd, F_DUPFD_CLOEXEC, 3);
    if (retained < 0) return -1;
    s->worker_root = retained;
    return 0;
}

/* 0 when `worker` can be registered: nonzero, not yet registered, room left. */
static int worker_room(const struct writ_supervisor *s, uint32_t worker)
{
    if (!worker) { errno = EINVAL; return -1; }
    for (size_t i = 0; i < s->workers; ++i)
        if (s->worker[i].worker == worker) { errno = EINVAL; return -1; }
    if (s->workers == WRIT_OWNER_WORKERS) { errno = ENOSPC; return -1; }
    return 0;
}

static void register_worker(struct writ_supervisor *s, uint32_t worker, int pidfd, int owned)
{
    s->worker[s->workers].worker = worker;
    s->worker[s->workers].pidfd = pidfd;
    s->worker[s->workers].owned = owned;
    s->worker[s->workers].input_sender = -1;
    s->worker[s->workers].input_delivered = 0;
    s->worker[s->workers].result_reader = -1;
    s->worker[s->workers].result_file = -1;
    s->worker[s->workers].result_limit = 0;
    s->worker[s->workers].result_length = 0;
    s->worker[s->workers].activation = (struct writ_worker_activation){0};
    ++s->workers;
}

static int contain_workers(struct writ_supervisor *s);
static int fail_stop(struct writ_supervisor *s);
static int worker_startup(struct writ_supervisor *s, uint32_t worker, pid_t child, int pidfd, int fd, int input_worker,
                          int *policy_contained, struct writ_worker_activation *activation);

int writ_supervisor_release(struct writ_supervisor *s)
{
    s->failed = 1;
    s->contained = 1;
    if ((s->workers || s->worker_group >= 0) && !s->worker_shutdown_confirmed && contain_workers(s)) {
        errno = EIO;
        return -1;
    }
    if (s->worker_group_events >= 0) close(s->worker_group_events);
    if (s->worker_group_kill >= 0) close(s->worker_group_kill);
    if (s->worker_group >= 0) close(s->worker_group);
    s->worker_group = s->worker_group_kill = s->worker_group_events = -1;
    if (s->worker_program >= 0) close(s->worker_program);
    if (s->worker_root >= 0) close(s->worker_root);
    s->worker_program = s->worker_root = -1;
    if (s->clock_timer >= 0) close(s->clock_timer);
    s->clock_timer = -1;
    if (s->policy_pidfd >= 0) close(s->policy_pidfd);
    s->policy_pidfd = -1;
    for (size_t i = 0; i < s->workers; ++i)
        if (s->worker[i].owned) close(s->worker[i].pidfd);
    s->workers = 0;
    for (size_t i = 0; i < s->role_pidfds; ++i) close(s->role_pidfd[i]);
    s->role_pidfds = 0;
    memset(&s->roles, 0, sizeof s->roles);
    return 0;
}

#ifdef WRIT_OWNER_TESTING
int writ_supervisor_add_worker(struct writ_supervisor *s, uint32_t worker, int pidfd)
{
    if (pidfd < 0) { errno = EINVAL; return -1; }
    if (worker_room(s, worker)) return -1;
    register_worker(s, worker, pidfd, 0);
    return 0;
}
#endif

#ifndef CLOSE_RANGE_CLOEXEC
#define CLOSE_RANGE_CLOEXEC (1u << 2)
#endif
#ifndef PIDFD_THREAD
#define PIDFD_THREAD O_EXCL
#endif

/* A worker keeps only 0 to 2, or its optional input on 0 in dedicated-identity
   mode. A role process gets
   `input` as descriptor 0 and `channel` (its end of the supervisor channel)
   as descriptor 3, keeps 1 and 2, and nothing else. Both are first copied
   above 3 so that neither dup2 overwrites the other's source. `status` is
   the write end of a close-on-exec pipe: a role child that fails before
   execve writes its errno there, and a successful execve closes it.
   `program` is the sealed memory file the role child executes. */
struct child_fds { int input, channel, status, program; };
struct worker_launch {
    int group, root, parent_thread, status, peer, program, input, input_sender, output;
    uid_t uid;
    gid_t gid;
};

static int write_exec_status(int fd, int status)
{
    ssize_t written;
    do written = write(fd, &status, sizeof status); while (written < 0 && errno == EINTR);
    return written == (ssize_t)sizeof status ? 0 : -1;
}

static int send_descriptor(int fd, int descriptor)
{
    int ready = 0;
    struct iovec payload = { .iov_base = &ready, .iov_len = sizeof ready };
    union { struct cmsghdr align; unsigned char data[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct msghdr msg = { .msg_iov = &payload, .msg_iovlen = 1,
                          .msg_control = control.data, .msg_controllen = sizeof control.data };
    struct cmsghdr *rights = CMSG_FIRSTHDR(&msg);
    rights->cmsg_level = SOL_SOCKET;
    rights->cmsg_type = SCM_RIGHTS;
    rights->cmsg_len = CMSG_LEN(sizeof descriptor);
    memcpy(CMSG_DATA(rights), &descriptor, sizeof descriptor);
    ssize_t sent = sendmsg(fd, &msg, MSG_DONTWAIT | MSG_NOSIGNAL);
    if (sent == (ssize_t)sizeof ready) return 0;
    if (sent >= 0) errno = EIO;
    return -1;
}

static _Noreturn void child_failed(int status)
{
    int error = errno;
    if (status >= 0) (void)write_exec_status(status, error);
    _exit(127);
}

/* Migration requires write permission on the common ancestor. Check each
   possible common ancestor in this mount using the worker's final identity. */
static int worker_migration_controls_protected(int group)
{
    const struct open_how how = { .flags = O_PATH | O_DIRECTORY | O_CLOEXEC, .resolve = RESOLVE_NO_XDEV };
    int current = group;
    int protected = 0;
    for (;;) {
        if (syscall(SYS_faccessat2, current, "cgroup.procs", W_OK, AT_EACCESS) == 0 || errno != EACCES ||
            syscall(SYS_faccessat2, current, "cgroup.threads", W_OK, AT_EACCESS) == 0 || errno != EACCES) break;
        int parent = (int)syscall(SYS_openat2, current, "..", &how, sizeof how);
        if (parent < 0) { protected = errno == EXDEV; break; }
        struct stat here, above;
        int known = !fstat(current, &here) && !fstat(parent, &above);
        if (!known || here.st_ino == above.st_ino) {
            close(parent);
            protected = known;
            break;
        }
        if (current != group) close(current);
        current = parent;
    }
    if (current != group) close(current);
    return protected;
}

enum worker_limit_format { LIMIT_POSITIVE, LIMIT_NONNEGATIVE, LIMIT_CPU_BANDWIDTH };

static const char *positive_decimal_end(const char *value, const char *end)
{
    if (value == end || *value < '1' || *value > '9') return NULL;
    do ++value; while (value < end && *value >= '0' && *value <= '9');
    return value;
}

static int worker_limit_valid(const char *value, ssize_t size, enum worker_limit_format format)
{
    if (size < 2 || value[size - 1] != '\n') return 0;
    const char *line_end = value + size - 1;
    if (format == LIMIT_NONNEGATIVE && size == 2 && *value == '0') return 1;
    const char *first_end = positive_decimal_end(value, line_end);
    if (format != LIMIT_CPU_BANDWIDTH) return first_end == line_end;
    return first_end && first_end < line_end && *first_end == ' ' &&
           positive_decimal_end(first_end + 1, line_end) == line_end;
}

/* The trusted host configures the limit. Check the kernel value and the
   worker's access before the child can report readiness. */
static int worker_limit_protected(int group, const char *name, enum worker_limit_format format)
{
    if (syscall(SYS_faccessat2, group, name, W_OK, AT_EACCESS) == 0) {
        errno = EACCES;
        return -1;
    }
    if (errno != EACCES) return -1;
    int fd = openat(group, name, O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return -1;
    char limit[48];
    ssize_t size = read(fd, limit, sizeof limit);
    int saved = errno;
    close(fd);
    if (size < 0) { errno = saved; return -1; }
    if (worker_limit_valid(limit, size, format)) return 0;
    errno = ERANGE;
    return -1;
}

static int set_worker_cpu_class(void)
{
    const struct rlimit realtime = {0, 0};
    const struct sched_param normal = { .sched_priority = 0 };
    /* The cgroup bandwidth controller governs fair scheduling. Reset the
       inherited policy and remove the worker's realtime allowance. */
    if (setrlimit(RLIMIT_RTPRIO, &realtime)) return -1;
    return (int)syscall(SYS_sched_setscheduler, 0, SCHED_OTHER, &normal);
}

#ifndef LANDLOCK_ACCESS_FS_RESOLVE_UNIX
#define LANDLOCK_ACCESS_FS_RESOLVE_UNIX (1ULL << 16)
#endif

#ifndef LANDLOCK_SCOPE_SIGNAL
#define LANDLOCK_SCOPE_SIGNAL (1ULL << 1)
#endif

/* Use the stable UAPI prefix through `scoped` even with older build headers.
   The ABI check applies to the running kernel. */
static int restrict_worker_ipc(void)
{
    long abi = syscall(SYS_landlock_create_ruleset, NULL, 0, LANDLOCK_CREATE_RULESET_VERSION);
    if (abi < 0) return -1;
    if (abi < 9) { errno = EOPNOTSUPP; return -1; }
    const struct {
        uint64_t handled_access_fs;
        uint64_t handled_access_net;
        uint64_t scoped;
    } rules = {
        .handled_access_fs = LANDLOCK_ACCESS_FS_RESOLVE_UNIX,
        .scoped = LANDLOCK_SCOPE_SIGNAL,
    };
    int fd = (int)syscall(SYS_landlock_create_ruleset, &rules, sizeof rules, 0);
    if (fd < 0) return -1;
    long result = syscall(SYS_landlock_restrict_self, fd, 0);
    int saved = errno;
    close(fd);
    if (result) { errno = saved; return -1; }
    return 0;
}

/* Use a detached, nonrecursive mount. The configured directory becomes
   the mount root, with no inherited submounts or mount propagation. */
static int enter_worker_root(int dirfd)
{
    int tree = (int)syscall(SYS_open_tree, dirfd, "", AT_EMPTY_PATH | OPEN_TREE_CLONE | OPEN_TREE_CLOEXEC);
    if (tree < 0) return -1;
    const struct mount_attr attrs = { .attr_set = MOUNT_ATTR_RDONLY | MOUNT_ATTR_NODEV | MOUNT_ATTR_NOSUID };
    int bad = syscall(SYS_mount_setattr, tree, "", AT_EMPTY_PATH, &attrs, sizeof attrs) ||
              fchdir(tree) || chroot(".") || chdir("/");
    int saved = errno;
    close(tree);
    if (bad) { errno = saved; return -1; }
    return 0;
}

static const char worker_exec_path[] = "";

/* The listener has one owner after the trusted child transfers it.
   The second filter confines descriptor receipt to the worker's input. */
static int install_worker_exec_listener(void)
{
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_execveat, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_USER_NOTIF),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
    };
    const struct sock_fprog program = { .len = sizeof filter / sizeof filter[0], .filter = filter };
    return (int)syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, SECCOMP_FILTER_FLAG_NEW_LISTENER, &program);
}

#define WORKER_ALLOW(n) \
    BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (n), 0, 1), \
    BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)

static int install_worker_filter(int input_worker)
{
#if defined(__x86_64__) && !defined(__ILP32__)
    const uint32_t clone_flags = (uint32_t)(SIGCHLD | CLONE_VM | CLONE_FS | CLONE_FILES |
        CLONE_SIGHAND | CLONE_THREAD | CLONE_SYSVSEM | CLONE_SETTLS | CLONE_PARENT_SETTID |
        CLONE_CHILD_SETTID | CLONE_CHILD_CLEARTID);
    struct sock_filter filter[] = {
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch)),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_X86_64, 1, 0),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr)),
        /* x32 shares AUDIT_ARCH_X86_64 but uses another syscall table. */
        BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, 0x40000000u, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS),
        /* Ordinary workers can fork under the existing namespaces and
           cgroup. The input endpoint stays with one lifetime. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone3, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | ENOSYS),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_clone, 0, 7),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0]) + 4),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 4),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_STMT(BPF_ALU | BPF_AND | BPF_K, ~clone_flags),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, input_worker ? SECCOMP_RET_ERRNO | EPERM : SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* Resource queries are for the current process only. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_prlimit64, 0, 8),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 5),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[2])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 3),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[2]) + 4),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* Scheduling changes are restricted to the caller. The kernel
           enforces the worker's zero realtime priority allowance. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_sched_setscheduler, 0, 4),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, 0, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_prctl, 0, 5),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, PR_GET_NO_NEW_PRIVS, 1, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, PR_GET_PDEATHSIG, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* Input workers use their preopened endpoint. The listed
           families are for exec-only workers, and socketpair is denied. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_socket, 0, 6),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_UNIX, 2, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET, 1, 0),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AF_INET6, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, input_worker ? SECCOMP_RET_ERRNO | EPERM : SECCOMP_RET_ALLOW),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* FD 0 is the sole receive endpoint supplied by the supervisor.
           Input workers cannot create sockets or send ancillary data. */
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, SYS_recvmsg, 0, 4),
        BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, args[0])),
        BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, STDIN_FILENO, 0, 1),
        BPF_STMT(BPF_RET | BPF_K, input_worker ? SECCOMP_RET_ALLOW : SECCOMP_RET_ERRNO | EPERM),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM),
        /* The loader and worker use the curated runtime within the
           filesystem, namespace and Landlock boundaries. */
        WORKER_ALLOW(SYS_execveat),
        WORKER_ALLOW(SYS_openat), WORKER_ALLOW(SYS_open), WORKER_ALLOW(SYS_close),
        WORKER_ALLOW(SYS_read), WORKER_ALLOW(SYS_write), WORKER_ALLOW(SYS_pread64),
        WORKER_ALLOW(SYS_lseek), WORKER_ALLOW(SYS_fcntl), WORKER_ALLOW(SYS_getdents64),
        WORKER_ALLOW(SYS_fstat), WORKER_ALLOW(SYS_newfstatat), WORKER_ALLOW(SYS_statx),
        WORKER_ALLOW(SYS_access), WORKER_ALLOW(SYS_faccessat2), WORKER_ALLOW(SYS_readlink),
        WORKER_ALLOW(SYS_readlinkat), WORKER_ALLOW(SYS_getcwd),
        WORKER_ALLOW(SYS_mmap), WORKER_ALLOW(SYS_mprotect), WORKER_ALLOW(SYS_munmap),
        WORKER_ALLOW(SYS_mremap), WORKER_ALLOW(SYS_madvise), WORKER_ALLOW(SYS_brk),
        WORKER_ALLOW(SYS_arch_prctl), WORKER_ALLOW(SYS_set_tid_address),
        WORKER_ALLOW(SYS_set_robust_list), WORKER_ALLOW(SYS_rseq), WORKER_ALLOW(SYS_futex),
        WORKER_ALLOW(SYS_getrandom), WORKER_ALLOW(SYS_clock_gettime), WORKER_ALLOW(SYS_poll),
        WORKER_ALLOW(SYS_clock_nanosleep), WORKER_ALLOW(SYS_pause),
        WORKER_ALLOW(SYS_getpid), WORKER_ALLOW(SYS_getppid), WORKER_ALLOW(SYS_gettid),
        WORKER_ALLOW(SYS_getsid), WORKER_ALLOW(SYS_getpgrp),
        WORKER_ALLOW(SYS_getuid), WORKER_ALLOW(SYS_geteuid), WORKER_ALLOW(SYS_getresuid),
        WORKER_ALLOW(SYS_getgid), WORKER_ALLOW(SYS_getegid), WORKER_ALLOW(SYS_getresgid),
        WORKER_ALLOW(SYS_getgroups), WORKER_ALLOW(SYS_capget), WORKER_ALLOW(SYS_getrlimit),
        WORKER_ALLOW(SYS_sched_getscheduler), WORKER_ALLOW(SYS_sched_yield),
        WORKER_ALLOW(SYS_connect), WORKER_ALLOW(SYS_msgctl),
        WORKER_ALLOW(SYS_kill), WORKER_ALLOW(SYS_tgkill), WORKER_ALLOW(SYS_pidfd_open),
        WORKER_ALLOW(SYS_pidfd_send_signal), WORKER_ALLOW(SYS_wait4),
        WORKER_ALLOW(SYS_rt_sigaction), WORKER_ALLOW(SYS_rt_sigprocmask),
        WORKER_ALLOW(SYS_rt_sigreturn), WORKER_ALLOW(SYS_sigaltstack),
        WORKER_ALLOW(SYS_exit), WORKER_ALLOW(SYS_exit_group),
        BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
    };
    const struct sock_fprog program = { .len = sizeof filter / sizeof filter[0], .filter = filter };
    return (int)syscall(SYS_seccomp, SECCOMP_SET_MODE_FILTER, 0, &program);
#else
    (void)input_worker;
    errno = EOPNOTSUPP;
    return -1;
#endif
}

#undef WORKER_ALLOW

/* In the child between clone3 and execve: only async-signal-safe calls.
   Every signal is still blocked (see spawn_child), so no handler inherited
   from the supervisor runs before the dispositions are reset. */
static _Noreturn void exec_child(pid_t parent, const char *path, char *const argv[], char *const envp[],
                                 const struct child_fds *fds, const struct worker_launch *worker)
{
    int status = worker ? worker->status : -1;
    int program = -1;
    if (status >= 0) close(worker->peer);
    if (fds && (status = fcntl(fds->status, F_DUPFD_CLOEXEC, 4)) < 0) child_failed(fds->status);
    if (fds && (program = fcntl(fds->program, F_DUPFD_CLOEXEC, 4)) < 0) child_failed(status);
    struct sigaction dfl;
    memset(&dfl, 0, sizeof dfl);
    dfl.sa_handler = SIG_DFL;
    for (int sig = 1; sig < NSIG; ++sig) (void)sigaction(sig, &dfl, NULL);
    /* A worker or role process must not outlive the supervisor thread that
       launched it. */
    if (prctl(PR_SET_PDEATHSIG, SIGKILL)) child_failed(status);
    if (getppid() != parent) { errno = ESRCH; child_failed(status); }
    int isolated = worker && worker->uid;
    if (isolated) {
        /* Create empty network and IPC namespaces while the trusted
           prelude still has the capability to create them. */
        if (syscall(SYS_unshare, CLONE_NEWNET | CLONE_NEWIPC) || enter_worker_root(worker->root))
            child_failed(status);
        if (set_worker_cpu_class() || writ_drop_worker_identity(worker->uid, worker->gid, parent))
            child_failed(status);
        /* A credential change clears PDEATHSIG. Check the original thread
           after rearming it, even if another thread has become our parent. */
        struct pollfd launcher = { .fd = worker->parent_thread, .events = POLLIN };
        int ready = poll(&launcher, 1, 0);
        if (ready > 0) errno = ESRCH;
        if (ready != 0) child_failed(status);
        /* Closing descriptors leaves the inherited controlling tty. */
        if (setsid() < 0) child_failed(status);
        if (!worker_migration_controls_protected(worker->group)) { errno = EACCES; child_failed(status); }
        if (worker_limit_protected(worker->group, "pids.max", LIMIT_POSITIVE) ||
            worker_limit_protected(worker->group, "memory.max", LIMIT_POSITIVE) ||
            worker_limit_protected(worker->group, "memory.swap.max", LIMIT_NONNEGATIVE) ||
            worker_limit_protected(worker->group, "cpu.max", LIMIT_CPU_BANDWIDTH) ||
            worker_limit_protected(worker->group, "cpu.max.burst", LIMIT_NONNEGATIVE) ||
            restrict_worker_ipc()) child_failed(status);
    }
    sigset_t none;
    sigemptyset(&none);
    if (sigprocmask(SIG_SETMASK, &none, NULL)) child_failed(status);
    if (fds) {
        int input = fcntl(fds->input, F_DUPFD, 4);
        int channel = fcntl(fds->channel, F_DUPFD, 4);
        if (input < 0 || channel < 0 || dup2(input, 0) != 0 || dup2(channel, 3) != 3) child_failed(status);
        /* The child must not inherit the interpreter's pipes, another role's
           channel end or any other supervisor descriptor. Marking them
           close-on-exec (rather than closing) keeps `status` open until a
           successful execve. */
        if (syscall(SYS_close_range, 4u, ~0u, CLOSE_RANGE_CLOEXEC)) child_failed(status);
        /* Exactly the sealed bytes Bend admitted, never a path. */
        syscall(SYS_execveat, program, "", argv, envp, AT_EMPTY_PATH);
        child_failed(status);
    }
    /* An isolated worker must not inherit a supervisor-opened control file,
       even if a caller placed it in a standard descriptor slot. */
    if (isolated) {
        if (worker->input_sender >= 0) close(worker->input_sender);
        if (syscall(SYS_close_range, 0u, ~0u, CLOSE_RANGE_CLOEXEC)) child_failed(status);
        if (worker->input >= 0 &&
            (dup2(worker->input, STDIN_FILENO) < 0 || fcntl(STDIN_FILENO, F_SETFD, 0))) child_failed(status);
        if (worker->output >= 0 &&
            (dup2(worker->output, STDOUT_FILENO) < 0 || fcntl(STDOUT_FILENO, F_SETFD, 0))) child_failed(status);
        int listener = install_worker_exec_listener();
        if (listener < 0 || send_descriptor(status, listener)) child_failed(status);
        if (close(listener) || install_worker_filter(worker->input >= 0)) child_failed(status);
        if (write_exec_status(status, 0)) _exit(127);
        syscall(SYS_execveat, (long)worker->program, worker_exec_path, argv, envp, (long)AT_EMPTY_PATH);
        child_failed(status);
    }
    if (syscall(SYS_close_range, 3u, ~0u, 0u)) _exit(127);
    execve(path, argv, envp);
    child_failed(status);
}

/* clone3 with every signal blocked in the caller across it; returns the
   child's pid with `*pidfd` set, or -1 with errno. */
static long spawn_child(const char *path, char *const argv[], char *const envp[],
                        const struct child_fds *fds, const struct worker_launch *worker, int *pidfd)
{
    sigset_t all, old;
    sigfillset(&all);
    if (sigprocmask(SIG_SETMASK, &all, &old)) return -1;
    pid_t parent = getpid();
    *pidfd = -1;
    struct clone_args args;
    memset(&args, 0, sizeof args);
    args.flags = CLONE_PIDFD;
    if (worker && worker->group >= 0) {
        args.flags |= CLONE_INTO_CGROUP;
        args.cgroup = (unsigned int)worker->group;
    }
    args.pidfd = (uint64_t)(uintptr_t)pidfd;
    args.exit_signal = SIGCHLD;
    long child = syscall(SYS_clone3, &args, sizeof args);
    if (child == 0) exec_child(parent, path, argv, envp, fds, worker);
    int saved = errno;
    (void)sigprocmask(SIG_SETMASK, &old, NULL);
    errno = saved;
    return child;
}

static int reject_worker_start(struct writ_supervisor *s, int pidfd, pid_t child, pid_t *pid, int error,
                               int policy_contained)
{
    /* The tentative child is tracked during containment. A valid Bend denial
       leaves the interpreter available for drain. */
    if (!policy_contained || (!s->worker_shutdown_confirmed && contain_workers(s))) (void)fail_stop(s);
    siginfo_t info = {0};
    int waited;
    do waited = waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED | WNOHANG); while (waited < 0 && errno == EINTR);
    if ((waited == 0 && info.si_pid) || (waited < 0 && errno == ECHILD)) {
        /* A valid containment reply can still name this worker on drain. */
        if (!policy_contained || s->failed) {
            close(pidfd);
            --s->workers;
        }
    } else {
        /* An unconfirmed exit remains tracked for release, with a PID the
           caller can use to reap it after cleanup. */
        s->worker_shutdown_confirmed = 0;
        *pid = child;
    }
    errno = error;
    return -1;
}

static int launch_worker(struct writ_supervisor *s, uint32_t worker, const char *path,
                         char *const argv[], char *const envp[], pid_t *pid, int input, int sender, int output)
{
    /* An accepted containment directive closes worker intake. Existing
       workers stay registered for the owner's drain. */
    if (!s->provisioned || s->contained) { errno = EPERM; return -1; }
    if (worker_room(s, worker)) return -1;
    if (s->worker_uid && (s->worker_program < 0 || s->worker_root < 0)) { errno = EPERM; return -1; }
    if ((s->worker_uid && path) || (!s->worker_uid && !path)) { errno = EINVAL; return -1; }
    struct worker_launch launch = { .group = s->worker_group, .root = s->worker_root, .parent_thread = -1, .status = -1, .peer = -1,
                                    .program = s->worker_program, .input = input, .input_sender = sender, .output = output,
                                    .uid = s->worker_uid, .gid = s->worker_gid };
    int status[2] = { -1, -1 };
    if (launch.uid) {
        launch.parent_thread = (int)syscall(SYS_pidfd_open, syscall(SYS_gettid), PIDFD_THREAD);
        if (launch.parent_thread < 0) return -1;
        if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, status)) {
            int saved = errno;
            close(launch.parent_thread);
            errno = saved;
            return -1;
        }
        launch.status = status[1];
        launch.peer = status[0];
    }
    int pidfd;
    long child = spawn_child(path, argv, envp, NULL, &launch, &pidfd);
    int saved = errno;
    if (launch.uid) {
        close(launch.parent_thread);
        close(status[1]);
        if (child >= 0) register_worker(s, worker, pidfd, 1);
        int policy_contained = 0;
        struct writ_worker_activation activation = {0};
        int error = child < 0 ? saved :
            worker_startup(s, worker, (pid_t)child, pidfd, status[0], input >= 0, &policy_contained, &activation);
        close(status[0]);
        if (child < 0) { errno = error; return -1; }
        if (error) return reject_worker_start(s, pidfd, (pid_t)child, pid, error, policy_contained);
        s->worker[s->workers - 1].activation = activation;
    } else {
        if (child < 0) { errno = saved; return -1; }
        register_worker(s, worker, pidfd, 1);
    }
    *pid = (pid_t)child;
    return pidfd;
}

int writ_supervisor_launch_worker(struct writ_supervisor *s, uint32_t worker, const char *path,
                                  char *const argv[], char *const envp[], pid_t *pid)
{
    return launch_worker(s, worker, path, argv, envp, pid, -1, -1, -1);
}

static int launch_input_worker(struct writ_supervisor *s, uint32_t worker, char *const argv[],
                               char *const envp[], pid_t *pid, int output)
{
    if (!s->worker_uid) { errno = EPERM; return -1; }
    int input[2];
    if (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, input)) return -1;
    int pidfd = -1;
    if (!shutdown(input[0], SHUT_WR) && !shutdown(input[1], SHUT_RD))
        pidfd = launch_worker(s, worker, NULL, argv, envp, pid, input[0], input[1], output);
    int saved = errno;
    close(input[0]);
    if (pidfd < 0) close(input[1]);
    else s->worker[s->workers - 1].input_sender = input[1];
    errno = saved;
    return pidfd;
}

int writ_supervisor_launch_input_worker(struct writ_supervisor *s, uint32_t worker,
                                       char *const argv[], char *const envp[], pid_t *pid)
{
    return launch_input_worker(s, worker, argv, envp, pid, -1);
}

int writ_supervisor_launch_transform_worker(struct writ_supervisor *s, uint32_t worker, uint64_t result_limit,
                                            char *const argv[], char *const envp[], pid_t *pid)
{
    if (!result_limit || result_limit > UINT64_MAX / 8) { errno = EINVAL; return -1; }
    /* Keep the writer out of the standard slots while the child
       installs its input and output endpoints. */
    int pipefd[2];
    if (pipe2(pipefd, O_CLOEXEC)) return -1;
    int writer = fcntl(pipefd[1], F_DUPFD_CLOEXEC, 3);
    int error = errno;
    close(pipefd[1]);
    int pidfd = -1;
    if (writer >= 0) {
        if (!fcntl(pipefd[0], F_SETFL, O_NONBLOCK))
            pidfd = launch_input_worker(s, worker, argv, envp, pid, writer);
        error = errno;
        close(writer);
    }
    if (pidfd < 0) close(pipefd[0]);
    else {
        s->worker[s->workers - 1].result_reader = pipefd[0];
        s->worker[s->workers - 1].result_limit = result_limit;
        writ_sha256_init(&s->worker[s->workers - 1].result_hash);
    }
    errno = error;
    return pidfd;
}

static int canonical_u32(const char *text, size_t length, uint32_t *result)
{
    if (!length || length > 10 || (text[0] == '0' && length > 1)) return -1;
    uint64_t n = 0;
    for (size_t i = 0; i < length; ++i) {
        if (text[i] < '0' || text[i] > '9') return -1;
        n = n * 10u + (uint64_t)(text[i] - '0');
    }
    if (n > UINT32_MAX) return -1;
    *result = (uint32_t)n;
    return 0;
}

/* Only StopEffects tokens are executable here; any other kind fails. */
static int decode_effects(const char *field, struct writ_owner_reply *reply)
{
    reply->stops = 0;
    if (!strcmp(field, "-")) return 0;
    for (;;) {
        if (*field != 'S' || reply->stops == WRIT_OWNER_STOPS) return -1;
        ++field;
        size_t length = strcspn(field, ",");
        if (canonical_u32(field, length, &reply->stop[reply->stops])) return -1;
        ++reply->stops;
        field += length;
        if (!*field) return 0;
        ++field; /* ',' then another token is required */
    }
}

static int decode_words(const char *field, char prefix, uint32_t *const fields[], size_t count)
{
    if (*field++ != prefix) return -1;
    for (size_t i = 0; i < count; ++i) {
        size_t length = strcspn(field, ":");
        if (canonical_u32(field, length, fields[i])) return -1;
        field += length;
        if (i + 1 == count) return *field ? -1 : 0;
        if (*field++ != ':') return -1;
    }
    return -1;
}

static int decode_activation(const char *field, struct writ_worker_activation *activation)
{
    uint32_t *fields[] = { &activation->worker, &activation->session, &activation->host,
                           &activation->incarnation, &activation->slot, &activation->generation };
    if (decode_words(field, 'A', fields, sizeof fields / sizeof fields[0])) return -1;
    return activation->worker && activation->session ? 0 : -1;
}

static int decode_delivery(const char *field, struct writ_owner_reply *reply)
{
    struct writ_worker_input_ref *ref = &reply->delivery_input;
    uint32_t *fields[] = { &reply->delivery_worker, &ref->host, &ref->incarnation, &ref->slot, &ref->generation,
                           &reply->delivery_digest[0], &reply->delivery_digest[1], &reply->delivery_digest[2],
                           &reply->delivery_digest[3], &reply->delivery_digest[4], &reply->delivery_digest[5],
                           &reply->delivery_digest[6], &reply->delivery_digest[7] };
    if (decode_words(field, 'D', fields, sizeof fields / sizeof fields[0])) return -1;
    return reply->delivery_worker ? 0 : -1;
}

#ifndef WRIT_OWNER_TESTING
static
#endif
int writ_owner_decode(char *line, uint32_t sequence, struct writ_owner_reply *reply)
{
    char *field[5];
    field[0] = line;
    for (unsigned int i = 1; i < 5; ++i) {
        char *tab = strchr(field[i - 1], '\t');
        if (!tab) return -1;
        *tab = 0;
        field[i] = tab + 1;
    }
    uint32_t got;
    if (strchr(field[4], '\t') || strcmp(field[0], "LINUXSUP1") ||
        canonical_u32(field[1], strlen(field[1]), &got) || got != sequence) return -1;
    size_t names = sizeof outcome_names / sizeof outcome_names[0];
    size_t i = 0;
    while (i < names && strcmp(field[2], outcome_names[i])) ++i;
    if (i == names) return -1;
    reply->outcome = (enum writ_owner_outcome)i;
    if (!strcmp(field[3], "0")) reply->contain = 0;
    else if (!strcmp(field[3], "1")) reply->contain = 1;
    else return -1;
    reply->activation = (struct writ_worker_activation){0};
    reply->delivery_worker = 0;
    if (reply->outcome == WRIT_OWNER_WORKER_ADMITTED) {
        reply->stops = 0;
        return reply->contain ? -1 : decode_activation(field[4], &reply->activation);
    }
    if (reply->outcome == WRIT_OWNER_INPUT_DELIVERY) {
        reply->stops = 0;
        return reply->contain ? -1 : decode_delivery(field[4], reply);
    }
    return decode_effects(field[4], reply);
}

/* Once the owner is lost, close the interpreter and make one bounded native
   shutdown attempt. No reply from the failed exchange authorizes an effect. */
static int fail_stop(struct writ_supervisor *s)
{
    int saved = errno;
    if (!s->failed) {
        s->failed = 1;
        s->contained = 1;
        if (s->policy) writ_policy_abandon(s->policy);
        if (!s->worker_shutdown_started) (void)contain_workers(s);
    }
    errno = saved;
    return -1;
}

/* Replies a control message may receive, and replies a drain may receive.
   A provisioning frame may only be PROVISIONED; PROVISION_REFUSED leaves the
   profile unprovisioned and the interpreter stopped, so it is fail-stop. */
static int provision_outcome(enum writ_owner_outcome o)
{
    return o == WRIT_OWNER_PROVISIONED;
}

static int control_outcome(enum writ_owner_outcome o)
{
    return o == WRIT_OWNER_REVOKE_APPLIED || o == WRIT_OWNER_REVOKE_REFUSED ||
           o == WRIT_OWNER_APPROVAL_ACCEPTED || o == WRIT_OWNER_APPROVAL_REFUSED ||
           o == WRIT_OWNER_CHANNEL_DENIED || o == WRIT_OWNER_CONTROL_UNDECODED ||
           o == WRIT_OWNER_CONTAINED;
}

static int role_outcome(enum writ_owner_outcome o)
{
    return o == WRIT_OWNER_ROLE_ADMITTED || o == WRIT_OWNER_ROLE_REFUSED;
}

static int drain_outcome(enum writ_owner_outcome o)
{
    return o == WRIT_OWNER_DRAIN_STEP || o == WRIT_OWNER_DRAIN_COMPLETE ||
           o == WRIT_OWNER_DRAIN_INCOMPLETE;
}

/* One frame out, one reply in. A transport failure, a malformed or
   out-of-sequence reply, or an outcome outside `expected` (which includes the
   interpreter-side ERROR, STOPPED and EXHAUSTED) is fail-stop. `reply` is
   filled whenever the reply was well formed. */
static int call_with_file(struct writ_supervisor *s, const char *frame, size_t length,
                          struct writ_owner_reply *reply, int (*expected)(enum writ_owner_outcome),
                          int64_t deadline, int artifact)
{
    if (s->failed || s->sequence == UINT32_MAX) { errno = EPROTO; return fail_stop(s); }
    char line[256];
    int exchanged = artifact >= 0 ? writ_policy_exchange_publication(s->policy, frame, length, line, artifact) :
                                   writ_policy_exchange_until(s->policy, frame, length, line, deadline);
    if (exchanged) return fail_stop(s);
    if (writ_owner_decode(line, s->sequence + 1, reply)) { errno = EPROTO; return fail_stop(s); }
    ++s->sequence;
    if (reply->contain) s->contained = 1;
    if (!expected(reply->outcome)) { errno = EPROTO; return fail_stop(s); }
    return 0;
}

static int call_until(struct writ_supervisor *s, const char *frame, size_t length,
                      struct writ_owner_reply *reply, int (*expected)(enum writ_owner_outcome), int64_t deadline)
{
    return call_with_file(s, frame, length, reply, expected, deadline, -1);
}

static int call(struct writ_supervisor *s, const char *frame, size_t length,
                struct writ_owner_reply *reply, int (*expected)(enum writ_owner_outcome))
{
    return call_until(s, frame, length, reply, expected, -1);
}

#ifndef WRIT_OWNER_TESTING
static
#endif
size_t writ_owner_format_control(const struct writ_channel_record *record,
                                 struct writ_clock_sample sample,
                                 char frame[WRIT_OWNER_FRAME_CAP])
{
    static const char hex[] = "0123456789abcdef";
    if (record->length > WRIT_CHANNEL_PAYLOAD_MAX || (unsigned int)record->verdict > WRIT_SENDER_ERROR ||
        (unsigned int)sample.kind > WRIT_CLOCK_OVERFLOW) return 0;
    /* The role word and payload are only meaningful for these verdicts
       (supervisor_channel.h); otherwise they are not forwarded. */
    int accepted = record->verdict == WRIT_FROM_ROLE || record->verdict == WRIT_UNKNOWN_SENDER;
    uint32_t role = record->verdict == WRIT_FROM_ROLE ? record->role : 0;
    size_t length = accepted ? record->length : 0;
    uint32_t now = sample.kind == WRIT_CLOCK_READING ? sample.now : 0;
    int used = snprintf(frame, WRIT_OWNER_FRAME_CAP, "LINUXSUP1\tCONTROL\t%u\t%" PRIu32 "\t%u\t%" PRIu32 "\t",
                        (unsigned int)record->verdict, role, (unsigned int)sample.kind, now);
    if (used <= 0 || (size_t)used + 2 * length + 1 > WRIT_OWNER_FRAME_CAP) return 0;
    size_t at = (size_t)used;
    for (size_t i = 0; i < length; ++i) {
        frame[at++] = hex[record->payload[i] >> 4];
        frame[at++] = hex[record->payload[i] & 15];
    }
    frame[at++] = '\n';
    return at;
}

static size_t append_hex(char *frame, size_t at, const unsigned char *bytes, size_t length)
{
    static const char hex[] = "0123456789abcdef";
    for (size_t i = 0; i < length; ++i) {
        frame[at++] = hex[bytes[i] >> 4];
        frame[at++] = hex[bytes[i] & 15];
    }
    frame[at++] = '\n';
    return at;
}

#ifndef WRIT_OWNER_TESTING
static
#endif
size_t writ_owner_format_provision(const struct stat *st, uint32_t euid, const unsigned char *bytes,
                                   size_t length, char frame[WRIT_OWNER_FRAME_CAP])
{
    if (length > WRIT_CHANNEL_PAYLOAD_MAX) return 0;
    uint32_t links = st->st_nlink > UINT32_MAX ? UINT32_MAX : (uint32_t)st->st_nlink;
    int used = snprintf(frame, WRIT_OWNER_FRAME_CAP, "LINUXSUP1\tPROVISION\t%" PRIu32 "\t%" PRIu32 "\t%" PRIu32 "\t%" PRIu32 "\t",
                        (uint32_t)st->st_mode, links, (uint32_t)st->st_uid, euid);
    if (used <= 0 || (size_t)used + 2 * length + 1 > WRIT_OWNER_FRAME_CAP) return 0;
    return append_hex(frame, (size_t)used, bytes, length);
}

/* Reads a regular file to its end; -1 with EFBIG beyond the record maximum. */
static int read_record(int fd, unsigned char *bytes, size_t *length)
{
    unsigned char extra;
    *length = 0;
    for (;;) {
        int full = *length == WRIT_CHANNEL_PAYLOAD_MAX;
        ssize_t got = full ? read(fd, &extra, 1)
                           : read(fd, bytes + *length, WRIT_CHANNEL_PAYLOAD_MAX - *length);
        if (got < 0 && errno == EINTR) continue;
        if (got < 0) return -1;
        if (got == 0) return 0;
        if (full) { errno = EFBIG; return -1; }
        *length += (size_t)got;
    }
}

int writ_supervisor_provision(struct writ_supervisor *s, int dirfd, const char *name,
                              struct writ_owner_reply *reply)
{
    if (s->failed) return fail_stop(s);
    unsigned char bytes[WRIT_CHANNEL_PAYLOAD_MAX];
    size_t length = 0;
    struct stat st;
    /* An O_PATH resolution opens nothing for I/O: no FIFO, device or
       terminal open happens, whatever `name` names. */
    struct open_how how;
    memset(&how, 0, sizeof how);
    /* No O_NOFOLLOW: with O_PATH it would return the trailing symlink
       itself; RESOLVE_NO_SYMLINKS instead refuses any symlink with ELOOP. */
    how.flags = O_PATH | O_CLOEXEC;
    how.resolve = RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_BENEATH;
    int path = (int)syscall(SYS_openat2, dirfd, name, &how, sizeof how);
    if (path < 0) return fail_stop(s);
    if (fstat(path, &st)) {
        int saved = errno;
        close(path);
        errno = saved;
        return fail_stop(s);
    }
    /* Only a regular file is reopened (the same inode, through its O_PATH
       descriptor) and read; for anything else Bend sees the facts and
       refuses. */
    if (S_ISREG(st.st_mode)) {
        char self[64];
        snprintf(self, sizeof self, "/proc/self/fd/%d", path);
        int fd = open(self, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY);
        int bad = fd < 0 || read_record(fd, bytes, &length);
        int saved = errno;
        if (fd >= 0) close(fd);
        if (bad) {
            close(path);
            errno = saved;
            return fail_stop(s);
        }
    }
    close(path);
    char frame[WRIT_OWNER_FRAME_CAP];
    size_t used = writ_owner_format_provision(&st, (uint32_t)geteuid(), bytes, length, frame);
    if (!used) return fail_stop(s);
    if (call(s, frame, used, reply, provision_outcome)) return -1;
    if (reply->contain || reply->stops) { errno = EPROTO; return fail_stop(s); }
    s->provisioned = 1;
    return 0;
}

static int apply_control_reply(struct writ_supervisor *s, const struct writ_owner_reply *reply)
{
    int containment_outcome = reply->outcome == WRIT_OWNER_REVOKE_APPLIED ||
                              reply->outcome == WRIT_OWNER_CONTAINED;
    if (reply->stops || reply->contain != containment_outcome) {
        errno = EPROTO;
        return fail_stop(s);
    }
    if (reply->contain && !s->worker_shutdown_started && contain_workers(s))
        return fail_stop(s);
    return 0;
}

int writ_supervisor_control(struct writ_supervisor *s, const struct writ_channel_record *record,
                            struct writ_owner_reply *reply)
{
    if (s->failed) return fail_stop(s);
    char frame[WRIT_OWNER_FRAME_CAP];
    /* Sampled after the record was received, before it is forwarded. */
    size_t length = writ_owner_format_control(record, s->clock(s->clock_context), frame);
    if (!length) return fail_stop(s);
    if (call(s, frame, length, reply, control_outcome)) return -1;
    return apply_control_reply(s, reply);
}

#ifndef MFD_EXEC
#define MFD_EXEC 0x0010u
#endif

/* Hashes the sealed memory file `memfd` from its start. Reading back after
   sealing means the digest is of the bytes that can no longer change, not of
   a buffer that a writer of the memory file could have overtaken. */
static int hash_sealed(int memfd, unsigned char digest[32])
{
    unsigned char buffer[65536];
    struct writ_sha256 h;
    writ_sha256_init(&h);
    for (off_t at = 0;;) {
        ssize_t got = pread(memfd, buffer, sizeof buffer, at);
        if (got < 0 && errno == EINTR) continue;
        if (got < 0) {
            explicit_bzero(buffer, sizeof buffer);
            explicit_bzero(&h, sizeof h);
            return -1;
        }
        if (got == 0) break;
        writ_sha256_update(&h, buffer, (size_t)got);
        at += got;
    }
    writ_sha256_final(&h, digest);
    explicit_bzero(buffer, sizeof buffer);
    explicit_bzero(&h, sizeof h);
    return 0;
}

/* Copies the open regular file `fd` into a new memory file, seals it
   against writes, shrinking and growth, then hashes the sealed bytes.
   Returns the memory file, or -1 with errno (EFBIG beyond
   WRIT_OWNER_PROGRAM_MAX; EACCES from memfd_create when vm.memfd_noexec
   forbids executable memory files). */
static int seal_program(int fd, const char *label, unsigned char digest[32])
{
    int memfd = (int)syscall(SYS_memfd_create, label, MFD_CLOEXEC | MFD_ALLOW_SEALING | MFD_EXEC);
    if (memfd < 0) return -1;
    unsigned char buffer[65536];
    size_t total = 0;
    for (;;) {
        ssize_t got = read(fd, buffer, sizeof buffer);
        if (got < 0 && errno == EINTR) continue;
        if (got < 0) goto fail;
        if (got == 0) break;
        total += (size_t)got;
        if (total > WRIT_OWNER_PROGRAM_MAX) { errno = EFBIG; goto fail; }
        for (ssize_t done = 0; done < got;) {
            ssize_t put = write(memfd, buffer + done, (size_t)(got - done));
            if (put < 0 && errno == EINTR) continue;
            if (put <= 0) goto fail;
            done += put;
        }
    }
    /* F_SEAL_WRITE fails (EBUSY) while any shared writable mapping exists,
       and afterwards no descriptor, including a reopened one, can write. */
    if (fcntl(memfd, F_ADD_SEALS, F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_WRITE | F_SEAL_SEAL)) goto fail;
    if (hash_sealed(memfd, digest)) goto fail;
    return memfd;
fail:;
    int saved = errno;
    close(memfd);
    errno = saved;
    return -1;
}

/* Resolves `name` beneath `dirfd` as writ_supervisor_provision does (O_PATH,
   no symlink, no magic link, no escape), takes its fstat, and only for a
   regular file reopens it to copy it into a sealed memory file. `*program`
   is that file or -1 (not regular: nothing to execute, digest all zero). */
static int open_program(int dirfd, const char *name, const char *label, struct stat *st, int *program,
                        unsigned char digest[32])
{
    struct open_how how;
    memset(&how, 0, sizeof how);
    how.flags = O_PATH | O_CLOEXEC;
    how.resolve = RESOLVE_NO_SYMLINKS | RESOLVE_NO_MAGICLINKS | RESOLVE_BENEATH;
    memset(digest, 0, 32);
    *program = -1;
    int path = (int)syscall(SYS_openat2, dirfd, name, &how, sizeof how);
    if (path < 0) return -1;
    int bad = fstat(path, st);
    if (!bad && S_ISREG(st->st_mode)) {
        char self[64];
        snprintf(self, sizeof self, "/proc/self/fd/%d", path);
        int fd = open(self, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY);
        bad = fd < 0 || (*program = seal_program(fd, label, digest)) < 0;
        int saved = errno;
        if (fd >= 0) close(fd);
        errno = saved;
    }
    int saved = errno;
    close(path);
    errno = saved;
    return bad ? -1 : 0;
}

int writ_supervisor_set_worker_program(struct writ_supervisor *s, int dirfd, const char *name,
                                       const unsigned char pin[32])
{
    if (!s->worker_uid || s->contained || s->workers || s->worker_program >= 0) { errno = EPERM; return -1; }
    struct stat st;
    int program;
    unsigned char digest[32];
    if (open_program(dirfd, name, "writ-worker", &st, &program, digest)) return -1;
    if (program < 0) { errno = EINVAL; return -1; }
    if (memcmp(digest, pin, sizeof digest)) {
        close(program);
        errno = EACCES;
        return -1;
    }
    /* The input-worker entry reserves descriptor 0 for its receiver. */
    if (program == STDIN_FILENO) {
        int moved = fcntl(program, F_DUPFD_CLOEXEC, 3);
        int saved = errno;
        close(program);
        if (moved < 0) { errno = saved; return -1; }
        program = moved;
    }
    s->worker_program = program;
    memcpy(s->worker_program_digest, digest, sizeof digest);
    return 0;
}

/* Digest words are big-endian values serialized as little-endian U32s. */
static void digest_wire_bytes(const unsigned char digest[32], unsigned char bytes[32])
{
    for (size_t i = 0; i < 32; i += 4)
        for (size_t b = 0; b < 4; ++b) bytes[i + b] = digest[i + 3 - b];
}

#ifndef WRIT_OWNER_TESTING
static
#endif
size_t writ_owner_format_role(uint32_t index, const struct stat *st, uint32_t euid, const unsigned char digest[32],
                              char frame[WRIT_OWNER_FRAME_CAP])
{
    uint32_t links = st->st_nlink > UINT32_MAX ? UINT32_MAX : (uint32_t)st->st_nlink;
    uint32_t words[4] = { (uint32_t)st->st_mode, links, (uint32_t)st->st_uid, euid };
    unsigned char bytes[48];
    for (size_t i = 0; i < 4; ++i)
        for (size_t b = 0; b < 4; ++b) bytes[4 * i + b] = (unsigned char)(words[i] >> (8 * b));
    digest_wire_bytes(digest, bytes + 16);
    int used = snprintf(frame, WRIT_OWNER_FRAME_CAP, "LINUXSUP1\tROLE\t%" PRIu32 "\t0\t0\t0\t", index);
    if (used <= 0 || (size_t)used + 2 * sizeof bytes + 1 > WRIT_OWNER_FRAME_CAP) return 0;
    return append_hex(frame, (size_t)used, bytes, sizeof bytes);
}

int writ_supervisor_launch_role(struct writ_supervisor *s, uint32_t index, int channel, int input,
                                int dirfd, const char *name, char *const argv[], char *const envp[],
                                pid_t *pid, struct writ_owner_reply *reply)
{
    if (!s->provisioned || s->failed) { errno = EPERM; return -1; }
    if (channel < 0 || input < 0) { errno = EBADF; return -1; }
    if (s->role_pidfds == WRIT_CHANNEL_ROLES) { errno = ENOSPC; return -1; }
    struct stat st;
    unsigned char digest[32];
    int program;
    /* Nothing sent yet: an unopenable program changes no state. */
    if (open_program(dirfd, name, "writ-role", &st, &program, digest)) return -1;
    char frame[WRIT_OWNER_FRAME_CAP];
    size_t used = writ_owner_format_role(index, &st, (uint32_t)geteuid(), digest, frame);
    int refused = 0;
    if (!used || call(s, frame, used, reply, role_outcome)) {
        if (program >= 0) close(program);
        return used ? -1 : fail_stop(s);
    }
    /* ROLE never requires containment and never carries an effect. */
    if (reply->stops || reply->contain) refused = -1;
    else if (reply->outcome == WRIT_OWNER_ROLE_REFUSED) refused = 1;
    else if (program < 0) refused = -1; /* admitted with nothing to execute */
    if (refused) {
        if (program >= 0) close(program);
        if (refused < 0) return fail_stop(s);
        errno = EPERM;
        return -1;
    }
    /* Admitted: from here a failure to start the program or to register it
       leaves Bend believing the index bound, so it is fail-stop. */
    int status[2];
    if (pipe2(status, O_CLOEXEC)) { close(program); return fail_stop(s); }
    struct child_fds fds = { input, channel, status[1], program };
    int pidfd;
    long child = spawn_child(NULL, argv, envp, &fds, NULL, &pidfd);
    int saved = errno;
    close(status[1]);
    close(program);
    if (child < 0) { close(status[0]); errno = saved; return fail_stop(s); }
    /* End of file: execveat succeeded. An errno: the child failed before or
       in execveat and has exited. */
    int error = 0;
    ssize_t got;
    do got = read(status[0], &error, sizeof error); while (got < 0 && errno == EINTR);
    close(status[0]);
    int err = got == 0 ? writ_roles_add(&s->roles, index, pidfd) : got > 0 && error ? error : EIO;
    if (err) {
        (void)syscall(SYS_pidfd_send_signal, pidfd, SIGKILL, NULL, 0);
        siginfo_t info;
        (void)waitid(P_PIDFD, (id_t)pidfd, &info, WEXITED);
        close(pidfd);
        errno = err;
        return fail_stop(s);
    }
    s->role_pidfd[s->role_pidfds++] = pidfd;
    *pid = (pid_t)child;
    return pidfd;
}

int writ_supervisor_serve_one(struct writ_supervisor *s, int fd, struct writ_owner_reply *reply)
{
    struct writ_channel_record record;
    if (s->failed) return fail_stop(s);
    if (writ_channel_receive(fd, &s->roles, &record)) {
        int saved = errno;
        if (saved == EAGAIN || saved == EPIPE) { errno = saved; return -1; }
        return fail_stop(s);
    }
    return writ_supervisor_control(s, &record, reply);
}

static int arm_clock_timer(struct writ_supervisor *s)
{
    struct timespec now;
    if (clock_gettime(CLOCK_BOOTTIME, &now)) return -1;
    time_t first;
    if (now.tv_sec < 0 || __builtin_add_overflow(now.tv_sec, 1, &first)) {
        errno = EOVERFLOW;
        return -1;
    }
    /* Bend's native clock samples use whole seconds. An absolute first
       expiration avoids carrying this call's fractional offset forward. */
    const struct itimerspec period = { .it_interval = { .tv_sec = 1 }, .it_value = { .tv_sec = first } };
    int fd = timerfd_create(CLOCK_BOOTTIME, TFD_NONBLOCK | TFD_CLOEXEC);
    if (fd < 0) return -1;
    if (timerfd_settime(fd, TFD_TIMER_ABSTIME, &period, NULL)) {
        int saved = errno;
        close(fd);
        errno = saved;
        return -1;
    }
    s->clock_timer = fd;
    return 0;
}

static int clock_outcome(enum writ_owner_outcome outcome)
{
    return outcome == WRIT_OWNER_CLOCK_CURRENT || outcome == WRIT_OWNER_CONTAINED;
}

static int clock_tick(struct writ_supervisor *s, struct writ_owner_reply *reply)
{
    uint64_t expirations;
    ssize_t got = read(s->clock_timer, &expirations, sizeof expirations);
    if (got < 0 && errno == EINTR) return -1;
    if (got != (ssize_t)sizeof expirations || !expirations) return fail_stop(s);
    struct writ_clock_sample sample = s->clock(s->clock_context);
    if ((unsigned int)sample.kind > WRIT_CLOCK_OVERFLOW) return fail_stop(s);
    uint32_t now = sample.kind == WRIT_CLOCK_READING ? sample.now : 0;
    char frame[64];
    int length = snprintf(frame, sizeof frame, "LINUXSUP1\tTICK\t0\t0\t%u\t%" PRIu32 "\t-\n",
                          (unsigned int)sample.kind, now);
    if (length < 0 || (size_t)length >= sizeof frame) return fail_stop(s);
    if (call(s, frame, (size_t)length, reply, clock_outcome)) return -1;
    return apply_control_reply(s, reply);
}

static int session_loss_outcome(enum writ_owner_outcome outcome)
{
    return outcome == WRIT_OWNER_SERVED;
}

static int session_lost(struct writ_supervisor *s, struct writ_owner_reply *reply)
{
    static const char frame[] = "LINUXSUP1\tSESSION_LOST\t0\t0\t0\t0\t-\n";
    /* Close worker intake and contain before waiting for the interpreter.
       Bend retains its state so a healthy supervisor can still drain. */
    s->contained = 1;
    if (contain_workers(s)) return fail_stop(s);
    if (call(s, frame, sizeof frame - 1, reply, session_loss_outcome)) return -1;
    if (!reply->contain || reply->stops) { errno = EPROTO; return fail_stop(s); }
    return 3;
}

static int fill_child_watches(const struct writ_supervisor *s, struct pollfd *watches,
                              size_t workers, size_t roles)
{
    for (size_t i = 0; i < workers; ++i) {
        if (s->worker[i].pidfd < 0) { errno = EBADF; return -1; }
        watches[i] = (struct pollfd){ .fd = s->worker[i].pidfd, .events = POLLIN };
    }
    for (size_t i = 0; i < roles; ++i) {
        if (s->role_pidfd[i] < 0) { errno = EBADF; return -1; }
        watches[workers + i] = (struct pollfd){ .fd = s->role_pidfd[i], .events = POLLIN };
    }
    return 0;
}

int writ_supervisor_wait_one(struct writ_supervisor *s, int fd, int timeout_ms,
                             struct writ_owner_reply *reply)
{
    if (s->failed) return fail_stop(s);
    if (fd < 0 || timeout_ms < 0) { errno = EINVAL; return -1; }
    if (s->policy_pidfd < 0) { errno = EBADF; return fail_stop(s); }
    int watch_lifetimes = s->provisioned && !s->contained;
    size_t workers = watch_lifetimes ? s->workers : 0;
    size_t roles = watch_lifetimes ? s->role_pidfds : 0;
    if (workers && s->clock_timer < 0 && arm_clock_timer(s)) return fail_stop(s);
    struct pollfd ready[3 + 2 * WRIT_OWNER_WORKERS + WRIT_CHANNEL_ROLES] = {
        { .fd = s->policy_pidfd, .events = POLLIN },
        { .fd = workers ? s->clock_timer : -1, .events = POLLIN },
        { .fd = fd, .events = POLLIN },
    };
    if (fill_child_watches(s, &ready[3], workers, roles)) return fail_stop(s);
    struct pollfd *results = &ready[3 + workers + roles];
    for (size_t i = 0; i < workers; ++i)
        results[i] = (struct pollfd){ .fd = s->worker[i].input_delivered ? s->worker[i].result_reader : -1,
                                     .events = POLLIN };
    int count = poll(ready, 3 + 2 * workers + roles, timeout_ms);
    if (count == 0) return 0;
    if (count < 0) return errno == EINTR ? -1 : fail_stop(s);
    /* In a simultaneous wake, an exited interpreter takes priority over
       queued control traffic. Do not sample the clock or consume a frame. */
    if (ready[0].revents) { errno = EPIPE; return fail_stop(s); }
    for (size_t i = 0; i < workers + roles; ++i)
        if (ready[3 + i].revents) return session_lost(s, reply);
    if (ready[1].revents) return clock_tick(s, reply) < 0 ? -1 : 2;
    if (ready[2].revents) return writ_supervisor_serve_one(s, fd, reply) < 0 ? -1 : 1;
    for (size_t i = 0; i < workers; ++i) {
        if (results[i].revents) {
            reply->result_worker = s->worker[i].worker;
            return 4;
        }
    }
    errno = EIO;
    return fail_stop(s);
}

static int64_t stop_clock_ms(void)
{
    struct timespec now;
    if (clock_gettime(CLOCK_MONOTONIC, &now)) return -1;
    return (int64_t)now.tv_sec * 1000 + now.tv_nsec / 1000000;
}

static int stop_wait_remaining(int64_t started)
{
    if (started < 0) return 0;
    int64_t now = stop_clock_ms();
    if (now < started || now - started >= STOP_WAIT_MILLISECONDS) return 0;
    return STOP_WAIT_MILLISECONDS - (int)(now - started);
}

/* The child may send one listener before reporting readiness. Only the
   listener packet accepts ancillary data. Close all other received fds. */
static int worker_status_packet(int fd, int permitted, int *listener)
{
    int status = 0;
    struct iovec payload = { .iov_base = &status, .iov_len = sizeof status };
    union { struct cmsghdr align; unsigned char data[CMSG_SPACE(sizeof(int))]; } control = {0};
    struct msghdr msg = { .msg_iov = &payload, .msg_iovlen = 1,
                          .msg_control = control.data, .msg_controllen = sizeof control.data };
    ssize_t got = recvmsg(fd, &msg, MSG_DONTWAIT | MSG_TRUNC | MSG_CMSG_CLOEXEC);
    if (got < 0) return errno == EINTR || errno == EAGAIN ? -1 : errno;

    int received = -1, malformed = !!(msg.msg_flags & (MSG_TRUNC | MSG_CTRUNC));
    const unsigned char *control_end = control.data + msg.msg_controllen;
    for (struct cmsghdr *c = CMSG_FIRSTHDR(&msg); c; c = writ_cmsg_next(&msg, c)) {
        if (c->cmsg_level != SOL_SOCKET || c->cmsg_type != SCM_RIGHTS || c->cmsg_len < CMSG_LEN(0)) {
            malformed = 1;
            continue;
        }
        const unsigned char *data = CMSG_DATA(c);
        size_t size = c->cmsg_len - CMSG_LEN(0);
        size_t available = data <= control_end ? (size_t)(control_end - data) : 0;
        if (size > available) { size = available; malformed = 1; }
        if (size != sizeof(int)) malformed = 1;
        for (size_t i = 0; i < size / sizeof(int); ++i) {
            int candidate;
            memcpy(&candidate, data + i * sizeof candidate, sizeof candidate);
            if (received < 0) received = candidate;
            else { close(candidate); malformed = 1; }
        }
    }

    if (!malformed && received >= 0 && listener && got == (ssize_t)sizeof status && !status) {
        *listener = received;
        return 0;
    }
    if (received >= 0) { close(received); return EPROTO; }
    if (malformed) return EPROTO;
    if (!got) return permitted ? 0 : EIO;
    if (got != (ssize_t)sizeof status || status < 0) return EPROTO;
    if (status) return status;
    return permitted || listener ? EPROTO : 0;
}

static int worker_exec_status(int fd, int64_t started, int permitted, int *listener)
{
    struct pollfd p = { .fd = fd, .events = POLLIN };
    int remaining;
    while ((remaining = stop_wait_remaining(started)) > 0) {
        int ready = poll(&p, 1, remaining);
        if (ready < 0 && errno == EINTR) continue;
        if (ready < 0) return errno;
        if (!ready) return ETIMEDOUT;
        int error = worker_status_packet(fd, permitted, listener);
        if (error >= 0) return error;
    }
    return ETIMEDOUT;
}

static int worker_exec_request(int listener, int fd, int64_t started, struct seccomp_notif *request)
{
    struct pollfd waiters[] = { { .fd = listener, .events = POLLIN }, { .fd = fd, .events = POLLIN } };
    int remaining;
    while ((remaining = stop_wait_remaining(started)) > 0) {
        int ready = poll(waiters, 2, remaining);
        if (ready < 0 && errno == EINTR) continue;
        if (ready < 0) return errno;
        if (!ready) return ETIMEDOUT;
        if (waiters[1].revents) {
            int error = worker_status_packet(fd, 0, NULL);
            if (error < 0) continue;
            return error ? error : EPROTO;
        }
        if (!(waiters[0].revents & POLLIN)) return EIO;
        *request = (struct seccomp_notif){0};
        if (!syscall(SYS_ioctl, listener, SECCOMP_IOCTL_NOTIF_RECV, request)) return 0;
        if (errno != EINTR) return errno;
    }
    return ETIMEDOUT;
}

static int worker_admission_outcome(enum writ_owner_outcome outcome)
{
    return outcome == WRIT_OWNER_WORKER_ADMITTED || outcome == WRIT_OWNER_CONTAINED;
}

struct worker_ids { uint32_t uid, gid; };

static void little_endian_word(unsigned char bytes[4], uint32_t word)
{
    for (size_t b = 0; b < 4; ++b) bytes[b] = (unsigned char)(word >> (8 * b));
}

static int check_worker_sample(struct writ_supervisor *s, uint32_t worker, struct writ_clock_sample sample,
                               const struct worker_ids *input_ids,
                               int64_t deadline, int *policy_contained, struct writ_worker_activation *activation)
{
    if ((unsigned int)sample.kind > WRIT_CLOCK_OVERFLOW) return EPROTO;
    uint32_t now = sample.kind == WRIT_CLOCK_READING ? sample.now : 0;
    unsigned char facts[40];
    size_t digest_at = 0;
    if (input_ids) {
        little_endian_word(facts, input_ids->uid);
        little_endian_word(facts + 4, input_ids->gid);
        digest_at = 8;
    }
    digest_wire_bytes(s->worker_program_digest, facts + digest_at);
    size_t facts_size = digest_at + sizeof s->worker_program_digest;
    char frame[144];
    int prefix = snprintf(frame, sizeof frame, "LINUXSUP1\t%s\t%" PRIu32 "\t0\t%u\t%" PRIu32 "\t",
                          input_ids ? "INPUT_WORKER" : "WORKER", worker, (unsigned int)sample.kind, now);
    if (prefix < 0 || (size_t)prefix + 2 * facts_size + 1 > sizeof frame) return EPROTO;
    size_t length = append_hex(frame, (size_t)prefix, facts, facts_size);
    struct writ_owner_reply reply;
    if (call_until(s, frame, length, &reply, worker_admission_outcome, deadline)) return errno;
    if (reply.stops || reply.contain != (reply.outcome == WRIT_OWNER_CONTAINED)) return EPROTO;
    if (reply.contain) { *policy_contained = 1; return EPERM; }
    const struct writ_worker_activation current = reply.activation;
    if (sample.kind != WRIT_CLOCK_READING || current.worker != worker) return EPROTO;
    if (activation->worker && (activation->session != current.session || activation->host != current.host ||
        activation->incarnation != current.incarnation || activation->slot != current.slot ||
        activation->generation != current.generation)) return EPROTO;
    *activation = current;
    return 0;
}

/* A serialized launch can spend time in Bend while the wait loop is idle.
   Observe any retained lifetime loss before releasing the prepared child. */
static int check_activation_lifetimes(struct writ_supervisor *s, int *policy_contained)
{
    if (s->policy_pidfd < 0) return EBADF;
    struct pollfd live[1 + WRIT_OWNER_WORKERS + WRIT_CHANNEL_ROLES] = { { .fd = s->policy_pidfd, .events = POLLIN } };
    if (fill_child_watches(s, &live[1], s->workers, s->role_pidfds)) return errno;
    int ready = poll(live, 1 + s->workers + s->role_pidfds, 0);
    if (ready <= 0) return ready < 0 ? errno : 0;
    if (live[0].revents) return EPIPE;

    struct writ_owner_reply reply;
    if (session_lost(s, &reply) < 0) return EIO;
    *policy_contained = 1;
    return ESTALE;
}

/* PIDFD_GET_INFO version 0. Use the stable prefix so builds with older
   libc and Linux headers use the same kernel interface. */
struct worker_pidfd_info {
    uint64_t mask, cgroupid;
    uint32_t pid, tgid, ppid;
    uint32_t ruid, rgid, euid, egid, suid, sgid, fsuid, fsgid;
    int32_t exit_code;
};

_Static_assert(sizeof(struct worker_pidfd_info) == 64, "PIDFD_GET_INFO version 0 layout");
_Static_assert(sizeof(ino_t) == sizeof(uint64_t), "cgroup comparison needs the full kernel ID");
#define WRIT_PIDFD_GET_INFO _IOWR(0xff, 11, struct worker_pidfd_info)
/* PIDFD_INFO_PID, PIDFD_INFO_CREDS and PIDFD_INFO_CGROUPID. */
#define WRIT_PIDFD_WORKER_FIELDS UINT64_C(7)

static int check_worker_identity(const struct writ_supervisor *s, int pidfd, uint32_t expected_pid,
                                 struct worker_ids *observed)
{
    struct stat group;
    if (fstat(s->worker_group, &group)) return errno;
    struct worker_pidfd_info info = {0};
    if (syscall(SYS_ioctl, pidfd, WRIT_PIDFD_GET_INFO, &info)) return errno;
    if ((info.mask & WRIT_PIDFD_WORKER_FIELDS) != WRIT_PIDFD_WORKER_FIELDS) return EOPNOTSUPP;
    if (!info.pid || info.pid != info.tgid || (expected_pid && info.pid != expected_pid)) return ESTALE;
    if (info.cgroupid != (uint64_t)group.st_ino) return ESTALE;
    if (info.ruid != s->worker_uid || info.euid != s->worker_uid ||
        info.suid != s->worker_uid || info.fsuid != s->worker_uid ||
        info.rgid != s->worker_gid || info.egid != s->worker_gid ||
        info.sgid != s->worker_gid || info.fsgid != s->worker_gid) return EACCES;
    if (observed) *observed = (struct worker_ids){ info.euid, info.egid };
    return 0;
}

static int same_input(struct writ_worker_input_ref a, struct writ_worker_input_ref b)
{
    return a.host == b.host && a.incarnation == b.incarnation && a.slot == b.slot &&
           a.generation == b.generation;
}

static int delivery_outcome(enum writ_owner_outcome outcome)
{
    return outcome == WRIT_OWNER_INPUT_DELIVERY || outcome == WRIT_OWNER_DELIVERY_REFUSED ||
           outcome == WRIT_OWNER_CONTAINED;
}

static int delivery_lifetimes(struct writ_supervisor *s)
{
    int contained = 0;
    int error = check_activation_lifetimes(s, &contained);
    if (!error) return 0;
    errno = error;
    return contained ? -1 : fail_stop(s);
}

static int delivery_worker_identity(struct writ_supervisor *s, size_t index)
{
    int error = check_worker_identity(s, s->worker[index].pidfd, 0, NULL);
    if (!error) return 0;
    errno = error;
    return fail_stop(s);
}

static void close_worker_input(struct writ_supervisor *s, size_t index)
{
    if (s->worker[index].input_sender >= 0) close(s->worker[index].input_sender);
    s->worker[index].input_sender = -1;
}

static int input_digest_matches(const unsigned char digest[32], const uint32_t expected[8])
{
    for (size_t i = 0; i < 8; ++i) {
        size_t b = 4 * i;
        uint32_t word = (uint32_t)digest[b] << 24 | (uint32_t)digest[b + 1] << 16 |
                        (uint32_t)digest[b + 2] << 8 | (uint32_t)digest[b + 3];
        if (word != expected[i]) return 0;
    }
    return 1;
}

static int send_input_file(struct writ_supervisor *s, size_t index, int source, struct writ_clock_sample sample)
{
    if (delivery_lifetimes(s)) return -1;
    struct writ_clock_sample current = s->clock(s->clock_context);
    if (current.kind != WRIT_CLOCK_READING || current.now != sample.now) {
        errno = ESTALE;
        return fail_stop(s);
    }
    if (delivery_worker_identity(s, index)) return -1;
    if (send_descriptor(s->worker[index].input_sender, source)) return fail_stop(s);
    s->worker[index].input_delivered = 1;
    close_worker_input(s, index);
    return 0;
}

static int deliver_file(struct writ_supervisor *s, size_t index, int source, const unsigned char digest[32],
                        struct writ_worker_input_ref input)
{
    struct writ_worker_activation binding = s->worker[index].activation;
    if (delivery_lifetimes(s)) return -1;
    struct writ_clock_sample sample = s->clock(s->clock_context);
    if (delivery_worker_identity(s, index)) return -1;
    if ((unsigned int)sample.kind > WRIT_CLOCK_OVERFLOW) { errno = EPROTO; return fail_stop(s); }
    uint32_t now = sample.kind == WRIT_CLOCK_READING ? sample.now : 0;
    const uint32_t words[] = { binding.session, input.host, input.incarnation, input.slot, input.generation };
    unsigned char wire[sizeof words];
    for (size_t i = 0; i < sizeof words / sizeof words[0]; ++i)
        little_endian_word(wire + 4 * i, words[i]);
    char frame[96];
    int prefix = snprintf(frame, sizeof frame, "LINUXSUP1\tDELIVER\t%" PRIu32 "\t0\t%u\t%" PRIu32 "\t",
                          binding.worker, (unsigned int)sample.kind, now);
    if (prefix < 0 || (size_t)prefix + 2 * sizeof wire + 1 > sizeof frame) {
        errno = EPROTO;
        return fail_stop(s);
    }
    size_t used = append_hex(frame, (size_t)prefix, wire, sizeof wire);
    struct writ_owner_reply reply;
    if (call(s, frame, used, &reply, delivery_outcome)) return -1;
    if (reply.stops || reply.contain != (reply.outcome == WRIT_OWNER_CONTAINED)) {
        errno = EPROTO;
        return fail_stop(s);
    }
    if (reply.contain) {
        if (apply_control_reply(s, &reply)) return -1;
        errno = EPERM;
        return -1;
    }
    if (reply.outcome == WRIT_OWNER_DELIVERY_REFUSED) {
        close_worker_input(s, index);
        errno = EACCES;
        return -1;
    }
    if (sample.kind != WRIT_CLOCK_READING || reply.delivery_worker != binding.worker ||
        !same_input(reply.delivery_input, input)) {
        errno = EPROTO;
        return fail_stop(s);
    }
    if (!input_digest_matches(digest, reply.delivery_digest)) {
        errno = EACCES;
        return fail_stop(s);
    }
    return send_input_file(s, index, source, sample);
}

static int open_sealed_file(int source)
{
    int seals = fcntl(source, F_GET_SEALS);
    if (seals < 0) return -1;
    const int required = F_SEAL_WRITE | F_SEAL_GROW | F_SEAL_SHRINK;
    if ((seals & required) != required) { errno = EACCES; return -1; }
    struct stat st;
    if (fstat(source, &st)) return -1;
    if (!S_ISREG(st.st_mode) || st.st_size < 0) { errno = EINVAL; return -1; }
    /* SHA-256 encodes the length in bits in an unsigned 64-bit trailer. */
    if ((uint64_t)st.st_size > UINT64_MAX / 8) { errno = EFBIG; return -1; }

    /* A fresh open description grants read access and starts at offset zero,
       independently of the staging writer's flags and position. */
    char path[64];
    snprintf(path, sizeof path, "/proc/self/fd/%d", source);
    int input = open(path, O_RDONLY | O_CLOEXEC | O_NONBLOCK | O_NOCTTY);
    if (input < 0) return -1;
    struct stat reopened;
    int error = 0;
    if (fstat(input, &reopened)) error = errno;
    else if (reopened.st_dev != st.st_dev || reopened.st_ino != st.st_ino) error = ESTALE;
    if (!error) return input;
    close(input);
    errno = error;
    return -1;
}

int writ_supervisor_deliver_input(struct writ_supervisor *s, uint32_t worker, uint32_t session,
                                  struct writ_worker_input_ref input, int source)
{
    if (!s->provisioned || s->contained) { errno = EPERM; return -1; }
    size_t i = 0;
    while (i < s->workers && s->worker[i].worker != worker) ++i;
    if (i == s->workers || s->worker[i].input_sender < 0) { errno = ENOENT; return -1; }
    const struct writ_worker_activation binding = s->worker[i].activation;
    const struct writ_worker_input_ref bound = { binding.host, binding.incarnation, binding.slot, binding.generation };
    if (session != binding.session || !same_input(input, bound)) { errno = ESTALE; return -1; }
    if (delivery_lifetimes(s) || delivery_worker_identity(s, i)) return -1;
    int retained = fcntl(source, F_DUPFD_CLOEXEC, 3);
    if (retained < 0) return -1;
    int file = open_sealed_file(retained);
    int saved = errno;
    close(retained);
    if (file < 0) { errno = saved; return -1; }

    /* The seals let us hash before taking the authorization sample, even
       when reading the whole source takes longer than one clock tick. */
    unsigned char digest[32];
    int result = hash_sealed(file, digest);
    if (!result) result = deliver_file(s, i, file, digest, input);
    saved = errno;
    close(file);
    errno = saved;
    return result;
}

static void discard_worker_result(struct writ_supervisor *s, size_t index)
{
    if (s->worker[index].result_reader >= 0) close(s->worker[index].result_reader);
    if (s->worker[index].result_file >= 0) close(s->worker[index].result_file);
    s->worker[index].result_reader = s->worker[index].result_file = -1;
    explicit_bzero(&s->worker[index].result_hash, sizeof s->worker[index].result_hash);
}

static int seal_result_outcome(enum writ_owner_outcome outcome)
{
    return outcome == WRIT_OWNER_RESULT_SEALED || outcome == WRIT_OWNER_RESULT_REFUSED ||
           outcome == WRIT_OWNER_CONTAINED;
}

static size_t result_frame(char *frame, size_t capacity, const char *operation,
                           struct writ_worker_activation binding, struct writ_clock_sample sample,
                           const unsigned char digest[32])
{
    if ((unsigned int)sample.kind > WRIT_CLOCK_OVERFLOW) return 0;
    uint32_t now = sample.kind == WRIT_CLOCK_READING ? sample.now : 0;
    const uint32_t words[] = { binding.session, binding.host, binding.incarnation, binding.slot, binding.generation };
    unsigned char wire[sizeof words + 32];
    for (size_t i = 0; i < sizeof words / sizeof words[0]; ++i)
        little_endian_word(wire + 4 * i, words[i]);
    for (size_t i = 0; i < 32; i += 4) {
        uint32_t word = (uint32_t)digest[i] << 24 | (uint32_t)digest[i + 1] << 16 |
                        (uint32_t)digest[i + 2] << 8 | (uint32_t)digest[i + 3];
        little_endian_word(wire + sizeof words + i, word);
    }
    int prefix = snprintf(frame, capacity, "LINUXSUP1\t%s\t%" PRIu32 "\t0\t%u\t%" PRIu32 "\t",
                          operation, binding.worker, (unsigned int)sample.kind, now);
    if (prefix < 0 || (size_t)prefix + 2 * sizeof wire + 1 > capacity) return 0;
    return append_hex(frame, (size_t)prefix, wire, sizeof wire);
}

static int register_result(struct writ_supervisor *s, size_t index, const unsigned char digest[32])
{
    if (delivery_lifetimes(s) || delivery_worker_identity(s, index)) return -1;
    struct writ_clock_sample sample = s->clock(s->clock_context);
    char frame[164];
    size_t used = result_frame(frame, sizeof frame, "SEAL_RESULT", s->worker[index].activation, sample, digest);
    if (!used) { errno = EPROTO; return fail_stop(s); }
    struct writ_owner_reply reply;
    if (call(s, frame, used, &reply, seal_result_outcome)) return -1;
    if (reply.stops || reply.contain != (reply.outcome == WRIT_OWNER_CONTAINED)) {
        errno = EPROTO;
        return fail_stop(s);
    }
    if (reply.contain && apply_control_reply(s, &reply)) return -1;
    if (reply.outcome != WRIT_OWNER_RESULT_SEALED) { errno = EACCES; return -1; }
    if (sample.kind != WRIT_CLOCK_READING) { errno = EPROTO; return fail_stop(s); }
    return delivery_lifetimes(s) || delivery_worker_identity(s, index) ? -1 : 0;
}

static int finish_worker_result(struct writ_supervisor *s, size_t index, struct writ_worker_result *result)
{
    int staged = s->worker[index].result_file;
    const int seals = F_SEAL_WRITE | F_SEAL_SHRINK | F_SEAL_GROW | F_SEAL_SEAL;
    const struct writ_worker_activation binding = s->worker[index].activation;
    struct writ_worker_result complete = { .object = binding.worker, .version = binding.incarnation,
                                           .length = s->worker[index].result_length };
    if (fcntl(staged, F_ADD_SEALS, seals)) return -1;
    writ_sha256_final(&s->worker[index].result_hash, complete.digest);
    complete.file = open_sealed_file(staged);
    if (complete.file < 0) return -1;
    if (register_result(s, index, complete.digest)) {
        int saved = errno;
        close(complete.file);
        errno = saved;
        return -1;
    }
    *result = complete;
    return 1;
}

#ifndef MFD_NOEXEC_SEAL
#define MFD_NOEXEC_SEAL 0x0008u
#endif

static int stage_worker_chunk(struct writ_supervisor *s, size_t index, struct writ_worker_result *result)
{
    unsigned char buffer[65536];
    ssize_t got = read(s->worker[index].result_reader, buffer, sizeof buffer);
    if (got < 0) return errno == EAGAIN || errno == EINTR ? 0 : -1;
    uint64_t remaining = s->worker[index].result_limit - s->worker[index].result_length;
    if ((uint64_t)got > remaining) {
        explicit_bzero(buffer, (size_t)got);
        errno = EFBIG;
        return -1;
    }
    if (s->worker[index].result_file < 0)
        s->worker[index].result_file = memfd_create("writ-private-result", MFD_CLOEXEC | MFD_ALLOW_SEALING | MFD_NOEXEC_SEAL);
    int file = s->worker[index].result_file;
    if (file < 0) {
        explicit_bzero(buffer, (size_t)got);
        return -1;
    }
    if (!got) return finish_worker_result(s, index, result);
    for (ssize_t done = 0; done < got;) {
        ssize_t written = write(file, buffer + done, (size_t)(got - done));
        if (written < 0 && errno == EINTR) continue;
        if (written <= 0) {
            explicit_bzero(buffer, (size_t)got);
            if (!written) errno = EIO;
            return -1;
        }
        done += written;
    }
    writ_sha256_update(&s->worker[index].result_hash, buffer, (size_t)got);
    explicit_bzero(buffer, (size_t)got);
    s->worker[index].result_length += (uint64_t)got;
    return 0;
}

int writ_supervisor_stage_result(struct writ_supervisor *s, uint32_t worker, uint32_t session,
                                 struct writ_worker_result *result)
{
    if (!result) { errno = EINVAL; return -1; }
    if (!s->provisioned || s->contained) { errno = EPERM; return -1; }
    size_t i = 0;
    while (i < s->workers && s->worker[i].worker != worker) ++i;
    if (i == s->workers || s->worker[i].result_reader < 0) { errno = ENOENT; return -1; }
    if (s->worker[i].activation.session != session) { errno = ESTALE; return -1; }
    if (!s->worker[i].input_delivered) { errno = EACCES; return -1; }
    if (delivery_lifetimes(s) || delivery_worker_identity(s, i)) return -1;
    int status = stage_worker_chunk(s, i, result);
    if (status) {
        int saved = errno;
        discard_worker_result(s, i);
        errno = saved;
    }
    return status;
}

int writ_supervisor_publish_result(struct writ_supervisor *s, uint32_t worker, uint32_t session,
                                   writ_publish_result publish, void *context)
{
    if (!publish) { errno = EINVAL; return -1; }
    struct writ_worker_result result;
    int status = writ_supervisor_stage_result(s, worker, session, &result);
    if (status <= 0) return status;

    size_t index = 0;
    while (index < s->workers && s->worker[index].worker != worker) ++index;
    if (index == s->workers) {
        close(result.file);
        errno = EPROTO;
        return fail_stop(s);
    }
    const struct writ_worker_activation binding = s->worker[index].activation;
    enum writ_publication_status outcome = publish(context, &binding, &result);
    close(result.file);

    switch (outcome) {
    case WRIT_PUBLICATION_COMMITTED: return 1;
    case WRIT_PUBLICATION_DENIED: errno = EACCES; return -1;
    case WRIT_PUBLICATION_UNCERTAIN: errno = EIO; return fail_stop(s);
    default: errno = EPROTO; return fail_stop(s);
    }
}

static int publication_outcome(enum writ_owner_outcome outcome)
{
    return outcome == WRIT_OWNER_PUBLICATION_COMMITTED || outcome == WRIT_OWNER_PUBLICATION_DENIED ||
           outcome == WRIT_OWNER_CONTAINED;
}

static enum writ_publication_status publish_in_owner(void *context, const struct writ_worker_activation *binding,
                                                     const struct writ_worker_result *result)
{
    struct writ_supervisor *s = context;
    char frame[164];
    size_t used = result_frame(frame, sizeof frame, "PUBLISH", *binding,
                              s->clock(s->clock_context), result->digest);
    struct writ_owner_reply reply;
    if (!used || call_with_file(s, frame, used, &reply, publication_outcome, -1, result->file))
        return WRIT_PUBLICATION_UNCERTAIN;
    if (reply.stops || reply.contain != (reply.outcome != WRIT_OWNER_PUBLICATION_DENIED) ||
        (reply.contain && !s->worker_shutdown_started && contain_workers(s)))
        return WRIT_PUBLICATION_UNCERTAIN;
    return reply.outcome == WRIT_OWNER_PUBLICATION_COMMITTED ? WRIT_PUBLICATION_COMMITTED : WRIT_PUBLICATION_DENIED;
}

int writ_supervisor_publish_to_owner(struct writ_supervisor *s, uint32_t worker, uint32_t session)
{
    if (!s->policy || s->policy->publication < 0) { errno = ENOTSUP; return -1; }
    return writ_supervisor_publish_result(s, worker, session, publish_in_owner, s);
}

static int release_worker_exec(struct writ_supervisor *s, uint32_t worker, int listener, int pidfd,
                               const struct seccomp_notif *request, int input_worker, int64_t started, int *policy_contained,
                               struct writ_worker_activation *activation)
{
    struct writ_clock_sample sample = s->clock(s->clock_context);
    while (stop_wait_remaining(started)) {
        struct worker_ids observed;
        struct worker_ids *input_ids = input_worker ? &observed : NULL;
        int error = check_worker_identity(s, pidfd, request->pid, input_ids);
        if (error) return error;
        error = check_worker_sample(s, worker, sample, input_ids, started + STOP_WAIT_MILLISECONDS, policy_contained, activation);
        if (error) return error;
        struct writ_clock_sample current = s->clock(s->clock_context);
        if (current.kind == WRIT_CLOCK_READING && current.now == sample.now) {
            /* The verified request is still parked in the trusted prelude.
               Authorize exactly that syscall against the current sample. */
            error = check_activation_lifetimes(s, policy_contained);
            if (error) return error;
            error = check_worker_identity(s, pidfd, request->pid, NULL);
            if (error) return error;
            if (!stop_wait_remaining(started)) return ETIMEDOUT;
            struct seccomp_notif_resp response = { .id = request->id, .flags = SECCOMP_USER_NOTIF_FLAG_CONTINUE };
            return syscall(SYS_ioctl, listener, SECCOMP_IOCTL_NOTIF_SEND, &response) < 0 ? errno : 0;
        }
        sample = current;
    }
    return ETIMEDOUT;
}

static int worker_startup(struct writ_supervisor *s, uint32_t worker, pid_t child, int pidfd, int fd, int input_worker,
                          int *policy_contained, struct writ_worker_activation *activation)
{
    int64_t started = stop_clock_ms();
    if (started < 0) return EIO;
    int listener = -1;
    struct seccomp_notif request;
    int error = worker_exec_status(fd, started, 0, &listener);
    if (!error) error = worker_exec_status(fd, started, 0, NULL);
    if (!error) error = worker_exec_request(listener, fd, started, &request);
    if (!error && (request.pid != (uint32_t)child || request.flags || request.data.arch != AUDIT_ARCH_X86_64 ||
                   request.data.nr != SYS_execveat || request.data.args[0] != (uint64_t)s->worker_program ||
                   request.data.args[1] != (uintptr_t)worker_exec_path || request.data.args[4] != AT_EMPTY_PATH))
        error = EPROTO;
    if (!error) error = release_worker_exec(s, worker, listener, pidfd, &request, input_worker,
                                            started, policy_contained, activation);
    if (listener >= 0) close(listener);
    return error ? error : worker_exec_status(fd, started, 1, NULL);
}

static int wait_worker_exit(int pidfd, int64_t started)
{
    if (pidfd < 0) return -1;
    struct pollfd p = { .fd = pidfd, .events = POLLIN };
    int remaining;
    while ((remaining = stop_wait_remaining(started)) > 0) {
        int ready = poll(&p, 1, remaining);
        if (ready >= 0 || errno != EINTR)
            return ready == 1 && (p.revents & POLLIN) ? 0 : -1;
    }
    return -1;
}

#ifndef WRIT_OWNER_TESTING
static
#endif
int writ_owner_wait_worker_exit(int pidfd)
{
    return wait_worker_exit(pidfd, stop_clock_ms());
}

static int signal_worker_exit(int pidfd)
{
    if (syscall(SYS_pidfd_send_signal, pidfd, SIGKILL, NULL, 0) && errno != ESRCH)
        return -1;
    return 0;
}

static int wait_group_empty(int fd, int64_t started)
{
    struct pollfd events = { .fd = fd, .events = POLLPRI | POLLERR };
    for (;;) {
        int populated = group_populated(fd);
        if (populated <= 0) return populated;
        int remaining = stop_wait_remaining(started);
        if (!remaining) return -1;
        int ready = poll(&events, 1, remaining);
        if (ready < 0 && errno != EINTR) return -1;
        if (ready == 0 || (events.revents & POLLNVAL)) return -1;
    }
}

/* Send every signal before waiting. All exit checks share one wait budget.
   Keep the pidfds and identities for later drain and reaping. */
static int contain_workers(struct writ_supervisor *s)
{
    s->worker_shutdown_started = 1;
    for (size_t i = 0; i < s->workers; ++i) {
        close_worker_input(s, i);
        discard_worker_result(s, i);
    }
    int failed = 0;
    if (s->worker_group_kill >= 0 && write(s->worker_group_kill, "1", 1) != 1) failed = 1;
    for (size_t i = 0; i < s->workers; ++i)
        if (signal_worker_exit(s->worker[i].pidfd)) failed = 1;
    int64_t started = stop_clock_ms();
    if (s->worker_group_events >= 0 && wait_group_empty(s->worker_group_events, started)) failed = 1;
    for (size_t i = 0; i < s->workers; ++i)
        if (wait_worker_exit(s->worker[i].pidfd, started)) failed = 1;
    s->worker_shutdown_confirmed = !failed;
    return failed ? -1 : 0;
}

/* Signals the worker and acknowledges the stop only once its pidfd reports
   exit, within STOP_WAIT_MILLISECONDS. A worker that does not exit in time
   (for example blocked uninterruptibly) is a failed stop. The child is not
   reaped here; its owner does that. */
static int stop_worker(struct writ_supervisor *s, uint32_t worker)
{
    for (size_t i = 0; i < s->workers; ++i) {
        if (s->worker[i].worker != worker) continue;
        int pidfd = s->worker[i].pidfd;
        if (signal_worker_exit(pidfd)) return -1;
        return writ_owner_wait_worker_exit(pidfd);
    }
    return -1;
}

int writ_supervisor_drain(struct writ_supervisor *s, struct writ_owner_reply *reply)
{
    static const char frame[] = "LINUXSUP1\tDRAIN\t0\t0\t0\t0\t-\n";
    if (call(s, frame, sizeof frame - 1, reply, drain_outcome)) return -1;
    if (!reply->contain || (reply->stops && reply->outcome != WRIT_OWNER_DRAIN_STEP)) {
        errno = EPROTO;
        return fail_stop(s);
    }
    if (!s->worker_shutdown_started && contain_workers(s))
        return fail_stop(s);
    for (size_t i = 0; i < reply->stops; ++i)
        if (stop_worker(s, reply->stop[i])) return fail_stop(s);
    return 0;
}
