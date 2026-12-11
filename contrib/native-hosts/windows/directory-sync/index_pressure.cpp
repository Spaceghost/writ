// Exercise the production storage code under an OS address-space limit.
#include "index.hpp"
#include <iostream>

using namespace writ_sync;
int main(int argc, char** argv) {
    try {
        if (argc != 2 || std::filesystem::exists(argv[1]))
            throw std::runtime_error("Pass a new database path in a disposable directory");
        Index index(argv[1]);
        Catalog local(index, Listing::local), remote(index, Listing::remote), adopted(index, Listing::adopted);
        constexpr unsigned count = 262144;
        std::string stem(195, 'a');
        index.transaction([&] {
            for (unsigned i = 0; i < count; ++i) local.put(stem + std::to_string(i), {1, 1, i, empty_hash()});
            remote.overlay(local);
        });
        NameIndex names(index);
        index.transaction([&] {
            local.each([&](const std::string& key, const Snapshot& value) {
                if (names.lookup(key, "-").kind != 3) throw std::runtime_error("Unexpected existing name");
                names.put(key, "-", value, true);
            });
        });
        plan_paths(index);
        index.transaction([&] {
            visit_paths(index, [&](const std::string& key) {
                auto value = remote.get(key);
                if (names.lookup(key, "-").revision != value.version) throw std::runtime_error("Index lookup mismatch");
                adopted.put(key, value);
                return true;
            });
        });
        if (adopted.dimensions().count != count) throw std::runtime_error("Incomplete scan");
        std::cout << "records=" << count << " database_bytes=" << std::filesystem::file_size(argv[1]) << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n'; return 1;
    }
}
