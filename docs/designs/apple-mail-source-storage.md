# Apple Mail source storage

> **Task 17.10 of `add-browser-session-sources` (2026-12) removed the local Envelope Index reader and the Mail.app compose path that this document describes.** Apple Mail reads and writes iCloud Mail in the Brief-owned Chrome now; see [Apple Mail](../sources/apple-mail.md). Migration 014's tables and the mailbox-role rules still apply.

Implemented for master increment 3, September 2026. The earlier Apple Mail
connector documents describe the legacy importer retained for regression tests.
Normal Connect/Reimport/resume uses this source path exclusively.

## Ownership

| Module | Responsibility |
| --- | --- |
| `connectors/apple-mail/source-reader.ts` | Read-only Envelope Index, role-aware keyset pages, store binding |
| `source-connector.ts` | Typed envelopes, fixed-window checkpoints, retained-key deletion and mailbox-move verification |
| `source-mime.ts`, `transfer-decoder.ts` | Bounded MIME metadata/offset indexing and streamed transfer decoding |
| `db/migrations/014_apple_mail_source.sql`, `db/appleMail.ts` | Source/child tables, normalized read fields, atomic attachment replacement |
| `db/appleMailAccounts.ts`, `db/appleMailFiles.ts` | Account/control generations, file jobs and durable cleanup |
| `main/appleMailSourceDriver.ts`, `main/appleMailFileStore.ts` | Shared worker/fallback driver, private file publication, body hydration |
| `main/appleMailCleanup.ts` | Source-wide retirement and Disconnect recovery |
| `db/appleMailInspection.ts` | Summary-only list queries, safe detail, independent message/file status |

`Connector<SourceEnvelope>` retains the one lifecycle. UtilityClient owns the
backfill worker and its own WAL connection. The renderer receives inspection
metadata and stored attachment IDs, never acquisition paths or byte buffers.
The existing attachment-action IPC channel is shared with Gmail; its historical
`gmailAttachmentAction` name does not grant arbitrary filesystem access.

## Source identity and coverage

Identity is `(store epoch, decoded mailbox authority, messages.ROWID)`. An epoch
binds a canonical Envelope Index path plus device/inode. Replacing that index
requires an explicit reimport, disables old epochs and retains their imported
records until source Disconnect. RFC Message-ID is metadata, never a dedupe key.
Safe account-root entries such as `ews://ACCOUNT/` are catalog metadata. They
contribute neither acquisition accounts nor account-presence evidence. Only
concrete mailbox URLs supply those authorities. Message rows still require a
concrete folder, and malformed URLs remain explicit failures.

Startup retries enabled accounts through the normal metadata path, including
accounts with an obsolete discovery block. Validated outcomes update durable
health; only a completed check advances last-success. File-only and stale work
cannot clear metadata failures. A changed canonical path, device or inode still
requires explicit Reimport to bind a new epoch. This preserves retained old
records and does not silently accept a different store.

Mailbox renames retain native identity; delete/reinsert moves may create a new
record. Contradictory provenance fails instead of merging.
After the windowed walk, retained-key verification compares the exact stored
mailbox URL with the current Envelope Index row. A move commits a new mailbox
under the same record ID. A hydrated body and verified attachment copy stay
available when the destination source is partial or confirms the same MIME
parts; uncopied attachment locators are rebound when the moved file appears.
An unavailable Mail store leaves the last committed mailbox in place;
absence from a narrowed walk still does not imply deletion. Only a message in
the account's exact Inbox folder appears in Brief's Inbox. Other imported mail
remains available in Content.

`messages.message_id` and conversation IDs are read as exact decimal strings:
live values exceed JavaScript's safe integer range. Missing dates/conversations
stay null. Live V10 evidence establishes `recipients.message = messages.ROWID`,
type 0 To and 1 Cc. Bcc type 2 is fixture-covered only. Unknown roles fail that
account; they never silently become To. Duplicate header/participant roles remain
ordered and distinct.

Each walk fixes the selected received-date lower bound and ROWID high watermark.
Supported windows are 90/180/365/730 days. Pages contain at most 200 candidate
rows, and envelopes deliver one message at a time within the shared 32 MiB source
budget. There is no 100,000-message cutoff. New junk/spam/bulk and explicitly
deleted messages are excluded; Sent and Drafts remain eligible. Missing received
dates are not fabricated to get into a window; their excluded count is saved in
the walk checkpoint and shown in Content. Edits to already passed rows are
seen on the next walk. A walk is not a database snapshot.

After enumeration, exact retained keys are checked across the full account.
A matching `deleted` flag, or a removed row, marks a record Deleted at source.
Mail removes a deleted message's row rather than flagging it, outright or by
reinserting it under a new ROWID in Trash (live V10 evidence, 2026-10-27). A
missing row is removal only while the store binding holds, the account is still
in the store, Mail's AUTOINCREMENT `messages` sequence has passed the key, so
the key can never return, and the message's Mail id survives in the account
only in Trash, if at all (detect-apple-mail-removed-rows). A copy reinserted
outside Trash is a move and keeps the record current. Trash is a mailbox role
only deletion evidence reads. A missing row
without that evidence, in-place folder moves and narrower windows preserve
existing data. A vanished account or unsupported schema is unavailable, never
successful empty coverage.
Boot resumes only explicitly enabled accounts and cannot enable new discoveries.
Explicit Reimport requests queue with their captured activation/window intent;
Cancel and Disconnect invalidate active and queued work.

## MIME and files

MIME indexing retains original ordered headers and structural part keys, names,
types, disposition, content ID, optional declared size and source locators.
HTML is selected ahead of plain text; ordinary attachments and attached RFC822
messages cannot replace the main body. Shared charset decoding and sanitization
produce the readable body. Framing supports padded/stale lengths, nested multipart
and partial files. Structure/header limits fail explicitly. Permission denial
stops acquisition; a missing local file stays not-downloaded. Unknown coverage
is shown independently of known attachment counts.

Verified V10 separate-file layouts are:

- `<mailbox>/<store>/Data/Attachments/<ROWID>/<part-id>/<filename>`
- The corresponding `Attachments` directory beside a sharded `Messages` directory.

The `attachments` table joins by message ROWID and numeric MIME part path. The
filename must be a single path component within the proven message/part directory. Ambiguity,
unknown part IDs and symlinks are refused. If the MIME file is absent, known
Envelope Index attachment names are retained as unavailable descriptors.

One job at a time streams embedded transfer-decoded bytes or a verified local
file to an opaque temporary sibling, then exclusively publishes a readable leaf
in `source-files/apple-mail/<account>/`. Duplicate names use the message local
minute and, only on a further collision, a short attachment ID. Migration 045
reserves the chosen name; retries keep it. Legacy opaque copies are locally
relocated through a journal on first Reveal, including disabled retained accounts. There is no attachment
file-size cutoff. Root/account modes are 0700 and files 0600. Fingerprints are
checked before/after acquisition; SHA-256 and size are stored before publication.
Generation, source revision, part fingerprint and unique attempt paths fence both
prepare and commit. Ordinary detail inspection checks presence and size without
reading bytes, and renderer polling is single-flight. Reveal rechecks containment, symlinks, size and digest.
Crash recovery removes uncertain copies and retries from the start; no byte-range
resume is claimed. Source files are never renamed, deleted or chmod'ed.

Selected text/HTML uses the same file jobs before source hydration. Decoding and
normalization run before the writer transaction; publication checks the expected
record revision within that transaction. A body larger
than the 32 MiB source envelope budget is marked `mail-body-envelope-limit` and
skipped (increment 11), so the bodies queued behind it still hydrate; its full
private copy remains available through Reveal. Document extraction/OCR is deferred. Brief does
not fetch server-only resources: download them in Mail, then Retry/Reimport.
Pending, downloading, ready, failed, missing, cancelled and not-downloaded file
states are independent of message-enumeration completion.

## Cutover and deletion

Migration 014 is additive, enables no account, translates no legacy rows and
resets no other source cursor. Existing config/FDA requires explicit Reimport.
Successful source-wide reimport retires legacy Apple Mail only after every
selected account completes message enumeration. Partial failure preserves legacy
copies. File readiness does not delay message coverage. Cleanup of legacy rows,
owned Markdown and QMD copies remains journaled until search maintenance succeeds.

Disconnect advances the control/account generations before cancellation, waits
for acquisition to settle, hides deleting records, and retries durable cleanup
at boot. This does not touch original Mail data, other sources, canonical card
identity or independent saved-chat snapshots (D50). Keep/delete UI belongs to
increment 19. Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle. D42 and background Brief suspension remain unchanged.

Content reads typed tables immediately. Search/Ask/Today and legacy contact/Brief
integration belong to later increments. Pending retrieval jobs are not marked
ready by a no-op projector. Rollback is not conversion: old binaries cannot read
these new imports; use compatible code and an explicitly selected compatible
profile. Never reset or migrate the real profile as a test.

See validation evidence.
