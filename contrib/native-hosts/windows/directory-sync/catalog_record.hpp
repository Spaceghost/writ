#pragma once
#include "index.hpp"
#include <string_view>

namespace writ_sync {
// An extended Windows path fits in 32,767 UTF-16 units. A unit contributes
// at most three UTF-8 bytes, including members of surrogate pairs.
constexpr size_t windows_path_units = 32767;
constexpr size_t max_encoded_path = 3 * windows_path_units;

inline bool catalog_digest(std::string_view value) {
    return value.size() == 64 && value.find_first_not_of("0123456789abcdef") == value.npos;
}
inline uint32_t little_word(const char* data) {
    auto bytes = reinterpret_cast<const unsigned char*>(data);
    return uint32_t(bytes[0]) | uint32_t(bytes[1]) << 8 | uint32_t(bytes[2]) << 16 | uint32_t(bytes[3]) << 24;
}
inline void append_word(std::string& out, uint32_t value) {
    for (unsigned i = 0; i < 4; ++i) out.push_back(static_cast<char>(value >> (i * 8)));
}
template<class Reader> Snapshot read_snapshot(Reader& input, bool wide) {
    Snapshot value;
    value.kind = input.word();
    value.version = input.word();
    value.size = input.word();
    if (wide) value.size |= uint64_t(input.word()) << 32;
    value.hash = input.text(64);
    return value;
}
inline void append_snapshot(std::string& out, const Snapshot& value, bool wide) {
    append_word(out, value.kind);
    append_word(out, value.version);
    append_word(out, static_cast<uint32_t>(value.size));
    if (wide) append_word(out, static_cast<uint32_t>(value.size >> 32));
    out += value.hash;
}
} // namespace writ_sync
