#pragma once
#include "connection.hpp"
#include "catalog.hpp"
extern "C" {
#include "../policy_pipe.h"
}

namespace writ_sync {
struct Reply { bool ok; uint64_t value; std::string detail; };
class Monitor {
    WRIT_POLICY_PIPE pipe{};
public:
    Monitor(const fs::path& package, const wchar_t* module = L"directory-sync.mjs") {
        writ::check(writ_directory_policy_start(&pipe, (package / L"node.exe").c_str(),
            (package / L"node-policy.mjs").c_str(), (package / module).c_str()), "Start directory Bend monitor");
    }
    ~Monitor() { writ_policy_stop(&pipe); }
    Monitor(const Monitor&) = delete;
    Monitor& operator=(const Monitor&) = delete;
    Reply call(const char* op, DWORD a = 0, DWORD b = 0, uint64_t size = 0, const std::string& body = "-") {
        std::string request = "WRITFS1\t" + std::string(op) + "\t" + std::to_string(a) + "\t" +
            std::to_string(b) + "\t" + std::to_string(static_cast<DWORD>(size)) + "\t" + std::to_string(size >> 32) + "\t" + body + "\n";
        char response[WRIT_POLICY_REPLY_MAX];
        writ::check(writ_policy_exchange(&pipe, request.c_str(), response, sizeof(response)), "Directory Bend transport stopped");
        std::string text(response); size_t p = text.find('\t'); p = text.find('\t', p + 1);
        size_t q = text.find('\t', p + 1), r = text.find('\t', q + 1);
        return {text.substr(p + 1, q - p - 1) == "OK",
            std::stoull(text.substr(q + 1, r - q - 1)), text.substr(r + 1)};
    }
    Reply require(const char* op, DWORD a = 0, DWORD b = 0, uint64_t size = 0, const std::string& body = "-") {
        auto result = call(op, a, b, size, body);
        if (!result.ok) throw writ::Error(("Bend: " + result.detail).c_str(), ERROR_INVALID_DATA);
        return result;
    }
    Reply snapshot(const char* op, const Snapshot& value) { return require(op, value.kind, value.version, value.size, value.hash); }

};

struct Temporary {
    fs::path path;
    writ::Handle handle;
    explicit Temporary(const fs::path& directory) : path(directory / ("stage-" + writ::nonce())),
        handle(writ::open(path, GENERIC_READ | GENERIC_WRITE | DELETE, 0, CREATE_NEW, FILE_FLAG_WRITE_THROUGH)) {}
    ~Temporary() {
        // Only this object's generated file is removed. Once renamed for an
        // admitted apply, its original pathname no longer exists.
        close();
        DeleteFileW(path.c_str());
    }
    void close() { if (handle.value != INVALID_HANDLE_VALUE) { CloseHandle(handle.value); handle.value = INVALID_HANDLE_VALUE; } }
};
inline fs::path relative_path(const std::string& name) {
    auto value = utf16(name);
    if (value.empty() || value.size() > windows_path_units || value.front() == L'/' || value.back() == L'/')
        throw writ::Error("Unsupported Windows path length", ERROR_BAD_PATHNAME);
    size_t start = 0;
    for (;;) {
        auto end = value.find(L'/', start); auto part = value.substr(start, end == std::wstring::npos ? end : end - start);
        // NTFS permits 255 UTF-16 units per component.
        if (part.empty() || part.size() > 255 || part.back() == L'.' || part.back() == L' ')
            throw writ::Error("Ambiguous Windows filename", ERROR_BAD_PATHNAME);
        for (wchar_t c : part) if (c < 32 || wcschr(L"\\:*?\"<>|", c)) throw writ::Error("Unsupported Windows filename", ERROR_BAD_PATHNAME);
        auto stem = part.substr(0, part.find(L'.')); CharUpperBuffW(stem.data(), static_cast<DWORD>(stem.size()));
        if (stem == L"CON" || stem == L"PRN" || stem == L"AUX" || stem == L"NUL" || stem == L"CONIN$" || stem == L"CONOUT$" ||
            (stem.size() == 4 && (stem.substr(0, 3) == L"COM" || stem.substr(0, 3) == L"LPT") &&
              ((stem[3] >= L'0' && stem[3] <= L'9') || stem[3] == L'\u00b9' || stem[3] == L'\u00b2' || stem[3] == L'\u00b3')))
            throw writ::Error("Reserved Windows filename", ERROR_BAD_PATHNAME);
        if (end == std::wstring::npos) break;
        start = end + 1;
    }
    std::replace(value.begin(), value.end(), L'/', L'\\'); return fs::path(value);
}
inline std::string namespace_key(const fs::path& path) {
    if (path.empty()) return "-";
    std::string key;
    for (const auto& component : path) {
        auto value = component.native();
        int length = LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_UPPERCASE, value.data(), static_cast<int>(value.size()), nullptr, 0, nullptr, nullptr, 0);
        writ::check(length > 0, "Windows namespace folding");
        std::wstring folded(static_cast<size_t>(length), 0);
        writ::check(LCMapStringEx(LOCALE_NAME_INVARIANT, LCMAP_UPPERCASE, value.data(), static_cast<int>(value.size()), folded.data(), length, nullptr, nullptr, 0) == length, "Windows namespace folding");
        if (!key.empty()) key += '/';
        key += writ::hex(reinterpret_cast<const unsigned char*>(folded.data()), folded.size() * sizeof(wchar_t));
    }
    return key;
}
enum class Publication { independent, checkpoint };

class Namespace {
    Monitor monitor;
    NameIndex rows;
public:
    Namespace(const fs::path& package, Index& index) : monitor(package, L"directory-namespace.mjs"), rows(index) {}
    Publication record(const char* command, const std::string& path, const Snapshot& value) {
        auto key = namespace_key(relative_path(path));
        const auto slash = key.rfind('/');
        auto parent = slash == std::string::npos ? "-" : key.substr(0, slash);
        auto leaf = slash == std::string::npos ? key : key.substr(slash + 1);
        if (monitor.require(command, value.kind, value.version, value.size, key + ":" + value.hash).detail != "LOOKUP")
            throw std::runtime_error("Unexpected Bend namespace lookup");
        auto facts = rows.lookup(key, parent);
        auto decision = monitor.require("FACTS", facts.kind, facts.revision,
            (uint64_t{facts.parent_kind} << 32) | facts.has_live_child, parent + ":" + leaf);
        if (decision.detail == "NAMESPACE_CHECKED") return Publication::independent;
        if (decision.detail == "CHECKPOINT_REQUIRED") return Publication::checkpoint;
        if (decision.detail != "STORE_LIVE" && decision.detail != "STORE_DELETED")
            throw std::runtime_error("Unexpected Bend namespace effect");
        rows.put(key, parent, value, decision.detail == "STORE_LIVE");
        return Publication::independent;
    }
    uint64_t seal() { return monitor.require("END").value; }
    uint64_t validate_rows(const Catalog& catalog) {
        uint64_t count = 0;
        catalog.each([&](const std::string& path, const Snapshot& value) {
            record("ENTRY", path, value);
            ++count;
        }, PathOrder::parents_first);
        if (seal() != count) throw std::runtime_error("Bend catalog count mismatch");
        return count;
    }
    uint64_t validate(const Catalog& catalog) {
        uint64_t count = 0;
        catalog.index.transaction([&] { count = validate_rows(catalog); });
        return count;
    }
};

// Reserve a random scratch name once in the bound state directory. After a
// crash only that reservation's database and journal may be discarded.
class IndexFiles {
    writ::Handle owner;
public:
    const fs::path file;
private:
    fs::path journal;
    static writ::Handle claim(const fs::path& state) {
        auto path = state / L"scan-index.owner";
        if (!fs::exists(path)) {
            auto record = "WRITIDX1" + writ::nonce();
            writ::publish_file(path, 0, [&](HANDLE out) { writ::write_exact(out, record.data(), static_cast<DWORD>(record.size())); });
        }
        return writ::open(path, GENERIC_READ, 0, OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT);
    }
    static fs::path reserved_file(const fs::path& state, HANDLE owner) {
        auto bytes = writ::read_record(owner, 40);
        std::string record(bytes.begin(), bytes.end());
        if (record.size() != 40 || record.compare(0, 8, "WRITIDX1") || record.find_first_not_of("0123456789abcdef", 8) != std::string::npos)
            throw writ::Error("Invalid directory index reservation", ERROR_INVALID_DATA);
        return state / ("scan-" + record.substr(8) + ".sqlite");
    }
    static void discard(const fs::path& path) {
        if (!DeleteFileW(path.c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND)
            writ::check(false, "Remove previous directory index");
    }
public:
    explicit IndexFiles(const fs::path& state) : owner(claim(state)), file(reserved_file(state, owner)),
        journal(file.native() + L"-journal") {
        discard(journal); discard(file);
    }
    ~IndexFiles() { DeleteFileW(journal.c_str()); DeleteFileW(file.c_str()); }
};
inline Snapshot inspect(HANDLE handle) {
    FILE_ATTRIBUTE_TAG_INFO attributes{}; FILE_STANDARD_INFO info{};
    writ::check(GetFileInformationByHandleEx(handle, FileAttributeTagInfo, &attributes, sizeof(attributes)), "Directory file attributes");
    writ::check(GetFileInformationByHandleEx(handle, FileStandardInfo, &info, sizeof(info)), "Directory file metadata");
    if (attributes.FileAttributes & (FILE_ATTRIBUTE_REPARSE_POINT | FILE_ATTRIBUTE_DEVICE | FILE_ATTRIBUTE_OFFLINE))
        throw writ::Error("Reparse points and offline files are not supported in this sync folder", ERROR_NOT_SUPPORTED);
    if ((!info.Directory && info.NumberOfLinks != 1) || info.DeletePending || info.EndOfFile.QuadPart < 0)
        throw writ::Error("Unsupported file type, links, or pending deletion", ERROR_NOT_SUPPORTED);
    return {info.Directory ? 2u : 1u, 0, info.Directory ? 0u : static_cast<uint64_t>(info.EndOfFile.QuadPart), empty_hash()};
}
inline void exact_path(HANDLE handle, const fs::path& expected) {
    std::wstring actual(MAX_PATH, 0);
    for (;;) {
        DWORD length = GetFinalPathNameByHandleW(handle, actual.data(), static_cast<DWORD>(actual.size()),
                                                FILE_NAME_NORMALIZED | VOLUME_NAME_DOS);
        writ::check(length != 0, "Retained file pathname");
        if (length < actual.size()) { actual.resize(length); break; }
        actual.resize(length); // Required size includes the terminator.
    }
    if (actual.rfind(L"\\\\?\\", 0) == 0) actual.erase(0, 4);
    auto wanted = expected.native();
    if (CompareStringOrdinal(actual.c_str(), static_cast<int>(actual.size()), wanted.c_str(), static_cast<int>(wanted.size()), TRUE) != CSTR_EQUAL)
        throw writ::Error("Filename alias or renamed object is not an exact sync path", ERROR_BAD_PATHNAME);
}
// Holding each ancestor without WRITE/DELETE sharing excludes replacement or
// reparse-point mutation while opening/applying a descendant. Child I/O remains
// possible; each target is separately frozen and verified through Bend.
class Parents {
    std::vector<writ::Handle> handles;
public:
    explicit Parents(const fs::path& directory, bool allow_missing = false) {
        fs::path path = directory.root_path();
        for (const auto& part : directory.relative_path()) {
            path /= part;
            HANDLE handle = CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
            if (allow_missing && handle == INVALID_HANDLE_VALUE &&
                (GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND)) break;
            writ::check(handle != INVALID_HANDLE_VALUE, "Retain directory ancestor");
            handles.emplace_back(handle);
            if (inspect(handles.back()).kind != 2) throw writ::Error("Directory ancestor required", ERROR_DIRECTORY);
            exact_path(handles.back(), path);
        }
    }
};
inline writ::Handle frozen(const fs::path& path, bool deleting = false) {
    HANDLE file = CreateFileW(path.c_str(), GENERIC_READ | (deleting ? DELETE : 0), FILE_SHARE_READ,
        nullptr, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
    if (file == INVALID_HANDLE_VALUE && (GetLastError() == ERROR_FILE_NOT_FOUND || GetLastError() == ERROR_PATH_NOT_FOUND)) return writ::Handle{};
    writ::check(file != INVALID_HANDLE_VALUE, "Freeze local object (close any writer and retry)");
    writ::Handle result(file); inspect(result); exact_path(result, path); return result;
}
inline void move_retained(HANDLE handle, const fs::path& destination) {
    auto name = destination.native();
    // The Win32 wrapper accepts a DOS absolute path and requires its string
    // terminator even though FileNameLength excludes it. Without spare zeroed
    // storage, heap contents can produce intermittent ERROR_INVALID_NAME.
    size_t bytes = offsetof(FILE_RENAME_INFO, FileName) + (name.size() + 1) * sizeof(wchar_t);
    std::vector<unsigned char> storage(bytes); auto rename = reinterpret_cast<FILE_RENAME_INFO*>(storage.data());
    rename->ReplaceIfExists = FALSE; rename->RootDirectory = nullptr;
    rename->FileNameLength = static_cast<DWORD>(name.size() * sizeof(wchar_t)); memcpy(rename->FileName, name.data(), rename->FileNameLength);
    writ::check(SetFileInformationByHandle(handle, FileRenameInfo, rename, static_cast<DWORD>(bytes)), "Move retained object to recovery");
}
inline void write_catalog(const fs::path& path, const Catalog& catalog) {
    writ::publish_file(path, MOVEFILE_REPLACE_EXISTING, [&](HANDLE file) { encode(file, catalog); });
}

// ADOPT observes identical bytes on both sides. A scan can checkpoint these
// observations together. Native file effects still checkpoint individually.
inline void persist_adoptions(const fs::path& path, Catalog& baseline, const Catalog& adopted) {
    if (adopted.empty()) return;
    baseline.index.transaction([&] {
        baseline.overlay(adopted);
        write_catalog(path, baseline);
    });
}
inline void read_catalog(const fs::path& path, Catalog& target) {
    auto handle = frozen(path);
    if (handle.value == INVALID_HANDLE_VALUE) return;
    if (inspect(handle).kind != 1) throw writ::Error("Baseline must be a file", ERROR_INVALID_DATA);
    decode(handle, target);
}
} // namespace writ_sync
