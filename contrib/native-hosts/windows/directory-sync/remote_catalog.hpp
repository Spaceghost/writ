#pragma once
#include "checkpoint_pages.hpp"
#include "directory_journal.hpp"

namespace writ_sync {
class RemoteCatalog {
    S3& s3;
    Index& index;
    fs::path state, package;
    RemotePages pages;
    CatalogTree<RemotePages> tree;
    DirectoryJournal journal;
    Catalog changes;
    std::optional<Namespace> names;

    CatalogHead write(CatalogHead head, const std::string& etag) {
        auto response = s3.put_checkpoint(head.wire(), etag);
        if (response.status != 200) throw writ::Error("S3 directory checkpoint changed or could not be written", response.status);
        head.etag = std::move(response.etag);
        return head;
    }
    CatalogHead open_checkpoint(std::string root, uint64_t count, const std::string& etag) {
        CatalogHead head;
        head.epoch = compact_hex(writ::nonce());
        head.root = std::move(root);
        head.base_entries = count;
        return write(std::move(head), etag);
    }
    void check_listing_access(const CatalogHead& head) {
        Temporary probe(state);
        s3.list_edits(head.prefix(), {}, probe.handle);
        probe.close();
        auto listing = read_edit_listing(probe.path, s3.edit_prefix(head.prefix()));
        if (!listing.entries.empty()) throw writ::Error("Directory journal generation already exists", ERROR_ALREADY_EXISTS);
    }
    void materialize(CatalogHead& head, Catalog& view, HANDLE legacy = INVALID_HANDLE_VALUE) {
        index.transaction([&] {
            index.exec("DELETE FROM live_pages");
            changes.clear();
            view.clear();
            if (legacy != INVALID_HANDLE_VALUE) read_records(legacy, view);
            else if (!head.root.empty()) tree.read(head.root, view);
            names.emplace(package, index);
            head.base_entries = names->validate_rows(view);
            if (!head.epoch.empty()) {
                head.edits = journal.replay(head, view, changes, *names);
                s3.confirm_epoch(head.etag);
            }
        });
    }
    // Any client can finish a sealed checkpoint after an interrupted scan.
    // Only the original requester supplies an optional directory removal.
    CatalogHead finish(CatalogHead sealed, const DirectoryEdit* removal) {
        Catalog view(index, Listing::checkpoint);
        materialize(sealed, view);
        std::exception_ptr rejected;
        if (removal) try {
            if (sha256(snapshot_wire(view.get(removal->name))) != removal->previous)
                throw writ::Error("Directory changed before its removal", ERROR_REVISION_MISMATCH);
            names->record("CHECK", removal->name, removal->value);
            view.put(removal->name, removal->value);
            changes.put(removal->name, removal->value);
        } catch (const writ::Error&) {
            // A newly visible child can veto the removal. Reopen with all
            // acknowledged revisions before reporting the conflict.
            rejected = std::current_exception();
        }
        std::string root;
        index.transaction([&] { root = CheckpointPages(index, pages).pack(sealed.root, view, changes); });
        auto next = open_checkpoint(std::move(root), view.dimensions().count, sealed.etag);
        if (rejected) std::rethrow_exception(rejected);
        return next;
    }
    CatalogHead checkpoint(CatalogHead head, const DirectoryEdit* removal) {
        head.sealed = true;
        auto seal = write(head, head.etag);
        return finish(std::move(seal), removal);
    }
public:
    RemoteCatalog(S3& storage, Index& db, const fs::path& reserved_database, const fs::path& binaries) :
        s3(storage), index(db), state(reserved_database.parent_path()), package(binaries),
        pages(storage, db, reserved_database), tree(pages), journal(storage, pages, state), changes(db, Listing::changes) {}

private:
    CatalogHead read_once(Catalog& view, std::string& observed) {
        Temporary manifest(state);
        auto response = s3.get_manifest(manifest.handle);
        observed = response.etag;
        CatalogHead head;
        HANDLE legacy = INVALID_HANDLE_VALUE;
        if (response.status == 200) {
            head.etag = response.etag;
            CatalogReader input(manifest.handle);
            auto magic = input.text(8);
            if (magic == "WRITDIR5") {
                auto phase = input.text(1);
                head.epoch = input.text(22);
                if ((phase != "S" && phase != "O") || head.epoch.find_first_not_of(journal_alphabet()) != head.epoch.npos)
                    throw writ::Error("Invalid directory journal generation", ERROR_INVALID_DATA);
                head.sealed = phase == "S";
            }
            if (magic == "WRITDIR4" || (magic == "WRITDIR5" && input.remaining())) {
                head.root = input.text(64);
                if (input.remaining() || !catalog_digest(head.root)) throw writ::Error("Invalid directory checkpoint root", ERROR_INVALID_DATA);
            } else if (magic != "WRITDIR5") legacy = manifest.handle;
        } else if (response.status != 404) throw writ::Error("Cannot read S3 directory checkpoint", response.status);
        if (head.sealed) head = finish(std::move(head), nullptr);
        materialize(head, view, legacy);
        return head;
    }
public:
    CatalogHead read(Catalog& view) {
        std::string previous, observed;
        for (;;) {
            try { return read_once(view, observed); }
            catch (const IncompleteRevision& gap) {
                auto revision = observed + gap.slot;
                if (revision == previous) throw;
                previous = std::move(revision);
            } catch (const writ::Error& error) {
                if ((error.code != 409 && error.code != 412) || observed.empty() || observed == previous) throw;
                previous = observed;
            }
        }
    }
    void confirm(const std::string& name, const Snapshot& value) { names->record("SET", name, value); }

    // Stage the file body only after Bend checks its namespace. A revision
    // becomes visible through one create-only slot or a sealed checkpoint.
    template<class Stage> CatalogHead publish(Catalog& view, const CatalogHead& before, const std::string& name,
                                              const Snapshot& value, Stage stage) {
        auto mode = names->record("CHECK", name, value);
        stage();
        if (before.epoch.empty()) {
            // First edit migrates the observed legacy catalog atomically. Check
            // the additional ListBucket permission before switching its format.
            CatalogHead first;
            first.epoch = compact_hex(writ::nonce());
            check_listing_access(first);
            update_catalog(view, name, value, [&](const Catalog& candidate) {
                Catalog delta(index, Listing::changes);
                delta.clear(); delta.put(name, value);
                first.root = CheckpointPages(index, pages).pack(before.root, candidate, delta);
                first.base_entries = candidate.dimensions().count;
                first = write(first, before.etag);
            });
            return first;
        }
        DirectoryEdit edit{name, sha256(snapshot_wire(view.get(name))), value};
        if (mode == Publication::checkpoint) {
            auto after = checkpoint(before, &edit);
            // The seal may have picked up peers' revisions since our last read.
            view.overlay(changes);
            return after;
        }
        auto after = before;
        update_catalog(view, name, value, [&](const Catalog&) { journal.append(before, edit); });
        ++after.edits;
        return after;
    }
    CatalogHead checkpoint(const CatalogHead& head) { return checkpoint(head, nullptr); }
    void checkpoint_if_due(const CatalogHead& head) {
        if (!head.needs_checkpoint()) return;
        try { checkpoint(head); }
        catch (const writ::Error& error) {
            // A peer can win this maintenance write after our edits committed.
            if (error.code != 409 && error.code != 412) throw;
        }
    }
    void prune() const { pages.prune(); }
};
} // namespace writ_sync
