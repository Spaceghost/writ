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

def bundle() -> String:
  "7777777777777777777777777777777777777777777777777777777777777777"

def backup_bundle() -> M.VerifiedBackup:
  M.VerifiedBackup{bundle(), M.Backup{nonce(), scope(), 8, local()}}

def worker_fenced() -> M.EffectFence:
  M.EffectFence{nonce(), scope(), 8}

def changed_to_target() -> M.FolderState:
  M.FolderState{scope(), 8, target(), local(), remote(), True{}}

def refuses_record(value: Maybe<&2, M.Journal>) -> Bool:
  match value:
    case None{}: True{}
    case _: False{}

def observed_as(value: Maybe<&2, M.Journal>, check: M.RecoveryState -> Bool) -> Bool:
  match value:
    case Some{M.Observed{_, saved_bundle, outcome}}: String.eq(saved_bundle, bundle()) && check(outcome)
    case _: False{}

def journal_attempt() -> Maybe<&2, M.Journal>:
  do Maybe<&2, M.Journal>:
    prepared : M.Journal <- M.prepare_journal(review(), before(), approval(), backup_bundle())
    M.begin_effect(prepared, before(), backup_bundle())

def journal_checks(prepared: Maybe<&2, M.Journal>) -> IO(Unit):
  match prepared:
    case None{}:
      Test.check(False{}, "the confirmed migration prepares a journal record")
    case Some{+record}:
      do IO<Unit>:
        Test.check(refuses_record(M.finish_recovery(record, worker_fenced(), before())), "recovery cannot observe an attempt from a prepared record")
        Test.check(refuses_record(M.begin_effect(record, before(), M.VerifiedBackup{remote(), M.Backup{nonce(), scope(), 8, local()}})), "a different recovery bundle cannot be substituted at the effect")
        Test.check(refuses_record(M.begin_effect(record, before(), M.VerifiedBackup{bundle(), M.Backup{nonce(), scope(), 8, remote()}})), "the effect requires a fresh verified receipt for the exact local inventory")
        Test.check(refuses_record(M.begin_effect(record, M.FolderState{scope(), 8, original(), local(), target(), True{}}, backup_bundle())), "a change after journal preparation blocks the effect")
        Test.check(refuses_record(M.begin_effect(record, changed_to_target(), backup_bundle())), "an already changed Windows setting blocks dispatch")

def terminal_record(observed: Maybe<&2, M.Journal>) -> Bool:
  match observed:
    case Some{+record}: refuses_record(M.begin_effect(record, before(), backup_bundle())) &&
      refuses_record(M.finish_recovery(record, worker_fenced(), changed_to_target()))
    case None{}: False{}

def recovery_checks(started: Maybe<&2, M.Journal>) -> IO(Unit):
  match started:
    case None{}:
      Test.check(False{}, "the exact current plan enters the unresolved phase")
    case Some{+record}:
      do IO<Unit>:
        Test.check(refuses_record(M.begin_effect(record, before(), backup_bundle())), "an unresolved cutover cannot dispatch a second native effect")
        Test.check(refuses_record(M.finish_recovery(record, M.EffectFence{target(), scope(), 8}, changed_to_target())), "a fence for a different review cannot finish recovery")
        Test.check(refuses_record(M.finish_recovery(record, M.EffectFence{nonce(), target(), 8}, changed_to_target())), "a fence for another Windows folder cannot finish recovery")
        Test.check(refuses_record(M.finish_recovery(record, M.EffectFence{nonce(), scope(), 9}, changed_to_target())), "a stale worker fence cannot finish recovery")
        Test.check(observed_as(M.finish_recovery(record, worker_fenced(), before()), at_original), "fenced recovery can record the original settings without replaying the attempted switch")
        Test.check(observed_as(M.finish_recovery(record, worker_fenced(), changed_to_target()), at_target), "fenced recovery records the observed target and exact original backup bundle")
        Test.check(observed_as(M.finish_recovery(record, worker_fenced(), M.FolderState{scope(), 8, target(), target(), remote(), True{}}), diverged), "later local edits require review even when the target setting is present")
        Test.check(observed_as(M.finish_recovery(record, worker_fenced(), M.FolderState{scope(), 9, target(), local(), remote(), True{}}), diverged), "a changed observation generation cannot confirm the target")
        Test.check(terminal_record(M.finish_recovery(record, worker_fenced(), before())), "a terminal observation cannot dispatch or be overwritten")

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
    Test.check(refuses_record(M.prepare_journal(review(), before(), None{}, backup_bundle())), "an unconfirmed review cannot create a journal record")
    Test.check(refuses_record(M.prepare_journal(review(), before(), approval(), M.VerifiedBackup{"unfinished-bundle", M.Backup{nonce(), scope(), 8, local()}})), "preparation requires the identity of a verified recovery bundle")
    Test.check(refuses_record(M.finish_recovery(M.AwaitingObservation{review(), "missing-bundle"}, worker_fenced(), before())), "recovery refuses a malformed persisted bundle identity")
    journal_checks(M.prepare_journal(review(), before(), approval(), backup_bundle()))
    recovery_checks(journal_attempt())
    IO.print("ALL ONEDRIVE MIGRATION MODEL TESTS PASSED")
