#pragma once
#include "connection.hpp"
#include <shlwapi.h>
#include <wrl/client.h>
#include <xmllite.h>

namespace writ_sync {
constexpr uint64_t preferred_part_size = 8ull << 20;
constexpr uint64_t max_parts = 10000, max_part_size = 5ull << 30;
constexpr uint64_t max_s3_object = max_parts * max_part_size;
inline uint64_t multipart_part_size(uint64_t size) {
    // Round up so the last byte always fits in S3's 10,000th part.
    uint64_t part = std::max(preferred_part_size, size / max_parts + (size % max_parts != 0));
    if (part > max_part_size) throw writ::Error("File exceeds S3 multipart limits", ERROR_FILE_TOO_LARGE);
    return part;
}
inline std::string xml_text(const std::string& value) {
    std::string out;
    for (char c : value) {
        switch (c) {
        case '&': out += "&amp;"; break;
        case '<': out += "&lt;"; break;
        case '>': out += "&gt;"; break;
        default: out += c;
        }
    }
    return out;
}
// Only a direct child of the expected success document supplies an upload ID or ETag.
inline std::string xml_field(const Bytes& body, const wchar_t* root, const wchar_t* field) {
    using Microsoft::WRL::ComPtr;
    ComPtr<IStream> input;
    // CompleteMultipartUpload can send keep-alive whitespace before the XML declaration.
    auto first = std::find_if_not(body.begin(), body.end(), [](unsigned char c){ return c == ' ' || c == '\r' || c == '\n' || c == '\t'; });
    if (first == body.end()) throw writ::Error("Empty S3 XML response", ERROR_INVALID_DATA);
    input.Attach(SHCreateMemStream(&*first, static_cast<UINT>(body.end() - first)));
    if (!input) throw writ::Error("S3 XML input", ERROR_OUTOFMEMORY);
    ComPtr<IXmlReader> reader;
    writ::hr(CreateXmlReader(__uuidof(IXmlReader), reinterpret_cast<void**>(reader.GetAddressOf()), nullptr), "S3 XML reader");
    writ::hr(reader->SetProperty(XmlReaderProperty_DtdProcessing, DtdProcessing_Prohibit), "Disable DTDs");
    writ::hr(reader->SetInput(input.Get()), "S3 XML input");
    bool reading = false, seen = false;
    std::wstring result;
    XmlNodeType type;
    HRESULT status;
    while ((status = reader->Read(&type)) == S_OK) {
        UINT depth, count;
        const wchar_t* text;
        writ::hr(reader->GetDepth(&depth), "S3 XML depth");
        if (type == XmlNodeType_Element) {
            writ::hr(reader->GetLocalName(&text, &count), "S3 XML element");
            std::wstring name(text, count);
            if ((!depth && name != root) || (reading && depth > 1))
                throw writ::Error("Unexpected S3 XML result", ERROR_INVALID_DATA);
            if (depth == 1) {
                reading = name == field;
                if (reading && seen) throw writ::Error("Duplicate S3 XML field", ERROR_INVALID_DATA);
                seen = seen || reading;
            }
        } else if (type == XmlNodeType_EndElement && depth == 1) {
            reading = false;
        } else if (reading && depth == 2 && (type == XmlNodeType_Text || type == XmlNodeType_CDATA)) {
            writ::hr(reader->GetValue(&text, &count), "S3 XML field");
            result.append(text, count);
        }
    }
    writ::hr(status, "Malformed S3 XML response");
    if (result.empty()) throw writ::Error("Missing S3 XML field", ERROR_INVALID_DATA);
    return utf8(result);
}
} // namespace writ_sync
