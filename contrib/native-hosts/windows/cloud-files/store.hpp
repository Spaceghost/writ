#pragma once
#include "../../public_meta.hpp"
#include "../file_stream.hpp"

namespace writ {
inline Meta decode(const void* data, size_t length) {
    auto result = decode_frame(static_cast<const unsigned char*>(data), length);
    if (!result) throw Error("Invalid version metadata", ERROR_INVALID_DATA);
    return *result;
}
inline Meta read_meta(const fs::path& path) {
    auto file = open(path, GENERIC_READ, FILE_SHARE_READ);
    auto bytes = read_record(file, wide_frame);
    return decode(bytes.data(), bytes.size());
}
inline void save_meta(const fs::path& path, const Meta& m) {
    auto bytes = frame(m);
    atomic_file(path, bytes.data(), static_cast<DWORD>(bytes.size()));
}

class Store {
public:
    fs::path path;
    explicit Store(fs::path p) : path(std::move(p)) {}
    Handle lock() const { return open(path / L"store.lock", GENERIC_READ | GENERIC_WRITE, 0, OPEN_ALWAYS); }
    Meta head() const { return read_meta(path / L"head"); }
    fs::path version_path(DWORD n) const { return path / ("version-" + std::to_string(n)); }
    struct Version { Handle file; uint64_t start; Meta identity; };
    Version open_version(const Meta& m) const {
        auto file = open(version_path(m.version), GENERIC_READ, FILE_SHARE_READ);
        uint64_t start = 0;
        if (static_cast<uint64_t>(m.size) <= MAXDWORD) {
            std::array<unsigned char, short_frame> bytes;
            read_exact(file, bytes.data(), static_cast<DWORD>(bytes.size()));
            if (!same(decode(bytes.data(), bytes.size()), m)) throw Error("Version metadata mismatch", ERROR_INVALID_DATA);
            start = bytes.size();
        }
        LARGE_INTEGER length;
        check(GetFileSizeEx(file, &length), "Version length");
        if (length.QuadPart < 0 || static_cast<uint64_t>(length.QuadPart) != start + static_cast<uint64_t>(m.size))
            throw Error("Version length mismatch", ERROR_INVALID_DATA);
        return {std::move(file), start, m};
    }
    void publish(const Meta& m, HANDLE snapshot) const {
        // store.lock covers the observed head, Bend's decision and the rename.
        auto target = version_path(m.version);
        if (!fs::exists(target)) {
            publish_file(target, 0, [&](HANDLE output) {
                if (static_cast<uint64_t>(m.size) <= MAXDWORD) {
                    auto bytes = frame(m);
                    write_exact(output, bytes.data(), static_cast<DWORD>(bytes.size()));
                }
                read_range(snapshot, 0, m.size, [&](const unsigned char* data, DWORD n) { write_exact(output, data, n); });
            });
        }
        auto version = open_version(m);
        LARGE_INTEGER start{};
        start.QuadPart = static_cast<LONGLONG>(version.start);
        check(SetFilePointerEx(version.file, start, nullptr, FILE_BEGIN), "Position persisted version");
        std::array<unsigned char, 65536> persisted;
        read_range(snapshot, 0, m.size, [&](const unsigned char* data, DWORD n) {
            read_exact(version.file, persisted.data(), n);
            if (memcmp(persisted.data(), data, n)) throw Error("Persisted version differs from snapshot", ERROR_CRC);
        });
        save_meta(path / L"head", m);
        if (!same(head(), m)) throw Error("Backing head readback", ERROR_WRITE_FAULT);
    }
};
} // namespace writ
