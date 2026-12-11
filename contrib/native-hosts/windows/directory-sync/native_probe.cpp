// Native framing, transport and OS exclusion checks.
#include "directory.hpp"
#include "s3.hpp"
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
    ~ProbeDirectory() { DeleteFileW((path / L"scan-index.owner").c_str()); RemoveDirectoryW(path.c_str()); }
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
// Exercise the signed production transport against the smoke suite's disposable
// loopback fixture. Reuse its existing Credential Manager and TLS setup.
static void check_catalog_s3(Index& index, const std::string& endpoint) {
    if (endpoint.rfind("https://localhost:", 0) != 0) throw writ::Error("Loopback fixture required", ERROR_INVALID_PARAMETER);
    S3 storage(Connection{endpoint, "writ-test", "writ", "auto"});
    Temporary previous(fs::temp_directory_path());
    auto observed = storage.get_manifest(previous.handle);
    require(observed.status == 404 || (observed.status == 200 && !observed.etag.empty()), "read fixture manifest precondition");
    Catalog entries(index, Listing::adopted); large_catalog(entries);
    Temporary first(fs::temp_directory_path());
    auto length = encode(first.handle, entries);
    auto published = storage.put_manifest(first.handle, length, observed.etag);
    require(published.status == 200 && !published.etag.empty(), "multipart catalog publication returns the completion ETag");
    entries.put(catalog_path(0), {1, 2, 0, empty_hash()});
    Temporary second(fs::temp_directory_path());
    auto updated_length = encode(second.handle, entries);
    auto updated = storage.put_manifest(second.handle, updated_length, published.etag);
    require(updated.status == 200 && updated.etag != published.etag, "multipart catalog replacement uses the observed ETag");
    require(storage.put_manifest(first.handle, length, published.etag).status == 412, "stale multipart completion loses the race");
    require(storage.put_manifest(first.handle, length, "").status == 412, "create-only multipart completion preserves an existing catalog");
    Temporary downloaded(fs::temp_directory_path());
    auto received = storage.get_manifest(downloaded.handle);
    Catalog actual(index, Listing::remote); decode(downloaded.handle, actual);
    require(received.status == 200 && received.etag == updated.etag && received.bytes == updated_length &&
            actual.dimensions().count == entries.dimensions().count && actual.get(catalog_path(0)).version == 2 &&
            writ::file_digest(downloaded.handle, 0, received.bytes) == writ::file_digest(second.handle, 0, updated_length),
            "fresh download preserves every byte of the winning catalog");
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
        if (argc == 3 && std::wstring(argv[1]) == L"--catalog-s3") { check_catalog_s3(index, utf8(argv[2])); return 0; }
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
