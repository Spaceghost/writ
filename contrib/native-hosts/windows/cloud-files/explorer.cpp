#include "native.hpp"
#include <iterator>
#include <limits>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <winternl.h>

namespace writ {
namespace {
constexpr DWORD explorer_limit = 64 * 1024 * 1024;
constexpr DWORD refused = std::numeric_limits<DWORD>::max();
constexpr NTSTATUS cloud_unavailable = static_cast<NTSTATUS>(0xC000CF12L);
constexpr auto not_registered = HRESULT_FROM_WIN32(ERROR_CLOUD_FILE_NOT_UNDER_SYNC_ROOT);

struct FindHandle {
    HANDLE value;
    ~FindHandle() { if (value != INVALID_HANDLE_VALUE) FindClose(value); }
};

// The Cloud Files registration and provider status are metadata supplied by
// Windows. Read only directory attributes and never ask it to recall data.
std::string folder_provider(const fs::path& path) {
    Handle folder(CreateFileW(path.c_str(), FILE_READ_ATTRIBUTES,
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS, nullptr));
    if (folder.value == INVALID_HANDLE_VALUE) return "unknown";
    CF_SYNC_ROOT_PROVIDER_INFO info{};
    auto result = CfGetSyncRootInfoByHandle(folder, CF_SYNC_ROOT_INFO_PROVIDER, &info, sizeof(info), nullptr);
    if (result == not_registered) return "none";
    if (result != S_OK) return "unknown";
    const auto begin = std::begin(info.ProviderName), end = std::end(info.ProviderName);
    const auto stop = std::find(begin, end, L'\0');
    std::array<unsigned char, CF_MAX_PROVIDER_NAME_LENGTH * 3> utf8{};
    int bytes = 0;
    if (stop != begin && stop != end)
        bytes = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, begin, static_cast<int>(stop - begin),
            reinterpret_cast<char*>(utf8.data()), static_cast<int>(utf8.size()), nullptr, nullptr);
    return "registered " + std::to_string(static_cast<DWORD>(info.ProviderStatus)) +
        " " + (bytes > 0 ? hex(utf8.data(), static_cast<size_t>(bytes)) : "-");
}

// Read only a directory's immediate names and attributes. Never traverse a
// listed child, open a file body, or treat the result as a backup inventory.
void inspect_folder(const fs::path& root) {
    constexpr unsigned limit = 4096;
    PlaceholderVisibility visible;
    if (root.native().find_first_of(L"*?") != std::wstring::npos)
        throw Error("folder preview requires an exact path", ERROR_BAD_PATHNAME);
    if (GetDriveTypeW(root.root_path().c_str()) != DRIVE_FIXED)
        throw Error("folder preview requires a local drive", ERROR_NOT_SUPPORTED);
    std::vector<fs::path> ancestors;
    for (auto part = root; part.has_relative_path(); part = part.parent_path()) ancestors.push_back(part);
    for (auto part = ancestors.rbegin(); part != ancestors.rend(); ++part) {
        WIN32_FIND_DATAW info{};
        FindHandle found{FindFirstFileW(part->c_str(), &info)};
        check(found.value != INVALID_HANDLE_VALUE, "read folder attributes");
        auto state = CfGetPlaceholderStateFromFindData(&info);
        if (!(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) || state == CF_PLACEHOLDER_STATE_INVALID ||
            ((info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && !(state & CF_PLACEHOLDER_STATE_PLACEHOLDER)))
            throw Error("linked folder cannot be checked", ERROR_REPARSE_TAG_MISMATCH);
        if ((state & CF_PLACEHOLDER_STATE_PARTIAL) && *part == root) {
            std::cout << "WRWF1 unavailable\n" << folder_provider(root) << '\n';
            return;
        }
        if (state & CF_PLACEHOLDER_STATE_PARTIAL)
            throw Error("folder metadata is incomplete", ERROR_CLOUD_FILE_NOT_IN_SYNC);
    }
    unsigned files = 0, directories = 0, partial = 0, not_in_sync = 0, links = 0;
    bool complete = true;
    WIN32_FIND_DATAW entry{};
    FindHandle list{FindFirstFileW((root / L"*").c_str(), &entry)};
    if (list.value == INVALID_HANDLE_VALUE) {
        if (GetLastError() != ERROR_FILE_NOT_FOUND) check(false, "list folder attributes");
    } else {
        do {
            if (!wcscmp(entry.cFileName, L".") || !wcscmp(entry.cFileName, L"..")) continue;
            if (files + directories + links == limit) { complete = false; break; }
            auto state = CfGetPlaceholderStateFromFindData(&entry);
            bool placeholder = state != CF_PLACEHOLDER_STATE_INVALID && (state & CF_PLACEHOLDER_STATE_PLACEHOLDER);
            if (state == CF_PLACEHOLDER_STATE_INVALID ||
                (!placeholder && (entry.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT))) { ++links; continue; }
            if (entry.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) ++directories;
            else ++files;
            if (placeholder && (state & CF_PLACEHOLDER_STATE_PARTIAL)) ++partial;
            if (placeholder && !(state & CF_PLACEHOLDER_STATE_IN_SYNC)) ++not_in_sync;
        } while (FindNextFileW(list.value, &entry));
        if (complete && GetLastError() != ERROR_NO_MORE_FILES) check(false, "enumerate folder attributes");
    }
    std::cout << "WRWF1 " << files << ' ' << directories << ' ' << partial << ' ' << not_in_sync << ' '
              << links << ' ' << (complete ? 1 : 0) << '\n' << folder_provider(root) << '\n';
}

FILE_ATTRIBUTE_TAG_INFO file_attributes(HANDLE file) {
    FILE_ATTRIBUTE_TAG_INFO info{};
    check(GetFileInformationByHandleEx(file, FileAttributeTagInfo, &info, sizeof(info)), "read recovery attributes");
    return info;
}

void require_local_data(const FILE_ATTRIBUTE_TAG_INFO& info) {
    auto state = CfGetPlaceholderStateFromAttributeTag(info.FileAttributes, info.ReparseTag);
    if (state == CF_PLACEHOLDER_STATE_INVALID ||
        ((info.FileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) && !(state & CF_PLACEHOLDER_STATE_PLACEHOLDER)))
        throw Error("recovery path includes an unsupported link", ERROR_REPARSE_TAG_MISMATCH);
    if ((state & CF_PLACEHOLDER_STATE_PARTIAL) || (info.FileAttributes & FILE_ATTRIBUTE_OFFLINE))
        throw Error("recovery source is not fully available locally", ERROR_CLOUD_FILE_NOT_IN_SYNC);
}

// Hold ancestors open without share-delete while using paths for the file
// open and the stream check. The final object is also held without share-write.
std::vector<Handle> pin_ancestors(const fs::path& path) {
    std::vector<fs::path> names;
    for (auto part = path.parent_path(); part.has_relative_path(); part = part.parent_path()) names.push_back(part);
    std::vector<Handle> pins;
    for (auto part = names.rbegin(); part != names.rend(); ++part) {
        auto dir = open(*part, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
            OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS);
        auto info = file_attributes(dir);
        require_local_data(info);
        if (!(info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY)) throw Error("invalid recovery parent", ERROR_DIRECTORY);
        pins.push_back(std::move(dir));
    }
    return pins;
}

void require_default_stream(const fs::path& path, bool directory = false) {
    WIN32_FIND_STREAM_DATA stream{};
    FindHandle streams{FindFirstStreamW(path.c_str(), FindStreamInfoStandard, &stream, 0)};
    if (directory && streams.value == INVALID_HANDLE_VALUE && GetLastError() == ERROR_HANDLE_EOF) return;
    check(streams.value != INVALID_HANDLE_VALUE, "read recovery stream list");
    if (wcscmp(stream.cStreamName, L"::$DATA") || FindNextStreamW(streams.value, &stream))
        throw Error("recovery source has an alternate data stream", ERROR_NOT_SUPPORTED);
    if (GetLastError() != ERROR_HANDLE_EOF) check(false, "check recovery stream list");
}

void recovery_paths(const fs::path& source, const fs::path& destination) {
    wchar_t profile[MAX_PATH];
    hr(SHGetFolderPathW(nullptr, CSIDL_PROFILE, nullptr, SHGFP_TYPE_CURRENT, profile), "read recovery profile");
    if (!inside(source, canonical(profile)) || GetDriveTypeW(source.root_path().c_str()) != DRIVE_FIXED ||
        source.native().find_first_of(L"*?") != std::wstring::npos ||
        destination.native().find_first_of(L"*?") != std::wstring::npos ||
        folded(source) == folded(destination) || inside(destination, source))
        throw Error("recovery requires separate local user paths", ERROR_ACCESS_DENIED);
}

Handle recovery_output(const fs::path& destination) {
    local_user_path(destination);
    private_directory(destination, false);
    return open(destination, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
        OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS);
}

FILE_ID_INFO recovery_id(HANDLE file) {
    FILE_ID_INFO result{};
    check(GetFileInformationByHandleEx(file, FileIdInfo, &result, sizeof(result)), "read recovery identity");
    return result;
}

std::string identity_row(const FILE_ID_INFO& id) {
    return std::to_string(id.VolumeSerialNumber) + " " + hex(id.FileId.Identifier, sizeof(id.FileId.Identifier));
}

struct RecoveryFile {
    Handle input;
    FILE_ID_INFO id;
    DWORD count;
};

RecoveryFile recovery_file(const fs::path& source) {
    auto meta = open(source, FILE_READ_ATTRIBUTES, FILE_SHARE_READ, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS);
    auto info = file_attributes(meta);
    require_local_data(info);
    if (info.FileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_ENCRYPTED))
        throw Error("recovery requires a regular unencrypted file", ERROR_NOT_SUPPORTED);
    require_default_stream(source);
    auto id = recovery_id(meta);
    auto input = open(source, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING,
        FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL);
    auto reader = recovery_id(input);
    if (reader.VolumeSerialNumber != id.VolumeSerialNumber ||
        memcmp(reader.FileId.Identifier, id.FileId.Identifier, sizeof(id.FileId.Identifier)))
        throw Error("recovery source identity changed", ERROR_FILE_INVALID);
    LARGE_INTEGER length{};
    check(GetFileSizeEx(input, &length), "read recovery length");
    if (length.QuadPart < 0 || length.QuadPart > explorer_limit)
        throw Error("recovery file exceeds 64 MiB", ERROR_FILE_TOO_LARGE);
    return {std::move(input), id, static_cast<DWORD>(length.QuadPart)};
}

std::string reread_digest(HANDLE file, Bytes& bytes, DWORD count) {
    LARGE_INTEGER length{}, zero{};
    check(GetFileSizeEx(file, &length), "recheck recovery length");
    if (length.QuadPart != count) throw Error("recovery length changed", ERROR_WRITE_FAULT);
    check(SetFilePointerEx(file, zero, nullptr, FILE_BEGIN), "rewind recovery bytes");
    if (count) read_exact(file, bytes.data(), count);
    return digest(bytes.data(), count);
}

std::string copy_recovery(const RecoveryFile& source, const fs::path& target) {
    Bytes bytes(std::max<DWORD>(source.count, 1));
    auto expected = reread_digest(source.input, bytes, source.count);
    durable_file(target, bytes.data(), source.count);
    auto copy = open(target, GENERIC_READ, FILE_SHARE_READ);
    if (reread_digest(copy, bytes, source.count) != expected ||
        reread_digest(source.input, bytes, source.count) != expected)
        throw Error("recovery readback mismatch", ERROR_WRITE_FAULT);
    return expected;
}

void publish_recovery(const fs::path& destination, const std::string& observation) {
    auto pending = destination / L"pending";
    durable_file(pending, observation.data(), static_cast<DWORD>(observation.size()));
    check(MoveFileExW(pending.c_str(), (destination / L"observed").c_str(), MOVEFILE_WRITE_THROUGH), "publish recovery observation");
}

// A verified copy records native observations. It does not issue a Bend receipt.
void stage_recovery_file(const fs::path& source, const fs::path& destination) {
    PlaceholderVisibility visible;
    recovery_paths(source, destination);
    auto source_pins = pin_ancestors(source);
    auto file = recovery_file(source);
    auto destination_pins = pin_ancestors(destination);
    auto destination_pin = recovery_output(destination);
    auto expected = copy_recovery(file, destination / L"payload");
    std::string line = "WRRF1 " + identity_row(file.id) + " " + std::to_string(file.count) + " " + expected + "\n";
    publish_recovery(destination, line);
    std::cout << line;
}

constexpr size_t recovery_entries = 4096;
constexpr unsigned long long recovery_total = 1024ull * 1024 * 1024;
constexpr size_t recovery_depth = 32;

struct RecoveryDirectory {
    fs::path relative;
    Handle pin;
    std::vector<fs::path> children;
};
struct RecoveryMember {
    fs::path relative;
    RecoveryFile file;
    std::string digest;
};

std::vector<fs::path> recovery_children(const fs::path& path) {
    WIN32_FIND_DATAW data{};
    FindHandle scan{FindFirstFileW((path / L"*").c_str(), &data)};
    if (scan.value == INVALID_HANDLE_VALUE) {
        if (GetLastError() == ERROR_FILE_NOT_FOUND) return {};
        check(false, "open recovery directory");
    }
    std::vector<fs::path> children;
    do {
        if (!wcscmp(data.cFileName, L".") || !wcscmp(data.cFileName, L"..")) continue;
        if (children.size() == recovery_entries) throw Error("recovery entry limit", ERROR_NOT_SUPPORTED);
        std::wstring name(data.cFileName);
        if (name.empty() || name.back() == L'.' || name.back() == L' ')
            throw Error("recovery folder contains a Windows path alias", ERROR_INVALID_NAME);
        children.emplace_back(name);
    } while (FindNextFileW(scan.value, &data));
    if (GetLastError() != ERROR_NO_MORE_FILES) check(false, "list recovery directory");
    std::sort(children.begin(), children.end());
    return children;
}

class RecoveryTree {
    fs::path root;
    std::vector<RecoveryDirectory> directories;
    std::vector<RecoveryMember> files;
    unsigned long long total = 0;
public:
    explicit RecoveryTree(const fs::path& path) : root(path) { visit({}, 0); }

private:
    void visit(const fs::path& relative, size_t depth) {
        if (depth > recovery_depth || directories.size() + files.size() == recovery_entries)
            throw Error("recovery tree limit", ERROR_NOT_SUPPORTED);
        auto path = relative.empty() ? root : writ::canonical(root / relative);
        auto pin = open(path, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS);
        auto info = file_attributes(pin);
        require_local_data(info);
        if (!(info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY)) {
            if (relative.empty()) throw Error("recovery requires a folder", ERROR_DIRECTORY);
            auto file = recovery_file(path);
            total += file.count;
            if (total > recovery_total) throw Error("recovery folder exceeds 1 GiB", ERROR_FILE_TOO_LARGE);
            files.push_back({relative, std::move(file), {}});
            return;
        }
        require_default_stream(path, true);
        auto children = recovery_children(path);
        directories.push_back({relative, std::move(pin), children});
        for (const auto& child : children) visit(relative / child, depth + 1);
    }

public:
    void capture(const fs::path& output = {}) {
        if (!output.empty()) {
            for (const auto& directory : directories) {
                auto path = directory.relative.empty() ? output : writ::canonical(output / directory.relative);
                check(CreateDirectoryW(path.c_str(), nullptr), "stage recovery directory");
            }
        }
        for (auto& member : files) {
            if (!output.empty()) {
                member.digest = copy_recovery(member.file, writ::canonical(output / member.relative));
            } else {
                Bytes bytes(std::max<DWORD>(member.file.count, 1));
                member.digest = reread_digest(member.file.input, bytes, member.file.count);
            }
        }
    }

    void verify() const {
        for (const auto& member : files) {
            Bytes bytes(std::max<DWORD>(member.file.count, 1));
            if (reread_digest(member.file.input, bytes, member.file.count) != member.digest)
                throw Error("recovery source changed during folder staging", ERROR_WRITE_FAULT);
        }
        for (const auto& directory : directories) {
            auto path = directory.relative.empty() ? root : root / directory.relative;
            if (recovery_children(path) != directory.children)
                throw Error("recovery folder changed during staging", ERROR_WRITE_FAULT);
        }
    }

    std::string manifest(bool include_ids) const {
        std::string manifest = "WRRT1\n";
        for (const auto& directory : directories)
            manifest += "D " + (include_ids ? identity_row(recovery_id(directory.pin)) : "") +
                "\t" + directory.relative.generic_u8string() + "\n";
        for (const auto& member : files)
            manifest += "F " + (include_ids ? identity_row(member.file.id) + " " : "") +
                std::to_string(member.file.count) + " " + member.digest + "\t" + member.relative.generic_u8string() + "\n";
        return manifest;
    }
};

void stage_recovery_tree(const fs::path& source, const fs::path& destination) {
    PlaceholderVisibility visible;
    recovery_paths(source, destination);
    auto source_pins = pin_ancestors(source);
    RecoveryTree tree(source);
    auto destination_pins = pin_ancestors(destination);
    auto destination_pin = recovery_output(destination);
    tree.capture(destination / L"files");
    tree.verify();
    auto observation = tree.manifest(true);
    publish_recovery(destination, observation);
    std::cout << "WRRT1 " << digest(observation.data(), observation.size()) << '\n';
}

using RecoveryRows = std::unordered_map<std::string_view, std::string_view>;

struct SavedRecovery {
    RecoveryFile marker;
    std::string inventory;
};

SavedRecovery read_saved_recovery(const fs::path& marker_path) {
    auto marker = recovery_file(marker_path);
    constexpr DWORD marker_limit = 16 * 1024 * 1024;
    if (marker.count < 6 || marker.count > marker_limit)
        throw Error("invalid recovery inventory length", ERROR_INVALID_DATA);
    std::string saved(marker.count, '\0');
    read_exact(marker.input, saved.data(), marker.count);
    if (saved.compare(0, 6, "WRRT1\n")) throw Error("invalid recovery inventory", ERROR_INVALID_DATA);
    return {std::move(marker), std::move(saved)};
}

RecoveryRows recovery_rows(std::string_view manifest) {
    RecoveryRows rows;
    manifest.remove_prefix(6); // WRRT1 and newline
    while (!manifest.empty()) {
        auto end = manifest.find('\n');
        auto row = manifest.substr(0, end);
        auto split = row.find('\t');
        if (end == std::string_view::npos || split < 2 || split == std::string_view::npos ||
            (row[0] != 'D' && row[0] != 'F') || row[1] != ' ' || rows.size() == recovery_entries ||
            !rows.emplace(row.substr(split + 1), row.substr(0, split)).second)
            throw Error("invalid recovery inventory row", ERROR_INVALID_DATA);
        manifest.remove_prefix(end + 1);
    }
    return rows;
}

void report_recovery_changes(const char* kind, const std::string& before, const std::string& after) {
    auto previous = recovery_rows(before);
    auto current = recovery_rows(after);
    size_t added = 0, missing = 0, modified = 0;
    for (const auto& item : current) {
        auto prior = previous.find(item.first);
        if (prior == previous.end()) ++added;
        else if (prior->second != item.second) ++modified;
    }
    for (const auto& item : previous)
        if (current.find(item.first) == current.end()) ++missing;
    std::cout << "WRRC1 " << kind << ' ' << added << ' ' << missing << ' ' << modified << '\n';
}

// Observe both local trees using the same traversal as recovery staging. The
// saved marker records original identities. Copied files have their own IDs.
void compare_recovery_tree(const fs::path& source, const fs::path& destination) {
    PlaceholderVisibility visible;
    recovery_paths(source, destination);
    local_user_path(destination);
    if (inside(source, destination)) throw Error("recovery trees overlap", ERROR_ACCESS_DENIED);
    auto marker_path = destination / L"observed";
    auto destination_pins = pin_ancestors(marker_path);
    auto saved = read_saved_recovery(marker_path);
    auto source_pins = pin_ancestors(source);
    RecoveryTree original(source);
    original.capture();
    auto current = original.manifest(true);
    if (current != saved.inventory) {
        original.verify();
        report_recovery_changes("changed", saved.inventory, current);
        return;
    }
    RecoveryTree copy(destination / L"files");
    copy.capture();
    original.verify();
    copy.verify();
    auto original_contents = original.manifest(false), copy_contents = copy.manifest(false);
    if (original_contents == copy_contents) std::cout << "WRRC1 match\n";
    else report_recovery_changes("copy-changed", original_contents, copy_contents);
}

fs::path restore_relative(const std::wstring& input) {
    fs::path path(input);
    if (path.is_absolute() || path.has_root_path() || !path.has_filename())
        throw Error("invalid recovery member path", ERROR_BAD_PATHNAME);
    for (const auto& part : path) {
        const auto& name = part.native();
        if (name.empty() || name.back() == L'.' || name.back() == L' ' ||
            name.find_first_of(L"<>:\"|*?") != std::wstring::npos ||
            std::any_of(name.begin(), name.end(), [](wchar_t c) { return c < 32; }))
            throw Error("invalid recovery member path", ERROR_BAD_PATHNAME);
    }
    return path;
}

void require_saved_directory(const RecoveryRows& rows, const fs::path& relative, HANDLE handle) {
    auto info = file_attributes(handle);
    require_local_data(info);
    auto name = relative.generic_u8string();
    auto row = rows.find(name);
    if (!(info.FileAttributes & FILE_ATTRIBUTE_DIRECTORY) || row == rows.end() ||
        row->second != "D " + identity_row(recovery_id(handle)))
        throw Error("recovery destination folder identity changed", ERROR_FILE_INVALID);
}

fs::path current_restore_folder(const wchar_t* folder) {
    int id;
    if (!wcscmp(folder, L"desktop")) id = CSIDL_DESKTOPDIRECTORY;
    else if (!wcscmp(folder, L"documents")) id = CSIDL_PERSONAL;
    else if (!wcscmp(folder, L"pictures")) id = CSIDL_MYPICTURES;
    else throw Error("unknown Windows folder", ERROR_INVALID_PARAMETER);
    wchar_t path[MAX_PATH]{};
    hr(SHGetFolderPathW(nullptr, id | CSIDL_FLAG_DONT_VERIFY, nullptr, SHGFP_TYPE_CURRENT, path), "read current restore folder");
    if (!*path) throw Error("the Windows folder moved", ERROR_FILE_INVALID);
    return canonical(path);
}

// The source is a private staging file. The NTFS rename is relative to the
// pinned target directory and never replaces a concurrently created name.
void publish_restored_file(HANDLE staged, HANDLE parent, const std::wstring& name) {
    using SetInformation = NTSTATUS (NTAPI*)(HANDLE, PIO_STATUS_BLOCK, PVOID, ULONG, FILE_INFORMATION_CLASS);
    auto set_information = reinterpret_cast<SetInformation>(
        GetProcAddress(GetModuleHandleW(L"ntdll.dll"), "NtSetInformationFile"));
    if (!set_information) throw Error("directory-relative rename is unavailable", ERROR_NOT_SUPPORTED);
    constexpr auto rename_information = static_cast<FILE_INFORMATION_CLASS>(10);
    constexpr NTSTATUS name_collision = static_cast<NTSTATUS>(0xC0000035L);
    alignas(FILE_RENAME_INFO) unsigned char buffer[sizeof(FILE_RENAME_INFO) + MAX_PATH * sizeof(wchar_t)]{};
    auto info = reinterpret_cast<FILE_RENAME_INFO*>(buffer);
    info->RootDirectory = parent;
    info->FileNameLength = static_cast<DWORD>(name.size() * sizeof(wchar_t));
    memcpy(info->FileName, name.data(), info->FileNameLength);
    IO_STATUS_BLOCK io{};
    auto length = static_cast<ULONG>(offsetof(FILE_RENAME_INFO, FileName) + info->FileNameLength);
    auto status = set_information(staged, &io, info, length, rename_information);
    if (status == name_collision)
        throw Error("a file already exists at the restore location", ERROR_FILE_EXISTS);
    if (status != 0) throw Error("publish restored file", static_cast<DWORD>(status));
}

void restore_recovery_file(const fs::path& root, const fs::path& bundle, const fs::path& relative,
    const wchar_t* folder, const std::string& expected) {
    PlaceholderVisibility visible;
    recovery_paths(root, bundle);
    local_user_path(bundle);
    if (inside(root, bundle)) throw Error("recovery trees overlap", ERROR_ACCESS_DENIED);
    auto marker_path = bundle / L"observed";
    auto bundle_pins = pin_ancestors(marker_path);
    auto saved = read_saved_recovery(marker_path);
    if (digest(saved.inventory.data(), saved.inventory.size()) != expected)
        throw Error("the recovery inventory changed", ERROR_FILE_INVALID);
    auto rows = recovery_rows(saved.inventory);
    auto name = relative.generic_u8string();
    auto row = rows.find(name);
    if (row == rows.end() || row->second.substr(0, 2) != "F ")
        throw Error("the recovery file is missing from the inventory", ERROR_FILE_NOT_FOUND);
    auto source_path = writ::canonical(bundle / L"files" / relative);
    auto source_pins = pin_ancestors(source_path);
    auto source = recovery_file(source_path);
    auto target = writ::canonical(root / relative);
    auto target_pins = pin_ancestors(target);
    auto root_handle = open(root, FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE,
        OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS);
    auto parent = open(target.parent_path(), FILE_READ_ATTRIBUTES | FILE_TRAVERSE, FILE_SHARE_READ | FILE_SHARE_WRITE,
        OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL | FILE_FLAG_BACKUP_SEMANTICS);
    require_saved_directory(rows, {}, root_handle);
    require_saved_directory(rows, relative.parent_path(), parent);
    if (GetFileAttributesW(target.c_str()) != INVALID_FILE_ATTRIBUTES)
        throw Error("a file already exists at the restore location", ERROR_FILE_EXISTS);
    auto status = GetLastError();
    if (status != ERROR_FILE_NOT_FOUND) throw Error("inspect restore destination", status);
    Bytes bytes(std::max<DWORD>(source.count, 1));
    auto hash = reread_digest(source.input, bytes, source.count);
    auto suffix = " " + std::to_string(source.count) + " " + hash;
    if (row->second.size() < suffix.size() || row->second.substr(row->second.size() - suffix.size()) != suffix)
        throw Error("the saved file bytes changed", ERROR_INVALID_DATA);
    auto temp = writ::canonical(bundle / ("restore-" + nonce()));
    auto stage = open(temp, GENERIC_READ | GENERIC_WRITE | DELETE, 0, CREATE_NEW,
        FILE_ATTRIBUTE_NORMAL | FILE_FLAG_WRITE_THROUGH);
    try {
        write_exact(stage, bytes.data(), source.count);
        check(FlushFileBuffers(stage), "flush restored bytes");
        if (reread_digest(stage, bytes, source.count) != hash)
            throw Error("restore readback mismatch", ERROR_WRITE_FAULT);
        if (folded(current_restore_folder(folder)) != folded(root))
            throw Error("the Windows folder moved", ERROR_FILE_INVALID);
        require_saved_directory(rows, {}, root_handle);
        require_saved_directory(rows, relative.parent_path(), parent);
        publish_restored_file(stage, parent, target.filename().native());
    } catch (...) {
        FILE_DISPOSITION_INFO remove{TRUE};
        SetFileInformationByHandle(stage, FileDispositionInfo, &remove, sizeof(remove));
        throw;
    }
    std::cout << "WRRS1\n";
}

std::string registration_identity(const std::wstring& nonce) {
    if (nonce.size() != 32 ||
        !std::all_of(nonce.begin(), nonce.end(), [](wchar_t c) { return (c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'); }))
        throw Error("invalid Explorer registration identity", ERROR_INVALID_DATA);
    return "WritExplorer01:" + std::string(nonce.begin(), nonce.end());
}
void check_retention(const fs::path& root) {
    PlaceholderVisibility visible;
    size_t inspected = 0;
    for (const auto& entry : fs::recursive_directory_iterator(root)) {
        if (++inspected > 131072) throw Error("Explorer cleanup inventory limit", ERROR_NOT_SUPPORTED);
        DWORD attr = GetFileAttributesW(entry.path().c_str());
        check(attr != INVALID_FILE_ATTRIBUTES, "inspect Explorer path");
        if (!(attr & FILE_ATTRIBUTE_REPARSE_POINT)) continue;
        if (attr & FILE_ATTRIBUTE_DIRECTORY) throw Error("linked Explorer directory retained", ERROR_NOT_SUPPORTED);
        auto file = open(entry.path(), FILE_READ_ATTRIBUTES, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            OPEN_EXISTING, FILE_FLAG_OPEN_REPARSE_POINT);
        FILE_STANDARD_INFO standard{};
        check(GetFileInformationByHandleEx(file, FileStandardInfo, &standard, sizeof(standard)), "inspect Explorer length");
        alignas(CF_PLACEHOLDER_STANDARD_INFO) unsigned char buffer[sizeof(CF_PLACEHOLDER_STANDARD_INFO) + sizeof(DWORD)]{};
        DWORD returned = 0;
        hr(CfGetPlaceholderInfo(file, CF_PLACEHOLDER_INFO_STANDARD, buffer, sizeof(buffer), &returned), "inspect Explorer placeholder");
        auto state = reinterpret_cast<const CF_PLACEHOLDER_STANDARD_INFO*>(buffer);
        if (returned < offsetof(CF_PLACEHOLDER_STANDARD_INFO, FileIdentity) + sizeof(DWORD) ||
            state->FileIdentityLength != sizeof(DWORD))
            throw Error("unexpected Explorer identity", ERROR_INVALID_DATA);
        if (state->InSyncState != CF_IN_SYNC_STATE_IN_SYNC && state->OnDiskDataSize.QuadPart < standard.EndOfFile.QuadPart)
            throw Error("dirty partial file retained; Explorer root left registered", ERROR_CLOUD_FILE_NOT_IN_SYNC);
    }
}
void cleanup(const fs::path& root, const std::string& identity) {
    local_user_path(root, true);
    if (!fs::exists(root)) return;
    alignas(CF_SYNC_ROOT_STANDARD_INFO) unsigned char buffer[sizeof(CF_SYNC_ROOT_STANDARD_INFO) + 64]{};
    DWORD returned = 0;
    auto result = CfGetSyncRootInfoByPath(root.c_str(), CF_SYNC_ROOT_INFO_STANDARD, buffer, sizeof(buffer), &returned);
    if (result == not_registered) return;
    hr(result, "read Explorer root registration");
    auto info = reinterpret_cast<const CF_SYNC_ROOT_STANDARD_INFO*>(buffer);
    if (info->SyncRootIdentityLength != identity.size() ||
        returned < offsetof(CF_SYNC_ROOT_STANDARD_INFO, SyncRootIdentity) + identity.size() ||
        memcmp(info->SyncRootIdentity, identity.data(), identity.size()))
        throw Error("Explorer root belongs to another registration", ERROR_ACCESS_DENIED);
    check_retention(root);
    hr(CfUnregisterSyncRoot(root.c_str()), "unregister Explorer root");
}

void pipe_read(HANDLE pipe, void* destination, DWORD size) {
    auto bytes = static_cast<unsigned char*>(destination);
    while (size) {
        DWORD received = 0;
        check(ReadFile(pipe, bytes, size, &received, nullptr), "Explorer pipe read");
        if (!received) throw Error("Explorer pipe closed", ERROR_BROKEN_PIPE);
        bytes += received;
        size -= received;
    }
}
DWORD word(HANDLE pipe) {
    DWORD value = 0;
    pipe_read(pipe, &value, sizeof(value));
    return value;
}
fs::path relative_path(const std::string& ascii) {
    fs::path result;
    size_t begin = 0;
    for (;;) {
        size_t end = ascii.find('/', begin);
        auto part = ascii.substr(begin, end == std::string::npos ? end : end - begin);
        if (part.empty() || part == "." || part == ".." || part.back() == '.' || part.back() == ' ' ||
            part.find_first_of("\\:*?\"<>|") != std::string::npos ||
            !std::all_of(part.begin(), part.end(), [](unsigned char c) { return c >= 32 && c <= 126; }))
            throw Error("invalid Explorer path", ERROR_INVALID_NAME);
        result /= std::wstring(part.begin(), part.end());
        if (end == std::string::npos) return result;
        begin = end + 1;
    }
}
struct Entry {
    fs::path relative;
    DWORD size;
    std::array<unsigned char, 32> sha;
};
class Explorer {
    const fs::path root;
    const std::string identity;
    const HANDLE input = GetStdHandle(STD_INPUT_HANDLE);
    const HANDLE output = GetStdHandle(STD_OUTPUT_HANDLE);
    std::unordered_map<DWORD, Entry> entries;
    std::vector<DWORD> order;
    std::mutex pipe;
    std::atomic<bool> ready{false};
    CF_CONNECTION_KEY connection{};
    bool registered = false;
    bool connected = false;

    void send(const std::string& text) const {
        write_exact(output, text.data(), static_cast<DWORD>(text.size()));
    }
    void manifest() {
        std::array<char, 4> magic{};
        pipe_read(input, magic.data(), static_cast<DWORD>(magic.size()));
        if (std::string(magic.data(), magic.size()) != "WRO1")
            throw Error("unknown Explorer transport", ERROR_INVALID_DATA);
        const DWORD count = word(input);
        if (count > 512) throw Error("Explorer manifest limit", ERROR_INVALID_DATA);
        for (DWORD i = 0; i < count; ++i) {
            DWORD version = word(input);
            Entry item{};
            item.size = word(input);
            DWORD length = word(input);
            if (!version || item.size > explorer_limit || !length || length > 523)
                throw Error("invalid Explorer manifest record", ERROR_INVALID_DATA);
            pipe_read(input, item.sha.data(), static_cast<DWORD>(item.sha.size()));
            std::string text(length, '\0');
            pipe_read(input, text.data(), length);
            item.relative = relative_path(text);
            if ((root / item.relative).native().size() >= MAX_PATH ||
                !entries.emplace(version, std::move(item)).second)
                throw Error("Explorer path or version limit", ERROR_INVALID_DATA);
            order.push_back(version);
        }
    }
    void create_placeholders() const {
        for (DWORD version : order) {
            const auto& item = entries.at(version);
            const auto parent = root / item.relative.parent_path();
            fs::create_directories(parent);
            auto name = item.relative.filename();
            CF_PLACEHOLDER_CREATE_INFO file{};
            file.RelativeFileName = name.c_str();
            file.FsMetadata.FileSize.QuadPart = item.size;
            file.FsMetadata.BasicInfo.FileAttributes = FILE_ATTRIBUTE_READONLY;
            FILETIME now{};
            GetSystemTimeAsFileTime(&now);
            memcpy(&file.FsMetadata.BasicInfo.CreationTime, &now, sizeof(now));
            file.FsMetadata.BasicInfo.LastAccessTime = file.FsMetadata.BasicInfo.CreationTime;
            file.FsMetadata.BasicInfo.LastWriteTime = file.FsMetadata.BasicInfo.CreationTime;
            file.FsMetadata.BasicInfo.ChangeTime = file.FsMetadata.BasicInfo.CreationTime;
            file.FileIdentity = &version;
            file.FileIdentityLength = sizeof(version);
            file.Flags = CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC;
            DWORD count = 0;
            hr(CfCreatePlaceholders(parent.c_str(), &file, 1, CF_CREATE_FLAG_NONE, &count), "create Explorer placeholder");
            hr(file.Result, "Explorer placeholder result");
            if (count != 1) throw Error("Explorer placeholder count", ERROR_INVALID_DATA);
        }
    }
    Bytes read(DWORD version) {
        std::lock_guard<std::mutex> lock(pipe);
        const auto position = entries.find(version);
        if (!ready || position == entries.end()) throw Error("unknown Explorer revision", ERROR_INVALID_DATA);
        const auto& entry = position->second;
        send("READ " + std::to_string(version) + "\n");
        DWORD size = word(input);
        if (size == refused || size != entry.size) throw Error("Explorer revision unavailable", ERROR_INVALID_DATA);
        Bytes bytes(size);
        pipe_read(input, bytes.data(), size);
        if (digest(bytes.data(), size) != hex(entry.sha.data(), entry.sha.size()))
            throw Error("Explorer payload mismatch", ERROR_CRC);
        return bytes;
    }
    static void CALLBACK fetch(const CF_CALLBACK_INFO* info, const CF_CALLBACK_PARAMETERS* request) noexcept {
        auto self = static_cast<Explorer*>(info->CallbackContext);
        CF_OPERATION_INFO operation{};
        operation.StructSize = sizeof(operation);
        operation.Type = CF_OPERATION_TYPE_TRANSFER_DATA;
        operation.ConnectionKey = info->ConnectionKey;
        operation.TransferKey = info->TransferKey;
        operation.RequestKey = info->RequestKey;
        operation.CorrelationVector = info->CorrelationVector;
        CF_OPERATION_PARAMETERS params{};
        params.ParamSize = static_cast<ULONG>(offsetof(CF_OPERATION_PARAMETERS, TransferData) + sizeof(params.TransferData));
        try {
            DWORD version = 0;
            if (info->FileIdentityLength != sizeof(version)) throw Error("Explorer callback identity", ERROR_INVALID_DATA);
            memcpy(&version, info->FileIdentity, sizeof(version));
            auto bytes = self->read(version);
            params.TransferData.Buffer = bytes.data();
            params.TransferData.Length.QuadPart = static_cast<LONGLONG>(bytes.size());
            hr(CfExecute(&operation, &params), "hydrate Explorer item");
            return;
        } catch (const Error& error) {
            std::cerr << "Explorer hydration failed: " << error.what() << " (" << error.code << ")\n";
        } catch (...) {
            std::cerr << "Explorer hydration failed before transfer\n";
        }
        params.TransferData.Buffer = nullptr;
        params.TransferData.Offset = request->FetchData.RequiredFileOffset;
        params.TransferData.Length = request->FetchData.RequiredLength;
        params.TransferData.CompletionStatus = cloud_unavailable;
        CfExecute(&operation, &params);
    }
    void disconnect() {
        ready = false;
        if (connected) {
            hr(CfDisconnectSyncRoot(connection), "disconnect Explorer root");
            connected = false;
        }
    }
    void unregister_root() {
        disconnect();
        if (!registered) return;
        cleanup(root, identity);
        registered = false;
    }
public:
    Explorer(fs::path path, std::string token) : root(std::move(path)), identity(std::move(token)) {}
    void run() {
        if (GetFileType(input) != FILE_TYPE_PIPE || GetFileType(output) != FILE_TYPE_PIPE)
            throw Error("Explorer requires its private control pipes", ERROR_INVALID_HANDLE);
        manifest();
        local_user_path(root);
        private_directory(root, false);
        local_user_path(root);
        CF_SYNC_REGISTRATION registration{};
        registration.StructSize = sizeof(registration);
        registration.ProviderName = L"Writ Drive";
        registration.ProviderVersion = L"1.0";
        registration.ProviderId = {0x9be30140, 0x5c54, 0x4daa, {0x8f, 0xd1, 0x71, 0x3a, 0x8a, 0x35, 0xca, 0x76}};
        registration.SyncRootIdentity = identity.data();
        registration.SyncRootIdentityLength = static_cast<DWORD>(identity.size());
        CF_SYNC_POLICIES policies{};
        policies.StructSize = sizeof(policies);
        policies.Hydration.Primary = CF_HYDRATION_POLICY_FULL;
        policies.Population.Primary = CF_POPULATION_POLICY_ALWAYS_FULL;
        policies.InSync = CF_INSYNC_POLICY_TRACK_ALL | CF_INSYNC_POLICY_PRESERVE_INSYNC_FOR_SYNC_ENGINE;
        policies.HardLink = CF_HARDLINK_POLICY_NONE;
        hr(CfRegisterSyncRoot(root.c_str(), &registration, &policies,
            CF_REGISTER_FLAG_DISABLE_ON_DEMAND_POPULATION_ON_ROOT | CF_REGISTER_FLAG_MARK_IN_SYNC_ON_ROOT),
            "register Explorer root");
        registered = true;
        try {
            CF_CALLBACK_REGISTRATION callbacks[] = {{CF_CALLBACK_TYPE_FETCH_DATA, fetch}, CF_CALLBACK_REGISTRATION_END};
            hr(CfConnectSyncRoot(root.c_str(), callbacks, this, CF_CONNECT_FLAG_BLOCK_SELF_IMPLICIT_HYDRATION, &connection),
                "connect Explorer root");
            connected = true;
            create_placeholders();
            {
                std::lock_guard<std::mutex> lock(pipe);
                send("READY\n");
                ready = true;
            }
            for (;;) {
                Sleep(100);
                std::unique_lock<std::mutex> lock(pipe, std::try_to_lock);
                if (!lock) continue;
                DWORD available = 0;
                if (!PeekNamedPipe(input, nullptr, 0, nullptr, &available, nullptr)) {
                    DWORD error = GetLastError();
                    if (error == ERROR_BROKEN_PIPE || error == ERROR_PIPE_NOT_CONNECTED) break;
                    check(false, "inspect Explorer control pipe");
                }
                if (available) throw Error("unexpected Explorer input", ERROR_INVALID_DATA);
            }
            unregister_root();
        } catch (...) {
            try { unregister_root(); } catch (...) { /* Preserve the root if cleanup is unsafe. */ }
            throw;
        }
    }
};
}
}

int wmain(int argc, wchar_t** argv) {
    using namespace writ;
    try {
        if (argc == 3 && !wcscmp(argv[1], L"inspect-folder")) inspect_folder(canonical(argv[2]));
        else if (argc == 3) Explorer(canonical(argv[1]), registration_identity(argv[2])).run();
        else if (argc == 4 && !wcscmp(argv[1], L"cleanup")) cleanup(canonical(argv[2]), registration_identity(argv[3]));
        else if (argc == 4 && !wcscmp(argv[1], L"stage-recovery-file")) stage_recovery_file(canonical(argv[2]), canonical(argv[3]));
        else if (argc == 4 && !wcscmp(argv[1], L"stage-recovery-tree")) stage_recovery_tree(canonical(argv[2]), canonical(argv[3]));
        else if (argc == 4 && !wcscmp(argv[1], L"compare-recovery-tree")) compare_recovery_tree(canonical(argv[2]), canonical(argv[3]));
        else if (argc == 7 && !wcscmp(argv[1], L"restore-recovery-file"))
            restore_recovery_file(canonical(argv[2]), canonical(argv[3]), restore_relative(argv[4]), argv[5], fs::path(argv[6]).u8string());
        else throw Error("expected an Explorer root and registration identity", ERROR_INVALID_PARAMETER);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << std::endl;
        return 1;
    }
}
