// Native framing, transport and OS exclusion checks.
#include "directory.hpp"
#include "multipart.hpp"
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
static void check_formats() {
    for (int64_t size : {int64_t{17}, (int64_t{1} << 32) + 17}) {
        writ::Meta meta{9, size, empty_hash()};
        auto bytes = writ::frame(meta);
        auto decoded = writ::decode_frame(bytes.data(), bytes.size());
        require(decoded && writ::same(*decoded, meta), size <= MAXDWORD ? "old public metadata round-trips" : "wide public metadata preserves both size words");
    }
    Catalog catalog{{"small", {1, 1, 17, empty_hash()}}};
    auto old = encode(catalog);
    require(old[7] == '1' && decode(old).at("small").size == 17, "old directory framing round-trips");
    uint64_t wide = (uint64_t{1} << 32) + 17;
    catalog["large"] = {1, 2, wide, empty_hash()};
    auto newer = encode(catalog);
    require(newer[7] == '2' && decode(newer).at("large").size == wide, "wide catalog preserves both words");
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
int wmain(int argc, wchar_t** argv) {
    try {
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
