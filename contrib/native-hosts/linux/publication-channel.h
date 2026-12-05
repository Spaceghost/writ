#ifndef WRIT_LINUX_PUBLICATION_CHANNEL_H
#define WRIT_LINUX_PUBLICATION_CHANNEL_H

#include "ancillary.h"
#include <errno.h>
#include <string.h>
#include <unistd.h>

/* One borrowed file per private SOCK_SEQPACKET exchange. The owner matches
   its digest separately through the native store and Bend seal. */
static inline int writ_publication_send(int socket, int file)
{
    unsigned char marker = 'W';
    struct iovec data = { .iov_base = &marker, .iov_len = sizeof marker };
    union { struct cmsghdr align; unsigned char bytes[CMSG_SPACE(sizeof file)]; } control = {0};
    struct msghdr message = { .msg_iov = &data, .msg_iovlen = 1,
        .msg_control = control.bytes, .msg_controllen = sizeof control.bytes };
    struct cmsghdr *header = CMSG_FIRSTHDR(&message);
    header->cmsg_level = SOL_SOCKET;
    header->cmsg_type = SCM_RIGHTS;
    header->cmsg_len = CMSG_LEN(sizeof file);
    memcpy(CMSG_DATA(header), &file, sizeof file);
    ssize_t sent;
    do sent = sendmsg(socket, &message, MSG_DONTWAIT | MSG_NOSIGNAL); while (sent < 0 && errno == EINTR);
    if (sent == (ssize_t)sizeof marker) return 0;
    if (sent >= 0) errno = EIO;
    return -1;
}

static inline int writ_publication_receive(int socket)
{
    unsigned char marker = 0;
    struct iovec data = { .iov_base = &marker, .iov_len = sizeof marker };
    union { struct cmsghdr align; unsigned char bytes[CMSG_SPACE(4 * sizeof(int))]; } control;
    struct msghdr message = { .msg_iov = &data, .msg_iovlen = 1,
        .msg_control = control.bytes, .msg_controllen = sizeof control.bytes };
    ssize_t got;
    do got = recvmsg(socket, &message, MSG_DONTWAIT | MSG_CMSG_CLOEXEC); while (got < 0 && errno == EINTR);
    if (got < 0) return -1;

    int file = -1;
    int valid = got == (ssize_t)sizeof marker && marker == 'W' &&
                !(message.msg_flags & (MSG_TRUNC | MSG_CTRUNC));
    for (struct cmsghdr *header = CMSG_FIRSTHDR(&message); header;
         header = writ_cmsg_next(&message, header)) {
        size_t remaining = message.msg_controllen - (size_t)((unsigned char *)(void *)header - control.bytes);
        if (header->cmsg_level != SOL_SOCKET || header->cmsg_type != SCM_RIGHTS ||
            header->cmsg_len < CMSG_LEN(0) || header->cmsg_len > remaining) {
            valid = 0;
            continue;
        }
        size_t bytes = header->cmsg_len - CMSG_LEN(0);
        if (bytes != sizeof file || file >= 0) valid = 0;
        for (size_t offset = 0; offset + sizeof file <= bytes; offset += sizeof file) {
            int received;
            memcpy(&received, CMSG_DATA(header) + offset, sizeof received);
            if (file < 0) file = received;
            else close(received);
        }
    }
    if (valid && file >= 0) return file;
    if (file >= 0) close(file);
    errno = EPROTO;
    return -1;
}

#endif
