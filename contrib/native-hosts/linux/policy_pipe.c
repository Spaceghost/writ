#define _GNU_SOURCE
#include "policy_pipe.h"
#include "publication-channel.h"

#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <limits.h>
#include <poll.h>
#include <signal.h>
#include <linux/close_range.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define FRAME_MAX 131200u
#define REPLY_MAX 256u
#define CALL_MILLISECONDS 15000
#define PUBLICATION_FD 3

static int64_t milliseconds(void)
{
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts)) return -1;
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

static int ready(int fd, short events, int64_t deadline)
{
    struct pollfd p = { .fd = fd, .events = events };
    for (;;) {
        int64_t now = milliseconds();
        if (now < 0) return -1;
        if (now >= deadline) { errno = ETIMEDOUT; return -1; }
        int n = poll(&p, 1, (int)(deadline - now));
        if (n < 0 && errno == EINTR) continue;
        if (n < 0) return -1;
        if (!n) { errno = ETIMEDOUT; return -1; }
        if (p.revents & (POLLERR | POLLNVAL)) { errno = EPIPE; return -1; }
        if (p.revents & events) return 0;
        if (p.revents & POLLHUP) { errno = EPIPE; return -1; }
    }
}

static int send_frame(int fd, const char *frame, size_t size, int64_t deadline)
{
    while (size) {
        if (ready(fd, POLLOUT, deadline)) return -1;
        ssize_t n = write(fd, frame, size);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n < 0) return -1;
        if (!n) { errno = EIO; return -1; }
        frame += n;
        size -= (size_t)n;
    }
    return 0;
}

static int receive_line(int fd, char line[REPLY_MAX], int64_t deadline)
{
    size_t used = 0;
    while (used < REPLY_MAX) {
        if (ready(fd, POLLIN, deadline)) return -1;
        ssize_t n = read(fd, line + used, REPLY_MAX - used);
        if (n < 0 && (errno == EINTR || errno == EAGAIN)) continue;
        if (n < 0) return -1;
        if (!n) { errno = EPIPE; return -1; }
        size_t end = used + (size_t)n;
        for (size_t i = used; i < end; ++i) {
            unsigned char c = (unsigned char)line[i];
            if (c == '\n') {
                if (i + 1 != end) { errno = EPROTO; return -1; }
                line[i] = 0;
                return 0;
            }
            if (c != '\t' && (c < 32 || c > 126)) { errno = EPROTO; return -1; }
        }
        used = end;
    }
    errno = EPROTO;
    return -1;
}

static int canonical_u32(const char *s, uint32_t *result)
{
    if (!*s || (*s == '0' && s[1])) return -1;
    uint32_t n = 0;
    for (; *s; ++s) {
        unsigned int d = (unsigned char)*s - '0';
        if (d > 9 || n > (UINT32_MAX - d) / 10) return -1;
        n = n * 10 + d;
    }
    *result = n;
    return 0;
}

static int decode(char *line, uint32_t expected, struct writ_reply *reply)
{
    char *field[5];
    field[0] = line;
    for (unsigned int i = 1; i < 5; ++i) {
        char *tab = strchr(field[i - 1], '\t');
        if (!tab) return -1;
        *tab = 0;
        field[i] = tab + 1;
    }
    uint32_t sequence;
    if (strchr(field[4], '\t') || strcmp(field[0], "WRITFS1") ||
        canonical_u32(field[1], &sequence) || sequence != expected ||
        canonical_u32(field[3], &reply->value)) return -1;
    if (!strcmp(field[2], "OK")) reply->status = WRIT_OK;
    else if (!strcmp(field[2], "DENY")) reply->status = WRIT_DENY;
    else if (!strcmp(field[2], "ERROR")) reply->status = WRIT_ERROR;
    else return -1;
    size_t length = strlen(field[4]);
    if (!length || length >= sizeof reply->detail) return -1;
    for (size_t i = 0; i < length; ++i) {
        unsigned char c = (unsigned char)field[4][i];
        if (!((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
              (c >= '0' && c <= '9') || c == '-' || c == '_')) return -1;
    }
    memcpy(reply->detail, field[4], length + 1);
    return 0;
}

/* Move pipe ends above the stdio targets even if the caller closed one.
   Every end must stay close-on-exec during concurrent launches. */
static int move_above_targets(int fds[2])
{
    for (size_t i = 0; i < 2; ++i) {
        if (fds[i] > PUBLICATION_FD) continue;
        int moved = fcntl(fds[i], F_DUPFD_CLOEXEC, PUBLICATION_FD + 1);
        if (moved < 0) {
            int error = errno;
            close(fds[0]);
            close(fds[1]);
            errno = error;
            return -1;
        }
        close(fds[i]);
        fds[i] = moved;
    }
    return 0;
}

static int private_pipe(int fds[2], int flags)
{
    return pipe2(fds, O_CLOEXEC | flags) ? -1 : move_above_targets(fds);
}

static _Noreturn void exec_policy(const char *node, char *const argv[], char *const environment[],
                        int input, int output, int publication, int status)
{
    /* Only async-signal-safe calls and the Linux close_range syscall here:
       the parent may have other threads. The status pipe closes on exec. */
    if (dup2(input, STDIN_FILENO) >= 0 && dup2(output, STDOUT_FILENO) >= 0) {
        int errors = open("/dev/null", O_WRONLY | O_CLOEXEC);
        if (errors >= 0 &&
            (errors == STDERR_FILENO ? fcntl(errors, F_SETFD, 0) : dup2(errors, STDERR_FILENO)) >= 0 &&
            !syscall(SYS_close_range, 3u, UINT_MAX, CLOSE_RANGE_CLOEXEC) &&
            (publication < 0 || dup2(publication, PUBLICATION_FD) >= 0))
            execve(node, argv, environment);
    }
    int error = errno;
    ssize_t sent;
    do sent = write(status, &error, sizeof error); while (sent < 0 && errno == EINTR);
    _exit(127);
}

static pid_t launch_policy(const char *node, char *const argv[], char *const environment[],
                           int input, int output, int publication)
{
    int status[2];
    if (private_pipe(status, 0)) return -1;
    pid_t child = fork();
    if (!child) exec_policy(node, argv, environment, input, output, publication, status[1]);

    int error = errno;
    close(status[1]);
    if (child > 0) {
        ssize_t got;
        do got = read(status[0], &error, sizeof error); while (got < 0 && errno == EINTR);
        if (got != 0) {
            if (got != (ssize_t)sizeof error) error = EIO;
            kill(child, SIGKILL);
            while (waitpid(child, NULL, 0) < 0 && errno == EINTR) {}
            child = -1;
        }
    }
    close(status[0]);
    if (child < 0) errno = error;
    return child;
}

static int start_policy(struct writ_policy *p, const char *node,
                        const char *bridge, const char *module, const char *profile, int publication_milliseconds)
{
    memset(p, 0, sizeof *p);
    p->input = p->output = p->publication = -1;
    p->pid = -1;
    if (pthread_mutex_init(&p->lock, NULL)) return -1;
    /* Absolute operator-owned executable/module paths are a launch precondition. */
    if (*node != '/' || *bridge != '/' || *module != '/' || (profile && *profile != '/')) {
        errno = EINVAL;
        return -1;
    }
    int in[2], out[2], result[2] = {-1, -1};
    if (private_pipe(in, O_NONBLOCK)) return -1;
    if (private_pipe(out, O_NONBLOCK)) {
        int error = errno;
        close(in[0]); close(in[1]); errno = error; return -1;
    }
    if (profile && (socketpair(AF_UNIX, SOCK_SEQPACKET | SOCK_CLOEXEC, 0, result) ||
                    move_above_targets(result))) {
        int error = errno;
        close(in[0]); close(in[1]); close(out[0]); close(out[1]);
        errno = error;
        return -1;
    }
    char *argv[] = { (char *)node, "--no-addons", "--disable-proto=throw",
        "--max-old-space-size=256", (char *)bridge, (char *)module, (char *)profile, NULL };
    char *environment[] = { "PATH=/usr/bin:/bin", "LANG=C", "LC_ALL=C", NULL };
    p->pid = launch_policy(node, argv, environment, in[0], out[1], result[1]);
    int error = errno;
    close(in[0]); close(out[1]);
    if (result[1] >= 0) close(result[1]);
    if (p->pid < 0) {
        close(in[1]); close(out[0]);
        if (result[0] >= 0) close(result[0]);
        errno = error;
        return -1;
    }
    p->publication = result[0];
    p->publication_milliseconds = publication_milliseconds;
    p->input = in[1]; p->output = out[0]; p->live = 1;
    return 0;
}

int writ_policy_start(struct writ_policy *p, const char *node, const char *bridge, const char *module)
{
    return start_policy(p, node, bridge, module, NULL, 0);
}

int writ_policy_start_publication(struct writ_policy *p, const char *node,
                                  const char *bridge, const char *module, const char *profile,
                                  int publication_milliseconds)
{
    if (!profile || publication_milliseconds <= 0) { errno = EINVAL; return -1; }
    return start_policy(p, node, bridge, module, profile, publication_milliseconds);
}

int writ_policy_call(struct writ_policy *p, const char *op,
                     uint32_t actor, uint32_t handle, uint32_t offset,
                     uint32_t count, const char *argument, struct writ_reply *r)
{
    if (pthread_mutex_lock(&p->lock)) return -1;
    int result = -1;
    if (!p->live || p->sequence == UINT32_MAX) goto done;
    size_t argument_length = strnlen(argument, FRAME_MAX + 1);
    if (argument_length > FRAME_MAX || strlen(op) > 16 ||
        strpbrk(op, "\t\r\n") || strpbrk(argument, "\t\r\n")) goto broken;
    char *frame = malloc(FRAME_MAX + 2);
    if (!frame) goto broken;
    int length = snprintf(frame, FRAME_MAX + 2,
        "WRITFS1\t%s\t%" PRIu32 "\t%" PRIu32 "\t%" PRIu32 "\t%" PRIu32 "\t%s\n",
        op, actor, handle, offset, count, argument);
    int64_t now = milliseconds();
    if (length <= 0 || (unsigned int)length > FRAME_MAX + 1 || now < 0) {
        free(frame); goto broken;
    }
    int64_t deadline = now + CALL_MILLISECONDS;
    int sent = send_frame(p->input, frame, (size_t)length, deadline);
    free(frame);
    char line[REPLY_MAX];
    if (sent || receive_line(p->output, line, deadline) ||
        decode(line, p->sequence + 1, r)) goto broken;
    ++p->sequence;
    result = 0;
    goto done;
broken:
    /* No restart or replay: the interpreter may have accepted the last effect. */
    p->live = 0;
    if (p->pid > 0) kill(p->pid, SIGKILL);
done:
    pthread_mutex_unlock(&p->lock);
    return result;
}

static int exchange(struct writ_policy *p, const char *frame, size_t length,
                    char line[REPLY_MAX], int64_t until_ms, int artifact)
{
    int locked = pthread_mutex_lock(&p->lock);
    if (locked) { errno = locked; return -1; }
    int result = -1;
    if (!p->live) { errno = EPIPE; goto done; }
    if (artifact >= 0 && p->publication < 0) { errno = ENOTSUP; goto done; }
    if (!length || length > FRAME_MAX + 1 || frame[length - 1] != '\n' ||
        memchr(frame, '\n', length - 1)) { errno = EPROTO; goto broken; }
    int64_t now = milliseconds();
    if (now < 0) goto broken;
    int64_t deadline = now + (artifact >= 0 ? p->publication_milliseconds : CALL_MILLISECONDS);
    if (until_ms >= 0 && until_ms < deadline) deadline = until_ms;
    if ((artifact >= 0 && writ_publication_send(p->publication, artifact)) ||
        send_frame(p->input, frame, length, deadline) ||
        receive_line(p->output, line, deadline)) goto broken;
    result = 0;
    goto done;
broken:
    /* No restart or replay: the interpreter may have accepted the last frame. */
    {
        int saved = errno;
        p->live = 0;
        if (p->pid > 0) kill(p->pid, SIGKILL);
        errno = saved;
    }
done:
    pthread_mutex_unlock(&p->lock);
    return result;
}

int writ_policy_exchange_until(struct writ_policy *p, const char *frame, size_t length,
                               char line[REPLY_MAX], int64_t until_ms)
{
    return exchange(p, frame, length, line, until_ms, -1);
}

int writ_policy_exchange_publication(struct writ_policy *p, const char *frame, size_t length,
                                     char line[REPLY_MAX], int artifact)
{
    if (artifact < 0) { errno = EINVAL; return -1; }
    return exchange(p, frame, length, line, -1, artifact);
}

int writ_policy_exchange(struct writ_policy *p, const char *frame, size_t length,
                         char line[REPLY_MAX])
{
    return writ_policy_exchange_until(p, frame, length, line, -1);
}

void writ_policy_abandon(struct writ_policy *p)
{
    if (pthread_mutex_lock(&p->lock)) return;
    p->live = 0;
    if (p->pid > 0) kill(p->pid, SIGKILL);
    pthread_mutex_unlock(&p->lock);
}

void writ_policy_stop(struct writ_policy *p)
{
    pthread_mutex_lock(&p->lock);
    p->live = 0;
    if (p->input >= 0) close(p->input);
    if (p->output >= 0) close(p->output);
    if (p->publication >= 0) close(p->publication);
    p->input = p->output = p->publication = -1;
    if (p->pid > 0) {
        kill(p->pid, SIGKILL);
        while (waitpid(p->pid, NULL, 0) < 0 && errno == EINTR) {}
    }
    p->pid = -1;
    pthread_mutex_unlock(&p->lock);
    pthread_mutex_destroy(&p->lock);
}
