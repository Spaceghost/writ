/* Native driver for the supervisor issuer and clock owner (Linux).
   Bend side: hosts/linux/monitor/SupervisorOwner.bend, over the LINUXSUP1
   protocol in hosts/linux/monitor/SupervisorWire.bend, run by
   runtime/supervisor-policy.mjs in a private interpreter (policy_pipe.c).

   This module forwards native facts and executes returned effects, nothing
   else. For one channel record it reads one clock sample and sends the
   receiver's verdict number, role word, sample and payload bytes to the
   interpreter. A valid CONTROL containment directive stops all registered
   worker processes through their retained pidfds before success. A DRAIN
   still applies the returned StopEffects to their exact registrations.
   DELIVER sends a sealed input snapshot to the exact worker's dedicated
   receive-only endpoint on the matching INPUT_DELIVERY reply.
   An unsupported effect, an unregistered worker, a malformed or
   out-of-sequence reply, or an interpreter failure is fail-stop: the driver
   marks itself failed and contained, kills the interpreter and attempts
   shutdown of its registered workers once using the retained pidfds. It
   sends nothing further. A reply outcome that does not belong to the operation sent is
   also fail-stop. The caller
   ignores SIGPIPE so a dead interpreter is a failed write.

   Provisioning: the interpreter starts with no role map. The first call must
   be writ_supervisor_provision, which forwards one protected configuration
   file's fstat facts and bytes; Bend decides whether the file is protected
   and the record acceptable. The worker launch calls register pidfds as
   this supervisor starts its own workers after PROVISIONED.
   Likewise a channel role index names only a process the supervisor
   started with writ_supervisor_launch_role after Bend admitted that index
   and the program's digest against the record's pin (ROLE_ADMITTED); the
   receiver attributes datagrams through that internal table, never a
   caller-supplied one.
   Not established here: an authenticated operator (file ownership and mode
   are local facts), an installed issuer (the issuer the interpreter retains
   comes from its provisioning module; existing modules supply test data),
   alignment of the host clock with the issuer's time base, restart
   continuity, monitor frames from a broker (LINUXSUP1 FRAME is not sent by
   this driver), and host qualification. */
#ifndef WRIT_SUPERVISOR_OWNER_H
#define WRIT_SUPERVISOR_OWNER_H

#include <stddef.h>
#include <stdint.h>
#include <sys/types.h>

#include "policy_pipe.h"
#include "sha256.h"
#include "supervisor_channel.h"

#define WRIT_OWNER_WORKERS 8
#define WRIT_OWNER_STOPS 8
/* "LINUXSUP1\tCONTROL\t" + four U32 fields + payload hex + LF. */
#define WRIT_OWNER_FRAME_CAP (64u + 2u * WRIT_CHANNEL_PAYLOAD_MAX)
/* The largest role program the driver copies and hashes. */
#define WRIT_OWNER_PROGRAM_MAX ((size_t)64 << 20)

/* The sample kinds of LH.ClockSample, in LINUXSUP1 order. */
enum writ_clock_kind {
    WRIT_CLOCK_READING = 0,
    WRIT_CLOCK_UNAVAILABLE = 1,
    WRIT_CLOCK_AMBIGUOUS = 2,
    WRIT_CLOCK_OVERFLOW = 3
};

struct writ_clock_sample {
    enum writ_clock_kind kind;
    uint32_t now; /* meaningful only for WRIT_CLOCK_READING */
};

typedef struct writ_clock_sample (*writ_clock_source)(void *context);

/* CLOCK_BOOTTIME in whole seconds. A failed read is UNAVAILABLE and a value
   beyond 32 bits is OVERFLOW. Whether this time base matches the issuer's
   grant times is a provisioning question this module does not answer. */
struct writ_clock_sample writ_clock_boottime(void *unused);

enum writ_owner_outcome {
    WRIT_OWNER_REVOKE_APPLIED,
    WRIT_OWNER_REVOKE_REFUSED,
    WRIT_OWNER_CHANNEL_DENIED,
    WRIT_OWNER_CONTROL_UNDECODED,
    WRIT_OWNER_CONTAINED,
    WRIT_OWNER_SERVED,
    WRIT_OWNER_NOT_FRAMED,
    WRIT_OWNER_DRAIN_STEP,
    WRIT_OWNER_DRAIN_COMPLETE,
    WRIT_OWNER_DRAIN_INCOMPLETE,
    WRIT_OWNER_ERROR,
    WRIT_OWNER_STOPPED,
    WRIT_OWNER_EXHAUSTED,
    WRIT_OWNER_PROVISIONED,
    WRIT_OWNER_PROVISION_REFUSED,
    WRIT_OWNER_APPROVAL_ACCEPTED,
    WRIT_OWNER_APPROVAL_REFUSED,
    WRIT_OWNER_ROLE_ADMITTED,
    WRIT_OWNER_ROLE_REFUSED,
    WRIT_OWNER_CLOCK_CURRENT,
    WRIT_OWNER_WORKER_ADMITTED,
    WRIT_OWNER_INPUT_DELIVERY,
    WRIT_OWNER_DELIVERY_REFUSED,
    WRIT_OWNER_RESULT_SEALED,
    WRIT_OWNER_RESULT_REFUSED,
    WRIT_OWNER_PUBLICATION_COMMITTED,
    WRIT_OWNER_PUBLICATION_DENIED
};

struct writ_worker_input_ref {
    uint32_t host, incarnation, slot, generation;
};

struct writ_worker_activation {
    uint32_t worker, session;
    uint32_t host, incarnation, slot, generation;
};

struct writ_owner_reply {
    enum writ_owner_outcome outcome;
    int contain;                       /* the interpreter requires containment */
    size_t stops;                      /* StopEffects returned, in order */
    uint32_t stop[WRIT_OWNER_STOPS];
    struct writ_worker_activation activation; /* only WORKER_ADMITTED */
    uint32_t delivery_worker;                 /* only INPUT_DELIVERY */
    struct writ_worker_input_ref delivery_input;
    uint32_t delivery_digest[8];              /* signed input SHA-256, big-endian words */
    uint32_t result_worker;                   /* wait_one result readiness */
};

struct writ_worker_result {
    int file;                            /* owned, read-only sealed staging file */
    uint32_t object, version;            /* host-local artifact key registered in Bend */
    uint64_t length;
    unsigned char digest[32];
};

struct writ_supervisor {
    struct writ_policy *policy;        /* started with supervisor-policy.mjs */
    int policy_pidfd;                  /* retained until release */
    int clock_timer;                   /* idle authority sampling timer */
    int worker_group, worker_group_kill, worker_group_events;
    int worker_program, worker_root;
    unsigned char worker_program_digest[32];
    uid_t worker_uid;
    gid_t worker_gid;
    uint32_t sequence;                 /* replies accepted so far */
    writ_clock_source clock;
    void *clock_context;
    size_t workers;
    struct {
        uint32_t worker;
        int pidfd, owned;
        int input_sender, input_delivered;
        int result_reader, result_file;
        uint64_t result_limit, result_length;
        struct writ_sha256 result_hash;
        struct writ_worker_activation activation; /* retained after dedicated startup confirmation */
    } worker[WRIT_OWNER_WORKERS];
    struct writ_roles roles;           /* role processes this supervisor launched */
    size_t role_pidfds;
    int role_pidfd[WRIT_CHANNEL_ROLES];
    int provisioned;                   /* PROVISIONED was received */
    int contained;                     /* sticky: worker launch is closed */
    int failed;                        /* sticky: fail-stop, nothing more is sent */
    int worker_shutdown_started;       /* native containment was attempted */
    int worker_shutdown_confirmed;     /* every worker and the optional group are quiet */
};

/* Prepares `s` over a started, unreaped interpreter. Returns 0 with its pidfd
   retained, or -1 with the supervisor disabled. The caller owns policy-pipe
   cleanup and must serialize initialization and release with its lifetime. */
int writ_supervisor_init(struct writ_supervisor *s, struct writ_policy *policy,
                         writ_clock_source clock, void *clock_context);

/* Resolves `name` beneath `dirfd` with openat2 as an O_PATH descriptor (no
   symlink in any component, no magic link, no escape from `dirfd`), takes
   fstat from that descriptor, and only for a regular file reopens it through
   /proc/self/fd to read its bytes, so a FIFO or device is never opened for
   I/O. It then sends one PROVISION frame: st_mode,
   st_nlink (saturated), st_uid, the effective user ID and the bytes. Bend
   decides. 0 for PROVISIONED with no containment or stop effects. Returns
   -1 on fail-stop, including a refusal, inconsistent reply, open or read
   failure, or a file of more than WRIT_CHANNEL_PAYLOAD_MAX bytes (errno
   EFBIG). A local file failure sends no frame. This must be the first call
   on the interpreter. */
int writ_supervisor_provision(struct writ_supervisor *s, int dirfd, const char *name,
                              struct writ_owner_reply *reply);

/* Opt into a fresh, dedicated, empty cgroup v2 subtree before launching workers.
   The trusted caller supplies its directory fd and ensures exclusive
   worker membership and that workers cannot migrate out. The supervisor
   retains its own fds until release. Subsequent worker creation uses
   CLONE_INTO_CGROUP, with no fallback if placement fails. Containment
   requires the subtree to report empty as well as worker pidfd exit.
   Administrative roles and the interpreter remain outside the group. */
int writ_supervisor_set_worker_cgroup(struct writ_supervisor *s, int dirfd);

/* A root host may configure a dedicated nonzero UID and GID once, after
   supplying the worker cgroup and before launching workers. The host must
   reserve the identity for the worker and keep cgroup migration controls
   unwritable by it. Dedicated launch requires finite worker cgroup limits
   for tasks (pids.max), memory (memory.max), swap (memory.swap.max) and
   CPU bandwidth (cpu.max). The task, memory, CPU quota and CPU period
   must be positive. The worker can read these controls and cpu.max.burst,
   and cannot write them. It starts under SCHED_OTHER with no realtime
   priority allowance. The host sets and maintains the limits and grants
   the launcher permission to create network and IPC namespaces.
   The child creates both before it
   clears supplementary groups and capabilities, enables no_new_privs,
   restores its parent-death signal and checks the original launch thread
   through a thread pidfd. Before reporting readiness it installs the
   Landlock ABI 9 pathname Unix socket and signal restrictions and rejects
   writable migration controls on its cgroup and ancestors in the supplied mount.
   It inherits no descriptors and installs the x86-64 worker syscall
   allowlist before readiness. Setup and exec failures are reported to the caller before launch succeeds. */
int writ_supervisor_set_worker_identity(struct writ_supervisor *s, uid_t uid, gid_t gid);

/* Supply a trusted runtime directory after setting the worker identity.
   The supervisor retains its own fd and rejects the current root and
   directories that root does not own or that group or other can write.
   Each dedicated child uses the directory as its root in a detached
   read-only, nonrecursive mount with nodev and nosuid. The host prepares
   and protects the backing files. */
int writ_supervisor_set_worker_root(struct writ_supervisor *s, int dirfd);

/* A trusted caller pins one dedicated worker program after setting the
   worker identity and before launching workers. Resolves a regular file
   beneath dirfd without following links, seals a bounded copy and checks
   its SHA-256 against the caller's trusted pin. The supervisor owns the
   sealed program until release. Bend also checks the measured SHA-256 against
   the signed worker pin before each activation. Callers must trust the
   program's interpreter, dependencies and launch parameters. */
int writ_supervisor_set_worker_program(struct writ_supervisor *s, int dirfd, const char *name,
                                       const unsigned char pin[32]);

/* Starts `path` with `argv` and `envp` as a child of this process (clone3
   with CLONE_PIDFD, then execve) and registers its pidfd as worker `worker`
   (the Bend worker number). Every signal is blocked in the caller across
   clone3, so no handler of the caller runs in the child; the child then gets
   default dispositions, PR_SET_PDEATHSIG SIGKILL (it dies with this thread),
   an empty signal mask and only descriptors 0 to 2, or no inherited
   descriptors in dedicated-identity mode. A dedicated worker starts in
   its filesystem root in its own session, with no inherited controlling
   terminal. On success returns the
   pidfd, which the supervisor owns: the caller may poll and waitid on it but
   must not close it; writ_supervisor_release closes it. Sets `*pid`; the
   caller reaps the child. -1 with EPERM (not provisioned, or contained,
   including fail-stop),
   EINVAL (worker 0 or already registered) or ENOSPC before anything is
   started, or with a kernel launch error. A failed execve shows as the
   child exiting with status 127 in ordinary mode. Dedicated mode requires
   a NULL path. The trusted child parks its pinned execveat in seccomp.
   The supervisor continues that one request after WORKER_ADMITTED
   from Bend and closes the listener. A clock change before continuation
   requires a new Bend decision for the same worker, session and input.
   PIDFD_GET_INFO must confirm the prepared process, its credentials and
   its cgroup before admission and again before continuation.
   Startup confirmation binds that receipt to the registered pidfd.
   The five-second startup deadline
   also bounds the notification and admission exchange.
   A valid denial returns EPERM after containment and
   preserves the interpreter for drain. Observed worker or role loss at handoff
   contains and reports SESSION_LOST, then returns ESTALE. Interpreter loss
   at handoff returns EPIPE. Setup or exec failure enters
   fail-stop and returns -1 with the error. If the tentative child cannot be
   reaped, the supervisor retains its pidfd for release and sets `*pid`
   for the caller to reap. Bend still decides the recorded stop effects. */
int writ_supervisor_launch_worker(struct writ_supervisor *s, uint32_t worker, const char *path,
                                  char *const argv[], char *const envp[], pid_t *pid);

/* Dedicated launch with a receive-only input endpoint on fd 0. It starts
   empty. Bend checks the pidfd-observed UID and GID and the session subject
   against the version 7 signed service binding. The supervisor retains the
   only writer until handoff or shutdown. */
int writ_supervisor_launch_input_worker(struct writ_supervisor *s, uint32_t worker,
                                       char *const argv[], char *const envp[], pid_t *pid);

/* Like launch_input_worker, with a private pipe on stdout for uninterpreted
   result bytes. The trusted caller supplies a byte limit for local staging. */
int writ_supervisor_launch_transform_worker(struct writ_supervisor *s, uint32_t worker, uint64_t result_limit,
                                            char *const argv[], char *const envp[], pid_t *pid);

/* Stages up to one buffer from the bound worker after its input handoff.
   Returns 0 while incomplete, 1 with an owned sealed file and SHA-256 on
   pipe EOF and Bend's artifact registration, or -1 on failure. Only 1 writes `result`. A local staging error
   discards the partial bytes and closes the pipe. The worker must close
   stdout while still live. The trusted caller uses these bytes as input to
   artifact verification. This API never returns a publication effect. */
int writ_supervisor_stage_result(struct writ_supervisor *s, uint32_t worker, uint32_t session,
                                 struct writ_worker_result *result);

enum writ_publication_status {
    WRIT_PUBLICATION_DENIED,             /* no durable authorization was attempted */
    WRIT_PUBLICATION_COMMITTED,          /* confirmed durable receiver receipt */
    WRIT_PUBLICATION_UNCERTAIN           /* reconcile before admitting more work */
};

typedef enum writ_publication_status (*writ_publish_result)(
    void *context, const struct writ_worker_activation *binding, const struct writ_worker_result *result);

/* Stage one chunk, then invoke the trusted publication binding synchronously
   after Bend registers the sealed result. The binding borrows the file only
   for the call, consumes the live authority snapshot, and must return only
   after the commit outcome is known or marked uncertain. The caller must
   use the same serialized owner loop for this operation and for revocation.
   The callback must not reenter the supervisor or queue publication later.
   Returns 0 while staging, 1 after a durable receipt, or -1. A denial sets
   EACCES. Uncertainty or an invalid callback result contains the supervisor.
   No artifact descriptor escapes to the staging caller. */
int writ_supervisor_publish_result(struct writ_supervisor *s, uint32_t worker, uint32_t session,
                                   writ_publish_result publish, void *context);

/* Use the publication-enabled owner started by writ_policy_start_publication.
   The sealed file crosses the private channel while the owner loop waits for
   its result. A committed trial requires native containment and drain. */
int writ_supervisor_publish_to_owner(struct writ_supervisor *s, uint32_t worker, uint32_t session);

/* The serialized trusted broker resolves `input` on the receipt's session
   to the actual sealed regular file `source`. The file must have WRITE,
   GROW and SHRINK seals. On a fresh exact Bend effect, SHA-256 match and
   current pidfd identity and cgroup check, send the worker a read-only
   descriptor in one SCM_RIGHTS packet, then close the endpoint. The worker
   uses recvmsg on fd 0 and expects one native int payload of zero and one
   descriptor. The descriptor starts at offset zero. The caller owns `source`.
   A local input error leaves handoff open. Bend refusal closes the input.
   A transport error or lost handoff after consumption triggers fail-stop. */
int writ_supervisor_deliver_input(struct writ_supervisor *s, uint32_t worker, uint32_t session,
                                  struct writ_worker_input_ref input, int source);

/* Asks Bend whether the program `name` (resolved beneath `dirfd`) may be
   started as channel role `index`, and starts it only on ROLE_ADMITTED.
   The program is resolved as writ_supervisor_provision resolves its file
   (O_PATH, no symlink, no magic link, no escape from `dirfd`); for a regular
   file its bytes, at most WRIT_OWNER_PROGRAM_MAX, are copied into a sealed
   memory file and hashed with SHA-256. LINUXSUP1 ROLE carries its st_mode,
   st_nlink, st_uid, the effective user ID and that digest; Bend
   (SupervisorRoleLaunch.bend) decides from the provisioned role map and the
   record's program pins. On ROLE_ADMITTED the child is started as for
   writ_supervisor_launch_worker except that it executes exactly the sealed
   copy (execveat with AT_EMPTY_PATH, never the path) and has `input` as
   descriptor 0 and `channel` (its end of the supervisor channel) as
   descriptor 3, keeping 1 and 2 and nothing else. The child's pidfs identity
   is registered under `index` in the supervisor's own role table, which
   writ_supervisor_serve_one uses. The caller keeps `dirfd`, `input` and
   `channel` (the child has its own copies of the last two).
   On success, which means execveat succeeded, returns the pidfd, owned by
   the supervisor as for workers, and sets `*pid`; the caller reaps the child.
   -1 with EPERM (not provisioned, failed), EBADF (a negative descriptor) or
   ENOSPC (the table is full), or with the errno of resolving, reading or
   sealing the program (EFBIG when too large, EACCES when vm.memfd_noexec
   forbids executable memory files), before anything is sent; -1
   with EPERM and `reply` set after ROLE_REFUSED, which is not fail-stop and
   starts nothing; -1 on fail-stop otherwise: a reply other than a clean
   ROLE_ADMITTED or ROLE_REFUSED (containment or an effect included), an
   admission for a file that is not regular, or after admission a clone3
   failure, a child that failed before or in execveat (it is reaped; errno is
   the child's), or a registration failure (the child is killed and reaped).
   A bound index with no process would differ from Bend's state. A role
   program must be an ELF executable: an interpreter script cannot be run
   from a close-on-exec memory file, so an admitted script fails in execveat
   (ENOENT) and that is fail-stop. The
   admitted index stays bound for the interpreter's lifetime, even after its
   process exits. */
int writ_supervisor_launch_role(struct writ_supervisor *s, uint32_t index, int channel, int input,
                                int dirfd, const char *name, char *const argv[], char *const envp[],
                                pid_t *pid, struct writ_owner_reply *reply);

/* Terminal local shutdown. Closes intake and confirms worker exit, including
   an empty optional cgroup, before closing the supervisor's descriptors.
   On failure returns -1 with EIO and retains descriptors for a retry.
   On success returns 0. The caller still owns child reaping (by PID or by
   a retained pidfd duplicate), role shutdown and the interpreter transport.
   Release does not report any Bend effect. */
int writ_supervisor_release(struct writ_supervisor *s);

/* Forwards one classified record with a fresh clock sample. 0 when a
   well-formed reply was received (whatever its outcome), -1 on fail-stop.
   CONTROL containment sends SIGKILL to each registered worker and waits for
   exit, with one shared five-second wait budget. This keeps the role
   processes and registrations available for cleanup. An incomplete stop,
   effect list or inconsistent containment flag is fail-stop. */
int writ_supervisor_control(struct writ_supervisor *s, const struct writ_channel_record *record,
                            struct writ_owner_reply *reply);

/* Receives one record from the enabled channel `fd` (non-blocking, see
   writ_channel_receive), attributing its sender through the role processes
   launched by writ_supervisor_launch_role, and forwards it. 0 forwarded; -1 with errno EAGAIN
   (nothing queued) or EPIPE (peer closed) without contacting the
   interpreter; -1 otherwise on fail-stop. */
int writ_supervisor_serve_one(struct writ_supervisor *s, int fd, struct writ_owner_reply *reply);

/* Waits up to timeout_ms (nonnegative) in the serialized control loop.
   Returns 1 after serving a record, 2 after a timer sample, 3 after
   containing and reporting worker or role lifetime loss, 4 when a worker
   result is readable (`reply->result_worker`), 0 on timeout, or -1
   on failure. Before containment it watches registered worker and role pidfds and
   samples each whole CLOCK_BOOTTIME second while workers are registered.
   Interpreter exit wins over other events and triggers fail-stop. Worker or
   role lifetime loss wins over the timer and channel. A due timer wins over
   channel traffic. Ready control traffic precedes result staging.
   An interrupted wait returns EINTR without resetting the timer. */
int writ_supervisor_wait_one(struct writ_supervisor *s, int fd, int timeout_ms,
                             struct writ_owner_reply *reply);

/* Sends one DRAIN. A valid drain reply requires whole-instance worker
   containment, as for CONTROL. DRAIN_STEP may also report StopEffects,
   which are processed in list order via the registered worker pidfds.
   Returns 0 after the required exit checks, -1 on fail-stop. Only one
   thread may use a supervisor at a time. */
int writ_supervisor_drain(struct writ_supervisor *s, struct writ_owner_reply *reply);

#ifdef WRIT_OWNER_TESTING
#include <sys/stat.h>
/* Test seam: registers an existing pidfd, which the caller keeps owning, as
   worker `worker` without launching it. 0, or -1
   with EINVAL (worker 0, duplicate, negative pidfd) or ENOSPC. */
int writ_supervisor_add_worker(struct writ_supervisor *s, uint32_t worker, int pidfd);
/* Test seam: the PROVISION frame (with LF) for the facts and bytes; returns
   its length, or 0 when it cannot be formed. */
size_t writ_owner_format_provision(const struct stat *st, uint32_t euid, const unsigned char *bytes,
                                   size_t length, char frame[WRIT_OWNER_FRAME_CAP]);
/* Test seam: the ROLE frame (with LF) for one program's facts and SHA-256;
   returns its length, or 0 when it cannot be formed. */
size_t writ_owner_format_role(uint32_t index, const struct stat *st, uint32_t euid, const unsigned char digest[32],
                              char frame[WRIT_OWNER_FRAME_CAP]);
/* Test seam: wait for a worker pidfd to report exit. */
int writ_owner_wait_worker_exit(int pidfd);
/* Test seam: decode one reply line (LF removed) expecting `sequence`. */
int writ_owner_decode(char *line, uint32_t sequence, struct writ_owner_reply *reply);
/* Test seam: the CONTROL frame (with LF) for one record and sample; returns
   its length, or 0 when it cannot be formed. */
size_t writ_owner_format_control(const struct writ_channel_record *record,
                                 struct writ_clock_sample sample,
                                 char frame[WRIT_OWNER_FRAME_CAP]);
#endif

#endif
