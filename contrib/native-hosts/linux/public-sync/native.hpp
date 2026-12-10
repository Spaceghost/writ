#pragma once
#include "../../public_meta.hpp"
#include <algorithm>
#include <array>
#include <cerrno>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <iostream>
#include <limits>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <vector>
#include <fcntl.h>
#include <openssl/evp.h>
#include <pwd.h>
#include <sys/file.h>
#include <sys/random.h>
#include <sys/stat.h>
#include <sys/statfs.h>
#include <sys/wait.h>
#include <sys/xattr.h>
#include <unistd.h>

namespace writ {
namespace fs = std::filesystem;
constexpr size_t chunk_bytes = 65536;
static_assert(sizeof(off_t) >= 8, "large-file offsets required");
struct Error : std::runtime_error {
    int code;
    Error(const char* what, int c = errno) : std::runtime_error(what), code(c ? c : EIO) {}
};
inline void check(bool ok, const char* what) { if (!ok) throw Error(what); }
struct Fd {
    int value = -1;
    explicit Fd(int n = -1) : value(n) {}
    Fd(const Fd&) = delete;
    Fd& operator=(const Fd&) = delete;
    Fd(Fd&& f) noexcept : value(f.value) { f.value = -1; }
    ~Fd() { if (value >= 0) ::close(value); }
    operator int() const { return value; }
    int release() { int n = value; value = -1; return n; }
};
inline Fd open_file(const fs::path& p, int flags, mode_t mode = 0600) {
    Fd fd(::open(p.c_str(), flags | O_CLOEXEC | O_NOFOLLOW, mode));
    check(fd.value >= 0, "open native file"); return fd;
}
inline void write_all(int fd, const void* data, size_t size) {
    auto p = static_cast<const unsigned char*>(data);
    while (size) {
        ssize_t n = ::write(fd, p, size);
        if (n < 0 && errno == EINTR) continue;
        check(n > 0, "write native file"); p += n; size -= static_cast<size_t>(n);
    }
}
inline void read_exact(int fd, void* data, size_t size, off_t offset = 0) {
    auto p = static_cast<unsigned char*>(data);
    while (size) {
        ssize_t n = ::pread(fd, p, size, offset);
        if (n < 0 && errno == EINTR) continue;
        if (!n) throw Error("short native read", EIO);
        check(n > 0, "read native file"); p += n; size -= static_cast<size_t>(n); offset += n;
    }
}
inline struct stat file_stat(int fd) {
    struct stat s{}; check(::fstat(fd, &s) == 0, "native file metadata"); return s;
}
inline off_t file_size(int fd) {
    auto s = file_stat(fd);
    if (!S_ISREG(s.st_mode) || s.st_size < 0) throw Error("regular file required", EINVAL);
    return s.st_size;
}
template<class Action>
void chunks(int fd, off_t start, off_t size, Action action) {
    if (start < 0 || size < 0 || size > std::numeric_limits<off_t>::max() - start)
        throw Error("file range exceeds native offsets", EOVERFLOW);
    std::vector<unsigned char> buffer(chunk_bytes);
    for (off_t offset = 0; offset < size;) {
        auto count = static_cast<size_t>(std::min<off_t>(buffer.size(), size - offset));
        read_exact(fd, buffer.data(), count, start + offset);
        action(buffer.data(), count, offset);
        offset += static_cast<off_t>(count);
    }
}
// Destinations are newly created or reset to zero length. Extend trailing holes at finish.
class SparseWriter {
    int fd;
    off_t start;
public:
    explicit SparseWriter(int target) : fd(target), start(::lseek(fd, 0, SEEK_CUR)) {
        check(start >= 0, "locate copy destination");
    }
    void append(const unsigned char* bytes, size_t count) {
        static constexpr std::array<unsigned char, chunk_bytes> zeros{};
        if (std::memcmp(bytes, zeros.data(), count) == 0)
            check(::lseek(fd, static_cast<off_t>(count), SEEK_CUR) >= 0, "skip zero bytes");
        else write_all(fd, bytes, count);
    }
    void finish(off_t size) {
        if (size > std::numeric_limits<off_t>::max() - start) throw Error("native file size overflow", EFBIG);
        check(::ftruncate(fd, start + size) == 0, "set copied file length");
    }
};
inline void copy_bytes(int source, off_t start, off_t size, int target) {
    SparseWriter out(target);
    chunks(source, start, size, [&](const unsigned char* bytes, size_t count, off_t) { out.append(bytes, count); });
    out.finish(size);
}
inline bool same_bytes(int source, int target, off_t target_offset, off_t size) {
    if (file_size(target) - target_offset != size) return false;
    std::vector<unsigned char> left(chunk_bytes), right(chunk_bytes);
    for (off_t offset = 0; offset < size;) {
        auto count = static_cast<size_t>(std::min<off_t>(chunk_bytes, size - offset));
        read_exact(source, left.data(), count, offset);
        read_exact(target, right.data(), count, target_offset + offset);
        if (std::memcmp(left.data(), right.data(), count)) return false;
        offset += static_cast<off_t>(count);
    }
    return true;
}
inline std::string hex(const void* input, size_t size) {
    auto p = static_cast<const unsigned char*>(input);
    static constexpr char digits[] = "0123456789abcdef";
    std::string out(size * 2, '0');
    for (size_t i = 0; i < size; ++i) { out[2*i] = digits[p[i] >> 4]; out[2*i+1] = digits[p[i] & 15]; }
    return out;
}
inline std::string digest(const void* input, size_t size) {
    unsigned char result[EVP_MAX_MD_SIZE]; unsigned int length = 0;
    if (EVP_Digest(input, size, result, &length, EVP_sha256(), nullptr) != 1 || length != 32)
        throw Error("native SHA-256 observation", EIO);
    return hex(result, length);
}
// Hash the exact range copied into the cache. A short read fails the observation.
inline std::string file_digest(int fd, off_t start, off_t size, SparseWriter* target = nullptr) {
    if (static_cast<uint64_t>(size) > sha256_max_bytes) throw Error("file exceeds SHA-256 message length", EFBIG);
    std::unique_ptr<EVP_MD_CTX, decltype(&EVP_MD_CTX_free)> ctx(EVP_MD_CTX_new(), EVP_MD_CTX_free);
    if (!ctx || EVP_DigestInit_ex(ctx.get(), EVP_sha256(), nullptr) != 1)
        throw Error("initialize file SHA-256", EIO);
    chunks(fd, start, size, [&](const unsigned char* bytes, size_t count, off_t) {
        if (EVP_DigestUpdate(ctx.get(), bytes, count) != 1) throw Error("hash file bytes", EIO);
        if (target) target->append(bytes, count);
    });
    if (target) target->finish(size);
    unsigned char result[EVP_MAX_MD_SIZE];
    unsigned int length = 0;
    if (EVP_DigestFinal_ex(ctx.get(), result, &length) != 1 || length != 32) throw Error("finish file SHA-256", EIO);
    return hex(result, length);
}
inline std::string nonce() {
    std::array<unsigned char, 16> data{}; size_t n = 0;
    while (n < data.size()) {
        ssize_t got = ::getrandom(data.data() + n, data.size() - n, 0);
        if (got < 0 && errno == EINTR) continue;
        check(got > 0, "native random bytes"); n += static_cast<size_t>(got);
    }
    return hex(data.data(), data.size());
}
inline bool inside(const fs::path& p, const fs::path& parent) {
    auto a = p.native(), b = parent.native() + "/"; return a.compare(0, b.size(), b) == 0;
}
inline fs::path account_home() {
    std::array<char, 16384> buffer{}; struct passwd entry{}, *result = nullptr;
    check(::getpwuid_r(::getuid(), &entry, buffer.data(), buffer.size(), &result) == 0 && result, "account home");
    return fs::canonical(entry.pw_dir);
}
inline fs::path canonical(const fs::path& input) {
    auto path = fs::absolute(input).lexically_normal();
    // The system home alias is resolved only at the known account root.
    std::array<char, 16384> buffer{}; struct passwd entry{}, *result = nullptr;
    check(::getpwuid_r(::getuid(), &entry, buffer.data(), buffer.size(), &result) == 0 && result, "account home");
    fs::path alias = fs::path(entry.pw_dir).lexically_normal();
    if (path == alias) path = account_home();
    else if (inside(path, alias)) path = account_home() / path.lexically_relative(alias);
    const auto text = path.native();
    if (std::any_of(text.begin(), text.end(), [](unsigned char c){ return c < 32 || c == 127; }))
        throw Error("ordinary native path required", EINVAL);
    return path;
}
inline void user_path(const fs::path& path, bool skip_leaf = false) {
    auto home = account_home();
    if (!inside(path, home)) throw Error("paths must be beneath this account's home", EACCES);
    for (auto p = skip_leaf ? path.parent_path() : path; p != home; p = p.parent_path()) {
        struct stat s{};
        if (::lstat(p.c_str(), &s) == 0) {
            if (S_ISLNK(s.st_mode) || s.st_uid != ::getuid()) throw Error("foreign or symlink path", EACCES);
        } else if (errno != ENOENT) throw Error("path inspection");
    }
}
inline void private_directory(const fs::path& path) {
    struct stat s{};
    if (::lstat(path.c_str(), &s) == 0) {
        if (!S_ISDIR(s.st_mode) || s.st_uid != ::getuid() || (s.st_mode & 0077))
            throw Error("private owned directory required", EACCES);
    } else {
        if (errno != ENOENT) throw Error("directory inspection");
        check(::mkdir(path.c_str(), 0700) == 0, "create private directory");
    }
}
inline void sync_directory(const fs::path& path) {
    auto fd = open_file(path, O_RDONLY | O_DIRECTORY); check(::fsync(fd) == 0, "flush directory");
}
inline void durable_file(const fs::path& path, const void* bytes, size_t size) {
    auto fd = open_file(path, O_WRONLY | O_CREAT | O_EXCL);
    write_all(fd, bytes, size); check(::fsync(fd) == 0, "flush native file"); sync_directory(path.parent_path());
}
struct StagingFile {
    fs::path path;
    Fd fd;
    explicit StagingFile(const fs::path& directory)
        : path(directory / ("tmp-" + nonce())), fd(open_file(path, O_WRONLY | O_CREAT | O_EXCL)) {}
    ~StagingFile() { if (!path.empty()) ::unlink(path.c_str()); }
    void replace(const fs::path& destination) {
        check(::fsync(fd) == 0, "flush staged file");
        check(::rename(path.c_str(), destination.c_str()) == 0, "publish staged file");
        path.clear();
        sync_directory(destination.parent_path());
    }
};
inline void atomic_file(const fs::path& path, const void* bytes, size_t size) {
    StagingFile stage(path.parent_path());
    write_all(stage.fd, bytes, size);
    stage.replace(path);
}
inline void atomic_copy(const fs::path& path, int source, off_t size) {
    StagingFile stage(path.parent_path());
    copy_bytes(source, 0, size, stage.fd);
    stage.replace(path);
}
inline void local_store(const fs::path& path) {
    user_path(path); auto parent = path;
    while (!fs::exists(parent)) parent = parent.parent_path();
    struct statfs s{}; check(::statfs(parent.c_str(), &s) == 0, "store filesystem");
    // These local filesystems support the store's flock, xattr, link, rename and fsync operations.
    const auto type = static_cast<uint32_t>(s.f_type);
    if (type != 0xef53 && type != 0x58465342 && type != 0x9123683e && type != 0x2fc12fc1)
        throw Error("local ext4, XFS, Btrfs or ZFS backing required", ENOTSUP);
}

inline void valid(const Meta& m) {
    if (!valid_meta(m)) throw Error("invalid version metadata", EINVAL);
}
inline Meta metadata(uint32_t version, off_t size, const std::string& digest) {
    Meta m{version, size, digest};
    valid(m);
    return m;
}
inline Meta decode(const unsigned char* data, size_t length) {
    auto result = decode_frame(data, length);
    if (!result) throw Error("invalid version frame", EINVAL);
    return *result;
}
inline Meta read_header(int fd, off_t& payload_offset) {
    std::array<unsigned char, wide_frame> bytes;
    read_exact(fd, bytes.data(), short_frame);
    payload_offset = short_frame;
    if (!std::memcmp(bytes.data(), "WRITP02", 8)) {
        read_exact(fd, bytes.data() + short_frame, wide_frame - short_frame, short_frame);
        payload_offset = wide_frame;
    }
    return decode(bytes.data(), static_cast<size_t>(payload_offset));
}
inline Meta read_meta(const fs::path& p) {
    auto fd = open_file(p, O_RDONLY);
    off_t length;
    Meta m = read_header(fd, length);
    if (file_size(fd) != length) throw Error("metadata frame size", EINVAL);
    return m;
}
inline void save_meta(const fs::path& p, const Meta& m) {
    auto bytes = frame(m);
    atomic_file(p, bytes.data(), bytes.size());
}
inline bool attribute(int fd, const char* name, Meta& m) {
    std::array<unsigned char, wide_frame> bytes;
    ssize_t length = ::fgetxattr(fd, name, bytes.data(), bytes.size());
    if (length < 0 && errno == ENODATA) return false;
    check(length >= 0, "read placeholder attribute");
    m = decode(bytes.data(), static_cast<size_t>(length));
    return true;
}
inline void clear_attribute(int fd, const char* name) {
    if (::fremovexattr(fd, name) != 0 && errno != ENODATA) throw Error("clear native attribute");
}
inline void set_attribute(int fd, const char* name, const Meta& m) {
    auto bytes = frame(m);
    check(::fsetxattr(fd, name, bytes.data(), bytes.size(), 0) == 0, "set native attribute");
}
class Store {
public:
    fs::path path;
    explicit Store(fs::path p) : path(std::move(p)) {}
    Fd lock() const {
        auto fd = open_file(path / "store.lock", O_RDWR | O_CREAT);
        check(::flock(fd, LOCK_EX | LOCK_NB) == 0, "exclusive backing store lock"); return fd;
    }
    Meta head() const { return read_meta(path / "head"); }
    fs::path version_path(uint32_t n) const { return path / ("version-" + std::to_string(n)); }
    struct Version { Fd fd; off_t start; };
    Version open_version(const Meta& m) const {
        auto fd = open_file(version_path(m.version), O_RDONLY);
        off_t start = 0;
        if (static_cast<uint64_t>(m.size) <= UINT32_MAX && !same(read_header(fd, start), m))
            throw Error("backing version metadata", EINVAL);
        if (file_size(fd) - start != m.size) throw Error("backing version identity", EINVAL);
        return {std::move(fd), start};
    }
    void require_version(const Meta& m, int source) const {
        auto version = open_version(m);
        if (!same_bytes(source, version.fd, version.start, m.size))
            throw Error("backing persistence readback", EIO);
    }
    void publish(const Meta& m, int source) const {
        // The caller retains store.lock across head observation and Bend PREPARE.
        auto target = version_path(m.version);
        if (!fs::exists(target)) {
            StagingFile stage(path);
            // Wide versions contain raw bytes. Their frame lives in head/base, so
            // the payload can occupy the entire native file offset range.
            if (static_cast<uint64_t>(m.size) <= UINT32_MAX) {
                auto header = frame(m);
                write_all(stage.fd, header.data(), header.size());
            }
            copy_bytes(source, 0, m.size, stage.fd);
            check(::fsync(stage.fd) == 0, "flush backing version");
            check(::link(stage.path.c_str(), target.c_str()) == 0, "publish immutable version");
            sync_directory(path);
        }
        require_version(m, source);
        save_meta(path / "head", m);
        if (!same(head(), m)) throw Error("backing head readback", EIO);
    }

};
} // namespace writ
