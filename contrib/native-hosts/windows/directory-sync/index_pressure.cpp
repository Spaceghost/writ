// Exercise the production storage code under an OS address-space limit.
#include "catalog_tree.hpp"
#include <fstream>
#include <iostream>
#include <iterator>

using namespace writ_sync;
// File-backed probe storage uses distinct 64-character keys. The signed
// transport probe exercises SHA-256 and create-only collisions against S3.
class ProbePages {
    std::filesystem::path directory;
public:
    unsigned writes = 0;
    explicit ProbePages(const std::filesystem::path& path) : directory(path) {
        if (!std::filesystem::create_directory(directory)) throw std::runtime_error("Pass a fresh page directory");
    }
    ~ProbePages() { std::error_code ignored; std::filesystem::remove_all(directory, ignored); }
    std::string save(const std::string& bytes) {
        auto number = std::to_string(++writes);
        auto key = std::string(64 - number.size(), '0') + number;
        std::ofstream file(directory / key, std::ios::binary);
        file.exceptions(std::ios::badbit | std::ios::failbit);
        file.write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
        file.close();
        return key;
    }
    std::string load(const std::string& key) const {
        std::ifstream file(directory / key, std::ios::binary);
        if (!file) throw std::runtime_error("Missing probe page");
        return {std::istreambuf_iterator<char>(file), std::istreambuf_iterator<char>()};
    }
};

static void check_invalid_pages(ProbePages& pages, CatalogTree<ProbePages>& tree, Catalog& catalog,
                                const std::string& root, uint64_t count) {
    const auto original = pages.load(root);
    auto reject = [&](std::string bytes) {
        auto bad = pages.save(bytes);
        try {
            catalog.index.transaction([&] { catalog.clear(); tree.read(bad, catalog); });
        } catch (const std::runtime_error&) {
            if (catalog.dimensions().count == count) return;
        }
        throw std::runtime_error("Malformed directory page was accepted or damaged the prior listing");
    };
    reject(original + "x");
    reject(original.substr(0, original.size() - 1));
    auto wrong_height = original;
    ++wrong_height[8];
    reject(wrong_height);
    // The last child now points at the first subtree. The failure occurs
    // after earlier rows have already been read into the candidate index.
    auto wrong_separator = original;
    wrong_separator.replace(wrong_separator.size() - 64, 64, decode_page(original).slots.front().data);
    reject(wrong_separator);
}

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
        });
        ProbePages pages(std::string(argv[1]) + ".pages");
        CatalogTree<ProbePages> tree(pages);
        auto root = tree.build(local);
        auto original_pages = pages.writes;
        // 64 cubed fills three levels. Prepending splits every level, including
        // the root, and changes the minimum path at every branch.
        std::vector<std::string> replaced;
        auto next = tree.replace(root, "0-first", {1, 2, uint64_t{1} << 32, empty_hash()}, replaced);
        if (pages.writes - original_pages != 7 || replaced.size() != 3) throw std::runtime_error("Unexpected number of split pages");
        index.transaction([&] {
            tree.read(next, remote);
            if (remote.dimensions().count != count + 1 || remote.get("0-first").size != (uint64_t{1} << 32))
                throw std::runtime_error("Incomplete directory after root split");
            remote.clear();
            tree.read(root, remote);
            if (remote.dimensions().count != count || remote.get("0-first").version != 0)
                throw std::runtime_error("Original directory root changed");
        });
        unsigned split_writes = pages.writes - original_pages;
        check_invalid_pages(pages, tree, remote, root, count);
        NameIndex names(index);
        index.transaction([&] {
            local.each([&](const std::string& key, const Snapshot& value) {
                if (remote.get(key).size != value.size) throw std::runtime_error("Paged catalog changed a record");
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
        std::cout << "records=" << count << " tree_pages=" << original_pages << " split_page_puts=" << split_writes
                  << " database_bytes=" << std::filesystem::file_size(argv[1]) << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n'; return 1;
    }
}
