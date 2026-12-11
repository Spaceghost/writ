#include "policy_pipe.h"
#include "isolation.h"
#include <strsafe.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void close_handle(HANDLE *handle)
{
    if (*handle && *handle != INVALID_HANDLE_VALUE) CloseHandle(*handle);
    *handle = NULL;
}

static BOOL absolute_argument(const wchar_t *argument)
{
    /* Native path arguments are supplied by the trusted launcher, without a shell. */
    return argument && wcslen(argument) < 30000 && !wcschr(argument, L'"') &&
        ((argument[0] && argument[1] == L':' && argument[2] == L'\\') ||
         (argument[0] == L'\\' && argument[1] == L'\\'));
}

static BOOL start(WRIT_POLICY_PIPE *pipe, const wchar_t *node,
    const wchar_t *bridge, const wchar_t *module, BOOL directory)
{
    SECURITY_ATTRIBUTES sa = { sizeof(sa), NULL, TRUE };
    SECURITY_ATTRIBUTES process_sa = {0};
    STARTUPINFOEXW startup = {0};
    PROCESS_INFORMATION process = {0};
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION limits = {0};
    HANDLE child_input = NULL, child_output = NULL, child_error = NULL;
    HANDLE inherited[3];
    SIZE_T attribute_size = 0;
    wchar_t command[32768], system_root[MAX_PATH], environment[MAX_PATH + 32];
    DWORD error = ERROR_INVALID_PARAMETER;
    BOOL ok = FALSE, attributes_initialized = FALSE;

    ZeroMemory(pipe, sizeof(*pipe));
    InitializeCriticalSection(&pipe->lock);
    pipe->lock_ready = TRUE;
    pipe->directory = directory;
    if (!absolute_argument(node) || !absolute_argument(bridge) || !absolute_argument(module))
        goto done;
    if (FAILED(StringCchPrintfW(command, ARRAYSIZE(command),
        L"\"%s\" --no-addons %s\"%s\" \"%s\"%s", node,
        directory ? L"" : L"--max-old-space-size=128 ", bridge, module, directory ? L" --directory" : L"")))
        goto done;

    /* NODE_OPTIONS, preload hooks, PATH and a caller-selected working directory
       cannot alter the monitor process. All three executable/module paths are explicit. */
    DWORD root_length = GetWindowsDirectoryW(system_root, ARRAYSIZE(system_root));
    if (!root_length || root_length >= ARRAYSIZE(system_root)) goto failed;
    ZeroMemory(environment, sizeof(environment));
    if (FAILED(StringCchPrintfW(environment, ARRAYSIZE(environment) - 1,
        L"SystemRoot=%s", system_root))) goto done;

    if (!CreatePipe(&child_input, &pipe->input, &sa, 0) ||
        !SetHandleInformation(pipe->input, HANDLE_FLAG_INHERIT, 0) ||
        !CreatePipe(&pipe->output, &child_output, &sa, 0) ||
        !SetHandleInformation(pipe->output, HANDLE_FLAG_INHERIT, 0)) goto failed;
    child_error = CreateFileW(L"NUL", GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE,
        &sa, OPEN_EXISTING, 0, NULL);
    if (child_error == INVALID_HANDLE_VALUE) goto failed;

    pipe->job = CreateJobObjectW(NULL, NULL);
    limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE |
        JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION | JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
    limits.BasicLimitInformation.ActiveProcessLimit = 1;
    /* Directory exchanges can carry a full folded NTFS path. The folder
       monitor pages its index and retains only the current exchange. */
    if (!directory) {
        limits.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY |
            JOB_OBJECT_LIMIT_JOB_MEMORY | JOB_OBJECT_LIMIT_PROCESS_TIME;
        limits.BasicLimitInformation.PerProcessUserTimeLimit.QuadPart = 30LL * 10000000LL;
        limits.ProcessMemoryLimit = limits.JobMemoryLimit = 256 * 1024 * 1024;
    }
    if (!pipe->job || !SetInformationJobObject(pipe->job, JobObjectExtendedLimitInformation,
        &limits, sizeof(limits))) goto failed;

    InitializeProcThreadAttributeList(NULL, 1, 0, &attribute_size);
    startup.lpAttributeList = HeapAlloc(GetProcessHeap(), 0, attribute_size);
    if (!startup.lpAttributeList) { error = ERROR_NOT_ENOUGH_MEMORY; goto done; }
    if (!InitializeProcThreadAttributeList(startup.lpAttributeList, 1, 0, &attribute_size))
        goto failed;
    attributes_initialized = TRUE;
    inherited[0] = child_input; inherited[1] = child_output; inherited[2] = child_error;
    if (!UpdateProcThreadAttribute(startup.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
        inherited, sizeof(inherited), NULL, NULL)) goto failed;
    startup.StartupInfo.cb = sizeof(startup);
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = child_input;
    startup.StartupInfo.hStdOutput = child_output;
    startup.StartupInfo.hStdError = child_error;
    if (!writ_process_security(&process_sa)) goto failed;
    if (!CreateProcessW(node, command, &process_sa, &process_sa, TRUE,
        EXTENDED_STARTUPINFO_PRESENT | DETACHED_PROCESS | CREATE_SUSPENDED |
        CREATE_UNICODE_ENVIRONMENT, environment, system_root, &startup.StartupInfo, &process))
        goto failed;
    pipe->process = process.hProcess;
    if (!AssignProcessToJobObject(pipe->job, pipe->process) ||
        ResumeThread(process.hThread) == (DWORD)-1) goto failed;
    ok = TRUE;
    goto done;
failed:
    error = GetLastError();
done:
    if (process_sa.lpSecurityDescriptor) LocalFree(process_sa.lpSecurityDescriptor);
    close_handle(&process.hThread);
    close_handle(&child_input); close_handle(&child_output); close_handle(&child_error);
    if (startup.lpAttributeList) {
        if (attributes_initialized) DeleteProcThreadAttributeList(startup.lpAttributeList);
        HeapFree(GetProcessHeap(), 0, startup.lpAttributeList);
    }
    if (!ok) {
        if (!writ_policy_stop(pipe)) fputs("Writ policy child cleanup did not complete.\n", stderr);
        SetLastError(error);
    }
    return ok;
}

BOOL writ_policy_start(WRIT_POLICY_PIPE *pipe, const wchar_t *node,
    const wchar_t *bridge, const wchar_t *module)
{
    return start(pipe, node, bridge, module, FALSE);
}

BOOL writ_directory_policy_start(WRIT_POLICY_PIPE *pipe, const wchar_t *node,
    const wchar_t *bridge, const wchar_t *module)
{
    return start(pipe, node, bridge, module, TRUE);
}

/* Anonymous pipes use synchronous I/O. One worker covers both directions
   under the exchange deadline, including fragmented replies. */
typedef struct {
    const WRIT_POLICY_PIPE *pipe;
    const char *request;
    char *reply;
    DWORD request_size, capacity, reply_size;
} EXCHANGE;

static DWORD WINAPI exchange_frames(void *parameter)
{
    EXCHANGE *frame = parameter;
    DWORD total = 0;
    while (total < frame->request_size) {
        DWORD wrote;
        if (!WriteFile(frame->pipe->input, frame->request + total, frame->request_size - total, &wrote, NULL) || !wrote)
            return 0;
        total += wrote;
    }
    total = 0;
    while (total < frame->capacity) {
        DWORD got;
        if (!ReadFile(frame->pipe->output, frame->reply + total, frame->capacity - total, &got, NULL) || !got)
            return 0;
        for (DWORD i = total; i < total + got; ++i) {
            unsigned char byte = (unsigned char)frame->reply[i];
            if (byte == '\n') {
                if (i + 1 != total + got) return 0; /* Extra bytes in this read. */
                frame->reply[i] = '\0';
                frame->reply_size = i;
                return 0;
            }
            if ((byte != '\t' && byte < 32) || byte > 126) return 0;
        }
        total += got;
    }
    return 0;
}

static BOOL decimal(const char *text, ULONGLONG maximum)
{
    ULONGLONG number = 0;
    if (!*text || (*text == '0' && text[1])) return FALSE;
    for (; *text; ++text) {
        if (*text < '0' || *text > '9') return FALSE;
        DWORD digit = (DWORD)(*text - '0');
        if (number > (maximum - digit) / 10) return FALSE;
        number = number * 10 + digit;
    }
    return TRUE;
}

/* This is wire validation only. The host applies the generated Bend result;
   neither status nor a reason code is reconstructed by the binding. */
static BOOL canonical_reply(const char *response, size_t length, ULONGLONG next, ULONGLONG maximum)
{
    char copy[WRIT_POLICY_REPLY_MAX], *fields[5];
    char expected[32];
    if (!length || length >= sizeof(copy) || _ui64toa_s(next, expected, sizeof(expected), 10)) return FALSE;
    memcpy(copy, response, length + 1);
    fields[0] = copy;
    for (unsigned int i = 1; i < ARRAYSIZE(fields); ++i) {
        char *tab = strchr(fields[i - 1], '\t');
        if (!tab) return FALSE;
        *tab = 0;
        fields[i] = tab + 1;
    }
    if (strchr(fields[4], '\t') || strcmp(fields[0], "WRITFS1") ||
        strcmp(fields[1], expected) ||
        (strcmp(fields[2], "OK") && strcmp(fields[2], "DENY") && strcmp(fields[2], "ERROR")) ||
        !decimal(fields[3], maximum) || !*fields[4]) return FALSE;
    BOOL reason = TRUE, digest = strlen(fields[4]) == 64;
    for (const unsigned char *p = (const unsigned char *)fields[4]; *p; ++p) {
        if (!((*p >= 'A' && *p <= 'Z') || *p == '_')) reason = FALSE;
        if (!((*p >= '0' && *p <= '9') || (*p >= 'a' && *p <= 'f'))) digest = FALSE;
    }
    return reason || digest;
}

static BOOL output_quiet(const WRIT_POLICY_PIPE *pipe)
{
    DWORD available = 0;
    return WaitForSingleObject(pipe->process, 0) == WAIT_TIMEOUT &&
        PeekNamedPipe(pipe->output, NULL, 0, NULL, &available, NULL) && !available;
}

BOOL writ_policy_exchange(WRIT_POLICY_PIPE *pipe, const char *request,
    char *response, size_t capacity)
{
    size_t length;
    ULONGLONG limit;
    HANDLE worker = NULL;
    EXCHANGE frame = {0};
    BOOL ok = FALSE;
    if (!pipe || !pipe->lock_ready || !request || !response || capacity < 2) return FALSE;
    response[0] = '\0';
    EnterCriticalSection(&pipe->lock);
    if (pipe->failed || !pipe->process || !output_quiet(pipe)) goto done;
    length = strnlen(request, WRIT_POLICY_FRAME_MAX);
    if (!length || length >= WRIT_POLICY_FRAME_MAX || request[length - 1] != '\n') goto done;
    for (size_t i = 0; i + 1 < length; ++i)
        if ((request[i] != '\t' && (unsigned char)request[i] < 32) || (unsigned char)request[i] > 126) goto done;
    frame.pipe = pipe; frame.request = request; frame.reply = response;
    frame.request_size = (DWORD)length;
    frame.capacity = capacity < WRIT_POLICY_REPLY_MAX ? (DWORD)capacity : WRIT_POLICY_REPLY_MAX;
    worker = CreateThread(NULL, 0, exchange_frames, &frame, 0, NULL);
    if (!worker) goto done;
    if (WaitForSingleObject(worker, 15000) != WAIT_OBJECT_0) {
        CancelSynchronousIo(worker);
        TerminateJobObject(pipe->job, ERROR_TIMEOUT);
        /* A worker using this stack frame must finish before the caller returns. */
        if (WaitForSingleObject(worker, 5000) != WAIT_OBJECT_0) {
            TerminateProcess(GetCurrentProcess(), ERROR_TIMEOUT);
            ExitProcess(ERROR_TIMEOUT);
        }
        goto done;
    }
    limit = pipe->directory ? 0xffffffffffffULL : MAXDWORD;
    if (!frame.reply_size || pipe->sequence >= limit ||
        !canonical_reply(response, frame.reply_size, pipe->sequence + 1, limit) || !output_quiet(pipe)) goto done;
    ++pipe->sequence;
    ok = TRUE;
done:
    close_handle(&worker);
    if (!ok) {
        pipe->failed = TRUE;
        if (pipe->job) TerminateJobObject(pipe->job, ERROR_INVALID_DATA);
        response[0] = '\0';
    }
    LeaveCriticalSection(&pipe->lock);
    return ok;
}

BOOL writ_policy_stop(WRIT_POLICY_PIPE *pipe)
{
    BOOL ok = TRUE;
    if (pipe->job) TerminateJobObject(pipe->job, ERROR_OPERATION_ABORTED);
    if (pipe->process) {
        /* Assignment can fail while the newly owned process is suspended and
           not yet in its job. Retire that child as well as assigned children. */
        TerminateProcess(pipe->process, ERROR_OPERATION_ABORTED);
        if (WaitForSingleObject(pipe->process, 5000) != WAIT_OBJECT_0) ok = FALSE;
    }
    close_handle(&pipe->input); close_handle(&pipe->output);
    close_handle(&pipe->process); close_handle(&pipe->job);
    if (pipe->lock_ready) DeleteCriticalSection(&pipe->lock);
    ZeroMemory(pipe, sizeof(*pipe));
    return ok;
}
