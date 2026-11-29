#include "native.hpp"
#include <limits>
#include <unordered_map>
#include <utility>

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
    std::cout << files << ' ' << directories << ' ' << partial << ' ' << not_in_sync << ' '
              << links << ' ' << (complete ? 1 : 0) << '\n';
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
        else throw Error("expected an Explorer root and registration identity", ERROR_INVALID_PARAMETER);
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << std::endl;
        return 1;
    }
}
