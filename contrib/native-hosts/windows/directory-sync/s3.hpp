#pragma once
#include "../file_stream.hpp"
#include "journal_listing.hpp"
#include <winhttp.h>
#include <map>
#include <charconv>
#include <string_view>

namespace writ_sync {
struct HttpHandle {
    HINTERNET value = nullptr;
    explicit HttpHandle(HINTERNET h) : value(h) { writ::check(h != nullptr, "S3 HTTP handle"); }
    ~HttpHandle() { if (value) WinHttpCloseHandle(value); }
    HttpHandle(const HttpHandle&) = delete;
    HttpHandle& operator=(const HttpHandle&) = delete;
};
inline Bytes hmac(const Bytes& key, const std::string& data) {
    BCRYPT_ALG_HANDLE algorithm = nullptr; BCRYPT_HASH_HANDLE hash = nullptr;
    NTSTATUS result = BCryptOpenAlgorithmProvider(&algorithm, BCRYPT_SHA256_ALGORITHM, nullptr, BCRYPT_ALG_HANDLE_HMAC_FLAG);
    if (result < 0) throw writ::Error("SHA-256 HMAC provider", static_cast<DWORD>(result));
    result = BCryptCreateHash(algorithm, &hash, nullptr, 0, const_cast<PUCHAR>(key.data()), static_cast<ULONG>(key.size()), 0);
    Bytes digest(32);
    if (result >= 0) result = BCryptHashData(hash, reinterpret_cast<PUCHAR>(const_cast<char*>(data.data())), static_cast<ULONG>(data.size()), 0);
    if (result >= 0) result = BCryptFinishHash(hash, digest.data(), static_cast<ULONG>(digest.size()), 0);
    if (hash) BCryptDestroyHash(hash); BCryptCloseAlgorithmProvider(algorithm, 0);
    if (result < 0) throw writ::Error("SHA-256 HMAC", static_cast<DWORD>(result));
    return digest;
}
inline std::string uri(const std::string& path, bool keep_slashes = true) {
    constexpr char digits[] = "0123456789ABCDEF";
    std::string result;
    for (unsigned char c : path) {
        if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
            c == '-' || c == '_' || c == '.' || c == '~' || (keep_slashes && c == '/')) result += static_cast<char>(c);
        else { result += '%'; result += digits[c >> 4]; result += digits[c & 15]; }
    }
    return result;
}
inline std::string authorization(const Credentials& credentials, const std::string& region,
    const std::string& method, const std::string& resource, const std::string& query, const std::string& timestamp,
    const std::string& payload, const std::map<std::string, std::string>& headers) {
    credentials.validate();
    std::string canonical_headers, signed_headers;
    for (const auto& [name, value] : headers) {
        if (!signed_headers.empty()) signed_headers += ';'; signed_headers += name;
        canonical_headers += name + ":" + value + "\n";
    }
    std::string canonical = method + "\n" + resource + "\n" + query + "\n" + canonical_headers + "\n" + signed_headers + "\n" + payload;
    std::string date = timestamp.substr(0, 8), scope = date + "/" + region + "/s3/aws4_request";
    std::string to_sign = "AWS4-HMAC-SHA256\n" + timestamp + "\n" + scope + "\n" + writ::digest(canonical.data(), canonical.size());
    Bytes key{'A','W','S','4'}; key.insert(key.end(), credentials.secret.begin(), credentials.secret.end());
    for (const auto& part : {date, region, std::string("s3"), std::string("aws4_request")}) {
        auto next = hmac(key, part); SecureZeroMemory(key.data(), key.size()); key = std::move(next);
    }
    auto signature = hmac(key, to_sign); SecureZeroMemory(key.data(), key.size());
    return "AWS4-HMAC-SHA256 Credential=" + credentials.access + "/" + scope +
        ", SignedHeaders=" + signed_headers + ", Signature=" + writ::hex(signature.data(), signature.size());
}
// Both WinHTTP and the staging file report the number of bytes accepted.
template<class Write>
void write_body(const unsigned char* block, DWORD size, const char* error, Write write) {
    while (size) {
        DWORD written = 0;
        writ::check(write(block, size, &written), error);
        if (!written || written > size) throw writ::Error(error, ERROR_WRITE_FAULT);
        block += written;
        size -= written;
    }
}
inline void require_etag(const std::string& tag) {
    if (tag.size() < 2 || tag.front() != '"' || tag.back() != '"' ||
        !std::all_of(tag.begin() + 1, tag.end() - 1, [](unsigned char c) { return c >= 33 && c <= 126 && c != '"'; }))
        throw writ::Error("S3 requires one exact strong ETag", ERROR_INVALID_DATA);
}
struct HttpResult { DWORD status = 0; std::string etag; Bytes body; uint64_t bytes = 0; };
class S3 {
    Connection config;
    Credentials credentials;
    std::wstring host;
    INTERNET_PORT port = 0;
    std::string authority;
    HttpHandle session;
    static std::string header(HINTERNET request, const wchar_t* name) {
        DWORD size = 0;
        if (!WinHttpQueryHeaders(request, WINHTTP_QUERY_CUSTOM, name, nullptr, &size, WINHTTP_NO_HEADER_INDEX)) {
            DWORD error = GetLastError();
            if (error == ERROR_WINHTTP_HEADER_NOT_FOUND) return {};
            if (error != ERROR_INSUFFICIENT_BUFFER) throw writ::Error("S3 response header", error);
        }
        if (!size) return {};
        std::wstring value(size / sizeof(wchar_t), L'\0');
        writ::check(WinHttpQueryHeaders(request, WINHTTP_QUERY_CUSTOM, name, value.data(), &size, WINHTTP_NO_HEADER_INDEX),
                    "Read S3 response header");
        value.resize(size / sizeof(wchar_t));
        return utf8(value);
    }
public:
    explicit S3(Connection connection) : config(std::move(connection)), credentials(Credentials::load(config)),
        session(WinHttpOpen(L"Writ/0.1", WINHTTP_ACCESS_TYPE_AUTOMATIC_PROXY, WINHTTP_NO_PROXY_NAME, WINHTTP_NO_PROXY_BYPASS, 0)) {
        config.validate(); credentials.validate();
        auto endpoint = utf16(config.endpoint);
        URL_COMPONENTS parts{}; parts.dwStructSize = sizeof(parts);
        parts.dwHostNameLength = parts.dwUrlPathLength = parts.dwExtraInfoLength = parts.dwUserNameLength = parts.dwPasswordLength = static_cast<DWORD>(-1);
        writ::check(WinHttpCrackUrl(endpoint.c_str(), static_cast<DWORD>(endpoint.size()), 0, &parts), "Parse S3 endpoint");
        if (parts.nScheme != INTERNET_SCHEME_HTTPS || !parts.dwHostNameLength || parts.dwUserNameLength || parts.dwPasswordLength ||
            parts.dwExtraInfoLength || (parts.dwUrlPathLength && std::wstring(parts.lpszUrlPath, parts.dwUrlPathLength) != L"/"))
            throw writ::Error("Use an HTTPS S3 endpoint without a path or embedded credentials", ERROR_INVALID_PARAMETER);
        host.assign(parts.lpszHostName, parts.dwHostNameLength); port = parts.nPort;
        CharLowerBuffW(host.data(), static_cast<DWORD>(host.size())); authority = utf8(host);
        if (port != INTERNET_DEFAULT_HTTPS_PORT) authority += ":" + std::to_string(port);
        writ::check(WinHttpSetTimeouts(session.value, 5000, 10000, 20000, 20000), "S3 timeouts");
        DWORD protocols = WINHTTP_FLAG_SECURE_PROTOCOL_TLS1_2;
        writ::check(WinHttpSetOption(session.value, WINHTTP_OPTION_SECURE_PROTOCOLS, &protocols, sizeof(protocols)), "S3 TLS protocol");
    }
private:
    struct FilePart { HANDLE handle; uint64_t start, length; std::string hash; };
    struct Request {
        std::string query, condition;
        bool create_only = false;
        bool bucket_request = false;
        const Bytes* body = nullptr;
        std::optional<FilePart> upload;
        HANDLE download = INVALID_HANDLE_VALUE;
        uint64_t expected = 0;
    };
    HttpResult request(const char* method, const std::string& key, const Request& options) {
        auto object_key = config.object_key(key);
        if ((!options.bucket_request && (object_key.size() > s3_key_bytes || key.empty() || key.front() == '/')) ||
            (options.body && options.body->size() > MAXDWORD))
            throw writ::Error("S3 key or control body too long", ERROR_INVALID_PARAMETER);
        auto resource = uri("/" + config.bucket + (options.bucket_request ? "/" : "/" + object_key));
        SYSTEMTIME now; GetSystemTime(&now); char timestamp[32];
        sprintf_s(timestamp, "%04u%02u%02uT%02u%02u%02uZ", now.wYear, now.wMonth, now.wDay, now.wHour, now.wMinute, now.wSecond);
        const auto& upload = options.upload;
        uint64_t size = upload ? upload->length : (options.body ? options.body->size() : 0);
        std::string payload = upload ? upload->hash : writ::digest(options.body ? options.body->data() : nullptr, static_cast<size_t>(size));
        if (payload.size() != 64 || !std::all_of(payload.begin(), payload.end(), [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); }))
            throw writ::Error("S3 payload digest", ERROR_INVALID_PARAMETER);
        std::map<std::string, std::string> headers{{"host", authority}, {"x-amz-content-sha256", payload}, {"x-amz-date", timestamp}};
        if (!credentials.token.empty()) headers["x-amz-security-token"] = credentials.token;
        if (options.create_only) headers["if-none-match"] = "*";
        if (!options.condition.empty()) {
            require_etag(options.condition);
            headers["if-match"] = options.condition;
        }
        std::string signed_header = authorization(credentials, config.region, method, resource, options.query, timestamp, payload, headers);
        HttpHandle connection(WinHttpConnect(session.value, host.c_str(), port, 0));
        auto verb = utf16(method), path = utf16(options.query.empty() ? resource : resource + "?" + options.query);
        HttpHandle request(WinHttpOpenRequest(connection.value, verb.c_str(), path.c_str(), nullptr,
            WINHTTP_NO_REFERER, WINHTTP_DEFAULT_ACCEPT_TYPES, WINHTTP_FLAG_SECURE | WINHTTP_FLAG_ESCAPE_DISABLE));
        DWORD redirect = WINHTTP_OPTION_REDIRECT_POLICY_NEVER, disable = WINHTTP_DISABLE_COOKIES, auth = WINHTTP_AUTOLOGON_SECURITY_LEVEL_HIGH;
        writ::check(WinHttpSetOption(request.value, WINHTTP_OPTION_REDIRECT_POLICY, &redirect, sizeof(redirect)), "Disable S3 redirects");
        writ::check(WinHttpSetOption(request.value, WINHTTP_OPTION_DISABLE_FEATURE, &disable, sizeof(disable)), "Disable S3 cookies");
        writ::check(WinHttpSetOption(request.value, WINHTTP_OPTION_AUTOLOGON_POLICY, &auth, sizeof(auth)), "Disable automatic Windows authentication");
        std::string fields = "Authorization: " + signed_header + "\r\n";
        for (const auto& [name, value] : headers) fields += name + ": " + value + "\r\n";
        DWORD total = static_cast<DWORD>(size);
        if (size > MAXDWORD) {
            fields += "Content-Length: " + std::to_string(size) + "\r\n";
            total = WINHTTP_IGNORE_REQUEST_TOTAL_LENGTH;
        }
        auto wide_headers = utf16(fields);
        BOOL sent = WinHttpSendRequest(request.value, wide_headers.c_str(), static_cast<DWORD>(wide_headers.size()),
            WINHTTP_NO_REQUEST_DATA, 0, total, 0);
        DWORD send_error = GetLastError();
        SecureZeroMemory(fields.data(), fields.size()); SecureZeroMemory(wide_headers.data(), wide_headers.size() * sizeof(wchar_t));
        if (!sent) throw writ::Error("Send S3 request", send_error);
        auto send = [&](const unsigned char* bytes, DWORD count) {
            write_body(bytes, count, "Upload S3 bytes", [&](const void* data, DWORD length, DWORD* written) {
                return WinHttpWriteData(request.value, data, length, written);
            });
        };
        if (upload) writ::read_range(upload->handle, upload->start, upload->length, send);
        else if (options.body) send(options.body->data(), static_cast<DWORD>(size));
        writ::check(WinHttpReceiveResponse(request.value, nullptr), "Receive S3 response");
        HttpResult result; DWORD status_size = sizeof(result.status);
        writ::check(WinHttpQueryHeaders(request.value, WINHTTP_QUERY_STATUS_CODE | WINHTTP_QUERY_FLAG_NUMBER,
            WINHTTP_HEADER_NAME_BY_INDEX, &result.status, &status_size, WINHTTP_NO_HEADER_INDEX), "S3 status");
        result.etag = header(request.value, L"ETag");
        if (result.status >= 300) return result;
        bool to_file = options.download != INVALID_HANDLE_VALUE && result.status == 200;
        std::optional<uint64_t> declared;
        if (to_file) {
            auto field = header(request.value, L"Content-Length");
            if (!field.empty()) {
                uint64_t length;
                auto parsed = std::from_chars(field.data(), field.data() + field.size(), length);
                if (parsed.ec != std::errc{} || parsed.ptr != field.data() + field.size() || length > options.expected)
                    throw writ::Error("Invalid S3 download length", ERROR_INVALID_DATA);
                declared = length;
            }
        }
        // Only successful S3 control XML is buffered. Completion may send
        // arbitrary leading keep-alive whitespace while the object is assembled.
        constexpr size_t xml_budget = 4 * 1024 * 1024;
        std::array<unsigned char, 65536> block;
        for (;;) {
            DWORD got = 0;
            writ::check(WinHttpReadData(request.value, block.data(), static_cast<DWORD>(block.size()), &got), "Read S3 response");
            if (!got) break;
            if (to_file) {
                if (got > declared.value_or(options.expected) - result.bytes)
                    throw writ::Error("S3 response exceeds expected size", ERROR_FILE_TOO_LARGE);
                writ::write_exact(options.download, block.data(), got);
            } else if (std::string_view(method) == "POST") {
                auto first = block.begin(), last = first + got;
                if (result.body.empty()) first = std::find_if_not(first, last, [](unsigned char c) {
                    return c == ' ' || c == '\r' || c == '\n' || c == '\t';
                });
                if (static_cast<size_t>(last - first) > xml_budget - result.body.size())
                    throw writ::Error("S3 control XML exceeds the parser budget", ERROR_INVALID_DATA);
                result.body.insert(result.body.end(), first, last);
            }
            result.bytes += got;
        }
        if (declared && result.bytes != *declared) throw writ::Error("Truncated S3 download", ERROR_HANDLE_EOF);
        return result;
    }
public:
    HttpResult get_manifest(HANDLE target) {
        auto result = download("manifest.writ", target, max_s3_object);
        if (result.status == 200) require_etag(result.etag);
        return result;
    }
    // The migration probe uses the previous client's conditional multipart write.
    HttpResult put_legacy_manifest(HANDLE file, uint64_t size, const std::string& etag) {
        auto result = upload("manifest.writ", file, size, etag, {});
        if (result.status == 200) require_etag(result.etag);
        return result;
    }
    HttpResult get_page(const std::string& digest, HANDLE target, uint64_t bound) {
        return download("catalog/" + digest, target, bound);
    }
    HttpResult create_page(const std::string& digest, const std::string& bytes) {
        return put_metadata("catalog/" + digest, bytes, {});
    }
    HttpResult put_checkpoint(const std::string& bytes, const std::string& etag) {
        auto result = put_metadata("manifest.writ", bytes, etag);
        if (result.status == 200) require_etag(result.etag);
        return result;
    }
    void confirm_epoch(const std::string& etag) {
        Request options;
        options.condition = etag;
        auto result = request("HEAD", "manifest.writ", options);
        if (result.status != 200 || result.etag != etag) throw writ::Error("Directory checkpoint changed; reread the journal", result.status == 200 ? 412 : result.status);
    }
    HttpResult create_edit(const std::string& key, const std::string& bytes) {
        auto result = put_metadata(key, bytes, {});
        if (result.status == 200) require_etag(result.etag);
        return result;
    }
    HttpResult get_edit(const std::string& key, HANDLE file, uint64_t bound) { return download(key, file, bound); }
    std::string edit_prefix(const std::string& key) const { return config.object_key(key); }
    void list_edits(const std::string& prefix, const std::string& token, HANDLE target) {
        Request options;
        options.bucket_request = true;
        if (!token.empty()) options.query = "continuation-token=" + uri(token, false) + "&";
        options.query += "encoding-type=url&list-type=2&prefix=" + uri(edit_prefix(prefix), false);
        options.download = target;
        options.expected = UINT64_MAX;
        auto result = request("GET", "", options);
        if (result.status != 200) throw writ::Error("Cannot list the S3 directory journal", result.status);
    }
    HttpResult get_object(const std::string& hash, HANDLE target, uint64_t size) {
        return download("objects/" + hash, target, size);
    }
    HttpResult put_object(HANDLE file, uint64_t size, const std::string& hash) {
        return upload("objects/" + hash, file, size, {}, hash);
    }
private:
    HttpResult put_metadata(const std::string& key, const std::string& bytes, const std::string& etag) {
        Bytes body(bytes.begin(), bytes.end());
        Request options;
        options.body = &body;
        options.create_only = etag.empty();
        options.condition = etag;
        return request("PUT", key, options);
    }
    HttpResult download(const std::string& key, HANDLE file, uint64_t bound) {
        Request options;
        options.download = file;
        options.expected = bound;
        return request("GET", key, options);
    }
    HttpResult upload(const std::string& key, HANDLE file, uint64_t size,
                      const std::string& etag, const std::string& known_hash) {
        // The condition belongs on the operation that makes the new bytes visible.
        Request publish;
        publish.create_only = etag.empty();
        publish.condition = etag;
        if (size <= preferred_part_size) {
            publish.upload = FilePart{file, 0, size, known_hash.empty() ? writ::file_digest(file, 0, size) : known_hash};
            return request("PUT", key, publish);
        }
        const uint64_t part_size = multipart_part_size(size);
        Request initiate;
        initiate.query = "uploads=";
        auto created = request("POST", key, initiate);
        if (created.status != 200) return created;
        auto id = xml_field(created.body, L"InitiateMultipartUploadResult", L"UploadId");
        const std::string session_query = "uploadId=" + uri(id, false);
        try {
            std::string parts = "<CompleteMultipartUpload>";
            unsigned number = 1;
            for (uint64_t start = 0; start < size; ++number) {
                uint64_t count = std::min(part_size, size - start);
                Request part;
                part.query = "partNumber=" + std::to_string(number) + "&" + session_query;
                part.upload = FilePart{file, start, count, writ::file_digest(file, start, count)};
                auto sent = request("PUT", key, part);
                if (sent.status != 200 || sent.etag.empty()) throw writ::Error("S3 multipart part failed", sent.status);
                parts += "<Part><PartNumber>" + std::to_string(number) + "</PartNumber><ETag>" +
                         xml_text(sent.etag) + "</ETag></Part>";
                start += count;
            }
            parts += "</CompleteMultipartUpload>";
            Bytes body(parts.begin(), parts.end());
            publish.query = session_query;
            publish.body = &body;
            auto result = request("POST", key, publish);
            if (result.status == 200) {
                // S3 can report an embedded error after sending the HTTP 200.
                result.etag = xml_field(result.body, L"CompleteMultipartUploadResult", L"ETag");
                return result;
            }
            if (result.status != 412) throw writ::Error("S3 multipart completion failed", result.status);
            abort_upload(key, session_query);
            return result;
        } catch (...) {
            abort_upload(key, session_query);
            throw;
        }
    }
    void abort_upload(const std::string& key, const std::string& query) {
        try {
            Request abort;
            abort.query = query;
            auto result = request("DELETE", key, abort);
            if (result.status == 204 || result.status == 404) return;
        } catch (const std::exception&) {}
        std::cerr << "S3 could not confirm multipart cleanup for " << key << '\n';
    }

};
} // namespace writ_sync
