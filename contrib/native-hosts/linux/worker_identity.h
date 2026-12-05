#ifndef WRIT_LINUX_WORKER_IDENTITY_H
#define WRIT_LINUX_WORKER_IDENTITY_H

#include <errno.h>
#include <linux/capability.h>
#include <signal.h>
#include <sys/prctl.h>
#include <sys/syscall.h>
#include <sys/types.h>
#include <unistd.h>

/* Called only in an owned child. Use kernel credential calls so a clone3
   child never tries to synchronize credentials with inherited libc threads. */
static inline int writ_drop_worker_identity(uid_t uid, gid_t gid, pid_t parent)
{
    if (!uid || !gid || uid == (uid_t)-1 || gid == (gid_t)-1) { errno = EINVAL; return -1; }
    if (syscall(SYS_setgroups, 0, NULL) || prctl(PR_SET_KEEPCAPS, 0) ||
        prctl(PR_CAP_AMBIENT, PR_CAP_AMBIENT_CLEAR_ALL, 0, 0, 0)) return -1;
    for (unsigned int capability = 0; capability < 64; ++capability) {
        if (prctl(PR_CAPBSET_DROP, capability, 0, 0, 0)) {
            if (errno == EINVAL) break;
            return -1;
        }
    }
    struct __user_cap_header_struct header = { .version = _LINUX_CAPABILITY_VERSION_3 };
    struct __user_cap_data_struct capabilities[_LINUX_CAPABILITY_U32S_3] = {0};
    if (syscall(SYS_setresgid, gid, gid, gid) || syscall(SYS_setresuid, uid, uid, uid) ||
        syscall(SYS_capset, &header, capabilities) || prctl(PR_SET_DUMPABLE, 0) ||
        prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) || prctl(PR_SET_PDEATHSIG, SIGKILL)) return -1;
    if (getppid() != parent) { errno = ESRCH; return -1; }
    return 0;
}

#endif
