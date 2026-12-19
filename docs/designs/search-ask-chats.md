# Search as you type, then Ask, Chats and LLM providers

> **Current navigation and field styling (polish-search-and-content-navigation):**
> Today and Ask are hidden from the sidebar, as is the unavailable Topics
> placeholder. Their existing routes and contextual entry points still work;
> saved Chats remain in the sidebar. Search now keeps its editable query in the top bar.
> Source tabs show keyword counts. The shared Assistant dock opens beside Search.
> These rules supersede D109 and the results caption in D113.

> **match-identifiers-in-search and align-ask-tool-guidance (unreleased):** a
> typed word with punctuation (`ana@work.com`, `INV-2041`) also matches as the
> phrase of its pieces (`src/db/rag/UPSTREAM.md` difference 9). Ask's `search`
> tool runs the same people composition as global Search (`people`, the person
> leg, card folding unless card sources are asked for), and the fixed Ask
> rules and the `brief_context` tool guide say when to use `search` versus
> `find_people` then `list_records`. See
> identifiers
> and guidance.

> **read-contacts-through-identities (unreleased, migrations 042–043):** the
> Contacts group of global Search is no longer a name `LIKE`. The people
> resolver (`src/db/personResolution.ts`) matches names, addresses, phone
> digits and handles through identities and lists each Contact once; a card
> hit folds into its Contact; and a person leg fuses the matched people's
> records into the engine's order (RRF, k = 60). Search data-flow diagrams
> below are historical. See
> the change.

> **simplify-ai-provider-settings:** Bonsai is removed. The local AI vendor is
> the user's own Ollama at `127.0.0.1:11434` (`src/llm/providers/ollama.ts`),
> with native tools only. The Bonsai details below are historical. See
> the change.

> **replace-ollama-ask-with-bonsai (v1.25.0.0):** Ask's local backend is now
> Ternary Bonsai 2 27B on a `llama-server` the user runs from PrismML's
> llama.cpp fork (`src/llm/providers/llamacpp.ts`), not Ollama. The Ollama Ask
> provider and the prompt-based tool fallback are gone (D87); Ollama serves only
> Nomic embeddings. Ollama Ask details below are historical. See
> the change.

> **mcp-tool-ask (unreleased, migration 031):** Ask no longer finds and reviews
> sources before asking. The model chosen in Settings (Claude by default, or
> Ollama) calls Brief's read-only MCP tools and cites what they returned (D82,
> D84), and Ask no longer routes by privacy context (D83). See
> the change. The Find
> sources, review and question-filter sections below are historical; D45, D46,
> D50, D53, D57 and D58 still stand. Since ask-always-on Ask has no switch
> (D85) and review-flow chats were deleted by migration 032 (D86).
> Superseded (retain-deleted-source-records, 2026-10-18): D45/D50 per-answer copies are replaced by source-owned evidence versions; Keep keeps them, Delete from Brief and account Delete remove them and citations show Deleted from Brief. See [Ask](../ask.md) and source record lifecycle.

> **basic-rag-search (unreleased):** Search and Ask now use the sqlite-rag-mcp
> port in `src/db/rag/`, and Ask is a Settings switch, off by default. See
> the change; retrieval
> details below are historical. D46 and D50 still stand.
> Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle.

> **Increment 10 worktree status (not released):** Search and Ask now hydrate
> typed source records through the retrieval utility worker and retain whole
> source copies with revision-at-review. SQLite FTS5 is the keyword default;
> optional local semantic/hybrid retrieval has separate coverage and explicit
> fallback. The sticky personal context floor still governs every chat branch.
> The QMD query, corpus-path and worker details below are historical Stage 1/2
> implementation notes. See
> increment 10 evidence.

> **Historical target decisions superseded (SQLite master M4, 2026-09-18):** [The source foundation](new-model-source-contract.md) replaces QMD-only storage/search and Markdown collection ownership as the target. Search R2/D14/D44/D60/D69/D73 and Calendar D26/D27 no longer prohibit SQLite source tables, reconciliation or the later shared watch driver. Existing runtime details remain valid until cutover; D42, D50, source/card identity and safety behavior remain unchanged. This pointer does not claim QMD removal has shipped.

**Status:** Stage 1 (Search) shipped as v1.4.0.0 (`6d742ca`). Stage 2 (Ask,
with Chats storage and the Chats sidebar) shipped as v1.5.0.0: it was
refreshed against the landed search code, reviewed with `/plan-eng-review` on
2026-09-15 on `claude/plan-refresh-ask-feature-459afd` with every question
decided one by one (D43 to D75), then built and taken through a pre-landing
review whose seven blocking findings were fixed before the ship. Stage 4 (LLM
providers and OpenRouter) gets its own review before code. The Stage 1 and
Stage 2 sections below are the record of what shipped.
**Base:** `main` at `6d742ca` (v1.4.0.0). The Stage 1 sections below are the
record of what shipped.
**Supersedes:** the "search is submit-only" rule in
[`qmd-adoption.md`](qmd-adoption.md) §4 (Increment 14). The rest of that
document stands.
**Source request:** a spec (R1 to R6) asking for qmd as a Settings toggle,
sqlite-vec as the default search backend, search-as-you-type, a full-page Ask
chat, a Chats column built on lossless-claw, and local LLM or OpenRouter
settings, delivered as a parallel agent plan.

## The direction

The review changed the spec's architecture. In the user's words:

> "only point QMD at the DB if it's a supported mode, otherwise use sqlite-vec"

> "is there any value in building a sqlite-vec search feature if qmd already
> uses it? does QMD index the DB or the markdown files? i want fast search
> based on the DB, then context setting for the LLM call for Ask feature calls"

> "keep qmd and skip the hybrid local qmd query in favor of an LLM call for
> Ask/Enter with context"

> "disable 'Enter' for now. We will make it as part of the 'Ask' feature in
> that later plan"

> "search only for now, but make plans for the later features with this entire
> feature set in context"

The Stage 2 refresh (2026-09-15) set how Ask uses that search:

> "make sure this is only to help qmd find sources and send them to the LLM
> for the rest of the Ask call. I do not want qmd answering Ask prompts"

> "send the entire source entry, LLMs can handle large context windows per
> query"

> "send the metadata too, not just the body"

> "use Anthropic as the default for now until OpenRouter is implemented"

| Stage | Ships | Requirements | State |
|---|---|---|---|
| 1. Search | v1.4.0.0 | R3; R2 resolved as "keep qmd" | shipped |
| 2. Ask with Chats | v1.5.0.0 | R4; R5 storage and sidebar (D43, D51) | shipped |
| 3. Chats | folded into Stage 2 (D43) | R5 | only C3, long-chat summaries, stays open |
| 4. LLM providers and Settings | later plan | R1 | planned; Ask answers with Anthropic until then (D47) |

---

## 0. Premise corrections

What the spec assumed, and what the code and read-only probes of the real
index show.

1. **"QMD (Quarto Markdown) file-based search."** qmd is `@tobilu/qmd` 2.8.3
   ("Query Markup Documents"): BM25 keyword search, vectors and an optional
   LLM rerank. It reads the content-md files only inside `update()`
   (`node_modules/@tobilu/qmd/dist/store.js:1261` globs, `:1298` reads). A
   search reads only its own SQLite file, `index.db`: the FTS5 table
   `documents_fts` and the sqlite-vec table `vectors_vec`.
2. **"Add sqlite-vec as the new backend."** qmd already depends on
   `sqlite-vec` 0.1.9 and keeps Brief's vectors in a vec0 table
   (`store.js:1236`). The live index holds 253,319 chunk vectors
   (embeddinggemma-300M) for 14,299 content and 1,263 contact documents.
   sqlite-vec 0.1.9 compares a query against every vector; IVF and DiskANN
   exist only in the 0.1.10 alpha pre-releases.
3. **qmd cannot index the database directly.** A collection is
   `{ path, pattern }` (`collections.d.ts:16`), `update()` globs files, and the
   public `QMDStore` has no add-document call. The document writers in
   `store.js` are not exported (package `exports` has only `"."`). So pointing
   qmd at `brief.db` is not a supported mode.
4. **Why search felt slow.** Search was submit-only by design (Increment 14),
   and with semantic search on, every submit ran qmd's hybrid `search()`: a
   1.7B model rewrites the query, then a 0.6B model reranks 40 candidates
   (`store.js:4315-4532`, `RERANK_CANDIDATE_LIMIT = 40`). `src/db/search.ts`
   ran it twice per submit, content and then contacts (`search.ts:139-160`).
   None of that is file I/O. qmd's keyword path alone is fast: about 5 ms for a
   whole word, 15 ms for 3 characters and 56 ms for 2 (outside-voice sqlite3
   measurement on the live index).
5. **How qmd's keyword index behaves while typing** (found by the outside
   voice, verified):
   - **It stems words.** `documents_fts` uses `tokenize='porter unicode61'`
     (`store.js:843-848`), so "meeting" is stored as "meet". `meet*` matches
     1,143 documents, `meeti*` and `meetin*` 0, `meeting*` 1,143.
   - **It indexes the file path.** Each row's `filepath` column is
     `collection/source/slug-hash.md` (`store.js:748-756`), ranked with
     `bm25(documents_fts, 1.5, 4.0, 1.0)`. `gm*` matches 11,090 of 15,562
     documents, but only 2,463 in title and body; `bri*` matches all 15,562.
   - **It filters by collection after the limit.** `searchFTS` collects the
     top `limit × 10` matches across all documents and only then keeps the
     requested collection (`store.js:3203-3230`). An 8-row contacts search
     sees 80 documents, mostly content.
   - **Every plain word is a prefix term,** so a one-letter word expands to a
     huge token set: "a b" measured about 274 ms per leg.
6. **lossless-claw is not a library.** `@martian-engineering/lossless-claw`
   1.0.0 is an OpenClaw plugin: `peerDependencies: { openclaw:
   ">=2026.7.2-beta.2" }`, its engine imports `./openclaw-bridge.js` and
   `node:sqlite`, and it calls its own LLM for summaries through OpenClaw's
   provider layer (`src/engine.ts`, repo README). Brief cannot load it.
7. **"A local LLM is already installed and integrated."** Ollama 0.23.2 with
   one model, `llama3.1:8b`. `src/llm/router.ts` calls `/api/generate` without
   streaming and without `options.num_ctx`, so every Tier 0 call runs at
   Ollama's 4,096-token default (docs.ollama.com/faq), although the model
   supports 131,072 (`/api/show`). Ollama cuts an oversize prompt from the
   front, where the instructions sit. LLM configuration is `.env` only; there
   is no Settings UI.
8. **Corpus scale.** 14,340 content rows and 198 million characters of
   `body_md`; 5,351 rows over 14,400 characters hold 81% of it (brief.db,
   2026-09-15). The spec's 10,000-row benchmark understates the real corpus.
9. **Privacy routing.** 11,031 of 14,340 rows are `ambiguous`, which
   `src/llm/router.ts` still sends to Tier 0 only. **Decision D42
   (2026-09-15): include `ambiguous` everywhere for now.** Ambiguous rows
   route like any other content, so Stages 2 and 4 may send them to Tier 1/2
   and OpenRouter. Removing the lock in `resolveTier` is tracked in TODOS.md
   and is not part of the Search branch; until it lands, the router still
   enforces it.
10. **qmd's keyword search requires every word** (Stage 2 refresh, read from
    qmd 2.8.3). `buildFTS5Query` joins plain words with AND, each a prefix
    term (`store.js:3141`). On the live index (2026-09-15), "what did we
    decide about the budget" matched 27 of 14,301 content documents, its
    content words "decide budget" 63, all its words ORed 12,057, and
    "dentist appointment" 0. A question typed as a sentence is a poor keyword
    query.
11. **`structuredSearch` is qmd's retrieval for LLM callers**
    (`store.js:4663`, reached through `store.search({ queries })`).
    - It takes pre-written `lex` and `vec` queries and never runs query
      expansion.
    - Each `lex` list is capped at 20 hits (`searchFTS(query, 20, coll)`).
    - `vec` lists run only when `vectors_vec` exists, embedding through the
      store's model.
    - Lists are fused by rank; the first list weighs 2x. With
      `rerank: false` no reranker loads.
    - Its `bestChunk` is picked by keyword overlap with the first `lex`
      query, not by meaning, and `bestChunkPos` counts from the start of the
      `.md` file, `# title` heading included.
12. **Source sizes** (brief.db, 2026-09-15). 14,342 rows. `body_md` p50 is
    8,183 characters, p90 32,334, p99 76,911, and the largest 152,682
    (Gmail); 491 rows exceed 50,000 and 53 exceed 100,000. Only Calendar rows
    carry `metadata_json` (266 characters on average). Mail rows link one
    contact; an iMessage group row links up to 18. No content id contains
    `}`; the longest is 102 characters.
13. **The router before Stage 2** (`src/llm/router.ts`):
    - Only `complete()`, with `stream: false`.
    - Ollama gets `/api/generate` with no `num_ctx`; Anthropic gets
      `max_tokens: 1024`; the defaults are `claude-sonnet-4-6` and
      `claude-opus-4-7`.
    - `ambiguous` returns Tier 0 (line 88), and a missing key downgrades to
      Tier 0 without saying so (line 103).
    - `brief:askAi` has no caller except e2e tests.
    - Ollama's docs disagree on its default window (the FAQ says 4,096
      tokens, the Modelfile reference 2,048, the context-length page picks it
      from VRAM), and past the window Ollama drops the oldest prompt text
      silently.
14. **The qmd worker has no job queue** (`qmd-worker.ts:245`,
    `dec-b42e168a`). `update()` is a synchronous rescan that stalls every
    request behind it, and two `embed()` calls can overlap.

---

## 0.1 Review decisions

Every decision taken in the review, including the ones later decisions
retired, so nobody rebuilds them by accident.

| ID | Decision | Final state |
|---|---|---|
| rule | Point qmd at the DB if supported, otherwise build sqlite-vec | Replaced by D13: qmd already searches its own SQLite index |
| defer | The `ambiguous` routing question is set aside for this plan | Replaced by D42 |
| D1 | Build Search only now, plan the later features | Revised by D16 |
| D2 (1A) | FTS5 in brief.db plus vec0, fused | Retired (D13) |
| D3 (1B) | Embeddings from Ollama | Retired (D13) |
| D4 (1C) | Separate `vectors.db` | Retired (D13) |
| D5 (1D) | Backend toggle semantics | Retired: no toggle |
| D6 (1E) | One fast path for typing and Enter | Revised by D14 and D16 |
| D7 (1F) | `qwen3-embedding:0.6b` via Ollama | Retired (D13) |
| D8 (1G) | 3,000-char chunks, no cap | Retired: qmd chunking stays |
| D9 (1H) | Contact docs in FTS5 plus vectors | Retired: qmd `briefContacts` covers it (with D29) |
| D10 (2A) | Search returns ids plus best passage | Retired: sources go whole (D45) |
| D11 (2B) | Shared FTS5 query builder | Retired: Brief builds no FTS5 queries |
| D12 (2C) | Shared index client base | Moot: no second client |
| D13 | Keep qmd; drop qmd's local hybrid query; LLM answers use retrieved context | **Direction** |
| D14 (N1) | Search bar uses qmd `searchLex` only, whatever the semantic setting | Stage 1 |
| D15 (N3) | Coalesce searches in main | Replaced by D30 |
| D16 | Enter disabled; the LLM answer moves to Ask | Stage 1 scope; revised by D108 (Enter opens full results, never an answer) |
| D17 (N5) | Semantic search consent and embed loop stay as they are | Stage 1 (accepted cost; confirmed by D39); new downloads fetch only the embedding model (D60) |
| D18 (N6) | Dropdown on every route; no Search button; Expand opens `/search` | Stage 1 (narrowed by D30: not on `/search`; Expand replaced by Enter and the footer, D108) |
| D19 (N7) | Remove the AI Mode card; keep the `brief:askAi` IPC | Stage 1 |
| D20 (2-1) | The last `@` word of a query becomes prefix terms | Stage 1 |
| D21 (2-2) | `excerptAround`: a window around the first match, sent alone over IPC | Stage 1 |
| D22 (2-3) | Ids-plus-passage contract deferred to Stage 2 | Retired: sources go whole (D45) |
| D23 (2-4) | Every submit-only reference updated in this branch | Stage 1 |
| D24 (2-5) | Delete the hybrid search branch and `contentMode` | Stage 1 |
| D25 (4-1) | Content and contacts searches dispatched together; since the ship review, the contacts search is skipped when name matches fill the group | Stage 1 |
| D26 (4-2) | No latency measurement; fixed 150 ms debounce | Stage 1 (accepted shortcut `dec-b1ae0a7f`; confirmed by D40) |
| D27 | 8 rows per group everywhere; no score | Stage 1 (accepted shortcut `dec-deeb04e2`) |
| D28 (OV1) | No fix for stemming gaps while typing | Stage 1 (known limitation) |
| D29 (OV2) | Contacts leg asks qmd for 500, trims to 8 | Stage 1 (fixes a D14 regression) |
| D30 (OV3) | Single-flight per search surface in the renderer; no main coalescing; no dropdown on `/search` | Stage 1 |
| D31 (OV4) | No re-run after a rescan, no index-state getter, single flag | Stage 1 (known limitation) |
| D32 (OV5) | Words under 2 code points are dropped from the qmd query | Stage 1 |
| D33 (OV6) | ~~Drop hits whose title and body contain no query word (tolerant match)~~ Reversed at the ship review: path-only hits are shown (§4.2, Ship review changes) | Stage 1 (reversed 2026-09-15) |
| D34 (OV7) | Excerpt and highlight keep exact substrings | Stage 1 (accepted shortcut `dec-6c163759`) |
| D35 (OV8) | Build Stage 1 serially in one worktree | Stage 1 |
| D36 (OV9) | Revised Ask context budget ladder | Retired: no ladder and no limit check (D45, D46) |
| D37 (OV10) | Ask prompts cite raw content ids | Stage 2 plan (accepted shortcut `dec-b482c1c1`) |
| D38 (OV11) | Disconnect's maintenance stall stays out of the risk register | no change |
| D39 (OV12) | Embeds continue (keeps D17); steady-state cost recorded | Stage 1 |
| D40 (OV13) | Latency measurement revisited: D26 stands | no change (accepted critical gap) |
| D41 | The old "LLM answer overlay" TODO becomes the Stage 2 Ask TODO | TODOS.md |
| D42 | Include `ambiguous` Content everywhere for now: no Tier 0 lock | Decided; the router change is Stage 2's first task (D48) |
| D43 | Stage 2 builds Ask together with Chats storage and decides C1 and C2 | Stage 2 scope |
| D44 | Ask retrieval through `structuredSearch` with rerank off: keyword lists of the question's content words, plus the question as a meaning query when semantic search is on; 8 sources. qmd only finds sources and never answers | Stage 2 (A1 and A3 decided); word lists and the fixed 8 superseded by D77/D78 (unified-hybrid-retrieval) |
| D45 | Each source goes to the model whole: labeled metadata lines plus the whole `body_md`; no passage | Stage 2 |
| D46 | No context-limit check, token estimate or `num_ctx` sizing | Stage 2 (accepted shortcut `dec-2ee08101`) |
| D47 | Stage 4 stays separate; Ask prefers Anthropic (Tier 1) until OpenRouter lands | Stage 2 (accepted shortcut `dec-e31ac549`) |
| D48 | D42 lands as Stage 2's first task; one context over every source in the prompt; personal plus work routes like personal; every answer names its model and any downgrade | Stage 2 (A4 decided) |
| D49 | Main runs each stream, saves as it goes, and the renderer catches up | Stage 2 |
| D50 | Saved chats keep everything on Disconnect and Clear index. Superseded (retain-deleted-source-records, 2026-10-18): Ask evidence is owned by source versions; Keep keeps it, Delete from Brief and account Delete remove it and its citations show Deleted from Brief, while questions and answers stay. See [Ask](../ask.md) and source record lifecycle. | Stage 2 (C1 and C2 decided; CLAUDE.md exception) |
| D51 | A Chats group in the sidebar | Stage 2 |
| D52 | One shared citations module with a streaming-safe splitter | Stage 2 |
| D53 | `brief:askAi` removed; its tests move onto Ask | Stage 2 (A5 decided) |
| D54 | Claude 5 defaults; no fixed output cap | Stage 2 |
| D55 | Plain `<source>` tags; no boundary stripping or data-only rule | Stage 2 (accepted shortcut `dec-c35973b0`) |
| D56 | One automatic retry before the first token, then a visible error | Stage 2 |
| D57 | No streaming stub; Ask e2e runs on real models only | Stage 2 (accepted shortcut `dec-e07cfac6`) |
| D58 | Real-model Ask tests check shape only | Stage 2 (accepted shortcut `dec-16eda3bf`) |
| D59 | qmd worker job queue; no meaning query while an embed pass runs | Stage 2 (closes `dec-b42e168a`) |
| D60 | New semantic search downloads fetch only the embedding model; existing files stay | Stage 2 (A2 decided; accepted shortcut `dec-1fef6d7c`) |
| D61 | A source already in the chat is not attached again | Stage 2 |
| D62 | Anthropic prompt caching of the conversation prefix | Stage 2 |
| D63 | Deltas batched every 50 ms; the renderer re-splits only the tail | Stage 2 |
| D64 | A streaming message serves its live text to a reopened chat, not the flushed row | Stage 2 (outside voice OV3) |
| D65 | No cap or retention for chat copies | Stage 2 (outside voice OV6, declined; no TODO, D37) |
| D66 | Preload changes land only in the contracts task | Stage 2 (outside voice OV11) |
| D67 | `BRIEF_LLM_TIER` stops capping any caller | Stage 2 (outside voice OV1) |
| D68 | Every Anthropic call still asks for the model's maximum output | Stage 2 (outside voice OV2, declined; keeps D54) |
| D69 | The retrieve path drops hits matched only through their file path | Stage 2 (outside voice OV4) |
| D70 | qmd's default `candidateLimit` of 40 stays | Stage 2 (outside voice OV5, declined) |
| D71 | Stage 2 keeps every Ask and Chats behavior, T15 included | Stage 2 (outside voice OV8, declined) |
| D72 | Risk 8 stops claiming prompt caching bounds cost | Stage 2 (outside voice OV9) |
| D73 | One embed lane: the meaning query shares the embed mutex | Stage 2 (outside voice OV10) |
| D74 | One LLM entry per feature in Settings, Anthropic by default | Stage 2 (revises D47; answers Brief routing) |
| D75 | The Ask system prompt ships as the §4.3 draft and is editable in Settings | Stage 2 |
| D76 | Search and Ask share one `auto` retrieval: hybrid when a search model is enabled, keyword otherwise; the `/search` mode picker is gone | unified-hybrid-retrieval (supersedes the sqlite-search "Search defaults to keyword" rule) |
| D77 | Ask sends ONE request: content words matched any-word (BM25) plus the whole question for the embedding; the per-word keyword lists are gone | unified-hybrid-retrieval (supersedes D44's word lists) |
| D78 | Ask's sources are chosen by relevance: exact identifier, similarity at or above a per-model cutoff (Nomic 0.55), or every question word; up to a maximum in Settings (default 100, 1–100) | unified-hybrid-retrieval (reverses A3: the count is a setting) |
| D79 | Semantic candidates come from a vec0 nearest-neighbor cache owned by the retrieval worker, restricted to eligible chunks; exact comparison serves until it is complete | unified-hybrid-retrieval |
| D80 | A local model reranks Ask's candidates before review, loopback only: it reorders and unchecks, never removes; each card also says why it matched | unified-hybrid-retrieval |
| D81 | D46 stands at up to 100 sources: no prompt-size check | unified-hybrid-retrieval (user decision 2026-09-21; TODOS.md P2) |
| D82 | Ask is tool-driven: the selected backend gathers its own sources through Brief's seven read-only MCP tools; the review step, the source maximum and question filters are removed; every record a tool sends is a saved copy and citations are checked against them | mcp-tool-ask (user decision 2026-09-22) |
| D83 | Ask routes every context to the chosen backend: `BRIEF_LLM_PERSONAL_LOCAL` no longer applies to Ask (reverses D48 for Ask only; Briefs keep it); the missing-key downgrade stays | mcp-tool-ask (user decision 2026-09-22) |
| D84 | Ask backends plug in as `loop` (Brief runs the tool loop) or `agent` (a CLI runs it against the MCP server); Anthropic and Ollama ship, Ollama models without native tools use a prompt-based fallback, Codex follows | mcp-tool-ask (user decision 2026-09-22) |
| D85 | Ask is always on: no Settings switch, no `features.ask`, no `ask-disabled` refusal (reverses basic-rag-search's off-by-default switch) | ask-always-on (user decision 2026-09-22) |
| D86 | Chats from the review-based flow are deleted once by migration 032 (every chat created before 031 was applied), with the privacy floor, include/exclude and legacy-snapshot code; D50 is reversed for those chats only and stands for every other | ask-always-on (user decision 2026-09-22) |
| D87 | The local Ask backend is Ternary Bonsai 2 27B on a llama-server the user runs (PrismML llama.cpp fork, loopback only, native tools); Ollama no longer answers Ask and the prompt-based tool fallback is removed (amends D84); a saved Ollama choice reads as Bonsai (preferences v15) | replace-ollama-ask-with-bonsai (user decision 2026-09-25) |
| D108 | Enter in the top-bar dropdown opens `/search` for the typed text (a highlighted row opens instead); ⌘↵ and the footer's Ask Brief send it to Ask; the Expand button is gone. Enter alone never starts an answer | search-ask-together (revises D16 and D18; D30 stands) |
| D109 | The full-screen Search page has its own query field and a Search \| Ask toggle; choosing Ask sends the typed query as a new chat's first question, from the click alone. The link lives in the URL (`/search?q=…&chat=…`, `/ask/<id>?q=…`), so reload and back/forward never resend, re-toggling reopens the chat, and an edited query asks a new one; no migration | search-ask-together (user decision 2026-09-30: `/ask/:chatId`) |
| D110 | Content rows are two lines: title (a message's sender, or You) and a cleaned excerpt, then source › where it lives · people · date. Where it lives is derived in main at query time from stored metadata and the live Contacts grouping, never indexed (`gstack-shortcut(dec-search-place-main)`) | search-ask-together |
| D111 | Online Drive matches join Content silently: no section, loading or no-match line; a local row matched both ways is marked, the rest are appended so rows never move; one line says Drive matches come from Google and names missing coverage | search-ask-together (user decision 2026-09-30: keep the privacy line; reverses google-drive-files' separate section) |
| D112 | The Search page has source tabs (All, Mail, Messages, Calendar, Notes, Drive) owned by `shared/web/searchGroups.ts`; a tab other than All searches again through the engine's scoped path (sources before candidate limits, the person leg filtered the same way), All stays the unscoped search; the tab is `&in=` in the address and Back returns to the previous tab; only tabs whose sources have an enabled or retained account show | add-search-source-filters (user decision 2026-09-30: scoped re-search, not a filter over the 50 unscoped hits) |
| D113 | Tab counts are keyword matches per record from their own request (`brief:searchCounts`, the retrieval worker's `countBySource`), asked after the results land so they never delay them and again after the results refresh; one pass stops at `COUNT_CAP` (5,000) distinct records or `COUNT_CHUNK_CAP` (50,000) chunks and then every tab reads "N+", and a database error shows no counts rather than zeros (an uncapped count took ~0.7 s on 200,000 records and held up the worker; FTS drives the scan, so a cap per source would rescan everything for each source below it); lower bounds while indexing, re-asked when new results land; Drive adds the online matches Brief has not imported; "Showing the N best of M" names the rows actually shown | add-search-source-filters (user decisions 2026-10-01 in /ship: one shared cap, count only not-imported Drive files, true caption) |
| D114 | People are cards in a grid on `/search` under All (one column under 700 px), and at most three chips then a "+N" chip in the dropdown, which opens `/search`; each says what matched, else items and last interaction (`personLine`); under another tab there is no People group and no online Drive request unless the tab is Drive | add-search-source-filters |

---

## 1. Shared interface contracts

Stage 1 and Stage 2 contracts are final. Stage 4 additions are named in §1.3
and get their own review.

### 1.1 Stage 1 (final)

```ts
// src/db/search.ts
// ContentHitsOutcome is unchanged: { status: 'ok'; paths } | { status: 'indexing' | 'unavailable' }.
export interface ContentSearcher {
  // `mode` removed (D24).
  searchContent(query: string, limit: number): Promise<ContentHitsOutcome>;
  searchContacts(query: string, limit: number): Promise<ContentHitsOutcome>;
}
/** qmd limit for the contacts leg; trimmed to the group limit after merging (D29). Module-private. */
const CONTACTS_QMD_LIMIT = 500;
/** Content over-ask, so Calendar collapse still fills the page. Back to 2x when D33 was reversed. */
const CONTENT_OVERFETCH = 2;

/**
 * The query qmd receives (D20, D32):
 *   words with fewer than 2 letters or digits are removed, and so are the short
 *   parts of a dotted word (CJK runs are left intact);
 *   a finished word containing @ becomes a quoted phrase of its parts;
 *   the LAST word, when it contains @ and has no trailing space, becomes its
 *   parts as plain (prefix) terms.
 * Returns '' when nothing is left; the qmd legs are then skipped.
 */
export function toQmdQuery(query: string, lastWordOpen?: boolean): string;

// src/shared/types.ts
export type SearchContentStatus = 'ok' | 'indexing' | 'unavailable';
export interface SearchResults {
  contacts: ContactSummary[];
  topics: TopicSummary[];
  content: SearchContentRow[]; // snippet = excerptAround window, markers only
  contentStatus: SearchContentStatus;
  // contentMode removed (D24).
}

/** main → renderer on `brief:search-index-state`; keep the highest seq. No getter (D31). */
export interface SearchIndexState {
  updating: boolean; // a qmd update(), forget() or reset() is running
  seq: number;
}

// src/shared/termMatch.ts — removed at the ship review with the D33 filter.

// src/shared/markTerms.ts
/**
 * A window of at most `maxChars` around the first case-folded occurrence of any
 * term (exact substring, D34), snapped to a sentence end or whitespace, with
 * ellipses where cut, and with the terms marked (\x01 … \x02). No match: the
 * start of `text`. Linear time, no RegExp built from input, never splits a
 * surrogate pair.
 */
export function excerptAround(text: string, terms: readonly string[], maxChars?: number): string;
```

### 1.2 Stage 2: retrieval and sources (final)

```ts
// src/main/qmd-protocol.ts: one more request. Only paths and scores come back, as for search.
export interface QmdRetrieveRequest {
  id: number;
  type: 'retrieve';
  /** From toRetrievalQueries (D44). The worker drops `vec` when semantic search is off or an embed() runs (D59), and takes the embed mutex when it sends one (D73). */
  lex: readonly string[];
  vec: string | null;
  collection: typeof QMD_CONTENT_COLLECTION;
  limit: number;
}
// ◀── {id, type: 'retrieved', hits: [{path, score}], meaning: 'used' | 'off' | 'busy-embedding'}
// worker: store.search({ queries: [...lex, vec], collections: [collection], limit, rerank: false })
//         then drops hits whose indexed title and body hold none of the query words (D69),
//         re-asking with a doubled limit when the page runs short. candidateLimit stays qmd's 40 (D70).

// src/main/qmd-client.ts: never rejects, like searchContent
retrieve(lex: readonly string[], vec: string | null, limit: number): Promise<RetrievalOutcome>;

// src/shared/types.ts
export type RetrievalOutcome =
  | { status: 'ok'; paths: readonly string[]; meaning: 'used' | 'off' | 'busy-embedding' }
  | { status: 'indexing' | 'unavailable' };

export interface SourceCard {          // one card on the review screen
  contentId: string;
  source: RowContentSource;
  title: string | null;
  timestamp: number;
  excerpt: string;                     // first lines of body_md, markers-free
}

// src/ask/queries.ts (D44)
/**
 * lex: the content words ANDed as one list (at most 16 words, like search),
 *      then one list per content word (at most 6). A content word has 3 or
 *      more letters or digits and is not in the stopword list. Quotes, a
 *      leading '-' and newlines are removed; a CJK run stays whole.
 * vec: the question on one line with the same characters removed, or null
 *      when nothing is left.
 */
export function toRetrievalQueries(question: string): { lex: string[]; vec: string | null };

/** Sources per retrieval (A3 decided: fixed, not a setting; reversed by D78). qmd is asked for twice as many, for Calendar collapse. */
export const ASK_SOURCE_LIMIT = 8;

// src/ask/sources.ts (D45, D61)
export interface SourceEntry {
  contentId: string;
  source: RowContentSource;
  context: BriefContext;
  timestamp: number;                   // unix ms
  title: string | null;
  threadId: string | null;
  bodyStatus: ContentBodyStatus;
  deepLink: string | null;
  participants: readonly { name: string; identifiers: readonly string[] }[];
  metadataLines: readonly string[];    // Calendar metadata_json as "Label: value"
  topics: readonly string[];           // topic_hints_json
  bodyMd: string;                      // whole; '' when the row has no body
}
/** qmd order kept, Calendar series collapsed (collapseCalendarSeries), ids in `exclude` skipped, at most `limit`. */
export function loadSourceEntries(
  db: Db,
  paths: readonly string[],
  opts: { limit: number; exclude: ReadonlySet<string> },
): SourceEntry[];

// src/shared/context.ts (D48), lifted from getBriefInputs
/** ambiguous > personal > work; an empty list is 'work'. getBriefInputs and Ask both call it. */
export function mostRestrictiveContext(contexts: Iterable<BriefContext>): BriefContext;

// src/shared/citations.ts (D52)
export const CITE_RX: RegExp;          // /\{\{cite:([^}]+)\}\}/g, the one copy
export function extractCitationIds(text: string): string[];
export type CitationSegment =
  | { kind: 'text'; text: string }
  | { kind: 'cite'; id: string }
  | { kind: 'pending'; text: string }; // an unclosed "{{cite:" or "{{" at the end of streaming text, not shown
export function splitCitations(text: string, streaming: boolean): CitationSegment[];
```

### 1.3 LLM routing and streaming (Stage 2 final; Stage 4 adds OpenRouter)

```ts
// src/llm/router.ts
export interface LlmRoute {
  tier: LlmTier;
  modelId: string;
  /** Why the router did not use the preferred tier (D48). */
  downgradeReason: 'no-key' | 'personal-local' | null;
}
/** One entry per feature that calls a model (D74), read from preferences.json (§3.3). */
export type LlmFeatureId = 'ask' | 'briefs';
export interface LlmFeature { id: LlmFeatureId; provider: 'anthropic' | 'local'; modelId: string | null }
/** D42 lands here: `ambiguous` no longer forces Tier 0, and BRIEF_LLM_TIER caps nobody (D67). */
export function resolveRoute(req: { feature: LlmFeature; context: LlmContext }, env: RouterEnv): LlmRoute;

export interface ChatTurn {
  role: 'user' | 'assistant';
  content: string;
  /** Anthropic only: cache_control on this turn's last block (D62). */
  cacheBreakpoint?: boolean;
}

export type ChatDelta =
  | { type: 'text'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }
  | { type: 'done'; finish: 'stop' | 'length' | 'cancelled' };

export class ProviderError extends Error {
  readonly provider: 'ollama' | 'anthropic';
  readonly status: number | null;      // null for a network failure or a refused connection
  readonly retryable: boolean;         // 429, 529, 5xx, network (D56)
}

/**
 * Resolves the route, then streams. Before the first text delta a retryable
 * ProviderError is retried once after Retry-After, at most 10 s; after it,
 * errors propagate (D56). No size check and no num_ctx (D46).
 */
export function stream(
  req: { system: string; turns: readonly ChatTurn[]; feature: LlmFeature; context: LlmContext },
  signal: AbortSignal,
  opts?: CompleteOptions & { sleep?: (ms: number) => Promise<void> },
): { route: LlmRoute; deltas: AsyncIterable<ChatDelta> };

// complete() keeps its signature for Briefs and runs on the same providers.

// src/llm/providers/types.ts
export interface StreamingProvider {
  readonly id: 'ollama' | 'anthropic'; // Stage 4 adds 'openrouter'
  stream(modelId: string, system: string, turns: readonly ChatTurn[], signal: AbortSignal): AsyncIterable<ChatDelta>;
}
```

- **`providers/anthropic.ts`:** `POST /v1/messages` with `stream: true`, SSE
  events parsed across chunk boundaries. `max_tokens` is the model's maximum
  output, from a table checked against Anthropic's docs when the code is
  written (D54). `stop_reason: 'max_tokens'` becomes finish `length`.
- **`providers/ollama.ts`:** `POST /api/chat` with `stream: true`, NDJSON split
  on `\n` only (never `node:readline`, CLAUDE.md), no `num_ctx` and no
  `num_predict` (D46, D54). A refused connection becomes a `ProviderError`
  reading "Ollama is not running on this Mac".
- **Defaults (D54):** `DEFAULT_T1_MODEL = 'claude-sonnet-5'`,
  `DEFAULT_T2_MODEL = 'claude-opus-5'`; `BRIEF_LLM_MODEL_T1`/`_T2` still win.
- **Stage 4 adds** `validate(config, signal)` per provider, the OpenRouter
  adapter (`GET /api/v1/key`, `GET /api/v1/models`, `provider.data_collection`,
  `provider.zdr`) and the Settings in §3.2. A new provider stays one adapter
  file plus one id.

### 1.4 Stage 2: Chats (final)

```ts
// src/shared/types.ts
export interface ChatSummary {                 // one sidebar row (D51)
  id: string;
  title: string;                               // first 60 characters of the first question
  titleIsCustom: boolean;
  lastActiveAt: number;
  messageCount: number;                        // on the head branch: head depth + 1
  hasRemovedSources: boolean;                  // a context item whose content row is gone
  streaming: boolean;
}

export interface ChatMessage {
  id: string;
  chatId: string;
  parentId: string | null;                     // edits and regenerations are siblings
  siblingIndex: number;                        // for the "‹ 2/3 ›" switcher
  siblingCount: number;
  role: 'user' | 'assistant';
  content: string;
  status: 'complete' | 'streaming' | 'cancelled' | 'error' | 'interrupted';
  finish: 'stop' | 'length' | null;            // 'length' shows "Answer cut off at the length limit" (D54)
  error: string | null;
  provider: 'ollama' | 'anthropic' | null;     // assistant turns
  modelId: string | null;
  tier: 0 | 1 | 2 | null;
  downgradeReason: LlmRoute['downgradeReason'];
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;              // D62
  cacheWriteTokens: number | null;
  citationsRemoved: boolean;                   // an unknown id became plain text on done
  createdAt: number;
  updatedAt: number;
}

export interface ContextItem {                 // a saved copy of one source entry (D45, D50)
  id: string;
  chatId: string;
  messageId: string;                           // the user message that attached it
  contentId: string;                           // not a foreign key: the row may be deleted later
  entry: SourceEntry;                          // snapshot at Send, never re-read
  origin: 'retrieval' | 'manual';
  rank: number | null;                         // retrieval order
  included: boolean;                           // Remove on a later turn keeps the copy, leaves the prompt
  attachedAt: number;
}

export interface ChatView {
  chat: ChatSummary & { draft: string; viewAnchorMessageId: string | null; headMessageId: string | null };
  messages: readonly ChatMessage[];            // head branch, oldest first
  items: readonly ContextItem[];               // attached on the head branch
}

// main ─▶ renderer events; seq increases per window, the renderer keeps the highest
export interface ChatDeltaEvent { chatId: string; messageId: string; offset: number; text: string; seq: number } // D49, D63
export interface ChatStateEvent { chatId: string; message: ChatMessage; seq: number }                          // status changes
export interface ChatsChangedEvent { seq: number }                                                               // sidebar refresh

// preload, served by src/main/ipc/ask.ts and src/main/ipc/chats.ts
askRetrieve(args: { chatId: string | null; question: string }): Promise<{
  status: 'ok' | 'indexing' | 'unavailable';
  meaning: 'used' | 'off' | 'busy-embedding' | null;
  sources: readonly SourceCard[];
  alreadyInChat: readonly SourceCard[];        // D61
}>;
askSend(args: { chatId: string | null; parentMessageId: string | null; question: string; contentIds: readonly string[] }):
  Promise<{ chatId: string; userMessageId: string; assistantMessageId: string }>; // refused while the chat streams
askRegenerate(args: { userMessageId: string }): Promise<{ assistantMessageId: string }>; // Regenerate and Retry
askCancel(args: { assistantMessageId: string }): Promise<void>;
setChatHead(args: { chatId: string; messageId: string }): Promise<ChatView>;
setContextItemIncluded(args: { itemId: string; included: boolean }): Promise<void>;
getChat(chatId: string): Promise<ChatView | null>;
listChats(args: { cursor: string | null }): Promise<{ rows: readonly ChatSummary[]; nextCursor: string | null }>;
renameChat(args: { chatId: string; title: string }): Promise<void>;
deleteChat(chatId: string): Promise<void>;     // aborts a running stream first
saveChatDraft(args: { chatId: string; draft: string }): Promise<void>;
saveChatViewAnchor(args: { chatId: string; messageId: string | null }): Promise<void>;
onChatDelta(cb): () => void;  onChatState(cb): () => void;  onChatsChanged(cb): () => void;
```

---

## 2. Database schema changes

### 2.1 Stage 1

None. No migration. Search keeps qmd's `index.db`; `brief.db` is unchanged.

### 2.2 Stage 2: Chats

Migration `011_chats.sql` (010 is the latest today).

```sql
CREATE TABLE chats (
  id                     TEXT PRIMARY KEY,
  title                  TEXT NOT NULL,
  title_is_custom        INTEGER NOT NULL DEFAULT 0,
  created_at             INTEGER NOT NULL,
  last_active_at         INTEGER NOT NULL,
  head_message_id        TEXT,
  draft                  TEXT NOT NULL DEFAULT '',
  view_anchor_message_id TEXT
);
CREATE INDEX idx_chats_last_active ON chats(last_active_at DESC, id);

CREATE TABLE chat_messages (
  id                 TEXT PRIMARY KEY,
  chat_id            TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  parent_id          TEXT REFERENCES chat_messages(id) ON DELETE CASCADE,
  depth              INTEGER NOT NULL,        -- parent depth + 1, so a head-branch count needs no recursion
  role               TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
  content            TEXT NOT NULL,
  status             TEXT NOT NULL CHECK (status IN ('complete', 'streaming', 'cancelled', 'error', 'interrupted')),
  finish             TEXT CHECK (finish IN ('stop', 'length')),
  error              TEXT,
  provider           TEXT,                    -- no CHECK: Stage 4 adds 'openrouter'
  model_id           TEXT,
  tier               INTEGER CHECK (tier IN (0, 1, 2)),
  downgrade_reason   TEXT CHECK (downgrade_reason IN ('no-key', 'personal-local')),
  input_tokens       INTEGER,
  output_tokens      INTEGER,
  cache_read_tokens  INTEGER,
  cache_write_tokens INTEGER,
  citations_removed  INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX idx_chat_messages_chat   ON chat_messages(chat_id, created_at);
CREATE INDEX idx_chat_messages_parent ON chat_messages(parent_id);
CREATE INDEX idx_chat_messages_status ON chat_messages(status) WHERE status = 'streaming';

CREATE TABLE chat_context_items (
  id                TEXT PRIMARY KEY,
  chat_id           TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  message_id        TEXT NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  content_id        TEXT NOT NULL,            -- deliberately not a foreign key (D50)
  source            TEXT NOT NULL,
  context           TEXT NOT NULL CHECK (context IN ('personal', 'work', 'ambiguous')),
  title             TEXT,
  content_timestamp INTEGER NOT NULL,
  entry_json        TEXT NOT NULL,            -- the rest of the SourceEntry: thread, status, link, participants, metadata lines, topics
  body_snapshot     TEXT NOT NULL,            -- the whole body_md at Send (D45)
  origin            TEXT NOT NULL CHECK (origin IN ('retrieval', 'manual')),
  rank              INTEGER,
  included          INTEGER NOT NULL DEFAULT 1,
  attached_at       INTEGER NOT NULL
);
CREATE INDEX idx_chat_context_message      ON chat_context_items(message_id);
CREATE INDEX idx_chat_context_chat_content ON chat_context_items(chat_id, content_id);

INSERT INTO schema_migrations(version, applied_at) VALUES (11, unixepoch() * 1000);
```

- **Sidebar page:** one query for a page of chats by `last_active_at DESC, id`
  (cursor paging, `_cursor.ts`). The count is the head message's `depth + 1`.
  The removed-source flag is an `EXISTS` over
  `chat_context_items LEFT JOIN content` per row of that page, served by
  `idx_chat_context_chat_content`.
- **No per-source index:** nothing purges chats by source (D50).
- **Draft of a chat that does not exist yet:** it stays in renderer memory
  until the first Send creates the chat.
- **Rollback:** the migration only adds tables, so an older build ignores
  them. The runner is forward-only; undoing Stage 2 ships a migration that
  drops the three tables.
- **Privacy (D50):** Disconnect and Clear index leave these tables alone, body
  copies included. CLAUDE.md records the exception next to the Disconnect
  rule.

---

## 3. Settings specification

### 3.1 Stage 1

No new settings. The search backend toggle from the spec is gone (D13). The
semantic search section stays as it is (D17, confirmed by D39): its consent,
2.1 GB download and post-rescan embed loop are unchanged, although search no
longer reads the vectors.

- **Accepted cost:** the section's label no longer describes what search does,
  and 1.9 GB of rerank and query-rewrite models go unused until Stage 2
  decides retrieval.
- **Measured embed cost:** the first embed on this Mac took five ~30-minute
  passes (`main.log:502-530`, 2026-09-13). Since then each post-rescan pass has
  embedded 3 to 52 new documents in about 1 to 8 seconds (`main.log:565-960`).
- **Stage 2 (D60):** new downloads fetch only the embedding model, about
  334 MB, and Settings says so. A Mac that already downloaded all three keeps
  about 1.9 GB of reranker and query-expansion files that nothing runs, since
  qmd never reranks or expands a query (D44). The embed loop keeps running:
  Ask's meaning query reads the vectors.

### 3.2 Stage 4: LLM providers (planned)

Until Stage 4 lands, Ask prefers Tier 1, Anthropic with `ANTHROPIC_API_KEY`
from `.env`, and falls back per the router's gates, with the reason on the
answer (D47, D48). Stage 2 sets no `num_ctx` (D46), so
`llm.local.contextWindowTokens` below is for Stage 4 to revisit.

Stored in `preferences.json` as PREFS_VERSION 5 under `llm`, following
`prefs-store.ts` `mergeDefaults` (unknown or invalid values fall back to the
default; an older file reads as defaults). **Secrets never go in
`preferences.json`:** the OpenRouter key goes through `safeStorage` into
`<userData>/openrouter-key.bin`, the Gmail token pattern.

| Field | Type | Default | Validation |
|---|---|---|---|
| `llm.provider` | `'local' \| 'openrouter'` | `'local'` | enum |
| `llm.local.baseUrl` | string | `http://localhost:11434` (today's `BRIEF_LLM_OLLAMA_URL` default) | `http:`/`https:` URL; loopback host unless open question P1 says otherwise; on save `GET {baseUrl}/api/tags` answers within 3 s |
| `llm.local.model` | string | `llama3.1:8b` | non-empty; present in `/api/tags` (warn, do not block, when missing) |
| `llm.local.contextWindowTokens` | integer | 8192 | 2048 to the model's `context_length` from `/api/show` |
| OpenRouter key | secret (safeStorage) | none | non-empty; `GET https://openrouter.ai/api/v1/key` returns 200 |
| `llm.openrouter.model` | string | none (required when provider is openrouter) | from `GET /api/v1/models`, or typed and matching `^[a-z0-9._-]+/[a-z0-9._:-]+$` |
| `llm.openrouter.dataPolicy` | `{ dataCollection: 'deny' \| 'allow'; zdr: boolean }` | `{ 'deny', true }` | sent as `provider.data_collection` and `provider.zdr` |

**A successful provider switch, without a restart:**

```
 Settings "Save" ─▶ brief:setLlmSettings(candidate)
                     ├─ adapter.validate(candidate)        3 s timeout, AbortSignal
                     │    fail ─▶ return {ok:false, message}; nothing written (rollback = no-op)
                     └─ ok ─▶ write prefs (+ safeStorage key)
                              swap the in-memory LlmConfigSnapshot (one module-level const)
                              broadcast brief:llm-settings-changed {snapshot, seq}
                              toast "Now answering with <provider> · <model>"
```

- **What reinitializes:** only the config snapshot. Providers are plain
  `fetch` calls with no client objects, so nothing else is stateful.
- **In-flight requests:** a stream captures the snapshot when it starts and
  finishes on the old provider. Only new requests use the new one.
- **Renderer:** keeps the snapshot with the highest `seq` (the
  late-reply-overwrites-newer learning from `qmdModels.ts`).
- **`.env`:** still wins in dev, for tests and the `BRIEF_LLM_STUB` path (open
  question P2).
- **Ambiguous rows (D42):** no longer restricted to the local provider. With
  OpenRouter selected, its data policy defaults are the remaining protection.

### 3.3 Stage 2: an LLM entry per feature (D74, D75)

`preferences.json` becomes PREFS_VERSION 5 and gains `llm.features`, one
entry per feature that calls a model. Today that is Ask and Briefs.

| Field | Type | Default | Notes |
|---|---|---|---|
| `llm.features.<id>.provider` | `'anthropic'` or `'local'` | `'anthropic'` | Stage 4 adds `'openrouter'` |
| `llm.features.<id>.modelId` | string or null | null | null means the provider's default: `claude-sonnet-5` or `llama3.1:8b` |
| `llm.features.ask.systemPrompt` | string | the §4.3 prompt | editable, with Reset to default (D75) |

- **Routing:** `resolveRoute` reads the feature's entry instead of a global
  tier: `anthropic` means Tier 1, `local` means Tier 0. The privacy gates
  stay, so `BRIEF_LLM_PERSONAL_LOCAL=1` keeps personal content local and a
  missing `ANTHROPIC_API_KEY` downgrades to local with
  `downgradeReason: 'no-key'`.
- **No env ceiling (D67):** `BRIEF_LLM_TIER` caps nobody and leaves
  `RouterEnv`. `BRIEF_LLM_MODEL_T0`, `_T1` and `_T2` stay as dev overrides,
  and `BRIEF_LLM_STUB` still short-circuits the providers for tests.
- **Briefs:** the worker reads its own entry, so Briefs default to Anthropic
  as well, and the Brief card shows which model wrote it from the
  `generator` already stored on the row.
- **Settings UI:** an "AI" section lists each feature with its provider and
  model, plus the Ask prompt field. Saving goes through `mergeDefaults`, so
  a v4 file reads as defaults and an unknown provider or model falls back.
- **Secrets stay out of preferences:** the Anthropic key is still read from
  `.env`; Stage 4 adds the OpenRouter key through `safeStorage` (§3.2).

---

## 4. Per-feature implementation plan

### 4.1 R2: search backend, resolved as "keep qmd"

**Rationale.** qmd already stores vectors with sqlite-vec in a SQLite index and
answers queries from it (§0, items 1 to 4). A Brief-owned sqlite-vec index
would duplicate the embedding, the storage, and the Disconnect and Clear-index
purges. It would not be faster than qmd's own lookups, and it would cost hours
of re-embedding.

What R2 asked for, answered:

| R2 item | Answer |
|---|---|
| Vector column, dimensions, table | qmd's `vectors_vec` vec0 table in `<userData>/brief/qmd/index.db`, 768 dimensions, cosine; no change to `brief.db` |
| Embedding pipeline | unchanged: qmd `embed()` after each rescan while semantic search is on (`embedUntilDone`, D17, D39) |
| ANN versus exact | sqlite-vec 0.1.9 is exact brute force; qmd scans exactly for collections up to 20,000 chunks and uses vec0 `MATCH … k` above that (`store.js:3270-3330`) |
| Backfill without blocking UI | already built: the qmd utilityProcess embeds in 30-minute passes |
| qmd preserved behind a common interface | qmd is the only engine; `ContentSearcher` stays the seam, and Stage 2 turns it into `SearchBackend` |

### 4.2 R3: search as you type (Stage 1, this branch)

#### Behavior

- **Trigger:** typing, when the trimmed query has 2 or more code points,
  150 ms after the last keystroke. Shorter input closes the dropdown and sends
  nothing. Nothing searches during an IME composition; it searches on
  `compositionend`.
- **Where results show:** the dropdown, on every route except `/search`
  (D18, D30). Expand opens `/search?q=`. On `/search` the dropdown never opens;
  typing updates `?q=` with history replace, and SearchPage owns the results.
- **Enter:** does nothing. The Search button and `searchSubmit.ts` are removed
  (D16, D18).
- **AI Mode card:** removed from both panel modes, and `?ai=1` is ignored. The
  `brief:askAi` handler and preload method stay until Stage 2 (D19).
- **Single flight per surface (D30).** SearchBar and SearchPage each keep at
  most one `brief:search` outstanding. When a reply lands after the input has
  moved on, the reply is dropped and only the newest query is sent. There is no
  coalescing in main.
- **Content leg:** qmd `searchLex` always, even with semantic search on (D14).
- **Query sent to qmd (`toQmdQuery`):**
  - Words shorter than 2 code points are removed; name and topic LIKE queries
    and highlighting keep every word (D32).
  - A finished word containing `@` becomes an exact phrase (`"anna acme
    com"`). When that word is last with no trailing space, it becomes plain
    prefix terms instead (`anna ac`) (D20).
  - If nothing is left, the qmd legs are skipped and contacts and topics still
    render.
- **Legs:** the content qmd search goes out first, then the LIKE name query;
  the contacts qmd search goes out in the same tick unless name matches already
  fill the group (D25, amended at the ship review). The topic query runs
  meanwhile.
- **Contacts leg over-asks (D29).** It asks qmd for `CONTACTS_QMD_LIMIT`
  (500), so qmd considers the top 5,000 matches before keeping contact
  documents, then trims to 8 after the name-match merge.
- **Path-only hits are shown (D33, reversed at the ship review).** qmd also
  matches file paths, so a word found only in a path (`imessage`, a hash
  fragment) lists documents without it. Content asks qmd for
  `CONTENT_OVERFETCH` (2) times the limit, for Calendar collapse only.
- **Rescans:** main emits `brief:search-index-state { updating, seq }` when
  `rescanSearchIndex`, `forget()` or `resetSearchIndex` starts, and in
  `finally` when it ends. While `updating`, the surface keeps the last results
  and a status line above them shows "Updating search index…", also while the
  first reply is pending. There is no getter, it is a single flag,
  and nothing re-runs the query when the rescan ends (D31, known limitation).
- **Results replace atomically:** previous rows stay on screen until the reply
  for the newest query lands.
- **Excerpt:** each content row's snippet is `excerptAround(body_md, terms,
  240)`, matching exact lowercase substrings (D34). `terms` are the words qmd
  searched, `queryTerms(q')` without one-letter parts or NOT-phrase words, so
  none of them anchors the window or marks every "a". Only that window crosses
  IPC, and the row shows two lines (`line-clamp: 2`). A title-only hit shows
  the start of the body or the preview. This closes accepted shortcut
  `4c178606` (D21).
- **Counts:** at most 8 rows per group on both surfaces, no minimum, no score
  (D27).
- **Removed:** the hybrid branch of the worker's search case,
  `SearchContentMode`, `SearchResults.contentMode`, `QmdClient.mode` and
  `data-content-mode` (D24).

#### Data flow

```
 keystroke ─▶ SearchBar (not on /search) or SearchPage (on /search)
                trimStart · ≥2 code points · no IME composition · 150 ms debounce
                single flight: one request outstanding, newest query wins      (D30)
                 │ brief:search(q)
                 ▼
 main ── search(db, q, { content: qmdClient })
          ├─ LIKE contacts by name ┐
          ├─ LIKE topics by name   ├─ run while qmd works
          ├─ toQmdQuery(q)         ┘   drop words <2 code points (D32); last @ word → prefix terms (D20)
          │     '' ─▶ skip both qmd legs
          ├─ qmdClient.searchContent(q', limit × 2)     ┐ dispatched together (D25)
          └─ qmdClient.searchContacts(q', 500)          ┘ over-ask (D29); skipped when names fill the group
                     │ postMessage {type:'search'}
                     ▼
          qmd utilityProcess: store.searchLex(query, {collection, limit})
             FTS5 porter unicode61 over filepath/title/body; top limit × 10, then collection filter
             no model; update() and forget() block this loop
                     │ qmd:// paths + scores
                     ▼
 main ── join body_md_path / doc_path
          collapseCalendarSeries → merge contacts after name matches → trim to 8
          excerptAround(body_md, queryTerms(q'), 240)               (D21, D34)
                     │ SearchResults { contacts, topics, content, contentStatus }
                     ▼
 renderer ─ drop a reply whose query is no longer the newest · keep last rows · render
            brief:search-index-state → "Updating search index…" in the status line above the rows
```

#### Single flight per surface (goes into `SearchBar.tsx` as a comment)

```
 per surface (SearchBar dropdown, SearchPage), independent:

   idle ─────────── debounced q1 ─────────────▶ outstanding(q1)
   outstanding(q1) ─ input becomes q2, q3 ─────▶ outstanding(q1), newest = q3
   reply(q1) lands ── newest ≠ q1 ─────────────▶ drop reply, send q3 → outstanding(q3)
   reply(q3) lands ── newest = q3 ─────────────▶ render, idle
   route change / unmount ─────────────────────▶ drop any reply, idle
```

#### UI copy

| State | Copy | Behavior |
|---|---|---|
| fewer than 2 characters | dropdown closed; `/search` shows "Type at least 2 characters to search" | no IPC |
| first reply pending, nothing on screen | "Searching…" | existing |
| reply pending with results on screen | none | previous rows stay until the reply lands (no indicator, D26) |
| no content matches | "No matching content" | existing copy |
| index not built | "Search index is rebuilding" | existing copy; stays until the query changes (D31) |
| worker failed | "Search is unavailable" | existing copy; contacts and topics still render |
| rescan running | "Updating search index…" under the last results | from `brief:search-index-state` |
| embedding model not loaded | not applicable | search never loads a model (D14) |

#### Latency

Not measured (D26, accepted shortcut `dec-b1ae0a7f`; confirmed by D40 after the
outside voice challenged it).
The debounce is a fixed 150 ms after the last keystroke and the minimum is 2
code points. There is no probe, no e2e budget, no Debug readout, and no
indicator while results are on screen. The outside voice's sqlite3
measurements (§0, items 4 and 5) put whole words at about 5 ms per leg, and
D32 removes the 274 ms one-letter shape; in-app latency (IPC, worker, render)
is unverified. §13 lists the upgrade.

#### Result counts and scores

Every group shows at most 8 rows, in the dropdown and on `/search`
(`DEFAULT_PER_GROUP_LIMIT`, unchanged). There is no minimum: a query matching
2 rows shows 2, and zero shows the existing empty copy. Rows keep qmd's BM25
order. No score is shown (D27, accepted shortcut
`dec-deeb04e2`).

#### Edge cases handled

- A pasted long query: `search()` keeps the first `MAX_TERMS` (16) words, so
  the LIKE queries stay under SQLite's expression depth limit, and qmd
  sanitizes each term. An FTS5 syntax error becomes zero hits (existing
  `isFtsSyntaxError` in the worker).
- A held key: the debounce collapses the repeats, and single flight keeps one
  request outstanding per surface.
- One-letter words in a sentence ("a", "I"): dropped from the qmd query (D32).
- A query made only of path words ("gm", "imessage"): rows that match only
  through their file path are shown (D33, reversed at the ship review).
- Clear index while typing: the reply says "Search index is rebuilding". It
  stays until the query changes (D31).
- Disconnect while typing: `forget()` sets `updating`. A result from the wiped
  source can show until `forget()` completes (the window accepted in
  `dec-19f046f5`).
- A worker crash mid-typing: `unavailable`, and the next query reforks.
- A failed `brief:search`: the status line, or the empty state when no rows are
  on screen, says "Search is unavailable"; the next query clears it.
- A route change with a reply outstanding: the surface unmounts or the
  dropdown closes and forgets its rows, and the reply is dropped.
- A body with `\x01` or `\x02` bytes, a match next to an emoji (surrogate
  pair), CJK text, a 256 KB body: covered by `excerptAround` tests.

#### Known limitations (decided, not bugs)

- **Stemming gap while typing (D28).** A half-typed word whose prefix is not
  a stored stem ("meeti", "meetin") returns no content for those keystrokes.
- **No refresh after a rescan (D31).** An "indexing" answer or pre-rescan rows
  stay until the query text changes. A surface mounted mid-rescan shows no
  hint, and overlapping rescans can clear the hint early.
- **Exact-substring highlight (D34).** Hits qmd found through accent folding
  or stemming ("joao" for "João", "meetings" for "meet") show an unhighlighted
  excerpt from the start of the body.
- **Path-only hits are shown (D33 reversed).** A word found only in a file path
  lists documents without it. The recorded fix is in TODOS.md.
- **One CJK character does not search.** The 2-code-point minimum blocks a
  one-character name such as 王. TODOS.md.

#### Files

- **Renderer:** `SearchBar.tsx` + test, `SearchResultsPanel.tsx` + test,
  `SearchPage.tsx` + test, `lib/searchSubmit.ts` (deleted), `styles.css`
  (all under `src/renderer/src/`).
- **Preload:** `src/preload/index.ts`, `global.d.ts`.
- **Main:** `qmd-client.ts` + test, `qmd-worker.ts` + test, `qmd-protocol.ts`,
  `index.ts` (all under `src/main/`).
- **DB and shared:** `src/db/search.ts` + test, `src/shared/markTerms.ts` +
  test, `src/shared/termMatch.ts` + test (new), `src/shared/types.ts`.
- **E2E:** `increment-3.spec.ts`, `increment-5.spec.ts`,
  `qa-real-qmd-models.spec.ts`.
- **Docs:** the files in task T9.

#### Ship review changes (2026-09-15)

The /ship pre-landing review (seven specialist passes, a red team and an
adversarial pass) changed Stage 1 before it landed:

- **D33 reversed:** no path-only filter. Its tolerant substring match dropped
  real hits qmd matched through porter stemming (`planning` for "plan"), curly
  apostrophes, national phone forms and card dates, and emptied the page for a
  folder-name word (`imessage`: none of qmd's top 32 held the word). A read-only
  probe of the live index showed qmd's top 32 already contain the word for
  notes, calendar, mail, gmail, com, md and gm. Content over-asks 2x again.
  `termMatch.ts` and the `contactIds` option are gone.
- **D25 amended:** the contacts qmd search is not sent when LIKE name matches
  already fill the group (measured 40 to 60 ms of wasted FTS per keystroke).
- **Status line:** one polite live region above the rows, outside the listbox,
  says "Updating search index…" (also before the first reply) or "Search is
  unavailable" when the newest search failed, instead of "Searching…" forever.
- **Settings copy** no longer promises results by meaning (D14).
- **Correctness:** a route change forgets the dropdown's rows; the bar's own
  `?q=` replace no longer undoes a keystroke typed while it renders; at most 16
  words reach the LIKE queries and qmd; a dotted word loses its one-letter
  parts; highlight terms skip one-letter parts and NOT-phrase words; a throwing
  `brief:search-index-state` send never skips a rescan or a purge.
- **Cleanups:** `useSearchFlight` holds both surfaces' single flight;
  `excerptAround` lost its unused length parameter and lower-cases natively when
  indices line up; `createSingleFlight` requires its failure callback.
- **Deferred to TODOS.md:** one-character CJK search, combobox semantics, a
  worker-side path check with qmd's tokenizer.

### 4.3 R4: Ask (Stage 2, reviewed)

**Approach.** A full-page `/ask` route (`/ask/:chatId` for a saved chat). qmd
only finds sources (D44); the answer is always an LLM call through
`src/llm/router.ts`. Main builds every prompt from Brief's own rows, streams
it, and saves the chat as it goes (D49). Chats storage and the sidebar ship in
the same stage (D43, §4.4).

```
 composer (question) ─ Enter on a new chat, or "Find more sources" on a follow-up
     │ brief:ask-retrieve
     ▼
 main ── toRetrievalQueries(q)                                                  (D44)
     │     lex: content words ANDed, then one list per word (at most 6)
     │     vec: the question on one line
     ├── qmdClient.retrieve(lex, vec, 16) ──▶ qmd worker
     │        store.search({queries, collections: [briefContent], rerank: false})
     │        vec dropped when semantic search is off or an embed() runs          (D59)
     │        path-only hits dropped, re-asked with a doubled limit when short    (D69)
     │        ◀── paths + scores, meaning used | off | busy-embedding
     ├── loadSourceEntries(db, paths, {limit: 8, exclude: ids already in the chat}) (D45, D61)
     ▼
 review screen: source cards with Remove · "Add source" (keyword search, single flight, D30)
                "Already in this chat" · retrieval state line
     │ Send (question + chosen content ids)
     ▼
 main ── tx: chat on first Send · user message · context items (entry snapshots) · head · last_active_at
     ├── assistant message (streaming, '')
     ├── prompt: system + head-branch turns, each user turn with the sources it attached (D45, D55)
     ├── context = mostRestrictiveContext(every included source on the head branch)  (D48)
     ├── router.stream({feature: ask entry, context}) → route {tier, model, downgradeReason} (D74, D48)
     │      one retry before the first token on 429 / 529 / 5xx / network        (D56)
     │      Anthropic: cache_control on the newest user turn                     (D62)
     │ deltas
     ▼
 buffer ── every 50 ms: brief:chat-delta {chatId, messageId, offset, text, seq}  (D63)
        ── every 500 ms or 400 characters: UPDATE chat_messages.content          (D49)
 done ──── citations checked (unknown ids → plain text) · status · finish · usage · final flush
     ▼
 renderer ── getChat on open, which serves the live text while streaming (D64) · applies a delta at its offset
             (older ones skipped, a gap refetches) · splitCitations on the tail only (D52, D63)
```

**Retrieval (D44):**
- **Query words:** a content word has 3 or more letters or digits and is not
  in an English stopword list. Quotes, a leading `-` and newlines are removed;
  qmd's `structuredSearch` throws on a newline. A CJK run stays whole.
- **List order:** the all-words list goes first, so it carries qmd's 2x
  weight, then one list per content word, at most 6. A question with no
  content words sends no keyword list.
- **Meaning query:** the question on one line, sent only when semantic search
  is on and no `embed()` is running in the worker (D59). In the second case
  the review screen says "Meaning-based matching is busy indexing, showing
  keyword matches".
- **Limit:** qmd is asked for 16 hits, so Calendar collapse still fills 8
  sources. Eight sources per retrieval is fixed (A3). Superseded: the count is
  now a Settings maximum and a relevance cutoff (D78, openspec/changes/archive/2026-09-22-unified-hybrid-retrieval/).
- **Path-only hits are dropped here (D69).** The worker checks each hit's
  indexed title and body with qmd's own tokenizer in an in-memory FTS5
  table, the fix recorded at `dec-bfd128a3`, and re-asks with a doubled
  limit when the page runs short. Search keeps showing them, so D33 stays
  reversed there. `candidateLimit` stays qmd's default of 40 (D70).
- **qmd never reranks, expands a query or answers.** `rerank: false` always,
  and a test pins that the reranker and query-expansion models never load.
- **States:**
  - `indexing` says "Search index is rebuilding".
  - `unavailable` says "Search is unavailable".
  - A rescan shows "Updating search index…" from `brief:search-index-state`.

  Send stays allowed in all three, and the answer is labeled "No sources from
  your data".

**Source entries (D45).** Each source goes whole: main reads the row, its
linked contacts with their identifiers, its topic hints and Calendar's
`metadata_json`, and shortens nothing.
- **Left out:** the raw `body` (only `body_md` reaches a prompt), `preview`
  (it repeats the body), `body_md_path`, and `created_at`/`updated_at`.
- **Format:** every value is collapsed to one line after a label, and only
  lines with a value are written.

**System prompt.** This text ships as the default of the Ask entry's prompt
field in Settings, where it can be edited, with Reset to default (D75):

```
You are Brief. You answer questions about the user's own messages, notes, mail
and meetings, using only the sources provided in <source> blocks. If the
sources do not contain the answer, say that plainly. After each sentence that
uses a source, cite it as {{cite:ID}}, copying that source's Id line exactly.
Never invent names, dates or events. Be concise.
```

**Source block.** Plain tags, as an accepted shortcut (D55,
`dec-c35973b0`):

```
<source>
Id: content:gmail:18f3a9c2b1d4e5f6
Source: gmail
Date: 2026-09-01 14:03 -04:00
Title: Q3 launch sync
Thread: gmail:thread-7c4e0091
Context: work
Participants: Anna Lopez <anna@example.com>
Link: https://mail.google.com/mail/u/0/#all/18f3a9c2b1d4e5f6
Topics: Q3 launch
Status: not-downloaded          (only when body_status is not ok)
Location: Room 4                (Calendar metadata, one labeled line per field)
---
…the whole body_md…
</source>
```

Citations keep raw content ids (D37, `dec-b482c1c1`). Today the longest id is
102 characters, and none contains `}`.

**Message array:**

```
[ system,
  { user:      "<source>…sources attached on turn 1…</source>\n\nQuestion: turn 1" },
  { assistant: "turn 1 answer" },
  { user:      "<source>…sources first attached on turn 2, if any…</source>\n\nQuestion: turn 2",
    cacheBreakpoint: true },                                  // Anthropic only (D62)
  … ]
```

- **Turn order:** head-branch turns go in order. Each source is sent once, in
  the turn that attached it (D61). An item set to `included = 0` stays out of
  every later prompt.
- **Unfinished answers:** a cancelled, failed or interrupted answer goes back
  as its partial text, or `(no answer)`, so the roles alternate.
- **No size check (D46, accepted shortcut `dec-2ee08101`):** there is no
  token estimate and no `num_ctx`. On Tier 0, a prompt past Ollama's window
  loses its start without an error. A cloud prompt that is too long fails with
  the provider's message.

**Routing (D48).**
- **D42 lands first.** `resolveTier` no longer forces `ambiguous` to Tier 0;
  `router.test.ts`, `qa-real-llm.spec.ts:269`, the meeting-Brief rule
  `dec-e5d40963` and the docs change with it. Briefs route the same way.
- **Provider.** Ask uses its Settings entry, Anthropic by default (D74,
  §3.3), and `BRIEF_LLM_TIER` caps nobody (D67).
- **Context.** The context is
  `mostRestrictiveContext` over every included source on the head branch, so
  personal plus work routes like personal and stays local only with
  `BRIEF_LLM_PERSONAL_LOCAL=1`.
- **Label.** Each answer shows its model and tier ("claude-sonnet-5 ·
  Tier 1"). When the router downgraded, the label adds the reason
  ("llama3.1:8b · Tier 0 · no Anthropic key").

**Models (D54).**
- **Defaults:** `claude-sonnet-5` (Tier 1) and `claude-opus-5` (Tier 2); env
  overrides win.
- **No fixed output cap.** Anthropic requires `max_tokens`, so each call sends
  the model's maximum output. Because the cap lived in the shared router,
  Briefs lose it too. Ollama gets no `num_predict`.
- **Cut-off label:** a stop at the maximum shows "Answer cut off at the length
  limit".
- **A refused request (D68):** when a provider rejects the call because the
  input plus the requested output exceeds its window, the message shows the
  provider's text with Retry. Nothing is estimated and nothing shrinks
  automatically (D46).

**Behaviors R4 lists:**

| Behavior | How |
|---|---|
| Streaming | `router.stream()`; main batches deltas every 50 ms and saves every 500 ms or 400 characters (D49, D63) |
| Follow-ups | Enter sends a new user turn on the head branch with every earlier included source; "Find more sources" retrieves for the new question first, skipping sources already in the chat (D61) |
| Add sources manually | "Add source" searches with the search bar's keyword path in its own single flight surface (D30) and attaches a snapshot; a repeat is refused (D61) |
| Full history each turn | head-branch turns in order, sources whole, no size check (D45, D46) |
| Remove a source | before Send: the card leaves the set; on a later turn: `included = 0`, the copy stays in the chat |
| Edit a prior message and regenerate | edit creates a sibling user message under the same parent and a new answer; Regenerate creates a sibling answer; the head moves; a "‹ 2/3 ›" switcher on messages with siblings sets the head |
| Copy | the assistant text with each citation rendered as its source title |
| Stop | `brief:ask-cancel` aborts the request; status `cancelled`, partial text kept |

**Failures (D56):**

| Case | Behavior |
|---|---|
| 429, 529, 5xx or a network drop before the first token | one retry after Retry-After (at most 10 s), then status `error` with the provider's message and Retry |
| Any failure after the first token | status `error`, partial text kept, the provider's status and message, Retry (no automatic retry) |
| Other 4xx before the first token | status `error`; a 401 says "Anthropic rejected the API key in .env" |
| Ollama refused the connection | "Ollama is not running on this Mac", Retry |
| No first token in 30 s (local) or 20 s (cloud) | status `error`, "The model did not respond", Retry |
| Prompt too long | the provider's message as is (D46); Ollama truncates silently |
| A stop at the model's maximum output | finish `length`, "Answer cut off at the length limit" |
| Citation to an id not sent | rendered as plain text; the message notes "Some citations were removed" |
| No sources | the answer is labeled "No sources from your data" |

**Answer states:**

| State | Shows |
|---|---|
| streaming | text as it arrives, Stop |
| complete | model label (and downgrade reason), Copy, Regenerate |
| complete, finish `length` | "Answer cut off at the length limit" under the text |
| cancelled | "Stopped", partial text, Regenerate |
| error | the error, partial text, Retry |
| interrupted | "Interrupted", partial text, Regenerate |

**Edge cases handled:**
- **Double Send or a held Enter:** Send is disabled while a request is in
  flight or the chat streams, and main refuses a Send on a streaming chat.
- **A window reload or route change mid-answer:** main keeps streaming, and
  the reopened chat reads the row, then applies deltas from its offset.
- **The app quits or crashes mid-answer:** boot marks `streaming` rows
  `interrupted`, and the message shows its partial text and Regenerate.
- **A chat deleted while streaming:** its request is aborted before its rows
  go.
- **A source's row changes or is deleted after it was attached:** the chat
  keeps its copy (D50). A deleted row puts a dot on the chat in the sidebar
  and "No longer in Brief" on its card, and its chip opens `/content/:id`,
  which shows its not-found state.
- **A hit whose row was deleted between qmd and the join:** it is skipped.
- **The API key removed between turns:** each answer carries its own route
  label.
- **Clear index during retrieval:** `indexing`.

**Files:**
- **Router:** `src/llm/router.ts` + test, `src/llm/providers/{types,anthropic,ollama}.ts` + tests.
- **Shared:** `src/shared/{context,citations,types}.ts` + tests.
- **qmd:**
  - `src/main/qmd-{worker,protocol,client}.ts` + tests, `src/main/qmd-fixture-integration.test.ts`.
  - `src/main/qmdModels.ts` + test, `SemanticSearchSection.tsx`.
- **Ask:** `src/ask/{queries,sources,prompt}.ts` + tests.
- **Chats:** `src/db/migrations/011_chats.sql`, `src/db/chats.ts` + test, `src/db/migration.test.ts`, `src/db/disconnect.test.ts`.
- **Main:**
  - `src/main/ipc/{ask,chats}.ts` + tests.
  - `src/main/index.ts`: handler registration, boot sweep, `brief:askAi` removed.
  - `src/preload/index.ts`, `global.d.ts`.
- **Renderer:**
  - `pages/AskPage.tsx` + test.
  - `components/ask/{Composer,SourceReview,SourceCard,AnswerMessage,BranchSwitcher}.tsx` + tests.
  - `components/ChatsColumn.tsx` + test.
  - `App.tsx` (routes and sidebar), `components/BriefCard.tsx` (citations import), `styles.css`.
- **Briefs:** `src/db/briefs.ts` (context and citations imports).
- **E2E:** `e2e/qa-real-llm.spec.ts`, `e2e/increment-5.spec.ts`.
- **Docs:** `CLAUDE.md`, `docs/ARCHITECTURE.md`, `docs/VOCABULARY.md`, `TODOS.md`.

### 4.4 R5: Chats (Stage 2, reviewed)

**Approach.** Brief's own tables (§2.2), not lossless-claw (§0, item 6), built
in Stage 2 (D43). "Lossless" becomes testable guarantees.

**What reopening a chat restores:**

| Restored | Stored in |
|---|---|
| every human and assistant turn, including edited and regenerated branches | `chat_messages` with `parent_id`; nothing is updated in place except a streaming message's `content`, `status` and usage |
| every source entry as it was attached | `chat_context_items.entry_json` and `body_snapshot`, never re-read from `content` |
| unsent composer text | `chats.draft`, saved 500 ms after typing stops and on window blur (a chat not yet sent keeps its draft in memory) |
| the message the user was viewing | `chats.view_anchor_message_id`, saved on scroll idle; restored with Virtuoso `initialTopMostItemIndex` |
| timestamps of every turn | `created_at`, `updated_at` |
| provider, model, tier, downgrade reason and usage per answer | the assistant message's columns |

**Lifecycle and crash recovery:**

```
 Send ─▶ tx: insert user message + context items, head, chats.last_active_at
      ─▶ insert assistant message (status streaming, content '')
      ─▶ stream: deltas buffered in memory
             every 50 ms  brief:chat-delta {offset, text, seq}               (D63)
             every 500 ms or 400 characters  UPDATE content                 (D49)
      ─▶ done: status complete, finish, usage and cache tokens, final flush, brief:chat-state
 cancel ─▶ status cancelled, partial content kept
 error  ─▶ status error, error text, partial content kept
 boot   ─▶ UPDATE chat_messages SET status = 'interrupted' WHERE status = 'streaming'
 delete ─▶ abort the chat's request, then delete the chat (cascade)
```

- **Chat state is derived, not stored:** `streaming` while any message
  streams, `interrupted` when the head message is interrupted, otherwise
  `idle`.
- **No chat is ever marked "complete".** A chat stays open for follow-ups.
- **What survives a crash:** everything up to the last flush. The interrupted
  message shows its partial text and Regenerate.

**Sidebar (D51):**
- **The list:** a "Chats" group under the existing nav in `App.tsx`, newest
  first by `last_active_at`, cursor-paged and virtualized once it passes 50
  rows. Each row shows the title, a relative time, the head-branch message
  count, and a spinner while it streams.
- **New chat:** a button that opens `/ask`. A chat row is created on the first
  Send, not on opening `/ask`.
- **Rename:** inline; sets `title_is_custom`.
- **Delete:** a confirmation dialog, then a cascade delete.
- **Removed sources:** a dot when a context item's content row is gone.

**Disconnect and Clear index (D50).** Saved chats keep everything, body copies
included. This is a deliberate exception to CLAUDE.md's rule that mail left
readable after a Disconnect is a privacy bug, and CLAUDE.md gets a carry-over
saying so. Deleting a chat removes its copies.

**Open question (after Stage 2):**
- **C3 Long chats:** whether to port lossless-claw's DAG summarization idea
  (MIT). Summaries would be an LLM call through the router, at the tier the
  chat's context allows.

### 4.5 Requirement ambiguities and resolutions

| # | Requirement | Ambiguity | Resolution |
|---|---|---|---|
| 1 | R3 | 150 ms debounce inside a 200 ms end-to-end p95 leaves 50 ms | not measured (D26, D40, accepted shortcut) |
| 2 | R3 | "ranked by vector similarity" | keyword BM25 order from qmd (D14); no score shown (D27) |
| 3 | R3 | "minimum of 5 and maximum of 20 results" | 8 per group, no minimum (D27, accepted shortcut) |
| 4 | R3 | "embedding model not yet loaded" state | not applicable: search loads no model (D14) |
| 5 | R2 | "replacing QMD file scanning" | premise wrong (§0); qmd kept (D13) |
| 6 | R1 | search backend toggle | removed (D13) |
| 7 | R1 | "local base URL reachable" but not necessarily local | open question P1: loopback only, or a remote Ollama with an explicit warning that data leaves the Mac |
| 8 | R1 | where the OpenRouter key lives | `safeStorage`, never `preferences.json` (§3.2) |
| 9 | R4 | "no truncation without warning" versus Ollama's silent front truncation | no check (D46, accepted shortcut); Anthropic is the default (D47) and every answer names its model (D48) |
| 10 | R4 | N fixed or configurable | 8, fixed (D44) |
| 11 | R5 | "which lossless-claw primitives" | none can load (§0); own tables (§2.2) |
| 12 | R5 | "complete versus in progress" | derived state `idle / streaming / interrupted`; no "complete" (§4.4) |
| 13 | R5 | snapshots after Disconnect | kept, and kept through Clear index (D50) |
| 14 | R6 | five agents A to E, one for sqlite-vec | Stage 1 built serially (D35); Stage 2 lanes in §16 |

---

## 5. Agent workstream table

**Stage 1 was built serially in one worktree** (D35) and shipped. Stage 2
runs in the lanes of §16; the agents below own those lanes.

| Agent | Workstream | Files owned | Blocked by | Delivers to |
|---|---|---|---|---|
| S1 | Stage 1 Search (shipped, v1.4.0.0) | every Stage 1 file in §4.2 "Files" | nothing | shipped |
| K0 | Stage 2 contracts (T10) | `src/shared/types.ts`, `src/preload/index.ts`, `src/preload/global.d.ts` | nothing | every Stage 2 agent |
| R2 | Router: D42, streaming providers, retry, defaults, caching (T11, T12) | `src/llm/**`, `src/shared/context.ts`, `src/db/briefs.ts` (context loop) | K0 | A2 |
| D2 | Citations module and Chats storage (T13, T16) | `src/shared/citations.ts`, `components/BriefCard.tsx`, `src/db/briefs.ts` (citation import), `src/db/migrations/011_chats.sql`, `src/db/chats.ts`, `src/db/migration.test.ts`, `src/db/disconnect.test.ts` | K0 | A2, U2 |
| Q2 | qmd job queue, retrieval, model downloads (T14, T15) | `src/main/qmd-{worker,protocol,client}.ts`, `src/main/qmd-fixture-integration.test.ts`, `src/main/qmdModels.ts`, `components/SemanticSearchSection.tsx` | K0 | A2 |
| A2 | Ask core and IPC (T17, T18) | `src/ask/**`, `src/main/ipc/{ask,chats}.ts`, `src/main/index.ts` | R2, D2, Q2 | U2, E2 |
| U2 | Ask page, Chats sidebar and the AI Settings section (T19, T20, T23) | `pages/AskPage.tsx`, `components/ask/*`, `components/ChatsColumn.tsx`, `components/AiSettingsSection.tsx`, `App.tsx`, `styles.css`, `src/main/prefs-store.ts` | K0 (typed mocks); R2 for the feature entry shape; A2 to wire | E2 |
| E2 | Real-model e2e and docs (T21, T22) | `e2e/qa-real-llm.spec.ts`, `e2e/increment-5.spec.ts`, `CLAUDE.md`, `docs/**`, `TODOS.md` | A2, U2 | ship |
| F4 | Provider Settings and OpenRouter (Stage 4) | `src/main/prefs-store.ts` (v5), `src/main/llmSecrets.ts`, `src/llm/providers/openrouter.ts`, `components/LlmSettingsSection.tsx`, `src/main/ipc/llmSettings.ts` | Stage 2 merged; Stage 4 review | ship |

The spec's agents map as follows:

| Spec agent | Covered by |
|---|---|
| A (Settings) | F4 (Stage 4) |
| B (sqlite-vec) | retired |
| C (Search UI + QMD adapter) | S1 |
| D (Ask) | K0, R2, Q2, A2, U2 |
| E (lossless-claw and Chats) | D2 and U2, on Brief's own tables |

**Integration points:**
- **IPC handlers:** new handlers live in `src/main/ipc/{ask,chats}.ts`. The
  2,681-line `src/main/index.ts` only registers them, runs the boot sweep and
  loses `brief:askAi`, and only A2 edits it.
- **`src/shared/types.ts`:** every agent reads it; only K0 writes it, first.
- **`src/db/briefs.ts`:** R2 edits the `getBriefInputs` context loop and D2
  the citation import. Merge D2 first.

---

## 6. Risk register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| 1 | In-app search latency (IPC, worker, render) is slower than R3's 200 ms, or regresses later; rescans also block the worker (~4 s `update()`) | Medium | High: laggy typing, noticed only by use | sqlite3 timings of the keyword path are single-digit ms for words (§0, item 4); D32 removes the slowest shape; single flight (D30); rescan hint; no in-app measurement (D26, D40) |
| 2 | Keyword quirks of qmd's index show only on the real corpus (stemming gaps, path matches, contacts starvation), and the fixture corpus is too small to catch them | High | Medium: odd or empty results while typing | D29 fixes the starvation with a regression test; path matches are shown (D33 reversed at the ship review); D28 is a known limitation; e2e keeps the half-typed email flow |
| 3 | A Tier 0 Ask prompt passes Ollama's window and silently loses its instructions and first sources (D46) | Medium: only when Ask falls back to Tier 0 | High: a wrong or uncited answer with no error | Anthropic is the default (D47); every answer names its model and why it downgraded (D48); upgrade path in §13 (`dec-2ee08101`) |
| 4 | With D42 in Stage 2, `ambiguous` rows (77% of content, often mixing personal and work mail) reach Anthropic whenever a key is set | Certain in Stage 2 (D48) | High: mail leaves the Mac through Tier 1/2 | explicit user decisions (D42, D48); the model label shows where each answer ran; Stage 4 adds OpenRouter's data policy defaults (§3.2). **`BRIEF_LLM_PERSONAL_LOCAL` does NOT cover a mixed prompt** — see risk 12 |
| 12 | `BRIEF_LLM_PERSONAL_LOCAL=1` does not fire when a prompt mixes `personal` and `ambiguous` sources: `mostRestrictiveContext` folds them to `ambiguous` and `cloudDowngrade` gates on `personal` exactly, so the personal body goes to Anthropic. `chats.routing_context` then pins the chat there for good | Certain, whenever the flag is set and a Calendar row joins a personal one | High: the one privacy switch silently fails on an ordinary question | accepted at the v1.5.0.0 ship, `gstack-shortcut(dec-f0934331)` at `src/llm/router.ts` and `src/shared/context.ts`; the flag is opt-in and off by default, so a profile that never sets it sees exactly the D42/D48 behavior chosen above; fix recorded in TODOS.md P1 |
| 5 | Saved chats keep full copies of mail after Disconnect and Clear index (D50) | Certain | Medium: readable mail from a disconnected account stays in `brief.db` | explicit user decision; CLAUDE.md records the exception next to the Disconnect rule; deleting a chat removes its copies |
| 6 | A source's text steers the answer or ends its `<source>` block early (D55) | Low | Medium: a misleading answer; Ask has no tools | citations are checked against the ids sent; upgrade path in §13 (`dec-c35973b0`) |
| 7 | An Ask regression passes because e2e runs only on real models and checks shape (D57, D58) | Medium | Medium: a broken flow found by use | unit tests cover every path with injected providers and clocks; upgrade paths in §13 |
| 8 | Cost grows with long chats: whole sources re-sent on every follow-up, no output cap (D45, D46, D54) | Medium | Medium: Anthropic bills per token | what actually bounds it: 8 sources per retrieval and repeats skipped (D61), with usage and cache tokens stored on every answer. Prompt caching (D62) helps only quick follow-ups: entries expire on a short idle and a cache write costs more than plain input (D72) |
| 10 | Briefs run unattended on Anthropic by default (D74), one call per entity with activity in the 30-day window | Medium | Medium: cost with nothing on screen | the Brief card shows the model that wrote it; the Briefs entry in Settings switches back to local; the hourly sweep still skips unchanged input |
| 11 | Chat copies grow without any bound (D50, D65) | Medium | Low to Medium: brief.db grows with chat history | D61 stops duplicates inside a chat, and deleting a chat frees its copies; a retention rule was declined (D37) |
| 9 | Retrieval waits behind a rescan, since `update()` is synchronous (D59) | Medium | Low: a pause of about 4 s | the job queue removes overlap; the review screen shows "Updating search index…" |

---

## 7. What already exists

| Need | Existing code | Used how |
|---|---|---|
| Keyword search on the index | qmd worker `searchLex` path | Stage 1: reused; hybrid branch deleted |
| Debounce and minimum characters | pre-Inc-14 `SearchBar.tsx` at commit `07a036d` | Stage 1: restored without its latency probe (D26, D40) |
| Stale reply guards | `latestQueryRef` (SearchBar), `cancelled` (SearchPage) | Stage 1: single flight per surface |
| Highlighting without regex from input | `markTerms`, `queryTerms`, `excerptAround` (`markTerms.ts`) | Stage 1: excerpts; Stage 2: source card excerpts |
| Email address queries | `toQmdQuery` (`search.ts`) | Stage 1: last-token rule and per-word minimum |
| Retrieval for LLM callers | qmd `store.search({ queries, rerank: false })` → `structuredSearch` | Stage 2: Ask retrieval (D44) |
| Worker lifecycle and requests | `UtilityClient`, `QmdClient`, `qmd-protocol.ts` | Stage 2: one `retrieve` request and the job queue (D59) |
| Hit-to-row join, Calendar collapse | `joinContentHits`, `collapseCalendarSeries` (`src/db/search.ts`) | Stage 2: `loadSourceEntries` |
| Rescan hint | `brief:search-index-state` (`searchIndexState.ts`) | Stage 2: the review screen's state line |
| Keyword search for manual picks | `brief:search`, `useSearchFlight` | Stage 2: "Add source" |
| Seq-stamped main to renderer events | `searchIndexState.ts`, `qmdModels.ts` | Stage 2: chat delta, state and list events |
| LLM routing and privacy gates | `src/llm/router.ts` `complete()` | Stage 2: `resolveRoute`, `stream()`; Briefs keep `complete()` |
| Citations | `CITE_RX` (twice), `extractCitationIds`, `renderOverview`, `CitationChip` | Stage 2: one `src/shared/citations.ts` (D52) |
| Context aggregation | the `getBriefInputs` loop (`briefs.ts:736`) | Stage 2: `mostRestrictiveContext` (D48) |
| Content detail | `/content/:id`, `openContent.ts` | Stage 2: the citation chip target |
| Migrations, noun-scoped DB modules, cursor paging, virtualized lists | `src/db/migrations`, `src/db/*.ts`, `_cursor.ts`, react-virtuoso | Stage 2: `011_chats.sql`, `chats.ts`, the Chats sidebar |
| Real-model e2e harness | `e2e/qa-real-llm.spec.ts` `bootElectron` | Stage 2: Ask flows (D57) |
| Versioned preferences, safeStorage secrets | `prefs-store.ts` `mergeDefaults`, Gmail token cipher | Stage 4 |

---

## 8. NOT in scope

| Item | Why |
|---|---|
| sqlite-vec backend, backend toggle, `vectors.db`, FTS5 in `brief.db`, Ollama embeddings | retired by D13: qmd already provides them |
| Enter in the search bar | LLM answers live on `/ask` (D16) |
| Main-side search coalescing, a second read-only qmd worker | replaced by renderer single flight (D30) |
| Shorter-prefix retry, re-running after a rescan, accent- and stem-tolerant highlighting | declined (D28, D31, D34) |
| qmd rerank, query expansion, or qmd writing any part of an answer | never: qmd only finds sources (D44) |
| Passages inside sources; shortening or dropping sources (the D36 ladder) | retired: sources go whole (D45) |
| A context-limit check, token estimate or `num_ctx` sizing | declined (D46, accepted shortcut) |
| OpenRouter vendor choice per feature, and a key store for Anthropic | Stage 4 (D47, D74); the per-feature Settings entries themselves are Stage 2 |
| A cap or retention rule for chat copies | declined (D37, D65) |
| A token estimate or automatic shrink when a provider refuses an oversize request | declined (D46, D68) |
| Lowering qmd's `candidateLimit` for retrieval | declined (D70) |
| An unforgeable source boundary and a data-only instruction | declined (D55, accepted shortcut) |
| A streaming stub with fault modes; real-model citation evals | declined (D57, D58, accepted shortcuts) |
| Deleting reranker and expansion model files already downloaded | declined (D60, accepted shortcut) |
| Removing chat copies on Disconnect or Clear index | declined (D50) |
| Per-prompt citation aliases | declined (D37, accepted shortcut) |
| Long-chat summaries | open question C3, after Stage 2 |
| URL and colon-term queries through qmd | existing accepted shortcut `dec-1f5101ac`, unchanged |
| Packaging, signing, distribution | unchanged gap (CLAUDE.md, Deploy Configuration) |

---

## 9. Test coverage (Stage 1)

```
CODE PATHS                                              USER FLOWS
[+] SearchBar.tsx (typing, D18, D30)                    [+] Type to search
  ├── <2 code points: no IPC, dropdown closed [T1]        ├── [T8][→E2E] inc-3 #4 rewritten: typing searches
  ├── IME composition: no search until end   [T1]         ├── [T8][→E2E] inc-3 #5 dropdown on /topics, URL unchanged
  ├── 150 ms debounce: one IPC per burst     [T1]         ├── [T8][→E2E] half-typed email narrows (fixture: Anna)
  ├── single flight: ≤1 outstanding, newest sent [T1]     ├── [T8][→E2E] inc-3 #7, #10 rewritten: Enter does nothing
  ├── stale reply never replaces newer [CRITICAL rewrite :185]
  ├── dropdown never opens on /search       [T1]          ├── [keep] inc-3 #6 Expand → /search?q=
  ├── Enter / held Enter: no IPC, no navigation            ├── [T8][→E2E] typing on /search replaces ?q=, no dropdown
  │     [CRITICAL rewrite :116 :128 :137 :201 :226]        └── [keep] contact-docs.spec pasted phone and email
  ├── index-state hint under rows            [T1]
  └── Esc / click-outside / Cmd+K            [keep]
[-] searchSubmit.ts deleted with its tests              [+] States
[+] SearchPage.tsx                                         ├── [keep :172] contacts render while content unavailable
  ├── single flight, ?q= replace             [T1]          ├── [T7][→E2E] inc-5 :146 :156 rewritten: no AI Mode card
  └── empty copy, ?ai=1 ignored [CRITICAL rewrite :122, inc-3 #11]
[+] SearchResultsPanel.tsx                                 └── [T6][→E2E] qa-real-qmd-models :114 → keyword results after embed
  ├── AiModeCard removed         [T7]
  ├── data-content-mode removed  [CRITICAL rewrite :186]
  └── snippet never HTML         [keep :56 + excerpt case]
[+] markTerms.ts excerptAround (D21, D34)               [+] Latency: not measured (D26, D40)
  ├── match at start / middle / end, snapped, ellipses [T3]
  ├── no match → start of text                         [T3]
  ├── surrogate pair at edge, CJK, marker bytes        [T3]
  └── 256 KB body under 50 ms (linear-time guard)      [T3]
[-] termMatch.ts removed at the ship review (D33 reversed)
[+] search.ts
  ├── snippet is the excerpt window        [CRITICAL rewrite :420; T3 deep match visible]
  ├── last-token @ → prefix terms          [T4 ×4: trailing partial, finished + space, negated, quoted]
  ├── per-word minimum                     [T4 ×3: "a b" skips qmd, "anna b" sends anna, CJK intact]
  ├── legs dispatched together             [CRITICAL rewrite :242; keep :262]
  ├── contacts leg asks 500, trims to 8    [T5; CRITICAL regression: content outnumbers contacts 10:1]
  ├── path-only hits shown in qmd order    [T5]
  ├── contentMode removed                  [CRITICAL rewrite :415]
  └── series collapse, dropped hits        [keep :282-:350; overfetch 2×]
[+] qmd-worker.ts: semantic on still calls searchLex   [T6]
[+] qmd-client.ts: mode removed            [CRITICAL rewrite :78]
[+] index.ts: index-state emitted on start and in finally, also when update() rejects [T2]
[+] qmd-fixture-integration.test.ts: a contact document behind many content hits is found [T5]

COVERAGE AFTER THIS PLAN: every Stage 1 path has a named test, except the
known limitations (D28, D31, D34) and latency (D26, D40).
Kept: 16 · Rewritten on purpose (CRITICAL): 20 · New CRITICAL regression: 1 (contacts starvation)
New: 35 (3 E2E) · LLM evals: none (no prompt changes)
```

Regression tests are mandatory:
- **The 20 CRITICAL rewrites** each pin a behavior this branch changes on
  purpose: submit-only to typing, the AI card removed, `contentMode` removed.
- **The contacts-starvation test** guards a regression D14 would otherwise
  ship on the real corpus.
- **Kept tests must pass unchanged:** the stale-reply guard, the XSS guard and
  the Calendar-collapse tests.

---

## 10. Failure modes (Stage 1)

| Codepath | Realistic failure | Test | Handling | User sees |
|---|---|---|---|---|
| Typing during a rescan | the worker cannot answer during `update()` | T2 | single flight bounds requests; hint | last results + "Updating search index…" |
| Index-state event | `update()` rejects and `updating` never clears | T2 (`finally` on rejection) | emit in `finally` | hint disappears |
| Surface single flight | a stale reply renders over newer input | T1 | reply dropped unless its query is newest | results match the input |
| `/search` double search | dropdown and page supersede each other | T1, T8 | dropdown never opens on `/search` | one result list |
| Contacts leg | contact documents starved by content in qmd's top `limit × 10` | T5 (CRITICAL regression) | `CONTACTS_QMD_LIMIT` 500 | the person appears |
| Path words | rows match only through their file path | T5 | none (D33 reversed at the ship review) | rows with or without the word |
| One-letter words | `"a"* AND "b"*` stalls the worker | T4 | dropped from the qmd query | no stall |
| `excerptAround` | window edge splits an emoji; slow on a huge body | T3 | code-point-safe cut; linear scan | clean excerpt |
| Half-typed address | quoted phrase never matches | T4 | last token as prefix terms | results narrow |
| Enter key | form default still submits or reloads | T1, T8 | no `<form>` submit path; `onKeyDown` ignores Enter | nothing happens |
| `/search` typing | one history entry per keystroke | T1, T8 | `navigate(…, { replace: true })` | Back leaves /search in one step |
| Worker crash mid-typing | request lost | existing | `unavailable`; next query reforks | "Search is unavailable", then results |
| Stemmed half-typed word | "meeti" matches no stem | none (D28) | none | "No matching content" for a keystroke or two |
| Results after a rescan | pre-rescan rows or "rebuilding" stay | none (D31) | none | stale rows, no error |
| Accent or stem hit | excerpt finds no exact substring | none (D34) | fallback to body start | unhighlighted excerpt |
| Search latency | a slow path or later regression ships | none (D26, D40) | none | typing feels slow; no error |

**Critical gaps (no test, no handling, fails silently), accepted by the user:**
- **D31:** stale results after a rescan.
- **D26, confirmed by D40:** no in-app latency test or handling.

Every other row either has a test or shows the user a visible state.

---

## 11. Worktree parallelization (Stage 1)

Sequential implementation, no parallelization opportunity: the user chose a
serial build in one worktree (D35). The earlier four-lane split had tasks
editing each other's files (`src/db/search.ts`, `src/shared/types.ts`,
`SearchResultsPanel.tsx`, e2e specs). Run T0 to T9 in order, with `npm run
check` green after each task.

---

## 12. Implementation tasks

Synthesized from this review's findings; each task derives from a decision
above. Stage 1 only, all shipped. Stage 2 tasks are in §17.

- [x] **T0 (P1, human: ~1h / CC: ~10 min)** · contracts · additive types: `SearchIndexState`, preload `onSearchIndexState`
  - Surfaced by: D30, D31
  - Files: `src/shared/types.ts`, `src/preload/index.ts`, `src/preload/global.d.ts`
  - Verify: `npm run check`
- [x] **T1 (P1, human: ~1 day / CC: ~1h)** · renderer · search as you type with single flight; Enter disabled; no dropdown on `/search`
  - Surfaced by: D16, D18, D30, D31 (hint only); add the `gstack-shortcut(dec-b1ae0a7f)` marker beside `DEBOUNCE_MS` (§13)
  - Files: `SearchBar.tsx` (+ single-flight comment diagram), `SearchBar.test.ts`, `SearchPage.tsx`, `SearchPage.test.ts`, `lib/searchSubmit.ts` (delete), `SearchResultsPanel.tsx` (hint), `styles.css`
  - Verify: `npm test` (debounce with fake timers, <2 code points, IME, single flight, Enter no-op, no dropdown on `/search`, `?q=` replace)
- [x] **T2 (P1, human: ~2h / CC: ~15 min)** · main · emit `brief:search-index-state` around rescan, forget and reset
  - Surfaced by: D30, D31
  - Files: `src/main/index.ts`, `src/preload/index.ts`
  - Verify: `npm test` (start and `finally` emits, rejected `update()` clears)
- [x] **T3 (P1, human: ~1 day / CC: ~45 min)** · shared · `excerptAround` (exact substring) and two-line snippets
  - Surfaced by: D21, D34; add the `gstack-shortcut(dec-6c163759)` marker beside `excerptAround` (§13)
  - Files: `src/shared/markTerms.ts`, `markTerms.test.ts`, `src/db/search.ts`, `search.test.ts`, `styles.css`
  - Verify: `npm test` (start, middle, end, no match, surrogate edge, CJK, markers, 256 KB under 50 ms)
- [x] **T4 (P1, human: ~3h / CC: ~20 min)** · db · `toQmdQuery`: last-token `@` as prefix terms; per-word minimum
  - Surfaced by: D20, D32
  - Files: `src/db/search.ts`, `search.test.ts`
  - Verify: `npm test`; `src/main/qmd-fixture-integration.test.ts` still finds a pasted address
- [x] **T5 (P1, human: ~1 day / CC: ~1h)** · db/shared · legs together; contacts leg 500; ~~path-only filter with `hasTolerantTermMatch`; content over-ask 4×~~ (reversed at the ship review: no filter, over-ask 2×)
  - Surfaced by: D25, D29, D33; add the `gstack-shortcut(dec-deeb04e2)` marker beside `DEFAULT_PER_GROUP_LIMIT` (§13)
  - Files: `src/db/search.ts`, `search.test.ts`, `src/shared/termMatch.ts` (new), `termMatch.test.ts`, `src/main/qmd-fixture-integration.test.ts`
  - Verify: `npm test` (CRITICAL contacts regression at 10:1, path-only rows dropped, "joao"/"João", rewritten :242, kept :262)
- [x] **T6 (P1, human: ~3h / CC: ~20 min)** · main/worker · searchLex always; delete hybrid branch and `contentMode`
  - Surfaced by: D14, D24
  - Files: `src/main/qmd-worker.ts`, `qmd-worker.test.ts`, `src/main/qmd-protocol.ts`, `src/main/qmd-client.ts`, `qmd-client.test.ts`, `src/shared/types.ts`, `SearchResultsPanel.tsx`, `SearchResultsPanel.test.ts`, `src/db/search.ts`, `search.test.ts`, `e2e/qa-real-qmd-models.spec.ts`
  - Verify: `npm run check && npm test`
- [x] **T7 (P1, human: ~2h / CC: ~20 min)** · renderer · remove the AI Mode card and `?ai=1`
  - Surfaced by: D19
  - Files: `SearchResultsPanel.tsx`, `SearchPage.tsx`, `e2e/increment-5.spec.ts`
  - Verify: `npm test`; `npm run test:e2e` increment-5
- [x] **T8 (P1, human: ~1 day / CC: ~1h)** · e2e · rewrite increment-3 for typing; add half-typed email, `/search` replace, no dropdown on `/search`
  - Surfaced by: D16, D18, D20, D30, regression rule
  - Files: `e2e/increment-3.spec.ts`
  - Verify: `npm run test:e2e`
- [x] **T9 (P2, human: ~2h / CC: ~20 min)** · docs · replace every submit-only reference and record qmd's keyword-index facts
  - Surfaced by: D23, §0 item 5
  - Files:
    - `CLAUDE.md`: the :215 carry-over rewritten to cover as-you-type, single flight, the per-word minimum, the contacts limit, the path filter, the known limitations and qmd's stemming, path column and `limit × 10` filter; plus the :174 key-files entry
    - `docs/ARCHITECTURE.md:270`
    - `SearchBar.tsx` header, `SearchPage.tsx:7`
    - `SearchBar.test.ts:3`, `e2e/increment-3.spec.ts:3,:48`, `e2e/increment-5.spec.ts:158`
    - `docs/designs/qmd-adoption.md` §4 (superseded note)
    - `src/db/search.ts` header diagram and leg comment
  - Verify: `grep -rn -i "submit-only" --include='*.ts' --include='*.tsx' --include='*.md' . | grep -v node_modules` returns only history notes

Inline ASCII diagrams to add with the code: the single-flight state machine in
`SearchBar.tsx`, the window rule in `excerptAround`, and an updated
`src/db/search.ts` header diagram (no qmd hybrid; contacts over-ask and the
path filter).

---

## 13. Accepted shortcuts and costs

Each shortcut gets a `gstack-shortcut(dec-<id>)` comment at the named spot when
its task is implemented.

| Decision | Ceiling | Upgrade when | Fix | Marker |
|---|---|---|---|---|
| D26 `dec-b1ae0a7f` (confirmed by D40) | no latency probe, e2e budget, Debug readout or pending indicator; R3's 200 ms p95 is unmeasured in the app | typing in the search bar feels laggy, or a qmd bump changes `searchLex` | restore the `07a036d` probe stamped when the debounce fires, an increment-3 e2e asserting p95 < 200 ms over 20 queries, a Debug readout, and a "Searching…" indicator after 200 ms | beside `SEARCH_DEBOUNCE_MS` in `lib/searchTyping.ts` |
| D27 `dec-deeb04e2` | 8 rows per group on both surfaces; no score | a full-page search misses a row past the eighth, or ranking needs tuning | `SearchPage` passes `perGroupLimit: 20`; qmd scores ride `ContentHitsOutcome` to a dev-only label | beside `DEFAULT_PER_GROUP_LIMIT` in `src/db/search.ts` |
| D34 `dec-6c163759` | excerpts and highlights match exact substrings; accent-folded or stemmed hits show an unhighlighted body start | a Portuguese or plural search shows an unhighlighted excerpt | fold accents and stem the way qmd's porter tokenizer does, with an index map back to the original text; prefer word starts; use it in `excerptAround` and `markTerms` | beside `excerptAround` in `src/shared/markTerms.ts` |
| D33 reversed at the ship review `dec-bfd128a3` | a word found only in a file path (`imessage`, a hash fragment) lists documents without it | unrelated path-only rows are seen in results | check each hit in the qmd worker against its indexed title and body with an in-memory FTS5 table using qmd's tokenizer, and re-ask with a doubled limit when the page runs short | in the `src/db/search.ts` header |
| D37 `dec-b482c1c1` (Stage 2) | Ask prompts cite raw content ids up to ~90 characters with `<`, `>` and `@` | Stage 2 testing shows stripped citations or malformed source blocks on Tier 0 | number included sources S1..SN per assistant turn, ask for `{{cite:S3}}`, map back before `extractCitationIds`, store the alias map with the message | beside the source-block builder in `src/ask/prompt.ts` |
| D17 (a cost, not a shortcut) | the embed loop keeps running (~1-8 s per rescan after the first run); search ignores the vectors and Ask's meaning query reads them (D44) | none: settled by D44 and D60 | none | none |
| D28, D31 (known limitations) | stemming gap while typing; no refresh after a rescan | "meeti"-style gaps reported, or stale results seen after Connect or Clear index | shorter-prefix retry for the last word; re-run on index idle plus a getter and an operation counter (D31's logged fix) | none |
| D46 `dec-2ee08101` (Stage 2) | no context-limit check, token estimate or `num_ctx`; on Tier 0 a prompt past Ollama's window silently loses its start, and a cloud prompt that is too long fails only after Send | a Tier 0 answer ignores its instructions or earliest sources, or a provider returns a prompt-too-long error | size Ollama's `num_ctx` to the prompt up to `/api/show` `context_length`, read limits per model, and stop before sending with "This chat is too long for <model>" | beside the prompt builder in `src/ask/prompt.ts` |
| D47 `dec-e31ac549` (Stage 2) | the only cloud vendor is Anthropic, and its key comes from `.env`, which a packaged user cannot edit; a missing key falls back to the local model | Stage 4 is planned | the OpenRouter adapter, per-feature vendor choice, the safeStorage key and the data policy in §3.2 | beside the feature entries in `src/main/prefs-store.ts` |
| D55 `dec-c35973b0` (Stage 2) | plain `<source>` tags; a body containing `</source>` ends its block early, and nothing marks source text as data | an answer follows instructions found inside a source, or a malformed source block is seen | a random per-request boundary tag stripped from every value and body, and a system prompt rule that source text is quoted data | beside the source-block builder in `src/ask/prompt.ts` |
| D57 `dec-e07cfac6` (Stage 2) | Ask e2e runs only with Ollama or a key; 529 retry, mid-stream error, stall and cut-off have unit tests only | an Ask flow regresses with no failing test, or a flaky real-model run blocks a merge | a streaming `BRIEF_LLM_STUB` citing the first sent source, with `BRIEF_LLM_STUB_FAULT` modes `before-token-529`, `mid-stream`, `stall`, `max-tokens` | header of the Ask tests in `e2e/qa-real-llm.spec.ts` |
| D58 `dec-16eda3bf` (Stage 2) | real-model Ask tests check ok, tier, model and non-empty text only | an answer cites a source it was not sent, or answers confidently without support | fixture questions on both tiers: answerable with every cited id in the sent set, unanswerable with no citations, a follow-up reusing its source | beside the Ask tests in `e2e/qa-real-llm.spec.ts` |
| D60 `dec-1fef6d7c` (Stage 2) | a Mac that downloaded all three models keeps about 1.9 GB of reranker and expansion files nothing runs | disk space matters on a user's Mac, or a model cleanup pass is planned | at boot, delete the two files and their `brief-models.json` entries | beside `QMD_MODELS` in `src/main/qmdModels.ts` |

---

## 14. Test coverage (Stage 2)

```
CODE PATHS
[+] src/llm/router.ts                                                        (T11, T12)
  ├── resolveRoute / resolveTier (D48)
  │   ├── [CRITICAL REWRITE] ambiguous + key → preferred tier (router.test.ts:39, :98)
  │   ├── [KEEP] no key → Tier 0 (:48, :123); personal-local (:63, :72); ceiling (:81)
  │   ├── [CRITICAL REWRITE] BRIEF_LLM_TIER caps nobody (router.test.ts:81) (D67)
  │   ├── [NEW] the feature entry picks provider and model; a missing key downgrades to local (D74)
  │   └── [NEW] downgradeReason: no-key, personal-local, null
  ├── defaults (D54)
  │   ├── [NEW] Tier 1 claude-sonnet-5, Tier 2 claude-opus-5; env overrides win (extends :133)
  │   └── [REGRESSION] the Anthropic body sends the model's maximum output, not 1024
  ├── stream(): Anthropic SSE
  │   ├── [NEW] an event split across chunks; text deltas joined in order
  │   ├── [NEW] usage from message_start and message_delta, with cache read and write tokens
  │   ├── [NEW] stop_reason max_tokens → finish 'length'
  │   ├── [NEW] cache_control only on the last block of the turn marked cacheBreakpoint (D62)
  │   └── [NEW] an error event mid-stream → ProviderError, retryable per status
  ├── stream(): Ollama /api/chat NDJSON
  │   ├── [NEW] split on '\n' only; U+2028 inside a JSON string survives
  │   ├── [NEW] done:true → prompt_eval_count, eval_count; no num_ctx and no num_predict sent
  │   └── [NEW] ECONNREFUSED → "Ollama is not running on this Mac"
  ├── retry (D56), injected sleep
  │   ├── [NEW] 429 / 529 / 5xx / network before the first token → one retry, Retry-After capped at 10 s
  │   ├── [NEW] a second failure surfaces the ProviderError
  │   ├── [NEW] a failure after the first delta → no retry
  │   └── [NEW] other 4xx → no retry
  ├── [NEW] abort → finish 'cancelled', fetch aborted
  └── [KEEP] complete() for Briefs and the BRIEF_LLM_STUB path
[+] src/shared/context.ts mostRestrictiveContext (D48)                        (T11)
  ├── [KEEP] briefs.test.ts getBriefInputs context cases pass unchanged
  └── [NEW] [] → work; work + personal → personal; any ambiguous → ambiguous
[+] src/shared/citations.ts (D52)                                             (T13)
  ├── [KEEP, MOVED] briefs.test.ts and BriefCard.test.ts citation cases pass unchanged
  └── [NEW] splitCitations: pending "{{cite:" tail, a lone "{{", closed across chunks, no pending when not streaming
[+] src/ask/queries.ts toRetrievalQueries (D44)                                (T17)
  ├── [NEW] stopwords and words under 3 letters dropped; all-words list first; at most 6 word lists; 16 words
  ├── [NEW] quotes, a leading '-' and newlines removed
  ├── [NEW] only stopwords → no lex lists, vec still set; an empty question → nothing
  └── [NEW] a CJK run kept whole
[+] src/main/qmd-worker.ts (D44, D59)                                          (T14)
  ├── [NEW] retrieve → store.search({queries, collections, limit, rerank: false}); paths and scores only
  ├── [NEW] semantic off → no vec query, meaning 'off'
  ├── [NEW] embed() running → no vec query, meaning 'busy-embedding'
  ├── [NEW] path-only hits dropped with qmd's tokenizer; a doubled re-ask when the page is short (D69)
  ├── [NEW] the meaning query takes the embed mutex, so two retrievals never embed at once (D73)
  ├── [NEW] job queue: update, forget and embed run FIFO one at a time; a rejected job does not block the next
  ├── [NEW] search and retrieve answer while a job waits in the queue
  └── [NEW][→INTEGRATION] qmd-fixture-integration: a question whose words sit in different documents
        finds them; the reranker and expansion models never load
[+] src/main/qmd-client.ts retrieve()                                          (T14)
  └── [NEW] never rejects: indexing before an index, unavailable on a worker error or crash, waits out reset()
[+] src/main/qmdModels.ts (D60)                                                (T15)
  ├── [NEW] a new download fetches only the embedding model; settle needs only it
  ├── [REGRESSION] an existing complete three-model folder still settles to on, files untouched
  └── [NEW] SemanticSearchSection says 334 MB
[+] src/ask/sources.ts loadSourceEntries (D45, D61)                            (T17)
  ├── [NEW] qmd order kept; Calendar series collapsed; at most 8
  ├── [NEW] every field: id, source, date, title, thread, context, body_status, link, participants with
  │         identifiers, Calendar metadata lines, topics, whole body_md (a 152 KB body arrives whole)
  ├── [NEW] every value on one line; a title with newlines or "#" stays on its line
  ├── [NEW] ids in exclude skipped
  └── [NEW] a path with no row skipped
[+] src/ask/prompt.ts (D45, D46, D48, D55, D62)                                (T17)
  ├── [NEW] system prompt text pinned
  ├── [NEW] head-branch turns in order; each source once, in the turn that attached it; included = 0 left out
  ├── [NEW] a cancelled or failed answer goes back as its partial text or "(no answer)"
  ├── [NEW] context over every included source on the head branch
  └── [NEW] cacheBreakpoint only on the newest user turn
[+] migration 011 + src/db/chats.ts (D43, D49, D50, D51, D61)                  (T16)
  ├── [NEW] migration.test: 011 on a fresh and an upgraded DB; CHECK constraints reject bad status and tier
  ├── [NEW] first Send creates the chat; user message and items in one tx; a throw rolls back
  ├── [NEW] assistant row: streaming → flush → complete / cancelled / error with route and usage
  ├── [NEW] edit → sibling under the same parent, same depth; head moves; the old branch stays readable
  ├── [NEW] setChatHead switches branches; siblingIndex and siblingCount
  ├── [NEW] list page: last_active DESC, cursor, count = depth + 1, removed-source flag; 1,000 chats
  ├── [NEW] rename sets title_is_custom; delete cascades messages and items
  ├── [NEW] draft and view anchor saved and restored
  ├── [NEW] content ids on the head branch (D61)
  └── [NEW] boot sweep: streaming → interrupted, other statuses untouched
[+] src/db/disconnect.ts + clearIndex (D50)                                   (T16)
  └── [REGRESSION GUARD] every wipe and Clear index leave chats, messages and items untouched
[+] src/main/ipc/{ask,chats}.ts (D49, D53, D56, D63), injected clock and provider (T18)
  ├── [NEW] retrieve → cards, alreadyInChat, meaning, status
  ├── [NEW] getChat returns the live text and offset while a message streams (D64)
  ├── [NEW] Send refused while the chat streams
  ├── [NEW] at most one delta event per 50 ms per message; offsets contiguous; seq increasing
  ├── [NEW] flush every 500 ms or 400 characters, and on done, cancel and error
  ├── [NEW] cancel aborts only its own request
  ├── [NEW] done: unknown citation ids → plain text, citationsRemoved
  ├── [NEW] delete while streaming → abort first, no write after the delete
  ├── [NEW] Regenerate and Retry create a sibling answer
  ├── [NEW] first-token timeout: 30 s local, 20 s cloud → error
  └── [CRITICAL REWRITE] brief:askAi handler and preload method gone (increment-5.spec.ts:78)
[+] src/main/prefs-store.ts and the Settings AI section (D74, D75)             (T23)
  ├── [NEW] PREFS_VERSION 5: llm.features for ask and briefs, provider anthropic by default
  ├── [NEW] mergeDefaults fills a v4 file; an unknown provider or model falls back
  ├── [NEW] the Ask prompt field defaults to the §4.3 text; Reset to default restores it
  └── [NEW] the Briefs entry switches the worker between anthropic and local
[+] renderer (T19, T20), jsdom
  ├── [NEW] AskPage: composer → retrieving → review → Send → streaming → every state in the §4.3 tables
  ├── [NEW] a delta at offset = length is appended; an older one skipped; a gap refetches getChat
  ├── [NEW] splitCitations runs only on the text after the last complete citation
  ├── [NEW] model label with downgrade reason; cut-off label; "No sources from your data"
  ├── [NEW] BranchSwitcher sets the head; Copy renders citations as titles
  ├── [NEW] Send disabled while a request is in flight or the chat streams
  └── [NEW] ChatsColumn: >50 rows virtualized, inline rename, delete confirm, dot, spinner, New chat

USER FLOWS: e2e/qa-real-llm.spec.ts, real models only, skipped without Ollama or a key (D57)
  ├── [→E2E] question → review → Send → streamed answer → chip opens /content/:id (Tier 0 and Tier 1)
  ├── [→E2E] remove a source before Send; Add source through search
  ├── [→E2E] follow-up answer; edit an earlier question → sibling branch
  ├── [→E2E] Stop mid-answer → Stopped, partial text kept
  ├── [→E2E] window reload mid-answer → the answer continues
  ├── [→E2E] relaunch → sidebar chat → turns, draft and scroll restored
  ├── [→E2E] quit mid-answer → relaunch shows Interrupted and Regenerate
  ├── [→E2E] ambiguous (Gmail fixture) sources route to Tier 1 with a key (D48) [CRITICAL REWRITE :269]
  ├── [→E2E] Disconnect Gmail → chat unchanged, dot shown (D50)
  ├── [→E2E] switching the Ask entry to local answers on Ollama (D74)
  └── unit only (D57): 529 retry, mid-stream error, first-token timeout, cut-off label

LLM: shape checks only, ok · tier · model · non-empty text (D58)             [CRITICAL REWRITE :194, :248]

COVERAGE AFTER THIS PLAN: every Stage 2 path has a named test.
CRITICAL rewrites: 7 · regressions and regression guards: 3 · E2E flows (real models): 10 · integration: 1
Known gaps by decision: D46 (no limit check), D55 (plain tags), D57 (no stub), D58 (shape only)
```

Regression tests are mandatory:
- **The 6 CRITICAL rewrites** pin behavior Stage 2 changes on purpose:
  - `router.test.ts:39` and `:98`, and `qa-real-llm.spec.ts:269`: the
    ambiguous lock is removed (D48).
  - `increment-5.spec.ts:78`, and `qa-real-llm.spec.ts:194` and `:248`:
    `brief:askAi` is gone (D53).
- **The regression tests:** the Anthropic body no longer sends 1,024 tokens,
  and an existing three-model folder still settles on.
- **The regression guard:** Disconnect and Clear index leave chats alone.
- **Kept tests must pass unchanged:** the Brief citation tests after the
  move, and the `getBriefInputs` context cases after the extraction.

---

## 15. Failure modes (Stage 2)

| Codepath | Realistic failure | Test | Handling | User sees |
|---|---|---|---|---|
| `toRetrievalQueries` | a question made only of stopwords and short words | T17 | no keyword lists; the meaning query if semantic search is on | "No sources found", Send allowed |
| `retrieve` during a rescan | `update()` stalls the worker for about 4 s | T14 | the job queue prevents overlap; the stall itself remains | "Updating search index…" |
| `retrieve` during an embed pass | the meaning query would share the embedding contexts | T14 | no meaning query | "Meaning-based matching is busy indexing, showing keyword matches" |
| `retrieve` | the worker crashes | existing client pattern, T14 | `unavailable`; the next request reforks | "Search is unavailable", Send allowed |
| `loadSourceEntries` | a hit's row is deleted between qmd and the join | T17 | skipped | one card fewer |
| prompt on Tier 0 | the prompt passes Ollama's window | none (D46) | none | an answer without its instructions or first sources, no error |
| prompt | a source body contains `</source>` or instructions | none (D55) | none | a misleading answer, no error |
| routing | no API key | T11 | route with `downgradeReason: no-key` | "llama3.1:8b · Tier 0 · no Anthropic key" |
| routing | the Ask entry is set to local (D74) | T11, T23 | the local provider runs | the answer names llama3.1:8b |
| retrieve | every hit matched only through its file path (D69) | T14 | filtered, then one doubled re-ask | fewer sources, or "No sources found" with Send allowed |
| Anthropic stream | 529 before the first token | T12 | one retry | the answer after a pause, or an error with Retry |
| Anthropic stream | the connection drops mid-answer | T12 | status `error`, partial kept | partial text, error, Retry |
| Anthropic | input plus the requested maximum output exceeds the window (D68) | T12 (error mapping) | status `error` with the provider's message, no retry | the provider's message, Retry |
| Ollama | not running | T12 | `ProviderError` | "Ollama is not running on this Mac" |
| Ollama NDJSON | U+2028 inside a JSON string | T12 | split on `\n` only | normal text |
| any provider | no first token in 30 s local or 20 s cloud | T18 | status `error` | "The model did not respond", Retry |
| model output | a stop at the model's maximum | T12 | finish `length` | "Answer cut off at the length limit" |
| AskService | the app crashes between flushes | T16 boot sweep | text up to the last flush kept, `interrupted` | partial text and Regenerate |
| renderer | a reload mid-answer | T18, T19, real e2e | getChat serves the live text (D64) | the answer continues |
| deltas | a delta arrives after the done state | T18, T19 | seq and offset | the final text |
| citations | the model cites an id it was not sent | T13, T18 | plain text, note | "Some citations were removed" |
| citations | a sent id that does not support the sentence | none (D58) | none | a wrong citation, no error |
| Chats sidebar | 1,000 chats | T16, T20 | cursor page and Virtuoso | a smooth list |
| delete a chat | it is streaming | T18 | abort, then delete | the chat disappears |
| Disconnect | chats hold copies of that source | T16 guard | kept (D50) | the chat unchanged, dot on removed rows |
| semantic consent | a new download | T15 | one model | "downloads 334 MB" |
| e2e | a machine without Ollama or a key | none (D57) | tests skip | nothing: a regression passes |

**Critical gaps (no test, no handling, fails silently), each accepted by
decision:**
- **D46:** a Tier 0 prompt past Ollama's window loses its start.
- **D55:** a crafted source breaks its block or steers the answer.
- **D58:** a real id cited for a sentence it does not support.
- **D57:** Ask e2e skipped on a machine without Ollama or a key.

---

## 16. Worktree parallelization (Stage 2)

| Step | Modules touched | Depends on |
|---|---|---|
| T10 contracts | `src/shared/`, `src/preload/` | none |
| T11 D42 and context rule | `src/llm/`, `src/shared/`, `src/db/` (briefs) | T10 |
| T12 streaming providers | `src/llm/` | T11 |
| T13 citations module | `src/shared/`, `src/renderer/src/components/`, `src/db/` (briefs) | T10 |
| T14 qmd job queue and retrieve | `src/main/` (qmd) | T10 |
| T15 model downloads | `src/main/` (qmdModels), `src/renderer/src/components/` | T10 |
| T16 Chats storage | `src/db/` | T10 |
| T17 Ask core | `src/ask/` | T11, T13, T14, T16 |
| T18 AskService and IPC | `src/main/` (ipc, index) | T12, T17 |
| T19 Ask page | `src/renderer/src/` | T10 (typed mocks); T18 to wire |
| T20 Chats sidebar | `src/renderer/src/` | T10 (typed mocks); T18 to wire |
| T21 real-model e2e | `e2e/` | T18, T19, T20 |
| T23 Settings AI section | `src/main/` (prefs-store), `src/renderer/src/` | T11 |
| T22 docs | `CLAUDE.md`, `docs/`, `TODOS.md` | T21 |

**Lanes:**
- **Lane A:** T10, first and alone.
- **Lane B:** T11 → T12 (shared `src/llm/`).
- **Lane C:** T13 → T16 (shared `src/shared/`, `src/db/`).
- **Lane D:** T14 → T15 (shared qmd files in `src/main/`).
- **Lane E:** T17 → T18, after B, C and D merge.
- **Lane F:** T19 → T20 → T23 (shared `src/renderer/src/`); starts on typed
  mocks after T10, needs T11's feature-entry shape for T23, and wires after E.
- **Lane G:** T21 → T22, last.

**Execution order:**
1. T10.
2. Launch B, C, D and F in parallel worktrees.
3. Merge C, then B, then D.
4. Run E.
5. Wire and merge F.
6. Finish with G.

**Conflict flags:**
- **Lanes B and C both touch `src/db/briefs.ts` and `src/shared/`.** B edits
  the `getBriefInputs` context loop and adds `context.ts`; C edits the
  citation import and adds `citations.ts`. Merge C first, then rebase B.
- **Lanes C, D and F all touch `src/renderer/src/components/`.** C edits only
  `BriefCard.tsx` and D only `SemanticSearchSection.tsx`, while F adds new
  files and edits `App.tsx`. Low risk.
- **`src/main/index.ts`:** only lane E edits it.

---

## 17. Implementation tasks (Stage 2)

Synthesized from this review's decisions (D43 to D63). Run the lanes in §16,
with `npm run check` green after each task.

- [x] **T10 (P1, human: ~3h / CC: ~15 min)** · contracts · shared types, preload signatures and IPC channel names for Ask and Chats
  - Surfaced by: D43, D45, D49, D51, D66 (every preload change lands here and nowhere else)
  - Files: `src/shared/types.ts`, `src/preload/index.ts`, `src/preload/global.d.ts`
  - Verify: `npm run check`
- [x] **T11 (P1, human: ~1 day / CC: ~40 min)** · router · land D42; `resolveRoute` with `downgradeReason`; `mostRestrictiveContext` shared with `getBriefInputs`
  - Surfaced by: D48, D67, D74 (TODOS.md P1 "Remove the ambiguous → Tier 0 lock")
  - Files: `src/llm/router.ts` + test (including the ceiling test at `:81`), `src/shared/context.ts` + test, `src/db/briefs.ts` + test (meeting-Brief rule `dec-e5d40963`), `src/briefs/worker.ts` (feature entry instead of `tierFromEnv`), the e2e specs that set `BRIEF_LLM_TIER` (`increment-5`, `qa-increment-12`, `qa-real-llm.spec.ts:269`)
  - Verify: `npm test`; the router header diagram and comments no longer describe an ambiguous lock
- [x] **T12 (P1, human: ~3 days / CC: ~2h)** · router · streaming providers, typed `ProviderError`, one retry before the first token, Claude 5 defaults, no output cap, cache breakpoint
  - Surfaced by: D46, D54, D56, D62, D68
  - Files: `src/llm/router.ts` + test, `src/llm/providers/{types,anthropic,ollama}.ts` + tests
  - Verify: `npm test` (SSE split across chunks, NDJSON with U+2028, 529 retry with an injected sleep, max_tokens → length, cache_control placement, refused Ollama message); the max output values checked against Anthropic's docs
- [x] **T13 (P1, human: ~3h / CC: ~20 min)** · shared · one citations module with `splitCitations`
  - Surfaced by: D52
  - Files: `src/shared/citations.ts` + test, `src/db/briefs.ts`, `src/renderer/src/components/BriefCard.tsx`
  - Verify: `npm test`; `briefs.test.ts` and `BriefCard.test.ts` pass unchanged
- [x] **T14 (P1, human: ~2 days / CC: ~1.5h)** · qmd · worker job queue; `retrieve` request; no meaning query during an embed pass
  - Surfaced by: D44, D59, D69, D73; remove the `gstack-shortcut(dec-b42e168a)` marker
  - Files: `src/main/qmd-{worker,protocol,client}.ts` + tests, `src/main/qmd-fixture-integration.test.ts`
  - Verify: `npm test` (FIFO jobs, a search during a queued job, busy-embedding, one embed lane, path-only hits filtered with a doubled re-ask, the reranker and expansion models never load)
- [x] **T15 (P2, human: ~3h / CC: ~20 min)** · qmd · new downloads fetch only the embedding model
  - Surfaced by: D60; add the `gstack-shortcut(dec-1fef6d7c)` marker beside `QMD_MODELS`
  - Files: `src/main/qmdModels.ts` + test, `src/renderer/src/components/SemanticSearchSection.tsx` + test
  - Verify: `npm test` (a one-model download settles on; an existing three-model folder still settles on)
- [x] **T16 (P1, human: ~2 days / CC: ~1.5h)** · db · migration 011 and `src/db/chats.ts`
  - Surfaced by: D43, D49, D50, D51, D61
  - Files: `src/db/migrations/011_chats.sql`, `src/db/chats.ts` + test, `src/db/migration.test.ts`, `src/db/disconnect.test.ts`
  - Verify: `npm test` (tx rollback, siblings and head, a list page over 1,000 chats, boot sweep, Disconnect and Clear index leave chats)
- [x] **T17 (P1, human: ~2 days / CC: ~1h)** · ask · `toRetrievalQueries`, `loadSourceEntries`, the prompt builder
  - Surfaced by: D44, D45, D46, D48, D55, D61, D62; add `gstack-shortcut(dec-2ee08101)` and `gstack-shortcut(dec-c35973b0)` beside the prompt and source-block builders
  - Files: `src/ask/{queries,sources,prompt}.ts` + tests
  - Verify: `npm test`
- [x] **T18 (P1, human: ~3 days / CC: ~2h)** · main · AskService and IPC: retrieve, Send, stream, batch, flush, cancel, regenerate, boot sweep; remove `brief:askAi`
  - Surfaced by: D47, D49, D53, D56, D63; add `gstack-shortcut(dec-e31ac549)` beside the preferred tier
  - Files: `src/main/ipc/{ask,chats}.ts` + tests, `src/main/index.ts`, `e2e/increment-5.spec.ts:78` (preload is T10's, D66)
  - Verify: `npm test` with an injected clock and provider
- [x] **T19 (P1, human: ~4 days / CC: ~2.5h)** · renderer · the `/ask` page: composer, review screen, streamed answer, states, branches, Copy
  - Surfaced by: D48, D52, D54, D61, D63
  - Files: `src/renderer/src/pages/AskPage.tsx` + test, `components/ask/*` + tests, `App.tsx` (routes), `styles.css`
  - Verify: `npm test` (jsdom)
- [x] **T20 (P1, human: ~2 days / CC: ~1h)** · renderer · the Chats sidebar group
  - Surfaced by: D51
  - Files: `src/renderer/src/components/ChatsColumn.tsx` + test, `App.tsx` (Sidebar)
  - Verify: `npm test` (jsdom)
- [x] **T21 (P1, human: ~1 day / CC: ~45 min)** · e2e · Ask flows on real models; the askAi tests moved onto Ask with shape checks
  - Surfaced by: D53, D57, D58; add `gstack-shortcut(dec-e07cfac6)` and `gstack-shortcut(dec-16eda3bf)` in the spec
  - Files: `e2e/qa-real-llm.spec.ts`
  - Verify: `npx playwright test e2e/qa-real-llm.spec.ts` with Ollama running and `ANTHROPIC_API_KEY` set
- [x] **T23 (P1, human: ~1 day / CC: ~45 min)** · settings · an LLM entry per feature, and the Ask prompt field
  - Surfaced by: D74, D75
  - Files: `src/main/prefs-store.ts` + test (PREFS_VERSION 5, `llm.features`), `src/renderer/src/components/AiSettingsSection.tsx` + test, `src/renderer/src/pages/SettingsPage.tsx`, `src/main/index.ts` (IPC for the new preferences)
  - Verify: `npm test` (a v4 file reads as defaults, an unknown provider falls back, Reset to default restores the §4.3 prompt, the Briefs entry switches the worker)
- [x] **T22 (P2, human: ~3h / CC: ~30 min)** · docs · record Stage 2
  - Surfaced by: D48, D50, D53, D54, D57
  - Files:
    - `CLAUDE.md`: core rule 5 and the router key-files line (D42 landed); carry-overs for Ask retrieval (qmd only finds sources), chats keeping copies after Disconnect (D50), no limit check (D46), the per-feature LLM entries with Anthropic as the default (D74), `BRIEF_LLM_TIER` retired (D67), `brief:askAi` gone, real-model-only Ask e2e (D57); key-files entries for `src/ask/`, `src/db/chats.ts` and `src/main/ipc/`
    - `docs/ARCHITECTURE.md` "LLM tiers", load-bearing decision 3, and line 202 (`brief:askAi`)
    - `docs/VOCABULARY.md` `context`
    - `TODOS.md`: close the P1 ambiguous lock and the P2 Ask TODO
    - CHANGELOG → Privacy at ship: ambiguous rows reach Anthropic; chats keep copies after Disconnect
  - Verify: `grep -rn "askAi" src e2e docs CLAUDE.md` returns only history notes

Inline ASCII diagrams to add with the code:
- **`src/main/ipc/ask.ts`:** the Ask pipeline (retrieve, review, Send, stream,
  flush).
- **`qmd-worker.ts`:** the job queue, replacing the no-queue comment.
- **`src/db/chats.ts`:** the message tree and head.
- **`src/llm/router.ts`:** the retry rule, plus the router header updated for
  the lifted lock and `stream()`.

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | not run | none |
| Outside Review | `/plan-eng-review` outside voice (provider: codex) | Independent 2nd opinion | 2 | unavailable (Codex CLI not installed); native Claude subagent fallback ran | 11 findings: 7 changed the plan, 4 declined |
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 2 | ISSUES_OPEN (PLAN) | 30 findings folded into the plan, 4 accepted critical gaps |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | not run | none |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | not run | none |

- **OUTSIDE COVERAGE:**
  - **codex, plan-review phase:** unavailable, because the CLI is not
    installed.
  - **Native fallback:** a Claude subagent ran instead (same harness, model
    identity not reported). It checked its claims against the repo read-only.
    Seven findings changed the plan (D64 the live-buffer catch-up, D66 preload
    ownership, D67 retiring the `BRIEF_LLM_TIER` ceiling, D69 the path-only
    filter on retrieval, D72 the caching claim in risk 8, D73 one embed lane,
    and the Brief routing challenge that became D74). Four were declined (D65
    chat-copy growth, D68 keeping the model maximum output, D70 qmd's
    `candidateLimit`, D71 the Stage 2 scope split).
  - **This is not outside-model coverage.**
- **VERDICT:** no review is CLEAR yet, so eng review required.
  - **Why Eng Review is not clear:** its status is issues_open, because four
    critical gaps were accepted for Stage 2: D46 (no context-limit check, so a
    Tier 0 prompt can lose its start silently), D55 (plain `<source>` tags),
    D57 (no streaming stub, so Ask e2e runs on real models only) and D58
    (real-model tests check shape only). Stage 1's accepted gaps, D26 and D31,
    still stand.
  - **How to clear it:** take the upgrade paths in §13 and re-run
    `/plan-eng-review`.

NO UNRESOLVED DECISIONS
