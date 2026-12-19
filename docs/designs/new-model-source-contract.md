# SQLite source contract — increment 2

## Apple Notes source storage (master increment 5)

migration 016 adds distinct Apple Notes store, account, folder and note tables.
`AppleNotesSourceConnector` retains the generic lifecycle and emits versioned
source envelopes into `appleNotesRepository`; committed checkpoints and source
rows share one transaction. The NoteStore reader is read-only, schema-checked
and bounded by native row-ID keysets. Connect/Reimport explicitly enables
accounts; only enabled accounts resume. Content inspects the source tables
directly. No new Apple Notes row is dual-written to legacy Content/QMD.
Legacy retirement and Disconnect use durable journals. See
[Apple Notes design and evidence](notes-source-storage.md). Google Keep is
not implemented under the current personal-account API access constraint.

## Apple Mail source storage (master increment 3)

Apple Mail Connect/Reimport and enabled-only resume use migration 014,
`AppleMailSourceConnector`, `appleMailRepository`, and `appleMailSourceDriver`.
Messages, roles, original headers, body state and local attachment jobs are
source-owned. Content reads these tables directly; no legacy/QMD projection
is written. Existing config requires explicit reimport. Source originals are
read-only, attachments are privately copied in the worker, and unavailable
server resources must first be downloaded in Mail. See
[identity, lifecycle, file ownership and evidence](apple-mail-source-storage.md).

## Gmail source-storage cutover (master increment 3, Gmail portion)

Normal Gmail Connect/resume now uses `GmailSourceConnector` and `gmailSourceDriver`
with migration 013's Gmail tables. The old `GmailConnector` remains for legacy
regression tests; do not route normal Gmail through it or add legacy Content/QMD
projections. Existing credentials require explicit Reimport Gmail to activate a
source account. Account identity is the verified, trimmed/lowercased mailbox;
plus tags and dots are never collapsed. Several mailboxes import side by side,
each with its own Google credential; adding one never disables another
(add-multiple-google-accounts).

`Content` (`/content`) reads Gmail and Apple Mail from source tables and other sources
through current readers. New Gmail is intentionally absent from Search, Ask,
Today and legacy contact/Brief consumers until their later SQLite increments.
The user accepts attributable legacy Gmail E2E failures only; Content, ingestion,
privacy, attachment and recovery tests remain required. Background Briefs remain
suspended. Apple Mail now has its own typed path.

Attachments use private `source-files/gmail/<account>/` storage and durable file
jobs, with no application file-size cutoff. Downloads run one at a time in the
backfill worker; bytes never cross renderer IPC. Stored IDs resolve Reveal paths.
Selected attachment-backed text/HTML hydrates message bodies; document extraction
and OCR are deferred. Retry starts a new transfer; byte-range resume is not claimed.
Disconnect keeps imported data unless deletion is chosen (below); either way it
advances the generation first and revokes the local credential. Retirement
preserves legacy mail unless the saved mailbox key matches the verified account.
Old branches cannot read new Gmail imports; rollback is not a conversion.
Do not migrate/reset the real profile to test this feature.

## iMessage source-storage cutover (master increment 4)

Normal iMessage Connect, Reimport and boot resume use `ImessageSourceConnector`
and `src/main/imessageSourceDriver.ts` with migration 015's `imessage_*` tables.
The old `ImessageConnector` remains for legacy regression tests only; never route
normal iMessage through it. An account is the Messages store Brief reads
(`messages-store:<canonical chat.db>`; the fixture is `fixture:imsg-stub`), never an
Apple ID or handle; a message is its GUID. Boot resumes only an enabled account
for the store this launch reads (`bootConnectorPlan`'s `imessageEnabled`); a legacy
cursor or legacy rows alone show "Reimport Messages". The typed path never reads
the Address Book and never writes Contacts: handles are stored raw plus
normalized through `shared/phone.ts`. New iMessage is absent from Search, Ask,
Today, Contact pages, contact documents and Briefs until their SQLite increments.

Brief uses imsg v0.22.0. The read path relies on the following behavior.
history is newest first, `start` inclusive, `end` exclusive, tapbacks ride in
`reactions`, an outgoing row's `sender` is never a reliable party (the real-store
probe saw the user's receiving handle or the chat identifier), and Brief uses the incoming `is_read` flag when present.
`messages.after` refreshes retained GUIDs without a new content revision. Every message stores sender and
recipient roles (`imessage_message_participants`, like mail's From/To): the user is
the one `self` party, the sender of an outgoing message and a recipient of an
incoming one, with the receiving handle when reported. Recipients are the chat's
members at import, since Messages keeps no per-message recipient list. The
client passes `rpc --db <probed chat.db>`, gives each request a 60 s deadline and
does not respawn mid-operation. Paging is exhaustive `[lo, hi)`; a full page that
cannot move its top fails `imessage-page-stalled`. Checkpoints live in the
database; catch-up re-reads 7 days before each chat's newest stored message.
(Which chats catch-up reads is now in [docs/sources/imessage.md](../sources/imessage.md), stop-unchanged-source-rewrites.)
Absence is never deletion: messages leave Brief only by the user's deletion.

Connect returns after the message walk; attachments then copy one at a time as
a separate worker request (`step: 'files'`) into `source-files/imessage/<account>/`,
reading originals only inside `~/Library/Messages/Attachments` (no symlinks,
`O_NOFOLLOW`, stat before and after). Absent originals are `unavailable`, never
lost copies. The copy mechanics are the shared `src/main/sourceFileStore.ts`,
also used by Gmail. Legacy iMessage copies retire after a completed walk only for
the default store (`src/main/imessageRetirement.ts`); fixture and override stores
report `legacy-store-unverified`. `BRIEF_IMESSAGE_FIXTURE=1` runs the spawned stub
in the real backfill worker.

## Google Calendar source storage (master increment 6, Google portion)

Google Calendar reads the Calendar API v3 over plain `fetch`
(`src/connectors/google-calendar/api-client.ts`: four GET operations with fixed
paths and query keys) in the backfill worker, through
`src/main/googleCalendarSourceDriver.ts`, into migration 017's
`google_calendar_*` tables. It shares Gmail's Google sign-in: one credential
with two read-only scopes, owned by `src/main/googleConnection.ts`. A sign-in
enables each source whose scope was granted, and disconnecting either source
disconnects both. An account is the verified Google address; an occurrence is
its calendar plus Google's event id, so the same meeting on two calendars is
two records. The first walk covers the past 730 days and the next 365; later
runs catch up with `updatedMin` inside that window (a `410` re-walks without
deleting) and import the slice the moving future edge reaches. An imported
occurrence Google reports cancelled is kept and marked; one never imported is
not stored; absence never deletes. Content reads the tables directly; Search,
Ask, Today, meeting Briefs and contact consumers do not, yet. Google Calendar has
no fixture (user decision): unit tests use a test-only fake API, and flow
evidence is `e2e/qa-real-google-calendar.spec.ts`. Migration 017 also moved
source kinds into a `source_kinds` table, rebuilding `source_accounts` with
foreign keys off, so a later source kind is one INSERT. See
the design and
[evidence](../validation/google-calendar-source-storage.md).

## Keep/delete Disconnect for sources on the new model

Keep/delete Disconnect is delivered for all nine sources. One Google account's
Gmail, Google Calendar and Google Contacts share that account's connection and
disconnect together; other Google accounts keep importing
(add-multiple-google-accounts).
Disconnect requires an explicit `retention: 'keep' | 'delete'`; a missing or unknown
choice never deletes. Acceptance disables the selected accounts and records the
fixed scope and choice atomically in `source_retention_operations` (migration 037).
Cancellation and local credential release happen after commit. Keep preserves
imported records, copies and checkpoints. Delete removes the selected records,
private copies and checkpoints through the backfill worker and source repositories;
saved chats retain their independent copies (D50). Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

Both modes survive restart and local release failures. Settings distinguishes
unfinished disconnection from unfinished deletion and retries by saved operation
identity. Conflicting Connect/Reimport and Google consent are fenced until recovery
finishes. Independent source recovery continues after a local failure. Content
excludes accounts pending deletion. `brief:deleteSourceData` deletes retained data
later. Legacy rows and QMD are retired; neither participates in current cleanup.



Implementation of the reviewed change under master increments 1–19. The foundation is additive; production connectors and QMD retrieval remain on their existing path. There is no legacy-to-new adapter, generic production body table, dual write, source reset, or search cutover here.

## Ownership and public API

| Module | Owns |
| --- | --- |
| `src/connectors/source-types.ts` | Version-1 envelopes, six source payload variants, role/body/date validation, received versus committed progress |
| `src/connectors/types.ts` | One generic `Connector<Batch>` lifecycle, defaulting to existing batches |
| `src/shared/contentNormalization.ts` | SQLite sanitized body/title/preview/status, normalization version; reuses the existing sanitizer |
| `src/db/sourceAccounts.ts` | Account identity, disabled defaults, independent connection generation and ingestion slot |
| `src/db/sourceRecords.ts` | Canonical fingerprints, bulk registry reads and registry writes |
| `src/db/sourceSync.ts` | Fenced receipts, checkpoints, snapshot metadata and safe compaction |
| `src/db/sourceProjection.ts` | Target generations, exact work identity, retries, rebuild enumeration and obsolete-job retirement |
| `src/index/sourceRepository.ts` | Static source repository map and sanitized projector read shape |
| `src/index/sourceIngestion.ts` | Validation/preparation, one-transaction publication, scoped reconciliation and bounded snapshots |
| `src/index/sourceProjector.ts` | One replay owner per DB connection/target; output + acknowledgment transaction |
| `012_source_foundation.sql` | Additive registry/lifecycle schema; historical migrations unchanged |

Every source repository must participate in the caller transaction, use a static table name, and provide source-defined bounded-scope enumeration ordered by record ID. Source tables reference opaque registry IDs. A native key is unique only within its account; imported card IDs are not canonical Contact IDs. IDs survive edits, deletion/reappearance and search rebuilds. No raw body is returned by `readSource`.

## Source integration example

```ts
const account = ensureSourceAccount(db, 'gmail', stableProviderAccountKey);
// Called only after explicit Connect and permission verification:
setSourceEnabled(db, account.id, true);
const operation = beginSourceOperation(db, account.id, 'mail');
const ingestion = new SourceIngestion(db, { gmail: gmailRepository }, {
  limits: { records: sourceRecordLimit, bytes: sourceByteLimit },
});
// Envelope carries this account, operation.ingestion_operation_id and generation.
const progress = ingestion.accept(envelope, 'available');
if (progress.state === 'committed') progressPort.committed(progress);
else progressPort.received(progress); // never persist this as a committed cursor
```

Validate permissions before each delivery; pass `permission-denied` or `unavailable` on loss. `cancel` abandons only the named operation. On restart, call `recover(account.id)` once before fetching: unfinished snapshots refetch with a fresh operation; resumable incremental operations keep their durable slot and checkpoint. `beginSourceOperation` is explicit replacement, not automatic resume. Read `sourceCheckpoint` to resume a stream. Never reuse operation IDs or infer activation from credentials/cursors.

For on-complete snapshots, begin/page return received progress. Complete includes the ordered `fingerprint(page)` values and the identical declared scope. The sender must continue fetching without waiting for a committed page acknowledgment. Contacts repositories use `prepareSnapshot` for pure whole-snapshot shared-identifier calculations, then `publishSnapshot` for atomic identity effects. Increment 7 owns real `cardSync`/consolidation integration and measured record/byte limits. Buffers count envelopes, digests and retained prepared values; overflow abandons without publication. No silent per-page fallback.

```text
validate + normalize/cache check outside transaction
  -> enabled/generation/slot -> saved receipt? -> replay result
  -> active + next sequence -> source + registry + projection work
                            + seen + checkpoint + receipt -> COMMIT -> acknowledge

on-complete pages -> bounded memory -> explicit authority
  -> prepare all identity inputs -> ONE publication transaction
  -> rollback retains prior published snapshot; restart refetches
```

Normalization caches use the whole authoritative input fingerprint plus normalization version. A delivery-only change does not reconvert. Version changes force normalization. Transaction revalidation catches intervening writes; repreparation happens outside the write lock. New reads remain sanitized even though preserving legacy Markdown/QMD behavior is explicitly not an acceptance requirement (D6).

## Projector integration

Register trusted target IDs/recipes through `ensureProjectionTarget`. `compute` receives sanitized `SourceRead` (or null for deletion) and captured work identity; `publish` must perform only synchronous SQLite writes. Run through `replaySourceProjection` with explicit attempt/delay/pass policies and injected clock. Single-flight ownership is per connection and target; worker integration must dispatch one production owner through UtilityClient, not competing independent connections.

`invalidateProjection` atomically advances target generation, records enumeration and clears derived SQLite state through its callback. Repeated `enumerateAccounts` calls resume durable per-account record-ID progress, kept in each target's own progress table (task 13.1 replaced the target-wide walk). Ingestion queues the current target generation, so rows inserted behind enumeration's cursor are not missed. A new recipe requires invalidation, not silently relabeling old jobs. Readiness is checked transactionally after enumeration and current work drain. Retire only provably obsolete work; cancellation, delayed retry or temporary lifecycle ineligibility alone never deletes a current job.

```text
compute -> exact work exists + source/connection/target/recipe fences
  current -> publish + remove exact work atomically
  obsolete -> no output; retire exact obsolete job, preserve replacement
clear -> target generation++ -> durable enumeration -> drain -> ready
```

Retained data can be projected while acquisition is disabled, provided the work carries the current lifecycle generation and phase is idle. Increment 19 schedules retained-data replay under that generation and excludes pending deletion from reads. Saved-chat copies stay independent (D50). Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

## Reset design — implementation belongs to increment 10

1. Validate a profile-owned manifest with target model version and resolved allowlisted Brief paths. Persist it outside the DB before destructive work; unfinished manifests prevent acquisition at boot.
2. Stop and fence all workers. Persist the phase; retry this phase after interruption.
3. Remove only the selected Brief DB/WAL/SHM and obsolete Brief-owned QMD/corpus/model artifacts. Deleting a missing allowlisted file is harmless. Never delete an entire Application Support directory, original mail/message/note/calendar stores, global model caches or the shared app bundle.
4. Remove ingestion progress separately from credentials, even if they share a connector directory. Preserve safeStorage tokens and unrelated preferences; retire only obsolete QMD preferences.
5. Initialize the new schema and format state with empty checkpoints and disabled connections. Verify integrity and version before persisting completion. Explicit source setup follows increment 19.
6. Reject incompatible old binaries before they open the cut-over profile. Resume any unfinished manifest before acquisition. Retire the manifest only after initialization is verified.

No reset command is delivered or executed by increment 2. Additive migration 012 does not need a new `onMigrated` cursor-reset hook. Search-only rebuild uses target generations, never this reset sequence, and preserves authoritative source records/checkpoints and future PARA references. A post-cutover downgrade must not erase durable user data automatically.

## Failed items and containers (make-source-imports-resilient)

One failed item or container does not stop its page, its source or its account. The rules are in the change's design (D1 to D13) and in the capability `source-item-resilience`. This section names the parts of the contract.

**Scopes.** Every failure code has 1 of 3 scopes in `src/shared/web/sourceFailureCodes.ts`: `account`, `source` or `item`. An item code can also have a `fault`: `form` (the answer for the item has another form) or `transport` (no answer, or a 5xx after the retries). A transport code names its `outage` code of scope `source`. An item code with no fault is a definite answer about 1 item, for example "not found". `safeSyncError` gives the scope beside the category.

**`SourceItemError`** (`src/source/itemErrors.ts`) carries `code`, `itemKind`, `itemKey` and an optional `containerKey`. Its code must be in the table with the scope `item`. A connector makes one on purpose, at the place where it knows that the fault belongs to 1 item. Only a `SourceItemError` is set aside. Every other error ends the run as before: a lost sign-in, a request to slow down, a cancellation, a bug of Brief, a database error and an error with no code.

**`readEach` and the run's tally** (`src/connectors/shared/itemGuard.ts`). A connector reads items one by one through `readEach(items, read, { tally, pacer, signal, parallel, pageKey })`:

1. A `SourceItemError` of 1 item gets 1 more read after the pacer.
2. A second `SourceItemError` gives a `SetAsideItem` and no result for that item.
3. Every other error ends the call with that error.

A source reader that detects an incompatible response pauses acquisition for its source account. Other sources that share its verified identity remain eligible.

A run has 1 `ItemFaultTally`. It counts the items read of each kind, the form failures of each kind and the transport failures in a row. `check()` throws `BrowserNeedsUpdateError` when more than 3 items of 1 kind, and more than a quarter of the run's items of that kind, failed with a form fault. It throws `SourceOutageError` with the outage code after 5 transport failures in a row. Then the set-aside entries of that read are dropped. `parseItems` (`src/shared/node/browser-session/shape.ts`) checks the frame of a list answer first and each element on its own after it. A frame of another form throws `BrowserNeedsUpdateError`. A bad element goes to `bad` with its index and its key.

**Envelope fields.** A `batch` envelope (`src/source/contract.ts`) can carry 2 optional fields:

- `setAside`: an array of `{ kind, key, containerKey?, code }`. `kind` is 1 of the closed list `SET_ASIDE_KINDS`. `code` must have the scope `item`.
- `restored`: an array of `{ kind, key }` for items that passed at a later read.

`validateEnvelope` gives `invalid-mutation` for an unknown kind, an empty key or a code that is not of scope `item`. `contractVersion` stays 1. `SourceIngestion` writes both fields and `source_connections.last_committed_at` in the transaction that commits the page and its checkpoint. A replay writes nothing again.

**The table `source_set_aside_items`** (migration 107) holds 1 row for each account, kind and item key. It holds the reason code, the first failure, the last try, the number of tries and the next try. It holds provider ids only, and no content. The owner is `src/db/source/sourceSetAside.ts`:

- The wait before the next try starts at 1 hour, doubles after each try and stops at 24 hours. There is no "given up" state.
- A driver gives its connector `setAsidePorts(db, accountId, now)`. At the start of a run, the connector reads up to 20 due items again (`SET_ASIDE_RETRY_LIMIT`) before new work. The port moves the next try of each row that it gives, so a due item that the run cannot try does not hold the 20 places.
- An item with no usable id has the key `page:<checkpoint digest>:<index>`. It is never due. `recordSetAside` deletes such a row 30 days after its first failure (`SET_ASIDE_PAGE_ROW_DAYS`).
- The rows belong to the account, not to the generation. Disconnect with data kept, a later Connect and Reimport keep them. The deletion of the account's data deletes them (`clearSetAside`).
- A set-aside item never deletes a record, never marks a record and never moves the edge of an import window. When the provider says that a retried item is gone, the item leaves the list, and the source's own deletion or access-lost rule decides.

Slack keeps its refused conversations and threads in its own columns. The reads `sourceSetAsideCounts` and `sourceSetAsideList` (`src/db/source/sourceSetAsideReads.ts`) add them through the Slack adapter (`src/db/slack/slackSetAside.ts`).

## Acceptance and evidence limits

`src/index/testing/sourceAcceptance.ts` exports `sourceAcceptanceSuite({source, repository, payload})` for each source increment. The only generic storage table is in the test fixture. Add each real source's scope/deletion and identity tests alongside that shared suite. All tests use temporary/in-memory databases; no real profile or source mutation is required.

`src/index/testing/sourceItemResilience.ts` exports `sourceItemResilienceSuite(harness)`. It gives a source connector 5 faults on fixture data, with the real ingestion and a database in memory: a bad item, an item that never answers, a container that fails, a bad page, and a set-aside item that passes at a later run. A source with no container gives `containers: { none: '<reason>' }`, and the suite skips that fault with its reason. The browser sources share the harness `src/index/testing/browserResilienceHarness.ts`. Each source has 1 file `src/connectors/<folder>/<kind>.resilience.test.ts` that calls the suite. The registry test `src/index/testing/sourceItemResilienceRegistry.test.ts` fails when a source kind has no such file. A new source must pass the suite before it ships.

D7 accepted exception injection, withheld replies and orderly reopen, not actual child-process termination or competing SQLite connections. `gstack-shortcut(dec-d69e676b-2b80-4b8f-b51a-eecbe9bc9f59)`: evidence ceiling 7/10; source-worker integration in increments 3–7 owns those tests before claiming process-crash/concurrent-writer verification. Native source wiring is not changed here. See validation evidence.

## Guidance reversal audit

Master M4 supersedes uniform-body/no-source-table and QMD-only target rules. QMD worker, collection, corpus path and model instructions describe the current runtime until increment 10, and their safety constraints remain applicable while it exists. Calendar tables/reconciliation are assigned to increment 6; watch execution to 11; card source storage to 7. Search R2/D14/D44/D60/D69/D73, Calendar D26/D27 and contact Markdown ownership are historical, not new-model constraints. Keep D42, D50, shared phone/card identity, sanitization, read-only acquisition, fixtures, UtilityClient and the shared bundle identity unchanged. D50 is superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

## Archive status — 2026-09-18

Increment 2 is archived with 30/31 tasks fully complete. Audit fixes release
abandoned snapshot buffers immediately and bind projector runners to their
starting recipe. Task 4.3 scope-capability adaptation is explicitly deferred to
source integration 3–7 (audit D3 B); see TODOS.md and the validation report.
Archiving does not clear the existing E2E failures or the D7 recovery-evidence limit.
