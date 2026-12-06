# Increment 14: qmd as Brief's search engine

> **Historical target decisions superseded (SQLite master M4, 2026-09-18):** [The source foundation](new-model-source-contract.md) replaces QMD-only storage/search and Markdown collection ownership as the target. Search R2/D14/D44/D60/D69/D73 and Calendar D26/D27 no longer prohibit SQLite source tables, reconciliation or the later shared watch driver. Existing runtime details remain valid until cutover; D42, D50, source/card identity and safety behavior remain unchanged. This pointer does not claim QMD removal has shipped.

**Status:** implemented on branch `claude/plan-eng-next-increment-354b49` (Stages 0–3, tasks T1–T22; shipped as v1.1.0.0). Eng-reviewed twice on 2026-09-12 before any code, and again against the branch on 2026-09-13.
**Base:** `main` at `07a036d` (v1.0.0.0). This document was first drafted
under the "Increment 13" label; that label shipped as body ingestion.
**Supersedes:** [`qmd-search.md`](qmd-search.md) §3 and §5. That document's
investigation (§1, §2, §4) stands as the evidence base; its recommendation to
defer qmd and ship `sqlite-vec` was overruled by the user.
**Pinned:** `@tobilu/qmd@2.8.3` exact. It is also the only published dist-tag
(`npm view @tobilu/qmd version`, 2026-09-12). 2.8.3 shipped three security
fixes; do not track with `^`.
**Runtime prerequisites (Stage 0):**
- **Electron 44.3.0 exact (Node 24.20.0).** qmd 2.8.3 and its
  `better-sqlite3@13.0.3` both declare `engines.node >=22.0.0`. Electron
  33.4.11 ships Node **20.18.3**:

  ```
  ELECTRON_RUN_AS_NODE=1 node_modules/electron/dist/Electron.app/Contents/MacOS/Electron \
    -p process.versions.node          # 20.18.3 (same inside Brief-Dev.app)
  ```

  The first investigation ran qmd on the host's Node 26 and never saw this.
- **better-sqlite3 13.0.3 exact for Brief itself.** It is the first N-API
  release (`gypfile: false`, `node-addon-api ^8`), which dedupes it with qmd's
  copy.

## The decision

> "i want to promote qmd to be the search engine for the entire app instead of
> our homebrew code. Propose a plan between the DB and the markdown files that
> supports both keyword and semantic search using QMD. It's ok to download its
> 2GB model to make this feature work" (user, 2026-09-12)

> "Don't worry about measurements and focus on making QMD work fully. I'll be
> interested in having QMD interact with Claude somehow in the future from
> inside Brief" (user, second review, 2026-09-12)

**Increment 14 ships Stages 0 through 3**:
- Stage 0: runtime upgrade and the new file format.
- Stage 1: qmd keyword search replacing `content_fts`.
- Stage 2: a Contacts collection.
- Stage 3: model consent and hybrid search.

There is no measurement gate before semantic search. Stage 4 (packaging and
signing) is out. Search becomes submit-only.

Every choice below traces to a logged decision (ids in the
[review report](#gstack-review-report)). **Twenty-one are accepted shortcuts**,
each with a named ceiling and upgrade trigger. They're collected in
[Accepted shortcuts](#accepted-shortcuts), and each gets a
`gstack-shortcut(dec-<id>)` marker in the code that implements it. Several
of them are accepted **privacy or security risks**; §7 lists them without
softening.

---

## 1. What qmd owns

qmd indexes directories of files. A leg can move to qmd only if something
writes a document for it.

| leg | today | Increment 14 |
|---|---|---|
| `content` | FTS5 `MATCH` on `content_fts` | **qmd only**, collection `briefContent`: keyword now, hybrid after consent and a relaunch |
| `contacts` | `LIKE` on `display_name` (1,165 rows) | today's `LIKE` name matches **first**, then qmd hits from collection `briefContacts`, deduplicated |
| `topics` | `LIKE` on `name` | `LIKE` only. The table has 0 rows and no writer (TODOS.md P1) |

`content_fts`, its three triggers and `rebuildContentFts` are removed. There
is no FTS5 fallback; the user overruled keeping one ("instead of our homebrew
code").

---

## 2. The layers between the database and qmd

One authority per tier. Getting that boundary right is what keeps most
failures in §7 recoverable.

```
 ┌─ TIER 1 · AUTHORITATIVE (SQLite, brief.db, better-sqlite3 13.0.3) ───────────┐
 │ content   id source timestamp title preview context                          │
 │           body (raw, never indexed) · body_md · body_md_path (RELATIVE)      │
 │           body_status                                                        │
 │ contacts  id display_name metadata_json doc_path (migration 007)             │
 │ content_contacts                                                             │
 └───────────┬──────────────────────────────────────────┬───────────────────────┘
             │ writeBodyFiles()  during upsert           │ writeContactDocs()
             │   (still skips empty bodies, see §3)      │ backfill worker, after each
             │ convertCorpus()   one-shot, first job in  │ backfill completes and after
             │   startBackfillAfterWindow                │ Disconnect, before qmd update()
             │ (both run in the BACKFILL worker)         │
             ▼                                           ▼
 ┌─ TIER 2 · DERIVED FILES  (write .tmp then rename; .md.meta first, .md last) ─┐
 │ <userData>/content-md/<source>/<slug>-<sha16(id)>.md                         │
 │     # <title>            or   # —         (always the first line)            │
 │     <body_md>            (preview instead, only when body_md is empty)       │
 │ <userData>/content-md/<source>/<slug>-<sha16(id)>.md.meta   (YAML)           │
 │     source · id · timestamp · participants · deep_link · body_status         │
 │                                                                              │
 │ <userData>/contact-md/<slug>-<sha16(contactId)>.md                           │
 │     # <display_name>                                                         │
 │     organization · job title · nickname                                      │
 │     Recent conversations: up to 20 titles from the last 90 days              │
 └───────────┬──────────────────────────────────────────────────────────────────┘
             │ qmd update(): fast-glob **/*.md, a FULL synchronous rescan
             ▼
 ┌─ TIER 3 · PURE CACHE  <userData>/qmd/index.db (+ -wal, -shm) ────────────────┐
 │ collections: briefContent → content-md   briefContacts → contact-md          │
 │ documents · content (a second copy of every body) · content_vectors          │
 │ documents_fts (filepath, title, body) · llm_cache (the USER'S OWN QUERIES)   │
 │ Delete it and update() + embed() rebuild it from Tier 2.                     │
 └──────────────────────────────────────────────────────────────────────────────┘
```

**The joins, Tier 3 back to Tier 1.** Both are exact string matches:

```
qmd hit "qmd://briefContent/gmail/re-q3-launch-1a07da6ba329e96e.md"
  strip "qmd://briefContent/"  ─▶ content.body_md_path    [idx, migration 005]
qmd hit "qmd://briefContacts/5f0c…-9b1e2d3c4a5b6c7d.md"
  strip "qmd://briefContacts/" ─▶ contacts.doc_path       [idx, migration 007]
```

- `toBodyMdPath()` / `toContactDocPath()` reject a hit from the wrong
  collection and any path containing `..`.
- A hit can resolve to no row in either direction: a row deleted after qmd's
  last `update()`, or a file pruned before the next rescan. Drop the hit and
  never throw.
- **The search worker never opens Brief's database.** The join stays in main,
  and anything that needs rows (the converter, the contact writer) runs in the
  backfill worker. That keeps one writer per process and keeps DB concerns out
  of the process that loads llama.cpp.

---

## 3. File format, and why

### What qmd 2.8.3 does with metadata

This was read from the 2.8.3 package's `dist/`. 2.8.3 is the latest release.

- **Frontmatter is indexed verbatim.** The whole file goes into the FTS
  `body` column, every chunk, every embedding, and reranker input
  (`store.js:1298`, `:2238`, `:1619`, `:4527`). Nothing strips it. The
  unreleased metadata feature on `main` keeps frontmatter "ordinary
  searchable content" too.
- **qmd ranks on the title and the path, and nothing else.**
  - The title is the first `#`/`##` heading, else the **filename stem**
    (`store.js:2184`, `:2214`).
  - BM25 weights are `bm25(documents_fts, 1.5, 4.0, 1.0)` for filepath, title
    and body (`store.js:3214`). One read of `store.js:2241` says the filepath
    column holds `collection/path`, so directory and filename words count.
  - The title is prepended to every chunk's embedding as
    `title: ${title || "none"} | text: ${text}` (`llm.js:84`).
- **`context` is only returned with results.** It is never used for scoring,
  expansion or reranking (`store.js:3257`, `:3577`, `:4527`).
- **There is no recency signal, boost or scoring hook.** FTS rows carry
  `modifiedAt: ""` (`store.js:3254`).

On the live corpus, frontmatter is **69% of every iMessage file** (293-byte
median). Leaving it in means every iMessage embeds to nearly the same point.

### The format

```
# Re: Q3 launch: final numbers        ← title slot: 4x BM25 weight + embedding title
                                      
Anna, the revised figures are…        ← body_md
```

- **The first line is always a heading.** It is `# <title>` when the row has
  one, and **`# —`** otherwise.
  - All 3,127 iMessage rows are title-less. Without a heading, qmd would use
    the filename (the slugged message UUID) as the title and prepend it to
    every iMessage embedding.
  - `# —` still counts as a title, because qmd's heading regex needs one
    non-space character.
  - The keyword tokenizer drops punctuation, so no word floods the title
    field. The first review picked `# none` (matching EmbeddingGemma's
    documented untitled form), but that put "none" in 3,127 titles. The cost
    of `# —` is that embeddings read `title: —`.
  - Collapse any newline in a title to a space.
- **Subject lines now outweigh body text.** A titled row scores its subject
  at 4.0 in the title field plus 1.0 from the heading line in the body, where
  `content_fts` weighted title and body equally. This is expected, not a bug.
- **`preview` is written only when `body_md` is empty.** It is a lossy excerpt
  of the body for every source that has one. The one-time converter uses this
  to write files for the **42 rows** (41 iMessage, 1 Apple Mail) that have
  none today. When title, body and preview are all empty, write no file.
- **`writeBodyFiles` itself is unchanged and still skips empty bodies**
  (`src/index/upsert.ts:232-233`; accepted regression `8f1dcbaa`). Every new
  empty-body row that arrives after the upgrade (a not-downloaded Apple Mail
  body, an attachment-only iMessage) gets no file. After Stage 1 no qmd query
  can reach it, even though today `content_fts` matches it on title and
  preview.
- **Paths are unchanged** (accepted ranking cost `0aa94032`). Source directory
  words (`gmail`, `apple`, `notes`, `mail`, `imessage`) and Apple Mail
  Message-ID slug fragments (`outlook`, `com`) sit in the 1.5-weighted
  filepath column of every document from that source.
- **Machine metadata goes to `.md.meta`** (YAML: source, id, timestamp,
  participants, deep_link, body_status). qmd's `**/*.md` glob never matches
  it. Files opened outside Brief stay self-describing.
- **qmd's result order is final.** There is no Brief-side recency or
  contact-affinity re-rank. Ranking and synthesis move to a later LLM answer
  overlay (TODOS.md P2). That overlay must never wire Claude to qmd's MCP
  server, whose `get`/`multi_get` tools return raw bodies with no context
  tier.

### Writing it

- **`ContentFileMeta` moves to `src/shared/types.ts`.** The upsert writer
  port in `src/index/upsert.ts` and `src/main/contentBodyStore.ts` both import
  it, so drift becomes a compile error. This closes the TODOS.md P2 item.
- **The write-skip compares BOTH renders.** It skips only when `.md` and
  `.md.meta` both match, so a metadata-only change still rewrites the
  sidecar.
- **Writes are atomic.** Each file goes to a dot-prefixed `.<name>.tmp` and is
  then `renameSync`ed, sidecar first and `.md` last, so the `.md` rename is
  the commit point.
  - qmd rescans read files synchronously from another process
    (`store.js:1298`) and skip whitespace-only files.
  - `pruneOrphans` also sweeps `.md.meta` and stale `*.tmp`.
  - `mkdirSync` runs once per source, not once per row.

### The one-time corpus converter

The 9,020 files on disk are in the old frontmatter format. A format change
isn't self-applying, because the filename stays the same and the write-skip
compares bytes.

- **Where:** a `convert-corpus` request in `src/main/backfill-worker.ts`,
  which owns the DB connection and `contentBodyStore`.
- **What:** for every content row, render the new `.md` + `.md.meta` from
  the row, then write through the both-renders write-skip. Re-running it is
  the resume path; a finished corpus writes nothing. It also creates the 42
  missing files.
- **When:** `startBackfillAfterWindow()` dispatches it **first**, before that
  function's connector backfills. That ordering exists **only in that
  function** (accepted `6733bebb`).
  - The worker starts every request immediately
    (`backfill-worker.ts:153`, `void handleBackfill(...)`).
  - A Connect click, `resumeGmail` or Clear index during the conversion can
    run concurrently with it.
  - A Clear index mid-conversion can recreate files for rows it just deleted,
    and the post-clear `update()` indexes them.
  - A Disconnect mid-conversion runs `forget()`'s `update()` over files not
    yet converted.
- **Gate:** main dispatches qmd's first `update()` from that function only
  after the converter reports `done`.
- **Not in `onMigrated`:** that callback is synchronous
  (`src/db/index.ts:57`), fires inside `open()` before the window paints, and
  fires once ever.

### Contact documents

The format below was extended on 2026-09-14 by docs/designs/contact-docs.md
§4.8: documents now carry every Address Book field with its label, every
source's emails, phones and handles, and each phone in the forms people type.
That section is the current definition; the rest of this one still holds.

```
# Anna Lopez
Acme Corp · Finance Director · Finance · Annie
Email (work): anna@acme.com
Phone (mobile): +15085551234 · (508) 555-1234 · 5085551234
Birthday: March 4
Recent conversations:
- Re: Q3 launch: final numbers
- Lunch?
- Receipts for the 2025 return
```

- **Path:** `<userData>/contact-md/<slug>-<sha16(contactId)>.md`. The path is
  a pure function of the contact id, stored in `contacts.doc_path`
  (migration 007).
- **Heading:** `# <display_name>`, collapsed to one line.
- **Card line:** `organization · jobTitle · department · nickname` from
  `metadata_json`, omitted when all are empty. Addresses, birthday and URLs
  were first left out as embedding noise; they are in since contact-docs.md
  D2, and an Apple Contacts Disconnect now clears them before re-rendering.
- **Recent conversations:** up to 20 content titles from the last 90 days,
  newest first. A title-less row contributes the first line of its `body_md`,
  stripped of leading markdown and capped at ~80 characters.
  - Use **one** windowed query (`ROW_NUMBER() OVER (PARTITION BY contact_id
    ORDER BY timestamp DESC)`), not 1,165 queries.
  - Inject the clock.
- **Brief summaries stay out.** `src/db/disconnect.ts` never touches the
  `briefs` table, so a summary built from Gmail would survive a Gmail
  Disconnect. That gap in existing code was spun off as its own task.
- **When written:** by `writeContactDocs` in the backfill worker, after each
  backfill completes and after a Disconnect, always **before** qmd's
  `update()`. Writes are atomic, orphans are pruned by contact id, and Clear
  index wipes the directory.

---

## 4. Search, end to end

> **Superseded (2026-09-15):** search runs as you type again, on `searchLex`
> only, with Enter disabled, no AI Mode card and no `contentMode`. See
> [`search-ask-chats.md`](search-ask-chats.md) §4.2 (D14 to D33). The
> submit-only rules in this section are history.

**Search is submit-only.**
- `SearchBar` fires on Enter or a Search button click. Typing never searches.
- From Home, submit routes to `/search?q=`. `SearchPage` runs `?q=` on load.
- The 150 ms debounce, `MIN_QUERY_CHARS` and the keystroke latency probe
  (`window.__briefSearchFirstResultMs`) are removed.
- The existing stale-response guards stay: `latestQueryRef` in `SearchBar`
  and the `cancelled` flag in `SearchPage`.

```
  renderer                        main                                  qmd utilityProcess
 ──────────                      ──────                                ────────────────────
  SearchBar  (Enter | button)
     │ brief:search(q)            (handler is async now)
     ▼
  ┌────────────────────────────────────────────────┐
  │ contacts: LIKE (unchanged)  ∪  qmd briefContacts│──┐
  │ topics:   LIKE (unchanged)                      │  │
  │ content:  qmd briefContent ─────────────────────│──┼─▶ qmdClient.search(q, collection)
  └────────────────────────────────────────────────┘  │     query passed AS TYPED
                                                        │     ┌──────────────────────────────────┐
                                                        │     │ worker env fixed at fork:        │
                                                        │     │ GGML_METAL_NO_RESIDENCY=1        │
                                                        │     │ XDG_CACHE_HOME, QMD_*_MODEL      │
                                                        │     │ then await import('@tobilu/qmd') │
                                                        │     │ semantic on at fork?             │
                                                        │     │  yes ─▶ store.search()  hybrid   │
                                                        │     │  no  ─▶ store.searchLex() BM25   │
                                                        │     └───────────────┬──────────────────┘
                                                        │   qmd:// paths + scores, qmd ORDER FINAL
  ┌─────────────────────────────────────────────────────▼───────────────────────┐
  │ join on body_md_path / doc_path; drop hits with no row                      │
  │ markTerms(body_md, terms): FULL body, linear time, \x01…\x02 markers        │
  │ SearchResults { contacts, topics, content, contentStatus, contentMode }     │
  └─────────────────────────────────────────────────────┬───────────────────────┘
     ┌────────────────────────────┐                     │
     │ SearchResultsPanel         │◀────────────────────┘
     │ renderSnippet unchanged    │   contentStatus: ok | indexing | unavailable
     │ per-status copy            │   contentMode:   keyword | hybrid
     └────────────────────────────┘
```

### The result contract

`SearchResults` gains `contentStatus` and `contentMode`. The status covers
every qmd-backed leg, contact hits included. **The content leg never
throws:**

| state | when | panel shows | contacts/topics |
|---|---|---|---|
| `ok` | index built, query ran | results, or "No matching content" | returned |
| `indexing` | converter pending, or the first `update()` not finished | "Search index is rebuilding" | returned |
| `unavailable` | the worker rejected or exited, including hybrid `search()` rejecting on a bad model | "Search is unavailable" | returned |

`contentMode` is `keyword` or `hybrid`.

### Queries are passed through as typed (accepted regression `1f5101ac`)

qmd's `sanitizeFTS5Term` deletes every character but letters, digits, `'` and
`_` from a term (`store.js:2972`).

**Correction, Stage 1 (2026-09-12).** The first review read the sanitizer
alone and recorded `gmail.com` → `"gmailcom"*` → **0** hits (741 as an FTS5
phrase). qmd 2.8.3 checks for a dotted token first (`isDottedToken`), so
`gmail.com` becomes `"gmail"* AND "com"*` and a domain still finds the
documents that contain it. What returns nothing is every other punctuated
term: `anna@gmail.com` becomes `"annagmailcom"*`, and URLs and colon terms
collapse the same way. Found by `src/main/qmd-fixture-integration.test.ts`.

The integration test pins this with the marker. Otherwise:
- Terms are joined with AND and prefix-matched (`store.js:3122-3144`).
- Quotes form exact phrases, and a leading `-` means NOT.
- Bare `AND`/`OR`/`NEAR` become literal words.
- `searchFTS` has no catch, so the worker wraps it.

### Snippets (accepted shortcut `4c178606`, cost corrected by `3b605026`)

- **Replacing `snippet()`:** dropping `content_fts` removes
  `snippet(content_fts, 1, …)`. Its replacement is
  `markTerms(bodyMd, terms)` in `src/shared/`, over the **full** `body_md`
  with no excerpt window.
- **Why not qmd's snippets:** `extractSnippet` returns raw source bytes behind
  a `@@ … @@` header with no escaping.
- **Unchanged:** `renderSnippet` in `SearchResultsPanel.tsx` still splits the
  `\x01`/`\x02` markers into real `<mark>` JSX, so there's still no
  `dangerouslySetInnerHTML`.
- **What this costs:**
  - `.search-row__snippet` is `white-space: nowrap; overflow: hidden;
    text-overflow: ellipsis` (`styles.css:535-541`). A row shows only the
    first line of `body_md`, so a match deeper in a message is highlighted
    off-screen, which is most email hits.
  - Subject-line matches get no highlight, because the heading isn't part of
    `body_md` in the DB.
  - Up to 8 full bodies per group cross IPC.
- **Required regardless:** `markTerms` runs in linear time, with
  case-insensitive `indexOf` scanning and no regex built from user input (the
  repo's two ReDoS learnings).

---

## 5. Models: consent, location, lifecycle

> **Superseded in part (2026-09-15):** search no longer calls hybrid
> `search()`. It stays on `searchLex` with semantic search on, and the models
> only feed embeddings for the planned Ask feature, so the missing `searchLex()`
> fallback below no longer affects search. See
> [`search-ask-chats.md`](search-ask-chats.md) D14.

2.10 GiB, three GGUFs, fetched only after explicit consent.

```
embed     embeddinggemma-300M-Q8_0.gguf              333,590,944 B
rerank    qwen3-reranker-0.6b-q8_0.gguf              639,153,184 B
expand    qmd-query-expansion-1.7B-q4_k_m.gguf     1,282,438,912 B
                                                 ──────────────────
                                                  2,255,183,040 B  ≈ 2.10 GiB
```

- **Consent, once.** A Settings action reads "Enable semantic search:
  downloads 2.1 GB". Preferences move from `PREFS_VERSION` 3 to 4 with
  `semanticSearch: 'off' | 'downloading' | 'restart-required' | 'on'`.
- **Download** (accepted `0c783848`, `105b3d56`, `e9ae90cf`). Each model is a
  plain HTTPS GET of qmd's own default URLs (`dist/llm.js:114-117`, `hf:…`
  resolving **`main`**) into `<userData>/qmd/models/`.
  - The file is written straight to the final path, with no commit pin, no
    sha256, no `.partial` rename and no resume.
  - Progress and cancel reach Settings over IPC from main, which runs the download (see the Stage 3 correction below).
  - **The qmd worker inherits Brief-Dev's TCC grants,** like the backfill
    worker that already reads FDA-gated Notes, Mail and iMessage stores. So
    llama.cpp parses these files with Full Disk Access. A swapped model on a
    mutable branch (one repo is a personal account, `tobil/`) is a
    local-data exfiltration risk under CLAUDE.md core rule #1, accepted.
  - For reference only, not enforced, these are the values observed on
    2026-09-12. A mismatch is the upgrade trigger:

    | model | commit | sha256 |
    |---|---|---|
    | embed | `0f741b5a6585bd53aeb15cd1372c56f2a0f65e12` | `b5ce9d77a3fc4b3b39ccb5643c36777911cc4eb46a66962eadfa3f5f60490d63` |
    | rerank | `a02f48bb4f057028298c21fa033da2b30d7742d5` | `22c9979ce4fbcdc5acdc310c6641c32797eff1aa980b8f7a2db8a8ea23429a48` |
    | expand | `7816de0b72572c6c860ca1eddf97ba9e7fb8cc65` | `000dfb1c06efa6a049e9f64ba921c3740e2454f62abab6fa10e77bd30bb2bcc0` |

- **Block accidental downloads structurally.**
  - Until semantic search is `on`, the worker is forked with
    `QMD_EMBED_MODEL`, `QMD_RERANK_MODEL` and `QMD_GENERATE_MODEL` pointed at
    **nonexistent local** paths.
  - `XDG_CACHE_HOME` points at `<userData>/qmd/cache`.
  - `semanticSearch` becomes `on` only after the download finishes and Brief
    relaunches.
- **Env reaches the worker through `fork`, before qmd is imported.**
  `UtilityClient`'s `ForkFn` carries `env`, and the worker loads qmd with
  `await import('@tobilu/qmd')` after the env is in place.
  `GGML_METAL_NO_RESIDENCY=1` has the same constraint.
- **Turning semantic search on takes a relaunch** (accepted `58033e0e`).
  - qmd reads `QMD_*_MODEL` at store construction (`llm.js:126`, `:506`) and
    `XDG_CACHE_HOME` at import (`llm.js:143`).
  - Its tokenizer singleton is never replaced (`llm.js:1713`).
  - So when the download finishes, Settings shows "Restart Brief to turn on
    semantic search" and calls `app.relaunch()`, the pattern from the FDA
    flow in `src/main/fda.ts`.
  - There is no `searchLex()` fallback when hybrid rejects, and no worker
    recycle after embedding. (The embed-until-done loop was added on
    2026-09-13; see the upgrade note below.)
- **A model change invalidates every vector.** Store each model URI in qmd's
  `store_config`, compare on worker start, and on mismatch run
  `Maintenance.clearEmbeddings()`. This compares names, not bytes.
- **What "done embedding" means:** `getStatus().needsEmbedding === 0`,
  `EmbedResult.errors === 0` and `hasVectorIndex`. A resolved `embed()` is not
  done, because qmd stops an embed session at 30 minutes (`store.js:1731`).
  A partial embed used to stay partial until the next cadence trigger.

**Upgrade, 2026-09-13 (`58033e0e`, embed half).** The first real embed, over
11,201 documents, stopped at the 30-minute cap with 8,533 left and 111 chunk
errors, which met this shortcut's upgrade trigger. `embedUntilDone`
(`src/main/qmdEmbed.ts`) now runs passes until `needsEmbedding` is 0 or a pass
embeds no chunks. The second condition is load-bearing: qmd removes a
document's partial vectors at the end of each batch, so a document with a chunk
that never embeds stays counted forever. Each pass logs its failures grouped by
reason, with a few example paths; qmd's session cap also records the chunks it
cut off as failures (`LLM session expired before embedding chunk`), so a
non-zero error count is not by itself a broken chunk. Clear index stops the
loop through `QmdClient.indexEpoch()`. The keyword fallback half remains
accepted.

**Correction, Stage 3 (2026-09-13).** Four things landed differently from the
bullets above.

- **The download runs in main, not in the qmd worker.** Clear index disposes
  the qmd worker, which would kill a 2.1 GB download partway, and that worker's
  environment points qmd at nonexistent models on purpose.
  `SemanticSearchController` (`src/main/qmdModels.ts`) streams with `fetch` in
  main, which is async I/O and does not block the event loop. Progress reaches
  Settings as `brief:semantic-search-changed` events, and Cancel is an IPC call
  that aborts the fetch.
- **Only the embedding model is compared.** Stored vectors come from the
  embedding model alone. The reranker and the query-expansion model never touch
  them, so clearing on their change would force a full re-embed for nothing.
  The worker keeps the embedding model's file name under `brief_embed_model` in
  `store_config`, and clears vectors when it differs, when a semantic-mode
  worker opens its store.
- **The observed commits are compared, not enforced.** Each download compares
  `x-repo-commit` with the table above and logs a warning on a difference, so
  `e9ae90cf`'s upgrade trigger shows up in `main.log` instead of relying on
  someone to notice.
- **Models are reused across checkouts.** userData is keyed on the app name,
  so main and every worktree share `<userData>/qmd/models/`.
  `brief-models.json` records each model's byte count when its download
  finishes; Enable skips a file of that size, and a boot after an interrupted
  download deletes only the unfinished file. A crash mid-write therefore leaves
  a file that is fetched again, never loaded, which narrows `105b3d56`.

---

## 6. Process model, cadence, invalidation

**Extract, don't copy.** Stage 0 extracts `src/main/utility-client.ts`:
`UtilityClient<Req, Res>` owns the fork seam, request-id multiplexing, the
pending map, exit handling and `dispose()`. `backfill-client.ts` and
`qmd-client.ts` become thin typed wrappers.

- **The extraction is as-is** (accepted `5d1ad01f`), with two exceptions:
  - **`ForkFn` carries `env`.**
  - **The stale-exit race is fixed** (`f4f69466`). Today `dispose()` nulls
    `child` immediately, and the exit handler rejects all pending requests
    and nulls `this.child` without checking which child exited
    (TODOS.md:113). Clear index kills the worker on purpose, which would turn
    a late exit into two live qmd processes on one `index.db`. So:
    - `dispose()` returns a promise that resolves on that child's `exit`;
    - the exit handler ignores a child that is no longer current;
    - `FakeWorker.kill()` fires `exit` in tests.
- **Still not built:** per-request deadlines, kill-and-refork on a wedged
  worker, and worker log forwarding.

**A separate `utilityProcess` for qmd**, for three reasons:
1. `GGML_METAL_NO_RESIDENCY=1` must be set before the native binding loads.
2. A backfill holds long `BEGIN IMMEDIATE` transactions.
3. Resident models should die with the search worker.

**No job queue in the qmd worker** (accepted `b42e168a`). IPC calls go
straight to qmd methods. The qmd 2.8.3 SDK serializes nothing:
- `update()` is a fully synchronous rescan (`store.js:1280-1313`); read and
  hash alone took 0.27 to 1.36 s today.
- Two `embed()` calls can overlap.
- `close()` during an embed disposes model contexts still in use.
- `Maintenance.run()` ends in a synchronous `VACUUM`.

**Cadence** (accepted `46ccd6da`, `6733bebb`). qmd's `update()`, then
`embed()` when semantic search is on, runs **only** at:

```
convert-corpus done (first launch after upgrade)  ─┐
each completed backfill (startBackfillAfterWindow, ├─▶ writeContactDocs ─▶ update() ─▶ embed()
  a Connect-triggered backfill, resumeGmail)       │                                 (semantic on)
Disconnect (inside forget)                         │
Debug → "Rebuild search index"                    ─┘
```

- There is no 500-upsert trigger, no idle trigger, and no dirty flag
  collapsing overlapping requests.
- Rows imported mid-backfill aren't keyword-searchable until that backfill
  finishes, and `contentStatus` still reports `ok`.
- A launch can run several rescans in a row.
- Nothing here runs on the boot path before the window paints.

**Invalidation**

| event | Brief side | qmd side |
|---|---|---|
| **Disconnect** (order as specified, accepted `3baaaddd`) | abort in-flight work and wipe rows (tx) + `wipeSource()` **in the same tick**; regenerate contact docs | `await qmdClient.forget(source)`: `update()` then full `Maintenance.run()` (clears `llm_cache`, deletes inactive docs and orphans, `VACUUM`) in the **running** worker |
| **Clear index and re-backfill** (`brief:clearIndex`) | `wipeAll()` content-md **and** contact-md; clear cursors; `runRealBackfill()` | **`await qmdClient.dispose()`** (kill, resolved on exit), then unlink `index.db`, `-wal`, `-shm`. The next search forks a clean worker. An in-flight search reports `unavailable` |
| **Model change** | none | `clearEmbeddings()` on worker start |
| **Routine removals** (orphan prune, retitled notes, re-slugged rows) | `pruneOrphans` at boot | **none** (accepted `97700756`) |

**What the accepted Disconnect order leaves open** (`3baaaddd`):
- `index.ts:1934-1939` aborts and wipes in one tick, but the worker honors
  abort only between batches. A Gmail batch in flight can commit rows and
  write `.md` files after the wipe, and a later rescan indexes them. With
  maintenance only on Disconnect, nothing removes them again.
- An `embed()` running during `forget()` keeps inserting vectors for the
  wiped source.

**`brief:disconnectConnector` becomes async.** It is
`(_e, id): ConnectorState =>` today (`src/main/index.ts:1846`). A sync
handler returns before qmd has been told anything, so an ordinary Cmd-Q
would leave the account searchable. The button gets a pending state.

```ts
ipcMain.handle('brief:disconnectConnector', async (_e, id): Promise<ConnectorState> => {
  …abort + wipe rows (tx) and files as today…
  await backfillClient().writeContactDocs();   // drops the wiped source's subjects
  await qmdClient.forget(source);              // update() + Maintenance.run()
  return state;
});
```

Carry this marker from the first review into the code:

```ts
// gstack-shortcut(dec-19f046f5): the privacy guarantee holds unless Brief
// crashes DURING the awaited forget() below. A hard crash there leaves this
// source's bodies searchable inside qmd until the next successful update().
// Upgrade when Brief ships to anyone but the author, or when this is
// observed once in the wild. Fix: write <stateDir>/qmd-pending-wipe.json
// before the row delete and replay it on boot before the search worker
// answers — the fda_check_pending pattern.
```

With no worker deadlines, a wedged worker makes this `await` never return.

---

## 7. Failure modes

**Critical gap** means no test, no handling, and silent. Every critical gap
below was accepted by explicit decision. **Ten** rows are critical gaps; five
of those are privacy or security exposures.

| path | realistic failure | test | handled | user sees | critical gap |
|---|---|---|---|---|---|
| Electron 44 + better-sqlite3 13 | TCC attribution, native rebuild or N-API binary breaks Connect or boot | probe + dual-runtime load + manual checklist | decision trigger (`cf2d3e0e`) | denied prompt or no window | no |
| convert-corpus | crash mid-run | yes | re-run is idempotent | nothing | no |
| Clear index or Connect during conversion | converter races a backfill, or recreates files for deleted rows | no | no | deleted mail back on disk and in search | **yes, accepted `6733bebb` (privacy)** |
| qmd index missing | first launch, or after Clear index | yes | `contentStatus: indexing` | "Search index is rebuilding" | no |
| qmd worker wedged | native hang in qmd/llama | no | no | stale results; Disconnect spins forever | **yes, accepted `5d1ad01f`** |
| worker restarted by Clear index | late exit from the killed worker | yes (race test) | generation-checked exit, awaited dispose | nothing | no |
| overlapping `embed()` | a Connect backfill completes while the post-launch embed runs | no | no | partial or garbled vectors | **yes, accepted `b42e168a`** |
| truncated model file | Wi-Fi drop mid-download | no | no | "Search is unavailable"; possible crash loop | **yes, accepted `105b3d56`** |
| swapped model file | a repointed `main` serves a malicious GGUF, parsed with Full Disk Access | no | no | nothing | **yes, accepted `e9ae90cf` (security)** |
| embed stops at 30 min | first embed of ~9,000 docs | `qmdEmbed.test.ts` | passes repeat until nothing is left or a pass embeds nothing (upgraded 2026-09-13) | hybrid results missing part of the corpus until the loop finishes | no |
| search during backfill | rows imported mid-backfill not yet indexed | no | no | "No matching content" for mail visible in Brief | **yes, accepted `46ccd6da`** |
| routine removals | soft-deleted bodies accumulate in `index.db` | no | no | nothing; file grows | **yes, accepted `97700756`** |
| Disconnect with a batch or embed in flight | batch commits after the wipe; embed adds vectors | no | no | disconnected mail searchable again | **yes, accepted `3baaaddd` (privacy)** |
| new empty-body row | `writeBodyFiles` skips it | e2e/increment-11 (pinned) | the next launch's corpus conversion writes the file | message unfindable by its subject until a relaunch | **yes, accepted `8f1dcbaa`, reaffirmed 2026-09-12** |
| hybrid rejects on a bad model | rerank/generate file missing or corrupt | fake-store test | maps to `unavailable` | "Search is unavailable" though keyword works | no (visible) |
| punctuated query | an email address, a URL, a colon term (a dotted domain still matches, §4) | pinned test | no | zero content hits | no (pinned), accepted `1f5101ac` |
| source-name query | `gmail`, `notes`, `outlook` match through paths | no | no | a whole source ranks high | no (visible), accepted `0aa94032` |
| full-body snippets | a match deep in an email | no | no | highlight clipped off-screen | no (visible), accepted `3b605026` |
| Disconnect | crash during awaited `forget()` | integration asserts the normal path | marker `19f046f5` | account searchable until next `update()` | no, accepted in first review |
| Clear index | search in flight during the kill | yes | status mapping | brief "Search is unavailable" | no |
| hit with no row | row deleted after the last rescan | yes | drop the hit | one fewer result | no |
| future `ContentSource` named `build`/`dist`/`vendor` | qmd hard-excludes the directory | yes | test fails | nothing | no |
| `configPath` used | reaches the `.qmd/index.yml` `update:` command path fixed in 2.8.3 | yes | test fails | nothing | no |
| Disconnect, `forget()` rejects | worker error during the purge | no | logged only | a normal Disconnect; text stays in `index.db` | **yes, accepted `8568470e` (privacy, third review)** |
| Clear index, concurrent rescan | a Gmail backfill finishes during `dispose()` and forks a worker on the old `index.db` | T22 | T22 reset gate | cleared content searchable until the worker restarts | no, once T22 lands |
| corpus conversion throws | full disk or a corrupt row | no (`3a3cee2e`) | T21 skips the rescans | "rebuilding" until a later launch converts | no, once T21 lands |
| first real download after `f990c25` | huggingface.co's redirect differs from the test imitation | local server only | no | "Download failed" or no commit logged | no (visible), accepted `bc411821` |
| Disconnect, the wipe throws | `rmSync` ENOTEMPTY while a backfill writes into the source folder | no | no | the source stays searchable; a Gmail Disconnect keeps its tokens and syncs again | **yes, accepted `e0cc20e2` (privacy, /review)** |
| semantic search on, the worker crashes loading models | Metal memory, or a damaged model of the recorded size | no | no | all content search unavailable on every launch | no (visible), accepted `9a18a9a8` |
| a second launch on one profile | `open -n`, or a double launch during a download or import | e2e/increment-14-single-instance | `requestSingleInstanceLock` | nothing: the second launch quits | no |

**Settled (2026-09-13, qmd 2.8.3 `store.js`):** an edited file does not strand
its old body. `reindexCollection` rewrites a changed file's document with the
new hash (`updateDocument`, `store.js:1329`) and ends every rescan with
`cleanupOrphanedContent(db)` (`store.js:1351`). That call deletes content whose
hash no document row references (`store.js:2026-2031`). A removed file is only
deactivated (`store.js:1347`), and an inactive row still references its hash,
so a removed file's body stays in `index.db` until `Maintenance.run()` deletes
inactive documents. That is `97700756`'s accepted ceiling.

---

## 8. Tests

### Regressions: mandatory, these replace tests the change breaks
- `src/db/search.test.ts:100-210` content-leg tests, re-pointed at qmd through
  the client with a fake store.
  - Pin multi-term **AND with prefix** semantics.
  - A query containing `" - : * ( ) AND NEAR` returns `contentStatus: ok`,
    never `unavailable`.
  - An email address returning zero content hits is pinned with marker
    `dec-1f5101ac` (a dotted domain matches; see the §4 correction).
- `src/db/migration.test.ts:49-151` (`content_fts` exists, triggers, rebuild)
  is replaced by migration 006 applied to a **populated** v5 database. It
  asserts the table and triggers are gone and rows survive. Migrations 005
  and 007 likewise get tested on populated databases.
- `src/index/upsert.test.ts:251` (FTS indexes markdown, not markup) is
  replaced by "the `.md` carries markdown, never markup".
- `src/main/contentBodyStore.test.ts:223-321` frontmatter tests are rewritten
  for the heading plus sidecar format. Keep a legacy-frontmatter read test;
  `read()` must still work before the converter finishes.
- `e2e/increment-3.spec.ts` tests 3-7 and 11 are rewritten for submit-only
  search; the keystroke-latency test is removed. The search helpers in the
  `increment-5`, `increment-11` and `increment-12` specs wait for
  `contentStatus: 'ok'`.
- `src/main/backfill-client.test.ts:77-221` (14 tests) move to
  `utility-client.test.ts`.
- Electron 44 + better-sqlite3 13.0.3:
  - `npm run check`, `npm test` and `npm run test:e2e`;
  - one `better-sqlite3` binary opens a DB under `npm test` (host Node) and
    inside Brief-Dev.app;
  - a manual real-mode checklist (Contacts, Calendar and FDA grants on
    Brief-Dev.app; one expected Gmail reconnect).

### New unit tests (vitest, no models, no network)
- `renderContentFile`:
  - `# <title>` or `# —` on the first line;
  - newlines in a title collapse;
  - preview only when the body is empty;
  - no file when title, body and preview are all empty;
  - `.md.meta` round-trips.
- Write-skip rewrites when only the sidecar changed. Temp-plus-rename leaves
  no `.md` visible mid-write. `pruneOrphans` sweeps `.md.meta` and `*.tmp`.
- `convert-corpus`:
  - rewrites a legacy file from its row;
  - creates files for bodyless rows;
  - writes nothing on a second run;
  - `startBackfillAfterWindow` doesn't dispatch `update()` before `done`.
- `writeContactDocs`:
  - card line;
  - 20-title cap and 90-day window with an injected clock;
  - iMessage first-line fallback;
  - a Disconnect regeneration drops the wiped source's subjects;
  - orphan contact files pruned;
  - one windowed query.
- `UtilityClient`:
  - `ForkFn` passes `env`;
  - `dispose()` resolves only after the child's exit;
  - **a late exit from a disposed child neither rejects the new child's
    pending requests nor clears it.**
- The worker module has no static import of `@tobilu/qmd`. `createStore` is
  never called with `configPath`. No `ContentSource` collides with
  `node_modules .git .cache vendor dist build`.
- `toBodyMdPath` / `toContactDocPath` round-trip real id shapes and reject
  `..` and the wrong collection.
- The join keeps qmd's order, drops missing rows, and deduplicates contacts
  with `LIKE` first. `contentStatus` / `contentMode` map every worker outcome.
- `markTerms`:
  - overlapping and case-insensitive terms, and a term inside a word;
  - linear time on a 150 KB adversarial body;
  - the XSS corpus string stays inert text.
- Worker branches through the injectable `createStore` seam:
  - semantic on → `search()`, off → `searchLex()`;
  - model URI change → `clearEmbeddings()`;
  - `forget` → `update()` + `Maintenance.run()`;
  - a hybrid rejection maps to `unavailable`.
- Preferences v3 → v4 migration. The download writes to the model path and
  flips state to `restart-required` (local HTTP server).
- `SearchBar`:
  - Enter and button fire; typing does not;
  - an empty submit is a no-op;
  - Esc and click-outside dismiss.
  - `SearchResultsPanel` renders the copy for each status.

### Integration (vitest, real qmd under host Node, models pointed at missing paths)
- Index a Brief-shaped corpus, run `searchLex`, and resolve to rows: order is
  preserved and snippets are marked.
- A `# —` title-less document is found by its body text, and no keyword
  matches the placeholder.
- Delete a file and run `update()`: 0 hits.
- Disconnect a source (no batch in flight): no hit from it, and its body text
  is **absent from `index.db`**, checked by querying qmd's own tables.
- With models pointed at missing paths, a full `update()` + `searchLex()`
  cycle leaves the cache directory at 0 B.
- `scripts/probe-qmd-electron.mjs` repeats `update()` + `searchLex()` under
  `ELECTRON_RUN_AS_NODE=1` against the dev bundle's binary.

### Opt-in real models
`e2e/qa-real-qmd-models.spec.ts` skips unless `BRIEF_QMD_MODELS_QA=1`, the same
pattern as `qa-real-gmail.spec.ts`. It runs consent, download, relaunch and
embed, then checks that a submitted search reports `contentMode: 'hybrid'`.

### Not added (accepted shortcut `438286f5`)
No new e2e spec for qmd search. No merge gate runs converter → qmd `update()`
→ worker fork under Electron's Node → IPC → join → panel, or
Disconnect-privacy and Clear-index recovery end to end.

---

## 9. Staging

| stage | ships | search state |
|---|---|---|
| **0** | Electron **44.3.0** exact + `electron-vite ^5` + `electron-builder ^26` + `@types/node ^24`; **better-sqlite3 13.0.3** exact (drop its `pretest` rebuild if one binary loads in both runtimes); natives rebuilt; `build-dev-app.sh` verify; `scripts/probe-qmd-electron.mjs`; `ContentFileMeta` → shared; heading (`# —` placeholder) + `.md.meta` format; atomic writes; `pruneOrphans` extension; `convert-corpus` job; migration **005** (`idx_content_body_md_path`); `UtilityClient` extraction + `ForkFn` env + stale-exit race fix; Stage-0 doc fixes | unchanged (FTS5); corpus in the new format |
| **1** | qmd worker + client (inline config, `createStore` seam); `searchLex`; `markTerms`; migration **006** drops `content_fts` + 3 triggers, retires `rebuildContentFts`; async `brief:search` + `contentStatus`/`contentMode`; submit-only `SearchBar`/`SearchPage`; Debug rebuild → `update()`; `clearIndex` awaited-kill path; async Disconnect + `forget`; cadence hooks; integration tests; Stage-1 doc fixes | keyword via qmd |
| **2** | migration **007** (`contacts.doc_path` + index); `writeContactDocs`; `briefContacts` collection; contacts leg = `LIKE` ∪ qmd | keyword over people too |
| **3** | Settings consent + download + prefs v4 + relaunch prompt; `embed()` at cadence triggers; hybrid `search()`; `clearEmbeddings()` on model change; opt-in real-model spec | **hybrid** |

The Electron upgrade is folded into Stage 0 (accepted `cf2d3e0e`). If
real-mode Connect for Contacts, Calendar or FDA regresses after Stage 0,
split the upgrade into its own commit series and bisect there.

### Docs and diagrams this change invalidates

Updating them is part of each stage's commit.

| location | what becomes wrong | stage |
|---|---|---|
| `src/main/contentBodyStore.ts:9-16` | tree shows title-derived 8-hex names; no `.md.meta` | 0 |
| `src/main/contentBodyStore.ts:25-31` | "`<slug>-<hash8>.md` … 8 hex"; code slices 16 | 0 |
| `src/main/contentBodyStore.ts:104-111` | "NOT for qmd … qmd sees this header as ordinary body text" is now the reason for the sidecar | 0 |
| `src/main/backfill-client.ts:1-17` | header diagram, once `UtilityClient` owns the plumbing | 0 |
| `CLAUDE.md` operational notes on the better-sqlite3 ABI flip (`npm test` vs `npx vitest`, "better-sqlite3 ABI in test process", "`npx playwright test` after `npm test`") | wrong once one N-API binary serves both runtimes (only if verified) | 0 |
| `src/db/migrations/004_content_body_md.sql:17-23` | diagram `body_md → content_fts → search` | 1 |
| `src/db/search.ts:5-9`, `:230-240` | "FTS5 MATCH against content_fts"; `rebuildContentFts` docblock | 1 |
| `src/renderer/src/components/SearchBar.tsx:5`, `:16`, `:32-44`, `:117` | "debounced ~50ms", keystroke latency, main-thread FTS rationale | 1 |
| `src/main/index.ts:26` | IPC table `brief:search → search(db, query, opts)` | 1 |
| `src/renderer/src/pages/DebugPage.tsx:203` | "Re-tokenizes every Content row into content_fts" | 1 |
| `docs/ARCHITECTURE.md:79-86`, `:247-256` | "What FTS5 indexes", the `search.ts` line | 1 |
| `CLAUDE.md:131-132` | FTS5 virtual table; `body_md` "is what FTS indexes" | 1 |

---

## NOT in scope

| item | why |
|---|---|
| Stage 4: asar-unpack node-llama-cpp and tree-sitter grammars, sign the 10 llama Mach-O objects, verify `install-app-deps` | no release pipeline (CLAUDE.md Distribution gap); TODO declined |
| LLM answer overlay on qmd results (Claude inside Brief) | TODOS.md P2; must go through `src/llm/router.ts`, never qmd's MCP server |
| Brief-side recency / contact-affinity re-rank | reversed; the overlay owns ranking |
| Topics documents | 0 rows, no writer (TODOS.md P1) |
| A measurement gate (retrieval quality, latency, throughput, RSS) | dropped by the user |
| `sqlite-vec`; keeping `content_fts` as a fallback | overruled |
| Query-expansion tuning / HyDE | qmd defaults first |
| The fourteen accepted shortcuts' upgrades | see [Accepted shortcuts](#accepted-shortcuts) |
| Brief summaries surviving Disconnect | existing bug in `src/db/disconnect.ts`, spun off as its own task |

## What already exists

| sub-problem | existing code | used how |
|---|---|---|
| per-source markdown files, id-derived paths, orphan prune, per-source wipe | `src/main/contentBodyStore.ts` | reused and extended (heading, sidecar, atomic writes, `.tmp` sweep) |
| DB access off main, sequential jobs after paint | `src/main/backfill-worker.ts`, `startBackfillAfterWindow()` | hosts `convert-corpus` and `writeContactDocs` |
| fork, request multiplexing, crash reject + refork | `src/main/backfill-client.ts` | extracted to `UtilityClient`, plus env and the race fix |
| DI fork seam + `FakeWorker` | `backfill-client.test.ts` | pattern for the `createStore` seam |
| XSS-safe highlight rendering | `renderSnippet` in `SearchResultsPanel.tsx` | unchanged |
| stale-response guards | `SearchBar` `latestQueryRef`, `SearchPage` `cancelled` | unchanged |
| relaunch after an OS-level change | `src/main/fda.ts` + `FdaRequestModal` | pattern for "Restart Brief to turn on semantic search" |
| wipe ordering + cursor clears | `brief:clearIndex` | extended with the awaited worker kill + index file removal |
| contact/topic `LIKE` legs | `src/db/search.ts` | kept |
| per-contact content aggregation | `src/db/contacts.ts:35-36` | pattern for the recent-subjects query |
| opt-in real-account spec | `e2e/qa-real-gmail.spec.ts` | pattern for the real-model spec |
| N-API native modules | the Apple Contacts/Calendar bindings (`node-addon-api`) | better-sqlite3 13 joins them |
| sha256-pinned downloads | `scripts/install-helper.cjs` | **not** reused for models |

## Worktree parallelization

| step | modules touched | depends on |
|---|---|---|
| S0a Electron 44 + tooling + better-sqlite3 13 + probe | `package.json`, `electron.vite.config.ts`, `scripts/`, `CLAUDE.md` | none |
| S0b file format + converter | `src/main/contentBodyStore*`, `src/main/backfill-worker*`, `src/shared/`, `src/index/` | none |
| S0c `UtilityClient` extraction + race fix | `src/main/backfill-client*`, `src/main/utility-client*` | none |
| S0d migration 005 | `src/db/migrations/` | none |
| S1a qmd worker, client, IPC, migration 006 | `src/main/`, `src/db/` | S0a-S0d |
| S1b submit-only search + status UI + `markTerms` | `src/renderer/`, `src/shared/` | the `SearchResults` type from S1a |
| S2 contacts collection | `src/main/backfill-worker*`, `src/db/` | S1a |
| S3 consent, download, hybrid | `src/renderer/` (Settings), `src/main/`, prefs | S1a |

- **Launch lanes A (S0a), B (S0b), C (S0c) and D (S0d)** in parallel
  worktrees and merge all four.
- **Then:** lane E (S1a) and lane F (S1b) in parallel, landing the
  `SearchResults` type change first in E. Then S2, then S3, sequentially.
- **Conflict flags:**
  - B and C both touch `src/main/`; coordinate the protocol types.
  - A and S1a both touch `electron.vite.config.ts`.
  - S2 and S3 both touch `src/main/index.ts`.
  - A changes the native module every other lane's tests load, so rebase B-D
    onto A before running `npm test`.

## Implementation tasks

Each task comes from a finding in this document.

- [x] **T1 (P1, human: ~3 days / CC: ~3.5h)** — runtime — Electron 44.3.0 exact + electron-vite ^5 + electron-builder ^26 + @types/node ^24 + better-sqlite3 13.0.3 exact
  - Surfaced by: runtime prerequisites; outside voice #12
  - Files: `package.json`, `electron.vite.config.ts`, `scripts/build-dev-app.sh`, `docs/BUILD.md`, `CLAUDE.md`
  - Verify: `npm run check && npm test && npm run test:e2e`; one better-sqlite3 binary opens a DB in both runtimes; manual Contacts, Calendar and FDA Connect on Brief-Dev.app
- [x] **T2 (P1, human: ~2h / CC: ~15min)** — runtime — `scripts/probe-qmd-electron.mjs` (qmd `update()` + `searchLex()` under the dev bundle's Node)
  - Surfaced by: runtime prerequisites
  - Files: `scripts/probe-qmd-electron.mjs`
  - Verify: `ELECTRON_RUN_AS_NODE=1 "$HOME/Library/Application Support/Brief-Dev/Brief-Dev.app/Contents/MacOS/Brief-Dev" scripts/probe-qmd-electron.mjs` exits 0
- [x] **T3 (P1, human: ~1 day / CC: ~45min)** — contentBodyStore — `# <title>` / `# —` heading + `.md.meta`, both-renders write-skip, temp+rename, `.tmp`/`.md.meta` prune; `ContentFileMeta` to shared
  - Surfaced by: §3
  - Files: `src/main/contentBodyStore.ts`, `src/main/contentBodyStore.test.ts`, `src/index/upsert.ts`, `src/shared/types.ts`
  - Verify: `npm test`
- [x] **T4 (P1, human: ~1 day / CC: ~30min)** — backfill worker — `convert-corpus` job dispatched first in `startBackfillAfterWindow`; creates the 42 bodyless-row files; gates that path's first `update()`; marker `dec-6733bebb`
  - Surfaced by: §3 converter
  - Files: `src/main/backfill-worker.ts`, `src/main/backfill-protocol.ts`, `src/main/index.ts`, `src/db/content.ts`
  - Verify: `npm test`; relaunch the dev app and confirm no `content-md` file starts with `---`
- [x] **T5 (P2, human: ~1h / CC: ~10min)** — db — Migration 005 `idx_content_body_md_path` on a populated v4 DB
  - Surfaced by: §2 joins
  - Files: `src/db/migrations/005_content_body_md_path_index.sql`, `src/db/migration.test.ts`
  - Verify: `npm test`
- [x] **T6 (P1, human: ~6h / CC: ~40min)** — main — Extract `UtilityClient<Req,Res>`; widen `ForkFn` with `env`; fix the stale-exit race (awaited `dispose()`, generation-checked exit, `FakeWorker` fires exit); marker `dec-5d1ad01f` covers deadlines and log forwarding
  - Surfaced by: §6; outside voice #1
  - Files: `src/main/utility-client.ts`, `src/main/utility-client.test.ts`, `src/main/backfill-client.ts`
  - Verify: `npm test` (14 moved tests + env + late-exit race test)
- [x] **T7 (P1, human: ~2 days / CC: ~1.5h)** — qmd worker — Dynamic import after env; inline config for both collections; `createStore` seam; `searchLex`/`search`/`update`/`embed`/`forget`/`status` handlers; markers `dec-b42e168a`, `dec-97700756`, `dec-0aa94032`
  - Surfaced by: §4-§6
  - Files: `src/main/qmd-worker.ts`, `src/main/qmd-protocol.ts`, `electron.vite.config.ts`, `package.json` (`@tobilu/qmd` 2.8.3 exact)
  - Verify: `npm test`
- [x] **T8 (P1, human: ~1 day / CC: ~45min)** — search — qmd client + join; `contentStatus`/`contentMode`; content leg never throws; pinned email-address test with marker `dec-1f5101ac` (domains match, §4 correction)
  - Surfaced by: §4
  - Files: `src/main/qmd-client.ts`, `src/db/search.ts`, `src/db/search.test.ts`, `src/shared/types.ts`
  - Verify: `npm test`
- [x] **T9 (P1, human: ~3h / CC: ~20min)** — shared — `markTerms` over the full body, linear time; marker `dec-4c178606` (ceiling per `3b605026`)
  - Surfaced by: §4 snippets
  - Files: `src/shared/markTerms.ts`, `src/shared/markTerms.test.ts`
  - Verify: `npm test`
- [x] **T10 (P1, human: ~4h / CC: ~30min)** — db — Migration 006 drops `content_fts` + triggers; retire `rebuildContentFts`; replace `migration.test.ts:49-151` and `upsert.test.ts:251`
  - Surfaced by: §1, §8
  - Files: `src/db/migrations/006_drop_content_fts.sql`, `src/db/search.ts`, `src/db/migration.test.ts`, `src/index/upsert.test.ts`
  - Verify: `npm test` on a populated v5 fixture
- [x] **T11 (P1, human: ~1 day / CC: ~1h)** — renderer — Submit-only `SearchBar`/`SearchPage`; per-status copy; rewrite e2e increment-3; helpers wait for `contentStatus: 'ok'`; marker `dec-438286f5`
  - Surfaced by: §4, §8
  - Files: `src/renderer/src/components/SearchBar.tsx`, `src/renderer/src/pages/SearchPage.tsx`, `src/renderer/src/components/SearchResultsPanel.tsx`, `SearchResultsPanel.test.ts`, `e2e/increment-3.spec.ts`, `e2e/increment-5.spec.ts`, `e2e/increment-11.spec.ts`, `e2e/increment-12.spec.ts`
  - Verify: `npm test && npm run test:e2e`
- [x] **T12 (P1, human: ~1.5 days / CC: ~1h)** — main IPC — async `brief:search`; Debug rebuild → `update()`; `clearIndex` awaits `dispose()` then unlinks `index.db`/`-wal`/`-shm` and wipes both dirs; async Disconnect in the specified order with a pending button (markers `dec-19f046f5`, `dec-3baaaddd`); cadence hooks with marker `dec-46ccd6da`
  - Surfaced by: §6
  - Files: `src/main/index.ts`, `src/preload/index.ts`, `src/renderer/src/pages/SettingsPage.tsx`, `src/renderer/src/pages/DebugPage.tsx`
  - Verify: `npm run check && npm test`
- [x] **T13 (P1, human: ~1 day / CC: ~45min)** — integration — Real qmd over a fixture corpus: order, `# —` findable by body, delete → 0 hits, Disconnect body absent from `index.db`, cache stays 0 B
  - Surfaced by: §8 integration
  - Files: `src/main/qmd-fixture-integration.test.ts`
  - Verify: `npm test`
- [x] **T14 (P2, human: ~1.5 days / CC: ~1h)** — contacts — Migration 007 `contacts.doc_path`; `writeContactDocs`; `briefContacts`; `LIKE` ∪ qmd dedupe; Disconnect regeneration
  - Surfaced by: §3 contact documents
  - Files: `src/db/migrations/007_contacts_doc_path.sql`, `src/main/backfill-worker.ts`, `src/db/contacts.ts`, `src/db/search.ts`, `src/main/contactDocStore.ts`
  - Verify: `npm test`
- [x] **T15 (P1, human: ~2 days / CC: ~1.5h)** — consent — Settings "Enable semantic search", prefs v4, plain GET to the final path, relaunch prompt; markers `dec-0c783848`, `dec-e9ae90cf`, `dec-105b3d56`, `dec-58033e0e` (§5 correction: the download runs in main)
  - Surfaced by: §5
  - Files: `src/renderer/src/pages/SettingsPage.tsx`, `src/renderer/src/components/SemanticSearchSection.tsx`, `src/main/prefs-store.ts`, `src/main/qmdModels.ts`, `src/main/index.ts`, `src/preload/index.ts`, `scripts/dev-launch.cjs`, `e2e/increment-14.spec.ts`
  - Verify: `npm test`
- [x] **T16 (P1, human: ~1 day / CC: ~45min)** — hybrid — `embed()` at cadence triggers when semantic search is on; `search()` vs `searchLex()` by fork-time state; model URI → `clearEmbeddings()` (§5 correction: the embedding model's name only)
  - Surfaced by: §5
  - Files: `src/main/qmd-worker.ts`, `src/main/qmd-client.ts`
  - Verify: `npm test`
- [x] **T17 (P2, human: ~1 day / CC: ~1h)** — QA — `e2e/qa-real-qmd-models.spec.ts` gated on `BRIEF_QMD_MODELS_QA=1`
  - Surfaced by: §8
  - Files: `e2e/qa-real-qmd-models.spec.ts`, `CLAUDE.md`
  - Verify: `BRIEF_QMD_MODELS_QA=1 npx playwright test e2e/qa-real-qmd-models.spec.ts` (after `npm run rebuild:electron`)
  - Status (2026-09-13): passed in 30.9s, reusing the models the dev app had downloaded into `~/Library/Application Support/brief/qmd/models/`. The first run hung at the Restart button: Enable with complete models announced restart-required before its own IPC reply, which Settings then displayed. Fixed by `seq` on every snapshot; `e2e/increment-14.spec.ts` covers it.
- [x] **T18 (P2, human: ~3h / CC: ~25min)** — docs — Fix the stale locations per stage, including CLAUDE.md's ABI-flip notes if better-sqlite3 13 is verified; add the qmd modules to CLAUDE.md "Key files"
  - Surfaced by: §9
  - Files: see the §9 table
  - Verify: `grep -rn content_fts src docs CLAUDE.md` returns only migrations 002, 004 and 006
  - Status (2026-09-13): the grep also finds 006's tests in `src/db/migration.test.ts`, ARCHITECTURE.md's account of 006, the history note in `src/shared/markTerms.ts` and `docs/INCREMENT_13.md` (a historical record). Each describes the drop; none claims `content_fts` still exists.

- [x] **T19 (P2, human: ~3h / CC: ~20min)** — search — Answer from the existing index at launch: `QmdClient` treats an index that already exists as ready; `indexing` stays for a missing or cleared index
  - Surfaced by: third eng review (2026-09-13), Issue 4; outside voice #7
  - Files: `src/main/qmd-client.ts`, `src/main/qmd-client.test.ts`
  - Verify: `npm test`; relaunch Brief-Dev and search within the first seconds
  - Status (2026-09-13): `QmdClient` takes `indexExists` (default: `config.dbPath` exists) at construction; `qmd-client.test.ts` covers an index left by an earlier launch.
- [x] **T20 (P2, human: ~2h / CC: ~15min)** — search — Run the content and contacts qmd searches one after the other (one unified query is a requirement for the calendar plan)
  - Surfaced by: third eng review, Issue 5; outside voice #9
  - Files: `src/db/search.ts`, `src/db/search.test.ts`
  - Verify: `npm test`, with a test that the contacts leg starts only after the content leg settles
  - Status (2026-09-13): the contacts leg chains on the content leg in `src/db/search.ts`; two `search.test.ts` tests pin the order and that a rejected content search still runs contacts.
- [x] **T21 (P2, human: ~1h / CC: ~10min)** — boot — Skip the launch's qmd rescans when the corpus conversion fails
  - Surfaced by: third eng review, Issue 6; outside voice #3
  - Files: `src/main/index.ts`
  - Verify: `npm run check`; no test, per decision `3a3cee2e`
  - Status (2026-09-13): a `corpusConversionFailed` flag makes `rescanSearchIndex` skip every rescan this launch, not only the two in `startBackfillAfterWindow`; Clear index clears it after its wipe.
- [x] **T22 (P2, human: ~2h / CC: ~20min)** — clear index — A reset gate in `QmdClient`: update, search, embed and forget wait while `dispose()` and the index file deletes run
  - Surfaced by: third eng review, Issue 9; outside voice #5
  - Files: `src/main/qmd-client.ts`, `src/main/index.ts`, `src/main/qmd-client.test.ts`
  - Verify: `npm test`, with a test that a request made during the reset forks no worker until the files are gone
  - Status (2026-09-13): `QmdClient.reset(deleteFiles)` replaces the bare `dispose()` in `resetSearchIndex`; `qmd-client.test.ts` shows an update and a status made mid-reset fork no worker until the files are deleted.

## Accepted shortcuts

Each row's marker goes in the code that implements it:
`gstack-shortcut(dec-<id>): <ceiling>, upgrade when <trigger>`.

| decision | shortcut | marker goes in | ceiling | upgrade when |
|---|---|---|---|---|
| `cf2d3e0e` | Electron upgrade folded into Stage 0 | `electron.vite.config.ts` header | a TCC or native regression hides in a large diff | real-mode Connect regresses after Stage 0 |
| `5d1ad01f` | `UtilityClient` without deadlines, refork-on-wedge or log forwarding (race fixed per `f4f69466`) | `src/main/utility-client.ts` `run()` | a wedged worker: search and Disconnect wait forever; worker logs lost | a hang is observed once, or Brief ships beyond the author |
| `0c783848` + `e9ae90cf` | models by plain GET from `resolve/main`, no pin, no sha256 | `src/main/qmdModels.ts` fetch | a repointed branch swaps a model, parsed natively with **Full Disk Access** | Brief ships beyond the author, or an `x-repo-commit` differs from §5 |
| `b42e168a` | no job queue in the qmd worker | `src/main/qmd-worker.ts` message handler | overlapping embeds; `close()` mid-embed; `VACUUM` blocks search | partial embed, a crash during Disconnect/Clear, or overlapping embeds in logs |
| `4c178606` + `3b605026` | `markTerms` over the full `body_md` | `src/shared/markTerms.ts` | the one-line row clips the highlight for most email hits; full bodies over IPC | a row is seen with no visible highlight for a body match |
| `438286f5` | no new qmd search e2e | `e2e/increment-3.spec.ts` header | the real-app search path is never gated | search is empty or stale in the real app once, or before Stage 4 |
| `105b3d56` | download straight to the final path | `src/main/qmdModels.ts` write | a truncated GGUF can crash-loop the worker | an interrupted download is observed, or Brief ships beyond the author |
| `46ccd6da` + `6733bebb` | rescans per completed backfill; converter ordered only in `startBackfillAfterWindow` | `src/main/index.ts` cadence hook + converter dispatch | mid-backfill rows unsearchable; Clear index or Connect during conversion races it | a search misses arriving mail, a conversion race is observed, or a connector `watch()` gets driven |
| `97700756` | qmd maintenance only on Disconnect | `src/main/qmd-worker.ts` update handler | soft-deleted bodies and vectors accumulate in `index.db` | `index.db` > ~2x the content-md size, or stale bodies found |
| `1f5101ac` | query passed through as typed | `src/db/search.ts` content leg + pinned test | email-address, URL and colon queries return nothing; domains still match (§4 correction) | anyone searches an address or URL and gets nothing, or Brief ships beyond the author |
| `58033e0e` | relaunch to enable semantic; no lex fallback (embed loop added 2026-09-13) | consent completion in `src/main/index.ts` | a bad model makes all search `unavailable` | semantic search is seen unavailable once |
| `3baaaddd` | Disconnect wipes without quiescing in-flight backfill or embed | `brief:disconnectConnector` | **disconnected mail and vectors can return to `index.db` for good** | disconnected mail is ever found in search or `index.db`, or Brief ships beyond the author |
| `8f1dcbaa` | `writeBodyFiles` still skips empty bodies | `src/index/upsert.ts` `writeBodyFiles` | new empty-body rows unsearchable until the next launch's conversion (reaffirmed 2026-09-12 when e2e/increment-11 hit it; pinned there) | a message can't be found by the subject its Content screen shows |
| `0aa94032` | paths keep source and slug words | `src/main/contentBodyStore.ts` `relativePathFor` | source-name and domain words match whole sources in the 1.5-weighted filepath column | a source-name or domain query ranks a whole source above real matches |
| `19f046f5` | (first review; re-logged 2026-09-13, the original id never reached the ledger) crash during awaited `forget()` | `brief:disconnectConnector` | account searchable until the next `update()` | Brief ships beyond the author, or observed once |
| `3a3cee2e` | (third review) no test pins the launch order | `startBackfillAfterWindow` in `src/main/index.ts` | a reorder lets the first rescan index unconverted files, silently | `startBackfillAfterWindow` is edited, or pre-conversion files are indexed |
| `8568470e` | (third review) a rejected `forget()` still reports a normal Disconnect | `brief:disconnectConnector` catch | the wiped source's text stays in `index.db`, with no signal and no retry, until a later Disconnect | a forget failure appears in `main.log`, or Brief ships beyond the author |
| `bc411821` | (third review) the manual-redirect download is tested only against an imitation of Hugging Face | `src/main/qmdModels.ts` redirect handling | a real redirect difference breaks or mislogs a fresh install's download | semantic search is enabled without the models on disk, or Brief ships beyond the author |
| `e0cc20e2` | (/review 2026-09-13) a throw from the Disconnect wipe skips the qmd purge | `brief:disconnectConnector` | an ENOTEMPTY from `rmSync` leaves the source searchable, and a Gmail Disconnect keeps its tokens and cursor | a Disconnect error shows in main.log, disconnected content turns up in search, or Brief ships beyond the author |
| `741192b0` | (/review 2026-09-13) the qmd worker inherits the main process environment | `src/main/qmd-client.ts` fork env | the Anthropic API key and the Gmail OAuth client secret sit in the process that parses message bodies and model files | models gain another download source, a qmd or node-llama-cpp parser vulnerability is published, or Brief ships beyond the author |
| `9a18a9a8` | (/review 2026-09-13) no way out of a hybrid-mode crash loop | `bootstrap()` in `src/main/index.ts` | a native crash loading the models breaks all content search on every launch until a model file is deleted by hand | a qmd worker exit is logged with semantic search on, or Brief ships beyond the author |

---

## GSTACK REVIEW REPORT

| Review | Trigger | Why | Runs | Status | Findings |
|--------|---------|-----|------|--------|----------|
| Eng Review | `/plan-eng-review` | Architecture & tests (required) | 3 | ISSUES_OPEN (PLAN) | third run (2026-09-13, against the branch): 10 issues (1 code quality, 2 tests, 2 performance, 5 from the outside voice) and 1 cross-model tension; 10 critical gaps, all accepted by explicit decision |
| Outside Voice | Claude subagent (codex not installed) | Independent plan challenge | 3 | ISSUES_FOUND | third run: 12 findings; 9 confirmed, 1 contradicted by log evidence, 1 suppressed at confidence 5, 1 informational |
| CEO Review | `/plan-ceo-review` | Scope & strategy | 0 | — | — |
| Design Review | `/plan-design-review` | UI/UX gaps | 0 | — | — |
| DX Review | `/plan-devex-review` | Developer experience gaps | 0 | — | — |
| Codex Review | `/codex review` | Independent 2nd opinion | 0 | NOT_INSTALLED | `npm install -g @openai/codex` |

**DECISIONS TAKEN (third review, 2026-09-13, against the branch)**

| # | decision | id |
|---|---|---|
| D1 | Review target: this plan against the branch; the calendar plan stays out of scope | — |
| 1A | Record the settled `update()` answer in §7 | — |
| 2C | No test for the launch order (shortcut) | `3a3cee2e` |
| 3B | Run the full e2e suite immediately: 69 passed, 43 skipped, 0 failed on `a8371ca` | — |
| 4A | Answer from the existing index at launch | T19 |
| 5A | Serialize the two qmd search legs; one unified query becomes a calendar-plan requirement | T20 |
| 6A | Skip the launch rescans when the corpus conversion fails | T21 |
| 7C | A rejected `forget()` still reports a normal Disconnect (shortcut, privacy) | `8568470e` |
| 8A | Fix this plan's status, Node version, progress and fixture lines; merge CLAUDE.md's duplicate qmd entry | — |
| 9A | Reset gate in `QmdClient` during Clear index | T22 |
| 10C | Trust the local imitation of Hugging Face's redirect (shortcut) | `bc411821` |
| Tension | Calendar's zero events predate Electron 44, so they are not a Stage 0 regression | — |
| TODO 1 | Rewrite the P1 re-conversion entry for the qmd era | — |
| TODO 2 | Mark the `ContentFileMeta` and `FakeWorker` items fixed | — |
| TODO 3 | Add P2: one qmd collection per source | — |
| TODO 4 | Brief summaries surviving Disconnect: not filed | — |

**DECISIONS TAKEN (second review, 2026-09-12)**

| # | decision | id |
|---|---|---|
| D1 | Review target: this document (the qmd plan) | — |
| D2 | Electron upgrade folded into Stage 0 (shortcut) | `cf2d3e0e` |
| D3 | Increment 14 = Stages 0-3; measurement gate dropped | `ed4893e5` |
| D4 | Converter runs in the backfill worker | `e76e965b` |
| D5/D17 | Subject heading + sidecar; qmd order final; LLM overlay later (re-rank reversed) | `e6fd57fd` → `8d96b720` |
| D6 | `UtilityClient` extracted as-is (shortcut; race fixed at Tension 1) | `5d1ad01f` |
| D7/T9 | Title-less placeholder `# none` → `# —` | `0153875c` → superseded |
| D8 | Models from `resolve/main`, no pin (shortcut) | `0c783848` |
| — | Search is submit-only | `c147bf07` |
| D9 | No job queue in the qmd worker (shortcut) | `b42e168a` |
| D10 | Electron 44.3.0 + electron-vite 5 + electron-builder 26 | `48ff516a` |
| D11 | Clear index kills the worker, then deletes index files | `c8bcc210` |
| D12 | `markTerms` over the full body (shortcut) | `4c178606` |
| D13 | `ContentFileMeta` → shared | `2a02dd2f` |
| D14 | Atomic temp+rename writes | `2cb0d791` |
| D15 | `contentStatus` + `contentMode` | `008d5201` |
| D16 | Full stale-docs list | `b5dbc954` |
| D18 | No new qmd search e2e (shortcut) | `438286f5` |
| D19 | `createStore` seam + opt-in real-model spec | `03475324` |
| D20 | Download straight to the final path (shortcut) | `105b3d56` |
| D21 | Rescan/embed only after a backfill completes (shortcut) | `46ccd6da` |
| D22 | Maintenance only on Disconnect (shortcut) | `97700756` |
| D23 | Query passed through as typed (accepted regression) | `1f5101ac` |
| D24 | Relaunch to enable semantic search (shortcut) | `58033e0e` |
| TODO 1 | LLM answer overlay added to TODOS.md (P2) | — |
| TODO 2 | Contacts collection built now (resolves the first review's open decision) | `8a1a5892` |
| D25 | Contact doc = card + 20 recent subjects | `ae7f0285` |
| TODO 3 | Stage 4 packaging TODO skipped | — |
| T1 | Fix the stale-exit race only | `f4f69466` |
| T2 | Keep converter/cadence sequencing (shortcut) | `6733bebb` |
| T3 | Keep Disconnect order (accepted privacy risk) | `3baaaddd` |
| T4 | Keep `writeBodyFiles` skip (accepted regression) | `8f1dcbaa` |
| T5 | better-sqlite3 13.0.3 in Stage 0 | `69a5337e` |
| T6 | Keep full-body snippets (ceiling corrected) | `3b605026` |
| T7 | Keep `resolve/main` (accepted security risk) | `e9ae90cf` |
| T8 | Keep paths (accepted ranking cost) | `0aa94032` |
| T9 | `# —` placeholder | supersedes `0153875c` |

**CROSS-MODEL:** The third run's outside voice was again a Claude subagent with fresh context, not a different model. It found five issues the section review had missed:
- a failed conversion still rescans (#3);
- a rejected purge on Disconnect looks like success (#4);
- the Clear index reopen race (#5);
- the download redirect code never ran against Hugging Face (#6);
- the `indexing` wait at every launch (#7).

It disagreed on one point: it suggested Electron 44 broke Calendar. `main.log` shows zero calendar events on 2026-09-12 at 13:17 UTC, before any Increment 14 work, and the user kept the review's finding.

**Suppressed findings:** outside voice #8 (confidence 5/10). The cache test returns early when the cache directory is missing, but it sets qmd's cache location before importing qmd, so an absent directory is the expected pass.

**VERDICT:** NOT CLEARED. The status stays `issues_open` because 10 critical gaps remain; every one is an explicit, logged user decision with a code marker. Five are accepted privacy or security exposures (`6733bebb`, `3baaaddd`, `8568470e`, `e9ae90cf`, and D8's `0c783848`). Tasks T19–T22 have since landed, and `/review` and `/ship` reviewed the branch diff on 2026-09-13; their findings are in the review log and the v1.1.0.0 PR.

NO UNRESOLVED DECISIONS
