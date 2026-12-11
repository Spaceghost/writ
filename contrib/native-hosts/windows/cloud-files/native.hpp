#pragma once
#define WIN32_LEAN_AND_MEAN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <winternl.h>
#include <winioctl.h>
#include <cfapi.h>
#include <bcrypt.h>
#include <sddl.h>
#include <shlobj.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <mutex>
#include <memory>
#include <stdexcept>
#include <string>
#include <vector>

namespace writ {
namespace fs = std::filesystem;
using Bytes = std::vector<unsigned char>;

struct Error : std::runtime_error {
    DWORD code;
    Error(const char* what, DWORD value) : std::runtime_error(what), code(value) {}
};
inline void check(bool ok, const char* what) {
    if (!ok) throw Error(what, GetLastError());
}
inline void hr(HRESULT result, const char* what) {
    if (FAILED(result)) throw Error(what, static_cast<DWORD>(result));
}
struct Handle {
    HANDLE value = INVALID_HANDLE_VALUE;
    explicit Handle(HANDLE h = INVALID_HANDLE_VALUE) : value(h) {}
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    Handle(Handle&& h) noexcept : value(h.value) { h.value = INVALID_HANDLE_VALUE; }
    ~Handle() { if (value && value != INVALID_HANDLE_VALUE) CloseHandle(value); }
    operator HANDLE() const { return value; }
};
inline Handle open(const fs::path& path, DWORD access, DWORD share, DWORD create = OPEN_EXISTING,
                   DWORD flags = FILE_ATTRIBUTE_NORMAL) {
    Handle h(CreateFileW(path.c_str(), access, share, nullptr, create, flags, nullptr));
    check(h.value != INVALID_HANDLE_VALUE, "CreateFile");
    return h;
}
class ProtectedFile {
    HANDLE protected_handle = INVALID_HANDLE_VALUE;
public:
    explicit ProtectedFile(const fs::path& path) {
        hr(CfOpenFileWithOplock(path.c_str(), CF_OPEN_FILE_FLAG_EXCLUSIVE | CF_OPEN_FILE_FLAG_WRITE_ACCESS,
            &protected_handle), "exclusive writeback oplock");
        if (!CfReferenceProtectedHandle(protected_handle)) {
            CfCloseHandle(protected_handle);
            throw Error("writeback oplock already breaking", ERROR_SHARING_VIOLATION);
        }
    }
    ~ProtectedFile() {
        // Keep the reference for the bounded local commit: pending conflicting
        // opens cannot proceed until the break is acknowledged at this release.
        CfReleaseProtectedHandle(protected_handle);
        CfCloseHandle(protected_handle);
    }
    ProtectedFile(const ProtectedFile&) = delete;
    ProtectedFile& operator=(const ProtectedFile&) = delete;
    HANDLE native() const { return CfGetWin32HandleFromProtectedHandle(protected_handle); }

};
inline void read_exact(HANDLE h, void* out, DWORD size) {
    auto bytes = static_cast<unsigned char*>(out);
    while (size) {
        DWORD got = 0;
        check(ReadFile(h, bytes, size, &got, nullptr), "ReadFile");
        if (!got || got > size) throw Error("Short file read", ERROR_HANDLE_EOF);
        bytes += got; size -= got;
    }
}
inline void write_exact(HANDLE h, const void* data, DWORD size) {
    auto bytes = static_cast<const unsigned char*>(data);
    while (size) {
        DWORD wrote = 0;
        check(WriteFile(h, bytes, size, &wrote, nullptr), "WriteFile");
        if (!wrote || wrote > size) throw Error("Short file write", ERROR_WRITE_FAULT);
        bytes += wrote; size -= wrote;
    }
}
inline std::string hex(const unsigned char* data, size_t size) {
    static constexpr char digits[] = "0123456789abcdef";
    std::string out(size * 2, '0');
    for (size_t i = 0; i < size; ++i) {
        out[2 * i] = digits[data[i] >> 4]; out[2 * i + 1] = digits[data[i] & 15];
    }
    return out;
}
inline std::string hex(const Bytes& b) { return hex(b.data(), b.size()); }
inline std::string digest(const void* data, size_t size) {
    std::array<unsigned char, 32> hash{};
    if (size > MAXDWORD || BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0,
        static_cast<PUCHAR>(const_cast<void*>(data)), static_cast<ULONG>(size),
        hash.data(), static_cast<ULONG>(hash.size())) < 0)
        throw Error("BCryptHash", ERROR_INVALID_DATA);
    return hex(hash.data(), hash.size());
}
inline std::string nonce() {
    std::array<unsigned char, 16> bytes{};
    if (BCryptGenRandom(nullptr, bytes.data(), static_cast<ULONG>(bytes.size()),
        BCRYPT_USE_SYSTEM_PREFERRED_RNG) < 0) throw Error("BCryptGenRandom", ERROR_GEN_FAILURE);
    return hex(bytes.data(), bytes.size());
}
inline Bytes read_record(HANDLE h, DWORD maximum) {
    LARGE_INTEGER size{}, zero{};
    check(GetFileSizeEx(h, &size), "GetFileSizeEx");
    if (size.QuadPart < 0 || static_cast<uint64_t>(size.QuadPart) > maximum) throw Error("Control record is too large", ERROR_FILE_TOO_LARGE);
    check(SetFilePointerEx(h, zero, nullptr, FILE_BEGIN), "seek");
    Bytes bytes(static_cast<size_t>(size.QuadPart));
    read_exact(h, bytes.data(), static_cast<DWORD>(bytes.size()));
    return bytes;
}
inline fs::path canonical(const fs::path& input) {
    auto p = fs::absolute(input).lexically_normal();
    auto s = p.native();
    if (s.size() < 4 || s[1] != L':' || s[2] != L'\\' ||
        s.find(L'"') != std::wstring::npos || s.find(L':', 2) != std::wstring::npos)
        throw Error("use a local absolute drive path", ERROR_BAD_PATHNAME);
    while (s.size() > 3 && s.back() == L'\\') s.pop_back();
    return fs::path(s);
}
inline std::wstring folded(const fs::path& p) {
    std::wstring s = p.native();
    if (!s.empty()) CharLowerBuffW(s.data(), static_cast<DWORD>(s.size()));
    return s;
}
inline bool inside(const fs::path& child, const fs::path& parent) {
    auto a = folded(child), b = folded(parent) + L"\\";
    return a.compare(0, b.size(), b) == 0;
}
class PlaceholderVisibility {
    using SetMode = CHAR (NTAPI*)(CHAR);
    SetMode set_mode;
    CHAR previous;
public:
    PlaceholderVisibility() {
        // Windows disguises cloud reparse points from ordinary processes.
        // Metadata checks, including the separate inspect CLI, must opt in.
        // This is the documented ntifs ABI, exported by the already-loaded NTDLL.
        set_mode = reinterpret_cast<SetMode>(GetProcAddress(GetModuleHandleW(L"ntdll.dll"),
            "RtlSetThreadPlaceholderCompatibilityMode"));
        if (!set_mode) throw Error("placeholder visibility API required", ERROR_NOT_SUPPORTED);
        previous = set_mode(2); // PHCM_EXPOSE_PLACEHOLDERS
        if (previous < 0) throw Error("expose placeholder metadata", ERROR_NOT_SUPPORTED);
    }
    ~PlaceholderVisibility() { set_mode(previous); }
    PlaceholderVisibility(const PlaceholderVisibility&) = delete;
    PlaceholderVisibility& operator=(const PlaceholderVisibility&) = delete;
};
inline fs::path known_folder(REFKNOWNFOLDERID folder) {
    PWSTR raw = nullptr;
    hr(SHGetKnownFolderPath(folder, 0, nullptr, &raw), "Known user folder");
    std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> path(raw, CoTaskMemFree);
    return fs::path(path.get());
}
inline void local_user_path(const fs::path& p, bool owned_sync_root = false) {
    PlaceholderVisibility visible;
    wchar_t filesystem[MAX_PATH];
    std::wstring volume(std::max<size_t>(MAX_PATH, p.native().size() + 2), 0);
    if (!inside(p, writ::canonical(known_folder(FOLDERID_Profile)))) throw Error("demo paths must be beneath this user's profile", ERROR_ACCESS_DENIED);
    check(GetVolumePathNameW(p.c_str(), volume.data(), static_cast<DWORD>(volume.size())), "volume path");
    check(GetVolumeInformationW(volume.c_str(), nullptr, 0, nullptr, nullptr, nullptr, filesystem, MAX_PATH), "volume");
    if (_wcsicmp(filesystem, L"NTFS") || GetDriveTypeW(volume.c_str()) != DRIVE_FIXED)
        throw Error("local NTFS required", ERROR_NOT_SUPPORTED);
    for (auto part = p; part.has_relative_path(); part = part.parent_path()) {
        DWORD attr = GetFileAttributesW(part.c_str());
        if (attr != INVALID_FILE_ATTRIBUTES && (attr & FILE_ATTRIBUTE_REPARSE_POINT) &&
            !(owned_sync_root && part == p))
            throw Error("reparse point in demo path", ERROR_REPARSE_TAG_MISMATCH);
    }
}
inline void private_directory(const fs::path& p) {
    if (fs::exists(p)) {
        auto attr = GetFileAttributesW(p.c_str());
        if (!(attr & FILE_ATTRIBUTE_DIRECTORY) || (attr & FILE_ATTRIBUTE_REPARSE_POINT))
            throw Error("unsafe directory", ERROR_ACCESS_DENIED);
        return;
    }
    Handle token;
    check(OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token.value), "token");
    std::array<unsigned char, 512> user{}; DWORD needed = 0;
    check(GetTokenInformation(token, TokenUser, user.data(), static_cast<DWORD>(user.size()), &needed), "user SID");
    LPWSTR sid = nullptr;
    check(ConvertSidToStringSidW(reinterpret_cast<TOKEN_USER*>(user.data())->User.Sid, &sid), "SID string");
    std::wstring acl = L"D:P(A;OICI;FA;;;SY)(A;OICI;FA;;;" + std::wstring(sid) + L")";
    LocalFree(sid);
    PSECURITY_DESCRIPTOR sd = nullptr;
    check(ConvertStringSecurityDescriptorToSecurityDescriptorW(acl.c_str(), SDDL_REVISION_1, &sd, nullptr), "ACL");
    SECURITY_ATTRIBUTES sa{sizeof(sa), sd, FALSE};
    BOOL ok = CreateDirectoryW(p.c_str(), &sa); DWORD error = GetLastError();
    LocalFree(sd);
    if (!ok) throw Error("CreateDirectory", error);
}
inline void durable_file(const fs::path& p, const void* bytes, DWORD size) {
    auto h = open(p, GENERIC_WRITE, 0, CREATE_NEW, FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH);
    write_exact(h, bytes, size);
    check(FlushFileBuffers(h), "FlushFileBuffers");
}
template<class Write>
void publish_file(const fs::path& target, DWORD flags, Write contents) {
    auto path = target.parent_path() / ("tmp-" + nonce());
    auto created = open(path, GENERIC_WRITE, 0, CREATE_NEW, FILE_FLAG_WRITE_THROUGH);
    try {
        {
            Handle file(std::move(created));
            contents(file);
            check(FlushFileBuffers(file), "Flush staged file");
        }
        check(MoveFileExW(path.c_str(), target.c_str(), flags | MOVEFILE_WRITE_THROUGH), "Publish staged file");
    } catch (...) {
        DeleteFileW(path.c_str());
        throw;
    }
}
inline void atomic_file(const fs::path& target, const void* bytes, DWORD size) {
    publish_file(target, MOVEFILE_REPLACE_EXISTING, [&](HANDLE file) { write_exact(file, bytes, size); });
}

} // namespace writ
