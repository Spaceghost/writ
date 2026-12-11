// Native framing, transport and OS exclusion checks.
#include "directory.hpp"
#include "s3.hpp"
#include "../../public_meta.hpp"
#include <thread>

using namespace writ_sync;
static void require(bool condition, const char* name) {
    if (!condition) throw writ::Error(name, ERROR_INVALID_DATA);
    std::cout << "PASS: " << name << std::endl;
}
static std::string read(const fs::path& path) {
    auto file = frozen(path); auto bytes = writ::read_record(file, 8); return std::string(bytes.begin(), bytes.end());
}
static Catalog large_catalog() {
    Catalog catalog;
    std::string stem(195, 'a');
    for (unsigned i = 0; i < 32768; ++i)
        catalog.emplace(stem + std::to_string(i), Snapshot{1, 1, i, empty_hash()});
    return catalog;
}

static void check_formats() {
    for (int64_t size : {int64_t{17}, (int64_t{1} << 32) + 17}) {
        writ::Meta meta{9, size, empty_hash()};
        auto bytes = writ::frame(meta);
        auto decoded = writ::decode_frame(bytes.data(), bytes.size());
        require(decoded && writ::same(*decoded, meta), size <= MAXDWORD ? "old public metadata round-trips" : "wide public metadata preserves both size words");
    }
    Catalog catalog{{"small", {1, 1, 17, empty_hash()}}};
    Temporary old(fs::temp_directory_path());
    encode(old.handle, catalog);
    require(CatalogReader(old.handle).text(8) == "WRITDIR1" && decode(old.handle).at("small").size == 17, "old directory framing round-trips");
    uint64_t wide = (uint64_t{1} << 32) + 17;
    catalog["large"] = {1, 2, wide, empty_hash()};
    Temporary newer(fs::temp_directory_path());
    encode(newer.handle, catalog);
    require(CatalogReader(newer.handle).text(8) == "WRITDIR2" && decode(newer.handle).at("large").size == wide, "wide catalog preserves both words");
    Temporary large(fs::temp_directory_path());
    auto entries = large_catalog();
    auto length = encode(large.handle, entries);
    require(length > preferred_part_size && decode(large.handle).size() == entries.size(),
            "32768 entries round-trip across the former catalog and single-upload boundaries");
    Catalog baseline{{"original", {1, 1, 5, empty_hash()}}};
    // A held destination excludes replacement. Retry with the same observations.
    Temporary checkpoint(fs::temp_directory_path());
    bool failed = false;
    try { persist_adoptions(checkpoint.path, baseline, entries); } catch (const writ::Error&) { failed = true; }
    require(failed && baseline.size() == 1, "failed bulk adoption preserves the acknowledged baseline");
    checkpoint.close();
    persist_adoptions(checkpoint.path, baseline, entries);
    auto disk = writ::open(checkpoint.path, GENERIC_READ, FILE_SHARE_READ);
    require(baseline.size() == entries.size() + 1 && decode(disk).size() == baseline.size(), "one checkpoint retains all adopted entries and the existing baseline");
    auto invalid = [](const std::string& bytes) {
        Temporary stage(fs::temp_directory_path());
        writ::write_exact(stage.handle, bytes.data(), static_cast<DWORD>(bytes.size()));
        try { decode(stage.handle); } catch (const writ::Error&) { return true; }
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
    auto reject = [](const Catalog&) { throw writ::Error("test publication rejected", ERROR_WRITE_FAULT); };
    try { update_catalog(catalog, "small", Snapshot{}, reject); } catch (const writ::Error&) {}
    try { update_catalog(catalog, "new", Snapshot{}, reject); } catch (const writ::Error&) {}
    require(catalog.size() == 2 && catalog.at("small").size == 17, "failed replacement and insertion restore the last catalog");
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
static void check_namespace(const fs::path& package) {
    Monitor names(writ::canonical(package), L"directory-namespace.mjs");
    for (unsigned i = 0; i < 4097; ++i)
        namespace_record(names, "ENTRY", "file-" + std::to_string(i), {1, 1, 0, empty_hash()});
    std::string component(250, 'x'), path = component;
    for (unsigned i = 0; i < 8; ++i) path += "/" + component;
    namespace_record(names, "ENTRY", path, {0, 1, 0, empty_hash()});
    require(names.require("END").value == 4098, "private Bend monitor validates a large listing and a deeply nested tombstone");
    auto alias = names.call("SET", 1, 1, 0, namespace_key(relative_path("FILE-4096")) + ":" + empty_hash());
    require(!alias.ok, "an alias in the last indexed entry still requires its exact successor revision");
}
// Exercise the signed production transport against the smoke suite's disposable
// loopback fixture. Reuse its existing Credential Manager and TLS setup.
static void check_catalog_s3(const std::string& endpoint) {
    if (endpoint.rfind("https://localhost:", 0) != 0) throw writ::Error("Loopback fixture required", ERROR_INVALID_PARAMETER);
    S3 storage(Connection{endpoint, "writ-test", "writ", "auto"});
    Temporary previous(fs::temp_directory_path());
    auto observed = storage.get_manifest(previous.handle);
    require(observed.status == 404 || (observed.status == 200 && !observed.etag.empty()), "read fixture manifest precondition");
    auto entries = large_catalog();
    Temporary first(fs::temp_directory_path());
    auto length = encode(first.handle, entries);
    auto published = storage.put_manifest(first.handle, length, observed.etag);
    require(published.status == 200 && !published.etag.empty(), "multipart catalog publication returns the completion ETag");
    entries.begin()->second.version = 2;
    Temporary second(fs::temp_directory_path());
    auto updated_length = encode(second.handle, entries);
    auto updated = storage.put_manifest(second.handle, updated_length, published.etag);
    require(updated.status == 200 && updated.etag != published.etag, "multipart catalog replacement uses the observed ETag");
    require(storage.put_manifest(first.handle, length, published.etag).status == 412, "stale multipart completion loses the race");
    require(storage.put_manifest(first.handle, length, "").status == 412, "create-only multipart completion preserves an existing catalog");
    Temporary downloaded(fs::temp_directory_path());
    auto received = storage.get_manifest(downloaded.handle);
    auto actual = decode(downloaded.handle);
    require(received.status == 200 && received.etag == updated.etag && received.bytes == updated_length &&
            actual.size() == entries.size() && actual.begin()->second.version == 2 &&
            writ::file_digest(downloaded.handle, 0, received.bytes) == writ::file_digest(second.handle, 0, updated_length),
            "fresh download preserves every byte of the winning catalog");
}
int wmain(int argc, wchar_t** argv) {
    try {
        if (argc == 3 && std::wstring(argv[1]) == L"--namespace") { check_namespace(argv[2]); return 0; }
        if (argc == 3 && std::wstring(argv[1]) == L"--catalog-s3") { check_catalog_s3(utf8(argv[2])); return 0; }
        if (argc != 2) throw writ::Error("Pass a new disposable directory or --formats", ERROR_INVALID_PARAMETER);
        check_formats();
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
