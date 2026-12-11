#pragma once
#include "directory.hpp"
#include "s3.hpp"
#include "catalog_tree.hpp"

namespace writ_sync {
inline std::string sha256(const std::string& bytes) { return writ::digest(bytes.data(), bytes.size()); }

class RemotePages {
    S3& s3;
    Index& index;
    fs::path directory;
    writ::Handle guard;
    Statement mark;

    static fs::path cache_directory(fs::path database) {
        database.replace_extension(L".pages");
        writ::private_directory(database);
        return database;
    }
    std::string fetch(const std::string& hash) {
        Temporary stage(directory);
        auto result = s3.get_page(hash, stage.handle, max_page_bytes);
        if (result.status != 200) throw writ::Error("Cannot read S3 directory page", result.status);
        CatalogReader input(stage.handle);
        auto bytes = input.text(static_cast<size_t>(result.bytes));
        if (sha256(bytes) != hash) throw writ::Error("S3 directory page checksum mismatch", ERROR_CRC);
        stage.close();
        writ::check(MoveFileExW(stage.path.c_str(), (directory / hash).c_str(), MOVEFILE_REPLACE_EXISTING),
                    "Cache verified S3 directory page");
        return bytes;
    }
public:
    RemotePages(S3& storage, Index& db, const fs::path& reserved_database) : s3(storage), index(db),
        directory(cache_directory(reserved_database)), guard(frozen(directory)),
        mark(db.handle(), "INSERT OR IGNORE INTO live_pages VALUES (?1)") {
        if (guard.value == INVALID_HANDLE_VALUE) throw writ::Error("Directory page cache missing", ERROR_PATH_NOT_FOUND);
    }
    std::string cached(const std::string& key, size_t bound) const {
        auto file = frozen(directory / key);
        if (file.value == INVALID_HANDLE_VALUE) return {};
        CatalogReader input(file);
        return input.remaining() <= bound ? input.text(static_cast<size_t>(input.remaining())) : std::string{};
    }
    void cache(const std::string& key, const std::string& bytes) {
        writ::atomic_file(directory / key, bytes.data(), static_cast<DWORD>(bytes.size()));
        retain(key);
    }
    void retain(const std::string& key) { mark.text(1, key); mark.execute(); }
    std::string load(const std::string& hash) {
        auto bytes = cached(hash, max_page_bytes);
        if (bytes.empty() || sha256(bytes) != hash) bytes = fetch(hash);
        retain(hash);
        return bytes;
    }
    std::string save(const std::string& bytes) {
        auto hash = sha256(bytes);
        auto result = s3.create_page(hash, bytes);
        if (result.status == 412) {
            // Even a local cache hit cannot attest to a competing writer's bytes.
            fetch(hash);
        } else if (result.status == 200) {
            writ::atomic_file(directory / hash, bytes.data(), static_cast<DWORD>(bytes.size()));
        } else {
            throw writ::Error("Cannot create S3 directory page", result.status);
        }
        retain(hash);
        return hash;
    }
    // Only collect local pages. Another client may still be reading an older root.
    void prune() const {
        for (const auto& entry : fs::directory_iterator(directory)) {
            auto hash = entry.path().filename().u8string();
            if (!catalog_digest(hash)) continue;
            Statement used(index.handle(), "SELECT 1 FROM live_pages WHERE digest=?1");
            used.text(1, hash);
            if (!used.next()) writ::check(DeleteFileW(entry.path().c_str()), "Remove unused cached directory page");
        }
    }
};

} // namespace writ_sync
