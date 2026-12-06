# PR3 investigation — `@tobilu/qmd` as Brief's search engine

> **Historical target decisions superseded (SQLite master M4, 2026-09-18):** [The source foundation](new-model-source-contract.md) replaces QMD-only storage/search and Markdown collection ownership as the target. Search R2/D14/D44/D60/D69/D73 and Calendar D26/D27 no longer prohibit SQLite source tables, reconciliation or the later shared watch driver. Existing runtime details remain valid until cutover; D42, D50, source/card identity and safety behavior remain unchanged. This pointer does not claim QMD removal has shipped.

**Status:** investigation complete, no code written.
**Date:** 2026-09-11.
**Probed version:** `@tobilu/qmd@2.8.3` (latest), installed and executed in a
throwaway npm project at `<scratchpad>/qmd-probe`, deliberately NOT in the
worktree, so Brief's own `postinstall` (`electron-builder install-app-deps`)
never fired and the shared dev bundle was never touched.
**Recommendation (short):** **defer qmd. Ship `sqlite-vec` instead.** Reasoning
in [§3](#3-recommendation).

Everything below was established by probing the installed package — reading
`dist/*.d.ts`, reading the compiled `dist/*.js`, `nm`-ing the native binaries,
`HEAD`-ing the model URLs, and running a real index + query against a
Brief-shaped corpus. Nothing is taken from the README's claims. Where a claim
could not be verified without downloading a model it is marked **UNVERIFIED**.

> **No models were downloaded.** The end-to-end probe ran with
> `QMD_EMBED_MODEL` / `QMD_RERANK_MODEL` / `QMD_GENERATE_MODEL` all pointed at
> nonexistent *local* paths, which structurally removes the HuggingFace branch
> in `resolveModelFile`, and with `XDG_CACHE_HOME` redirected into the
> scratchpad. After a full `update()` + `searchLex()` + delete + re-`update()`
> cycle, `du -sh sandbox-cache` reported **0B**.

---

## 1. Findings table

| # | Question | Answer | Evidence |
|---|---|---|---|
| 1 | **API surface — what does it export as a library? Real signatures? TS types?** | Yes, a clean SDK with shipped `.d.ts`. Single entry: `createStore(options: StoreOptions): Promise<QMDStore>`. `StoreOptions = { dbPath: string; configPath?: string; config?: CollectionConfig }`. `QMDStore` exposes `search()`, `searchLex()`, `searchVector()`, `expandQuery()`, `get()`, `getDocumentBody()`, `multiGet()`, `addCollection()`, `removeCollection()`, `listCollections()`, `update()`, `embed()`, `getStatus()`, `getIndexHealth()`, `close()`. Also exported: `extractSnippet`, `addLineNumbers`, `getDefaultDbPath`, `Maintenance`. | `node_modules/@tobilu/qmd/dist/index.d.ts` (full `QMDStore` interface, 9.2 KB); `package.json` → `"types": "dist/index.d.ts"`, `"exports": { ".": { "import": "./dist/index.js", "types": "./dist/index.d.ts" } }`. Package is **ESM-only** (`"type": "module"`, no `require` condition). `peerDependencies: { "typescript": "^5.9.3" }` — Brief is on `^5.6.3`, so a peer warning or a TS bump. |
| 2 | **Native dependency reality. Does it pull `node-llama-cpp`? Prebuilt darwin-arm64? Does `electron-builder install-app-deps` have to rebuild it?** | Yes it pulls `node-llama-cpp@3.20.0` (exact pin). **Prebuilt for darwin-arm64, and — the important part — it is Node-API, so no Electron ABI rebuild is needed at all.** The addon exports 69 `napi_*` symbols and zero `node_module_register`; the CMake defines `NAPI_VERSION=7`. The prebuilt arrives as an optional dep `@node-llama-cpp/mac-arm64-metal@3.20.0` (13 MB), already `adhoc, linker-signed`. **However** qmd also pulls `better-sqlite3@^13.0.3` — a *second* copy alongside Brief's `^12.9.0` — plus 4 `tree-sitter-*` native modules. See [§2](#2-cost-detail) for why most of that is dead weight. | `nm -u .../mac-arm64-metal/bins/mac-arm64-metal/llama-addon.node \| grep -c napi_` → **69**; `… \| grep -c node_module_register` → **0**. `node_modules/node-llama-cpp/llama/CMakeLists.txt:41: add_definitions(-DNAPI_VERSION=7)`. `codesign -dvvv` on the addon → `flags=0x20002(adhoc,linker-signed)`. Contrast Brief's current `better-sqlite3@12.9.0`: `nm -u node_modules/better-sqlite3/build/Release/better_sqlite3.node \| grep -c napi_` → **0** (that is the NODE_MODULE_VERSION pain CLAUDE.md documents). qmd's `better-sqlite3@13.0.3` ships N-API prebuilds (`prebuilds/darwin-arm64.node`, 60 `napi_` symbols, 0 `node_module_register`). |
| 3 | **Model handling — which, how big, from where, WHEN?** | Three GGUFs from HuggingFace, **2.10 GiB total**, fetched **lazily on first use of the model that needs them — never at install time, and never during indexing.** `qmd pull` / `pullModels()` is an explicit, callable download. Each model is independently overridable by env var to a local path. Cache dir is `$XDG_CACHE_HOME/qmd/models` (else `~/.cache/qmd/models`) and `pullModels({ cacheDir })` takes an explicit directory, so it can be pointed under `<userData>`. | Defaults at `dist/llm.js:114-117`: embed `hf:ggml-org/embeddinggemma-300M-GGUF/embeddinggemma-300M-Q8_0.gguf`, rerank `hf:ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF/qwen3-reranker-0.6b-q8_0.gguf`, generate/expand `hf:tobil/qmd-query-expansion-1.7B-gguf/qmd-query-expansion-1.7B-q4_k_m.gguf`. Sizes by HTTP `HEAD` (no download): **333,590,944 + 639,153,184 + 1,282,438,912 = 2,255,183,040 B ≈ 2.10 GiB**. Overrides at `dist/llm.js:127-133` (`QMD_EMBED_MODEL` / `QMD_RERANK_MODEL` / `QMD_GENERATE_MODEL`, each also settable via `config.models.*`). Cache dir `dist/llm.js:142-145`. `createStore` builds `new LlamaCpp({…, inactivityTimeoutMs: 5*60*1000, disposeModelsOnInactivity: true })` and the comment says "lazy-loads models on first use" (`dist/index.js`). CLI confirms the split: `qmd update — Re-index collections`, `qmd embed — Generate/refresh vector embeddings`, `qmd pull — Download embedding/generation/rerank models`, `qmd search — Full-text BM25 keywords (no LLM)`. **Empirically:** a full `update()` + `searchLex()` cycle with all three model paths pointed at `/nonexistent/*.gguf` succeeded and left the sandboxed cache at **0B**. |
| 4 | **Index storage — where, relocatable, corpus-wipe behaviour?** | **One SQLite file at a path you choose** — `createStore({ dbPath })` is mandatory (`if (!options.dbPath) throw`), so relocating under `<userData>` is the normal path, not a workaround. `getDefaultDbPath()` (`~/.cache/qmd`, or `INDEX_PATH`) is only for the CLI and is never reached when `dbPath` is passed. A corpus wipe is handled correctly but **softly**: `update()` marks vanished documents `active = 0` and reports `removed: N`; they stop matching immediately. Hard deletion needs `Maintenance.deleteInactiveDocs()` + `cleanupOrphanedContent()` + `cleanupOrphanedVectors()` + `optimizeFts()` + `vacuum()`, all wrapped by `Maintenance.run()`. | `dist/index.js` `createStore`; `dist/store.js:508-520` `getDefaultDbPath`. Probe: index was a single **120 KB** `out/index.sqlite`; tables `documents, content, content_vectors, documents_fts*, llm_cache, store_collections, store_config`. Deleting one file and re-running `update()` returned `{"indexed":0,"updated":0,"unchanged":2,"removed":1}` and `searchLex("retainer")` went to **0 hits**; `sqlite3 … "select id, collection, path, active from documents"` showed the deleted row still present with `active = 0`. `dist/maintenance.d.ts` for the hard-delete API. |
| 5 | **Process model — in Electron main, or its own process?** | It *can* run in-process (it is plain ESM + N-API, no daemon required), but **it should not.** Three concrete reasons, all evidenced: (a) llama.cpp's Metal backend needs `GGML_METAL_NO_RESIDENCY=1` set **before the native binding loads** or `ggml_abort` dumps a multi-kB stack trace to stderr from a C++ static destructor at process exit — in Electron main, "process exit" is app quit; (b) `setConfigSource()` is **module-global** state, so two stores in one process fight, and `close()` resets it to `undefined`; (c) models are held in RSS with a 5-minute auto-unload timer. Brief's `utilityProcess` (`src/main/backfill-worker.ts` / `backfill-client.ts`) is the right home — one long-lived warm worker, crash-isolated, exactly the shape already built for backfill. | `bin/qmd` lines 33-54: "*The env var must be set BEFORE the native llama.cpp binding loads, which is why it lives here in the launcher rather than in the JS entry point*", referencing `ggml-org/llama.cpp#22593`; `dist/llm.js:1645-1690` repeats the analysis and notes "*No JS-side dispose call … can prevent it*". `dist/collections.js:24-39` `setConfigSource` mutates a module-level `configSource`. `dist/index.js` `createStore` → `new LlamaCpp({ inactivityTimeoutMs: 5*60*1000, disposeModelsOnInactivity: true })`. |
| 6 | **Result shape — path, score, snippet, offsets? Can it join back to a `content` row? Safe highlighting?** | Results carry a **`qmd://<collection>/<relative path>` URI**, and the segment after the collection name is *byte-identical* to Brief's `content.body_md_path`. `SearchResult = DocumentResult & { score, source: "fts"\|"vec", chunkPos? }` where `DocumentResult = { filepath, displayPath, title, context, hash, docid, collectionName, modifiedAt, bodyLength, body? }`. `HybridQueryResult = { file, displayPath, title, body, bestChunk, bestChunkPos, score, context, docid, explain? }`. **Snippets exist but are plain text with no markup and no char offsets** — `extractSnippet(body, query, maxLen?, chunkPos?, chunkLen?, intent?) → { line, snippet, linesBefore, linesAfter, snippetLines }`, and the snippet is prefixed with a diff-style `@@ -3,3 @@ (2 before, 0 after)` header. It does **not** highlight matches at all, and it passes source bytes through verbatim. | Probe output: `"filepath":"qmd://briefContent/gmail/quarterly-planning-7c4e0091.md"`, `"displayPath":"briefContent/gmail/…"`, `"docid":"682935"`, `"score":1.62e-6`, `"source":"fts"`, `"bodyLength":306`. SQL that builds it: `dist/store.js:2609` — `'qmd://' \|\| d.collection \|\| '/' \|\| d.path as virtual_path`, and `d.path` is stored as the literal collection-relative path (`dist/store.js:1285`: "*Store the literal relative path so the filesystem path can always be reconstructed as: resolve(collection.path, storedPath)*"). Types at `dist/store.d.ts:420-444`, `994-1005`; `extractSnippet` at `dist/store.d.ts:940-957`. XSS probe: a corpus file containing `<img src="x" onerror="alert(1)">` came back from `extractSnippet` as `"…<img src=\"x\" onerror=\"alert(1)\"> and a literal <script>bad()</script> string.\n"` — **raw, unescaped, unmarked**. |
| 7 | **Incremental indexing — single files, or full reindex?** | **No single-file API.** The finest public granularity is one *collection*: `update({ collections: ['name'] })`. Each call does a **full `fast-glob` scan, `readFileSync` of every matched file, and a content hash of every file**, then skips the DB write when the hash is unchanged. So it is incremental in *writes and embeddings*, but O(corpus) in *I/O* on every call. At ~2,000 files that is cheap; it does not stay cheap. Deletions are detected only by that same rescan (files absent from the scan get `active = 0`). | `dist/store.js:1253-1353` `reindexCollection`: `fastGlob(...)` → per-file `readFileSync` → `hashContent(content)` → `existing.hash === hash ? unchanged++ : updateDocument(...)`. `dist/index.js` `update()` iterates `getStoreCollections(db)` filtered by name only. Probe: second `update()` over an unchanged corpus reported `{"unchanged":2}` — no writes — but the progress callback still fired per file. |
| 8 | **Licence, version, maturity. What would you pin?** | MIT. Pin **`"@tobilu/qmd": "2.8.3"`** (exact, not caret — see the maturity note). First publish 2026-02-15, 16 versions, latest 2026-08-16 (~4 weeks old), 28 changelog entries, issue refs up to **#889** — active but young. **The 2.8.3 release is three security fixes**, including one that is RCE-shaped: before 2.8.3, `qmd update` executed shell commands out of a project-local `.qmd/index.yml` that arrived via `git clone`. Brief would not be exposed to that path (see [§2.4](#24-the-config-adoption-issue-does-not-reach-brief)), but a project fixing arbitrary-command-execution and symlink escape four weeks ago is not a project to track with `^`. | `LICENSE` → "MIT License / Copyright (c) 2024-2026 Tobi Lutke"; `npm view @tobilu/qmd --json` for the version/time table; `node_modules/@tobilu/qmd/CHANGELOG.md` head — 2.8.3 "### Security": `#886` (config `update:` command execution), `#889` (out-of-project paths and custom model URIs), plus "*Indexing no longer follows file symlinks or glob `../` / absolute patterns out of the collection directory*" and an MCP DNS-rebinding fix (`#881`). |

### Marked UNVERIFIED

Everything that needs a model loaded was not exercised, per the standing
instruction:

- **Retrieval quality.** Whether hybrid+rerank actually beats FTS5 on Brief's
  corpus (short messages, heavy proper nouns, thread-y repetition) is
  **UNVERIFIED**. This is the whole value proposition and it is the one thing
  that cannot be checked without the 2.10 GiB download.
- **Query latency.** Cost of one `search()` (expansion on a 1.7B + embedding on
  a 300M + rerank of 40 candidates on a 0.6B) is **UNVERIFIED**. So is embedding
  throughput over 2,000 documents, and peak RSS with all three models resident.
- **Electron `utilityProcess` compatibility in practice** is **UNVERIFIED** — the
  N-API finding makes it very likely to work, but no model was loaded inside an
  Electron process, and the Metal residency behaviour in a long-lived Electron
  child was not observed.
- **Whether `electron-builder install-app-deps` leaves qmd's tree alone.** The
  N-API evidence says nothing *needs* rebuilding; whether electron-builder
  *tries* anyway (it reacts to `install` scripts, and the `tree-sitter-*`
  packages each have one) was not tested, because testing it means running a
  rebuild in the worktree. **UNVERIFIED.**
- **`sqlite-vec` loading inside Electron.** Brief's `better-sqlite3@12.9.0`
  has `loadExtension` compiled in and reaching `dlopen` (verified in Node), but
  it was not exercised under the Electron ABI build. **UNVERIFIED.**

---

## 2. Cost detail

### 2.1 Install footprint

`npm install @tobilu/qmd` into an empty project produced **206 MB** of
`node_modules` / 154 packages. The largest entries:

```
 39M  node-llama-cpp
 37M  tree-sitter-typescript      <-- dead weight for a markdown corpus
 28M  better-sqlite3 (v13, second copy alongside Brief's v12)
 23M  typescript (peer)
 14M  tree-sitter-rust            <-- dead weight
 13M  @node-llama-cpp/mac-arm64-metal   (the prebuilt that matters)
7.2M  tree-sitter-python          <-- dead weight
5.6M  tree-sitter-javascript      <-- dead weight
3.7M  tree-sitter-go              <-- dead weight
```

The `tree-sitter-*` packages exist only for **AST-aware chunking of source
code**. qmd loads only their `.wasm` files, never their native `.node` builds —
its own comment says the packages ship "*binaries and source files (~72 MB
total) but QMD only uses the .wasm files (~5 MB)*"
(`dist/ast.js:12-15`). Brief's corpus is 100% markdown, so passing
`chunkStrategy: 'regex'` sidesteps the AST path entirely and ~70 MB is pure
install tax. It also sidesteps a packaging hazard: grammar `.wasm` files are
resolved at runtime via
`createRequire(import.meta.url).resolve('tree-sitter-typescript/tree-sitter-typescript.wasm')`
(`dist/ast.js:183-189`), which needs those paths to survive asar packaging.

### 2.2 Signing, not rebuilding, is the real native cost

The good news on Q2 cuts the risk that CLAUDE.md flags as biggest: **nothing in
qmd's tree needs an Electron ABI rebuild.** `node-llama-cpp` is N-API 7 with a
platform prebuilt, and qmd's `better-sqlite3@13` ships N-API prebuilds too.

The cost that replaces it is **code signing**, and Brief has scar tissue here
(the `imsg` / `gog` Developer-ID-strip-and-re-sign rule in CLAUDE.md). The
prebuilt ships **10 Mach-O objects** that would live inside the app bundle:

```
llama-addon.node   libggml-base.dylib      libggml-blas.so
libggml-metal.so   libggml-cpu-apple_m1.so libggml-cpu-apple_m2_m3.so
libggml-cpu-apple_m4.so  libggml.metal.b10361.dylib
libllama-common.dylib    libllama.metal.b10361.dylib
```

They are `adhoc, linker-signed` — not Developer-ID signed, so there is no
upstream team identifier to strip (unlike imsg/gog), but under a hardened
runtime each still has to be signed with Brief's identity, and `.so` files
inside a `.app` are a known notarization sharp edge. Note also
`libggml.metal.b10361.dylib` pins llama.cpp build **b10361** — a qmd bump can
change the GPU backend under you.

### 2.3 The two-databases problem

qmd keeps its own SQLite file with its own `documents` / `content` /
`content_vectors` / `documents_fts` tables, holding a **second full copy of
every body**. Brief's `content.body_md` already holds that text, and
`content_fts` already indexes it. So adopting qmd means Brief stores each
message body **three** times (raw `body`, `body_md`, the `.md` file) plus a
fourth inside qmd's `content` table, plus a fifth as float32 vectors — and
keeps a second index coherent with the first across Disconnect, mode switch,
and re-backfill.

### 2.4 The config-adoption issue does not reach Brief

Worth stating explicitly because it is the scariest line in the changelog.
`createStore({ config })` (inline) calls `setConfigSource({ config })`, and
`loadConfig()` short-circuits on `configSource.type === 'inline'` and returns
the object without touching the filesystem (`dist/collections.js:116-119`). The
`.qmd/index.yml` / `~/.config/qmd/*.yml` discovery, and therefore the `update:`
command-execution path, is only reachable from the `configPath` branch and the
CLI. **Brief must use inline config and never `configPath`** — and that should
be a commented invariant if this ever ships, not folklore.

---

## 3. Recommendation

**Defer qmd. Ship `sqlite-vec` behind an engine port instead.**

The probe changed my priors in both directions, so to be explicit about it:

*qmd is better engineered than expected.* The SDK is clean and fully typed, the
`filepath` → `body_md_path` join is exact with no normalization, deletions are
handled correctly, indexing genuinely does not download models, the one env var
that matters is documented in the source with an upstream issue link, and the
biggest documented risk in CLAUDE.md — a fourth `NODE_MODULE_VERSION` rebuild —
**does not exist**, because it is N-API all the way down.

*And it is still the wrong trade for Brief right now.* Four reasons:

1. **The cheap half of qmd is a duplicate.** `searchLex()` is BM25 over FTS5 —
   which is exactly what `src/db/search.ts` already does, against rows Brief
   already owns. All of qmd's *marginal* value sits in `searchVector()` +
   rerank, and 100% of its cost (2.10 GiB of models, 10 dylibs to sign, a second
   database, a second better-sqlite3) sits there too. There is no cheap subset
   worth adopting.
2. **The incremental story is backwards for Brief.** Brief ingests
   continuously — Gmail backfill is writing right now. qmd offers no
   add-one-file call; every update is a full glob + read + hash of the whole
   corpus. That is fine at 2,000 files and bad at 50,000, and it is the
   dimension Brief is actively growing along.
3. **2.10 GiB is a product decision, not an implementation detail.** A
   local-first desktop app that downloads two gigabytes to make search better is
   making a claim about how much better. That claim is **UNVERIFIED** and cannot
   be verified without paying the download. Ordering it the other way — prove
   the retrieval win, then pay — is strictly better.
4. **Maturity.** Four weeks past a release that fixed config-driven command
   execution and symlink escape. For a component that reads the user's entire
   private message corpus, one more quarter of other people's bug reports is
   cheap insurance.

**What to do instead**, in order:

- **Now (PR3):** keep FTS5 as the only engine. Define the
  `SemanticSearchEngine` port in [§4.2](#42-the-adapter-interface) and land
  *only* the port plus the existing FTS5 implementation behind it. That is a
  refactor with no new dependency, and it is the thing that makes every later
  choice reversible.
- **Next:** add `sqlite-vec` as a second implementation. It is a **168 KB**
  loadable SQLite extension (`vec0.dylib`, a plain Mach-O dylib — *not* a Node
  addon, so no ABI, no rebuild, nothing to `nm`), loaded into **Brief's
  existing database** via `db.loadExtension()`, which Brief's `better-sqlite3`
  already supports. Vectors live next to `content` rows, so the join is a
  primary key, not a path. It needs an embedding model — but a 300 MB embedding
  model alone, explicitly downloaded, is a very different user conversation from
  2.10 GiB fetched to satisfy a reranker and a query-expansion LLM.
- **Only if recall is still the bottleneck:** add the reranker. The N-API
  finding means `node-llama-cpp` can be adopted **directly**, without qmd, for
  639 MB and one model — reranking 40 candidates from Brief's own retrieval.
  qmd's real insight (rerank chunks, not bodies) is reusable without qmd.

Revisit qmd if: (a) Brief wants query expansion and HyDE, which are genuinely
non-trivial to rebuild; (b) the corpus stops growing and the full-rescan cost
stops mattering; or (c) a measured A/B shows hybrid+rerank beating FTS5 by
enough to justify the download. None of those is true today.

### Alternative A — keep FTS5, add a reranking pass

Leave `src/db/search.ts` exactly as it is and treat its `bm25()` ordering as
*candidate generation* rather than final ranking: take the top ~40 rows instead
of the top 8, then reorder them. The reranker can be a cross-encoder
(`node-llama-cpp` + the 639 MB Qwen3-Reranker, which the probe shows is
adoptable with **no** ABI rebuild and no qmd), or — much cheaper — a pure-TS
feature blend over signals Brief already has and qmd does not: recency,
`content_contacts` affinity, thread length, `context` tag, whether the match was
in `title` vs `body_md`. Zero new dependencies, zero bytes downloaded, and it
composes with the existing snippet contract untouched because FTS5 still
produces the `snippet()`. The ceiling is real — reranking cannot retrieve a
document BM25 never returned, so a query phrased entirely in synonyms still
misses — but for a search box over your own mail, where users type names and
literal phrases they remember, lexical recall is unusually strong. **This is
the highest value-per-risk option and should ship first regardless of what
happens with vectors.**

### Alternative B — `sqlite-vec`

`sqlite-vec@0.1.9` is already in qmd's own dependency tree, which is how it
surfaced. Distributed per-platform as `sqlite-vec-darwin-arm64` containing a
single **168 KB `vec0.dylib`** — a loadable SQLite extension, not a Node addon,
so it has no `NODE_MODULE_VERSION`, needs no `electron-builder install-app-deps`
pass, and adds one small dylib to sign rather than ten. It creates `vec0`
virtual tables **inside Brief's existing database**, which means: no second
store, no second copy of every body, no path-based join (vectors key on
`content.id`), and Disconnect/mode-switch invalidation reduces to `DELETE FROM
content_vec WHERE content_id IN (SELECT id FROM content WHERE source = ?)` —
one more statement inside `wipeContentSourceData`, inside the same transaction,
which is exactly the shape `src/db/disconnect.ts` already has. It composes with
Alternative A rather than replacing it: `vec0` gives semantic recall, the
rerank/blend gives ordering, FTS5 stays the lexical leg, and fusing the two
result sets is ~30 lines of RRF. The honest cost is that Brief must own the
embedding pipeline itself — chunking, batching, an embedding model, backfilling
vectors for existing rows, and a `vector_model` column so a model change
invalidates cleanly — which is real work that qmd would have done. It is,
though, work Brief can do incrementally, per row, at ingest time, which is
precisely what qmd's collection-granularity `update()` cannot do.

---

## 4. If we proceed with qmd anyway

Recorded so the decision is reversible and the next person does not re-probe.

### 4.1 Data flow

```
  connectors                 main / utilityProcess                    renderer
 ────────────               ───────────────────────                  ──────────

  Gmail ┐
  Mail  ├─▶ upsertBatch ──▶ content row
  iMsg  │   (src/index/     ├── body        raw HTML  (never indexed)
  Notes ┘    upsert.ts)     ├── body_md     turndown output
                            └── body_md_path  "gmail/quarterly-7c4e0091.md"
                                    │                    (RELATIVE to store root)
                                    ▼
                       contentBodyStore.write()
                                    │
                                    ▼
              <userData>/content-md/<source>/<slug>-<hash8>.md
                                    │
                                    │   fast-glob "**/*.md"   (FULL rescan)
                                    ▼
                  ┌──────────────────────────────────────┐
                  │  qmd utilityProcess (long-lived)     │
                  │   GGML_METAL_NO_RESIDENCY=1 set      │
                  │   BEFORE any qmd import              │
                  │                                      │
                  │  createStore({                       │
                  │    dbPath: <userData>/qmd/index.db,  │
                  │    config: { collections: {          │
                  │      briefContent: {                 │
                  │        path: <userData>/content-md,  │
                  │        pattern: "**/*.md" } } } })   │
                  │        │                             │
                  │   update()  ──▶ documents + FTS5     │  no model
                  │   embed()   ──▶ content_vectors      │  300 MB embed model
                  │   search()  ──▶ HybridQueryResult[]  │  + 640 MB + 1.2 GB
                  └───────────────────┬──────────────────┘
                                      │  { file: "qmd://briefContent/gmail/quarterly-7c4e0091.md",
                                      │    score, bestChunk, docid }
                                      ▼
                        toBodyMdPath(file)  ──▶  "gmail/quarterly-7c4e0091.md"
                                      │
                                      ▼
            SELECT … FROM content WHERE body_md_path IN (…)   ── order preserved
                                      │                          by qmd's rank
                                      ▼
                       SearchContentRow[]  (+ snippet built by BRIEF)
                                      │
                                      ▼                        ┌──────────────────┐
                            IPC  brief:search  ───────────────▶│ renderSnippet()  │
                                                               │ \x01/\x02 split  │
                                                               │ → real <mark>    │
                                                               └──────────────────┘
```

### 4.2 The adapter interface

Engine-agnostic on purpose — this is the part worth landing **even if qmd never
ships**, because it is what lets FTS5, sqlite-vec and qmd coexist and be
swapped. Types only, no implementation.

```ts
/** Where a hit came from. Surfaced for debugging + the Debug page, never in UI copy. */
export type RetrievalSignal = 'lexical' | 'vector' | 'hybrid';

export interface EngineHit {
  /** Brief's own Content id — every engine resolves to this before returning. */
  readonly contentId: string;
  /** Engine-native relevance. Only comparable WITHIN one engine's result set. */
  readonly score: number;
  readonly signal: RetrievalSignal;
  /**
   * PLAIN TEXT excerpt, or null when the engine has none.
   * Callers MUST assume this is untrusted user content: it can contain
   * `<script>`, and it carries NO highlight markers. Highlighting is applied
   * downstream by `markTerms`, never by the engine.
   */
  readonly excerpt: string | null;
}

export interface EngineQuery {
  readonly text: string;
  readonly limit: number;
  /** Restrict to sources; empty/absent means all. */
  readonly sources?: readonly RowContentSource[] | undefined;
}

/** What a corpus mutation tells the engine. Mirrors upsert/disconnect vocabulary. */
export type IndexMutation =
  | { readonly kind: 'upserted'; readonly contentIds: readonly string[] }
  | { readonly kind: 'source-wiped'; readonly source: ContentSource }
  | { readonly kind: 'all-wiped' };

export interface SearchEngine {
  readonly id: 'fts5' | 'sqlite-vec' | 'qmd';
  /** Ready to answer queries? A qmd engine with no models yet answers false. */
  isReady(): Promise<boolean>;
  search(query: EngineQuery): Promise<readonly EngineHit[]>;
  /**
   * Tell the engine the corpus moved. Implementations are free to ignore
   * (FTS5 is trigger-maintained), debounce (qmd must rescan), or apply
   * synchronously (sqlite-vec deletes by content_id).
   */
  notify(mutation: IndexMutation): Promise<void>;
  close(): Promise<void>;
}
```

Two deliberate choices. `EngineHit` carries `contentId`, not a path — the
`qmd://` → `body_md_path` → `content.id` resolution is the qmd adapter's private
problem and never leaks into the search surface. And `excerpt` is documented as
untrusted plain text, which makes the XSS contract a property of the *type*
rather than of one component's implementation.

### 4.3 The join

Exact, empirically confirmed, no normalization:

```
qmd result .filepath   "qmd://briefContent/gmail/quarterly-7c4e0091.md"
strip "qmd://" + collection + "/"
                     ─▶     "gmail/quarterly-7c4e0091.md"
content.body_md_path       "gmail/quarterly-7c4e0091.md"      ✔ byte-identical
```

`content.body_md_path` is relative to the store root by design
(`src/main/contentBodyStore.ts:17`: "*holds the path RELATIVE to the store root,
so the store can be relocated without rewriting rows*"), and qmd stores the
literal collection-relative path (`dist/store.js:1285`). Point the collection at
`<userData>/content-md` and the two are the same string.

Three things to guard, all of which would silently drop rows:

- **`body_md_path` must be indexed.** It is not today — the lookup is
  `WHERE body_md_path IN (…)` over a `TEXT` column with no index. A migration
  adding `CREATE INDEX idx_content_body_md_path ON content(body_md_path)` is a
  prerequisite, not an optimization.
- **A hit may have no row.** The `.md` file is written by `contentBodyStore`;
  if a row is deleted between qmd's last `update()` and the query, the path
  resolves to nothing. Drop the hit, do not throw.
- **qmd's own filters silently drop documents.** `reindexCollection` skips any
  file whose relative path contains a dot-prefixed segment, skips files whose
  content is whitespace-only, and hard-excludes directories literally named
  `node_modules`, `.git`, `.cache`, `vendor`, `dist`, `build`
  (`dist/store.js:1256`). Today's `ContentSource` names are all safe — but a
  future connector named `build` would vanish from search with no error. Worth
  a unit test asserting no `ContentSource` collides with that list.

### 4.4 Preserving the snippet XSS contract

qmd makes this **more** dangerous, not less, and the mitigation is to not use
its snippets as anything but text.

What the probe showed: `extractSnippet` returns raw source bytes with a
`@@ -3,3 @@` header, no escaping and no highlight markers — a corpus file
containing `<img src="x" onerror="alert(1)">` came back with that string intact.
qmd's `HybridQueryResult.bestChunk` and `.body` are likewise raw.

So the contract becomes:

1. **The engine never produces markup.** `EngineHit.excerpt` is plain text, and
   the type comment says so. Nothing from qmd reaches the renderer as HTML.
2. **Brief inserts the markers.** A pure helper —
   `markTerms(text, terms): string` in `src/shared/` — wraps matches in the same
   `\x01`/`\x02` control characters `src/db/search.ts` emits today. FTS5 rows
   keep using `snippet(content_fts, 1, char(1), char(2), '…', 16)`; qmd rows get
   `markTerms(hit.excerpt, terms)`. Both arrive at the renderer in one format.
3. **The renderer is unchanged.** `renderSnippet` in `SearchResultsPanel.tsx`
   already splits on those markers and emits real `<mark>` JSX, so React escapes
   everything else. No `dangerouslySetInnerHTML`, exactly as CLAUDE.md requires.
4. **Strip the `@@ … @@` header** before it reaches a user. It is a debugging
   affordance for a CLI, not UI copy.

Because both engines converge on the same marker format before the IPC
boundary, the XSS defense stays in exactly one place and the flag that switches
engines cannot switch it off.

### 4.5 Invalidation: Disconnect and mode switch

Both already have a home in Brief and both are **soft** in qmd, which is the
trap: a disconnected source's bodies stay readable inside qmd's database until
something hard-deletes them. That is the privacy bug `contentBodyStore`'s
per-source directory layout was designed to prevent, reintroduced one layer
down.

- **Disconnect** — `src/main/index.ts`'s `brief:disconnectConnector` already
  calls `wipeAppleMailData` / `wipeGmailData` / … and removes
  `<userData>/content-md/<source>/`. It must then, in the same handler:
  `update({ collections: ['briefContent'] })` so the vanished files flip to
  `active = 0`, then `new Maintenance(store.internal).run()` to actually delete
  the rows, orphaned content, orphaned vectors, compact FTS and vacuum. Without
  the second step the bodies remain on disk.
- **Mode switch** — `brief:switchMode` already deletes `gmail-backfill.json` /
  `imessage-backfill.json` next to `clearIndex()`. Deleting qmd's `index.db`
  outright is simpler and safer than reconciling it, and matches the existing
  "a cursor that outlives its rows is a bug" rule in CLAUDE.md. Re-index on next
  boot.
- **Ongoing ingest** — `notify({ kind: 'upserted' })` cannot be honored per row,
  so the qmd adapter debounces (say 30 s idle, or every N upserts) and then runs
  a full `update()`. Do it **in the utilityProcess**, never on the boot path:
  the `resumeGmail` precedent in CLAUDE.md ("*never put a network connector
  inside `bootstrap()`, it freezes launch*") applies verbatim to a full-corpus
  rescan.
- **Model changes** invalidate every embedding. `Maintenance.clearEmbeddings()`
  exists for this; a `QMD_EMBED_MODEL` change without it produces a silently
  mixed vector space.

---

## 5. Migration / rollback

**Coexist behind a flag. No hard cutover, at any stage.**

The `SearchEngine` port in §4.2 is the whole mechanism: `src/db/search.ts`'s
current behaviour becomes the `fts5` implementation, a preference
(`preferences.json`, mirrored by a `BRIEF_SEARCH_ENGINE` env override, matching
how `BRIEF_MODE` already works) selects the engine, and **`fts5` stays the
default until a measured win says otherwise.**

Three properties make rollback free, and each is a deliberate constraint rather
than an accident:

1. **FTS5 is never turned off.** `content_fts` is trigger-maintained by
   migration 004 and costs nothing to keep current. Rolling back is flipping a
   preference — not a re-index, not a migration, not a restart.
2. **Every engine is a pure function of `content`.** No engine owns durable
   state that `content` cannot regenerate. qmd's `index.db` and any `vec0`
   table are caches: delete either and the next `update()`/backfill rebuilds
   it. This is the same disposability rule migration 004 states for
   `content_fts` ("*the index is disposable and the documented path is wipe +
   re-backfill*"), extended to the new engines.
3. **Degrade, don't fail.** `isReady()` exists precisely so that a qmd engine
   with no models downloaded, a `utilityProcess` that crashed, or a corrupt
   `index.db` answers `false` and the search surface silently falls back to
   `fts5`. A user who declines the 2.10 GiB download gets today's search, not a
   broken search box. That is what makes the download *optional* rather than
   *deferred*, and it is the difference between an opt-in feature and a
   regression.

Staging, if qmd is ever revisited:

| Stage | Ships | Default | Rollback |
|---|---|---|---|
| 0 | `SearchEngine` port + `fts5` impl | `fts5` | n/a — pure refactor |
| 1 | rerank/blend over FTS5 candidates (Alt A) | `fts5` + rerank | flag off |
| 2 | `sqlite-vec` impl + RRF fusion (Alt B) | `fts5`, opt-in vec | flag off; drop `vec0` table |
| 3 | qmd impl, models opt-in behind explicit consent | `fts5` | flag off; `rm -rf <userData>/qmd` |

Stage 3 is not scheduled. It is written down so that the answer to "why didn't
we use qmd?" is a document with evidence in it rather than a memory.

---

## 6. Reproducing this investigation

```sh
mkdir qmd-probe && cd qmd-probe && npm init -y
npm install @tobilu/qmd@2.8.3 --foreground-scripts     # ~206 MB, no models

# Public API + result types
cat node_modules/@tobilu/qmd/dist/index.d.ts
sed -n '420,444p;994,1005p;940,957p' node_modules/@tobilu/qmd/dist/store.d.ts

# Is it N-API? (0 node_module_register == no Electron rebuild needed)
B=node_modules/@node-llama-cpp/mac-arm64-metal/bins/mac-arm64-metal/llama-addon.node
nm -u $B | grep -c napi_                 # 69
nm -u $B | grep -c node_module_register  # 0

# Model sizes without downloading
curl -sIL https://huggingface.co/ggml-org/embeddinggemma-300M-GGUF/resolve/main/embeddinggemma-300M-Q8_0.gguf | grep -i content-length

# End-to-end with downloads structurally blocked
XDG_CACHE_HOME=$PWD/sandbox-cache \
QMD_EMBED_MODEL=/nonexistent/e.gguf \
QMD_RERANK_MODEL=/nonexistent/r.gguf \
QMD_GENERATE_MODEL=/nonexistent/g.gguf \
  node probe.mjs
du -sh sandbox-cache                     # 0B  <-- nothing was fetched
```

`probe.mjs` builds a Brief-shaped corpus
(`corpus/<source>/<slug>-<hash8>.md`), calls `createStore` with inline config,
then `update()` → `searchLex()` → `extractSnippet()` → delete a file →
`update()` again, printing every result verbatim.
