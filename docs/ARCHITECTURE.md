# ARCHITECTURE

## File search

The retrieval worker discovers supported local Knowledge copies and checks for late arrivals and priority changes every 30 seconds. It applies source import bounds, exclusions and the effective Inbox Never rule before scheduling pages. Reads and writes recheck the rule. Removing the last Never rule schedules the eligible occurrence again. Managed additions have no Inbox owner. Migration 129 keeps a separate occurrence per attachment or added file. Replacements invalidate page links. The file index stores provider choices and monthly reservations together. Automatic analysis uses the selected vendor by default. A saved local choice, pause or exclusion persists.

Main verifies the stored owner, generation and digest. The file media worker renders one bounded page, runs local English OCR and computes the optional Nomic Vision vector. Only an approved analysis route receives a raster. It receives no original container or message context. Main checks authority again before it accepts each result. A reservation survives a crash. The user must retry an uncertain send explicitly.

The retrieval worker embeds extracted fields with the selected local text encoder. It combines literal, semantic and visual page ranks and groups hits by file. The read catalog resolves a revision and page to a Knowledge key within the current account mode. Ask retains sent evidence independently of the live file index. See [Search](search.md), [Ask](ask.md) and [reader media](designs/reader-media.md).

Explicit Messages sending reuses the pinned imsg v0.22.0 helper through a separate
send-only adapter, forced public AppleScript transport and the canonical live
Messages store. Migration 077 keeps immutable revision-bound batches, text/file
parts, one-use authorizations and file leases outside source records. Main owns
strict authorization IPC, readonly lanes own status reads, and the existing
backfill worker owns dispatch/process settlement. Helper acceptance and exact
acquired-history observation remain distinct from recipient delivery. Recovery
never sends; Keep/Delete and quit await owned helper descendants. Native replies
and new groups open the fixed Messages bundle without transferring drafts.
See Messages acceptance.

How Brief is built today: its processes, where each source's data lives, how
Search and Ask read it, how Contacts are formed, and the schema and
preference versions a profile is at. Rules an agent must not break are in
[`../AGENTS.md`](../AGENTS.md); the nouns are in [`VOCABULARY.md`](VOCABULARY.md);
the Connector contract in [`CONNECTORS.md`](CONNECTORS.md).

Earlier designs are kept verbatim (relative links rewritten), as history and not instructions, in `history/architecture-2026-09.md` and, for the connector contract, `history/connectors-2026-09.md`: QMD search, pre-computed Briefs and their worker, the three-tier per-context LLM router, question filters and the legacy `content`/`topics`/`groups` schema.

## Principles

- **Local-first.** Source records are stored in one SQLite
  file under the app's userData (`brief.db`, WAL, foreign keys on). Ask can
  send the question and supporting records to the backend the user chose in
  Settings (see "Ask routing"). With LLM API chosen, that is
  llmapi.ai AND the upstream provider it forwards the request to (Google,
  OpenAI, Anthropic and others), which Brief does not pick. Settings also
  reads llmapi.ai's public model list while LLM API is selected, with no key
  and no user data. llmapi.ai's own terms, read 2026-09-25
  ([privacy](https://llmapi.ai/policy/), updated 2026-08-18;
  [terms](https://llmapi.ai/terms), updated 2026-06-12): by default it keeps
  only request metadata (time, tokens, cost), not prompts or responses; full
  logging is an account setting, kept 90 days when on; it does not train on
  API content; and each upstream provider's own terms apply to what it
  receives, training included. Check the account's logging setting on the
  llmapi.ai dashboard. Search never calls a model, but connected Google Drive
  accounts automatically send the typed Search query to Google's Drive API
  after a 300 ms pause. Content fetches an on-demand Drive preview from Google;
  neither path persists file bytes. Other Search results, Contacts and the
  Priorities page remain local. Priority matching, while it is on, sends the
  text of recent featured incoming Inbox messages and the priority texts to
  llmapi.ai in the background, on a fixed route that is not Ask ("Priority
  matching" below). The 11 browser-session sources reach only their providers'
  own sign-in pages and web apps, from the Brief-owned Chrome profile
  (`PROVIDER_ORIGINS`, `src/shared/node/browser-session/providerOrigins.ts`):
  Google, Microsoft (`login.microsoftonline.com` and the Outlook web app),
  Slack, WhatsApp Web and iCloud. Explicit email compose can also write
  account-scoped drafts and sends through the Gmail, Outlook and iCloud Mail
  web apps ("Email compose" below).
- **Read-only acquisition.** Connectors never write to a source: `chat.db` is
  opened read-only, and each browser-session client checks every request
  against its source's list of read calls before it starts (for example
  `GMAIL_READ_CALLS`, `OUTLOOK_READ_CALLS`; iCloud Mail reads with "do not mark
  as read"). An import never marks mail read. Writes happen only outside
  acquisition, on the user's action: explicit Slack composer actions submit
  saved text and selected person mentions through the account's Slack page;
  explicit WhatsApp sends go through WhatsApp Web's own composer; and main
  creates, saves, deletes and sends user-authored email drafts through separate
  Gmail, Apple Mail and Outlook writer adapters ("Email compose" below).
  Disconnect ends nothing at the provider. Absence from a source is never, by
  itself, deletion evidence.
- **Provider sessions stay in the Chrome profile.** Brief keeps no provider
  token: no header, cookie or token leaves the page. The AI provider keys are
  the only stored credentials, encrypted by main through `safeStorage`. The
  user's own PII is expected data.
- **The renderer has no Node.** It talks to main only through the typed
  `window.brief` bridge in [`src/preload/index.ts`](../src/preload/index.ts)
  (`contextIsolation: true`).

## Stack

| Layer | Tech | Notes |
|-------|------|-------|
| Shell | Electron 44.3.0 (pinned), electron-vite 5, Vite 7, React 18, react-router-dom (HashRouter), react-virtuoso | TypeScript strict. One main window plus explicit isolated PDF windows; search in the top bar (`Cmd+K` in-app, no `globalShortcut`). Scoped design tokens, local Newsreader/Lato fonts, renderer-only Tailwind theme/utilities without preflight, and owned Radix controls. |
| Storage | `better-sqlite3` 13 (Node-API, sync) | One `brief.db`. Five processes open it (both readers read-only); WAL gives one writer plus concurrent readers, `busy_timeout` makes a second writer wait. The retrieval worker waits only 100 ms for its background index writes, because the wait holds the thread that also answers the Settings status reads; a refused write stays queued for the next tick. |
| Search | FTS5 + `sqlite-vec` 0.1.9 in the retrieval worker | A TypeScript port of sqlite-rag-mcp (`src/db/rag/`). Embeddings: Nomic Embed Text v1.5 (768) through loopback Ollama, downloaded only from Settings. |
| Ask | `@modelcontextprotocol/sdk` 1.30.0 (exact pin), zod 4 | The Brief MCP server, reached in-process. Vendors: OpenRouter, Anthropic, OpenAI, the user's own Ollama on loopback and the llmapi.ai gateway, over plain `fetch`, no vendor SDK. |
| Native | No Brief-owned binding on macOS; Windows arm64 builds its own native pieces | `npm run rebuild:electron` (`scripts/rebuild-native.cjs`) runs `electron-builder install-app-deps`. |
| Helpers | `imsg` (iMessage JSON-RPC) | Pinned by `imsg.lock.json`, installed by `scripts/install-helper.cjs`. |
| Browser | The installed Google Chrome, driven through `playwright-core` | 1 Brief-owned profile at `<userData>/browser-profile/`; Brief bundles no browser. |

## Process model

```
┌──────────────────────────────────────────────────────────────────────┐
│ main        src/main/index.ts                                        │
│   IPC: contract, registry, one handler file per domain (src/main/ipc)│
│   browser session: Chrome, sign-in, page leases (browser-session/), │
│   safeStorage for AI keys, TCC prompts, FDA                          │
│   source sync scheduler + coordinator, Disconnect/retention          │
│   Ask: backends, tool loop, Brief MCP server (in-process)            │
│   Contact decisions → clustering                                     │
│   Email compose: private drafts, Undo, provider writers              │
│        │ UtilityClient (src/main/workers/utility-client.ts)                  │
│        ├──────────────▶ backfill   src/main/workers/backfill-worker.ts       │
│        │                  every source driver, record deletion,      │
│        │                  file copies, Contact projection            │
│        ├──────────────▶ retrieval  src/main/workers/retrieval-worker.ts      │
│        │                  rag index, embeddings, sqlite-vec, queries │
│        ├──────────────▶ foreground reader  reader-worker.ts           │
│        └──────────────▶ background reader  reader-worker.ts           │
│                           shared app-wide READS catalog,             │
│                           independent read-only connections          │
├──────────────────────────────────────────────────────────────────────┤
│ preload     src/preload/index.ts   (contextBridge → window.brief)    │
├──────────────────────────────────────────────────────────────────────┤
│ renderer    src/renderer/src/main.tsx  (React, DOM only)             │
└──────────────────────────────────────────────────────────────────────┘
```

`src/main/index.ts` owns the single-instance lock, `whenReady`, ordered
`bootstrap`, IPC registration, window creation and quit. It declares no
module-level mutable state: `composeMain` in `src/main/runtime.ts` builds the
`MainRuntime` that owns the database accessor, reader, retrieval, sources,
scheduler, backfill, storage and media services used across main. The entry
passes profile paths and launch dependencies into that runtime, then uses its
services in boot and shutdown order. `tests/mainComposition.test.ts` pins this
boundary.

**`UtilityClient` owns every utilityProcess**
([`src/main/workers/utility-client.ts`](../src/main/workers/utility-client.ts)): the one fork
seam, request multiplexer by id, crash path and `dispose()`. A child's exit
rejects only that child's requests and clears the pointer only if that child is
still current; the next request forks a fresh worker.
[`backfill-client.ts`](../src/main/workers/backfill-client.ts) and
[`retrieval-client.ts`](../src/main/workers/retrieval-client.ts) and
[`reader-client.ts`](../src/main/workers/reader-client.ts) are thin protocol
wrappers over it. The backfill and retrieval workers open their connections
through `open()` in [`src/db/index.ts`](../src/db/index.ts), so each gets the
migration guards below; the reader opens a read-only one through
`openReadOnly()`, which runs no migration and refuses a profile of another
version. Each installs an `unhandledRejection` → exit handler (Electron 37+ no
longer kills a utilityProcess on one).

`UtilityClient` also pipes each worker's stdout and stderr into main's console
line by line, as `[backfill:out]` / `[backfill:err]` (likewise `retrieval`,
`reader-foreground`, `reader-background`, `media`), each line cut to 500 characters, so worker output reaches
`main.log` (log-failure-origins). A sync failure is logged through
`describeSyncError` ([`src/main/sourceSyncErrors.ts`](../src/main/sourceSyncErrors.ts)):
the allowlisted code, the class as thrown and the first stack frame inside
Brief's build, never the error message; a worker's `error` reply carries that
origin so main logs the worker-side frame.

**When Brief's own processes fail** (the `app-resilience` and `source-sync`
specs, refactoring-roadmap-2026-10 D9). `UtilityClient` has no deadline of its
own; each protocol applies one, and three behaviors cover the rest:

- *A run without progress is ended.* The backfill worker runs each `backfill`
  request inside a run context
  ([`src/shared/node/runActivity.ts`](../src/shared/node/runActivity.ts)) and
  sends main a bare `progress` message at most every 5 s while the run accepts
  a page (committed or not), reads a helper line (`onLines`, which frames imsg)
  or has a file transfer inside its own no-bytes budget
  (`watchSourceFileProgress`, so that rule, not this deadline, decides when a
  transfer is stuck: a WhatsApp page download writes media only when complete; each job of
  `publishSourceFiles` counts too). The same message carries typed import
  progress (show-import-progress D1): drivers call `noteRunActivity(note)`
  (every committed page through `acceptPages`, plus listing totals, date spans
  and slow reasons), the reporter merges one snapshot per account and sends it
  with a trailing send and a final flush before `done`, and `BackfillClient`
  hands it with the run's spec to main's in-memory `ImportProgressStore`,
  which Settings reads through the sync-status read.
  `BackfillClient` treats any message for a run as progress; a run with none
  for `BACKFILL_PROGRESS_DEADLINE_MS` (10 min; `BRIEF_BACKFILL_PROGRESS_DEADLINE_MS`
  may only lower it) is cancelled in its worker and settled with `run-stalled`,
  an allowlisted transient code: the account shows a failed check ("the check
  stopped making progress and was ended"), its committed pages and checkpoint
  stand, and the existing backoff plans the next check. The worker is
  *retired* (`UtilityClient.retire`): the next request forks a fresh one, and
  the retired one keeps running its other requests (another account's run
  finishes normally) and is killed when the last settles, at once when none
  is left. A slow run that keeps committing is never ended; a file transfer
  keeps its own five-minute no-bytes rule. The synchronous passes
  `contact-cluster`, `project-contacts`, `maintain-storage` (its own
  `COMPACT_DEADLINE_MS`) and `delete-source-data` hold the worker's thread:
  while one is in flight, a stall check of that worker's runs waits (up to
  30 min), and only the part of its time inside a run's quiet period is
  credited to the run. One still in flight past that, with no other run on
  the worker reporting, means the worker is wedged: it is killed with every
  request on it (`UtilityClient.terminateOwner`), so the Contact projection
  and the next run get a fresh worker. A retired worker still holding
  requests 30 min after its last healthy run is killed the same way. The
  Chat jobs (`chat-draft-files`, `chat-mark-read`) yield as they go and hold
  nothing.
- *A crashed main window is reloaded once.* `watchRenderer`
  ([`src/main/window.ts`](../src/main/window.ts)) answers the main window's
  `render-process-gone` (crashed, killed, out of memory) with
  `webContents.reload()`, which keeps the hash route; main, the workers and
  every run are untouched. Gone again within a minute, the window is left in
  its error state and `[window] renderer gone twice; not reloading` is logged.
  An `unresponsive` renderer is only logged.
- *The dev log is rotated.* `main.log` past 20 MB becomes `main.1.log`, the
  kept files shift up to `main.5.log` and the sixth is deleted
  ([`src/main/devLog.ts`](../src/main/devLog.ts), size checked every 256
  lines). Each new file starts with the session's `[boot]` line; a failed
  rename leaves the console only for the rest of the session, so no write
  waits on disk space. Packaged builds write no log file.

**The readers** ([`reader-protocol.ts`](../src/main/workers/reader-protocol.ts),
isolate-app-foreground-reads) exist because main's JavaScript thread also runs
the window: a synchronous SQLite read there freezes input and paint for its
whole duration (a Content coverage read once took 2.6 s). The window's
coverage summaries, Content and grouped Inbox pages, People pages and a Contact's detail,
composition and history, the Priorities view and the priority matcher's work reads, plus
provider Chat catalogs, histories and local preparation, saved Ask lists/branches and live/frozen source reads are the shared `READS`,
each a `src/db` function. Main validates the request, awaits the reader and
applies what only it knows (live connector state on a summary, main's clock
and local day for the Priorities view). `ReaderLanes` owns two clients of the same entry, each forked lazily. Initial loads and explicit selections/paging/expansion/Refresh/Retry/Back use foreground. Quiet event/timer/resume reloads with held data and warm refills use background; retries before the first usable result stay foreground. Model-driven scope reads explicitly use background. A running background query cannot occupy the foreground process. This supersedes the one-reader assumption in refactoring-roadmap-2026-10 D5 / `dec-one-reader-prioritised`.

Each worker answers one read at a time, so its own `ReaderClient`
schedules that lane (rules in
[`readerQueue.ts`](../src/main/workers/readerQueue.ts)): it sends one read at a time;
identical reads still queued (same name, same arguments) share one answer; a
`page` read (a list page, detail, history, Ask's `list_threads`) goes before a
`count` read (coverage, Inbox and Chat counts, Ask's `count_records`;
`READ_PRIORITY`), and a count that has waited 2 s goes among the pages. Each
read has its own 30 s deadline, counted from when it was asked (or from when
an identical read joined it in the queue), and fails alone past it; the worker is ended, failing what waits, only when the read it
is answering has had no reply within 30 s. A worker that exits fails the reads
queued behind it too, and the next read forks a fresh one. A failure, deduplication hit or stop in one lane never settles the other's requests. Runtime clears and stops both clients before profile close. Main validates each request's execution kind and strict background envelope before entering async-local lane context. `backgroundReads` exposes no effect or event subscription; original domain arguments and authorization still apply.

Because main sends
the next read only as a reply arrives, a long synchronous stall on main's
thread also delays the reads queued behind it. Coverage summaries
are re-read on change events (a source commit, a read choice, a connector or
retention change), otherwise every 30 s, or every 5 s while a connected
importing account's own records keep moving, and for three reads after they
last moved (a run announces its commits only when it ends, and commits in
lumps). Before coverage first loads, a failed read retries after 2, 4 and
8 s; after that, the held coverage stays, marked stale, until the next event
or fallback read (`useInspectedList`, D6). The registry logs any handler holding the main thread over
100 ms, by request name only. The reader likewise logs a read over 100 ms as
`[reader] <name> took <n> ms` (`SLOW_READ_MS`), and the in-process MCP host a
tool call over 100 ms as `[ask] tool <name> took <n> ms` (`SLOW_TOOL_MS`,
[`src/mcp/inProcess.ts`](../src/mcp/inProcess.ts)): names and durations only.

**The backfill worker** ([`backfill-protocol.ts`](../src/main/workers/backfill-protocol.ts))
takes a serializable `BackfillSpec` and builds its own clients, because
connectors hold SQLite handles, browser page leases and helper stdio that cannot
be structured-cloned. Requests: `backfill` (one source's driver, a metadata or
`files` step), `delete-source-data`, `purge-source-records` (the pages of one
accepted Delete from Brief), `backfill-source-versions` (one page of the bounded
upgrade of existing records and Ask evidence; see "Retained source records"),
`project-contacts`, `contact-cluster`
(the clustering pass a Contact decision owes, sent straight to the worker
rather than through the sync lanes; see "Contacts"), `maintain-storage`,
`chat-draft-files` and `chat-mark-read`
(see "Storage maintenance"), `cancel`. A browser-session source's spec
carries the loopback endpoint of main's Chrome (`BrowserSessionSpec`), and the
worker asks main for the account's page lease through the backfill protocol.
No provider token crosses the protocol.
`BRIEF_BACKFILL_IN_PROCESS=1` runs the same work on main, for when the worker is
the suspect.

**The retrieval worker** ([`retrieval-protocol.ts`](../src/main/workers/retrieval-protocol.ts))
is the only connection that loads sqlite-vec
([`sqliteVecExtension.ts`](../src/main/sqliteVecExtension.ts)). It indexes,
embeds in the background and answers queries; a foreground query preempts
background embedding. Without the extension, search stays lexical.

**Settings status reads** also use that retrieval connection. Per-account
record, attachment and projection counts plus focused WhatsApp history are read
in `src/db/source/sourceStatusMetadata.ts` and `src/db/source/sourceSyncStatus.ts`. Metadata
work yields between accounts and waits for foreground Search. Main awaits it,
then joins current run/permission/credential/retention state and the small
account/schedule rows. A changed account generation invalidates connector facts;
removed and deleting accounts cannot reappear through a late history reply.
The `getWhatsappHistory` IPC request reads only WhatsApp coverage, while Content's
existing all-source summaries keep their existing contract.

Settings preferences render independently. Notification bursts produce one
outstanding refresh and one follow-up; unmounted pages ignore replies. Sync and
semantic progress polls wait five/two seconds after completion and preserve
explicitly stale counts on failure. RetrievalClient shares each metadata request
until reply or worker exit. Its five-second consumer deadline never kills the
worker or queues another copy of the same read. See
[Settings status design](designs/settings-status.md) and
validation.

**One Brief process per profile.** Main takes `app.requestSingleInstanceLock()`
before `whenReady`; a second launch on the same userData quits and the first
shows its window.

### Boot and quit

Main opens the database first. A refused profile (below) shows an error box
through [`src/main/bootFailure.ts`](../src/main/bootFailure.ts) and quits
before any window, scheduler or worker starts. Right after `open()`,
`compactAtBoot` may compact an older profile once behind the updating window
(see "Storage maintenance"), before the reader, retrieval worker and Contact
projection start. Then `removeLegacyDerivedFiles` ([`src/main/legacyFiles.ts`](../src/main/legacyFiles.ts))
deletes the fixed list of files only retired code wrote (`LEGACY_DERIVED_PATHS`:
`content-md/`, `contact-md/`, `qmd/`, the two legacy connector cursors
`connector-state/{gmail,imessage}-backfill.json`, and the legacy-cleanup
manifest `brief-legacy-cleanup.json`) and nothing else. A symlink is removed as
a link, never followed, and a symlinked `connector-state/` is never entered. It
is idempotent and retried at the next launch. Enabled source accounts
resume through [`src/main/bootConnectors.ts`](../src/main/bootConnectors.ts).
Quit waits for running work, disposes the workers and closes the database, in
order, logging and skipping a step that throws
([`src/main/quitSequence.ts`](../src/main/quitSequence.ts)).

## Sources and per-source storage

Thirteen sources, each on its own typed SQLite tables: Gmail, Apple Mail,
iMessage, Apple Notes, Apple Calendar, Google Calendar, Apple Contacts,
Google Contacts, WhatsApp (1 number paired in the Brief-owned Chrome, read
and written through WhatsApp Web; [sources/whatsapp.md](sources/whatsapp.md))
and Obsidian vaults (a vault folder chosen with main's folder picker, walked
and read in place by the backfill worker every minute on its own lane,
embedded media displayed from the vault by main;
[designs/obsidian-source-storage.md](designs/obsidian-source-storage.md)),
Google Drive (metadata only, with separate online search and temporary
previews) and Slack (workspaces read through the user's own Slack session in
Brief's Chrome profile, the browser-session path; sign-in and the channel
picker run in main, every read and write that touches records in the
backfill worker;
[designs/slack-source-storage.md](designs/slack-source-storage.md))
and Outlook Mail (Microsoft accounts, personal and work, read through the
Outlook web app in Brief's Chrome profile, the browser-session path; sign-in
runs in main, every read in the backfill worker;
[sources/microsoft.md](sources/microsoft.md),
[sources/outlook-mail.md](sources/outlook-mail.md))
(`SOURCE_KINDS` in
[`src/source/kinds.ts`](../src/source/kinds.ts)). The
contract is [`designs/new-model-source-contract.md`](designs/new-model-source-contract.md).

**Browser-session path.** 11 of these sources read and write through 1
Brief-owned Google Chrome profile at `<userData>/browser-profile/`. Main owns
that Chrome (`src/main/browser-session/`): it starts it hidden with a loopback
DevTools endpoint, shows it only for a sign-in, and grants 1 page lease for
each account. Main passes the endpoint to the backfill worker in the run spec,
and the worker asks main for a lease through the backfill protocol. Each
process that owns a write attaches for that write. Shared page code is in
`src/shared/node/browser-session/`, and each source's client is in
`src/connectors/<source>/browser/`. No header, cookie or token leaves the page.
This is the only path of these 11 sources: task group 17 of
`add-browser-session-sources` removed their earlier paths. See
[designs/browser-session-sources.md](designs/browser-session-sources.md).

- **The Connector contract** ([`src/connectors/types.ts`](../src/connectors/types.ts))
  is universal: every source implements `Connector<SourceEnvelope>` and yields
  versioned envelopes. Connectors acquire and emit; ingestion commits. The
  contract both sides share (`SOURCE_KINDS`, envelopes, payload validation,
  fingerprints, account keys, checkpoint parsers) lives in the neutral
  [`src/source/`](../src/source/contract.ts), which imports only `src/shared`;
  `tests/architecture.test.ts` enforces the import directions.
- **Ingestion** ([`src/index/sourceIngestion.ts`](../src/index/sourceIngestion.ts))
  validates each envelope and commits records, checkpoints and batch receipts
  in one transaction through that source's repository
  ([`src/db/source/sourceRepository.ts`](../src/db/source/sourceRepository.ts)).
- **The shared source registry** (migration 012, rebuilt by 017):
  `source_kinds` (one row per kind; a new kind is one INSERT plus
  `SOURCE_KINDS`, never a CHECK list), `source_accounts`, `source_connections`
  (enabled state, generation, phase), `source_records` (identity, revision,
  hashes, `live`/`deleted`), `source_checkpoints`, `source_batch_receipts`,
  snapshot runs and the projection work queue (`source_projection_targets`,
  `source_projection_work`, [`src/db/source/sourceProjection.ts`](../src/db/source/sourceProjection.ts)).
- **Per-source tables** hold each source's own shape: `gmail_*` (013),
  `apple_mail_*` (014), `imessage_*` (015), `apple_notes_*` (016),
  `google_calendar_*` (017), `apple_contacts_*` (018), `google_contacts_*`
  (019), `apple_calendar_*` (020), `whatsapp_*` (041), `obsidian_*` (049),
  `google_drive_*` (051), `slack_*` (055), `microsoft_*` and `outlook_mail_*`
  (072). Their repositories live in `src/db/`
  (`gmail.ts`, `appleMail.ts`, `imessage.ts`, `appleNotes.ts`, `slack.ts`, …).
- **Drivers** run in the backfill worker, one per source
  (`src/main/*SourceDriver.ts`), with source-specific identity,
  windows and deletion evidence documented per source:
  Gmail,
  [Apple Mail](designs/apple-mail-source-storage.md),
  iMessage,
  [Apple Notes](designs/notes-source-storage.md),
  [Apple Calendar](designs/apple-calendar-source-storage.md),
  [Google Calendar](validation/google-calendar-source-storage.md),
  [Apple Contacts cards](designs/contact-card-source-storage.md),
  [Google Contacts](designs/google-contacts-source-storage.md),
  [Outlook Mail](sources/outlook-mail.md).
- **Retained source records** (retain-deleted-source-records, migration 079;
  validation). Every acquired payload
  change is captured as an immutable version (`source_record_versions`,
  [`sourceVersions.ts`](../src/db/source/sourceVersions.ts)) in the same
  transaction as the repository write; an unchanged replay adds none, and a
  normalization-only rewrite is tagged `normalized`. Versions are owned by the
  historical record ID, not by a chat, and stay until an explicit local
  deletion; there is no expiry or quota, so a profile grows with every edit,
  label or folder change a source reports. `source_record_lifecycle`
  ([`sourceLifecycle.ts`](../src/db/source/sourceLifecycle.ts)) holds the
  current version, an epoch and the state: `current`, `deleted-at-source` (the
  source's own deletion proof; the registry row is tombstoned as before, so
  every active reader drops it, while typed rows, children and held file copies
  are kept) or `deleted-from-brief`. Source deletion keeps and marks; it never
  calls `repository.remove`, acquires missing content or files, or cancels a
  held copy (it cancels pending downloads). A source's own reappearance restores
  `current` (WhatsApp excepted: a late copy after a tombstone is stale history).
  **Delete from Brief** ([`sourceRecordPurge.ts`](../src/db/source/sourceRecordPurge.ts)):
  a readonly preview with a token, then main's acceptance
  ([`src/main/recordPurge.ts`](../src/main/recordPurge.ts), `writeWithoutHolding`)
  writes `deleted-from-brief` at the next epoch, a registry tombstone, a
  content-free suppression digest of the verified account/native identity and a
  durable job in one transaction, revokes media and tells every window
  (`onSourceEvidencePurged`) before any page runs. The backfill worker then
  purges at most 50 records per transaction (typed rows, versions, evidence
  representations, legacy Ask copies, owned files through the source's cleanup
  journal); the job completes only when every receipt is settled, and a job left
  pending (a records phase a transfer still holds, a files phase whose cleanup
  waits) runs again in the same session with backoff. No helper cache holds a
  record: a `helper-store:<source>` receipt of an earlier version settles as
  done (add-browser-session-sources tasks 17.6 and 17.8). Ingestion
  refuses a purged or suppressed identity, so sync, Reimport and reconnect never
  restore it. Account Delete runs the same owner for the account's retained
  records, versions and Ask evidence. The upgrade
  ([`sourceVersionBackfill.ts`](../src/db/source/sourceVersionBackfill.ts),
  [`src/main/sourceVersionUpgrade.ts`](../src/main/sourceVersionUpgrade.ts))
  runs detached after boot, one worker page of at most 50 items at a time; the
  migration itself scans nothing. An item it cannot convert (an unreadable
  payload, a constraint one odd legacy row violates) is left as it was and
  counted as skipped; a page that meets a lock is retried with backoff.
- **Private file copies** (attachments) live under
  `<userData>/source-files/<source>/<account>/`, copied one at a time by
  durable file jobs in the worker ([`src/main/storage/sourceFileStore.ts`](../src/main/storage/sourceFileStore.ts)).
  Bytes never cross renderer IPC. Readable filename leaves live directly in the
  account folder. Migration 045 reserves names durably (`sourceFileNames.ts`):
  duplicate names add the source message's local minute, then a short attachment
  ID if necessary. Publication uses exclusive hard links and inode ownership
  checks. Main's `sourceFileNaming.ts` relocates legacy copies on first Reveal
  through a durable journal, including retained disabled accounts; boot recovers
  unfinished operations only. The old verified copy survives until commit.
- **Detail-only media decoding** is the narrow exception to file bytes staying
  out of the renderer: the focused reader query (`db/contentMedia.ts`) returns
  metadata; main (`contentMedia.ts`, `sourceMediaProtocol.ts`) owns random,
  trusted-window/top-frame-bound grants and verified descriptor streaming.
  Typed IPC returns opaque `brief-media` URLs, never paths or buffers. The
  session guard rejects foreign/subframes and non-decoder requests; the scheme
  has no CSP bypass, generic fetch or service-worker privilege. Image/media
  CSP alone permits local decoding. GET/HEAD and single ranges are bounded,
  uncached and cancelled with grants. The detail-only hook and locally bundled
  YARL/Plyr libraries display acquired copies beside inert Markdown. A lazy
  media utility worker verifies/stages/converts selected image pages without
  opening the DB; main schedules one conversion, supervises pinned native
  FFmpeg and maintains a bounded disposable account cache. Complete PDF.js
  runs in a separate sandbox/session with one document capability, hash-pinned
  local assets, no Node/Brief API and no automatic network access. Last-lease
  release/deletion reaps children before cleanup; owned native/PDF RSS is sampled
  against the aggregate memory target. These processes add no DB reader/writer. Acquisition,
  Search, MCP and saved Ask evidence are unchanged. A record retained Deleted at
  source shows its held, verified copies only in its retained Content detail
  reader (grants bound to its epoch and version); Delete from Brief revokes its
  grants, closes its PDF windows and removes its cache outputs. See
  [reader media and IPC contract](designs/reader-media.md).
- **Continuous checks** ([`src/main/sourceSyncScheduler.ts`](../src/main/sourceSyncScheduler.ts),
  [`src/main/sourceSyncCoordinator.ts`](../src/main/sourceSyncCoordinator.ts),
  migration 026): while Brief is open, enabled accounts get finite,
  resumable checks on eight lanes (`SYNC_LANES`: `local`, `google`,
  `microsoft`, `whatsapp`, `whatsapp-files`, `obsidian`, `slack`, `slack-files`; `SOURCE_SYNC_LANE` is the one owner of each
  source kind's lane, read by both the scheduler and the coordinator, and
  every Google source including Drive runs on `google`, every Outlook Mail
  account on `microsoft`; `google` and the two Slack lanes are one queue per
  account, `laneQueue`'s `google:<sourceAccountId>` and `slack:<accountId>`:
  each Google app of each account imports beside the others
  (show-import-progress D6; the apps of 1 account take turns on its 1 page
  lease), and one workspace's long import never holds up another's), coordinated with boot,
  Connect, Reimport, Retry, file batches and Disconnect. A check that could
  not run yet returns `deferred { notBefore }` (Slack while Slack has paused
  it, D119): only its next time moves, with no failure count. A scheduled run commits
  at most `SCHEDULED_COMMITTED_PAGES` (25) pages
  ([`src/main/sourceWorkBudget.ts`](../src/main/sourceWorkBudget.ts)). Suspend
  and quit stop dispatch. No daemon or scheduled provider write; explicit Slack
  sends use the backfill process's account execution owner.
- **Disconnect** requires an explicit `keep | delete`; a missing choice never
  deletes. The shared path ([`src/main/sourceRetention.ts`](../src/main/sourceRetention.ts),
  [`src/db/source/sourceRetention.ts`](../src/db/source/sourceRetention.ts)) serves every
  source, per account where a source has several: disable and bump the
  generation, quiesce, release the account's local state, then for delete remove records page
  by page in the worker, then files, then let derived data follow (the Contact
  projection for Apple Contacts), then reset progress; every stage is journaled
  and resumed at boot. Migration 037 journals local release for keep as well as
  delete, with fixed account ids and the original choice. The four Google
  sources are disabled and journaled in one transaction before cancellation.
  A failed operation does not stop unrelated replay or scheduled acquisition.
  Settings retries its operation id; conflicting activation is fenced until
  completion, including an in-flight Google sign-in. A pending operation of
  every non-Google source, Apple's included, fences only its own account, by
  id or key (`retentionConflict`). A Microsoft source disconnects one Microsoft account
  at a time. Disconnect revokes nothing at the provider; when no other account
  of a provider stays connected, it removes the provider's site data from the
  Chrome profile (D11).
  Keep retains every record, version and Ask source evidence. Delete removes
  the account's records, retained versions and the Ask source evidence they
  own; saved questions and answers stay, and their citations show Deleted from
  Brief. (This replaces D50's "saved chats are never touched".)
- **Content inspection** (`/content`, `/content/:id`) reads the source tables
  directly through [`src/db/source/sourceInspection.ts`](../src/db/source/sourceInspection.ts).
  Each source has its own detail type and view
  (`InspectionDetail` in [`src/shared/web/sourceInspection.ts`](../src/shared/web/sourceInspection.ts),
  [`SourceDetailView.tsx`](../src/renderer/src/components/content-detail/SourceDetailView.tsx));
  never a universal detail padded with empty fields.
- **Calendar reads** take Apple and Google Calendar occurrences from their source
  tables ([`src/db/source/sourceCalendar.ts`](../src/db/source/sourceCalendar.ts)), with
  their attendees' Contacts: Ask's `calendar_range` (`listSourceEventsInRange`) and a
  Contact's Next event (`listContactUpcomingEvents`,
  [`src/db/contacts/contactUpcomingEvents.ts`](../src/db/contacts/contactUpcomingEvents.ts)).
  The Today calendar page and its reads are removed (add-inbox-priorities D12).

### Original email view (native-email-rendering)

Full readers show a mail body stored as HTML as its sender designed it. The full readers are the Inbox reading pane, the Content reader, the Contact email pane and Ask's live-record reader. Every other surface keeps the sanitized Markdown: lists, excerpts, Search, Ask answers, saved copies and MCP.

- **Preparation (main).** The `emailOriginal` IPC reads the stored body through the reader catalog (`emailOriginalSource`) and prepares it with `prepareEmailHtml` (`src/main/emailOriginal/prepare.ts`). This uses `rehype-sanitize` with an allowlist and `css-tree`. It rewrites every image to a `brief-email-image://<grant>/<slot>` address, removes declared 2 px and tracker-list images, adds lazy loading, removes `@import` and `@font-face`, and makes `prefers-color-scheme: dark` never match. The document starts with its own CSP. The IPC also records the open and the email's image uses (migration 089).
- **Display (renderer).** `EmailOriginalView` shows the document in an `<iframe sandbox="allow-same-origin" srcdoc>` with no scripts. It sizes the frame to the content and sends link clicks to `openExternal`. The email shows on white in both themes.
- **Images (main).** `brief-email-image` (`src/main/emailOriginal/`) serves a slot from the cache under `<userData>/email-images/`. On a miss, it downloads the image on an in-memory session with no cookies or referrer: 5 MB, 10 s, 3 redirects, 6 concurrent downloads and 100 images per email, and only bytes that are a decodable image type. The frame's own request is the only trigger. A grant is bound to its window and released when the email leaves the reader.
- **Guards.** The default session's one `onBeforeRequest` listener serves `brief-email-image` only to an `about:srcdoc` child of a trusted window and cancels every web request from a child frame. A child frame can navigate only to `about:srcdoc` and gets no permission. `brief-media` and `brief-drive-preview` accept only an `about:srcdoc` child frame beside the main frame (`src/main/media/frameTree.ts`).
- **Expiry.** The daily storage routine deletes cache rows that no email opened within 365 days uses (`expireEmailImages`). Main then deletes their files and every orphan. Delete from Brief and account Delete forget the email's opens and uses (`forgetEmailRecords`).
- **Outbound data.** Opening an email sends GET requests to the image hosts the email names. The sender can see the IP address and the time of the open. Nothing downloads before an open.

### Email compose across Gmail, Apple Mail and Outlook Mail

The shared composer prepares Markdown locally and renders supported HTML/plain text in a bounded main-owned worker before a provider write. Main owns one neutral `EmailComposeService`, durable private draft/revision/file/attempt repositories (`src/db/email-compose/`, migration 078), typed IPC (`src/main/ipc/emailCompose.ts`) and account-specific Gmail, iCloud Mail and Outlook adapters. The renderer uses MDXEditor 4.3.3; unsupported Markdown is retained for correction rather than silently flattened. Imported HTML with unsupported features is disclosed before the user makes a separate copy. No HTML, provider draft ID, path or provider URL crosses renderer write IPC.

Autosave first records local Markdown and then, when eligible, saves a provider draft under exact account/generation/native-binding and expected-revision checks. The app's private Drafts rows merge with imported provider drafts only by verified binding; Sent rows are acquired source records only. Main persists immutable, revision-bound send attempts. Explicit Send allows three seconds for Undo; an uncertain operation is rechecked read-only and never retried automatically. A provider acceptance is distinct from exact acquired Sent evidence and from recipient delivery. The final read before mutation leaves a narrow provider race, so conflict protection is not an atomic compare-and-swap. See [validation and pending release evidence](validation/email-compose.md).

Gmail's writer uses Gmail's own compose form in the account's page, with its separate list of allowed calls (`GMAIL_WRITE_CALLS`) and the D10 acquisition read hold ([Gmail](sources/gmail.md)). Apple Mail's compose writer uses the iCloud Mail web app in the Brief-owned Chrome, apart from its read-only acquisition ([Apple Mail](sources/apple-mail.md)); in fixture mode it writes to the fixture iCloud pages. Outlook's writer calls the Outlook web app's own service actions in the account's page (`OUTLOOK_WRITE_ACTIONS`) ([Outlook Mail](sources/outlook-mail.md), [Microsoft](sources/microsoft.md)). Acquisition remains read-only for all three. The model and Brief MCP server have no compose tool or provider write path; private preparation does not enter Content, Search or Ask.

### Privacy context

Every record carries a context, `personal | work | ambiguous`
(`ContentContext`, [`src/shared/web/context.ts`](../src/shared/web/context.ts)). Mail
and calendar mappers classify by participant domain
([`src/index/classify-context.ts`](../src/index/classify-context.ts):
consumer-only counterparts are `personal`, declared work domains
(`BRIEF_WORK_DOMAINS`) or the account's own non-consumer domain are `work`,
anything else `ambiguous`). Every Slack record is `work`
(`gstack-shortcut(dec-slack-work-context)`). Contexts are stored and reported to the model with
every tool result; **nothing routes on them.**

## Search and Ask: one engine

Search and Ask share one retrieval engine: a TypeScript port of
[sqlite-rag-mcp](https://github.com/giuseppeferretti/sqlite-rag-mcp) in
[`src/db/rag/`](../src/db/rag/), whose deliberate differences from upstream are
listed in [`src/db/rag/UPSTREAM.md`](../src/db/rag/UPSTREAM.md).

- **One document per source record**, rendered by `documentText` from the
  sanitized [`readRetrievalSource`](../src/db/source/sourceRetrieval.ts) (title, body or
  preview, participants, metadata). Chunks of 800 tokens with 100 overlap, one
  FTS5 table, a vec0 table of Nomic 768-d vectors, RRF (k=60). Tables:
  `rag_documents`, `rag_chunks`, `rag_fts`, `rag_vec`, `rag_vec_cleanup`,
  `rag_account_state`, `rag_model_state` (migration 030; the retrieval worker creates `rag_vec`).
- **Tracking links are trimmed on the way out**
  ([`src/shared/node/linkTrim.ts`](../src/shared/node/linkTrim.ts), applied inside
  `readRetrievalSource`): wrapper URLs are unwrapped by string parsing, long URLs
  become their text plus host, nothing is fetched. Stored records keep the real
  links. Migration 034 cleared the index so every record re-derived.
- **The retrieval worker owns it**: the `rag` projection target, enumeration
  and replay (`stepRagIndex`), embedding in batches of 16 (`stepEmbed`) through
  [`LocalEmbedding`](../src/main/localEmbedding.ts), vector reconciliation and
  cleanup. Queries join back through `sourceEligibleSql` (`retrieval`) at the document's
  current revision and collapse to one hit per record. A record proven deleted
  at source (a WhatsApp tombstone included) keeps its last acquired version: the
  projector indexes that version (`rag_documents.version_id`, `lifecycle_epoch`,
  migration 079), and Search, Contact-expanded records, Ask listings, known-ID
  reads and context counts return it once, labelled Deleted at source, while
  every active view (`sourceEligibleSql` `active`) leaves it out. A tombstone
  with nothing retained produces no document; the bounded coverage repair
  enqueues legacy projections for removal, with vector cleanup through the
  durable journal. A record deleted from Brief is refused at query time from
  acceptance on, before its document is withdrawn. `hybrid` and `semantic`
  fall back to lexical with a `warning`; `indexing` says an empty page is not a
  complete no-match.
- **The model is opt-in.** Settings downloads Nomic through loopback Ollama
  ([`src/main/modelAcquisition.ts`](../src/main/modelAcquisition.ts),
  [`src/main/sourceEmbeddingController.ts`](../src/main/sourceEmbeddingController.ts));
  nothing downloads at boot. Disabling keeps vectors; a changed artifact
  discards them.
- **Search** ([`src/db/search.ts`](../src/db/search.ts), on main) sends the
  typed text as one hybrid request (`k` 50) and resolves it to Contacts
  through the people resolver ([`src/db/contacts/personResolution.ts`](../src/db/contacts/personResolution.ts)):
  names, addresses, numbers and handles, each Contact once. A card hit is
  folded into its Contact rather than listed. When the text names one to
  three eligible Contacts, their newest records are fused with the engine's
  order by the same RRF constant (the person leg), so a person's messages come
  back even when they never say the name. Composition happens outside the
  engine, which holds no Contact data, and Ask's `search` tool uses the same
  composition. A punctuated word (`ana@work.com`) is also matched as the
  phrase of its pieces (`src/db/rag/UPSTREAM.md` difference 9). The renderer
  searches as you type, one request outstanding per surface
  ([`singleFlight.ts`](../src/renderer/src/lib/singleFlight.ts)). Saved chat
  copies are never indexed.
- **Scoped Ask search** applies source, date, Contact/role and media predicates
  inside both rankers before candidate limits. It uses exact distance over the
  eligible vector rows; the unscoped path retains global KNN. The Contact leg
  applies the same scope, and the tool reports indexing and ranked-result
  coverage so an empty page is not mistaken for a full inventory.

### Ask: tool-driven, over the Brief MCP server

Ask sends the question to the backend chosen in Settings, and that model
gathers its own sources through Brief's read-only MCP tools. There is no
review step and no source maximum.

- **The question carries its context** (benchmark-fast-ask-models): at Send,
  main calls `brief_context` through the in-process host and stores the result
  on the question (`chat_messages.context_snapshot`, migration 048).
  `buildAskTranscript` puts it before the question in a `<brief_context>`
  block on every replay, so the model's first turn goes to the question rather
  than to a context call, and the cached prompt prefix stays byte-identical
  across follow-ups. The renderer never receives it.

- **The Brief MCP server** ([`src/mcp/server.ts`](../src/mcp/server.ts)) has
  exactly nine tools, all `readOnlyHint`: `brief_context`, `search`,
  `get_record`, `list_records`, `list_threads`, `count_records`, `find_people`,
  `get_contact`, `calendar_range`. `list_threads` and `count_records`
  (broaden-ask-tools) read mail threads and chats through
  `rag_documents.thread_key` and count records by source, account, period,
  Contact or thread; `get_record` reads up to 20 ids in one call.
  Handlers are pure functions in [`src/mcp/tools/`](../src/mcp/tools/) over
  main's Db and the retrieval client. Every tool reads only eligible records and
  sanitized text; there is no SQL tool. Each result carries
  `_meta['brief/sent']`, the records whose text it carried (snippet or whole).
  The server is reached in-process through the SDK's linked in-memory
  transport ([`src/mcp/inProcess.ts`](../src/mcp/inProcess.ts)); DB-only tools
  run on main (`gstack-shortcut(dec-mcp-main-reads)`).
- **Attention filters** (add-ask-attention-filters): `list_records` and
  `count_records` also scope by `inbox` (Inbox membership,
  [`src/db/inbox/inboxMembership.ts`](../src/db/inbox/inboxMembership.ts)), `unread` (the
  Inbox page's unread rule,
  [`src/db/inbox/recordReadState.ts`](../src/db/inbox/recordReadState.ts), read per
  account newest first and merged like the All sources feed; without `from`
  or `to` Ask covers the last 30 days and says so, and a named period replaces
  that default), `mentionsMe` (Slack direct mentions,
  [`src/db/inbox/recordMentions.ts`](../src/db/inbox/recordMentions.ts)) and
  `replyThreadId` (one Slack reply chain, an opaque key stored in
  `rag_documents.reply_thread_key` by the rag projector,
  [`src/db/threads.ts`](../src/db/threads.ts)). All of them go through the
  one scope predicate (`recordScopeWhere`) and its cursor; nothing is marked
  read. Real-profile timings are in
  validation/hot-reads.md.
- **Media facts and continuation:**
  [`src/db/source/sourceAttachments.ts`](../src/db/source/sourceAttachments.ts) reads only
  source-owned attachment metadata for Gmail, Apple Mail, iMessage,
  WhatsApp and Slack. It separates images from stickers/videos and reports unknown
  coverage where appropriate. `search` and `list_records` return summaries;
  `get_record` returns descriptors, without bytes or paths. Media filtering
  happens before listing limits. A versioned cursor carries source, date,
  Contact, role and media filters, and conflicting follow-up filters fail.
  Each record tool reads text and attachment facts within one database snapshot;
  Ask search discards delayed worker hits that are no longer eligible or
  whose source revision has changed before saving their evidence.
- **Backends** ([`src/ask/backends/`](../src/ask/backends/), ids in
  [`src/shared/web/askBackends.ts`](../src/shared/web/askBackends.ts)): `openrouter`,
  `anthropic`, `openai`, `ollama` and `llmapi`, all `kind: 'loop'`, so Brief runs the tool loop
  ([`src/ask/runner.ts`](../src/ask/runner.ts)): calls one at a time, at most
  `MAX_TOOL_CALLS` (100), then one final request without tools and a
  `tool-limit` notice; an identical repeat of a failed call is not run, and
  five failed calls in a row end the tools for that answer; one retry, only
  before the first output. All call tools
  natively. Providers are [`src/llm/providers/`](../src/llm/providers/); the
  OpenAI chat-completions wire format has one owner,
  [`openaiChat.ts`](../src/llm/providers/openaiChat.ts), used by Ollama,
  LLM API, OpenRouter and OpenAI.
- **The gateway backend** ([`llmapi.ts`](../src/llm/providers/llmapi.ts)) is
  LLM API: `POST https://api.llmapi.ai/v1/chat/completions` with the
  `LLMAPI_API_KEY` from `.env`, a fixed origin and no redirects, no
  `max_tokens` (`dec-llmapi-no-max-tokens`), default model `gpt-6-sol` at
  effort `none` (benchmark-fast-ask-models; it replaced `gemini-3.8-flash`).
  Settings' model dropdown is the gateway's public list, read by main
  ([`src/llm/llmapiModels.ts`](../src/llm/llmapiModels.ts),
  `brief:getLlmapiModels`) and filtered to active text models with a
  tools+streaming upstream.
- **The local vendor** ([`ollama.ts`](../src/llm/providers/ollama.ts)) is the
  user's own Ollama at `http://127.0.0.1:11434`: OpenAI chat-completions over SSE
  on loopback only. Brief never installs, starts or stops it or its models.
  [`ollamaModels.ts`](../src/llm/ollamaModels.ts) reads the installed models and
  their capabilities for the Ask and Matching lists (simplify-ai-provider-settings D4). Brief's own
  bundled Ollama serves only the Nomic embeddings, on a private port.
- **Main owns the stream** ([`src/main/ipc/ask.ts`](../src/main/ipc/ask.ts)):
  a delta to every window every 50 ms, a row flush every 500 ms or 400
  characters, one `chat_tool_calls` row per call whose result is an ordered
  manifest of text and source-owned segments (replayed on later turns), and an
  association to the exact representation of what each tool sent. The
  transcript for a turn is the head branch
  ([`src/ask/prompt.ts`](../src/ask/prompt.ts)), materialized by
  `materializeAskEvidence` ([`src/db/ask/sourceEvidence.ts`](../src/db/ask/sourceEvidence.ts));
  `askRun.ts` checks the evidence epochs before every provider request and after
  each tool completion and rebuilds the transcript when one moved, so a request
  sent after Delete from Brief never carries the purged evidence (one already
  sent is not recalled). Citations are checked against
  the records the model received on the head branch; an invented id renders as
  plain text and the message carries `citationsRemoved`.
- **Citation inspection stays on the saved branch.** `AskPage` builds a stable
  answer-scoped map to the first frozen copy received for each citation.
  `CitationPreview` reads that copy and shares the saved-source rail's weak
  excerpt cache. The nonmodal card opens on hover or focus, fits the available
  pane without internal scrolling. Hover makes no live source read, media request
  or read-state change. Activating a validated message citation from Slack,
  iMessage, WhatsApp, Gmail or Apple Mail opens a live held thread beside Ask.
  `askThreadReader.ts` authorizes the saved item against the current head branch
  and exact account/native identity. Ask and strict Inbox wrappers share
  `heldThreadHistory.ts`; heavy reads stay on the readonly ReaderPort. Main's
  `ipc/askThreads.ts` rechecks branch, account generation and file ownership around
  awaits. `AskThreadPane` supplies the shared reader port and frame without
  remounting `useAskSession`. Only the selected displayed message is marked read.
  The Sources rail and View saved copy show the exact sent representation; live context
  never changes model evidence or tool replay. See [design](designs/citation-hover-previews.md)
  and acceptance.
- **Storage** ([`src/db/ask/chats.ts`](../src/db/ask/chats.ts), migrations 011, 023,
  031, 032): `chats`, `chat_messages` (a tree by `parent_id`; edits and
  regenerations are siblings), `chat_context_items` (each cited item, `sent_as`
  `whole | snippet`, a snippet upgraded in place when a later call sends the
  whole record), `chat_tool_calls`. Since migration 079 neither holds source
  text: the sent text, metadata and attachment facts live in
  `source_evidence_representations`, owned by a source version, and
  `ask_source_version_refs` / `ask_tool_result_manifests` link the answer to
  them. Deleting a chat removes only its associations. Source deletion keeps
  the evidence readable, labelled Deleted at source; Delete from Brief (or
  account Delete) removes it, and the item keeps its number and shows Deleted
  from Brief. Generated questions and answers are never edited, so a quotation
  already in an answer stays. Pre-079 copies are converted by the bounded
  upgrade (`legacy-historical` / `legacy-unverified` evidence-only versions,
  never the current revision); older copies show unknown attachment
  information. This replaces D45/D50's independent per-answer copies. The Ask activity view
  summarizes stored tool results and expands to their exact escaped JSON text.
- **Nothing measures a prompt** (D46): no size check, cap or truncation on the
  Ask path, tool results included.

### Ask routing

[`src/llm/askRoute.ts`](../src/llm/askRoute.ts) decides which model answers.
`askRoute` in [`src/main/ipc/ask.ts`](../src/main/ipc/ask.ts) passes the Settings
backend to `resolveAskRoute`:

```
Settings vendor + its saved model (null = default)
  ├─ ollama                         → the user's Ollama, the saved model, else BRIEF_LLM_MODEL_T0,
  │                                    else the newest installed model that can use tools
  ├─ cloud vendor, no key            → refused: { ready: false, missingKey }; askSend/askRegenerate throw
  │                                    ask-key-missing-* before any row or request (one key never stands in for another)
  ├─ openrouter                     → OpenRouter, the saved model, else DEFAULT_OPENROUTER_MODEL
  ├─ openai                         → OpenAI, the saved model, else DEFAULT_OPENAI_MODEL
  ├─ anthropic                      → Anthropic, the saved model, else BRIEF_LLM_MODEL_T1,
  │                                    else claude-sonnet-5
  └─ llmapi                         → llmapi.ai, the saved model, else BRIEF_LLM_MODEL_LLMAPI,
                                       else DEFAULT_LLMAPI_MODEL (gpt-6-sol);
                                       reasoning_effort: the saved effort, else (no saved
                                       model) BRIEF_LLM_EFFORT_LLMAPI, else DEFAULT_LLMAPI_EFFORT
                                       when the model is DEFAULT_LLMAPI_MODEL
```

LLM API sends `reasoning_effort` only when one is chosen, from the levels the
gateway lists for the model; a model change clears the saved effort. The
gateway allows 30 requests a minute per account, so the tool loop retries a
429 once on any request that has produced no output (after `Retry-After`,
capped at 10 s), never re-running a tool call. Ask shares one llmapi.ai
limiter in main with priority matching (below): each Ask request is counted
and always goes out, and a 429 with `Retry-After` also holds matching for that
time.

Only the selected backend answers (REV-24, complete-uat-ws06-ask-sessions): a
cloud backend without its key is refused in main before any chat row, context
read or model request, and the run refuses again at start if Settings changed
in between. The window learns key presence from `getAskBackendReadiness`
(booleans only) and shows the guidance in the question box, Search and
Settings. Every context goes to the chosen backend: there is no personal gate,
no `ambiguous` lock (D42) and no environment ceiling (D67). Each answer stores
its provider (`anthropic`, `llmapi`, `openrouter`, `openai` or `local` for Ollama), its model and its route label
(`tier` 0 for local, 1 for a cloud vendor); answers an earlier version
downgraded for a missing key keep their stored reason and "no API key" label.

### Priority matching

Priority matching uses the AI vendor selected for Ask ([Priorities](priorities.md), simplify-ai-provider-settings).
[`matchingRoutes`](../src/shared/web/matchingRoutes.ts) derives the stages from the saved vendor: OpenRouter runs its
Shortlist model and then its Matching model, and every other vendor runs its Matching model alone over the 80 most
recent eligible targets. `PriorityMatcher` and `RankedSession` in `src/main/priorities/` own the generation,
provider gates, in-memory ranks, wave dispatch and status. The background reader supplies eligible IDs and evidence.
Main rechecks evidence and settings before provider sends and commits pair answers through its write path. On
OpenRouter, ranking asks the Shortlist model to score every eligible document for each active priority. Conversation
classification uses the decision format on LLM API, OpenRouter or OpenAI, or structured chat on OpenRouter, Anthropic or
Ollama. An incomplete ranking or classifier answer cannot remove a stored match. For a cloud vendor, the matching
switch, "Allow background matching" and the vendor's Settings-saved key authorize background sends. Ollama needs only
the switch and a Matching model. Environment-only keys never
start matching. The shared LLM API limiter counts Ask and matching requests when their routes coincide. Main mirrors
"matching is on" into `inbox_priority_state`, and the readers' attention SQL joins stored answers (see "Inbox
attention policy").

## Contacts: consolidated identities

Recognition and attention reuse these owners. Backfill projects revision-bound
name suggestions and qualifying-card recognition, repairing old observed-name
consolidation through the resumable Contact recipe. ReaderPort returns bounded
People/status, suggestion, Group and conversation-rule reads. Main commits
revision-guarded name approval/Undo/linking and local attention preferences;
approval saves explicit Never unless an existing or deliberately selected
preference applies. Source drivers acquire complete account-scoped Group and
Gmail mute snapshots; partial refresh retains positive facts with incomplete
coverage. Imported membership and local preferences have independent lifecycles.
No UI read requests provider acquisition, and Standard Inbox/MCP membership stays
unchanged. Validation and capabilities.

A Contact is a person, not a card. The unit is an **identity**: a normalized
email, an E.164 phone ([`src/shared/node/phone.ts`](../src/shared/node/phone.ts)), a
source handle, or a card. Design:
canonical-contact-dedup.

- **Projection** ([`src/db/contacts/contactProjection.ts`](../src/db/contacts/contactProjection.ts))
  runs in the backfill worker (`project-contacts`): every non-self,
  non-resource party of an eligible record becomes an identity
  (`contact_identities`), and card identities come from Apple and Google
  Contacts cards and Slack profile records (`contact_source_cards`; a Slack
  card is a card by record, owned by
  [`src/db/cardRecords.ts`](../src/db/cardRecords.ts), and an Apple or Google
  card's name outranks it). A record reaches a Contact through
  its parties' identities, read live by every reader through
  `contact_identity_holders`, which Contacts hold each identity (one, or
  several for a shared identity;
  [`src/db/contacts/contactRelations.ts`](../src/db/contacts/contactRelations.ts)); nothing
  stores a record-to-Contact link. Each identity carries a folded
  `search_key` for the people resolver.
- **Clustering** ([`src/db/contacts/contactClustering.ts`](../src/db/contacts/contactClustering.ts))
  recomputes the whole graph in one immediate transaction when
  `contact_cluster_state.dirty` is set, refusing above `CLUSTER_MAX_NODES`
  (`gstack-shortcut(dec-cluster-full-recompute)`). Evidence, strongest first:
  the user's merge or attach, identities on one card, the same normalized
  value, the same folded name of at least two tokens that is not generic and
  not a service. A phone on two cards whose first names differ and nothing else joins, and any identity the
  user shared, is held by each Contact and never merges them
  (add-contact-management, D125). Nothing fuzzy. It runs at the end of each
  projection step in the worker, and in the worker for a user decision: main
  commits the decision row and answers pending, and a `contact-cluster`
  request runs the pass ahead of queued import pages, announcing `contacts`
  when done ([`src/db/contacts/contactDecisions.ts`](../src/db/contacts/contactDecisions.ts),
  refactoring-roadmap-2026-10 D8). The user's other Contact edits (create,
  delete, attach, detach, setting an identity's holders;
  [`src/db/contacts/contactShares.ts`](../src/db/contacts/contactShares.ts),
  [`src/db/contacts/contactProfiles.ts`](../src/db/contacts/contactProfiles.ts)) still run the
  pass on main, including the split a Detach records for an identity Brief
  grouped by its own rules. Because it
  computes outside its write, a pass re-reads the user's decisions,
  placements and anchors (`userInputs`) inside the write and recomputes when
  another process changed them meanwhile, so a stale pass never overwrites a
  correction.
- **The user outranks the rules.** `contact_decisions` (split/merge pairs,
  cannot-link constraints for clustering), `contact_identity_kinds`, and the
  user's own rows of add-contact-management (`contact_profiles`,
  `contact_shares`, `contact_share_labels`, `contact_groups`,
  `contact_group_members`, `contact_priority_defaults`) are the non-derived
  Contact rows; they survive a rebuild, a reimport and a deleting Disconnect.
  The user's details are anchored by a Brief-local identity, not a Contact id
  ([design](designs/contact-management.md)); when the identity an anchor or a
  placement points at is deleted (a card removed), `reanchorFrom` first moves
  it to another live identity of the same Contact.
- **Groups and levels** ([`src/db/contacts/contactGroups.ts`](../src/db/contacts/contactGroups.ts)):
  ranked user groups with canonical attention encoded by compatible legacy levels.
  Personal overrides win, then Contact Favorites, then the strongest Group, then
  Services/Everyone else; rank orders display. Main
  writes them; the reader worker reads People by group, the groups and the
  Identities page.
- **Stable ids.** The oldest Contact survives a merge; the others get
  `contact_id_redirects` rows that `resolveContactId` follows.
- **Person or service** ([`src/db/contacts/contactEntityKind.ts`](../src/db/contacts/contactEntityKind.ts));
  `/contacts` filters All / People / Services, people by default.
- Nothing here writes a source table, calls a model or makes a network request
  ([`src/db/contacts/contactConsolidationGuards.test.ts`](../src/db/contacts/contactConsolidationGuards.test.ts)).

## Preferences

`preferences.json` in userData, read and written only by main
([`src/main/prefs-store.ts`](../src/main/prefs-store.ts); the current version
is its `PREFS_VERSION`, with each version's change recorded in the comment
above it, and is not repeated here so that it cannot go stale;
shape `Preferences` in [`src/shared/web/types/settings.ts`](../src/shared/web/types/settings.ts)):

- `permissions`, keyed by TCC category (`contacts`, `calendars`,
  `full_disk_access`, `automation`), and the one-shot `fda_check_pending`;
- `sourceEmbeddings`: the Nomic selection, enabled/active/pending, and
  `qwenRetired` for a profile that had the retired Qwen model selected;
- `llm.ask`: `{backend, models: {openrouter, anthropic, openai, ollama, llmapi}, efforts: {llmapi}, systemPrompt}`;
  `backend` is the one AI vendor. A null model means that vendor's default, an unknown saved backend reads as
  OpenRouter, a saved `llamacpp`, `ollama` or `local` backend reads as `ollama` with no model saved (v24), a
  file older than v16 reads with no LLM API model saved, and a file older than
  v17 reads with no LLM API reasoning effort saved (a model change clears it);
- `llm.priorityMatching`: the Priority matching switch;
- `llm.matchingModels` (one Matching model for each vendor; OpenRouter stores its kind), `llm.shortlistModel`
  (OpenRouter only) and `llm.priorityMatchingConsent`. Consent starts on for a fresh profile, and a vendor change or
  the v24 upgrade keeps it. v24 reads the older `llm.priorityReranker` and `llm.priorityClassifier` forward into the
  vendor's models (simplify-ai-provider-settings D1, D8, D9);
- `llm.decisionModels`: legacy, read only for migration.

A file of any older version reads through `mergeDefaults`; keys of retired
features (`llm.briefs` before v13, `features` before v12, `llm.queryFilters`
and `llm.ask.sources` before v11, the v4 `semanticSearch`) are ignored and not
written back.

## Schema and the migration runner

Migrations are numbered SQL files in
[`src/db/migrations/`](../src/db/migrations/), listed in `MIGRATIONS` in
[`src/db/index.ts`](../src/db/index.ts); the current version is
`LATEST_SCHEMA_VERSION` (073 adds private Slack draft composition, durable send attempts/provider receipts and dispatch authorizations; 072 adds the `outlook-mail` source kind, Microsoft
accounts, their addresses and per-source consent, and the `outlook_mail_*`
tables, and widens `inbox_mail_stars`, `inbox_message_attention` and
`attention_conversation_overrides` to Outlook Mail; 071 adds unknown-contact
attention, Contact recognition and name suggestions, imported Contact groups,
Gmail mutes and local conversation attention choices; 070 adds Inbox filter
state, mail stars and the starred, sent and draft indexes; 069 re-indexes a
renamed WhatsApp chat; 068 adds covering native mail-thread history indexes for Inbox grouping;
067 adds Contact attention overrides, the editable Favorites default, global
message rules and per-source exceptions without changing Standard membership;
066 adds the user's Contact profiles, shared identities, Groups and priority
defaults; 065 adds Slack broadcast facts and bounded reconciliation progress;
064 adds Slack catalog member identities and provenance; 063 adds native Chat
mute and preference metadata; 062 adds provider Chat navigation, local drafts/files, favorites, follows,
read jobs and history indexes without rewriting source or Ask records;
061 adds nullable marks of a Slack refusal, `failed_at`, `failure_code` and
`failure_count`, to `slack_conversations` and `slack_threads`, so a
conversation or thread Slack refuses waits out a backoff instead of failing
the check; 060 adds `ts` to the Slack thread index, so one thread reads in reply order,
and nullable marks of a Slack check's own progress: `profiles_due_at`,
`walked_oldest`, `walked_newest` and `import_since` on a conversation and
`threads_failed_at` on a workspace; 059 adds what Ask's attention filters read from indexes: a partial index of
Slack messages that mention the user, Gmail's UNREAD and Inbox state copied
onto the message row by triggers, per-account time-ordered unread indexes for
Gmail and Apple Mail replacing 056's, and `rag_documents.reply_thread_key`,
filled by a Slack-only replay; 058 re-reads Slack's search documents once, Slack accounts only; 057 adds
the Slack thread catch-up marks; 056 adds partial indexes of unread rows (Gmail's UNREAD label, Apple
Mail's clear read flag, the user's unread choices) for Inbox's Unread filter;
055 adds the `slack` source kind and its tables, and rebuilds
`contact_source_cards` and `contact_card_identifiers` with foreign keys off so
a Slack profile can be a card; 054 adds `rag_documents.thread_key` and `thread_name`, each record's mail
thread or chat, and replays the search index once to fill them without
re-chunking or re-embedding; 053 adds `record_read_state`, the Inbox read
state Brief keeps for itself and never writes to a provider). The
runner applies every version not recorded in `schema_migrations` (set
membership, not a maximum), each in its own immediate transaction. A migration
that rebuilds a parent table sets `foreignKeysOff: true`, and the runner fails
it on any foreign-key violation it introduced. Guards, all in `open()` /
`applyMigrations`, so main and both workers get them:

- **Stamp check.** Each SQL file inserts its own `schema_migrations` row; if it
  did not, the runner throws `MigrationNotRecordedError` and the transaction
  rolls back.
- **Duplicate check.** `MIGRATIONS` is checked at module load for unique
  versions and names (`DuplicateMigrationError`).
- **Newer profile refused before any write.** `open()` reads the profile's
  version through a separate read-only connection; above
  `LATEST_SCHEMA_VERSION` it throws `ProfileTooNewError` and never opens the
  writable connection.
- **Precheck.** A migration can carry `precheck(db)`, run for every pending
  migration before any applies, and again inside its transaction. 035's
  (`legacyDropPrecheck`, [`src/db/legacyDrop.ts`](../src/db/legacyDrop.ts))
  throws `LegacyProfileNotCleanedError` when a legacy table still holds rows and
  the legacy cleanup never completed, leaving the profile unchanged.

**Migration 035** ([`035_drop_legacy.sql`](../src/db/migrations/035_drop_legacy.sql))
dropped `content`, `content_contacts`, `content_topics`, `topics`, `groups`,
`group_contacts`, `briefs`, `brief_jobs`, `contact_identifiers`,
`gmail_disconnect_pending`, `source_legacy_cleanup` and `legacy_cleanup_state`,
and deleted Contacts nothing current refers to. The `*_cutover_state` tables
stay: they hold live per-account import coverage. There is no down migration;
builds from before 035 must not open a migrated profile. Preflight evidence:
`validation/refactor-035-preflight.md`.

**Migration 037** adds `source_retention_operations`, the main process's local
release/recovery journal. It stores no credentials or content. Legacy pending
deletions are adopted at startup; historical keep failures cannot be inferred.
No precheck or foreign-key suspension is needed. Older guarded builds refuse
an upgraded profile; there is no down migration.

**Migrations 038 and 039** added, then dropped, the parked Hindsight memory
tables (history).

**Migration 040** ([`040_contact_own_addresses.sql`](../src/db/migrations/040_contact_own_addresses.sql),
add-multiple-google-accounts) adds `contact_own_addresses`: the user's own
Google addresses the Contact projection last applied
([`src/db/contacts/ownAddresses.ts`](../src/db/contacts/ownAddresses.ts)). Each Contact pass
compares it with the current set and requeues the records that mention a
changed address. A new table only: no precheck, foreign keys stay on. It
starts empty, so an upgraded profile's first pass takes the user's own address
out of Contacts. Older guarded builds refuse the profile.

**Migrations 042 and 043** (read-contacts-through-identities) add
`contact_identities.search_key`, the people resolver's folded words, filled
by the Contact pass on an upgraded profile, and drop
`source_participant_contacts` and `contact_identifier_reconcile`, the
card-match table and its queue that no reader uses. Derived data only: no
precheck, foreign keys stay on, and no source record, card, decision,
redirect, chat or index row changes. Older guarded builds refuse the profile.

**Migration 036** ([`036_projection_repair_cursor.sql`](../src/db/migrations/036_projection_repair_cursor.sql))
renamed `source_projection_targets.after_id` to `repair_after_id`. Both
projection targets (Contacts and the rag index) enumerate per account through
their own progress tables, so the column's only user is the rag coverage
repair's wrapping cursor. Derived state only.

## Storage maintenance

Brief returns database space to the disk by itself
(reclaim-profile-storage). [`src/db/profileStorage.ts`](../src/db/profileStorage.ts)
owns the facts, the thresholds and the operations;
[`src/main/storage/storageMaintenance.ts`](../src/main/storage/storageMaintenance.ts) is main's
side; the work runs in the backfill worker (`maintain-storage`).

```
launch ─ openDb ─ compactAtBoot ─┬─ incremental file ──────────────▶ continue
                                 ├─ under 256 MB, or disk too full ─▶ continue
                                 └─ updating window ─ worker: prune receipts,
                                    VACUUM into incremental mode ───▶ continue
main window open ─ StorageRoutine: +60 s, after a data deletion, every 24 h
                   worker: prune receipts, incremental_vacuum in 8 MB steps
                   until 32 MB or less is free
```

- It is not a migration and changes no schema version: the reclaim mode is a
  property of the file, and `VACUUM` cannot run inside the migration runner's
  transaction. A new profile is created in incremental mode by `open()`.
- The launch compaction runs before the reader, retrieval and Contact
  projection start, because the rewrite needs every other connection idle. It
  needs free disk of twice the compacted size and is skipped otherwise.
- The updating window is the renderer's static `#/updating` page with no
  preload, so it can make no IPC request.
- A skip or a failure is one `[storage]` log line and never keeps Brief from
  opening. Quitting during the rewrite leaves the profile as it was. A failed
  launch compaction is remembered in `storage-maintenance.json` and not tried
  again for a week (`COMPACT_RETRY_MS`); a rewrite still running after 30
  minutes (`COMPACT_DEADLINE_MS`) is abandoned, the worker killed, and Brief
  opens anyway.
- Receipts of a superseded sync operation are also deleted where an operation
  begins (`beginSourceOperation`), so they no longer accumulate.
- Evidence: the rehearsal on a copy of the real profile.

## Load-bearing UI decisions

- **Paged lists.** Content, grouped Inbox conversations, People and the Apple
  and Google card tabs show one page of at most 50 rows with Previous/Next
  and "Page N of M" (`components/PageControls.tsx`, paged-list-views), paging with cursors
  ([`src/db/_cursor.ts`](../src/db/_cursor.ts)), never offsets. Back restores
  the page per history entry; a later page keeps its rows when sources change
  until the user refreshes. Contact and Inbox conversation histories load in
  bounded 50-record windows and use `react-virtuoso`; so do other lists that
  can pass 50 rows (the lower Chat/Brief rail).
- **One shell, existing data.** `AppShell` owns the sidebar, compact navigation
  Sheet and top-bar Search. Priorities, Inbox, People and Content share the upper
  rail; the Brief/Chat mode chooses imported source conversations or
  app-wide saved Ask in the scrolling lower rail. Settings and Debug stay
  below it. A launch opens the last saved location and mode (REV-23: main's
  `src/main/launchLocation.ts`, checked by the reader's `launchLocation`),
  else Priorities with Brief, while saved Chat scope hydrates.
  The Brief brand opens Priorities; Topics remain absent. The
  full Search field shares the top-bar input's font and surface treatment.
  `ContentBrowserPage` uses `useInspectedList` for its source/account pages;
  Inbox still uses that hook for source/account summaries and coverage.
  `InboxPage` uses `useInboxConversationPages` for account-scoped
  native conversation groups, opening on All sources; `inboxConversations.ts`
  filters through the unchanged membership/attention predicates before grouping
  and cursor limits. Gmail `INBOX` labels (excluding drafts), Apple Mail's exact
  Inbox mailbox, Outlook's held Inbox folder, incoming chat direction and Slack's DM, star, mention, VIP
  and followed-thread rules (D118) still decide Standard membership.
  `inboxAccountCounts` provides message counts, including zero.
  The Unread view (`/inbox/unread`, every source choice) and its count read `UNREAD_SQL`
  ([`src/db/inbox/recordReadState.ts`](../src/db/inbox/recordReadState.ts)), the same rule
  that draws a row unread, from indexes before cursor limits.
  Content's unrestricted read remains separate. `InboxConversationReader` keeps
  an exact qualifying target while bounded mail/chat context may include sent
  or filed messages; its group-checked detail read never broadens legacy direct
  links. Inbox detail checks membership before and after local-file verification,
  showing a Content link when a record was sent or moved out. Apple Mail's
  retained verification updates mailbox
  moves under the same record ID and keeps verified body and file state while
  the moved source is partial or confirms the same MIME parts.
  Inbox puts its check status in its own toolbar (`inbox/CheckStatus.tsx`),
  and the sidebar shows the unread total from the same count read, with no
  source-summary read (`lib/useInboxFilterCounts.ts`). Full-page Content and
  expanded Inbox email share `useInspectedContent` and `InspectedContentReader`;
  source-specific detail components still render each payload. `AskPage` uses
  `useAskSession` for one
  existing saved-chat lifecycle in one layout, and `SavedSourcesRail` pages the displayed branch's frozen copies
  without reading live sources. A draft from Inbox or a Contact only prefills
  Ask; a model request starts on explicit Send.
  Gmail, Apple Mail, iMessage, WhatsApp and Slack detail readers show To/Cc/Bcc as
  comma-separated receiver rows clamped to two lines with an expansion button
  only on overflow. The full Content title sticks against the top Search bar;
  the embedded Inbox title sticks below its reader toolbar.
- **One Markdown reading pipeline.** Renderer-owned
  `components/markdown/MarkdownViewer.tsx` uses the existing React Markdown
  renderer plus GFM for Content, Inbox, frozen saved sources and accumulated
  streaming/replayed Ask answers. Its local parser also extracts readable rail
  previews. Body availability and provenance remain owned by the surrounding
  per-source/frozen reader. HTML and images are omitted; only explicit HTTPS
  link buttons reach existing external-URL IPC. Local Markdown routes are inert.
  The citation AST adapter protects IDs with private per-document markers and
  reuses `shared/web/citations.ts`: authorized prose chips and Sources share
  first-appearance order, while code/link tokens stay literal. No second session
  controller, provider call, persistence rewrite or source read is introduced.
  Code and tables scroll within their keyboard-focusable regions; prose wraps.
  See Markdown acceptance.
- **Frontend capability boundary.** A design area with no current backend is
  not drawn (polish-manuscript-red-screens; docs/DESIGN.md "Unbuilt
  features"): no placeholder region, "not in Brief yet" line or session-only
  draft. The presentation does not add IPC, provider writes beyond explicit email compose, Topic/Group entities,
  automatic Briefs, task scheduling, file extraction or file versioning. See
  [the page capability inventory](designs/brief-page-capabilities.md) and
  implementation evidence.
- **Per-source detail views** (above), and one owner per shared rule:
  [`markdown.ts`](../src/shared/node/markdown.ts) (HTML to Markdown, stored),
  [`linkTrim.ts`](../src/shared/node/linkTrim.ts) (read-out trimming),
  [`phone.ts`](../src/shared/node/phone.ts), [`time.ts`](../src/shared/node/time.ts),
  [`_cursor.ts`](../src/db/_cursor.ts).

## Distribution (not built)

`electron-builder.yml` configures a hardened-runtime mac build with the
privacy usage descriptions, but there is no release workflow, signing or
notarization step, so nothing produces a downloadable build; `electron-updater`
is added with the release pipeline that needs it. Development runs the shared
dev bundle at
`~/Library/Application Support/Brief-Dev/Brief-Dev.app`, launched through
`/usr/bin/open` (see [`BUILD.md`](BUILD.md) and AGENTS.md, "Always preserve").

## What lives where

```
src/
├── main/                     # Electron main and utilityProcess orchestration
│   ├── index.ts              # composition root: boot, lifecycle, main's mutable state
│   ├── devBoot.ts            # first import: --brief-env argv, dev log, TCC check, .env
│   ├── window.ts             # the BrowserWindow and the renderer document IPC trusts
│   ├── ipc/compose.ts        # the forwards and every ipc/<domain>.ts handler into the full Handlers type
│   ├── sourceBackfill.ts     # the backfill worker client and the one backfill entry point
│   ├── sourceControl.ts      # status rows, Connect/Cancel, keep/delete Disconnect glue
│   ├── ipc/registry.ts       # registers every declared request: sender check, zod validation
│   ├── ipc/forward.ts        # the handler of each request the contract declares `read:` (a pure reader forward)
│   ├── ipc/events.ts         # the one typed main -> window sender
│   ├── ipc/<domain>.ts       # contacts, content, sources, search, priorities, embeddings,
│   │                         #   settings, fda, debug (incl. the search preview), ask, chats,
│   │                         #   browserSession, emailCompose;
│   │                         #   each returns its handlers `satisfies DomainHandlers` and
│   │                         #   derives its request union from them
│   ├── workers/              # utility-client, readerQueue, the four *-worker.ts entries,
│   │                         #   their clients/protocols and Chat worker jobs
│   ├── media/                # media conversion, grants, protocol and PDF viewer
│   ├── storage/              # source file stores, naming, safety and maintenance
│   ├── browser-session/      # the Brief-owned Chrome: runtime, sign-in, leases, account states, upgrade
│   ├── google/               # Drive online operations (search, preview, file read)
│   ├── sources/              # per-source orchestration modules
│   ├── priorities/           # the priority matcher, its runtime and the consent rule
│   ├── *SourceDriver.ts      # one driver per source (runs in the backfill worker)
│   ├── sourceSync{Scheduler,Coordinator,Runtime,Cadence,Errors}.ts
│   ├── sourceRetention.ts    # keep/delete Disconnect for the shared-path sources
│   ├── emailComposeRuntime.ts, emailComposeApp.ts, emailComposeBindings.ts # email drafts and sends
│   ├── localEmbedding.ts, modelAcquisition.ts, sourceEmbeddingController.ts
│   ├── prefs-store.ts        # preferences.json (PREFS_VERSION)
│   ├── legacyFiles.ts        # boot deletion of retired files
│   ├── bootConnectors.ts, bootFailure.ts, quitSequence.ts, fda.ts, externalUrls.ts, dotenv.ts
├── db/                       # pure SQL over a Db, grouped by noun
│   ├── index.ts              # open(), MIGRATIONS, guards, getStats
│   ├── migrations/           # 001–073
│   ├── profileStorage.ts     # database size facts, reclaim thresholds and operations
│   ├── source/               # shared repository, records, projection, retrieval, inspection,
│   │                         #   retention, calendar, files and sync facts
│   ├── gmail/ imessage/ apple/ google/ whatsapp/ obsidian/ slack/ # per-source repositories
│   │   microsoft/ outlook-mail/
│   ├── contacts/ inbox/ chat/ ask/ # domain reads, state and saved Ask chats
│   ├── rag/                  # the sqlite-rag-mcp port
│   ├── search.ts, recordListing.ts, recordCounts.ts, recordBounds.ts # cross-source reads
│   ├── readerReads.ts        # ReaderReads, ReadPriority and the page()/count() tags
│   └── contentReads.ts       # shared reader reads
├── source/                   # the shared source contract, imported by connectors and db
│   ├── contract.ts           # envelopes and validatePayload, re-exporting the rest
│   ├── kinds.ts, checks.ts   # SOURCE_KINDS; the checks every validator shares
│   ├── payloads/             # <kind>.ts: one payload type and validator per kind (PAYLOAD_VALIDATORS)
│   └── fingerprint.ts, accountKeys.ts, checkpoints.ts
├── connectors/               # acquisition, plus each source's browser/ client and writers; types.ts is the contract
│   └── gmail/ apple-mail/ imessage/ apple-notes/ apple-calendar/ google-calendar/
│       apple-contacts/ google-contacts/ google-drive/ whatsapp/ obsidian/ slack/
│       outlook-mail/
├── index/                    # sourceIngestion, classify-context
├── mcp/                      # server.ts, inProcess.ts, sources.ts, tools/
├── ask/                      # runner.ts, prompt.ts, backends/
├── llm/                      # askRoute.ts, llmapiLimiter.ts, ollamaModels.ts, providers/{anthropic,ollama,openai,openrouter,llmapi,types}.ts
├── shared/web/               # renderer-safe: types, askBackends, askPrompt, citations, sourceInspection, …
│   └── ipc/                  # the declaration: channels.ts (preload, no zod) + contract.ts (args, result, `read:`)
├── shared/node/              # Node-only: markdown, linkTrim, phone, time, identifiers, escapeSearch, …
├── preload/                  # contextBridge → window.brief
└── renderer/src/             # React: pages/, components/, lib/
```

Renderer routes (`src/renderer/src/App.tsx`): Priorities (`/`, also the catch-all), `/inbox` (grouped
source/account conversation reader), `/search` (local Search plus online Drive results), `/ask` and `/ask/:chatId`
(saved Ask chats, including their topic/files presentations),
`/ask/:chatId/sources/:itemId` (frozen saved source copy), `/contacts` and
`/contact/:id`, `/inbox/compose` and `/inbox/compose?draft=<recordId>` (Gmail
New message and Edit draft in the Inbox reader pane), `/attention-rules`, `/apple-contacts`, `/google-contacts`, `/content` and
`/content/:id` (live Content), `/settings`, `/__debug`.

The five Manuscript presentations use those existing routes: Priorities (`/`),
Inbox (`/inbox`), People List (`/contacts`), People Details (`/contact/:id`)
and Person + Topic (`/ask` or `/ask/:chatId` in topic view). The shared shell,
Inbox (All sources or one source), paged People list, current-record reader and
branch-frozen Ask source rail are renderer owners. Inbox alone adds backend
surface: grouped list/count/target/history reads, `inboxAccountCounts` and guarded
`inspectInboxContext`/`inspectInboxContent` reads, plus `setRecordRead` with its
`record_read_state` table (Brief-only read state). No page adds a source or
automatic model request; explicit email compose is described above.
Person + Files is deferred. See the [capability inventory](designs/brief-page-capabilities.md)
and P7 comparison.

## Experiments that did not change production

The Nextcloud Mail datastore was evaluated and not adopted: see
the comparison and
[validation commands](../validation/nextcloud-mail/README.md). The harness lives
under `src/validation/mail-backends/`.

## Provider Chat and Brief navigation

Option C uses the existing source repositories for Slack, WhatsApp and
iMessage histories, catch-up and native discussions through the readonly
reader process. Durable local navigation, drafts/recipients/files, favorites,
following and invocation read snapshots are independent of source_records,
retrieval and saved Ask. Main validates IDs and owns native choosers; the
existing backfill process owns streamed private copies, durable cleanup and
cooperative marking. Source histories join Contact histories as an explicit
continuous virtualized paging exception; responses remain bounded to 50.

The scope-only `chatRecentDirects` IPC runs `listRecentChatDirects` in ReaderPort.
It ranks the latest held live direct/group message with indexed native-history
seeks, exact Slack microseconds and deterministic identity ties, then hydrates
at most 15 results. `chatConversations` optionally filters kinds and binds them
to its alphabetical page cursor; the rail requests channels/private separately.
Slack counterpart/member names are account-scoped local Chat labels; generated
mpdm-/mdmm- slugs use held native members excluding self. These reads change no
shared record, Contact lookup, retrieval or Ask evidence.

ChatStateProvider caches scoped rail lists across Brief/Chat switches and
compact navigation. Relevant committed message, catalog, Contact and local
state changes invalidate them. Native Slack stars join local favorites; acquired
Slack and WhatsApp mutes affect the rail indicator without hiding unread counts.
Threads (now Inbox › Threads, `/inbox/threads`, scoped by the Inbox source
choice; consolidate-inbox-filters removed Chat's Unread, Threads and Drafts &
Sent pages, see [docs/inbox.md](inbox.md)) reads one relevant feed from held Slack mention/broadcast/reply evidence
and locally followed iMessage discussions. The reader counts eligible roots
without message details, pages at most 20 roots and fetches visible original and
latest replies separately; expanding a middle interval reads at most 50 replies
per request. The shared message toolbar prepares Reply, sets one record locally
unread or opens its Content record without a provider write. See the
navigation and
Threads acceptance evidence.

Brief is the saved Ask rail, app-wide even when Chat selects one account.
Main Search and connected Drive behavior are unchanged. Slack's explicit composer sends text to existing conversations/threads through the account's Slack page; the existing backfill process serializes full workspace operations and cooperatively yields reads. WhatsApp's explicit composer sends approved text, verified quote/mention targets, staged native media/documents and approved new-number/group actions through its pinned linked-device helper. Main checks current account/store and preparation facts before one durable dispatch; the worker checks the accepted snapshot again. Exact native confirmation alone publishes an ordinary WhatsApp record. Uncertain operations do not retry automatically, and Keep preserves verified receipts before helper-store removal. Private preparation and attempts stay outside evidence. Slack rooms/uploads and other-source sends remain deferred. See Slack sending acceptance, WhatsApp sending acceptance and
[Chat Option C](designs/chat-option-c.md) for identities, worker/IPC ownership,
local lifecycle and the acceptance record.


## Grouped Inbox conversations

The renderer's grouped Inbox is separate from per-record Content/Search/Ask/MCP inspection. Native account-scoped group selection lives in `src/db/inbox/inboxConversations.ts`, email header windows in `inboxEmailThreads.ts` and native chat windows/reply counts in `inboxChatHistory.ts`. `src/shared/web/inboxConversations.ts` and `ipc/inboxSchema.ts` own the contract. Main validates requests and metadata generations; corpus SQL runs through named readonly ReaderPort operations. `inspectInboxContext` adds group/target checks around existing focused detail/file verification. It never authorizes a legacy ineligible direct link.

Qualifying predicates remain in the existing membership/attention/read-state owners and run before grouping/limits. Header hydration is bounded to the returned page. Representatives and exact qualifying targets are separate; generation-bound group cursors restart on relevant committed changes, including equal-total changes. Mail history uses migration 068 thread indexes; shared Chat history accepts explicit Inbox exclusion policies while retaining its defaults. Replies keep exact Slack timestamps and iMessage GUID ancestry; WhatsApp quotes remain quotes. No new acquisition, provider write or persistent conversation store is introduced.

Every external grouped page contains at most 50 conversations; every history/revalidation contains at most 50 records. Continuous reader windows are renderer-local exceptions to page replacement, virtualized and cached in four transient sessions; they are revalidated before Back restoration and purged on account removal. Automatic read/media behavior belongs to the Inbox's selected visible target, with explicit unread fencing and inactive surrounding context. Email collapsed headers fetch no body/file detail. See [acceptance record](designs/inbox-conversations.md).

## Inbox attention policy

Migration 067 stores nullable Contact overrides, an editable Favorites default,
six global message rules and supported source exceptions. `contactGroups.ts`
owns sender inheritance; `inboxAttention.ts` owns rule writes, held source facts,
candidate SQL, bucket counts and reasons. No read adds a connector, an
acquisition or a model call: the priority path reads only stored answers
(add-inbox-priorities D6). Standard membership and badges stay in `inboxMembership.ts`.
Prioritized expands Standard only with held live incoming non-system Slack
messages qualifying through sender Always or a known matching message Always,
then applies the sender/message Never veto. A featured message waits by an
Always setting with no later reply, or, while matching is on, by a stored match
with an active priority, which a reply does not end; a Done mark hides a
message that would wait from every section, and every other featured message
is in For your information ([Inbox](inbox.md)). By priority adds no wait of its
own. While groups are in use, Needs your attention orders by priority group
first (`group_position`), and its cursor carries the group rank. Shared
identities take the strongest holder without selecting an arbitrary person.

ReaderPort performs consistent corpus reads; main validates atomic preferences
and publishes committed changes. Counts and bucket pages
(`listInboxConversations`, `listInboxSource`, `listInboxFeed`,
`inboxAttentionCounts`) are each read in one snapshot and return the
generation that snapshot describes (refactoring-roadmap-2026-10 D4: the
attention generation for Prioritized, the visible accounts' committed
generations for Standard pages); a check committing meanwhile no longer rejects
them. A conversation's target, history and context reads carry no generation,
so main still fences those. For whole accounts the sender's setting is resolved
once per Contact (D3: one walk per account from its index, one level per
distinct Contact, record-id lists bound as JSON parameters). The walk is kept
per account until the policy revision or that account's attention revision
moves (migration 067's triggers), so a Slack check re-walks Slack only; the
Contact levels are redone after any commit. The per-record rule remains for
bounded reads and decorations. Independent 50-row bucket pages filter before
limits; scope and committed policy/account generations bind cursors and
invalidate equal-total changes. Unrelated navigation or file-progress hints do
not invalidate the corpus generation. The renderer preserves the source choice and
the All or Unread view, uses existing record readers/read controls, and shows unknown
counts, missing evidence, loading, errors and last-successful data honestly. It
keeps the last generation and refreshes on a change event or a newer one; a
first page overtaken by a newer count is read once more, and a cursor page never
reuses a cursor from an older generation. Manual Refresh restarts from the first
page. First launch uses stored policy defaults; opening Rules does not acquire
anything.

Direct/Group uses native chat kinds or verified own mail To recipients, Cc
requires own Cc without own To, mail broadcasts require List-Id. Slack self
mentions and revision/input/policy-bound native broadcast masks are reused.
Replies require held earlier outgoing mail/Slack thread participation;
iMessage/WhatsApp quotes are not classified as Replies. Source exceptions
replace the same global type for every account of that source. Unsupported
combinations are explained rather than fabricated.

Ask gets current canonical preference metadata through its existing tool
results/context; its inbox/unread filters remain Standard, not Prioritized.
Unfiltered records, routing and frozen evidence are unchanged.
