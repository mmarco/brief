# Search — detail AGENTS.md points to

See also: [SQLite keyword search](designs/sqlite-keyword-source-search.md).

## File results

Brief automatically processes supported local images and PDF pages within each source’s import window. It checks for arrivals and effective Inbox priority changes about every 30 seconds. Any effective Never rule blocks the file, including sender, conversation and message-type rules. When all Never rules clear, Brief indexes the eligible file again. In the source settings, open the **⋯** menu beside the account. Use **Include images and PDFs in Search and Ask**. Turning it off removes file matches for that account. Existing source exclusions apply until you include an account. Brief always includes files added directly to Brief. These files follow the global pause, processing mode and request limit. A filename without a local copy does not qualify.

In **Settings → Search and Assistant → AI provider**, check the active provider. To change it, open a vendor tab and select **Activate vendor**. Under **Images and PDFs**, choose its vision model or turn off provider analysis across Brief. Select **Save** at the top of the tab. Each provider retains its own model. Brief sends one image or rendered page per request. The initial 1,000 requests per local calendar month are shared across providers. On the **Search** tab, open **Manage models** to check the local models. Select **Edit limit** to change the request limit or select **Unlimited**. Select **Save limit**. Open **Coverage by source** for file counts and dates. The remaining count uses the saved limit. At the limit, local extraction continues. The next month or an increase in the limit lets Brief resume missing descriptions. The oldest completed date per source describes processed files. Check the incomplete count for gaps and the separate provider count for cloud coverage.

Search lists indexed images and PDF pages in a separate **Files** group. Each row identifies the file, source, best matching page, match type and excerpt. Links for other matching pages stay with that file. A file contributes once to the group count, even if several pages match. Source records remain in **Content** and keep their existing order.

File links carry an opaque file ID, revision and one-based page. Knowledge resolves the current owned item before it opens the preview. If the file is no longer available, Knowledge does not substitute another revision. The PDF preview opens at the matching page. **Search details** shows page coverage, indexed text fields, model identity and missing stages. A visual match means the image or page embedding matched; its description is not proof of an exact fact.

**Find in Knowledge** searches locally indexed file text within the selected view, source, account mode and filters. A matching PDF opens at its matching page. Indexing does not start from a Search or Knowledge read. File acquisition and processing use the source's existing local copy and explicit Settings choices.

## Saved Teams messages

Use **All** or **Messages** to find saved Teams text. Search reads Teams messages through the shared retrieval index, as it reads Slack messages (unify-teams-shared-surfaces). Brief has no separate Teams search path. Each Teams message is one result. A Teams hit opens the message in its conversation. A reply opens in its thread at the matching message. Back restores the search. The shared eligibility rule (`sourceEligibleSql`) excludes deleted text and messages of a conversation that the account no longer reaches. This search does not use a provider request. A Contact filter uses the shared Contact projection: a Teams sender matches a Contact by the sender's verified email. Ask finds Teams messages through the same index and cites them by their Teams citation IDs ([Ask](ask.md#teams-citations)).

## Search: the sqlite-rag-mcp port (migration 030)

Search and Ask share ONE engine: a TypeScript port of
[sqlite-rag-mcp](https://github.com/giuseppeferretti/sqlite-rag-mcp) @ `8db1572`
in `src/db/rag/`. Upstream is authoritative; `src/db/rag/UPSTREAM.md` lists every
deliberate difference, and a new one is added there. Rules:
- **Upstream constants, unchanged:** paragraph chunks of 800 tokens with 100 of
  overlap at 4 characters per token (`chunker.ts`); one FTS5 table over chunk
  text, `unicode61 remove_diacritics 2`; each query word stripped to `[a-z0-9]`,
  made a prefix and joined with OR (`query.ts`); pools of `max(30, 3k)` per leg,
  RRF with k=60, k 1–50 (default 8), 300-character snippets (`search.ts`).
  One deviation (UPSTREAM.md 9, match-identifiers-in-search): a word whose
  letters and digits are split by punctuation (`ana@work.com`, `INV-2041`) is
  also matched as the phrase of its pieces (`"ana work com"*`), beside the
  joined form; query-side only, nothing re-indexed. A second (UPSTREAM.md 11,
  complete-uat-ws05-search-drive, REV-29): text in balanced double quotes
  (straight or typographic) is a required phrase of whole words, in every leg
  (keyword, meaning, the person leg) and in the tab counts; the meaning leg
  measures only the chunks holding every phrase, and the excerpt starts at the
  phrase. An odd quote is punctuation, so a phrase being typed searches
  broadly. People cards resolve from the unquoted words (`peopleText`,
  `src/db/search.ts`), or from the whole text without its quotes when there are
  none. Ask's `search` tool applies the same rule and lists the required
  `phrases`. Online Drive Search sends each phrase to Google as one
  `fullText contains '"…"'` condition (REV-31, `driveQuery`). Accepted regressions (tests
  pin them): a phone typed in another format than the text holds
  (`+14155551234` against `(415) 555-1234`) misses unless it is a Contact's
  identity, and an all-CJK query returns nothing (CJK deferred, user decision
  2026-09-26).
- **One document per source record.** File pages use a separate index. `documentText` renders title,
  body (or preview), participants and metadata from the sanitized
  `readRetrievalSource` (`src/db/source/sourceRetrieval.ts`); `text_hash` is upstream's
  sha256 skip. Tables: `rag_documents`, `rag_chunks` (AUTOINCREMENT ids = vec0
  rowids), `rag_fts` (trigger-synced), `rag_vec_cleanup` (journal),
  `rag_account_state` (per-account enumeration, bumped by label triggers),
  `rag_model_state` (plus `vector_digest`).
- **The retrieval worker owns it:** the `rag` projection target, `stepRagIndex`
  (enumerate, repair, replay), `stepEmbed` (batches of 16 through
  `LocalEmbedding`, `truncate: true`, re-checked before storing, 30 s backoff
  after a failure), `reconcileVectors` and `drainVecCleanup`. Only it loads
  sqlite-vec. Foreground queries preempt background embedding. Rebuilding the
  derived index never resets source data or checkpoints.
- **Settings database facts also belong to retrieval:** `src/db/source/sourceStatusMetadata.ts`
  reads per-account record counts and focused WhatsApp history;
  `src/db/source/sourceSyncStatus.ts` reads file/projection counts. Typed requests in
  `src/main/workers/retrieval-protocol.ts` yield between accounts for foreground Search.
  Main composes current run, credential, permission, retention and schedule
  state after awaiting facts; it rejects a new/reconnected account without a
  matching count generation. The synchronous `statusExtras()` path still serves
  existing source actions; Settings passes worker
  facts instead. Never fall back to corpus counts on main for a failed Settings
  read. `getWhatsappHistory` is metadata only and starts no acquisition.
  Metadata requests share one underlying flight per kind. A five-second consumer
  timeout reports unavailable without killing the shared worker or enqueueing a
  duplicate; worker exit releases ownership for the next read. Preferences load
  independently. Refresh notifications coalesce, and sync/semantic progress
  poll five/two seconds after each read settles, with stale/unavailable labels.
  Evidence and limitations: `docs/validation/settings-load-lockup.md`.
- **One projection mechanism for both targets** (`src/db/source/sourceProjection.ts`,
  `sourceProjector.ts`): the rag index and Contacts enumerate per account
  through `enumerateAccounts`, each over its own progress table
  (`rag_account_state`, `contact_projection_progress`); there is no
  target-wide walk. A projector's `read` takes its one read of a record, in one
  transaction with the record row, and `compute` receives it. The rag coverage
  repair (`repairRagCoverage`) wraps on `repair_after_id`, which enumeration
  never moves.
- **Query time:** both legs join back to `source_records` through
  `sourceEligibleSql` (`retrieval`: current records and records retained Deleted at
  source, which carry `sourceStatus` and `version`) and `d.revision = r.revision`; results collapse to one per
  record at its best chunk (`collapseToRecords`). `hybrid`/`semantic` fall back
  to lexical with a `warning` (`model-disabled`, `model-unavailable`,
  `embedding-failed`, `sqlite-vec-unavailable`); `indexing` says an empty page is
  not a complete no-match. KNN is global then filtered, so a semantic page can
  come back short during an account deletion.
- Ask selects calendar occurrences within the matching scope before applying its result budget. The [Ask calendar rules](ask.md#calendar-evidence-in-ask) cover future series, past questions, and explicit full schedules.
- **Scoped Ask retrieval** (`src/mcp/tools/scope.ts`, `src/db/rag/search.ts`):
  optional source, date, Contact/participant role and source-reported media
  predicates select eligible candidates before FTS and semantic limits. The
  scoped vector leg computes exact distance over eligible rows; unscoped Search
  keeps global KNN and its existing ranking. The Contact expansion uses the
  same scope. `search` reports effective scope, indexing and non-exhaustive
  coverage; a zero or short ranked page cannot prove the source has no match.
- **Global Search** (`searchCurrentSources`, `src/db/search.ts`, main): the
  people resolver's Contacts, each once, plus one hybrid engine request of
  the typed text, `k: 50`. The source tab and an explicitly selected Contact
  can scope that request. A card hit (a record of a card source, or
  a Slack profile record: `src/db/cardRecords.ts`, by record, not by kind) whose
  Contact exists is folded into it, never a Content row (unless the text is a
  full address or number someone holds); a card not yet projected stays a
  row that opens the card, so it never vanishes while Contacts catch up. When the text names 1–3 eligible
  Contacts (a person, or anyone whose full address or number was typed),
  their newest indexed records are fused with the engine's order by the
  engine's RRF constant and labelled `via` (the person leg). The index holds
  no Contact data and no decision re-indexes. `contentStatus` reports the
  engine's `indexing` or `unavailable` state; Contacts come back in every
  state. Ask's `search` tool uses the same composition (`matchPeople` /
  `composeWithPeople`): it returns `people`, marks records that came through a
  person, and folds cards unless its `sources` ask for a card source. The dev
  preview (`SourceSearchPreview`, `src/main/ipc/debug.ts`) still returns card
  hits and forces a mode.
- **Contact selection in Search.** Type `@` and select a Contact. Search applies the selected Contact's participant scope to the results and keyword counts. Source tabs apply within that scope. Contact-scoped Search uses local results. Hover the selected mention to see the Contact and open their profile. Choose Ask to carry the selected Contact into the question.
- **Source tabs on the Search page** (add-search-source-filters, D112–D114):
  All, Mail, Messages (iMessage, WhatsApp and Slack messages; Slack's profile
  cards count in no tab), Calendar, Notes and Drive, owned by
  `src/shared/web/searchGroups.ts` (`SEARCH_GROUPS`, `groupOfSource`; a test
  in `tests/sourceRegistries.test.ts` fails until a new source kind is placed
  in one). A tab other than All is `searchCurrentSources`' `group` option:
  `scope: {sources}` to the engine and the same `filters` to
  `composeWithPeople`; All removes the source scope. The tab is
  `&in=` (`lib/searchAskLink.ts`). The flight key includes the query, tab and selected Contact. A tab
  shows only when one of its sources has an enabled or retained account
  (`components/SearchSourceTabs.tsx`). Counts are keyword matches per record
  from `brief:searchCounts`, answered by the retrieval worker's
  `countBySource` (`src/db/rag/search.ts`) after the results land and
  again after they refresh; one pass stops at `COUNT_CAP` (5,000) distinct
  records or `COUNT_CHUNK_CAP` (50,000) chunks and then every tab reads "N+",
  so neither a common word nor long documents hold up the worker's one thread
  (FTS drives the scan, so a cap per source would rescan). A database error
  propagates: the tabs show no counts, never zeros.
  Drive adds only Google's matches Brief has not imported. People are cards on `/search`
  under All and at most three chips plus "+N" in the dropdown
  (`personLine` in `lib/searchRowText.ts`); under another tab there is no
  People group, and no online Drive request unless the tab is Drive.
- **As you type** (`src/renderer/src/lib/searchTyping.ts`): 150 ms after typing
  stops, from 2 code points, with a trailing space kept. One request is
  outstanding per surface (`useSearchFlight.ts` over `singleFlight.ts`): a reply
  for a query typed past is dropped. Do not coalesce in main instead: the
  dropdown and the Search page are separate surfaces, each with its own
  flight. No latency
  measurement yet (`gstack-shortcut(dec-b1ae0a7f)` in `searchTyping.ts`).
- **Result rows and the Ask hand-off** (search-ask-together, D108–D111):
  every Content row is two lines, what it says (title, or a message's sender
  or "You", then an excerpt) and where it lives (source › DM, group, mailbox,
  calendar, folder, vault or Drive location · people · date). Main attaches
  `place` and `excerpt` to global Search's hits (`attachPlaces`,
  `src/db/searchPlace.ts`, the one owner) from stored metadata, the Contact
  projection's party rows and `ownAddresses`, reusing `contactConversation.ts`'s
  sender rule; nothing is indexed, so a Contact decision renames rows at once
  (`gstack-shortcut(dec-search-place-main)`: up to 50 reads on main). The
  renderer's words come from `lib/searchRowText.ts`. Ask's `search` tool never
  carries them. Enter in the dropdown opens `/search` (a highlighted row opens
  instead). Ask Brief or ⌘↵ opens each searchable question in a fresh sidebar
  chat and keeps the current page open. On the Search page, edit the top-bar
  field to refine results in place. The source tabs show keyword counts.
  The star beside them saves the query. Assistant resumes the dock.
  Online Drive matches merge
  into Content (`lib/useOnlineDriveMatches.ts`, `mergeDriveMatches`),
  appended so rows never move. Saved Ask copies freeze their `place` in
  `finishToolCall` for the Sources rail.
- **Embedding model:** Nomic Embed Text v1.5 (768) only; a saved Qwen selection
  reads as Nomic, disabled, with `qwenRetired`. Brief prepares Nomic Text and Vision automatically when eligible files are present. Users can retry downloads in Settings. Disabling preserves vectors. A changed artifact invalidates its vectors.
- **Embedding runtime** (`src/main/embeddingRuntime.ts`,
  self-contained-mac-install D4): a compatible Ollama already answering on
  `127.0.0.1:11434` is used and never touched. Otherwise, on first need, main
  starts the bundled Ollama on macOS and Windows ARM64 (`ollama.lock.json`, v0.23.2 = the recipe's
  `verifiedOllamaVersion`) on a free loopback port with its models in
  `<userData>/models/ollama`, and sends the origin to the retrieval worker
  (`embedding-origin`). The recipe's digests are identical under either, so
  stored vectors stay valid. A start failure or a crash shows unavailable with
  Retry; nothing respawns in a loop.
- **D46 stands** (no prompt-size check). Ask's `search` tool asks for at most 50.
- The opt-in `BRIEF_REAL_SEMANTIC_CRASH_QA=1 npx vitest run src/main/workers/retrievalProductionCrash.test.ts`
  uses an owned isolated profile and an installed Nomic model.

### Tracking links are trimmed on the way out (migration 034)

`src/shared/node/linkTrim.ts` is the ONE owner of the rule, applied to BODY text
inside `readRetrievalSource`, so the rag index, snippets, every MCP tool and
the copies Ask freezes all get the same text. Two ordered rules: a URL carrying
its real destination inside itself is replaced by that destination (Safe Links,
Mimecast, Google `/url?q=`, urldefense v3 — bounded at 3 hops), then a URL still
longer than `MAX_URL_CHARS` (200) becomes its link text plus its bare host. A
link's TEXT always survives, and `get_record` still returns the record whole.
- **Nothing is fetched** (`src/shared/node/linkTrim.noNetwork.test.ts`): unwrapping is
  string parsing and behaves identically offline.
- **Only `http(s)` targets are accepted**, re-checked with `markdown.ts`'s
  `isUnsafeUrl`: `?url=javascript:…` must never be resurrected out of a wrapper.
- **The stored record is untouched.** Trimming happens on the way OUT, never at
  ingest, so Content still shows the provider's real links. Do NOT move this
  into `markdown.ts`: that module's output is stored.
- **Titles, previews, participants and typed metadata are not trimmed**, so
  contact projection (`contactRelations.ts`) is unaffected.
- `RAG_RECIPE` is deliberately NOT versioned (user decision 2026-09-22): a later
  trimming-rule change needs another index-clearing migration like 034.
