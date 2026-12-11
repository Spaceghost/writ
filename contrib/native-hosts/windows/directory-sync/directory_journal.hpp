#pragma once
#include "page_store.hpp"

namespace writ_sync {
inline const char* journal_alphabet() { return "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"; }
inline std::string compact_hex(const std::string& hex) {
    // SHA-256 occupies 43 unpadded base64url characters. A generation and
    // revision slot together fit the same S3 key allowance as a file object.
    uint32_t bits = 0;
    unsigned available = 0;
    std::string result;
    for (char c : hex) {
        bits = (bits << 4) | static_cast<unsigned>(c <= '9' ? c - '0' : c - 'a' + 10);
        available += 4;
        if (available >= 6) {
            available -= 6;
            result += journal_alphabet()[(bits >> available) & 63];
        }
    }
    if (available) result += journal_alphabet()[(bits << (6 - available)) & 63];
    return result;
}
inline std::string snapshot_wire(const Snapshot& value) {
    std::string bytes;
    append_snapshot(bytes, value, true);
    return bytes;
}
inline std::string edit_slot(const std::string& name, uint32_t revision) {
    auto address = namespace_key(relative_path(name));
    append_word(address, revision);
    return compact_hex(sha256(address));
}
struct DirectoryEdit {
    std::string name, previous;
    Snapshot value;
    std::string encode(const std::string& key) const {
        std::string bytes = "WRITADD1";
        append_word(bytes, static_cast<uint32_t>(name.size()));
        bytes += name;
        bytes += previous;
        append_snapshot(bytes, value, true);
        return bytes + sha256(key + bytes);
    }
};
constexpr size_t max_edit_bytes = 8 + 4 + max_encoded_path + 64 + snapshot_bytes + 64;
inline DirectoryEdit decode_edit(const std::string& bytes, const std::string& key) {
    if (bytes.size() < 64 || bytes.compare(bytes.size()-64, 64, sha256(key + bytes.substr(0, bytes.size()-64))))
        throw writ::Error("Directory revision checksum mismatch", ERROR_CRC);
    PageReader input(std::string_view(bytes).substr(0, bytes.size()-64));
    if (input.take(8) != "WRITADD1") throw writ::Error("Unknown directory revision", ERROR_INVALID_DATA);
    auto length = input.word();
    if (!length || length > max_encoded_path) throw writ::Error("Invalid directory revision path", ERROR_BAD_PATHNAME);
    DirectoryEdit edit{input.text(length), input.text(64), read_snapshot(input, true)};
    if (!input.empty() || !catalog_digest(edit.previous) || !catalog_digest(edit.value.hash) ||
        key.substr(key.rfind('/') + 1) != edit_slot(edit.name, edit.value.version))
        throw writ::Error("Directory revision does not match its slot", ERROR_INVALID_DATA);
    return edit;
}

struct CatalogHead {
    std::string etag, root, epoch;
    bool sealed = false;
    uint64_t edits = 0, base_entries = 0;
    std::string wire() const { return std::string("WRITDIR5") + (sealed ? 'S' : 'O') + epoch + root; }
    std::string prefix() const { return "edits/" + epoch + "/"; }
    bool needs_checkpoint() const { return edits >= std::max<uint64_t>(catalog_fanout, base_entries / catalog_fanout); }
};

// A paginated list can see a new child after passing its parent's slot.
// The same unresolved revision on a second full listing is a stable error.
struct IncompleteRevision : writ::Error {
    std::string slot;
    IncompleteRevision(const writ::Error& cause, const std::string& name, uint32_t revision) :
        writ::Error(cause.what(), cause.code), slot(edit_slot(name, revision)) {}
};

class DirectoryJournal {
    S3& s3;
    RemotePages& cache;
    fs::path state;
    static std::string cache_key(const std::string& key, const std::string& etag) { return sha256("cached revision " + key + etag); }
    DirectoryEdit fetch(const std::string& prefix, const ListedEdit& item) {
        auto key = prefix + item.key;
        auto local = cache_key(key, item.etag);
        auto bytes = cache.cached(local, max_edit_bytes);
        if (!bytes.empty()) {
            try {
                auto edit = decode_edit(bytes, key);
                cache.retain(local);
                return edit;
            } catch (const writ::Error& error) {
                if (error.code != ERROR_CRC && error.code != ERROR_INVALID_DATA) throw;
            }
        }
        Temporary stage(state);
        auto response = s3.get_edit(key, stage.handle, max_edit_bytes);
        if (response.status != 200) throw writ::Error("Listed S3 revision is unavailable", response.status);
        if (response.etag != item.etag) throw writ::Error("Listed S3 revision changed", ERROR_CRC);
        CatalogReader input(stage.handle);
        bytes = input.text(static_cast<size_t>(input.remaining()));
        auto edit = decode_edit(bytes, key);
        cache.cache(local, bytes);
        return edit;
    }
public:
    DirectoryJournal(S3& storage, RemotePages& pages, const fs::path& directory) : s3(storage), cache(pages), state(directory) {}
    void append(const CatalogHead& head, const DirectoryEdit& edit) {
        auto key = head.prefix() + edit_slot(edit.name, edit.value.version);
        auto bytes = edit.encode(key);
        auto response = s3.create_edit(key, bytes);
        if (response.status != 200) throw writ::Error("S3 directory revision already claimed or unavailable", response.status);
        // A checkpoint lists the old generation only after sealing it. An
        // acknowledgment before the seal therefore cannot be missed.
        s3.confirm_epoch(head.etag);
        cache.cache(cache_key(key, response.etag), bytes);
    }
    uint64_t replay(const CatalogHead& head, Catalog& view, Catalog& changes, Namespace& names) {
        auto& db = view.index;
        db.exec("CREATE TABLE IF NOT EXISTS revisions(name TEXT, rev INTEGER, previous TEXT, snapshot BLOB, PRIMARY KEY(name,rev)) WITHOUT ROWID;"
                "DELETE FROM revisions");
        Statement add(db.handle(), "INSERT INTO revisions VALUES (?1,?2,?3,?4)");
        const auto prefix = head.prefix();
        std::string token;
        uint64_t count = 0;
        do {
            Temporary page(state);
            s3.list_edits(prefix, token, page.handle);
            page.close();
            auto listing = read_edit_listing(page.path, s3.edit_prefix(prefix));
            for (const auto& item : listing.entries) {
                if (item.key.size() != 43 || item.key.find_first_not_of(journal_alphabet()) != item.key.npos)
                    throw writ::Error("Invalid S3 revision slot", ERROR_INVALID_DATA);
                require_etag(item.etag);
                auto edit = fetch(prefix, item);
                add.text(1, edit.name); add.integer(2, edit.value.version); add.text(3, edit.previous);
                add.blob(4, snapshot_wire(edit.value)); add.execute();
                ++count;
            }
            if (!token.empty() && token == listing.next) throw writ::Error("Repeated S3 listing token", ERROR_INVALID_DATA);
            token = std::move(listing.next);
        } while (!token.empty());
        // Parents precede children and each path is replayed in revision order.
        // A live, changing listing with a missing predecessor must be reread.
        Statement rows(db.handle(), "SELECT name,previous,snapshot FROM revisions"
            " ORDER BY length(name)-length(replace(name,'/','')),name,rev");
        while (rows.next()) {
            auto name = rows.string(0), bytes = rows.bytes(2);
            PageReader input(bytes);
            auto value = read_snapshot(input, true);
            auto prior = view.get(name);
            try {
                if (uint64_t(prior.version) + 1 != value.version || rows.string(1) != sha256(snapshot_wire(prior)))
                    throw writ::Error("Incomplete directory revision chain", ERROR_REVISION_MISMATCH);
                if (names.record("CHECK", name, value) != Publication::independent)
                    throw writ::Error("Directory removal requires a sealed checkpoint", ERROR_INVALID_DATA);
            } catch (const writ::Error& error) {
                if (error.code != ERROR_REVISION_MISMATCH && error.code != ERROR_INVALID_DATA) throw;
                throw IncompleteRevision(error, name, value.version);
            }
            names.record("SET", name, value);
            view.put(name, value);
            changes.put(name, value);
        }
        return count;
    }
};
} // namespace writ_sync
