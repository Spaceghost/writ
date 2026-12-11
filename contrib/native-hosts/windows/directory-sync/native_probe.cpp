// Native framing, transport and OS exclusion checks.
#include "remote_catalog.hpp"
#include <fstream>
#include <future>
#include "../../public_meta.hpp"
#include <thread>
#include <psapi.h>

using namespace writ_sync;
static void require(bool condition, const char* name) {
    if (!condition) throw writ::Error(name, ERROR_INVALID_DATA);
    std::cout << "PASS: " << name << std::endl;
}
static std::string read(const fs::path& path) {
    auto file = frozen(path); auto bytes = writ::read_record(file, 8); return std::string(bytes.begin(), bytes.end());
}
struct ProbeDirectory {
    fs::path path = fs::temp_directory_path() / ("writ-index-" + writ::nonce());
    ProbeDirectory() { writ::check(CreateDirectoryW(path.c_str(), nullptr), "Create private probe directory"); }
    ~ProbeDirectory() {
        std::error_code ignored;
        fs::remove_all(path, ignored);
    }
};

static std::string catalog_path(unsigned number) { return std::string(195, 'a') + std::to_string(number); }
static void large_catalog(Catalog& catalog, unsigned count = 32768) {
    catalog.index.transaction([&] {
        for (unsigned i = 0; i < count; ++i) catalog.put(catalog_path(i), {1, 1, i, empty_hash()});
    });
}

static void check_index_recovery() {
    ProbeDirectory scratch;
    fs::path reserved;
    {
        IndexFiles files(scratch.path);
        reserved = files.file;
        bool busy = false;
        try { IndexFiles competing(scratch.path); } catch (const writ::Error&) { busy = true; }
        require(busy, "two scans cannot claim the same private work files");
    }
    auto journal = fs::path(reserved.native() + L"-journal");
    writ::durable_file(reserved, "old", 3);
    writ::durable_file(journal, "old", 3);
    IndexFiles next(scratch.path);
    require(next.file == reserved && !fs::exists(reserved) && !fs::exists(journal), "restart discards an interrupted index and journal");

    Index limited(next.file);
    Catalog baseline(limited, Listing::baseline);
    baseline.put("retained", {1, 1, 7, empty_hash()});
    Statement pages(limited.handle(), "PRAGMA page_count");
    pages.next();
    auto limit = "PRAGMA max_page_count=" + std::to_string(pages.number(0));
    limited.exec(limit.c_str());
    bool full = false;
    try { large_catalog(baseline, 8192); } catch (const IndexError& error) { full = error.code == SQLITE_FULL; }
    require(full && baseline.dimensions().count == 1 && baseline.get("retained").size == 7,
            "running out of index space rolls back every row in the interrupted transaction");
}

static void check_formats(Index& index) {
    for (int64_t size : {int64_t{17}, (int64_t{1} << 32) + 17}) {
        writ::Meta meta{9, size, empty_hash()};
        auto bytes = writ::frame(meta);
        auto decoded = writ::decode_frame(bytes.data(), bytes.size());
        require(decoded && writ::same(*decoded, meta), size <= MAXDWORD ? "old public metadata round-trips" : "wide public metadata preserves both size words");
    }
    Catalog catalog(index, Listing::local), decoded(index, Listing::remote);
    catalog.put("small", {1, 1, 17, empty_hash()});
    Temporary old(fs::temp_directory_path());
    encode(old.handle, catalog);
    decode(old.handle, decoded);
    require(CatalogReader(old.handle).text(8) == "WRITDIR1" && decoded.get("small").size == 17, "old directory framing round-trips");
    uint64_t wide = (uint64_t{1} << 32) + 17;
    catalog.put("large", {1, 2, wide, empty_hash()});
    Temporary newer(fs::temp_directory_path());
    encode(newer.handle, catalog);
    decode(newer.handle, decoded);
    require(CatalogReader(newer.handle).text(8) == "WRITDIR2" && decoded.get("large").size == wide, "wide catalog preserves both words");
    Temporary large(fs::temp_directory_path());
    Catalog entries(index, Listing::adopted); large_catalog(entries);
    auto length = encode(large.handle, entries);
    decode(large.handle, decoded);
    require(length > preferred_part_size && decoded.dimensions().count == 32768,
            "32768 entries round-trip across the former catalog and single-upload boundaries");
    Catalog baseline(index, Listing::baseline); baseline.put("original", {1, 1, 5, empty_hash()});
    // A held destination excludes replacement. Retry with the same observations.
    Temporary checkpoint(fs::temp_directory_path());
    bool failed = false;
    try { persist_adoptions(checkpoint.path, baseline, entries); } catch (const writ::Error&) { failed = true; }
    require(failed && baseline.dimensions().count == 1, "failed bulk adoption preserves the acknowledged baseline");
    checkpoint.close();
    persist_adoptions(checkpoint.path, baseline, entries);
    auto disk = writ::open(checkpoint.path, GENERIC_READ, FILE_SHARE_READ);
    decode(disk, decoded);
    require(baseline.dimensions().count == 32769 && decoded.dimensions().count == baseline.dimensions().count, "one checkpoint retains all adopted entries and the existing baseline");
    auto invalid = [&](const std::string& bytes) {
        Temporary stage(fs::temp_directory_path());
        writ::write_exact(stage.handle, bytes.data(), static_cast<DWORD>(bytes.size()));
        try { decode(stage.handle, decoded); } catch (const writ::Error&) { return true; }
        return false;
    };
    std::string short_count = "WRITDIR3";
    append_word(short_count, 0); append_word(short_count, 1);
    require(invalid(short_count), "a wide entry count requires actual records");
    std::string bad = "WRITDIR1";
    append_word(bad, 1); append_word(bad, UINT32_MAX); bad.append(77, 'x');
    require(invalid(bad), "an impossible path length is rejected before allocation");
    bad = "WRITDIR1"; append_word(bad, 0); bad += 'x';
    require(invalid(bad), "trailing bytes cannot extend a sealed catalog");
    require(decoded.dimensions().count == 32769 && decoded.get("original").size == 5, "invalid catalog import rolls back to the complete prior listing");
    auto reject = [](const Catalog&) { throw writ::Error("test publication rejected", ERROR_WRITE_FAULT); };
    try { update_catalog(catalog, "small", Snapshot{}, reject); } catch (const writ::Error&) {}
    try { update_catalog(catalog, "new", Snapshot{}, reject); } catch (const writ::Error&) {}
    require(catalog.dimensions().count == 2 && catalog.get("small").size == 17, "failed replacement and insertion restore the last catalog");
    std::string component(250, 'n');
    auto path = relative_path(component + "/" + component + "/" + component);
    require(namespace_key(path).size() == 3002, "long NTFS components and nested paths retain their full identity");
    Connection connection{"https://localhost", "writ-test", "", "auto"};
    connection.validate();
    require(connection.object_key("manifest.writ") == "manifest.writ", "dedicated bucket root uses the exact S3 key");
    connection.prefix.assign(s3_key_bytes - longest_writ_suffix, 'p');
    connection.validate();
    require(connection.object_key("objects/" + empty_hash()).size() == 1024, "prefix can fill the S3 key allowance");
    require(connection.object_key("edits/" + compact_hex(writ::nonce()) + "/" + edit_slot("name", 1)).size() == 1024,
            "the journal fits every prefix accepted for file objects");
    auto slot = edit_slot("name", 1);
    auto key = "edits/" + compact_hex(writ::nonce()) + "/" + slot;
    DirectoryEdit edit{"name", sha256(snapshot_wire(Snapshot{})), {1,1,17,empty_hash()}};
    auto record = edit.encode(key);
    bool copied = false;
    try { decode_edit(record, "edits/" + compact_hex(writ::nonce()) + "/" + slot); }
    catch (const writ::Error& error) { copied = error.code == ERROR_CRC; }
    require(decode_edit(record, key).value.size == 17 && copied, "immutable revisions are bound to their generation and slot");
    connection.prefix += 'p';
    bool oversized_key = false;
    try { connection.validate(); } catch (const writ::Error&) { oversized_key = true; }
    require(oversized_key, "prefix leaves room for every content-addressed key");
    constexpr uint64_t largest_part = 5ull << 30, largest_object = 10000 * largest_part;
    require(multipart_part_size(largest_object) == largest_part, "largest S3 object uses exactly 10000 legal parts");
    bool too_large = false;
    try { multipart_part_size(largest_object + 1); } catch (const writ::Error&) { too_large = true; }
    require(too_large, "first byte beyond S3 capacity is rejected");
    std::string xml = " \r\n<?xml version=\"1.0\"?><CompleteMultipartUploadResult><ETag>a&amp;b</ETag></CompleteMultipartUploadResult>";
    require(xml_field(Bytes(xml.begin(), xml.end()), L"CompleteMultipartUploadResult", L"ETag") == "a&b",
            "multipart success accepts keep-alive whitespace and XML entities");
    xml = "<Error><ETag>irrelevant</ETag></Error>";
    bool embedded_error = false;
    try { xml_field(Bytes(xml.begin(), xml.end()), L"CompleteMultipartUploadResult", L"ETag"); }
    catch (const writ::Error&) { embedded_error = true; }
    require(embedded_error, "HTTP 200 cannot hide a multipart completion error");
}
static void check_namespace(Index& index, const fs::path& package) {
    Namespace names(writ::canonical(package), index);
    index.transaction([&] {
        for (unsigned i = 0; i < 4097; ++i)
            names.record("ENTRY", "file-" + std::to_string(i), {1, 1, 0, empty_hash()});
        std::string component(250, 'x'), path = component;
        for (unsigned i = 0; i < 8; ++i) path += "/" + component;
        names.record("ENTRY", path, {0, 1, 0, empty_hash()});
        names.record("ENTRY", "dir", {2, 1, 0, empty_hash()});
        names.record("ENTRY", "dir/a", {1, 1, 0, empty_hash()});
        names.record("ENTRY", "dir/b", {1, 1, 0, empty_hash()});
    });
    require(names.seal() == 4101, "private Bend monitor validates a large listing and a deeply nested tombstone");
    auto denied = [&](const std::string& name, const Snapshot& value) {
        try { names.record("CHECK", name, value); } catch (const writ::Error&) { return true; }
        return false;
    };
    require(denied("FILE-4096", {1, 1, 0, empty_hash()}), "a folded alias still requires the exact successor revision");
    Snapshot deleted{0, 2, 0, empty_hash()};
    names.record("SET", "dir/a", deleted);
    require(denied("dir", deleted), "a live sibling still keeps its directory");
    names.record("CHECK", "dir/b", deleted);
    require(denied("dir", deleted), "checking a tombstone leaves the live edge intact");
    names.record("SET", "dir/b", deleted);
    names.record("SET", "dir", deleted);
    require(denied("dir/c", {1, 1, 0, empty_hash()}), "removing the final child releases the parent and closes it to new children");
}

static void check_disk_index(Index& index, const fs::path& database, const fs::path& package) {
    constexpr unsigned count = 262144;
    Catalog local(index, Listing::local), remote(index, Listing::remote), baseline(index, Listing::baseline);
    large_catalog(local, count);
    Temporary manifest(fs::temp_directory_path());
    auto bytes = encode(manifest.handle, local);
    decode(manifest.handle, remote);
    require(remote.dimensions().count == count && remote.get(catalog_path(count - 1)).size == count - 1,
            "the final record of a large disk-backed manifest survives a streaming round-trip");
    if (!package.empty()) {
        Namespace names(writ::canonical(package), index);
        require(names.validate(remote) == count, "the packaged Bend monitor sealed every record in the paged manifest");
    }
    baseline.put("dir", {2, 1, 0, empty_hash()});
    baseline.put("dir/sub", {2, 1, 0, empty_hash()});
    plan_paths(index);
    uint64_t visited = 0;
    std::string previous, last;
    visit_paths(index, [&](const std::string& name) {
        if (!visited) local.put("after-plan", {});
        ++visited; previous.swap(last); last = name; return true;
    });
    require(visited == count + 2 && previous == "dir/sub" && last == "dir",
            "the stable disk queue visits unique names and removes old directories child-first");
    PROCESS_MEMORY_COUNTERS memory{};
    writ::check(GetProcessMemoryInfo(GetCurrentProcess(), &memory, sizeof(memory)), "Measure index probe working set");
    std::cout << "records=" << count << " manifest_bytes=" << bytes << " database_bytes=" << fs::file_size(database)
              << " peak_working_set_bytes=" << memory.PeakWorkingSetSize << std::endl;
    require(memory.PeakWorkingSetSize && bytes > memory.PeakWorkingSetSize, "the manifest alone exceeds the peak working set");
}
// These flags belong to the disposable HTTPS fixture. CREATE_NEW prevents
// the probe from changing a preexisting flag or another test's request trace.
struct FixtureFlag {
    fs::path path;
    FixtureFlag(const fs::path& fixture, const char* name, const std::string& data = {}) : path(fixture / name) {
        writ::durable_file(path, data.data(), static_cast<DWORD>(data.size()));
    }
    ~FixtureFlag() { DeleteFileW(path.c_str()); }
};
template<class Action> static DWORD status_of(Action attempt) {
    try { attempt(); return 200; }
    catch (const writ::Error& error) { return error.code; }
}
struct JournalClient {
    ProbeDirectory state;
    IndexFiles files{state.path};
    Index index{files.file};
    Catalog view{index, Listing::remote};
    S3 s3;
    RemoteCatalog storage;
    CatalogHead head;
    JournalClient(const Connection& connection, const fs::path& package) : s3(connection), storage(s3, index, files.file, package) {}
    void read() { head = storage.read(view); }
    void put(const std::string& name, const Snapshot& value) {
        head = storage.publish(view, head, name, value, [] {});
        storage.confirm(name, value);
    }
};
template<class A, class B> static std::pair<DWORD,DWORD> concurrent(A first, B second) {
    std::promise<void> start;
    auto signal = start.get_future();
    auto worker = std::async(std::launch::async, [&] { signal.wait(); return status_of(first); });
    start.set_value();
    auto b = status_of(second);
    return {worker.get(), b};
}

// The fixture holds every revision PUT until eight distinct clients arrive.
static void check_parallel_checkpoint(const Connection& connection, const fs::path& package, const fs::path& fixture) {
    const Snapshot file{1,1,7,empty_hash()};
    std::vector<std::unique_ptr<JournalClient>> peers;
    for (unsigned i = 0; i < 8; ++i) {
        peers.push_back(std::make_unique<JournalClient>(connection, package));
        peers.back()->read();
    }
    auto original = peers.front()->head.etag;
    {
        FixtureFlag together(fixture, "eight-writers");
        std::vector<std::future<void>> workers;
        for (unsigned i = 0; i < peers.size(); ++i) {
            workers.push_back(std::async(std::launch::async, [&,i] {
                for (unsigned j = 0; j < 8; ++j)
                    peers[i]->put("dir/parallel-" + std::to_string(i) + "-" + std::to_string(j), file);
            }));
        }
        for (auto& worker : workers) worker.get();
    }
    // Only the two observers need their private monitors after publication.
    auto last = std::move(peers.back());
    peers.resize(1);
    auto& observer = *peers.front();
    observer.read();
    require(observer.head.etag == original && observer.head.edits == 64 && observer.head.needs_checkpoint(),
            "eight simultaneous publishers commit 64 siblings without replacing the shared root");
    observer.storage.checkpoint_if_due(observer.head);
    auto& fresh = *last;
    require(status_of([&]{ fresh.storage.checkpoint_if_due(observer.head); }) == 200,
            "a competing maintenance checkpoint leaves successful publishes acknowledged");
    fresh.read();
    for (unsigned i = 0; i < 8; ++i) for (unsigned j = 0; j < 8; ++j) {
        auto name = "dir/parallel-" + std::to_string(i) + "-" + std::to_string(j);
        if (fresh.view.get(name).size != file.size) throw std::runtime_error("Checkpoint missed a committed sibling");
    }
    require(fresh.head.etag != original && fresh.head.edits == 0, "automatic checkpoint covers all 64 revisions and opens an empty journal");
}
static void check_journal_s3(S3& storage, Index& index, const fs::path& database, const Connection& connection,
                             const fs::path& fixture, const fs::path& package, const std::string& legacy_etag) {
    const Snapshot directory{2,1,0,empty_hash()}, file{1,1,17,empty_hash()}, removed{0,2,0,empty_hash()};
    Catalog seed(index, Listing::adopted);
    seed.clear();
    seed.put("deleted", {0,3,0,empty_hash()});
    seed.put("kept", file);
    Temporary flat(database.parent_path());
    auto size = encode(flat.handle, seed);
    auto v1 = storage.put_legacy_manifest(flat.handle, size, legacy_etag);
    require(v1.status == 200, "seed a flat manifest with a tombstone");
    JournalClient a(connection, package), b(connection, package);
    a.read();
    require(a.head.etag == v1.etag && a.head.epoch.empty() && a.view.get("deleted").version == 3,
            "opening a flat manifest preserves its records and format");
    a.put("kept", {1,2,(uint64_t{1}<<32)+17,empty_hash()});
    b.read();
    require(b.view.get("deleted").version == 3 && b.view.get("kept").size == (uint64_t{1}<<32)+17 &&
            storage.put_legacy_manifest(flat.handle, size, v1.etag).status == 412,
            "direct migration preserves a flat manifest's tombstone, new file length and writer precondition");
    seed.clear();
    for (auto name : {"dir", "empty", "old"}) seed.put(name, directory);
    for (auto name : {"dir/a", "dir/b"}) seed.put(name, file);
    for (unsigned i = 0; i < 128; ++i) seed.put(catalog_path(i), file);
    RemotePages pages(storage, index, database);
    auto old_root = CatalogTree<RemotePages>(pages).build(seed);
    auto v4 = storage.put_checkpoint("WRITDIR4" + old_root, b.head.etag);
    require(v4.status == 200, "seed a paged v4 checkpoint for upgrade");
    {
        FixtureFlag corrupt(fixture, "corrupt-page");
        require(status_of([&]{ pages.save(pages.load(old_root)); }) == ERROR_CRC,
                "even a cached page must match the existing remote object on a create collision");
    }
    a.read();
    require(a.head.root == old_root && a.head.epoch.empty(), "v4 opens without a format change");
    {
        FixtureFlag denied(fixture, "deny-list");
        require(status_of([&] { a.put("wide", {1,1,(uint64_t{1}<<32)+17,empty_hash()}); }) == 403,
                "missing list permission leaves the legacy prefix writable by its previous client");
    }
    a.put("wide", {1,1,(uint64_t{1}<<32)+17,empty_hash()});
    require(!a.head.epoch.empty() && storage.put_checkpoint("WRITDIR4" + old_root, v4.etag).status == 412, "upgrade fences an in-flight v4 publisher");
    b.read();
    require(b.view.get("wide").size == (uint64_t{1}<<32)+17 && b.head.etag == a.head.etag, "new client opens the complete migrated checkpoint");
    const Snapshot edit_a{1,2,41,empty_hash()}, edit_b{1,2,42,empty_hash()};
    {
        FixtureFlag trace(fixture, "metadata-trace");
        auto edited = concurrent([&]{ a.put("dir/a", edit_a); }, [&]{ b.put("dir/b", edit_b); });
        auto created = concurrent([&]{ a.put("dir/c", file); }, [&]{ b.put("dir/d", file); });
        require(edited.first == 200 && edited.second == 200 && created.first == 200 && created.second == 200,
                "two clients independently edit and create siblings from the same checkpoint");
        std::ifstream log(trace.path);
        std::string method, key;
        uint64_t size, bytes = 0;
        unsigned appends = 0, confirmations = 0;
        while (log >> method >> key >> size) {
            if (method == "PUT" && key.rfind("edits/",0) == 0) { ++appends; bytes += size; }
            else if (method == "HEAD" && key == "manifest.writ") ++confirmations;
            else throw std::runtime_error("Independent edit touched shared catalog pages or root");
        }
        require(log.eof() && appends == 4 && confirmations == 4 && a.head.etag == b.head.etag,
                "four independent writes upload four immutable revisions and zero shared roots");
        std::cout << "clients=2 commits=4 revision_puts=" << appends << " root_puts=0 epoch_checks=" << confirmations
                  << " metadata_upload_bytes=" << bytes << std::endl;
    }
    a.read(); b.read();
    require(b.head.edits == 4 && b.view.get("dir/a").size == 41 && a.view.get("dir/b").size == 42 &&
            b.view.get("dir/c").version == 1 && a.view.get("dir/d").version == 1,
            "paginated discovery merges disjoint commits from both writers");
    auto collision = concurrent([&]{ a.put("dir/a", {1,3,51,empty_hash()}); }, [&]{ b.put("dir/a", {1,3,52,empty_hash()}); });
    require((collision.first == 200 && collision.second == 412) || (collision.first == 412 && collision.second == 200),
            "one writer claims the next revision of a shared path");
    a.read(); b.read();
    auto aliases = concurrent([&]{ a.put("dir/Case", file); }, [&]{ b.put("dir/case", file); });
    require((aliases.first == 200 && aliases.second == 412) || (aliases.first == 412 && aliases.second == 200),
            "case-folded aliases contend for the same revision slot");

    a.read(); b.read();
    auto checkpoint = a.head.etag;
    b.put("empty/first", file);
    require(status_of([&]{ a.put("empty", removed); }) == ERROR_INVALID_DATA,
            "a confirmed first child vetoes a directory removal based on an older view");
    a.read(); b.read();
    require(a.head.etag != checkpoint && a.view.get("empty").kind == 2 && a.view.get("empty/first").kind == 1,
            "the checkpoint keeps the child and reopens after rejecting the removal");
    a.put("twodirs", directory);
    a.put("TWODIRS/nested", file);
    {
        FixtureFlag hold(fixture, "hold-append");
        auto late = std::async(std::launch::async, [&]{ return status_of([&]{ a.put("old/late", file); }); });
        auto deadline = GetTickCount64() + 20000;
        while (!fs::exists(fixture / "hold-append.blocked") && GetTickCount64() < deadline) Sleep(10);
        require(fs::exists(fixture / "hold-append.blocked"), "child append reaches the network barrier");
        b.put("old", removed);
        FixtureFlag release(fixture, "hold-append.release");
        require(late.get() == 412, "an append crossing a successful directory removal cannot acknowledge an orphan");
    }
    require(b.view.get("TWODIRS/nested").version == 1, "the sealing client sees peers' edits in its new checkpoint");
    b.put("TWODIRS/nested", {1,2,23,empty_hash()});
    a.read(); b.read();
    require(a.view.get("old").version == 2 && a.view.get("old/late").version == 0, "fresh view excludes the late old-generation child");
    require(a.view.get("TWODIRS/nested").size == 23, "parents precede children across Windows case spellings in both formats");
    a.put("dir/sequence", file);
    a.put("dir/sequence", {1,2,31,empty_hash()});
    auto predecessor = edit_slot("dir/sequence", 1);
    {
        FixtureFlag hidden(fixture, "hide-listed", predecessor);
        require(status_of([&]{ b.read(); }) == ERROR_REVISION_MISMATCH && !b.view.get("dir/sequence").version,
                "a stable listing with a missing predecessor fails without replacing the prior view");
    }
    {
        FixtureFlag sparse(fixture, "skip-listed-once", predecessor);
        FixtureFlag unordered(fixture, "reverse-page");
        b.read();
        require(b.view.get("dir/sequence").size == 31, "a changing listing is reread to recover a skipped predecessor");
    }
    {
        FixtureFlag lost(fixture, "omit-edit-etag");
        require(status_of([&]{ a.put("dir/lost", file); }) == ERROR_INVALID_DATA && !a.view.get("dir/lost").version,
                "lost revision acknowledgment preserves the prior local view");
    }
    JournalClient cold(connection, package);
    cold.view.put("prior", file);
    for (auto fault : {"missing-page", "corrupt-page", "missing-edit", "corrupt-edit"}) {
        FixtureFlag broken(fixture, fault);
        auto status = status_of([&]{ cold.read(); });
        require((status == 404 || status == ERROR_CRC) && cold.view.get("prior").version == 1, "incomplete checkpoint or revision import rolls back");
    }
    cold.read();
    require(cold.view.get("dir/lost").version == 1 && !cold.view.get("prior").version, "reread recovers the unacknowledged revision");
    auto cached_root = fs::path(cold.files.file).replace_extension(L".pages") / cold.head.root;
    writ::atomic_file(cached_root, "damaged", 7);
    cold.read();
    require(cold.view.get("dir/lost").version == 1, "a damaged local checkpoint page is refetched and verified");
    {
        FixtureFlag crash(fixture, "fail-reopen");
        require(status_of([&]{ cold.storage.checkpoint(cold.head); }) == 503, "interrupted checkpoint leaves a recoverable sealed generation");
    }
    b.read();
    require(b.head.edits == 0 && b.view.get("dir/lost").version == 1 && b.view.get("old").version == 2,
            "another client reopens the checkpoint with committed edits and tombstones");
    b.read();
    a.read();
    Temporary one(a.state.path), two(b.state.path);
    auto length = encode(one.handle, a.view);
    require(encode(two.handle, b.view) == length && writ::file_digest(one.handle,0,length) == writ::file_digest(two.handle,0,length),
            "cold and returning clients agree byte for byte on the full directory");
}
// Exercise the signed production transport against the smoke suite's disposable
// loopback fixture. Reuse its existing Credential Manager and TLS setup.
static void check_catalog_s3(Index& index, const fs::path& database, const std::string& endpoint, const fs::path& fixture, const fs::path& package) {
    if (endpoint.rfind("https://localhost:", 0) != 0) throw writ::Error("Loopback fixture required", ERROR_INVALID_PARAMETER);
    Connection connection{endpoint, "writ-test", "writ", "auto"};
    S3 storage(connection);
    Temporary previous(fs::temp_directory_path());
    auto observed = storage.get_manifest(previous.handle);
    require(observed.status == 404 || (observed.status == 200 && !observed.etag.empty()), "read fixture manifest precondition");
    if (observed.status == 404 && !fixture.empty()) {
        JournalClient first(connection, package);
        first.read();
        first.put("first", {2,1,0,empty_hash()});
        first.read();
        require(first.view.get("first").kind == 2 && !first.head.epoch.empty(), "a new prefix opens its first journal generation");
        observed.etag = first.head.etag;
    }
    Catalog entries(index, Listing::adopted); large_catalog(entries);
    Temporary first(fs::temp_directory_path());
    auto length = encode(first.handle, entries);
    auto published = storage.put_legacy_manifest(first.handle, length, observed.etag);
    require(published.status == 200 && !published.etag.empty(), "multipart catalog publication returns the completion ETag");
    entries.put(catalog_path(0), {1, 2, 0, empty_hash()});
    Temporary second(fs::temp_directory_path());
    auto updated_length = encode(second.handle, entries);
    auto updated = storage.put_legacy_manifest(second.handle, updated_length, published.etag);
    require(updated.status == 200 && updated.etag != published.etag, "multipart catalog replacement uses the observed ETag");
    require(storage.put_legacy_manifest(first.handle, length, published.etag).status == 412, "stale multipart completion loses the race");
    require(storage.put_legacy_manifest(first.handle, length, "").status == 412, "create-only multipart completion preserves an existing catalog");
    Temporary downloaded(fs::temp_directory_path());
    auto received = storage.get_manifest(downloaded.handle);
    Catalog actual(index, Listing::remote); decode(downloaded.handle, actual);
    require(received.status == 200 && received.etag == updated.etag && received.bytes == updated_length &&
            actual.dimensions().count == entries.dimensions().count && actual.get(catalog_path(0)).version == 2 &&
            writ::file_digest(downloaded.handle, 0, received.bytes) == writ::file_digest(second.handle, 0, updated_length),
            "fresh download preserves every byte of the winning catalog");
    if (!fixture.empty()) {
        check_journal_s3(storage, index, database, connection, fixture, package, updated.etag);
        check_parallel_checkpoint(connection, package, fixture);
        require(storage.put_legacy_manifest(second.handle, updated_length, updated.etag).status == 412,
                "in-flight legacy multipart writer cannot overwrite the migrated head");
    }
}
int wmain(int argc, wchar_t** argv) {
    try {
        ProbeDirectory scratch;
        set_index_directory(scratch.path);
        IndexFiles files(scratch.path);
        Index index(files.file);
        if ((argc == 2 || argc == 3) && std::wstring(argv[1]) == L"--disk-index") {
            check_disk_index(index, files.file, argc == 3 ? fs::path(argv[2]) : fs::path{}); return 0;
        }
        if (argc == 3 && std::wstring(argv[1]) == L"--namespace") { check_namespace(index, argv[2]); return 0; }
        if (argc >= 3 && argc <= 5 && std::wstring(argv[1]) == L"--catalog-s3") {
            check_catalog_s3(index, files.file, utf8(argv[2]), argc >= 4 ? fs::path(argv[3]) : fs::path{},
                             argc == 5 ? fs::path(argv[4]) : fs::absolute(argv[0]).parent_path()); return 0;
        }
        if (argc != 2) throw writ::Error("Pass a new disposable directory or --formats", ERROR_INVALID_PARAMETER);
        check_index_recovery();
        check_formats(index);
        if (std::wstring(argv[1]) == L"--formats") return 0;
        auto root = writ::canonical(argv[1]); writ::local_user_path(root);
        require(!fs::exists(root), "probe owns a fresh directory"); writ::private_directory(root);
        Parents parents(root);
        auto target = root / L"original.txt", recovery = root / L"recovery.txt", staged = root / L"verified.txt";
        writ::durable_file(target, "original", 8); writ::durable_file(staged, "verified", 8);
        auto retained = frozen(target, true);
        DWORD write_error = 0, rename_error = 0;
        std::thread contender([&] {
            HANDLE writer = CreateFileW(target.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                nullptr, OPEN_EXISTING, 0, nullptr);
            if (writer == INVALID_HANDLE_VALUE) write_error = GetLastError(); else CloseHandle(writer);
            if (!MoveFileExW(target.c_str(), (root / L"renamed.txt").c_str(), 0)) rename_error = GetLastError();
        }); contender.join();
        require(write_error == ERROR_SHARING_VIOLATION, "retained target excludes a competing writer");
        require(rename_error == ERROR_SHARING_VIOLATION, "retained target excludes a competing rename");
        move_retained(retained, recovery);
        writ::durable_file(target, "new-user", 8);
        BOOL installed = MoveFileExW(staged.c_str(), target.c_str(), MOVEFILE_WRITE_THROUGH);
        require(!installed && (GetLastError() == ERROR_ALREADY_EXISTS || GetLastError() == ERROR_FILE_EXISTS), "newly recreated destination cannot be overwritten");
        require(read(target) == "new-user", "recreated destination bytes survive");
        require(writ::read_record(retained, 8) == Bytes({'o','r','i','g','i','n','a','l'}), "exact displaced bytes remain in retained recovery handle");
        require(read(staged) == "verified", "failed installation retains verified download");
        bool denied = false;
        try { relative_path("notes/../escape"); } catch (const writ::Error&) { denied = true; }
        require(denied, "native parent path escape rejected");
        denied = false;
        try { relative_path("notes/CON.txt"); } catch (const writ::Error&) { denied = true; }
        require(denied, "native reserved filename rejected");
        require(namespace_key(relative_path("Notes/File.txt")) == namespace_key(relative_path("notes/file.TXT")), "Windows case variants share a namespace identity");
        std::cout << "PASS: native directory exclusion probes complete\n"; return 0;
    } catch (const std::exception& error) { std::cerr << "FAIL: " << error.what() << '\n'; return 1; }
}
