# Profile Storage Maintenance Specification

## Purpose
How Brief keeps its database from holding disk space it no longer needs: a one-time compaction of an existing profile, routine return of freed space afterwards, and what the user sees when either cannot run.

## Requirements

### Requirement: Brief compacts an existing profile once, at launch
When Brief launches on a profile that has never been compacted and that holds 256 MB or more of reclaimable space, Brief SHALL compact the database before it opens its main window. While it does so, Brief SHALL show a window that says it is updating the user's data and that Brief will open when it finishes. Brief SHALL remove the receipts of finished sync operations for every account before it measures the reclaimable space. After a successful compaction the database file SHALL be smaller by approximately the reclaimable space, every record, Contact, chat and setting SHALL read as before, and Brief SHALL open its main window without further input.

#### Scenario: A profile with stale receipts is compacted at the next launch
- **WHEN** Brief launches on a never-compacted profile whose stale receipts and other free space total 256 MB or more
- **THEN** the updating window appears, the database file shrinks by about that amount, and the main window opens showing the same records, Contacts and chats as before

#### Scenario: A profile with little to reclaim launches normally
- **WHEN** Brief launches on a never-compacted profile with less than 256 MB reclaimable
- **THEN** no updating window appears and the main window opens as usual

#### Scenario: A compacted profile is not compacted again
- **WHEN** Brief launches on a profile that has already been compacted
- **THEN** no updating window appears, whatever amount of space is reclaimable

### Requirement: A compaction that cannot run never keeps Brief from opening
Brief SHALL check the free disk space before compacting and SHALL skip the compaction when there is less than twice the size the database will have afterwards. When a compaction is skipped or fails, Brief SHALL leave the profile exactly as it was, record the reason in its log without any record content, open its main window normally, and try again at a later launch. Brief SHALL NOT show an error dialog for a skipped or failed compaction.

#### Scenario: Too little free disk
- **WHEN** Brief launches on a profile that qualifies for compaction and the disk has less free space than twice the compacted size
- **THEN** no compaction runs, the main window opens normally, and the next launch checks again

#### Scenario: The compaction fails
- **WHEN** a compaction ends with an error
- **THEN** the profile reads exactly as before, the updating window closes, the main window opens normally, and a later launch tries again

#### Scenario: The user quits during the compaction
- **WHEN** the user quits Brief while the updating window is shown
- **THEN** Brief quits, and at the next launch the profile reads exactly as it did before the compaction began

### Requirement: Brief returns freed space routinely without involving the user
On a compacted profile, and on any profile created by a build that includes this capability, Brief SHALL return freed database space to the disk in the background: after its main window has opened, after it deletes a source account's data, and once a day while it is open. Brief SHALL do so without showing a window, without pausing sync, Search or Ask for longer than a moment, and without any setting or action for the user. After a routine reclaim has finished, the database SHALL hold no more than 32 MB of free space.

#### Scenario: Space freed by deleting a source's data is returned
- **WHEN** the user disconnects a source account with "Delete" on a compacted profile and the deletion finishes
- **THEN** the database file shrinks by about the space that account's data used, without a window and without the user doing anything

#### Scenario: Brief stays usable during a routine reclaim
- **WHEN** a routine reclaim is running and the user searches, opens a record or asks a question
- **THEN** each of those works as usual

#### Scenario: A new profile needs no one-time compaction
- **WHEN** Brief creates a new profile
- **THEN** that profile never shows the updating window for compaction, and its freed space is returned routinely from the start

### Requirement: Storage maintenance does not change which builds can open a profile
Storage maintenance SHALL NOT change the profile's schema version. A build that could open the profile before a compaction or a routine reclaim SHALL be able to open it afterwards, and SHALL read the same data.

#### Scenario: An earlier build of the same schema opens a compacted profile
- **WHEN** a profile compacted by this build is opened by an earlier build whose schema version is the same
- **THEN** that build opens the profile and reads the same data; it does not return freed space routinely
