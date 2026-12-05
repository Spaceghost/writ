#ifndef WRIT_LINUX_ANCILLARY_H
#define WRIT_LINUX_ANCILLARY_H

#include <stddef.h>
#include <sys/socket.h>

/* Advance inside the returned Linux ancillary buffer. Both glibc and musl
   expose its alignment through CMSG_ALIGN. Keep subtraction and bounds
   checks ahead of pointer arithmetic, including for truncated headers. */
static inline struct cmsghdr *writ_cmsg_next(const struct msghdr *msg, const struct cmsghdr *header)
{
    const unsigned char *start = msg->msg_control;
    const unsigned char *current = (const void *)header;
    size_t remaining = msg->msg_controllen - (size_t)(current - start);
    size_t length = header->cmsg_len;
    if (length < CMSG_LEN(0) || length > remaining) return NULL;
    size_t step = CMSG_ALIGN(length);
    if (step < length || step > remaining || remaining - step < sizeof *header) return NULL;
    return (struct cmsghdr *)(void *)(current + step);
}

#endif
