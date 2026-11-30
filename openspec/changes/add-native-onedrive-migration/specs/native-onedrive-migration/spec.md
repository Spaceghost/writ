# Native OneDrive migration

## ADDED Requirements

### Requirement: ODW-001 Optional setup and distinct review

Windows setup SHALL leave OneDrive and its files unchanged by default. An
opt-in choice SHALL open a separate review after installation. Account sign-in,
folder selection and final cutover confirmation SHALL be distinct actions.

#### Scenario: Install without switching

- **WHEN** the owner installs Writ silently, declines migration or leaves review
- **THEN** setup leaves OneDrive, known folders and local and remote bytes unchanged

### Requirement: ODW-002 Exact remote files and conflict-aware writes

Writ SHALL bind its Explorer items to the authenticated drive, item and approved
revision. Listing SHALL avoid fetching file contents. Writ SHALL verify the
admitted revision and exact contents before completing hydration. A managed save
SHALL require current authority and a provider-enforced base revision.

#### Scenario: Remote revision changes before open

- **GIVEN** Explorer displays a cloud-only item and the remote revision changes
- **WHEN** the owner opens the original placeholder
- **THEN** Writ returns the approved version or reports a retryable failure, and
  reports no successful hydration of a different revision

#### Scenario: Competing OneDrive edit

- **WHEN** the provider rejects the base revision for an otherwise admitted save
- **THEN** Writ retains the user's local edit and reports a conflict

#### Scenario: A new cloud filename becomes occupied

- **GIVEN** a permitted new-file save is staged for a selected drive and parent
- **WHEN** another client occupies the chosen name before completion
- **THEN** Writ reports a conflict, keeps the local file, and does not replace the cloud file

### Requirement: ODW-003 Cutover and rollback preserve work

Writ SHALL show the exact folders, prior settings and unsynced work before
cutover. Bend SHALL admit only the current confirmed plan. The Windows host
SHALL retain a durable record of completed effects and preserve local work.
Rollback SHALL restore only settings that still match Writ's recorded result.

#### Scenario: Original client is still syncing

- **WHEN** review finds pending or conflicted work that Writ cannot reconcile
- **THEN** Writ identifies the affected folder and leaves it under OneDrive

#### Scenario: A registered sync root is detected during review

- **WHEN** the owner checks whether a Windows known folder is under a Cloud Files sync root
- **THEN** Writ displays the provider metadata reported by Windows when available
- **AND** it uses Windows registration evidence rather than inferring a provider from the folder name

#### Scenario: A recovery copy is checked after an edit

- **GIVEN** Writ has saved a completed local recovery copy
- **WHEN** the owner checks it after editing an original file without changing its size
- **THEN** Writ reports a changed item and leaves the original folder and copy in place

#### Scenario: A recovery copy differs from a selected nested OneDrive folder

- **GIVEN** the owner has a current, verified recovery copy and a complete read-only OneDrive inventory
- **WHEN** the owner browses to a nested OneDrive folder containing a same-length edit and starts a comparison
- **THEN** Writ compares the selected branch, counts the changed bytes as a difference, and reports items that only exist on one side
- **AND** Writ asks for another review if it observes a changed cloud inventory or Windows location during the check

#### Scenario: Uninstall after cutover

- **WHEN** the owner uninstalls Writ from a switched workspace
- **THEN** Writ stops its providers and preserves downloaded files, unsynced
  edits and recovery, and the owner can restore eligible prior settings

#### Scenario: The host restarts with an unresolved cutover attempt

- **GIVEN** the host recorded an attempt before invoking the Windows effect
- **WHEN** recovery has independent observations after the effect worker can no longer change the folder
- **THEN** Writ records the exact original, exact target, or diverged state for that attempt
- **AND** the unresolved record cannot authorize another attempt or a rollback

#### Scenario: A restore destination is occupied

- **GIVEN** the owner has chosen a saved file and its original location
- **WHEN** a file already occupies that location
- **THEN** Writ preserves the existing file and reports that the restore could not proceed
