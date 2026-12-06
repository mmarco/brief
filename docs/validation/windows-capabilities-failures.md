# Windows task 9 full unit run

2026-10-19, native Windows ARM64, Node 24.22.0. Final command: npm test -- --reporter=json --outputFile=.superpowers/sdd/tasks/task9-final-unit-results.json. Exit 1.

8,251 passed; 372 failed; 8 pending/skipped; 8,631 total. 102 failed test files (Vitest counts nested suites separately). The full Windows gate remains red. Focused task 9 acceptance passes 184 tests. No tests or thresholds were disabled.

The task 10 baseline had 8,201 passed, 373 failed and 8 pending. Failure membership can vary between runs; a newly failing name is not by itself proof of a task 9 regression. Every new name is listed below, followed by the complete inventory. Failure messages and source data remain in the local ignored JSON.

## Failed names absent from the task 10 run

- src/main/workers/whatsappSendCrash.test.ts: an actual worker death after opening accepted file bytes does not authorize another dispatch
- src/main/workers/whatsappSendCrash.test.ts: an exact Sent check recovers a failed local file copy without another upload or send

## Complete failed-file inventory

### src/main/appleMailBodyLimit.test.ts

- retains a full private file when the selected body exceeds its hydration envelope budget, and leaves the body queue
- hydrates the next body when the head of the body queue is oversized, and never selects the oversized one again

### src/main/appleMailCrash.test.ts

- recovers Apple Mail after actual utilityProcess SIGKILL at before-commit
- recovers Apple Mail after actual utilityProcess SIGKILL at after-commit
- recovers Apple Mail after actual utilityProcess SIGKILL at after-write
- recovers Apple Mail after actual utilityProcess SIGKILL at after-rename
- recovers Apple Mail after actual utilityProcess SIGKILL at after-file-commit

### src/main/appleMailRetention.test.ts

- leaves a Disconnect whose file removal failed pending, and the boot replay retries and finishes it
- records message completion before held file work, and a failed file leaves the import complete

### src/main/appleMailSourceDriver.test.ts

- Apple Mail production driver imports typed mail, copies attachments, hydrates body, inspects without QMD and replays unchanged
- reconciles a retained folder move both ways without losing its body or verified file
- keeps a recent moved message’s verified bytes while applying other Mail metadata changes
- keeps verified attachments when the moved Mail file is only partial
- rebinds an older moved message’s pending attachment after Mail supplies its new file
- keeps committed mailbox membership when the Mail store becomes unavailable
- keeps committed pages across cancellation and lost acknowledgments, then completes on resume
- fences body hydration when another connection changes the committed revision
- prepares hydration outside the writer lock and rejects a revision changed before publication
- resumes a budgeted walk from its committed checkpoint after a body hydration between slices

### src/main/deletionReplay.test.ts

- Apple Mail Disconnect: replaySourceRetention finishes a crashed deletion a crash after the journal is written, before any record is removed
- Apple Mail Disconnect: replaySourceRetention finishes a crashed deletion a crash after the records are removed, with file cleanup still pending, is retried until it finishes

### src/main/emailComposeBindings.test.ts

- keeps native Apple compose unavailable before QA readiness and for every other account or From
- checks resolved native identity and dispatch envelope before reaching Mail automation

### src/main/gmailComposeRuntime.test.ts

- readableFileSize throws for a missing file, a directory and an unreadable file

### src/main/gmailCrash.test.ts

- measures import throughput and peak RSS in the actual utility worker

### src/main/gmailPerformance.test.ts

- measures a declared 125-message corpus through actual spawned helpers and five pages

### src/main/legacyFiles.test.ts

- removes a symlinked legacy directory as a link, never its target
- never follows a symlinked connector-state out of the profile
- removes a symlinked memory store as a link, never its target

### src/main/obsidianSourceDriver.test.ts

- 5.1 repository and the file list round-trips a stored note and commits its file row with it
- 5.1 repository and the file list makes no revision for a same-bytes rewrite, and replaces tags and links on a new one
- 5.2 identity across moves keeps the record ID across folders, a rename with an edit, a copy-then-delete and a case-only rename
- 5.2 identity across moves makes a new note when two identical notes go missing
- 5.3 Excluded files never imports a folder or regex match, and imports the rest
- 5.3 Excluded files removes notes excluded later, returns them when lifted, and keeps the last list on a broken file
- 5.3 Excluded files skips an invalid pattern into coverage while the others apply
- 5.3 Excluded files matches a plain entry as Obsidian does: a prefix, ignoring case, with no folder boundary
- 5.3 Excluded files opens no .obsidian file but app.json
- 5.4 removal only on complete evidence marks a deleted note, and clears the mark when it comes back
- 5.4 removal only on complete evidence marks nothing after an empty, cancelled, blocked or replaced walk
- 5.5 links resolve from stored text resolves a link once its target exists, without a new revision of the linking note
- 5.5 links resolve from stored text resolves embeds to files, and never across vaults
- 5.6 a note missing from its vault stays historical evidence, labelled is returned by get_record, list_records and search as Deleted at source, and current after restore
- coverage: partial checks and settings file edges marks nothing removed when a check stops at its page budget, and finishes the removal once complete
- coverage: partial checks and settings file edges keeps the last Excluded files list when app.json is a symbolic link or over 1 MiB
- coverage: link names, partial walks, a refused root and stale requests re-resolves links to a note renamed in place, removed, and restored
- coverage: link names, partial walks, a refused root and stale requests keeps the file rows of a folder it could not list
- coverage: link names, partial walks, a refused root and stale requests reports a vault whose folder macOS will stat but not list as needing permission
- coverage: link names, partial walks, a refused root and stale requests refuses a request made for an older generation
- Delete from Brief (retain-deleted-source-records) purges the note and its stored vault path; later complete walks neither store the path nor recreate the note

### src/main/sourceDispatch.test.ts

- runSourceSpec runs an Outlook Mail spec over a Graph client holding its access token, the fixture fetch in a fixture run
- runSourceSpec stores private copies next to the database, per source
- runSourceSpec the exact options each driver receives apple-mail: index path, 365 days by default or the chosen window, work domains, files root, budget
- runSourceSpec the exact options each driver receives gmail: work domains, files root, budget; days, step and maxFileJobs only when given
- runSourceSpec the exact options each driver receives imessage: the spec itself, region, files root, signal and budget

### src/main/sourceInvariants.appleStores.test.ts

- Apple Mail source invariants B: a walk that fails after a committed page deletes and marks nothing, and the run fails

### src/main/sourceSyncErrors.test.ts

- error origin for the log (log-failure-origins D1) names a TypeError thrown from Brief code and its first frame under src/
- error origin for the log (log-failure-origins D1) never carries the message text, even a message that imitates a frame

### src/main/sourceSyncScheduler.test.ts

- source sync scheduler re-arms and later dispatches when reading the due set throws once
- source sync scheduler keeps draining and re-arms when a settle write throws

### src/main/whatsappSourceDriver.test.ts

- WhatsApp media downloads never sweeps staging folders through a linked account folder

### src/connectors/apple-calendar/no-fixture.test.ts

- no Apple Calendar fixture imports the EventKit stub only from unit tests and test harnesses

### src/connectors/apple-mail/accounts-db.test.ts

- finds the Accounts database beside the Mail store

### src/connectors/apple-mail/emlx.test.ts

- resolveMailboxDir maps an imap URL to its .mbox directory
- resolveMailboxDir percent-decodes folder segments
- resolveMailboxDir nests one .mbox per segment
- resolveMailboxDir handles the local:// scheme

### src/connectors/apple-mail/path.test.ts

- defaultMailIndexPath picks the only V dir when one exists
- defaultMailIndexPath prefers the highest version number across multiple V dirs
- defaultMailIndexPath falls through to the next-newest version if newest has no Envelope Index file
- defaultMailIndexPath ignores non-V directories
- defaultMailIndexPath skips empty (zero-byte) Envelope Index files

### src/connectors/apple-mail/source-mime.test.ts

- source MIME indexing resolves only the observed message/part attachment association and rejects symlink escape
- marks encrypted MIME and unknown separate associations without guessing by filename
- rejects two competing separate-file associations in a sharded mailbox
- rejects attachment names that escape their exact message and part directory

### src/connectors/gmail/auth.test.ts

- per-account token store round-trips each account through the cipher, in its own private file

### src/connectors/gmail/gog-contract.test.ts

- pinned gog command contract supports page tokens, full resources, Discovery params and disk attachments

### src/connectors/gmail/gog-fixture-integration.test.ts

- gog fixture stub, spawned for real getProfile round-trips through an actual child process
- gog fixture stub, spawned for real searchMessages returns FULL bodies — the regression this lane fixes
- gog fixture stub, spawned for real the stub refuses (exit 64) if the token were ever passed in argv
- gog fixture stub, spawned for real 401 → refresh once → retry, all the way across the process boundary
- gog fixture stub, spawned for real history expiry crosses the process boundary as GmailHistoryExpiredError
- gog fixture stub, spawned for real a 429 from the real process is retried after a backoff and then succeeds
- gog fixture stub, spawned for real a hard helper failure becomes GogProcessError carrying the child's stderr
- gog fixture stub, spawned for real non-JSON on the child's stdout is a typed error, not a crash
- gog fixture stub, spawned for real does NOT forward the parent's environment to the child
- source reads use actual spawned list pagination, raw MIME identities and disk output
- preserves history continuation across spawned helper processes
- both fakes answer the second fixture mailbox by its token, with the same message (add-multiple-google-accounts)
- gog fixture stub drafts, spawned for real (add-gmail-compose) spawned and in-process fakes preserve the same HTML and text draft parts
- gog fixture stub drafts, spawned for real (add-gmail-compose) reply → update → send lands a SENT message in history and the draft is gone
- gog fixture stub drafts, spawned for real (add-gmail-compose) deleteDraft removes the draft and its message
- gog fixture stub drafts, spawned for real (add-gmail-compose) a draft made under a fixture-work- token belongs to the work mailbox
- gog fixture stub drafts, spawned for real (add-gmail-compose) reply quotes the original text; update drops the quote unless --quote, which restores it
- gog fixture stub drafts, spawned for real (add-gmail-compose) attach replaces the set (escaped commas kept), clear-attachments empties it, and omitting keeps it
- gog fixture stub drafts, spawned for real (add-gmail-compose) refuses what gog refuses: blank subject or body, a body in argv, unknown flags, disabled commands
- gog fixture stub drafts, spawned for real (add-gmail-compose) concurrent drafts commands against one GOG_HOME each land, with distinct ids
- gog fixture stub drafts, spawned for real (add-gmail-compose) get on a missing draft exits 5 with a 404 envelope, as real gog does
- gog fixture stub drafts, spawned for real (add-gmail-compose) stub exits 64 when the body is in argv
- gog fixture stub drafts, spawned for real (add-gmail-compose) stub refuses drafts commands without BRIEF_GMAIL_FIXTURE in knobs
- gog fixture stub drafts, spawned for real (add-gmail-compose) the same draft sequence observes the same results through the stub and the in-process fixture
- gog fixture stub drafts, spawned for real (add-gmail-compose) quota contention: both fakes refuse a draft write with 429 within a second of a read for the same mailbox

### src/connectors/gmail/gog-process.test.ts

- defaultSpawn writes stdin and closes it

### src/connectors/gmail/gog-writer.test.ts

- GogGmailWriter sends formatted HTML on stdin and plain text through a private temporary file

### src/connectors/gmail/source-process.test.ts

- waits until an uncooperative helper is reaped on cancel
- bounds control stdout and never includes output text in the failure
- accepts a 128 MiB disk-output transfer without buffering bytes in control output

### src/connectors/google-calendar/no-fixture.test.ts

- no Google Calendar fixture imports the fake Calendar API only from unit tests and test harnesses

### src/connectors/apple-notes/source-connector.test.ts

- AppleNotesSourceConnector rejects replaced stores and account mismatches before publishing

### src/connectors/imessage/fixture-integration.test.ts

- imsg fixture integration ImsgClient → fixture → chats.list round-trips real JSON-RPC over stdio
- shared fixture corpus: spawned stub and in-process fake answers every request identically, so unit and e2e runs see the same data
- shared fixture corpus: spawned stub and in-process fake drives the typed source path end to end through the spawned stub, with --db passed through
- cancellation against the spawned helper a cancelled import kills and reaps the helper promptly (measured)

### src/connectors/imessage/imsg-contract.test.ts

- pinned imsg contract is the locked version and documents the flags the source path uses

### src/connectors/imessage/send-client.integration.test.ts

- uses the real imsg stdio client and keeps one send across helper restarts
- send-post-native-exit separates native handoff from reply certainty
- send-malformed-reply separates native handoff from reply certainty
- holds after native persistence until quiescence terminates the helper
- sends a file as its own RPC and accepts an acknowledgement with no native ID

### src/connectors/obsidian/source-connector.test.ts

- Obsidian checks reads only the edited note, and a same-bytes rewrite makes no revision
- Obsidian checks keeps the record for a rename plus an edit in one check
- Obsidian checks treats a copy-then-delete with identical bytes as a move
- Obsidian checks reports a deleted note missing, and restores it at the same path
- read-only boundary never writes, renames, deletes or creates, through a spy over all of node:fs

### src/connectors/obsidian/walk.test.ts

- walk lists files sorted, skips dot-entries and never follows a symbolic link
- walk normalizes NFD file names to NFC but keeps the on-disk spelling to open
- read reads and hashes a stable note, read-only and without following links
- read skips a file that changes between its stats
- read never opens a note over the envelope budget
- read reports an unreadable file without throwing

### src/connectors/outlook-mail/graph-client.test.ts

- downloadAttachment writes a new owner-only file and returns the byte count

### src/connectors/slack/fixture-integration.test.ts

- the Slack fixture answers the same through the stub and the in-process fake
- the Slack fixture reads followed threads, thread replies and the sweep the same through the stub and the in-process fake
- the Slack fixture refuses a named conversation and its threads the same through the stub and the in-process fake
- the Slack fixture refuses a conversation after its first page, and threads inside the walk, the same through the stub and the in-process fake
- the Slack fixture reports scenario invalid-auth identically
- the Slack fixture reports scenario rate-paused identically
- the Slack fixture reports scenario offline identically
- the Slack fixture reports scenario malformed identically
- the Slack fixture reports scenario schema-drift identically
- the Slack fixture walks a long channel page by page through the stub, and goes silent once in the stall variant
- the Slack fixture erases one message offline and keeps it out of a later walk, the same through the stub and the in-process fake

### src/connectors/slack/send-fixture.test.ts

- stub Slack send fixture records an exact raw receipt and replays one authorized post
- stub Slack send fixture recovers a lost acknowledgement without reposting
- stub Slack send fixture refuses a retry that changes text while reusing its digest
- stub Slack send fixture keeps out-of-window and invalid native evidence inconclusive
- stub Slack send fixture sends to a held channel that was never selected for history import

### src/connectors/slack/slacrawl-client.test.ts

- the command boundary gives the child a minimal environment
- results and errors reports sync progress and the result
- results and errors reads the followed-threads view down to a mark, thread replies and a sweep
- results and errors sends only the fixed command, with text on bounded stdin and a verified receipt
- eraseMessage runs the one pinned offline shape without the session and returns the confirmed erase

### src/connectors/whatsapp/fixture-integration.test.ts

- the WhatsApp fixture the spawned stub and the in-process fake produce identical stores
- the WhatsApp fixture erases one message offline, never reads it back, and keeps it out of later syncs

### src/connectors/whatsapp/schema.test.ts

- the pinned wacli schema contract cleans capture scratch after a reviewed source-commit mismatch

### src/connectors/whatsapp/wacli-client.test.ts

- the child environment carries no Brief secret and points HOME inside the private store

### src/connectors/whatsapp/whatsappSendProtocol.test.ts

- the WhatsApp send fixture replays an old file receipt without opening the file and rejects a row lost before execute
- the WhatsApp send fixture rejects a same-byte foreign inode before upload after accepting the original file identity
- the WhatsApp send fixture accepts reordered nested quote, file and group fields under the Go digest
- the WhatsApp send fixture keeps a concurrently uploading file in progress until its owner settles
- the WhatsApp send fixture replays a receipt committed before an interrupted response without another send
- the WhatsApp send fixture counts one native seam on same-ID replay and leaves interrupted dispatch uncertain
- the WhatsApp send fixture keeps file pre-dispatch interruption safe and counts group partial membership once

### src/db/imessage/imessageAccounts.test.ts

- iMessage accounts keys the default store, a dev override and the fixture as separate accounts

### src/db/obsidian/obsidianInspection.test.ts

- Obsidian coverage names the vault and says an import is pending until a check completes
- Obsidian coverage keeps notes browsable when macOS blocks the vault, and says so
- Obsidian coverage counts removed, excluded, invalid entries and unreadable notes
- Obsidian list and detail pages newest note date first, then newest modification, with a cursor that round-trips
- Obsidian list and detail marks a removed note in the list and says since when and why in its detail
- Obsidian list and detail groups links and maps each resolved body link to its note
- coverage: list cursor refuses a malformed cursor

### src/db/rag/rag.index.test.ts

- vec0 tables (worker start) drops the old caches and accepts a 768-float row keyed by BigInt
- document text renders every source kind from the sanitized reader, never raw payload fields
- document text names Slack parties and never writes their handles into the text
- document text uses the preview when there is no body, and the card name when there is no title
- document text indexes records of every kind, keeps cards separate, and serves preview-only records
- indexing replaces the chunk set on an edit and leaves it alone when the text is unchanged
- indexing keeps the old chunk set when writing the new one fails partway
- indexing keeps retained records after a keep disconnect and drops deleted ones
- indexing rebuild clears only the derived index and re-indexes
- all-day occurrences marks an all-day occurrence in the index and on its hit, and a timed one not
- embedding does not store a vector for a chunk replaced mid-batch
- embedding stores nothing when the model is disabled mid-batch
- embedding leaves chunks unembedded on abort and embeds them on a later step
- embedding keeps vectors across disable and re-enable, and discards them for another artifact
- embedding removes vectors of deleted chunks
- eligibility and results hides a deleting account's records at once and serves a retained disconnected one
- eligibility and results does not serve a record edited since it was indexed
- eligibility and results returns a long record once, with its best chunk snippet
- eligibility and results cuts snippets at a word boundary like upstream
- identifiers typed as written (match-identifiers-in-search) finds a body mentioning an address or a reference by its typed form, and keeps the joined form

### src/db/rag/rag.parity.test.ts

- Ollama down (lexical) indexes every fixture without embeddings
- Ollama down (lexical) hybrid falls back to lexical when the query cannot be embedded
- Ollama down (lexical) semantic falls back to lexical
- Ollama down (lexical) explicit lexical mode has no warning
- Ollama down (lexical) never raises on a malformed query
- Ollama down (lexical) returns the chunk that holds the words
- Ollama up (fake embedder) embeds every chunk
- Ollama up (fake embedder) semantic search
- Ollama up (fake embedder) hybrid search fuses both rankers
- Ollama up (fake embedder) re-indexing unchanged records writes nothing and embeds nothing

### src/db/rag/scopedSearch.test.ts

- applies source scope before lexical and vector candidate limits
- applies date, Contact role and image scope before every candidate limit and the person leg
- applies thread scope before every candidate limit (broaden-ask-tools)
- keeps the global KNN for an empty scope, over-fetching past Slack profile chunks and dropping them before fusion
- counts Slack profile chunks from slack_profiles through the chunk key, stopping at the cap
- applies group and relationship scope before the vector candidate limit (add-contact-management)

### src/db/whatsapp/whatsappRetrieval.test.ts

- excludes sender-deleted before cleanup, after indexing, rebuild and restart, preserving stored markers and snapshots
- excludes deleted-for-me before cleanup, after indexing, rebuild and restart, preserving stored markers and snapshots
- never indexes a fully committed sender-deleted tombstone as searchable chat metadata
- never indexes a fully committed deleted-for-me tombstone as searchable chat metadata
- re-indexes a WhatsApp chat's earlier messages when its stored name changes, and only then

### src/db/whatsapp/whatsappSendFiles.test.ts

- rejects a symlink replacement of a leased private file

### src/main/emailCompose/appleMailNative.test.ts

- native Apple Mail readonly factory passes only a verified MIME body through the exact owned-binding comparison path
- native Apple Mail readonly factory compares native Message-ID "<m@example.test>" without weakening stored MIME identity (found)
- native Apple Mail readonly factory compares native Message-ID "m@example.test" without weakening stored MIME identity (found)
- native Apple Mail readonly factory compares native Message-ID "other@example.test" without weakening stored MIME identity (gone)
- native Apple Mail readonly factory compares native Message-ID "M@example.test" without weakening stored MIME identity (gone)
- native Apple Mail readonly factory compares native Message-ID "<m@example.test" without weakening stored MIME identity (gone)
- native Apple Mail readonly factory compares native Message-ID "m@example.test>" without weakening stored MIME identity (gone)
- native Apple Mail readonly factory compares native Message-ID " m@example.test " without weakening stored MIME identity (gone)
- native Apple Mail readonly factory compares native Message-ID "m@example.test\r\nInjected: value" without weakening stored MIME identity (gone)

### src/main/emailCompose/appleMailQa.test.ts

- native Apple Mail QA authorization accepts a development manifest bound to the exact owned temp profile and pinned identity
- native Apple Mail QA authorization refuses symlinks, wrong owners or modes, oversized files and untrusted manifest fields
- native Apple Mail QA authorization allows dispatch only to the single authorized recipient with no copied recipients

### src/main/emailCompose/files.test.ts

- stages private mode-0600 copies with distinct IDs and shared safe filenames
- stages actual provider bytes unselected and releases new batch files after a later failure
- rejects selected symlinks, symlinked directories, traversal and another account
- detects same-size tampering and refuses a symlink substituted for an owned copy
- cleans only removed unleased copies belonging to this draft
- keeps unknown-attempt bytes and limits attempt resolution to its immutable file set
- can release removed unleased bytes after the local draft is discarded

### src/main/emailCompose/retention.test.ts

- quiesces and removes only the deleting account private files and preparation in bounded batches

### src/main/ipc/content.test.ts

- Reveal names a verified retained copy locally and sends only its resulting path to Finder
- Outlook: Reveal and Save a copy resolve a file attachment or attached email by its ID and refuse a changed or missing copy

### src/main/media/contentMedia.test.ts

- refuses symlinks, different-sized legacy copies and replaced inodes

### src/main/media/media-cache.test.ts

- refuses symlink escapes for cache partitions and original-version cache keys differ

### src/main/media/obsidianContentMedia.test.ts

- Obsidian embeds in the gallery keeps expanded formats Reveal-only and refuses conversion and PDF work for vault embeds
- Obsidian embeds in the gallery revokes a deleted vault grant without entering the private-copy cache or altering vault files
- Obsidian embeds in the gallery offers the image and video from the vault, lists the PDF for Reveal, once each, in embed order
- Obsidian embeds in the gallery shows an image edited after the last check as changed until the next check records it
- Obsidian embeds in the gallery refuses a file replaced by a symbolic link, and a path escaping the vault
- Obsidian embeds in the gallery opens the vault file through the vault mode when it is available (the spy below sees it)
- Obsidian embeds in the gallery a removed note grants nothing and reads no vault file
- Obsidian embeds in the gallery a disconnected vault kept grants nothing and reads no vault file
- Obsidian embeds in the gallery a blocked vault grants nothing and reads no vault file
- Reveal of an embedded file shows the original in Finder by the embed id alone, and refuses once the note is removed
- a retained or purged note (retain-deleted-source-records) a note Deleted at source gains no private copy, and Delete from Brief revokes it without touching the vault

### src/main/media/pdf-viewer.test.ts

- refuses a tampered viewer asset and a symlink before creating a renderer

### src/main/microsoft/credentialStore.test.ts

- Microsoft token cache store keeps one encrypted file per account, never in plain text

### src/main/sources/appleRetentionModules.test.ts

- Apple Mail afterReplay (F7) removes a private copy queued for cleanup, even while Mail stays disconnected

### src/main/sources/drainFiles.test.ts

- drainFiles tolerates an ordinary failed batch, logging it, and drains the rest
- drainFiles settleQuietly logs the failure that ends it and resolves

### src/main/storage/appleMailFileStore.test.ts

- keeps disk failures retryable, detects same-size corruption and rejects disabled retry
- a failure after the bytes were measured, and a Retry of a missing copy, leave no stored size or digest
- completes a metadata check with files pending and drains a bounded file phase
- reports unavailable local bytes and succeeds after Mail supplies a resource
- rejects hostile destinations, symlinks, mismatched accounts and declared sizes
- fences Disconnect on an independent connection at afterWrite
- fences Disconnect on an independent connection at afterRename
- does not let stale publication or failure replace a newer attempt on a second connection
- streams a 256 MiB local attachment with bounded external memory and no size cutoff
- does not let an old file failure erase a replacement part job on another connection
- stops acquisition on permission loss instead of completing an empty file run
- returns a copy the pass itself cancelled to pending instead of failing it with a numeric code
- shows a deleted message’s held copy in the retained detail, removes only Brief’s copy, and leaves the Mail store unchanged

### src/main/storage/gmailFileStore.test.ts

- rejects traversal and symlink paths and detects disappeared files

### src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies copies same-named originals separately, leaves originals untouched, and marks absent ones unavailable
- iMessage attachment copies re-checks unavailable originals each run: a large file that appears is copied, a symlink escape is refused
- iMessage attachment copies refuses traversal, paths outside the root and symlinked directories
- iMessage attachment copies retries a changed original and a full disk, supports cancel, and never publishes a partial copy
- iMessage attachment copies a failure after the bytes were measured, and a Retry of a missing copy, leave no stored size or digest
- iMessage attachment copies fences publication when a second connection disconnects mid-copy, and needs a reconnect to retry
- a copied message deleted at source, then Delete from Brief (retain-deleted-source-records) shows its held copy in the retained detail, removes only Brief’s copy, and leaves the Messages originals unchanged

### src/main/storage/slackFileStore.test.ts

- Slack download crash cleanup removes a crashed download's staging folder and temp file before the next download, and never its own live staging

### src/main/storage/sourceFileExport.test.ts

- refuses symbolic destinations, source aliases, changed sources and deletion before publication without partial files

### src/main/storage/sourceFileNaming.test.ts

- gmail named copies uses flat timestamp names and a stable ID for same-minute duplicates
- apple-mail named copies uses flat timestamp names and a stable ID for same-minute duplicates
- imessage named copies uses flat timestamp names and a stable ID for same-minute duplicates
- whatsapp named copies uses flat timestamp names and a stable ID for same-minute duplicates
- keeps the old copy ready after a local destination refusal and can retry

### src/main/storage/sourceFileNamingFences.test.ts

- publishes and reveals a verified empty file with private modes and no transfer leftovers

### src/main/storage/sourceFileSafety.test.ts

- refuses traversal, foreign-account paths, invalid account identities and symlink ancestors

### src/main/storage/whatsappFileStore.test.ts

- sweeps only owned transfer directories and preserves readable .staging files
- takes a phone re-upload only from a regular file inside the store's media folder, never through a symlink
- refuses a store whose media folder is itself a symlink, even to a path that looks inside

### src/main/workers/backfill-worker.test.ts

- backfill-worker — failures are reported, never thrown a driver failure carries its origin: a class and a frame in the worker-side code, never the message

### src/main/workers/chatDraftFileWorker.test.ts

- refuses linked selections, replaced originals and unwritable roots without partial publication

### src/main/workers/media-worker.test.ts

- stages only a descriptor-verified original and refuses changed identities/digests/symlinks

### src/main/workers/retrieval-worker.test.ts

- answers status, validates queries and rebuilds only derived data
- falls back to lexical with a reason and never an empty complete answer
- preserves scope through worker queries and keyword fallback
- serves hybrid results once chunks are embedded and reports indexing until then
- lets a foreground query preempt background embedding and answer quickly
- drops a cancelled query and answers the newer one
- yields metadata between accounts and serves lexical queries before the metadata completes
- answers keyword counts per source kind with the indexing flag, and refuses an oversized query

### src/main/workers/whatsappSendCrash.test.ts

- an actual worker death after opening accepted file bytes does not authorize another dispatch
- an exact Sent check recovers a failed local file copy without another upload or send
- real fixture upload survives worker death with a durable child barrier and status-only settlement
- real fixture ack before stdout survives worker death and publishes once after child quiescence
- owned process death before-mirror leaves helper acknowledgement recoverable before store release
- owned process death after-mirror leaves helper acknowledgement recoverable before store release
- owned release worker death after-proof replays only from the exact durable store proof
- owned release worker death after-remove replays only from the exact durable store proof

### src/shared/node/imessageStoreIdentity.test.ts

- binds one real store inode and refuses a symlinked database

### src/validation/mail-backends/baselines.test.ts

- runs both source drivers against run-owned DBs and file jobs

### src/validation/mail-backends/compare.test.ts

- records field-level baseline findings without redefining the independent oracle
- reports missing Gmail internalDate as an acquisition error, not empty success

### src/validation/mail-backends/fixtures.test.ts

- maps corpus headers, MIME payloads and role-aware Apple rows before invoking drivers
- runs controlled binary attachments through both real source drivers and durable file jobs

### src/validation/mail-backends/lifecycle.test.ts

- converges actual Gmail storage across replay, arrival, metadata/move, deletion, narrow window and expired history

### src/validation/mail-backends/offline.test.ts

- reopens retained bodies and verifies complete attachment bytes in a fresh process without either upstream fixture

### src/validation/mail-backends/run.test.ts

- mail validation isolation allocates private directories and refuses real-profile roots
- mail validation isolation requires both manifest membership and actual resource labels for cleanup

### src/connectors/testing/media/formats.test.ts

- keeps every tiny generated fixture licensed, described and hash-pinned

### src/main/sources/obsidian/fixture.test.ts

- BRIEF_OBSIDIAN_FIXTURE is ignored outside a dev build, where no fixtures are installed
- the synthetic vault imports with every covered feature

### src/main/sources/obsidian/module.test.ts

- 6.1 Connect connects a vault named after its folder, returns before the import, and imports in the background
- 6.3 access states shows permission needed with the System Settings link and keeps the notes
- 6.3 access states a missing folder is unavailable, retried, and recovers on its own; a replaced one waits for Reimport
- 6.4 per-vault context Connect as work labels notes work
- 6.4 per-vault context Connect as personal labels notes personal
- 6.4 per-vault context Connect as undefined labels notes ambiguous
- 6.4 per-vault context relabels every stored note, removed ones too, reading no vault file and keeping chunks
- 6.4 per-vault context relabels once a check that held the vault ends, notes it wrote included
- 6.5 Disconnect keep leaves every vault file with the same bytes, times and names

### src/main/sources/obsidian/openInObsidian.test.ts

- Open in Obsidian builds the request in main from the stored note, encoding spaces and non-ASCII
- Open in Obsidian refuses removed notes, unavailable or blocked vaults, other sources, and a Mac without Obsidian
- Open in Obsidian refuses a note whose path another file took since the last check
- Open in Obsidian leaves the general external-URL allowlist refusing obsidian:

### src/main/sources/slack/binary.test.ts

- slacrawlBinaryPathFor prefers the explicit override with the dev switches only
- slacrawlBinaryPathFor runs the fixture stub with the dev switches
- slacrawlBinaryPathFor ignores the fixture switch without them
- slacrawlBinaryPathFor uses the packaged copy in a production build
- slacrawlBinaryPathFor uses the checkout copy in a dev build, never the dev bundle

### src/main/sources/slack/credential.test.ts

- Slack credential round-trips through the cipher, owner-only, with no plaintext on disk
- a prepared Slack credential replaces nothing until commit; undo puts back the earlier file or removes a new one; discard leaves no trace
- a prepared Slack credential a cipher that cannot encrypt is secure storage unavailable, for saving and preparing alike, and writes nothing
- a prepared Slack credential the boot sweep asks again before each removal and leaves half-written files while a sign-in runs

### src/main/sources/microsoft/outlookMail.test.ts

- a Microsoft token cache is saved only after its account row commits (D136) a cache save that fails after the row commits reads Permission missing, and Connect recovers it

### src/main/sources/whatsapp/binary.test.ts

- wacliBinaryPathFor runs the fixture stub in a dev build
- wacliBinaryPathFor ignores the fixture switch outside dev
- wacliBinaryPathFor uses the packaged copy in a production build
- wacliBinaryPathFor uses the checkout copy in a dev build, never the dev bundle

### src/shared/web/ipc/contract.test.ts

- the IPC declaration sends every declared event from main, and only through events.ts
- the IPC declaration registers IPC only through the registry

### tests/architecture.test.ts

- no-sql-outside-db keeps production SQL in src/db noun modules or the exact temporary allowlist
- no-sql-outside-db keeps no stale or unexplained allowlist entry
- architecture adds no new layering violation
- import graph resolves path aliases and classifies type-only re-exports (phase-0 review F2, F8)

### tests/askBench.test.ts

- refuseLiveProfile refuses the live profile folder and anything under it, including through a symlink, and allows an owned copy

### tests/checkNewSourceKind.test.ts

- new source kind scratch proof keeps the exact compiler failure files in the connector guide

### tests/installHelper.test.ts

- install-helper reuse from the main checkout clones a matching install whole, keeping the executable bit
- install-helper reuse from the main checkout refuses a symlinked helper directory or binary
- install-helper reuse from the main checkout reuses only a lock that pins a team, and only a copy that verifies, removing a copy that does not
- install-helper reuse from the main checkout the real signature check refuses unsigned code, a symlink, and the wrong team
- install-helper reuse from the main checkout finds the main checkout from a linked worktree, and none from the main checkout itself

### tests/ipcDeclaration.test.ts

- a new reader read the window asks for touches at most three places: the channels.ts + contract.ts declaration, its db reads table and its hook
- a new reader read the window asks for needs each of those places: without one, the typecheck names what is missing

### tests/mainComposition.test.ts

- the main entry is the only importer of the modules bundled into it

### tests/microsoftImports.test.ts

- Microsoft packages stay contained (design D133) only msalAuth.ts imports MSAL
- Microsoft packages stay contained (design D133) only graph-transport.ts imports the Graph SDK
- Microsoft packages stay contained (design D133) sees subpath imports (src/mcp reaches the MCP SDK only through subpaths)

### tests/probeGmailCompose.test.ts

- the probe refuses to start as a script: exits 2 without the flag, a client or gog, and --help only prints

### tests/probeHotReads.test.ts

- the probe runs only as the entry module an importing script gets the helpers and the probe does not run
- the probe runs only as the entry module reads a populated 071 profile to its footer, reporting the eligibility-bound reads as skipped
- the probe runs only as the entry module run as the entry (npm run probe:hot-reads), it runs and reports a missing profile

### tests/probeOutlookMail.test.ts

- the probe refuses to start as a script without --yes-real-account
- the probe refuses to start as a script without BRIEF_MICROSOFT_CLIENT_ID

### tests/sourceRules.test.ts

- production source rules walks production source once and reports every violated rule with path and line

The two WhatsApp worker names absent from the task 10 failure inventory failed with whatsapp-send-file-lease-changed (one also had EPERM cleanup). Both passed in a targeted native rerun without code changes: 2 passed, 10 unmatched tests skipped. The full-run total remains 372 failed; this rerun does not turn that gate green.
