#pragma once
#include "directory.hpp"
#include "s3.hpp"
#include "catalog_tree.hpp"

namespace writ_sync {
class RemotePages {
    S3& s3;
    Index& index;
    fs::path directory;
    writ::Handle guard;
    Statement mark, unmark;

    static fs::path cache_directory(fs::path database) {
        database.replace_extension(L".pages");
        writ::private_directory(database);
        return database;
    }
    static std::string digest(const std::string& bytes) { return writ::digest(bytes.data(), bytes.size()); }
    std::string fetch(const std::string& hash) {
        Temporary stage(directory);
        auto result = s3.get_page(hash, stage.handle, max_page_bytes);
        if (result.status != 200) throw writ::Error("Cannot read S3 directory page", result.status);
        CatalogReader input(stage.handle);
        auto bytes = input.text(static_cast<size_t>(result.bytes));
        if (digest(bytes) != hash) throw writ::Error("S3 directory page checksum mismatch", ERROR_CRC);
        stage.close();
        writ::check(MoveFileExW(stage.path.c_str(), (directory / hash).c_str(), MOVEFILE_REPLACE_EXISTING),
                    "Cache verified S3 directory page");
        return bytes;
    }
    void keep(const std::string& hash) { mark.text(1, hash); mark.execute(); }
public:
    RemotePages(S3& storage, Index& db, const fs::path& reserved_database) : s3(storage), index(db),
        directory(cache_directory(reserved_database)), guard(frozen(directory)),
        mark(db.handle(), "INSERT OR IGNORE INTO live_pages VALUES (?1)"),
        unmark(db.handle(), "DELETE FROM live_pages WHERE digest=?1") {
        if (guard.value == INVALID_HANDLE_VALUE) throw writ::Error("Directory page cache missing", ERROR_PATH_NOT_FOUND);
    }
    std::string load(const std::string& hash) {
        std::string bytes;
        {
            auto file = frozen(directory / hash);
            if (file.value != INVALID_HANDLE_VALUE) {
                CatalogReader input(file);
                if (input.remaining() <= max_page_bytes) bytes = input.text(static_cast<size_t>(input.remaining()));
            }
        }
        if (bytes.empty() || digest(bytes) != hash) bytes = fetch(hash);
        keep(hash);
        return bytes;
    }
    std::string save(const std::string& bytes) {
        auto hash = digest(bytes);
        auto result = s3.create_page(hash, bytes);
        if (result.status == 412) {
            // Even a local cache hit cannot attest to a competing writer's bytes.
            fetch(hash);
        } else if (result.status == 200) {
            writ::atomic_file(directory / hash, bytes.data(), static_cast<DWORD>(bytes.size()));
        } else {
            throw writ::Error("Cannot create S3 directory page", result.status);
        }
        keep(hash);
        return hash;
    }
    void retire(const std::string& hash) {
        unmark.text(1, hash);
        unmark.execute();
        if (!DeleteFileW((directory / hash).c_str()) && GetLastError() != ERROR_FILE_NOT_FOUND)
            writ::check(false, "Remove replaced directory page from cache");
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

struct CatalogHead { std::string etag, root; };

class RemoteCatalog {
    S3& s3;
    fs::path state;
    RemotePages pages;
    CatalogTree<RemotePages> tree;
public:
    RemoteCatalog(S3& storage, Index& index, const fs::path& reserved_database) : s3(storage),
        state(reserved_database.parent_path()), pages(storage, index, reserved_database), tree(pages) {}
    CatalogHead read(Catalog& catalog) {
        Temporary manifest(state);
        auto response = s3.get_manifest(manifest.handle);
        if (response.status != 200 && response.status != 404) throw writ::Error("Cannot read S3 manifest", response.status);
        CatalogHead head{response.etag, {}};
        catalog.index.transaction([&] {
            catalog.clear();
            catalog.index.exec("DELETE FROM live_pages");
            if (response.status == 404) { head = {}; return; }
            CatalogReader input(manifest.handle);
            if (input.text(8) == "WRITDIR4") {
                head.root = input.text(64);
                if (input.remaining() || !catalog_digest(head.root)) throw writ::Error("Invalid directory root", ERROR_INVALID_DATA);
                tree.read(head.root, catalog);
            } else {
                read_records(manifest.handle, catalog);
            }
        });
        return head;
    }
    // The caller has obtained Bend's CHECK for this change. The head PUT is
    // the sole publication point, including a legacy directory's first edit.
    CatalogHead publish(Catalog& catalog, const CatalogHead& before, const std::string& name, const Snapshot& snapshot) {
        CatalogHead after;
        update_catalog(catalog, name, snapshot, [&](const Catalog& candidate) {
            std::vector<std::string> replaced;
            after.root = before.root.empty() ? tree.build(candidate) : tree.replace(before.root, name, snapshot, replaced);
            auto result = s3.put_root(after.root, before.etag);
            if (result.status != 200) throw writ::Error("Remote changed or S3 directory publication failed", result.status);
            after.etag = std::move(result.etag);
            for (const auto& hash : replaced) pages.retire(hash);
        });
        return after;
    }
    void prune() const { pages.prune(); }
};
} // namespace writ_sync
