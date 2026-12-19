# Upstream: sqlite-rag-mcp

`src/db/rag/` is a TypeScript port of the search core of
[giuseppeferretti/sqlite-rag-mcp](https://github.com/giuseppeferretti/sqlite-rag-mcp)
at commit `8db1572` (openspec change `basic-rag-search`). The upstream code is
authoritative. Every constant carries an `// upstream: <file>:<line>` comment,
and every deliberate difference is listed below. Adding a difference means
adding it here.

| Upstream | Port |
|---|---|
| `chunker.py` | `chunker.ts` |
| `search.py` | `search.ts` |
| `db.py` | migration `030_basic_rag_search.sql` + `schema.ts` |
| `indexer.py` | `indexer.ts` |
| `server.py` `run_search` / `_snippet` | `search.ts` `ragSearch` / `snippet` |
| `tests/fixtures/*.md` | `__fixtures__/*.md` (copied verbatim) |
| `tests/test_chunker.py`, `tests/test_index_and_search.py` | `chunker.test.ts`, `rag.parity.test.ts` |

## Deliberate differences

Brief ranks file pages separately from record chunks. Each page has independent text and visual vectors. A quoted phrase must match one field on one page. Source and account filters apply before ranking. The result groups matching pages by file occurrence and keeps record counts unchanged.

1. **Documents are source records, not files.** The document text is rendered
   from the sanitized retrieval reader (`documentText`): title, body or preview,
   participants, metadata. The title is the record's own title rather than the
   first Markdown heading. No Markdown file is written.
2. **Change tracking uses Brief's durable projection queue** (target `rag`),
   not a directory walk. Upstream's sha256 skip is kept as `text_hash`.
3. **Eligibility and currency at query time.** Both legs join back to
   `source_records` through `sourceEligibleSql` (`retrieval`) and require the indexed revision to
   equal the record's revision.
4. **One result per record.** Fused chunks collapse to their record's best chunk
   (`collapseToRecords`). Upstream returns chunks.
5. **Embeddings go through Brief's pinned, loopback `LocalEmbedding`** and keep
   Nomic's `search_document:` / `search_query:` prefixes (`embeddingInput`), which
   the Nomic model card requires. Upstream sends raw text to `nomic-embed-text`.
6. **Embedding is a separate step** (`stepEmbed`) that background indexing runs
   after chunks are written, preempted by foreground queries. Upstream embeds
   inline while indexing.
7. **The FTS table is kept in sync by triggers** on `rag_chunks`, so a cascade
   delete also removes FTS rows. Upstream issues the FTS `'delete'` command by
   hand.
8. **vec0 rows are removed through a cleanup journal** (`rag_vec_cleanup`),
   because a cascade cannot reach a virtual table.

9. **A punctuated word also matches as a phrase** (match-identifiers-in-search,
   [`query.ts`](query.ts)). Upstream strips each query word to `[a-z0-9]`, so
   `ana@work.com` becomes `anaworkcom*`, which no indexed token equals. A word
   whose letters and digits are split by punctuation is also sent as the FTS5
   phrase of its pieces with a prefix last piece (`"ana work com"*`), matching
   the adjacent tokens `unicode61` stored; the joined term stays beside it, so
   `e-mails` still finds `emails`. Query-side only: the index, the tokenizer and
   `RAG_RECIPE` are unchanged. CJK stays upstream's (no usable word).
10. **Scoped Ask retrieval filters before ranking**
    (`fix-ask-tool-effectiveness`, `search.ts`). Source, date, Contact/role and
    source-reported media predicates narrow FTS candidates before its pool
    limit. For a scoped semantic query, SQLite computes `vec_distance_L2`
    over current eligible rows and sorts that set before the pool limit; this
    is exact within scope and can cost more than vec0 KNN on a wide scope.
    Global unscoped Search retains upstream-style KNN and its ordering. The
    Contact expansion is separate and uses the same scope before its limit.
11. **Quoted phrases are required** (complete-uat-ws05-search-drive, REV-29,
    [`query.ts`](query.ts), `search.ts`). Upstream treats `"` as punctuation
    and ORs every word. Text between a balanced pair of double quotes
    (straight or typographic) is an FTS5 phrase of its `[a-z0-9]` words, whole
    words, no prefix; every phrase is required (`P1 AND (P1 OR w1* …)`, so the
    broad words still rank). An odd last quote stays punctuation. The meaning
    leg measures exact distance over only the chunks that hold every phrase
    (`PHRASE_CHUNK_SQL`), before its limit, and the excerpt starts shortly
    before the first phrase. Unquoted queries are unchanged; the index, the
    tokenizer and `RAG_RECIPE` are unchanged.

## License

MIT License

Copyright (c) 2026 Giuseppe Ferretti

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
