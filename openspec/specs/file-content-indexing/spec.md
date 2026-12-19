# File content indexing

## Purpose

Make eligible local images and PDF pages searchable while preserving the authority and identity of each file.

## Requirements

### Requirement: Automatic analysis follows source choices
Brief SHALL include eligible accounts by default and let users exclude images and PDFs on each supported account. Preserve a saved source exclusion as the default until the user opts an account back in. Each enabled source SHALL use its existing import window and selected conversations. Brief SHALL automatically include managed copies added directly to Brief. Global pause, local processing and request limits still apply.

#### Scenario: New arrival and existing history
- **WHEN** a source has one eligible file inside its import window and another outside it
- **THEN** Brief schedules only the eligible file and includes later eligible arrivals automatically

#### Scenario: Source excluded during a request
- **WHEN** the user excludes the source before analysis finishes
- **THEN** Brief stops new work, discards late output, hides derived matches and schedules cleanup without deleting original files

#### Scenario: Window changes
- **WHEN** the user expands or narrows an import window
- **THEN** Brief processes missing eligible work and removes out-of-scope file matches without changing source history

#### Scenario: Two accounts on one source
- **WHEN** the user excludes one account
- **THEN** its file matches disappear and its pending and late work cannot produce new matches
- **AND** file processing for the other account continues

#### Scenario: Existing exclusion for managed copies
- **WHEN** the saved policy excludes files added directly to Brief
- **THEN** Brief restores their eligibility and preserves all other exclusions

### Requirement: Only verified copies enter analysis
Brief MUST verify a supported local image or PDF against its authorized owner and revision. Analysis MUST NOT start a source download, open an online link or change a read mark.

#### Scenario: Remote content
- **WHEN** a Drive file, Teams link or pending attachment lacks a verified local copy
- **THEN** Brief shows its availability without contacting the source or claiming complete analysis

#### Scenario: Excluded media
- **WHEN** an email signature image or chat sticker appears beside a photo
- **THEN** only the eligible photo enters analysis

#### Scenario: File changed
- **WHEN** the copy fails verification
- **THEN** Brief blocks analysis and prevents old results from opening the replacement

### Requirement: Page and file ownership
Brief SHALL retain each occurrence and its origin. PDF pages SHALL belong to one file revision and use one-based physical page numbers. Derived results MAY be reused within one authorized account for identical content and processing settings.

#### Scenario: Shared copy
- **WHEN** two authorized messages in one account contain the same PDF and one message is removed
- **THEN** the other retains its own link and no result exposes the removed message

#### Scenario: Partial extraction
- **WHEN** a page cannot be decoded or a PDF requires a password
- **THEN** Brief identifies the limitation, keeps successful pages searchable and reports incomplete coverage

#### Scenario: Different accounts
- **WHEN** a personal and a work account hold identical bytes
- **THEN** each result follows its own account permissions and analysis choices

### Requirement: Separate evidence and resumable work
Brief SHALL preserve native PDF text, machine transcription and generated descriptions as distinct evidence. Brief SHALL support local OCR when cloud analysis is unavailable. Brief SHALL expose progress by file and page, pause, cancellation and retry.

#### Scenario: Interrupted job
- **WHEN** Brief restarts during a large PDF
- **THEN** completed pages remain available and Brief resumes missing work without repeating successful calls

#### Scenario: Uncertain billing
- **WHEN** a provider request may have completed before a timeout
- **THEN** Brief reports uncertainty and waits for explicit retry

#### Scenario: Local operation
- **WHEN** cloud processing is unavailable for a scanned page
- **THEN** Brief attempts supported local OCR and reports any unavailable language or incomplete result

#### Scenario: Access loss
- **WHEN** an account becomes inaccessible during a job
- **THEN** Brief drops late work and withholds affected live results from all readers and tools

### Requirement: Automatic work respects effective Inbox priority
Brief SHALL index eligible local files at startup and after arrivals within each source's import window. Brief MUST exclude messages with an effective Never decision from file processing and live file evidence. A change away from Never SHALL schedule newly eligible files without another import.

#### Scenario: Effective decision changes
- **WHEN** a message becomes Never during indexing
- **THEN** Brief refuses further dispatch, hides live matches and discards stale results

#### Scenario: Restore a message
- **WHEN** no Never rule remains on a held message
- **THEN** Brief rebuilds its missing file embeddings without downloading the attachment again

#### Scenario: Coverage
- **WHEN** only part of a source has been processed
- **THEN** Settings reports progress by source, dates and unfinished files without claiming coverage across gaps

### Requirement: Compact file indexing overview
Search SHALL summarize file progress, the monthly request balance and the effective analysis provider or local mode. It SHALL disclose source coverage and limit controls on demand. It SHALL keep pending actions and failure notices visible without requiring a disclosure.

#### Scenario: Indexing in progress
- **WHEN** a user opens Search with known file totals
- **THEN** Brief shows the complete and total file counts and the oldest completed date, when available
- **AND** the date does not imply that every newer file is complete
- **AND** expanding coverage shows the per-source counts, local and provider dates and gaps

#### Scenario: Change the shared allowance
- **WHEN** a user opens Edit limit
- **THEN** the editor shows the saved monthly limit or unlimited choice and warns about paid retries
- **AND** Cancel leaves the saved allowance unchanged
- **AND** saving a valid changed limit preserves the pause state and other settings

#### Scenario: Recover from an interruption
- **WHEN** processing pauses, requests run out, or a file needs attention
- **THEN** the overview identifies the condition and shows the applicable next action, including the cost warning before a retry
