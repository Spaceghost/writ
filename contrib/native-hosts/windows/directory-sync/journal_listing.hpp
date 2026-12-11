#pragma once
#include "multipart.hpp"
#include <vector>

namespace writ_sync {
struct ListedEdit { std::string key, etag; };
struct EditListing { std::vector<ListedEdit> entries; std::string next; };

inline std::string unescape_key(const std::string& text) {
    auto digit = [](char c) -> unsigned {
        if (c >= '0' && c <= '9') return c - '0';
        if (c >= 'A' && c <= 'F') return c - 'A' + 10;
        if (c >= 'a' && c <= 'f') return c - 'a' + 10;
        throw writ::Error("Invalid escaped S3 key", ERROR_INVALID_DATA);
    };
    std::string out;
    for (size_t i = 0; i < text.size(); ++i) {
        if (text[i] != '%') out += text[i];
        else {
            if (text.size() - i < 3) throw writ::Error("Truncated escaped S3 key", ERROR_INVALID_DATA);
            out += static_cast<char>((digit(text[i+1]) << 4) | digit(text[i+2]));
            i += 2;
        }
    }
    return out;
}

// ListObjectsV2 returns at most 1,000 keys per page. Parse from disk so XML
// escaping and opaque continuation tokens need no application response-size cap.
inline EditListing read_edit_listing(const fs::path& file, const std::string& prefix) {
    using Microsoft::WRL::ComPtr;
    ComPtr<IStream> input;
    writ::hr(SHCreateStreamOnFileEx(file.c_str(), STGM_READ | STGM_SHARE_DENY_WRITE, 0, FALSE, nullptr, input.GetAddressOf()), "Open S3 listing");
    ComPtr<IXmlReader> xml;
    writ::hr(CreateXmlReader(__uuidof(IXmlReader), reinterpret_cast<void**>(xml.GetAddressOf()), nullptr), "S3 listing reader");
    writ::hr(xml->SetProperty(XmlReaderProperty_DtdProcessing, DtdProcessing_Prohibit), "Disable listing DTDs");
    writ::hr(xml->SetInput(input.Get()), "Read S3 listing");
    EditListing result;
    std::wstring truncated, token, key, etag;
    std::wstring* field = nullptr;
    unsigned depth = 0;
    bool contents = false;
    XmlNodeType type;
    HRESULT status;
    while ((status = xml->Read(&type)) == S_OK) {
        UINT length;
        const wchar_t* value;
        if (type == XmlNodeType_Element) {
            writ::hr(xml->GetLocalName(&value, &length), "S3 listing element");
            std::wstring_view name(value, length);
            if ((!depth && name != L"ListBucketResult") || field) throw writ::Error("Invalid S3 listing element", ERROR_INVALID_DATA);
            if (depth == 1 && name == L"Contents") {
                if (xml->IsEmptyElement()) throw writ::Error("Empty S3 listing entry", ERROR_INVALID_DATA);
                contents = true; key.clear(); etag.clear();
            } else {
                if (depth == 1 && name == L"IsTruncated") field = &truncated;
                if (depth == 1 && name == L"NextContinuationToken") field = &token;
                if (contents && depth == 2 && name == L"Key") field = &key;
                if (contents && depth == 2 && name == L"ETag") field = &etag;
                if (field && (!field->empty() || xml->IsEmptyElement())) throw writ::Error("Invalid S3 listing field", ERROR_INVALID_DATA);
            }
            if (!xml->IsEmptyElement()) ++depth;
        } else if (type == XmlNodeType_EndElement) {
            if (!depth) throw writ::Error("Unbalanced S3 listing", ERROR_INVALID_DATA);
            --depth;
            if (field && field->empty()) throw writ::Error("Empty S3 listing field", ERROR_INVALID_DATA);
            field = nullptr;
            if (contents && depth == 1) {
                auto full = unescape_key(utf8(key));
                if (etag.empty() || full.compare(0, prefix.size(), prefix) || result.entries.size() == 1000)
                    throw writ::Error("Unexpected S3 listing entry", ERROR_INVALID_DATA);
                result.entries.push_back({full.substr(prefix.size()), utf8(etag)});
                contents = false;
            }
        } else if (field && (type == XmlNodeType_Text || type == XmlNodeType_CDATA)) {
            writ::hr(xml->GetValue(&value, &length), "S3 listing value");
            field->append(value, length);
        }
    }
    writ::hr(status, "Malformed S3 listing");
    if ((truncated != L"true" && truncated != L"false") || (truncated == L"true") != !token.empty() ||
        (!token.empty() && result.entries.empty())) throw writ::Error("Incomplete S3 listing", ERROR_INVALID_DATA);
    result.next = utf8(token);
    return result;
}
} // namespace writ_sync
