#pragma once
#ifdef _WIN32
#include <winsqlite/winsqlite3.h>
#else
#include <sqlite3.h>
#endif
#include <cstdint>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <string>

namespace writ_sync {
inline std::string empty_hash() { return "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"; }
struct Snapshot { uint32_t kind = 0, version = 0; uint64_t size = 0; std::string hash = empty_hash(); };

struct IndexError : std::runtime_error {
    int code;
    IndexError(int result, const char* detail) : std::runtime_error(std::string("Directory index: ") + detail), code(result) {}
};
inline void sql_check(sqlite3* db, int result) {
    if (result != SQLITE_OK)
        throw IndexError(result, db ? sqlite3_errmsg(db) : "cannot open database");
}

class Statement {
    sqlite3* db;
    sqlite3_stmt* stmt = nullptr;
public:
    Statement(sqlite3* database, const char* sql) : db(database) {
        sql_check(db, sqlite3_prepare_v2(db, sql, -1, &stmt, nullptr));
    }
    ~Statement() { sqlite3_finalize(stmt); }
    Statement(const Statement&) = delete;
    Statement& operator=(const Statement&) = delete;
    void integer(int slot, int64_t value) { sql_check(db, sqlite3_bind_int64(stmt, slot, value)); }
    void null(int slot) { sql_check(db, sqlite3_bind_null(stmt, slot)); }
    void text(int slot, const std::string& value) {
        sql_check(db, sqlite3_bind_text64(stmt, slot, value.data(), value.size(), SQLITE_TRANSIENT, SQLITE_UTF8));
    }
    void blob(int slot, const std::string& bytes) {
        sql_check(db, sqlite3_bind_blob64(stmt, slot, bytes.data(), bytes.size(), SQLITE_TRANSIENT));
    }
    std::string bytes(int column) const {
        auto data = static_cast<const char*>(sqlite3_column_blob(stmt, column));
        if (!data) throw std::runtime_error("Missing directory index bytes");
        return {data, static_cast<size_t>(sqlite3_column_bytes(stmt, column))};
    }
    bool next() {
        int result = sqlite3_step(stmt);
        if (result == SQLITE_ROW) return true;
        if (result != SQLITE_DONE) sql_check(db, result);
        return false;
    }
    void execute() {
        if (next()) throw std::logic_error("Unexpected row from directory index write");
        sql_check(db, sqlite3_reset(stmt));
    }
    int64_t number(int column) const { return sqlite3_column_int64(stmt, column); }
    std::string string(int column) const {
        auto bytes = sqlite3_column_text(stmt, column);
        if (!bytes) throw std::runtime_error("Directory index could not read text");
        return {reinterpret_cast<const char*>(bytes), static_cast<size_t>(sqlite3_column_bytes(stmt, column))};
    }
};

#ifdef _WIN32
// Configure the single provider process before it opens any SQLite connection.
// Spill files, including temporary sorts, belong beside the private baseline.
inline void set_index_directory(const std::filesystem::path& directory) {
    auto path = directory.wstring();
    if (sqlite3_win32_set_directory(SQLITE_WIN32_TEMP_DIRECTORY_TYPE, path.data()) != SQLITE_OK)
        throw std::runtime_error("Cannot set the directory for SQLite scratch files");
}
#endif

class Index {
    std::unique_ptr<sqlite3, decltype(&sqlite3_close)> database{nullptr, sqlite3_close};
public:
    // The caller supplies a fresh private work file. Every scan rebuilds it.
    explicit Index(const std::filesystem::path& file) {
        sqlite3* db = nullptr;
        const char* vfs = nullptr;
#ifdef _WIN32
        if (sqlite3_vfs_find("win32-longpath")) vfs = "win32-longpath";
#endif
        int result = sqlite3_open_v2(file.u8string().c_str(), &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, vfs);
        database.reset(db);
        sql_check(db, result);
        // Use SQLite's full disk capacity. The page cache can spill during a scan.
        exec("PRAGMA page_size=65536; PRAGMA max_page_count=4294967294;"
             "PRAGMA cache_size=-2048; PRAGMA mmap_size=0; PRAGMA temp_store=FILE;"
             "PRAGMA synchronous=OFF;"
             "CREATE TABLE entries (scope INTEGER, name TEXT, kind INTEGER, revision INTEGER,"
             " low INTEGER, high INTEGER, digest TEXT, PRIMARY KEY(scope,name)) WITHOUT ROWID;"
             "CREATE TABLE names (key TEXT PRIMARY KEY, kind INTEGER, revision INTEGER, live_parent TEXT) WITHOUT ROWID;"
             "CREATE INDEX children ON names(live_parent) WHERE live_parent IS NOT NULL;"
             "CREATE TABLE live_pages (digest TEXT PRIMARY KEY) WITHOUT ROWID;"
             "CREATE TABLE work (name TEXT, deferred INTEGER, depth INTEGER, PRIMARY KEY(deferred,depth,name)) WITHOUT ROWID;");
    }
    sqlite3* handle() const { return database.get(); }
    void exec(const char* sql) { sql_check(handle(), sqlite3_exec(handle(), sql, nullptr, nullptr, nullptr)); }
    template<class Work> void transaction(Work run) {
        exec("BEGIN");
        try {
            run();
            exec("COMMIT");
        } catch (...) {
            if (!sqlite3_get_autocommit(handle())) exec("ROLLBACK");
            throw;
        }
    }
};

enum class Listing { baseline, local, remote, adopted, checkpoint, changes };
enum class PathOrder { name, parents_first };

struct CatalogDimensions { uint64_t count; bool wide_size; };

class Catalog {
    int scope;
    Statement insert;
    static Snapshot snapshot(const Statement& row, int column) {
        auto size = static_cast<uint64_t>(row.number(column + 2)) | (static_cast<uint64_t>(row.number(column + 3)) << 32);
        return {static_cast<uint32_t>(row.number(column)), static_cast<uint32_t>(row.number(column + 1)), size, row.string(column + 4)};
    }
public:
    Index& index;
    Catalog(Index& db, Listing listing) : scope(static_cast<int>(listing)),
        insert(db.handle(), "INSERT OR REPLACE INTO entries VALUES (?1,?2,?3,?4,?5,?6,?7)"), index(db) {}
    void put(const std::string& path, const Snapshot& value) {
        insert.integer(1, scope); insert.text(2, path); insert.integer(3, value.kind); insert.integer(4, value.version);
        insert.integer(5, static_cast<uint32_t>(value.size)); insert.integer(6, static_cast<uint32_t>(value.size >> 32));
        insert.text(7, value.hash); insert.execute();
    }
    Snapshot get(const std::string& path) const {
        Statement row(index.handle(), "SELECT kind,revision,low,high,digest FROM entries WHERE scope=?1 AND name=?2");
        row.integer(1, scope); row.text(2, path);
        return row.next() ? snapshot(row, 0) : Snapshot{};
    }
    CatalogDimensions dimensions() const {
        Statement row(index.handle(), "SELECT count(*),max(high) FROM entries WHERE scope=?1");
        row.integer(1, scope); row.next();
        return {static_cast<uint64_t>(row.number(0)), row.number(1) != 0};
    }
    bool empty() const {
        Statement row(index.handle(), "SELECT 1 FROM entries WHERE scope=?1 LIMIT 1");
        row.integer(1, scope); return !row.next();
    }
    template<class Visit> void each(Visit visit, PathOrder order = PathOrder::name) const {
        // Ancestors can have different spellings on a case-insensitive volume.
        auto sql = std::string("SELECT name,kind,revision,low,high,digest FROM entries WHERE scope=?1 ORDER BY ") +
            (order == PathOrder::parents_first ? "length(name)-length(replace(name,'/','')),name" : "name");
        Statement row(index.handle(), sql.c_str());
        row.integer(1, scope);
        while (row.next()) visit(row.string(0), snapshot(row, 1));
    }
    void clear() {
        Statement erase(index.handle(), "DELETE FROM entries WHERE scope=?1");
        erase.integer(1, scope); erase.execute();
    }
    void overlay(const Catalog& newer) {
        Statement copy(index.handle(), "INSERT OR REPLACE INTO entries SELECT ?1,name,kind,revision,low,high,digest FROM entries WHERE scope=?2");
        copy.integer(1, scope); copy.integer(2, newer.scope); copy.execute();
    }
};

// Freeze the work list before the first effect. Catalogs can then change under
// the scan without invalidating its cursor or scheduling a name twice.
inline void plan_paths(Index& index) {
    index.transaction([&] {
        index.exec("DELETE FROM work");
        Statement collect(index.handle(), "INSERT OR IGNORE INTO work"
            " SELECT name,0,length(name)-length(replace(name,'/','')) FROM entries WHERE scope=?1");
        for (auto scope : {Listing::baseline, Listing::local, Listing::remote}) {
            collect.integer(1, static_cast<int>(scope)); collect.execute();
        }
        Statement order(index.handle(),
            "UPDATE work SET deferred=1 WHERE EXISTS (SELECT 1 FROM entries WHERE scope=?1 AND name=work.name AND kind=2)"
            " AND (NOT EXISTS (SELECT 1 FROM entries WHERE scope=?2 AND name=work.name AND kind=2)"
            " OR NOT EXISTS (SELECT 1 FROM entries WHERE scope=?3 AND name=work.name AND kind=2))");
        order.integer(1, static_cast<int>(Listing::baseline)); order.integer(2, static_cast<int>(Listing::local));
        order.integer(3, static_cast<int>(Listing::remote)); order.execute();
    });
}

template<class Visit> void visit_paths(Index& index, Visit visit) {
    for (const char* sql : {"SELECT name FROM work WHERE deferred=0 ORDER BY depth,name",
                            "SELECT name FROM work WHERE deferred=1 ORDER BY depth DESC,name DESC"}) {
        Statement row(index.handle(), sql);
        while (row.next()) if (!visit(row.string(0))) return;
    }
}

// Only admitted records reach this store. A live edge is present exactly when
// Bend requested STORE_LIVE. Each query returns facts for one path and its parent.
struct NameFacts { uint32_t kind, revision, has_live_child, parent_kind; };
class NameIndex {
    sqlite3* db;
    Statement store;
public:
    explicit NameIndex(Index& index) : db(index.handle()), store(db,
        "INSERT OR REPLACE INTO names(key,kind,revision,live_parent) VALUES (?1,?2,?3,?4)") {
        index.exec("DELETE FROM names");
    }
    NameFacts lookup(const std::string& key, const std::string& parent) const {
        Statement row(db, "SELECT coalesce(n.kind,3),coalesce(n.revision,0),"
            " EXISTS(SELECT 1 FROM names WHERE live_parent=?1),coalesce(p.kind,3)"
            " FROM (SELECT 1) LEFT JOIN names n ON n.key=?1 LEFT JOIN names p ON p.key=?2");
        row.text(1, key); row.text(2, parent); row.next();
        return {static_cast<uint32_t>(row.number(0)), static_cast<uint32_t>(row.number(1)),
                static_cast<uint32_t>(row.number(2)), static_cast<uint32_t>(row.number(3))};
    }
    void put(const std::string& key, const std::string& parent, const Snapshot& value, bool live) {
        store.text(1, key); store.integer(2, value.kind); store.integer(3, value.version);
        if (live) store.text(4, parent); else store.null(4);
        store.execute();
    }
};
} // namespace writ_sync
