# Engineering and domain rules

Current detailed rules referenced by [AGENTS.md](../../AGENTS.md). Read only the section relevant to the task. AGENTS.md owns workflow and verification scheduling; this reference preserves domain/operational constraints. Root-relative code paths in backticks are repository paths.

For source or domain work, also read the matching docs/sources or domain document linked in its section. These retained constraints supplement those owners.

## What this is

Brief is a local-first Mac desktop app (Electron + TypeScript) that gives knowledge workers a unified relationship-intelligence layer over their email, messages, meetings, notes and contacts. See docs/PRODUCT.md for the wedge.

Five processes share one database in WAL mode:
- **main** (`src/main/index.ts`): IPC, OAuth and `safeStorage`, permission prompts, the sync scheduler, Ask and the in-process MCP server, Contact decisions (the decision row only), the user's other Contact edits with their
  clustering pass (create, reset, delete, attach, detach and `setIdentityHolders`; hide only writes the profile; a Detach of an identity Brief grouped by its own rules records a split and runs its pass here, `splitContactIdentity`), the Disconnect stages, and shared email compose (private drafts, Undo and Gmail/Apple Mail/Outlook writer adapters).
- **the backfill utilityProcess** (`src/main/workers/backfill-worker.ts`): every source driver, record deletion (`delete-source-data`), the pages of an accepted Delete from Brief (`purge-source-records`), the bounded upgrade of existing records and Ask evidence to retained versions (`backfill-source-versions`, 50 items a page, started detached after boot), Contact projection, the clustering pass a Contact decision owes (`contact-cluster`, ahead of queued
  pages; refactoring-roadmap-2026-10 D8), and named Chat draft-file and local read-job operations.
- **the retrieval utilityProcess** (`src/main/workers/retrieval-worker.ts`): the rag index, embeddings and sqlite-vec.
- **two reader utilityProcesses** (`src/main/workers/reader-worker.ts`, isolate-app-foreground-reads): foreground and background instances answer the window's Content, Contacts, Inbox, provider Chat and saved Ask reads (`READS` in `src/main/workers/reader-protocol.ts`: coverage summaries, Content pages/details, People
  pages, Contact history, the Priorities view, Inbox conversations, Starred, Drafts, Sent, filter counts and the Unread snapshot, Chat catalogs, histories and local preparation reads) and Ask's scope reads (`count_records`, `list_threads`; broaden-ask-tools) over a read-only connection (`openReadOnly`), forked on the
  first such read in each lane. Each independent `ReaderClient` sends its worker one read at a time (`src/main/workers/readerQueue.ts`): identical queued reads in that lane share one answer, `page` reads go before `count` reads (`READ_PRIORITY`; a count waiting 2 s goes among the
  pages), a read past its own 30 s deadline fails alone, and the worker is ended only when the read it is answering gets no reply within 30 s (a worker exit also fails the reads queued behind it). Coverage summaries re-read on
  change events with a 30 s fallback (5 s while an importing account's records move, and 3 reads after), never a 2 s poll (`useInspectedList`). A writer of records or retention state must announce; file batches
  (`specChangesRecords`) and a check that commits no record do not, so attachment counts and the last check follow the fallback (TODOS P3). On the reader, `listInboxConversations` and
  `inboxAccountCounts` answer an unchanged repeat from `readMemo` (`src/db/readMemo.ts`, memoize-unchanged-inbox-reads): the list keys on the request plus its generation (which includes the chat-unread boundary), the
  counts on their filter plus `chatUnreadBoundaries` (each Messages/WhatsApp account's stored unread start, `chat_unread_starts`; no clock). Only read-only connections inside a transaction memoize (`listInboxConversations` opens its own); a commit by any other connection, scheduled checks included, clears it. Main's JavaScript thread also runs the window, so a slow synchronous read there freezes
  Brief; decisions, file actions and every write stay in main. Small user-facing writes (Chat and Inbox navigation, favorites, Brief stars, follows, drafts, read state, a Contact decision's row) go through `writeWithoutHolding` (`src/db/writeRetry.ts`):
  an IMMEDIATE transaction under a 50 ms busy timeout, yielding to the event loop between tries for up to 5 s, so the backfill worker's write lock never freezes the window. Settings' status facts are the retrieval worker's instead
  (see "Settings database facts also belong to retrieval").

## Foreground reading

All app database display reads use the shared readonly reader catalog. `ReaderLanes` owns exactly two lazy, independently supervised clients of the same worker entry: foreground for initial/dependent reads, first-result retries and explicit paging, expansion, Refresh, Retry and Back; background for warm refills, timers and event/resume revalidation after usable data is held. Each lane retains page/count fairness, two-second count aging and thirty-second deadlines; identical requests never share across lanes, and failure or shutdown of one cannot settle the other's requests. Main stops both before closing the profile.

Every IPC request declares `execution`: `reader`, `specialized-read`, `main-state-read` or `effect`. Ordinary bridge calls default to foreground; `backgroundReads` exposes only reads. Main checks sender, strict read envelope and original arguments before entering request-scoped `AsyncLocalStorage`; reader calls after awaits retain their lane. Model-driven Ask scope reads explicitly capture background. Main retains authorization/generation fences, file verification, media grants, overlays and writes, including atomic mutation readbacks. Search/Settings retrieval and media conversion retain their specialized owners. Preferences, credentials and runtime status retain main ownership. No display SQL belongs on main under a state exception. This supersedes only the one-process assumption in `dec-one-reader-prioritised`; see acceptance.

## Inbox

[Inbox detail](../inbox.md) holds grouping, readers, check status, views, the source choice, stars, Drafts & Sent and Mark all read; counts stay per message, pages stay bounded at 50, and surrounding context never
marks read. Six views at their own addresses (`/inbox`, `/inbox/{unread,threads,starred,drafts,sent}`; the sidebar's Inbox accordion opens them, and the toolbar has no All / Unread tabs) share one source choice: All
sources, Email only, Messaging only or one source/account, saved in `inbox_navigation_state` (migration 070), in addresses as `only=email|messaging` or `source`/`account` (`group=` stays the selected conversation); an
address naming a choice wins and is saved. One reader read, `inboxFilterCounts`, gives per-account counts that the renderer sums per choice, filter and menu option (`lib/useInboxFilterCounts.ts`); a read choice drops
Unread at once. Stars: a source star is read-only; a chat's Brief star IS its Chat favorite, mail's is `inbox_mail_stars`; nothing is written to a source. Mark all read fixes its record set in main at invocation (a changed
snapshot fails with `inbox-changed-retry`, never restarts). Inbox pages request 25 (`INBOX_PAGE_SIZE`, `CHAT_WINDOW_SIZE` for chat windows); page 1 of Inbox and Inbox Unread for the saved choice opens from warm pages
(`lib/warmPages.ts`; no Chat page is warmed); choosing a row marks it read at once (a chat, its whole conversation), and an opening without a choice marks on display.

## Core architectural rules (DO NOT VIOLATE)

1. **Local-first by default.** Source records are stored on the device. Ask sends a question and supporting records to the cloud backend the user chose in Settings. Connected Google Drive Search also sends typed queries to Google
   after a 300 ms pause, and Drive previews are fetched on demand without persistent file copies. When the user asks Ask about a Drive file's contents, Ask's `get_record` `read_files` downloads that file's current text from Google (read-only) and keeps it as the file's source version until the file changes or the user deletes it from Brief. Outlook Mail adds `graph.microsoft.com` and `login.microsoftonline.com` for reads, sign-in and explicit compose writes.
   Explicit Slack Send submits saved text and selected person mentions to Slack as the signed-in user. Explicit WhatsApp Send submits saved text, selected verified mentions and approved files or group creation through the linked device. Explicit Messages Send submits saved text and approved files through the pinned imsg public AppleScript transport to existing chats or an approved direct recipient, with an explicit iMessage or SMS/MMS service. Shared email compose privately saves Markdown and writes eligible drafts/sends through Gmail gog, Apple Mail Automation or Outlook Graph after account-specific permission. A Gmail message star the user sets, unsets or retries adds or removes that message's STARRED label after shared Google account consent (`gmail.modify`); an Outlook one sets or clears the message's flag (`Mail.ReadWrite`). See docs/ARCHITECTURE.md and docs/validation/email-compose.md.
2. **The `Connector` interface in `src/connectors/types.ts` is the universal acquisition contract.** Every source implements it; each source stores a versioned, source-specific payload through its own repository
   (`src/db/source/sourceRepository.ts`, `RETRIEVAL_REPOSITORIES` in `src/db/source/sourceRetrieval.ts`). See docs/CONNECTORS.md and [the source contract](../designs/new-model-source-contract.md).
3. **No seed or demo mode.** Connectors are exercised through per-source dev FIXTURES: `BRIEF_GMAIL_FIXTURE`, `BRIEF_IMESSAGE_FIXTURE`, `BRIEF_APPLE_MAIL_FIXTURE`, `BRIEF_APPLE_NOTES_FIXTURE`, `BRIEF_CONTACTS_FIXTURE`,
   `BRIEF_WHATSAPP_FIXTURE`, `BRIEF_OBSIDIAN_FIXTURE`, `BRIEF_SLACK_FIXTURE`, `BRIEF_OUTLOOK_MAIL_FIXTURE`. Google Calendar, Google Contacts and Apple Calendar have none, by user decision: their flow evidence is a real-account or real-store spec, and
   `no-fixture.test.ts` in each connector keeps test doubles out of production. If e2e needs a richer corpus, add a TEST-ONLY fixture corpus (TODOS.md), never a product-facing toggle.
4. **Briefs are retired** (refactor-reliability-foundation). There is no Brief worker, no Brief read, no `briefs`/`brief_jobs` table (migration 035) and no generated Brief UI. Option C’s Brief navigation label reopens existing
   app-wide Ask sessions; it creates no summary-card worker or storage. Topics are gone the same way; Groups returned with their own spec (add-contact-management, see "Contacts"). Don't reintroduce a dormant switch for a retired
   feature; history is in docs/history/claude-md-2026-09.md.
5. **Contexts are stored and reported; nothing routes on them.** Records carry a tri-state `personal | work | ambiguous` context (`ContentContext`, `src/shared/web/context.ts`), and MCP results report it. Mail sources classify by
   counterpart domain (`src/index/classify-context.ts`: all-consumer → `personal`, all declared-work → `work`, else `ambiguous`; `BRIEF_WORK_DOMAINS` is the only user input). Ask sends every context to the backend the user chose
   (`src/llm/askRoute.ts`, `resolveAskRoute`) and to no other (REV-24, complete-uat-ws06-ask-sessions): a cloud choice without ITS key (`ANTHROPIC_API_KEY` for Claude, `LLMAPI_API_KEY` for LLM API) is refused in main before any
   chat row, context read or model request (`ask-key-missing-anthropic|llmapi`); the window shows the guidance from key presence (`getAskBackendReadiness`, booleans only). One key never stands in for the other, nothing falls back to
   Bonsai, and answers an earlier version downgraded keep their stored `'no-key'` label. There is no personal gate, no `ambiguous` lock (D42) and no env tier ceiling (`BRIEF_LLM_TIER` is retired, D67; `askRoute.test.ts` pins that a stale one caps nothing). Don't reintroduce any of them.
6. **On macOS, the dev-app bundle ALWAYS lives at `$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app`.** See [Dev bundle, launch and TCC](environment.md#dev-bundle-launch-and-tcc). **Do not "improve" this by relocating it.**

## Project conventions

- TypeScript strict mode + `noUncheckedIndexedAccess` + `exactOptionalPropertyTypes`. No `any` without inline justification. Optional callback props are typed `(() => void) | undefined`, not `?: () => void` (TS2375 on explicit
  `undefined`).
- Tests: Vitest for units (`src/**/*.test.ts`, `tests/*.test.ts`), Playwright `_electron` for E2E (`e2e/**/*.spec.ts`). Vitest excludes `e2e/`; do not remove that exclude or the Playwright `test` import collides and breaks
  collection.
- `better-sqlite3` (sync API). Migrations in `src/db/migrations/`, listed in `MIGRATIONS` in `src/db/index.ts` (rules under "Profile and migrations").
- DB queries live in noun-scoped modules under `src/db/` as pure functions taking a `Db`. No ORM, no query builder. `tests/architecture.test.ts`'s `no-sql-outside-db` rule fails a production file outside `src/db/` that calls
  `prepare`, `stmt`, `exec` or `pragma` with a query; the allowlist holds connector readers of OTHER applications' stores (Mail, Notes, the wacli and slacrawl helper stores: not the profile) and, TEMPORARILY, five MCP tool modules
  (refactoring-roadmap-2026-10 S6 10.2; TODOS.md). Hot ingestion paths use `stmt(db, sql)` (`src/db/statements.ts`): per-call `prepare` grew the worker to ~800 MB on 5,000 messages, because better-sqlite3 frees statements only on
  GC.
- Cursor pagination over offset for any list that can scroll past 100 rows; `MAX_LIMIT`, `encodeCursor`/`decodeCursor` and `MalformedCursorError` live only in `src/db/_cursor.ts`.
- **Import directions are enforced** by `tests/architecture.test.ts` (rules in `tests/architecture/rules.ts`): `src/source/` imports only `src/shared`; `db` never imports `main`, `src/index` or runtime connectors; connectors never
  import `db` or `main`; `src/index` never imports `main`; `mcp` never imports `ask`; `src/shared/web/` imports only itself; the renderer imports only `renderer`, `src/shared/web/` (the only shared code in `tsconfig.web.json`) and
  the preload types; production code imports no test doubles or fixtures except `src/main/devFixtures.ts`, the one owner of the Gmail, Apple Mail, Apple Notes, Contacts and Outlook Mail fixture switches and fakes and Slack's fake sign-in
  (`BRIEF_IMESSAGE_FIXTURE`, and `BRIEF_SLACK_FIXTURE` for the helper stub, only pick the stub binary and are read directly). Other code reaches it only through the port `src/main/devFixturePort.ts`, installed by the composition
  roots (main in a dev build only, and the backfill worker); nothing installed means no fixture. Node-only helpers live in `src/shared/node/`. The allowlist is empty; never add an edge to it.
- **IPC has one declaration** (`src/shared/web/ipc/contract.ts`): every request (channel, zod argument tuple, result type) and every event. The preload builds `window.brief` from it; `src/main/ipc/registry.ts` registers one
  handler per request, refusing a sender that is not the top frame of a Brief window showing Brief's renderer (origin and path, `#` route ignored) and arguments that do not match (`IpcArgumentError`, never logging values).
  `channels.ts` beside it is the preload's zod-free channel list (its keys are type-checked equal to the contract's); the two are the declaration. Handlers live in `src/main/ipc/<domain>.ts`, each returning its object `satisfies
  DomainHandlers`; a domain's request union is derived from it (`keyof ReturnType<typeof createContentIpc>`), never kept by hand. A request that only forwards to one reader read declares `read: '<read name>'` in the contract and
  has no domain handler: `src/main/ipc/forward.ts` builds it (`forward(name)`: database open, then `reader().read(name, ...args)`), and a type check names a forward whose read is missing or whose arguments or result do not fit. A
  read that needs main's state (an account fence, the region, main's clock, an overlay) stays a domain handler. `src/main/ipc/compose.ts` only merges the forwards and the domains into the full `Handlers` type and
  `src/main/index.ts` hands that to `registerAll`, so a missing or duplicate handler fails the typecheck (the merge, `src/shared/web/disjoint.ts`, names a duplicate) and refuses to boot. Reader reads are declared by their db
  domain: `inboxReads`, `priorityReads`, `chatReads`, `contentReads`, `contactReads` and `askScopeReads` (in their noun directories under `src/db/`, except `contentReads` at the root), each entry tagged `page(...)` or `count(...)` (`src/db/readerReads.ts`);
  `src/main/workers/reader-protocol.ts` composes `READS` from them and derives `READ_PRIORITY`. A new forwarded window read touches three places, the declaration pair, its db reads table and the hook that consumes it
  (`tests/ipcDeclaration.test.ts`). Events go only through `src/main/ipc/events.ts`. A stored file action carries its sha256 attachment ID, never a filename or path; main resolves its owned readable copy.
  `src/shared/web/ipc/contract.test.ts` checks the rest.
- React with hooks; react-virtuoso for any list > 50 items. Long record, Contact and card lists are paged instead (paged-list-views), except a Contact and native source conversation histories, which are virtualized conversations
  (Option C; D105, `docs/designs/contact-conversation.md`: oldest at the top, opened at the newest, "Load older" adds 50 above, Back restores the loaded pages). Paged: `lib/useCursorPages.ts` (`LIST_PAGE_SIZE` = 50, forward
  cursors, Previous re-reads, one flight per list) with `components/PageControls.tsx` ("Page N of M"), so no page renders more than 50 rows and none virtualizes. Never page by offset or jump to a page number; Back restores the
  page per history entry (`createPositionStore`, `useSavedPosition`), a sidebar visit (`state: { listVisit: true }`, `useListVisit`) starts on page 1, and a source change goes through `CursorPages.changed()` (page 1 re-reads, a
  later page turns `stale`). Only a Contact decision sends People back to page 1. Inbox lists request 25 (`INBOX_PAGE_SIZE`, `CHAT_WINDOW_SIZE`; Chat
  and Inbox history windows too) under the same server bound of 50, and open from a warm page 1 (`lib/warmPages.ts`, `useCursorPages`' `initial`) that refreshes quietly.
- Renderer styles use scoped design tokens, local Newsreader/Lato fonts, renderer-only Tailwind theme/utilities (no preflight), and owned Radix-backed controls under `src/renderer/src/components/ui/`. These do not change main,
  preload, IPC or source persistence.
- Source readers lead with the subject/channel/conversation/document/event/card/file title, with subordinate source/account/date. Inbox and Ask omit Previous/Next/Latest target controls and the header read toggle; U retains the selected-record toggle. Mail has independent context disclosure and exact-message unread. Chat messages retain Star (the functional exact-message star, message-stars), Reply (Reply in Messages for iMessage), blue Mark unread and Show more; each record keeps its own target within compact sender runs. Slack/iMessage discussions expand without automatic context reads/media grants; WhatsApp retains quotes. Blue filename buttons delegate existing verified PDF/Reveal/held-link owners, with unavailable PDF viewing requiring Open record when no matching media owner is mounted. See docs/validation/source-reader-designs.md for shipped acceptance and capability limits.
- **Type comes only from the six roles** in `styles/tokens.css` (`--brief-type-display|title|body|body-line|small|label|mono`, 40px, 20px, 15px and 10pt; docs/DESIGN.md, tighten-manuscript-design). Write `font:
  var(--brief-type-…)`, never a new size, weight, letter-spacing or the retired aliases (`--bg`, `--fg`, `--muted`, `--accent`, `--serif`, `--sans`, `--mono`). `tests/designTokens.test.ts` (css-tree over every renderer stylesheet,
  plus inline `fontSize`/`fontWeight`/`letterSpacing` and Tailwind text sizes in TSX) fails on anything else. Its allowlist is the roles' own values; widen it only by changing DESIGN.md first. Lists use one Record Row
  (`components/RecordRow.tsx`) and one date form (`lib/listDate.ts`); switches are `ui/segmented.tsx` or `ui/scope-tabs.tsx`. **A feature Brief lacks is absent** (polish-manuscript-red-screens, docs/DESIGN.md "Unbuilt features"):
  no placeholder control, region, "not in Brief yet" line or session-only draft; it returns with its own spec. The approved `redesign-source-readers` exception is limited to the hover-toolbar mail Reply and mail management items inside each message's More menu; the per-message star is functional (message-stars). Shared Gmail/Apple Mail/Outlook Reply, Reply all and Forward use actual account capability and grant checks. One Primary button per region.
- `BrowserWindow` uses `sandbox: false` because electron-vite emits an ESM preload (`index.mjs`); sandboxed preloads must be CJS or contextBridge silently fails (`window.brief` undefined). `contextIsolation: true` still enforces
  the boundary. See the comment in `src/main/window.ts` before changing this.
- Never `dangerouslySetInnerHTML` on source text, snippets or model output (`SearchResultsPanel.tsx`, `ask/AnswerMessage.tsx`, `content/ContentBody.tsx`).
- **One Markdown viewer** (`src/renderer/src/components/markdown/MarkdownViewer.tsx`): `react-markdown` + `remark-gfm` render live Content/Inbox, frozen Ask copies and accumulated Ask deltas. `markdown.ts` in that directory owns
  readable previews with the same grammar. Raw HTML/images stay disabled; prose links are explicit HTTPS buttons through `openExternal`, unsupported/local links are inert. Code and tables have keyboard-scrollable overflow, never
  body truncation. `markdown/citations.ts` protects IDs before parsing, then authorizes prose chips from the displayed branch's maps; it uses the sole `shared/web/citations.ts` grammar, leaves code/link tokens literal and derives
  Sources from exactly the rendered nodes. Copy retains original Markdown with the existing source-title substitution; persistence and the single `useAskSession` controller are unchanged. The grammar (GFM plus Obsidian
  `[[wikilinks]]` and `![[embeds]]`) comes from the one owner `src/shared/web/obsidianMarkdown.ts`: a wikilink renders as a label, an embed as a labelled reference that loads nothing, and only the live Content reader of an
  Obsidian note, handed its resolved links, turns one into a button opening the linked note's record.
- **Local reader media is a separate decoder surface**, beside inert Markdown, for Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp, Slack and Obsidian only (Obsidian reads the vault file in place; see "Obsidian"). The detail-only
  `useContentMedia.ts` requests an ID-scoped manifest through typed IPC; `MediaGallery.tsx` adapts exactly pinned MIT `yet-another-react-lightbox` 3.32.2 and its Inline/Video/Zoom/Fullscreen/Captions/Counter plugins. No custom
  carousel/player, autoplay, adjacent-slide preload, remote resource or body-authored media URL. Displayed source-conversation messages reuse the native detail grants; off-screen rows cannot acquire media. A record retained Deleted at source shows its held, verified copies only in its retained Content detail reader (grants bound to its lifecycle epoch and version; never saved copies, citations or the Ask thread pane); Delete from Brief revokes its grants, closes its PDF windows and removes its cache outputs. A separate
  thumbnail-purpose exception is a Contact's conversation (D106): `contactMediaPreviews` leases thumbnail-purpose grants for up to 20 rows in view, which never serve an original, prepare only stills of at most 320 px in a
  low-priority queue (`MediaPipeline` `thumbnail`), never acquire or fetch, and are released as rows leave. Selected HEIF/TIFF/SVG conversion runs in a lazy media utility worker; main supervises pinned FFmpeg, grants and the
  disposable account cache. Plyr supplies audio controls; complete PDF.js supplies a separate sandboxed local window with no Brief API. Notes/Calendar acquisition, CID placement, remote loading and extraction remain deferred. See
  `docs/designs/reader-media.md`.
- `src/shared/node/markdown.ts` is THE HTML→Markdown converter and its output must never carry live markup. Every regex that scans markup there is bounded on purpose (an unbounded form was a sender-triggered 48 s stall on 256 KB);
  after any ReDoS fix, grep the WHOLE file for the vulnerable form.
- `src/shared/node/time.ts` owns local-day math (`startOfTodayLocal`, `localMidnightMs`, DST-aware), `allDayKeyBounds` and `coreDataToMs`: Apple CFAbsoluteTime (seconds since 2001-01-01 UTC) to unix ms. Never inline the
  978307200000 offset.
- **All-day calendar occurrences are dates, never instants** (fix-all-day-calendar-dates). Their `timestamp` is the all-day date key, the start date as UTC midnight, owned by `src/shared/web/allDayDate.ts` (`allDayKey`,
  `dateOfAllDayKey`); the payload validator refuses any other value. Every reader that shows or filters a date carries `allDay` beside the timestamp (`rag_documents.all_day`, `RagHit`, `ListedRecord`, `ContactInteraction`,
  `SourceEntry`, `ContactSummary.lastInteractionAllDay`; one rule, `isAllDayMetadata`, and `allDayOfRecordSql` for index-free Contact stats) and shows the date alone. A Contact's last interaction counts an all-day occurrence once
  its date is today or earlier in the Mac's zone. `from`/`to` go through `src/db/recordBounds.ts`, the one owner: timed records by start instant, all-day records by START DATE only, through the paired key range `allDayKeyBounds`
  resolves in the Mac's zone; unpaired bounds throw. `calendar_range` keeps overlap on the stored dates. `gstack-shortcut(dec-allday-sort-utc)`: all-day rows sort at UTC midnight among timed ones.
- Test clocks must be injected: when a test pins a date, inject it everywhere the code reads time, or the suite ages out (it once broke on a 30-day window).
- A new source kind is one INSERT into `source_kinds` (migration 017) plus `SOURCE_KINDS`; never re-add a CHECK list. `tests/sourceRegistries.test.ts` checks every kind has its repository, inspection or cards reader and a
  `SourceModule` whose Disconnect stages run in order.
- **`openspec/config.yaml` and AGENTS.md are checked against the code** (correct-planning-documents): its `context` is injected into every OpenSpec plan. `tests/planningDocs.test.ts` fails when its `Source kinds:` list differs from
  `SOURCE_KINDS`, when its `Worker entries:` list differs from the `src/main/workers/*-worker.ts` files, or when it or ARCHITECTURE.md's Preferences section states a schema or preferences version as a number. Both name the constant
  (`LATEST_SCHEMA_VERSION`, `PREFS_VERSION`). A new source or worker process updates the config in the same change.

## Profile and migrations

- **`applyMigrations` (`src/db/index.ts`) applies every version NOT recorded in `schema_migrations`** (set membership, not a maximum). That is why a v1.21 profile could apply 033 after 034 safely.
- **Every migration file stamps its own `schema_migrations` row.** The runner verifies it inside the migration's transaction and throws `MigrationNotRecordedError` (without the stamp, 034 once re-ran and wiped the index at every
  launch). It refuses a duplicate version or name at module load (`DuplicateMigrationError`). `src/db/migrationGuards.test.ts` pins both.
- **A migration that rebuilds a parent table sets `foreignKeysOff: true`**: with foreign keys on, dropping `source_accounts` would cascade-delete every imported record. The runner still fails a migration that introduces a
  foreign-key violation.
- **A migration may carry a `precheck(db)`**, run before any pending migration applies. 035's (`legacyDropPrecheck`, `src/db/legacyDrop.ts`) throws `LegacyProfileNotCleanedError` when a legacy table still holds rows and no
  completed legacy-cleanup marker exists; the profile is left unchanged.
- **A newer profile is refused before any write:** `open()` probes the version through a read-only connection and throws `ProfileTooNewError`. `reportBootFailure` (`src/main/bootFailure.ts`) shows either error in a dialog and
  quits before the window, scheduler or workers start (`e2e/profile-too-new.spec.ts`).
- **Current schema version:** `LATEST_SCHEMA_VERSION` in `src/db/index.ts`; per-migration history is in [docs/migrations.md](../migrations.md).
- **There are no down migrations. Older builds must not open a newer profile.** Builds from v1.22 and earlier cannot detect a newer profile and must not be run on one (`gstack-shortcut(dec-pre-guard-builds)`, recorded in
  `src/db/index.ts`).
- **Files only retired code wrote** (`LEGACY_DERIVED_PATHS`: `content-md/`, `contact-md/`, `qmd/`, `connector-state/{gmail,imessage}-backfill.json`, `brief-legacy-cleanup.json`) are deleted at every boot by
  `removeLegacyDerivedFiles` (`src/main/legacyFiles.ts`), and nothing else. A symlink is removed as a link, never followed, and a symlinked `connector-state/` is never entered.
- **Never migrate, reset or crash-test the real Brief profile.** Use owned, isolated temp profiles; real-profile checks run on a copy and log aggregates only. The one exception is the hot-read probe, `scripts/probe-hot-reads.ts`
  (`npm run probe:hot-reads`, owner's decision 2026-10-02), which reads the real profile in place under two rules: read-only (`openReadOnly` with `allowOlder`: a profile older than the build is read as it is, never
  migrated, and a newer one is refused; it exits before its first read unless a `CREATE TABLE` is refused) and aggregates only (read names chosen in the script, SQL with every literal masked, plans and numbers; never a row
  value). An older mixed-data backup under the profile remains because automatic review rejected deleting it; do not delete it without explicit approval.
- **Brief gives database space back by itself** (reclaim-profile-storage): `src/db/profileStorage.ts` is the ONE owner of the file's size facts, the thresholds and the operations. It is NOT a migration: `VACUUM` cannot run in the
  runner's transaction, the reclaim mode (`auto_vacuum`) is a property of the file, and the schema version does not change, so any build on the same schema opens the profile either way. Three parts:
  - `beginSourceOperation` deletes the account's receipts in its transaction (only the current operation's can be replayed). Left alone they grew to 1.3 million rows and 812 MB on the real profile.
  - A profile an older build created (`auto_vacuum` none) with 256 MB or more reclaimable (`COMPACT_MIN_BYTES`) is compacted ONCE at launch (`compactAtBoot`, `src/main/storage/storageMaintenance.ts`): main estimates, shows the updating
    window (`createUpdatingWindow`, the renderer's static `#/updating` page, no preload and no IPC) and sends the backfill worker one `maintain-storage` request, which prunes every account's receipts and runs `VACUUM` into
    incremental mode. It runs in `bootstrap()` BEFORE the reader, the embedding boot, the retrieval worker and the Contact projection, because the rewrite needs every other connection idle; don't move it later. It needs free disk
    of twice the compacted size.
  - Afterwards, and from the start on a new profile (`open()` sets incremental before its first write), `createStorageRoutine` sends `maintain-storage` in `routine` mode 60 s after the window opens, after a `delete-source-data`
    (and again `ROUTINE_FOLLOWUP_MS`, 10 min, later, once the retrieval worker has dropped the index rows), and every 24 h: `incremental_vacuum` in 8 MB steps until 32 MB or less is free (`ROUTINE_MAX_FREE_BYTES`), yielding
    between steps so an import page runs after at most one step, then a WAL truncation. A skip or failure is a `[storage]` log line (sizes and a fixed code, never a path) and never keeps Brief from opening; quitting mid-rewrite is
    safe (SQLite discards it; `BootInterrupted` stops the boot), and the updating window cannot be closed (Cmd+Q is the way out). A failed rewrite is remembered in `<userData>/storage-maintenance.json` and not retried for
    `COMPACT_RETRY_MS` (7 days; a success or skip forgets it), a rewrite past `COMPACT_DEADLINE_MS` (30 min) has its worker killed and boot goes on (`timed-out`, remembered), and `BRIEF_BACKFILL_IN_PROCESS=1` skips it. Every prune
    and routine pass ends with `truncateWal(db, 'now')`, one try with no waiting (a waiting TRUNCATE holds the writer lock and would stall main's writes); only the launch rewrite waits (`'wait'`). A `busy` checkpoint (a reader
    held a snapshot) is reported as `wal-retained`, never as space returned. `before-quit` destroys the updating window first, so a quit is never held by it. `open()` sets `journal_size_limit` (`WAL_SIZE_LIMIT_BYTES`, 64 MB) and
    treats a zero-byte file as new. There is no setting and no manual action, by the owner's decision (2026-10-02). Slack's "Free up space" (D120) deletes source file copies, not database space, and is not an exception to it.
    `chat_messages` and `chat_context_items` order by SQLite's implicit row id; `profileStorage.test.ts` pins that a rewrite keeps that order. The dev-only `BRIEF_STORAGE_COMPACT_MIN_BYTES` lowers the threshold for
    `e2e/storage-compaction.spec.ts`.
- **One Brief process per profile folder.** `app.requestSingleInstanceLock()` runs before `whenReady`; a losing launch quits with exit code 0 and the running process shows its window. Boot deletes and rewrites shared files, and
  `dev-launch.cjs` uses `open -n`, so a second process would corrupt the first one's work. The lock is per `--user-data-dir` (each e2e spec's own profile is unaffected, and `app.relaunch()` still works). A second `npm run dev`
  exits at once while Brief-Dev is open on the default profile. Accepted cost: a main thread busy longer than about 20 s can be SIGKILLed by a command-line second launch, which then takes the profile; the Dock and Finder only
  activate the running app (`e2e/increment-14-single-instance.spec.ts`).

## Sources: the shared model

[Shared source rules](../sources/README.md) cover activation, acquisition, files, sync and retention; absence is never deletion.

### Gmail

[Gmail detail](../sources/gmail.md) holds acquisition, storage, lifecycle and compose rules. Keep verified mailbox identity and real MIME bodies; gog never owns consent or tokens. Acquisition stays read-only
(`--readonly --gmail-no-send`); shared email compose writes Gmail drafts only through main's separate `GogGmailWriter` exact draft-command allowlist, with the body on stdin and token in the environment. Private Markdown/revisions/attempts survive restart; Send waits 5 s for Undo and uncertain operations never repeat automatically. A normal Quit during Undo (Gmail or Outlook) keeps that composer open, then sends it once in its own quit step (`QUIT_COMPOSE_BOUND_MS`, 45 s; a send still dispatching after `QUIT_SEND_SETTLE_MS`, 30 s, is aborted and Outcome unknown); crash, force-quit and Disconnect never send. A lost send is confirmed only by its RFC Message-ID on exactly one acquired Sent message (BUG-016). A lossy provider draft waits for Convert, a separate copy or Continue in Gmail. Reading and `gmail.compose` grants are independent.
Message stars sync through a third, separate writer, `GogStarWriter` (`src/connectors/gmail/gog-star-writer.ts`): `gmail.messages.modify` only, exactly `--add|--remove STARRED`, token in the environment, one write per user Star/Unstar/Retry, after the account's own Allow star sync grant (`gmail.modify`, asked only then and kept by later consents); a Gmail check's start time fences its STARRED observation (D6).
Compose takes precedence over acquisition (D10): while an account is being written from, main leases a read hold (`src/shared/node/gmailReadHold.ts`,
sent to the worker as `gmail-read-hold`); a held Gmail run ends as yielded at its next gog spawn, keeping its progress, so the shared `google` lane
moves on, and the scheduler starts none for that account until the hold lifts or lapses (60 s lease, 10 min idle).

### Google sign-in, Google Calendar and Google Contacts

[Google sign-in, Google Calendar and Google Contacts detail](../sources/google.md) holds acquisition, storage and lifecycle rules. Credentials belong to verified accounts; never set `include_granted_scopes` or infer deletion
from absence.

### Microsoft sign-in and Outlook Mail

[Microsoft sign-in](../sources/microsoft.md) and [Outlook Mail detail](../sources/outlook-mail.md) hold the rules: consent is asked per source, admin approval is a state never retried, only main holds refresh
tokens (the worker gets an access token), and Graph is GET-only behind its guard. Message stars use a separate `GraphStarWriter`
(`src/connectors/outlook-mail/graph-star-writer.ts`) whose own guard admits exactly one flag PATCH per user Star/Unstar/Retry, after the account's
Allow star sync (`Mail.ReadWrite`, migration 084; a compose grant also allows it); a check's start time fences its flag observation (D6).

### Apple Mail

[Apple Mail detail](../sources/apple-mail.md) holds acquisition, storage and lifecycle rules. Read the Envelope Index and Accounts database only; missing rows never prove deletion.

### Apple Notes

[Apple Notes detail](../sources/apple-notes.md) holds acquisition, storage and lifecycle rules. Open NoteStore read-only; only explicit verified deletion removes a note.

### Apple Contacts

[Apple Contacts detail](../sources/apple-contacts.md) holds acquisition, storage and lifecycle rules. Publish only verified complete snapshots; source cards remain distinct.

### Apple Calendar

[Apple Calendar detail](../sources/apple-calendar.md) holds acquisition, storage and lifecycle rules. One EventKit source per account; keep and mark occurrences, never delete from absence.

### WhatsApp

[WhatsApp detail](../sources/whatsapp.md) holds acquisition, storage and lifecycle rules. Acquisition uses pinned read commands; explicit composer actions use the additional pinned send/group commands through the same owned linked-device store. A tombstone keeps the message's last acquired version and copies, labelled Deleted at source (D89's erasure is superseded); a Delete from Brief of a WhatsApp or Slack message stays cleanup-pending until Disconnect releases the helper store.

WhatsApp sends use immutable revision-bound attempts and account/store fences (migrations 074–076). The renderer saves bounded preparation, but main checks the live recipient, quote, mention or group facts and authorizes one dispatch; the worker verifies its snapshot before the helper command. Drafts, files, attempts and receipts remain private. Only exact native confirmation becomes ordinary source evidence. Uncertain delivery never retries automatically. Recovery and release run in the existing backfill process; Keep preserves verified receipts before deleting the helper store, and Delete clears private work. See acceptance.

### Obsidian

[Obsidian detail](../sources/obsidian.md) holds acquisition, storage and lifecycle rules. Read vaults in place without writing; removal is a revision after a complete walk.

### Slack

[Slack detail](../sources/slack.md) holds acquisition, storage and lifecycle rules. Acquisition stays read-only. Explicit composer actions may send text to existing Slack conversations and canonical threads through the same pinned helper/session; own-session sign-out remains D121. Never use `persist:`; D122 supplies no deletion evidence.

Slack sends use revision-bound immutable attempts and one durable authorization per explicit dispatch (migration 073). Only verified provider data becomes normal source evidence; local drafts, attempts, authorizations and mirrored provider messages stay private. An uncertain delivery never retries automatically. Startup repairs only launch-held authorizations, at most 50 rows per batch and four network checks per account per launch. Keep mirrors receipts/provider data before helper-store release; Delete removes account-owned attempts even after draft discard. The existing backfill process owns complete account operations, helper turns and cooperative read yielding. No new SDK, bot/OAuth, new conversation, upload, broadcast or MCP write is allowed. See acceptance.

### iMessage

[iMessage detail](../sources/imessage.md) holds acquisition, storage and lifecycle rules. Acquisition uses read-only imsg; keep exhaustive chat paging and newline-only JSON framing. Explicit Send uses a separate send-only adapter over the same pinned v0.8.1 helper, forced public AppleScript transport and canonical live Messages store. Immutable revision-bound batches journal text and each file separately (migration 077); accepted and acquired-history-observed never mean recipient delivery. Uncertain work never resends or continues automatically. Startup repairs launch-held authorization in batches of 50 and checks at most four exact identities per enabled account. Keep/Delete and quit await owned helper descendants; file leases survive draft discard. Automation permission is distinct from FDA and requested only by actual explicit Send. Native replies and new groups open Messages with honest app-level instructions, transferring no draft text/files. Legacy parent drafts require explicit conversion before an ordinary conversation send. No MCP write is allowed. See sending acceptance.

### Google Drive

[Google Drive detail](../sources/google-drive.md) holds metadata storage, online Search, explicit text reads for Ask (kept only for the file version read; no original file, export or preview copy enters Brief) and Access lost.

## Contacts: consolidated people

[Contacts detail](../contacts.md) holds identity consolidation and user choices. Only eligible verified names replace Contact titles. Incoming email Inbox rows have a display-only fallback to that email's stored From name, then its address; see [Inbox](../inbox.md). Contact edits never write source tables.

Known requires a qualifying contact/profile card or explicit user creation/naming/approval; message-only names remain suggestions. Unknown defaults Never. Recognition releases the Unknown default without writing a choice: a qualifying card, creation, first manual naming or name approval makes the Contact known, and it then follows its Known inheritance (override → Favorites → Groups → Services/Everyone else; `knownInheritanceOf` in `contactGroups.ts`). Name review lives in Contact details › Profile, opened by the header's Edit (the header shows No name yet and a marked Edit; align-contact-page-with-mocks). Approval writes no attention override: attention is the pane's Needs your attention, saved at once, which approval keeps, and it never replaces an existing explicit choice; migration 080 cleared, once, the Nevers earlier approvals wrote by default. Imported Apple/Google Group membership is source-owned and read-only; local Groups remain editable. Conversation attention and exact-message stars keep their separate scope, and Standard Inbox/MCP membership is unchanged. See attention source validation.

## Search

[Search detail](../search.md) holds retrieval and tracking-link trimming; retrieval returns eligible current source records and records retained Deleted at source, once each and labelled (never records deleted from Brief).

## Ask

[Ask detail](../ask.md) holds MCP tools, routing, storage and saved evidence; tools read eligible records only and saved evidence never re-enters retrieval. Ask evidence is owned by source versions: Deleted at source keeps it readable and labelled, Delete from Brief or account Delete removes it (citations show Deleted from Brief), and generated answers, quotations included, are never edited. Validated Slack, iMessage, WhatsApp, Gmail, Apple Mail and Outlook Mail message citations open the exact held thread beside Ask, independent of Inbox membership (an Outlook message no longer held does not open). Ask starts without a right pane. Every record citation opens current Content through the shared reader frame and SourceReader dispatcher; chat and email retain Inbox's reader UI and width. View saved copy opens the exact frozen evidence. Only the selected displayed message is automatically marked locally read.

## Drill-down navigation

The 64px TopBar holds compact Back and Forward chevrons, including on Search and Ask. Tooltips and accessible names identify available destinations. Main-section, mode and rail selections start a new trail, even at the same URL; contextual record, person, source and conversation links extend it. Filters, pages, canonical URLs and native reader window controls update the current visit. Close dismisses an Ask reader in place to its answer-only workspace; Back retraces its source selections. Adjacent duplicate destinations coalesce without discarding unrelated Forward visits.

`lib/navigationHistory.ts` owns the pure, 50-visit reducer; `lib/navigationHistoryContext.tsx` is the single router adapter and `lib/navigationVisitState.ts` holds visit metadata in window memory. The explicit-intent link and navigation facades preserve existing router state. Unknown native history restores start a new root. Reload, section reset, branching and eviction dispose discarded metadata; late callbacks cannot recreate it. Existing list and conversation owners restore bounded cursor/window metadata, expansion and reading anchors through their own authorization and generation checks. Visit metadata must never contain source bodies, DOM nodes or media grants.

Ask's controller remains the sole send/stream/branch owner. Navigation restores its unsent draft and semantic answer position without sending, regenerating, stopping or replaying a branch mutation. A delayed first-send acknowledgement canonicalizes only its still-held originating visit and clears only the matching draft revision; it cannot move the active screen. Committed read/favorite choices remain committed. ⌘← / ⌘→ use the same traversal as the buttons, except within editable fields, composition, modified/repeated events or active menus, dialogs and viewers. See [navigation design](../designs/navigation-history.md) and validation.

A launch opens the last saved location (complete-uat-ws10-navigation-recovery, REV-23): main records the main window's route as it navigates (`src/main/launchLocation.ts`, one row in `app_launch_location`, migration 086) and, when it opens the window, loads that route after the foreground reader confirms everything it names still exists (`src/db/launchLocation.ts`, read `launchLocation`), else Priorities; a late answer (1.5 s) never moves the window. The trail stays ephemeral: the restored page is a new root with Back disabled. A crashed page is not restored next time, an account Delete, a Delete from Brief or an Ask chat deletion clears a location that names them, and the Brief | Chat mode the run showed is saved with the scope (`chatState.tsx`). The document's first visit is read-neutral (`lib/launchEntry.ts`): an Inbox conversation or Ask thread pane Brief opened by itself marks nothing read until the user acts. A restored New message opens empty (TODOS.md).

## Key files

- `src/renderer/src/App.tsx`, `components/AppShell.tsx`, `components/TopBar.tsx`: hash routes, one sidebar/Chat state subscription owner and the global local Search control. App.tsx wraps the shell in the one
  `components/ErrorBoundary.tsx`: a render error shows a failure page whose Reload opens Priorities, the home route (`reloadOnHome`), so a page that fails every time cannot trap the window. Renderer code reaches the preload bridge only through
  `lib/brief.ts` (`brief()`; tests install a fake with `setBriefForTests`), never by naming `window.brief`. Priorities, Inbox, People and Content share the upper rail; the current-session Chat/Brief mode chooses source conversations or
  saved app-wide Ask sessions in the scrolling lower rail. Launch opens the last saved location and mode (REV-23; see "Drill-down navigation"), else Priorities with Brief; saved source/account scope loads independently. Settings stays below it; the version sits on its own line under the brand. Debug has no
  sidebar link (the `/__debug` route still opens by address). The Brief brand opens Priorities; Topics and a dedicated Ask link stay absent. `/` (and the catch-all) is Priorities; `/inbox` is reading, All sources by default; `/search` shows local results
  with online Google Drive matches merged into Content. The top bar owns the query field. Assistant uses the shared dock.
  `/ask` and `/ask/:chatId` open the routed Ask workspace. `/settings/:section` opens one Settings page (`general`, `ask`, `search`, `apple`, `google`, `microsoft`, `whatsapp`, `obsidian`, `slack`; anything else is General).
- Settings is brand → account → app: `src/shared/web/sourceDescriptors.ts` (`SOURCE_DESCRIPTORS`, one entry per kind: labels, logo, brand, Search group, positions, chat/card flags, lane, cadence, permission;
  refactoring-roadmap-2026-10 S4) from which `sourceBrands.ts` (`SOURCE_BRANDS`), `searchGroups.ts`, `INBOX_FEED_SOURCES`, `SOURCE_SYNC_LANE`, `sourceSyncCadence.ts` and `CONNECTOR_IDS` derive; `tests/sourceRegistries.test.ts`
  fails until a new kind has a descriptor), `lib/settingsBrands.ts` (the pure view model: blocks per account, app rows, status, and one home for each pending retention operation), `lib/useSettingsActions.ts` (every Settings
  handler), `lib/googleAccountStates.ts` and `components/settings/` (`SettingsList`, `BrandPage`). Apple accounts are listed per app until cross-app grouping is proven (TODOS.md).
- `components/RecordRow.tsx` (the one Record Row: Search's two lines, the date at the end of line 2), `components/content/RowBadges.tsx` (the facts a row adds), `lib/listDate.ts` (`formatListDate`, `formatRecordDate`),
  `components/StatusMark.tsx`, `components/ui/segmented.tsx`, `components/ui/scope-tabs.tsx`: the shared Manuscript parts.
- `src/db/searchPlace.ts` (where a result lives, its cleaned excerpt, a saved copy's place), `src/renderer/src/lib/searchRowText.ts` (row words, marked terms, the Drive merge), `lib/searchAskLink.ts` (Search ↔ Ask addresses and
  the one send), `lib/useOnlineDriveMatches.ts`, `lib/useSearchPageInput.ts`, `lib/useStickToBottom.ts`: search-ask-together. `src/shared/web/searchGroups.ts` and
  `components/SearchSourceTabs.tsx`: the Search page's source tabs.
- `src/renderer/src/hooks/useInspectedList.ts`: Content's paged list and Inbox's source/account summaries and coverage. Inbox groups page through `hooks/useInboxConversationPages.ts`; `components/inbox/InboxConversationReader.tsx`
  resolves exact targets and delegates bounded context to `InboxEmailThreadReader` or `InboxChatReader`, with transient windows in `lib/useInboxWindow.ts`. `lib/warmPages.ts` keeps page 1 of Inbox and Inbox
  Unread for the saved source choice in the window's memory (`useWarmPages` in `AppShell`; kept across ordinary changes, dropped when retention announces an account's removal (`SourceDataChange.removal`), on a choice change and paused for a Disconnect). `lib/useCursorPages.ts`, `lib/usePageFocus.ts` and
  `components/PageControls.tsx` serve long replacement-page lists (Inbox, Content, People, Apple and Google cards); Contact and Inbox histories are continuous virtualized exceptions. `lib/useInspectedContent.ts` and
  `components/content-detail/InspectedContentReader.tsx` own live Content details and expanded Inbox email bodies.
- Inbox filters (consolidate-inbox-filters): `src/main/ipc/inbox.ts` (navigation, stars, Starred/Drafts/Sent lists, filter counts, Mark all read, behind `ipc/accountFence.ts`; jobs through `ipc/chatReadJob.ts`),
  `src/db/inbox/{inboxNavigation,inboxStarred,inboxStarEvidence,inboxMailStars,inboxOutbox,inboxFilterCounts,inboxViews,inboxReadJobs}.ts`, `src/db/apple/appleMailMailboxRole.ts` (Sent/Drafts mailbox roles),
  `src/db/whatsapp/whatsappStarred.ts` (WhatsApp starred facts); in the renderer `lib/inboxChoice.tsx` (`InboxChoiceProvider`, the saved choice and its address), `lib/useInboxFilterCounts.ts` (the one count store),
  `components/sidebar/InboxNav.tsx` (the accordion), `pages/InboxRedirects.tsx` (retired `/chat/*` routes) and `components/inbox/` `InboxSourceMenu.tsx`, `InboxListHead.tsx`, `InboxStar.tsx`, `InboxOutboxList.tsx`,
  `InboxThreadsView.tsx` and `InboxMarkAllRead.tsx`.
- `src/db/contentMedia.ts`, `src/main/media/contentMedia.ts`, `src/main/media/sourceMediaProtocol.ts`, `src/main/ipc/media.ts`: focused reader metadata, main-owned grant/file verification, trusted-frame protocol and typed IPC composition.
  `src/main/storage/sourceFileSafety.ts` owns safe descriptor opening; the backfill worker remains the sole acquisition owner. `src/main/media/media-{pipeline,scheduler,cache,av,memory,resources}.ts` and `src/main/workers/media-{client,worker}.ts` own display-only jobs, native
  supervision and account cache. `pdf-viewer.ts` owns the separate sandbox/session, exact document requester checks and load watchdog. D90 loads new native helpers and viewer assets from worktree resources in dev; no new TCC
  permission or shared bundle relocation/re-signing is permitted.
- `src/renderer/src/components/contact-conversation/` (the conversation, rows and media tiles), `lib/useConversationPages.ts`, `lib/useConversationMedia.ts`, `lib/conversationLayout.ts`, and `src/db/contacts/contactConversation.ts`
  (the sender rule): a Contact's page (redesign-contact-page, D105–D106). Its rail is `components/contact-ask/` (Ask about the Contact, the default pane) or `components/contacts/ContactDetailsPane.tsx` (after Edit), and
  `components/contact-reply/` is the reply box under the conversation (add-contact-ask-and-reply, D144–D150): `src/db/ask/chatContactLinks.ts` links saved Ask chats to a Contact through redirects, and
  `src/db/contacts/contactReplyChannels.ts` reads the channels it can write on. The message box (D107) returned as that reply box, which writes only through the existing composers and writers.
- `src/renderer/src/pages/{PrioritiesPage,InboxPage,ContactListPage,ContactPage,AskPage}.tsx`: the five Manuscript presentations (Priorities, Inbox, People List, People Details, Person + Topic). Priorities draws its 4 quadrants only
  (`components/priorities/`; [Priorities](../priorities.md)), with no tasks, time blocks, week, capacity or calendar. `components/ask/AskDraftComposer.tsx` prepares a question for Ask and never sends on navigation. Do not
  attach provider writes beyond explicit email compose and the Contact page's reply box (existing writers only), scheduled tasks, invented Topic/Group entities or automatic summaries to these frontend sections. Tabs, buttons and named regions retain keyboard/focus semantics; citation previews and View saved copy show frozen evidence; the shared reader shows current records. Person + Files is a separate deferred presentation. See the [capability inventory](../designs/brief-page-capabilities.md) before extending a design page.
- `src/renderer/src/lib/useAskSession.ts`: the sole Ask session controller for streaming deltas, tool activity, branch switching and explicit send/stop/ regenerate. Ask has one layout (no Files view; an old `view=files` address is
  rewritten without it); `components/inbox/SourceReader.tsx` shares the source dispatcher with Inbox; Ask starts without a right pane and opens current details on citation activation. Citation previews and View saved copy retain frozen evidence.
- `components/ask/AskThreadPane.tsx` uses `components/inbox/ConversationReaderFrame.tsx` and the shared chat/email readers through a host-specific port. `src/db/ask/askThreadReader.ts` authorizes saved-branch identity; `src/db/inbox/heldThreadHistory.ts` owns bounded native context; `src/main/ipc/askThreads.ts` fences worker reads and live details. Inbox retains its own qualification wrapper.
- `src/connectors/types.ts`, `src/source/contract.ts`: the Connector and source-payload contracts (read first).
- `src/db/index.ts` + `src/db/migrations/`: the migration runner and schema.
- `src/source/` (`contract.ts`, `kinds.ts`, `checks.ts`, `payloads/<kind>.ts`
  registered in `PAYLOAD_VALIDATORS`, `fingerprint.ts`, `accountKeys.ts`,
  `checkpoints.ts`): the source contract shared by connectors and `db`.
- `src/index/sourceIngestion.ts`, `src/db/source/sourceRepository.ts`,
  `src/db/source/sourceProjector.ts`: ingestion and projection over repositories.
- `src/shared/web/` (renderer-safe: types, askBackends, askPrompt, citations,
  sourceInspection, sourceRetrieval, context, backfillWindow, allDayDate,
  obsidianMarkdown, …) and
  `src/shared/node/` (Node-only: markdown, phone, time, linkTrim, identifiers,
  contentNormalization, escapeSearch, calendarNotes, sourceLifecycle, lines).
- `src/main/index.ts`: the process entry; `devBoot.ts` (env, dev log, TCC
  check) is its first import. It keeps the single-instance lock, `whenReady`,
  ordered `bootstrap`, IPC registration, window creation and quit, with no
  module-level mutable state. `composeMain` in `src/main/runtime.ts` owns the
  shared database accessor, reader, retrieval, sources, scheduler, backfill,
  storage and media services used by those lifecycle steps. Its
  `MainRuntime` supplies the handlers and other main modules;
  `tests/mainComposition.test.ts` pins the entry/runtime boundary.
- `src/db/writeRetry.ts`: `writeWithoutHolding`, main's small user-facing
  writes without holding the window's thread (see the process list above).
- `src/main/workers/backfill-{worker,protocol,client}.ts`: the backfill worker. Connectors
  hold native bindings and spawned stdio and cannot be structured-cloned, so the
  worker is handed a serializable `BackfillSpec` and builds its own; it owns its
  own SQLite connection (WAL; `busy_timeout` makes a second writer wait).
- `src/main/workers/retrieval-{worker,protocol,client}.ts` + `src/db/rag/`: search engine.
- `src/main/workers/reader-{worker,protocol,client}.ts`: the window's Content, Contacts, Priorities and provider Chat reads off the main thread; `src/main/ipc/testing/reader.ts` is the in-process port the IPC tests use. `answerRead` logs a
  read over `SLOW_READ_MS` (100) as `[reader] <name> took <n> ms`, and `src/mcp/inProcess.ts` a tool call over `SLOW_TOOL_MS` (100) as `[ask] tool <name> took <n> ms`: names and durations only.
- `src/db/source/sourceRetrieval.ts`: `RETRIEVAL_REPOSITORIES`, `sourceEligibleSql` (`active` for current-only views, `retrieval` for Search and Ask, which also admits records retained Deleted at source), `readRetrievalSource`, `readProvenancedRetrievalSource`.
- Exact-message stars (complete-uat-ws03-chat-threads-stars, migration 083): `src/db/stars/` (the `message_stars` owner, its lifecycle and `starReads`), `src/main/stars/` (`MessageStarSync`, main's provider dispatch; `gmailStars.ts` and `outlookStars.ts`, each provider's grant and writer), `src/connectors/gmail/gog-star-writer.ts`, `src/connectors/outlook-mail/graph-star-writer.ts`, `src/main/microsoft/starWriteConsent.ts` (Outlook's Allow star sync, migration 084), `components/stars/StarSyncGrantDialog.tsx` (Allow star sync), `src/main/ipc/messageStars.ts`, `components/stars/MessageStar.tsx` + `lib/useMessageStars.ts` (the one Star control) and `components/inbox/InboxStarredMessages.tsx`.
- Retained source records (retain-deleted-source-records, migration 079; validation): `src/db/source/sourceVersions.ts` (immutable versions), `sourceLifecycle.ts` (Deleted at source, suppression), `sourceRecordPurge.ts` (Delete from Brief preview, acceptance and bounded pages), `sourceVersionBackfill.ts` (the upgrade), `src/db/ask/sourceEvidence.ts` (Ask evidence representations and replay manifests), `src/main/recordPurge.ts` (main's acceptance, broadcast and job runs). A source's deletion proof keeps and labels a record; only Delete from Brief or account Delete removes it. A Drive file the account no longer reaches and does not own is **Access lost** instead (migration 085, complete-uat-ws05-search-drive): kept and shown in citations and Content detail, but out of Search, Ask's tools and model replay (`markAccessLost`, `SourceRepository.unreachableState`, `materializeToolCall`'s `replay` purpose).
- `src/db/threads.ts` (a record's thread key), `src/db/threadListing.ts` (`list_threads`), `src/db/recordCounts.ts` (`count_records`) and `recordScopeWhere` in `src/db/recordListing.ts` (the one scope predicate of Ask's record
  reads): broaden-ask-tools.
- `src/db/recordBounds.ts`: `from`/`to` for search, `list_records` and the person leg (timed by instant, all-day by start date); `src/shared/web/allDayDate.ts`: the all-day date key. The plans of `list_records`
  (`recordListing.ts`) and `calendar_range` (`sourceCalendar.ts`) are pinned by `hotReadPlans.test.ts`.
- `src/db/source/sourceInspection.ts` + `src/renderer/src/pages/ContentBrowserPage.tsx`, `InspectedContentPage.tsx`: Content.
- `src/main/emailComposeRuntime.ts`, `emailComposeApp.ts`, `emailComposeBindings.ts`, `src/main/emailCompose/`, `src/main/ipc/emailCompose.ts`, `src/db/email-compose/`, `src/shared/web/emailCompose.ts`, `src/shared/node/emailComposeProvider.ts` and renderer `components/compose/`: shared Gmail, Apple Mail and Outlook compose (unify-email-compose). WS-08 adds `src/main/quitSequence.ts`'s compose quit step, `src/db/email-compose/replyParent.ts` (a separate copy's one held parent), `sentEvidence.ts` (a lost send's RFC Message-ID match) and `lib/composeLossLabels.ts` (lossy-import words). `src/connectors/gmail/gog-writer.ts` remains Gmail's narrow write transport; old Gmail compose modules remain standalone regression code until removed by reference-checked cleanup.
- `src/db/google/googleAccounts.ts`, `src/main/google/googleConnection.ts`, `src/main/sources/google/` (`sources.ts` composes `gmail.ts`, `calendar.ts`, `contacts.ts` and `drive.ts` over `shared.ts`: `signIn.ts`, `accountRuns.ts`, `boot.ts`,
  `scopeStatus.ts`, `retention.ts`; refactoring-roadmap-2026-10 D14): several Google accounts (keys, per-account credentials, per-account runs and rows).
- `src/main/microsoft/` (`msalAuth.ts`, the only MSAL importer; `microsoftConnection.ts`, `credentialStore.ts`, `consentState.ts`, `scopes.ts`, `approvalLink.ts`), `src/db/microsoft/microsoftAccounts.ts`,
  `src/main/sources/microsoft/` (`connection.ts`, `outlookMail.ts`), `src/main/ipc/microsoft.ts` and `src/shared/web/microsoft.ts`: Microsoft sign-in, accounts and consent states.
- `src/connectors/outlook-mail/` (`graph-client.ts`, the only Graph SDK importer and its GET-only guard; `source-connector.ts`, `mapper.ts`, `config.ts`, `test-fixtures.ts`), `src/db/outlook-mail/`,
  `src/main/outlookMailSourceDriver.ts` and `src/main/storage/outlookMailFileStore.ts`: Outlook Mail.
- `src/db/contacts/ownAddresses.ts`: the user's own Google, Apple Mail, Slack and Microsoft addresses.
- `src/connectors/slack/` (`slacrawl-client.ts`, `schema.ts`, `store-reader.ts`, `source-mapper.ts`: the only modules that know slacrawl), `src/db/slack/` (`slack.ts`, `slackAccounts.ts`, `slackConversations.ts`, `slackFiles.ts`, `slackInspection.ts`), `src/db/cardRecords.ts` (cards
  by record), `src/main/slackSourceDriver.ts`, `src/main/storage/slackFileStore.ts`, `src/main/sources/slack/` (`module.ts` composes `runtime.ts`, `connection.ts`, `picker.ts`, `checks.ts`, `files.ts`, `disconnect.ts` and `accountRows.ts`
  beside the sign-in window, credential, proxy and binary modules; refactoring-roadmap-2026-10 D14) and `src/main/ipc/slack.ts`: Slack.
- `src/db/contacts/contactProjection.ts`, `contactClustering.ts` (and the survivor rule), `contactDecisions.ts` (merge preview and confirm, split, versioned Undo), `contactSettle.ts` (`settleContactDecision`, the one path every clustering pass takes, with a merge's owed fold), `contactIdentities.ts` (identity rows and each profile's local identity), `contactRevisions.ts` (stale-detection digests), `contacts.ts`, `contactRelations.ts` (the association rule), `personResolution.ts` (the people resolver): Contacts.
- `src/db/contacts/contactProfiles.ts` (the user's details, create, reset, delete, hide), `contactShares.ts` (attach, share, detach, the Identities page), `contactGroups.ts` (groups, ranks, levels), `src/shared/web/contactManagement.ts`
  (relationship words, levels, shared types), `src/main/ipc/contactGroups.ts`, and in the renderer `pages/GroupsPage.tsx` (`/contacts/groups`), `pages/IdentitiesPage.tsx` (`/contacts/identities`), `components/contacts/` and
  `components/LevelMark.tsx`: add-contact-management.
- `src/mcp/`, `src/ask/`, `src/llm/`, `src/main/ipc/{ask,chats}.ts`, `src/db/ask/chats.ts`: Ask.
- `src/main/sourceRetention.ts` + `src/db/source/sourceRetention.ts`: keep/delete Disconnect.
- `src/main/sourceSync{Scheduler,Coordinator,Runtime}.ts`: continuous sync.
- `src/main/prefs-store.ts`: preferences.
- `src/db/profileStorage.ts` + `src/main/storage/storageMaintenance.ts`: storage maintenance (the one-time launch compaction and the routine reclaim).
- `src/main/externalUrls.ts`: `isAllowedExternalUrl`, the one predicate behind `brief:openExternal` and `setWindowOpenHandler` (`https:` and `x-apple.systempreferences:` only). "Open in Obsidian" does not go through it:
  `brief:openInObsidian(recordId)` has main build `obsidian://open?path=` from the stored note (`src/main/sources/obsidian/openInObsidian.ts`), so no body or model output can drive Obsidian.
- `src/shared/web/backfillWindow.ts`: the one backfill-window constants module (`imessageBackfill.ts`/`appleMailBackfill.ts` re-export it).
- `src/shared/node/escapeSearch.ts`: `escapeLike` / `buildLikePattern` / `buildMultiLikePattern`.
- `tests/architecture.test.ts`: the import-direction rules and their allowlist.
- `scripts/probe-hot-reads.ts` (`npm run probe:hot-reads`): the read-only, aggregates-only hot-read probe over the real profile; baseline in `docs/validation/hot-reads.md`.

## Messaging sidebar

[Chat](../chat.md) defines the rail and the local draft rules. Chat scope applies to Favorites, Recent and recipient selection.
The rail uses the combined local catalog. Retired Chat views open the corresponding Inbox views.

The New message panel uses the current mail and chat compose owners. Keep private drafts in those owners when the account changes.
Slack, WhatsApp and Messages use their existing explicit Send actions and durable attempt records.
