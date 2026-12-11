#pragma once
#include "../file_stream.hpp"
#include <map>

namespace writ_sync {
inline std::string empty_hash() { return "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"; }
struct Snapshot { DWORD kind = 0, version = 0; uint64_t size = 0; std::string hash = empty_hash(); };
using Catalog = std::map<std::string, Snapshot>;

// Keep the in-memory catalog at the last acknowledged publication. A failed
// update restores just the affected entry, even for a very large folder.
template<class Publish>
void update_catalog(Catalog& catalog, const std::string& path, Snapshot value, Publish publish) {
    auto [entry, inserted] = catalog.try_emplace(path);
    std::swap(entry->second, value);
    try {
        publish(catalog);
    } catch (...) {
        if (inserted) catalog.erase(entry);
        else std::swap(entry->second, value);
        throw;
    }
}

// An extended Windows path has at most 32,767 UTF-16 units. Each unit
// contributes at most three UTF-8 bytes, including members of surrogate pairs.
constexpr size_t windows_path_units = 32767;
constexpr size_t max_encoded_path = 3 * windows_path_units;

class CatalogReader {
    HANDLE file;
    std::array<char, 65536> buffer;
    size_t next = 0, end = 0;
    uint64_t left;
    void read(char* out, size_t size) {
        if (size > left) throw writ::Error("Truncated directory catalog", ERROR_INVALID_DATA);
        while (size) {
            if (next == end) {
                end = static_cast<size_t>(std::min<uint64_t>(left, buffer.size()));
                writ::read_exact(file, buffer.data(), static_cast<DWORD>(end));
                next = 0;
            }
            size_t count = std::min(size, end - next);
            std::memcpy(out, buffer.data() + next, count);
            next += count; out += count; size -= count; left -= count;
        }
    }
public:
    explicit CatalogReader(HANDLE handle) : file(handle) {
        LARGE_INTEGER size;
        writ::check(GetFileSizeEx(file, &size), "Measure directory catalog");
        left = static_cast<uint64_t>(size.QuadPart);
        writ::check(SetFilePointerEx(file, {}, nullptr, FILE_BEGIN), "Rewind directory catalog");
    }
    uint64_t remaining() const { return left; }
    uint32_t word() {
        unsigned char bytes[4];
        read(reinterpret_cast<char*>(bytes), sizeof(bytes));
        return uint32_t(bytes[0]) | uint32_t(bytes[1]) << 8 | uint32_t(bytes[2]) << 16 | uint32_t(bytes[3]) << 24;
    }
    std::string text(size_t length) {
        if (length > left) throw writ::Error("Truncated directory record", ERROR_INVALID_DATA);
        std::string result(length, '\0');
        read(result.data(), length);
        return result;
    }
};

inline Catalog decode(HANDLE file) {
    CatalogReader input(file);
    auto magic = input.text(8);
    if (magic != "WRITDIR1" && magic != "WRITDIR2" && magic != "WRITDIR3")
        throw writ::Error("Directory catalog format", ERROR_INVALID_DATA);
    const bool wide_size = magic != "WRITDIR1";
    uint64_t count = input.word();
    if (magic == "WRITDIR3") {
        count |= uint64_t(input.word()) << 32;
        if (count <= UINT32_MAX) throw writ::Error("Noncanonical directory count", ERROR_INVALID_DATA);
    }
    // A record needs a length, at least one path byte, metadata and a digest.
    const unsigned minimum_record = 4 + 1 + 12 + (wide_size ? 4 : 0) + 64;
    if (count > input.remaining() / minimum_record) throw writ::Error("Truncated directory catalog", ERROR_INVALID_DATA);
    Catalog catalog;
    bool needs_wide_size = false;
    for (uint64_t i = 0; i < count; ++i) {
        uint32_t length = input.word();
        if (!length || length > max_encoded_path) throw writ::Error("Invalid Windows path length", ERROR_BAD_PATHNAME);
        auto path = input.text(length);
        if (!catalog.empty() && path <= catalog.rbegin()->first) throw writ::Error("Noncanonical directory order", ERROR_INVALID_DATA);
        Snapshot value;
        value.kind = input.word(); value.version = input.word(); value.size = input.word();
        if (wide_size) value.size |= uint64_t(input.word()) << 32;
        needs_wide_size |= value.size > UINT32_MAX;
        value.hash = input.text(64);
        catalog.emplace_hint(catalog.end(), std::move(path), std::move(value));
    }
    if (magic == "WRITDIR2" && !needs_wide_size) throw writ::Error("Noncanonical wide directory catalog", ERROR_INVALID_DATA);
    if (input.remaining()) throw writ::Error("Trailing directory bytes", ERROR_INVALID_DATA);
    return catalog;
}

inline void append_word(std::string& out, uint32_t value) {
    for (unsigned i = 0; i < 4; ++i) out.push_back(static_cast<char>(value >> (i * 8)));
}

// The caller owns a fresh staging handle. Flush complete records in batches.
inline uint64_t encode(HANDLE file, const Catalog& catalog) {
    uint64_t count = catalog.size();
    bool wide_count = count > UINT32_MAX;
    bool wide_size = wide_count || std::any_of(catalog.begin(), catalog.end(), [](const auto& item) {
        return item.second.size > UINT32_MAX;
    });
    std::string batch = wide_count ? "WRITDIR3" : wide_size ? "WRITDIR2" : "WRITDIR1";
    append_word(batch, static_cast<uint32_t>(count));
    if (wide_count) append_word(batch, static_cast<uint32_t>(count >> 32));
    uint64_t written = 0;
    auto flush = [&] {
        writ::write_exact(file, batch.data(), static_cast<DWORD>(batch.size()));
        written += batch.size();
        batch.clear();
    };
    for (const auto& [path, value] : catalog) {
        if (path.empty() || path.size() > max_encoded_path || value.hash.size() != 64)
            throw writ::Error("Invalid directory record", ERROR_INVALID_DATA);
        append_word(batch, static_cast<uint32_t>(path.size())); batch += path;
        append_word(batch, value.kind); append_word(batch, value.version);
        append_word(batch, static_cast<uint32_t>(value.size));
        if (wide_size) append_word(batch, static_cast<uint32_t>(value.size >> 32));
        batch += value.hash;
        if (batch.size() >= 65536) flush();
    }
    flush();
    return written;
}
} // namespace writ_sync
