#pragma once
#include <algorithm>
#include <cstdint>
#include <cstring>
#include <optional>
#include <string>
#include <vector>

namespace writ {
// SHA-256 encodes the message length in 64 bits of bit count.
constexpr uint64_t sha256_max_bytes = UINT64_MAX / 8;
struct Meta {
    uint32_t version = 0;
    int64_t size = 0;
    std::string sha;
};
inline bool valid_meta(const Meta& m) {
    return m.version && m.size >= 0 && static_cast<uint64_t>(m.size) <= sha256_max_bytes && m.sha.size() == 64 &&
        std::all_of(m.sha.begin(), m.sha.end(), [](char c){ return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}
inline bool same(const Meta& a, const Meta& b) {
    return a.version == b.version && a.size == b.size && a.sha == b.sha;
}
// WRITP01 is the original 80-byte little-endian frame shared with Windows.
// WRITP02 appends the high length word. Small versions keep their original encoding.
constexpr size_t short_frame = 80, wide_frame = 84;
inline uint32_t word(const unsigned char* p) {
    return uint32_t(p[0]) | uint32_t(p[1]) << 8 | uint32_t(p[2]) << 16 | uint32_t(p[3]) << 24;
}
inline void put_word(unsigned char* p, uint32_t n) {
    for (unsigned i = 0; i < 4; ++i) p[i] = static_cast<unsigned char>(n >> (8 * i));
}
inline std::vector<unsigned char> frame(const Meta& m) {
    bool wide = static_cast<uint64_t>(m.size) > UINT32_MAX;
    std::vector<unsigned char> bytes(wide ? wide_frame : short_frame);
    std::memcpy(bytes.data(), wide ? "WRITP02" : "WRITP01", 8);
    put_word(bytes.data() + 8, m.version);
    put_word(bytes.data() + 12, static_cast<uint32_t>(m.size));
    std::memcpy(bytes.data() + 16, m.sha.data(), 64);
    if (wide) put_word(bytes.data() + short_frame, static_cast<uint32_t>(m.size >> 32));
    return bytes;
}
inline std::optional<Meta> decode_frame(const unsigned char* bytes, size_t length) {
    uint64_t size;
    if (length == short_frame && !std::memcmp(bytes, "WRITP01", 8)) {
        size = word(bytes + 12);
    } else if (length == wide_frame && !std::memcmp(bytes, "WRITP02", 8)) {
        uint32_t high = word(bytes + short_frame);
        if (!high) return std::nullopt;
        size = (uint64_t(high) << 32) | word(bytes + 12);
    } else return std::nullopt;
    if (size > sha256_max_bytes) return std::nullopt;
    Meta m{word(bytes + 8), static_cast<int64_t>(size), std::string(reinterpret_cast<const char*>(bytes + 16), 64)};
    if (!valid_meta(m)) return std::nullopt;
    return m;
}
} // namespace writ
