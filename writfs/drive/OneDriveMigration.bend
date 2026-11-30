import Base
import ../../contrib/rclone/bend/Wire.bend as Wire

# These are observations for a single folder. A future authenticated host must
# bind scope to the owner, machine, local folder, and Microsoft drive/item.
# Each digest names a canonical complete manifest from the trusted host. This
# module checks equality and state. It does not authenticate those observations
# or expose a Windows redirect effect.
type FolderState is Data:
  FolderState{scope: String, epoch: U32, settings: String, local: String,
    remote: String, reconciled: Bool}
type Review is Data:
  Review{id: String, before: FolderState, target_settings: String}
type Backup is Data:
  Backup{review: String, scope: String, epoch: U32, local: String}

type Admission is Data:
  NotConfirmed{}
  InvalidReview{}
  ReviewChanged{}
  UnreconciledWork{}
  BackupRequired{}
  ReadyToRecord{}

type RecoveryState is Data:
  StillAtOriginal{}
  AtRecordedTarget{}
  NeedsReview{}

def digest(+value: String) -> Bool:
  Nat.is_eq(String.length(value), 64n) && Wire.hex_ok(value)

# A local restore confirmation selects the current Windows folder and one
# saved inventory. The native effect still binds the exact member and cannot
# replace an existing destination.
def restore_matches(+confirmed_path: String, live_path: String, +confirmed_inventory: String, live_inventory: String) -> Bool:
  Nat.is_lt(0n, String.length(confirmed_path)) && String.eq(confirmed_path, live_path) &&
    digest(confirmed_inventory) && String.eq(confirmed_inventory, live_inventory)

def valid_folder(folder: FolderState) -> Bool:
  FolderState{scope, epoch, settings, local, remote, _} = folder
  U32.is_gt(epoch, 0) && digest(scope) && digest(settings) && digest(local) && digest(remote)

def valid_review(review: Review) -> Bool:
  Review{id, +before, +target} = review
  FolderState{_, _, original, _, _, _} = before
  digest(id) && valid_folder(before) && digest(target) && Bool.not(String.eq(original, target))

# Compare the identity, freshness generation, and both independent inventories.
def same_inventory(a: FolderState, b: FolderState) -> Bool:
  FolderState{scope, epoch, _, local, remote, _} = a
  FolderState{bscope, bepoch, _, blocal, bremote, _} = b
  String.eq(scope, bscope) && U32.is_eq(epoch, bepoch) &&
    String.eq(local, blocal) && String.eq(remote, bremote)

def exact_settings(folder: FolderState, expected: String) -> Bool:
  FolderState{_, _, settings, _, _, _} = folder
  String.eq(settings, expected)

def clean(folder: FolderState) -> Bool:
  FolderState{_, _, _, _, _, reconciled} = folder
  reconciled

def review_matches(review: Review, +live: FolderState) -> Bool:
  Review{_, +before, _} = review
  FolderState{_, _, settings, _, _, _} = before
  same_inventory(before, live) && exact_settings(live, settings)

def backup_matches(review: Review, backup: Backup) -> Bool:
  Review{id, FolderState{scope, epoch, _, local, _, _}, _} = review
  Backup{saved_review, saved_scope, saved_epoch, saved_local} = backup
  String.eq(id, saved_review) && String.eq(scope, saved_scope) &&
    U32.is_eq(epoch, saved_epoch) && String.eq(local, saved_local)

def decide(valid: Bool, confirmed: Bool, current: Bool, clean: Bool, backed_up: Bool) -> Admission:
  match valid confirmed current clean backed_up:
    case False{} _ _ _ _: InvalidReview{}
    case _ False{} _ _ _: NotConfirmed{}
    case _ _ False{} _ _: ReviewChanged{}
    case _ _ _ False{} _: UnreconciledWork{}
    case _ _ _ _ False{}: BackupRequired{}
    case _ _ _ _ _: ReadyToRecord{}

def verified_backup(review: Review, backup: Maybe<&2, Backup>) -> Bool:
  match backup:
    case None{}: False{}
    case Some{receipt}: backup_matches(review, receipt)

def confirmed_review(+review: Review, confirmation: Maybe<&2, Review>) -> Bool:
  Review{id, _, target} = review
  match confirmation:
    case None{}: False{}
    case Some{Review{confirmed_id, +confirmed_before, confirmed_target}}:
      String.eq(id, confirmed_id) && String.eq(target, confirmed_target) &&
        review_matches(review, confirmed_before) && clean(confirmed_before)

# Confirmation retains the exact reviewed plan. Ready means the host may record a
# plan. Durability and a final native compare at the effect remain obligations
# of the eventual Windows integration.
def admit(+review: Review, +live: FolderState, confirmation: Maybe<&2, Review>, backup: Maybe<&2, Backup>) -> Admission:
  Review{_, before, _} = review
  decide(valid_review(review), confirmed_review(review, confirmation), review_matches(review, live),
    clean(before) && clean(live), verified_backup(review, backup))

def observed(valid: Bool, original: Bool, target: Bool) -> RecoveryState:
  match valid original target:
    case False{} _ _: NeedsReview{}
    case _ True{} _: StillAtOriginal{}
    case _ _ True{}: AtRecordedTarget{}
    case _ _ _: NeedsReview{}

# The review must come from the durable journal. Recovery only describes what
# exists. A diverged folder needs a new review and no automatic restoration.
def recovery_state(+journaled: Review, +live: FolderState) -> RecoveryState:
  Review{_, +before, target} = journaled
  FolderState{_, _, original, _, _, _} = before
  observed(valid_review(journaled) && clean(before) && clean(live) && same_inventory(before, live),
    exact_settings(live, original), exact_settings(live, target))
