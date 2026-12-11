#pragma once
#include "catalog_record.hpp"
#include <algorithm>
#include <limits>
#include <utility>
#include <vector>

namespace writ_sync {
// A branch stores the first path and digest of each child. Leaves store
// snapshots, including tombstones. Full pages split as the directory grows.
constexpr size_t catalog_fanout = 64;
constexpr size_t snapshot_bytes = 4 * sizeof(uint32_t) + 64;
constexpr size_t max_page_bytes = 10 + catalog_fanout * (4 + max_encoded_path + snapshot_bytes);

class PageReader {
    std::string_view rest;
public:
    explicit PageReader(std::string_view bytes) : rest(bytes) {}
    std::string_view take(size_t length) {
        if (length > rest.size()) throw std::runtime_error("Truncated directory page");
        auto result = rest.substr(0, length);
        rest.remove_prefix(length);
        return result;
    }
    uint32_t word() { return little_word(take(4).data()); }
    std::string text(size_t length) { return std::string(take(length)); }
    bool empty() const { return rest.empty(); }
};

struct PageSlot { std::string name, data; };
using PageSlots = std::vector<PageSlot>;
struct CatalogPage { unsigned level; PageSlots slots; };

inline CatalogPage decode_page(std::string_view bytes) {
    PageReader input(bytes);
    if (input.take(8) != "WRITPG01") throw std::runtime_error("Unknown directory page format");
    auto level = static_cast<unsigned char>(input.take(1).front());
    auto count = static_cast<unsigned char>(input.take(1).front());
    // Every branch has at least two children. A deeper tree would exceed
    // the number of distinct rows the platform's SQLite index can represent.
    if (level >= std::numeric_limits<int64_t>::digits || count < (level ? 2 : 1) || count > catalog_fanout)
        throw std::runtime_error("Invalid directory page dimensions");
    CatalogPage page{level, {}};
    for (unsigned i = 0; i < count; ++i) {
        auto length = input.word();
        if (!length || length > max_encoded_path) throw std::runtime_error("Invalid directory page path length");
        auto name = input.text(length);
        if (i && name <= page.slots.back().name) throw std::runtime_error("Unordered directory page");
        auto data = input.text(level ? 64 : snapshot_bytes);
        if (!catalog_digest(std::string_view(data).substr(data.size() - 64))) throw std::runtime_error("Invalid directory page digest");
        page.slots.push_back({std::move(name), std::move(data)});
    }
    if (!input.empty()) throw std::runtime_error("Trailing directory page bytes");
    return page;
}

// Store reads and creates immutable pages by digest. Each edit reports the
// old route so the caller can release local copies once the root commits.
template<class Store> class CatalogTree {
    Store& store;
    using Iterator = PageSlots::const_iterator;

    static PageSlot leaf_slot(const std::string& name, const Snapshot& snapshot) {
        if (name.empty() || name.size() > max_encoded_path || !catalog_digest(snapshot.hash))
            throw std::runtime_error("Invalid directory leaf record");
        PageSlot slot{name, {}};
        append_snapshot(slot.data, snapshot, true);
        return slot;
    }
    PageSlot save(unsigned level, Iterator begin, Iterator end) {
        std::string bytes = "WRITPG01";
        bytes.push_back(static_cast<char>(level));
        bytes.push_back(static_cast<char>(end - begin));
        for (auto i = begin; i != end; ++i) {
            append_word(bytes, static_cast<uint32_t>(i->name.size()));
            bytes += i->name;
            bytes += i->data;
        }
        return {begin->name, store.save(bytes)};
    }
    CatalogPage child(unsigned parent_level, const PageSlot& link) {
        auto page = decode_page(store.load(link.data));
        if (page.level + 1 != parent_level || page.slots.front().name != link.name)
            throw std::runtime_error("Directory page does not match its parent");
        return page;
    }
    void walk(const CatalogPage& page, Catalog& catalog, std::string& previous) {
        for (const auto& slot : page.slots) {
            if (slot.name <= previous) throw std::runtime_error("Overlapping directory pages");
            if (page.level) {
                walk(child(page.level, slot), catalog, previous);
            } else {
                PageReader record(slot.data);
                catalog.put(slot.name, read_snapshot(record, true));
                previous = slot.name;
            }
        }
    }
    PageSlots edit(CatalogPage page, const std::string& old_digest, const PageSlot& change,
                   std::vector<std::string>& replaced) {
        auto& slots = page.slots;
        auto at = std::lower_bound(slots.begin(), slots.end(), change.name,
            [](const PageSlot& slot, const std::string& name) { return slot.name < name; });
        if (page.level) {
            // Descend through the last minimum at or below the changed name.
            // A new first path belongs in the leftmost child.
            if (at == slots.end() || (at != slots.begin() && at->name != change.name)) --at;
            auto replacements = edit(child(page.level, *at), at->data, change, replaced);
            at = slots.erase(at);
            slots.insert(at, replacements.begin(), replacements.end());
        } else if (at != slots.end() && at->name == change.name) {
            at->data = change.data;
        } else {
            slots.insert(at, change);
        }
        PageSlots result;
        if (slots.size() <= catalog_fanout) {
            result.push_back(save(page.level, slots.begin(), slots.end()));
        } else {
            auto middle = slots.begin() + slots.size() / 2;
            result.push_back(save(page.level, slots.begin(), middle));
            result.push_back(save(page.level, middle, slots.end()));
        }
        if (result.front().data != old_digest) replaced.push_back(old_digest);
        return result;
    }
public:
    explicit CatalogTree(Store& pages) : store(pages) {}
    void read(const std::string& root, Catalog& catalog) {
        std::string previous;
        walk(decode_page(store.load(root)), catalog, previous);
    }
    std::string replace(const std::string& root, const std::string& name, const Snapshot& snapshot,
                        std::vector<std::string>& replaced) {
        auto page = decode_page(store.load(root));
        auto level = page.level;
        auto links = edit(std::move(page), root, leaf_slot(name, snapshot), replaced);
        if (links.size() == 1) return links.front().data;
        return save(level + 1, links.begin(), links.end()).data;
    }
    // The first publication packs the existing ordered rows in one pass. Keep
    // one unfinished page per level and distribute the last group evenly.
    std::string build(const Catalog& catalog) {
        struct Level { uint64_t remaining, groups; PageSlots slots; };
        std::vector<Level> levels;
        for (uint64_t count = catalog.dimensions().count; count; ) {
            auto groups = 1 + (count - 1) / catalog_fanout;
            levels.push_back({count, groups, {}});
            if (groups == 1) break;
            count = groups;
        }
        std::string root;
        catalog.each([&](const std::string& name, const Snapshot& snapshot) {
            auto slot = leaf_slot(name, snapshot);
            for (unsigned level = 0; level < levels.size(); ++level) {
                auto& pending = levels[level];
                pending.slots.push_back(std::move(slot));
                if (pending.slots.size() < 1 + (pending.remaining - 1) / pending.groups) return;
                slot = save(level, pending.slots.begin(), pending.slots.end());
                pending.remaining -= pending.slots.size();
                --pending.groups;
                pending.slots.clear();
            }
            root = std::move(slot.data);
        });
        if (root.empty()) throw std::runtime_error("Cannot publish an empty directory tree");
        return root;
    }
};
} // namespace writ_sync
