#pragma once
#include "page_store.hpp"

namespace writ_sync {
// Sequential edits can replace the same branch many times. Spill intermediate
// pages to SQLite and upload only pages reachable from the finished checkpoint.
class CheckpointPages {
    Index& db;
    RemotePages& remote;
    std::optional<std::string> pending(const std::string& hash) const {
        Statement row(db.handle(), "SELECT bytes FROM staged_pages WHERE digest=?1");
        row.text(1, hash);
        if (row.next()) return row.bytes(0);
        return {};
    }
    void discard(const std::string& hash) {
        Statement erase(db.handle(), "DELETE FROM staged_pages WHERE digest=?1");
        erase.text(1, hash); erase.execute();
    }
    void upload(const std::string& hash) {
        auto bytes = pending(hash);
        if (!bytes) return;
        auto page = decode_page(*bytes);
        if (page.level) for (const auto& slot : page.slots) upload(slot.data);
        remote.save(*bytes);
        discard(hash);
    }
public:
    CheckpointPages(Index& index, RemotePages& pages) : db(index), remote(pages) {
        db.exec("CREATE TABLE IF NOT EXISTS staged_pages(digest TEXT PRIMARY KEY, bytes BLOB) WITHOUT ROWID; DELETE FROM staged_pages");
    }
    std::string load(const std::string& hash) {
        if (auto bytes = pending(hash)) return std::move(*bytes);
        return remote.load(hash);
    }
    std::string save(const std::string& bytes) {
        auto hash = sha256(bytes);
        Statement insert(db.handle(), "INSERT OR IGNORE INTO staged_pages VALUES (?1,?2)");
        insert.text(1, hash); insert.blob(2, bytes); insert.execute();
        return hash;
    }
    std::string pack(std::string root, const Catalog& view, const Catalog& changes) {
        if (changes.empty()) return root;
        if (root.empty()) return CatalogTree<RemotePages>(remote).build(view);
        CatalogTree<CheckpointPages> tree(*this);
        changes.each([&](const std::string& name, const Snapshot& value) {
            std::vector<std::string> replaced;
            root = tree.replace(root, name, value, replaced);
            for (const auto& hash : replaced) discard(hash);
        });
        upload(root);
        return root;
    }
};
} // namespace writ_sync
