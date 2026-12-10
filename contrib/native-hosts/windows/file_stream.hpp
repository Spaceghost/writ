#pragma once
#include "cloud-files/native.hpp"
#include <functional>

namespace writ {
template<class Consume>
void read_range(HANDLE file, uint64_t offset, uint64_t length, Consume consume, HANDLE event = nullptr) {
    if (offset > INT64_MAX || length > static_cast<uint64_t>(INT64_MAX) - offset)
        throw Error("Range exceeds native file offsets", ERROR_FILE_TOO_LARGE);
    if (!length) return;
    LARGE_INTEGER start;
    start.QuadPart = static_cast<LONGLONG>(offset);
    if (!event) writ::check(SetFilePointerEx(file, start, nullptr, FILE_BEGIN), "Position frozen file");
    std::array<unsigned char, 65536> block;
    while (length) {
        auto count = static_cast<DWORD>(std::min<uint64_t>(length, block.size()));
        if (event) {
            OVERLAPPED op{};
            op.hEvent = event; op.Offset = static_cast<DWORD>(offset); op.OffsetHigh = static_cast<DWORD>(offset >> 32);
            DWORD got = 0;
            if (!ReadFile(file, block.data(), count, &got, &op)) {
                if (GetLastError() != ERROR_IO_PENDING) check(false, "Read protected file");
                check(GetOverlappedResult(file, &op, &got, TRUE), "Finish protected read");
            }
            if (!got || got > count) throw Error("Short protected read", ERROR_HANDLE_EOF);
            count = got;
        } else read_exact(file, block.data(), count);
        offset += count;
        consume(block.data(), count);
        length -= count;
    }
}

inline std::string file_digest(HANDLE file, uint64_t offset, uint64_t size, HANDLE copy = INVALID_HANDLE_VALUE, HANDLE event = nullptr,
                               const std::function<void(uint64_t)>& progress = {}) {
    if (size > UINT64_MAX / 8) throw Error("File exceeds SHA-256 message length", ERROR_FILE_TOO_LARGE);
    uint64_t completed = 0;
    struct Hash {
        BCRYPT_HASH_HANDLE handle = nullptr;
        ~Hash() { if (handle) BCryptDestroyHash(handle); }
    } hash;
    if (BCryptCreateHash(BCRYPT_SHA256_ALG_HANDLE, &hash.handle, nullptr, 0, nullptr, 0, 0) < 0)
        throw writ::Error("Initialize file SHA-256", ERROR_INVALID_DATA);
    read_range(file, offset, size, [&](unsigned char* data, DWORD count) {
        if (BCryptHashData(hash.handle, data, count, 0) < 0) throw writ::Error("Hash file bytes", ERROR_INVALID_DATA);
        if (copy != INVALID_HANDLE_VALUE) writ::write_exact(copy, data, count);
        if (progress) progress(completed += count);
    }, event);
    std::array<unsigned char, 32> digest;
    if (BCryptFinishHash(hash.handle, digest.data(), static_cast<ULONG>(digest.size()), 0) < 0)
        throw writ::Error("Finish file SHA-256", ERROR_INVALID_DATA);
    return writ::hex(digest.data(), digest.size());
}
} // namespace writ
