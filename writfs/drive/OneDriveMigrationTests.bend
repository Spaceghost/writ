import Base
import ../../Test.bend as Test
import ./OneDriveMigration.bend as M

# Synthetic host observations. Repeated digits are stand-ins for independent
# canonical digests. The fixtures do not represent a real Windows receipt.
def scope() -> String:
  "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
def original() -> String:
  "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
def target() -> String:
  "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc"
def local() -> String:
  "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
def remote() -> String:
  "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
def nonce() -> String:
  "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff"
def before() -> M.FolderState:
  M.FolderState{scope(), 8, original(), local(), remote(), True{}}
def review() -> M.Review:
  M.Review{nonce(), before(), target()}
def approval() -> Maybe<&2, M.Review>:
  Some{review()}
def saved() -> Maybe<&2, M.Backup>:
  Some{M.Backup{nonce(), scope(), 8, local()}}
def ready(result: M.Admission) -> Bool:
  match result:
    case M.ReadyToRecord{}: True{}
    case _: False{}
def stale(result: M.Admission) -> Bool:
  match result:
    case M.ReviewChanged{}: True{}
    case _: False{}
def no_backup(result: M.Admission) -> Bool:
  match result:
    case M.BackupRequired{}: True{}
    case _: False{}
def unconfirmed(result: M.Admission) -> Bool:
  match result:
    case M.NotConfirmed{}: True{}
    case _: False{}
def unreconciled(result: M.Admission) -> Bool:
  match result:
    case M.UnreconciledWork{}: True{}
    case _: False{}
def invalid(result: M.Admission) -> Bool:
  match result:
    case M.InvalidReview{}: True{}
    case _: False{}
def at_original(state: M.RecoveryState) -> Bool:
  match state:
    case M.StillAtOriginal{}: True{}
    case _: False{}
def at_target(state: M.RecoveryState) -> Bool:
  match state:
    case M.AtRecordedTarget{}: True{}
    case _: False{}
def diverged(state: M.RecoveryState) -> Bool:
  match state:
    case M.NeedsReview{}: True{}
    case _: False{}

def main() -> IO(Unit):
  do IO<Unit>:
    Test.check(ready(M.admit(review(), before(), approval(), saved())), "exact confirmed OneDrive review with verified backup can be journaled")
    Test.check(unconfirmed(M.admit(review(), before(), Some{M.Review{local(), before(), target()}}, saved())), "confirmation for another review is refused")
    Test.check(unconfirmed(M.admit(review(), before(), Some{M.Review{nonce(), before(), remote()}}, saved())), "same review identifier cannot confirm a substituted target")
    Test.check(stale(M.admit(review(), M.FolderState{target(), 8, original(), local(), remote(), True{}}, approval(), saved())), "different folder scope is refused")
    Test.check(stale(M.admit(review(), M.FolderState{scope(), 9, original(), local(), remote(), True{}}, approval(), saved())), "changed host epoch invalidates identical manifest digests")
    Test.check(stale(M.admit(review(), M.FolderState{scope(), 8, target(), local(), remote(), True{}}, approval(), saved())), "settings changed after review are refused")
    Test.check(stale(M.admit(review(), M.FolderState{scope(), 8, original(), local(), target(), True{}}, approval(), saved())), "changed cloud inventory requires another review")
    Test.check(stale(M.admit(review(), M.FolderState{scope(), 8, original(), target(), remote(), True{}}, approval(), saved())), "changed local inventory requires another review")
    Test.check(unreconciled(M.admit(review(), M.FolderState{scope(), 8, original(), local(), remote(), False{}}, approval(), saved())), "pending or unknown local sync work blocks cutover")
    Test.check(no_backup(M.admit(review(), before(), approval(), None{})), "missing recovery copy blocks cutover")
    Test.check(no_backup(M.admit(review(), before(), approval(), Some{M.Backup{target(), scope(), 8, local()}})), "backup for another review cannot be reused")
    Test.check(no_backup(M.admit(review(), before(), approval(), Some{M.Backup{nonce(), scope(), 8, remote()}})), "backup must cover the reviewed local inventory")
    Test.check(invalid(M.admit(M.Review{nonce(), before(), original()}, before(), approval(), saved())), "review must name distinct original and target settings")
    Test.check(at_original(M.recovery_state(review(), before())), "an interrupted effect can observe unchanged settings")
    Test.check(at_target(M.recovery_state(review(), M.FolderState{scope(), 8, target(), local(), remote(), True{}})), "exact target and inventories can be reconciled after interruption")
    Test.check(diverged(M.recovery_state(review(), M.FolderState{scope(), 8, scope(), local(), remote(), True{}})), "third-party settings changes require a fresh review")
    Test.check(diverged(M.recovery_state(review(), M.FolderState{scope(), 8, target(), target(), remote(), True{}})), "local work added after cutover prevents automatic recovery")
    Test.check(M.restore_matches("C:/Test/Documents", "C:/Test/Documents", local(), local()), "a confirmed local restore binds the folder and saved inventory")
    Test.check(Bool.not(M.restore_matches("C:/Test/Documents", "C:/Test/Other", local(), local())), "local restore cannot follow a moved Windows folder")
    Test.check(Bool.not(M.restore_matches("C:/Test/Documents", "C:/Test/Documents", local(), remote())), "local restore cannot use a substituted saved inventory")
    IO.print("ALL ONEDRIVE MIGRATION MODEL TESTS PASSED")
