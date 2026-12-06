# Windows unit validation checkpoint

The fresh full Windows ARM64 unit run exits **0** with **8,848 passed, 0 failed and 28 pending out of 8,876**, and all suites pass. It includes the owned backfill-worker SQLite cleanup fix: the earlier teardown failure reproduced in isolation and all 20 focused worker tests then passed after closing that handle. This checkpoint predates reconciliation of seven newer main commits; it is not the final reconciled-candidate gate.

The prior quiet run reported 8,847 passed and one media fixture failure. That fixture now obtains a lossless NTFS identity from the existing source-file owner; all 16 focused media worker, pipeline and cache tests pass.

The previous failures below are a historical inventory, not the current unresolved set. Subsequent runs repaired Windows permissions, junctions, owned crash processes, helper download dispatch and retained-source fixture setup. No broad unit selection exclusion was added; Windows test hosts are bounded to three workers, while Mac worker settings are unchanged. Native Mac validation remains deferred.

# Windows full-unit diagnostic failure inventory

Run on the working tree based on b697cfeabcb336f7891649f0a2ee6e93767e70f7, before the subsequent path, permissions, fixture-byte and owned-parent repairs. This is not final candidate acceptance. Source/documentation additions were in progress during this diagnostic run.

Passed: 8789; failed: 75; pending: 8; total: 8872. The full unit gate remains red.

## src/main/appleMailCrash.test.ts

- recovers Apple Mail after actual utilityProcess SIGKILL at after-commit
- Classification: deadline

## src/main/appleMailCrash.test.ts

- recovers Apple Mail after actual utilityProcess SIGKILL at after-write
- Classification: deadline

## src/main/deletionReplay.test.ts

- Apple Mail Disconnect: replaySourceRetention finishes a crashed deletion a crash after the records are removed, with file cleanup still pending, is retried until it finishes
- Classification: assertion or runtime

## src/main/emailComposeBindings.test.ts

- keeps native Apple compose unavailable before QA readiness and for every other account or From
- Classification: assertion or runtime

## src/main/emailComposeBindings.test.ts

- checks resolved native identity and dispatch envelope before reaching Mail automation
- Classification: assertion or runtime

## src/main/gmailComposeRuntime.test.ts

- readableFileSize throws for a missing file, a directory and an unreadable file
- Classification: assertion or runtime

## src/main/gmailCrash.test.ts

- measures import throughput and peak RSS in the actual utility worker
- Classification: deadline

## src/main/legacyFiles.test.ts

- removes a symlinked legacy directory as a link, never its target
- Classification: link or privilege

## src/main/legacyFiles.test.ts

- never follows a symlinked connector-state out of the profile
- Classification: link or privilege

## src/main/legacyFiles.test.ts

- removes a symlinked memory store as a link, never its target
- Classification: link or privilege

## src/main/obsidianSourceDriver.test.ts

- coverage: partial checks and settings file edges keeps the last Excluded files list when app.json is a symbolic link or over 1 MiB
- Classification: link or privilege

## src/main/sourceDispatch.test.ts

- runSourceSpec runs an Outlook Mail spec over a Graph client holding its access token, the fixture fetch in a fixture run
- Classification: assertion or runtime

## src/main/sourceDispatch.test.ts

- runSourceSpec stores private copies next to the database, per source
- Classification: assertion or runtime

## src/main/sourceDispatch.test.ts

- runSourceSpec the exact options each driver receives apple-mail: index path, 365 days by default or the chosen window, work domains, files root, budget
- Classification: assertion or runtime

## src/main/sourceDispatch.test.ts

- runSourceSpec the exact options each driver receives gmail: work domains, files root, budget; days, step and maxFileJobs only when given
- Classification: assertion or runtime

## src/main/sourceDispatch.test.ts

- runSourceSpec the exact options each driver receives imessage: the spec itself, region, files root, signal and budget
- Classification: assertion or runtime

## src/main/sourceInvariants.appleStores.test.ts

- Apple Mail source invariants B: a walk that fails after a committed page deletes and marks nothing, and the run fails
- Classification: assertion or runtime

## src/main/whatsappSourceDriver.test.ts

- WhatsApp media downloads never sweeps staging folders through a linked account folder
- Classification: link or privilege

## src/connectors/apple-mail/accounts-db.test.ts

- finds the Accounts database beside the Mail store
- Classification: assertion or runtime

## src/connectors/apple-mail/emlx.test.ts

- resolveMailboxDir maps an imap URL to its .mbox directory
- Classification: assertion or runtime

## src/connectors/apple-mail/emlx.test.ts

- resolveMailboxDir percent-decodes folder segments
- Classification: assertion or runtime

## src/connectors/apple-mail/emlx.test.ts

- resolveMailboxDir nests one .mbox per segment
- Classification: assertion or runtime

## src/connectors/apple-mail/emlx.test.ts

- resolveMailboxDir handles the local:// scheme
- Classification: assertion or runtime

## src/connectors/apple-mail/path.test.ts

- defaultMailIndexPath picks the only V dir when one exists
- Classification: assertion or runtime

## src/connectors/apple-mail/path.test.ts

- defaultMailIndexPath prefers the highest version number across multiple V dirs
- Classification: assertion or runtime

## src/connectors/apple-mail/path.test.ts

- defaultMailIndexPath falls through to the next-newest version if newest has no Envelope Index file
- Classification: assertion or runtime

## src/connectors/apple-mail/path.test.ts

- defaultMailIndexPath ignores non-V directories
- Classification: assertion or runtime

## src/connectors/apple-mail/path.test.ts

- defaultMailIndexPath skips empty (zero-byte) Envelope Index files
- Classification: assertion or runtime

## src/connectors/apple-mail/source-mime.test.ts

- source MIME indexing resolves only the observed message/part attachment association and rejects symlink escape
- Classification: link or privilege

## src/connectors/apple-notes/source-connector.test.ts

- AppleNotesSourceConnector rejects replaced stores and account mismatches before publishing
- Classification: assertion or runtime

## src/connectors/imessage/fixture-integration.test.ts

- imsg fixture integration ImsgClient → fixture → chats.list round-trips real JSON-RPC over stdio
- Classification: assertion or runtime

## src/connectors/imessage/fixture-integration.test.ts

- shared fixture corpus: spawned stub and in-process fake answers every request identically, so unit and e2e runs see the same data
- Classification: assertion or runtime

## src/connectors/imessage/fixture-integration.test.ts

- shared fixture corpus: spawned stub and in-process fake drives the typed source path end to end through the spawned stub, with --db passed through
- Classification: assertion or runtime

## src/connectors/imessage/fixture-integration.test.ts

- cancellation against the spawned helper a cancelled import kills and reaps the helper promptly (measured)
- Classification: deadline

## src/connectors/imessage/imsg-contract.test.ts

- pinned imsg contract is the locked version and documents the flags the source path uses
- Classification: assertion or runtime

## src/connectors/imessage/send-client.integration.test.ts

- uses the real imsg stdio client and keeps one send across helper restarts
- Classification: assertion or runtime

## src/connectors/imessage/send-client.integration.test.ts

- send-post-native-exit separates native handoff from reply certainty
- Classification: assertion or runtime

## src/connectors/imessage/send-client.integration.test.ts

- send-malformed-reply separates native handoff from reply certainty
- Classification: assertion or runtime

## src/connectors/imessage/send-client.integration.test.ts

- holds after native persistence until quiescence terminates the helper
- Classification: assertion or runtime

## src/connectors/imessage/send-client.integration.test.ts

- sends a file as its own RPC and accepts an acknowledgement with no native ID
- Classification: assertion or runtime

## src/db/imessage/imessageAccounts.test.ts

- iMessage accounts keys the default store, a dev override and the fixture as separate accounts
- Classification: link or privilege

## src/main/emailCompose/appleMailQa.test.ts

- native Apple Mail QA authorization accepts a development manifest bound to the exact owned temp profile and pinned identity
- Classification: assertion or runtime

## src/main/emailCompose/appleMailQa.test.ts

- native Apple Mail QA authorization refuses symlinks, wrong owners or modes, oversized files and untrusted manifest fields
- Classification: link or privilege

## src/main/emailCompose/appleMailQa.test.ts

- native Apple Mail QA authorization allows dispatch only to the single authorized recipient with no copied recipients
- Classification: assertion or runtime

## src/main/ipc/content.test.ts

- Reveal names a verified retained copy locally and sends only its resulting path to Finder
- Classification: link or privilege

## src/main/ipc/content.test.ts

- Outlook: Reveal and Save a copy resolve a file attachment or attached email by its ID and refuse a changed or missing copy
- Classification: assertion or runtime

## src/main/storage/appleMailFileStore.test.ts

- rejects hostile destinations, symlinks, mismatched accounts and declared sizes
- Classification: link or privilege

## src/main/storage/gmailFileStore.test.ts

- rejects traversal and symlink paths and detects disappeared files
- Classification: link or privilege

## src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies copies same-named originals separately, leaves originals untouched, and marks absent ones unavailable
- Classification: assertion or runtime

## src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies re-checks unavailable originals each run: a large file that appears is copied, a symlink escape is refused
- Classification: link or privilege

## src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies refuses traversal, paths outside the root and symlinked directories
- Classification: link or privilege

## src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies retries a changed original and a full disk, supports cancel, and never publishes a partial copy
- Classification: assertion or runtime

## src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies a failure after the bytes were measured, and a Retry of a missing copy, leave no stored size or digest
- Classification: assertion or runtime

## src/main/storage/imessageFileStore.test.ts

- iMessage attachment copies fences publication when a second connection disconnects mid-copy, and needs a reconnect to retry
- Classification: assertion or runtime

## src/main/storage/imessageFileStore.test.ts

- a copied message deleted at source, then Delete from Brief (retain-deleted-source-records) shows its held copy in the retained detail, removes only Brief’s copy, and leaves the Messages originals unchanged
- Classification: assertion or runtime

## src/main/storage/whatsappFileStore.test.ts

- sweeps only owned transfer directories and preserves readable .staging files
- Classification: link or privilege

## src/main/storage/whatsappFileStore.test.ts

- takes a phone re-upload only from a regular file inside the store's media folder, never through a symlink
- Classification: assertion or runtime

## src/main/storage/whatsappFileStore.test.ts

- refuses a store whose media folder is itself a symlink, even to a path that looks inside
- Classification: link or privilege

## src/main/workers/media-worker.test.ts

- stages only a descriptor-verified original and refuses changed identities/digests/symlinks
- Classification: link or privilege

## src/shared/node/imessageStoreIdentity.test.ts

- binds one real store inode and refuses a symlinked database
- Classification: link or privilege

## src/validation/mail-backends/baselines.test.ts

- runs both source drivers against run-owned DBs and file jobs
- Classification: assertion or runtime

## src/validation/mail-backends/compare.test.ts

- records field-level baseline findings without redefining the independent oracle
- Classification: assertion or runtime

## src/validation/mail-backends/compare.test.ts

- reports missing Gmail internalDate as an acquisition error, not empty success
- Classification: assertion or runtime

## src/validation/mail-backends/fixtures.test.ts

- maps corpus headers, MIME payloads and role-aware Apple rows before invoking drivers
- Classification: assertion or runtime

## src/validation/mail-backends/fixtures.test.ts

- runs controlled binary attachments through both real source drivers and durable file jobs
- Classification: assertion or runtime

## src/validation/mail-backends/lifecycle.test.ts

- converges actual Gmail storage across replay, arrival, metadata/move, deletion, narrow window and expired history
- Classification: assertion or runtime

## src/validation/mail-backends/offline.test.ts

- reopens retained bodies and verifies complete attachment bytes in a fresh process without either upstream fixture
- Classification: assertion or runtime

## src/validation/mail-backends/run.test.ts

- mail validation isolation allocates private directories and refuses real-profile roots
- Classification: assertion or runtime

## src/validation/mail-backends/run.test.ts

- mail validation isolation requires both manifest membership and actual resource labels for cleanup
- Classification: assertion or runtime

## src/connectors/testing/media/formats.test.ts

- keeps every tiny generated fixture licensed, described and hash-pinned
- Classification: assertion or runtime

## src/main/sources/microsoft/outlookMail.test.ts

- a Microsoft token cache is saved only after its account row commits (D136) a cache save that fails after the row commits reads Permission missing, and Connect recovers it
- Classification: assertion or runtime

## src/main/sources/obsidian/fixture.test.ts

- BRIEF_OBSIDIAN_FIXTURE is ignored outside a dev build, where no fixtures are installed
- Classification: assertion or runtime

## src/main/sources/obsidian/openInObsidian.test.ts

- Open in Obsidian builds the request in main from the stored note, encoding spaces and non-ASCII
- Classification: assertion or runtime

## tests/askBench.test.ts

- refuseLiveProfile refuses the live profile folder and anything under it, including through a symlink, and allows an owned copy
- Classification: link or privilege

## tests/checkNewSourceKind.test.ts

- new source kind scratch proof keeps the exact compiler failure files in the connector guide
- Classification: assertion or runtime
