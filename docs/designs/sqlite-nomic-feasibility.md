# SQLite/Nomic feasibility evidence

## Verdict — 2026-09-18

**Native/model/data feasibility: pass on the tested Apple Silicon Mac.**
**Repository merge gate: incomplete because E2E is not green.**

The complete evidence is the v2 JSON report.
The harness runs only fixture data under a temporary profile in the existing
shared dev bundle, through LaunchServices. No production bootstrap, connector,
profile migration, QMD removal, bundle rebuild or signing change was introduced.

## What was repaired

The initial claim that the shared bundle could not select a probe entry was
incorrect: its standard `default_app.asar` accepts the supplied entry. The
worker's double-quoted SQL value was rejected by SQLite. Main then quit before
writing its failure report. The dedicated CommonJS entry now captures worker
stderr, writes reports before exiting, and the runner preserves original errors,
handles already-exited PIDs, validates run IDs and always verifies the bundle.
A deliberately missing generated worker now produces an immediate failed report
with preservation passing; see failure evidence.

The old constrained-distance implementation recomputed artificial vectors in
JavaScript. It now executes SQLite scalar cosine over eligible relational rows.
A separate JavaScript oracle checks both that path and vec0's supported eligible-ID
subquery. The original assertion that vec0 could not constrain candidates was
also incorrect for this query shape.

## Corpus and model evidence

- 36 source-shaped records, all three privacy contexts, six sources, 18 judgments.
- Original v1 had repeated passages, singleton accepted IDs and contradictory
  titles. Its result was **2/6**, retained in
  v1 failed report.
- User-approved v2 uses distinct records while retaining all 18 query judgments.
  It was frozen in commit `583ed83` before model evaluation. Version:
  `2026-09-18.2`; SHA-256:
  `3691fa0e3730e4b37e901936d275587dc138ae5027814c5da0b886ce89e83e3b`.
- All six semantic queries retrieve the expected record at **rank 1**. All 12
  lexical/structured judgments pass; both SQL strategies match the independent
  oracle, with zero forbidden hits.
- Nomic was installed separately with explicit user approval. The probe never
  downloads: it checks the local official `nomic-embed-text:v1.5` manifest against
  the service digest before and after inference. The report records the digest,
  manifest layers, model metadata, Ollama version and unmodified prompt template.
- Documents use `search_document: ` and queries use `search_query: ` exactly once.
  Output is finite, nonzero, 768-dimensional and normalized for cosine. Batches
  contain at most eight inputs; incomplete batches are not a successful run.
- A direct real-runtime oversized request with `truncate: false` returned HTTP
  400, “the input length exceeds the context length.” The adapter also enforces
  a short-passage policy. Long-document chunking remains outside this increment.

## Runtime and measurements

Electron **44.3.0**, arm64, SQLite **3.53.4**, sqlite-vec **0.1.9**. The real utility
process executes FTS5 and nearest-neighbor queries from both node_modules and a
representative `resources/app.asar.unpacked/node_modules/.../vec0.dylib` copy.

The recorded shared-bundle CDHash and full file fingerprint match before/after;
strict/deep signature verification passes. CDHash:
`7f3892f46fff82d8454807853cd62e63ea44a5fe`.

| Artificial corpus | Lexical p95 | Scalar filtered cosine p95 | ID-filtered vec0 p95 | DB after checkpoint |
| --- | ---: | ---: | ---: | ---: |
| 1,000 | 0.10 ms | 3.21 ms | 1.05 ms | 3,796,992 bytes |
| 10,000 | 0.62 ms | 40.49 ms | 12.42 ms | 37,789,696 bytes |

Each family has five warmups and thirty measured samples. JSON separately records
cold database open, import/rebuild duration, p50/p95, database/WAL sizes around a
TRUNCATE checkpoint, vector payload size and process RSS. These are artificial
vectors and host-specific baselines, not a universal latency SLA. The 10k import
and rebuild took approximately 6.8 and 7.1 seconds respectively.

Recommendation for increment 2: retain scalar filtered cosine as a simple
correctness reference and use eligible-ID-constrained vec0 as the performance
candidate. Neither may post-filter global top K. Scalar SQL uses stable ID tie
ordering; vec0 0.1.9 only permits distance ordering, so selection among equal
vectors at the K boundary needs a defined policy before production adoption.

## Validation

- `npm run check` and `npm run typecheck:search-probe`: pass.
- `npm test`: **1,869 passed across 123 files**.
- `node --test scripts/probe-sqlite-search.test.mjs`: **3 passed**.
- `npm run build` and `npm run build:search-probe`: pass.
- Offline command: deterministic pass, overall incomplete as designed.
- Native-only command: required subset pass, model not-run, overall not-run.
- Full local Nomic command: all required feasibility stages pass.
- `openspec validate sqlite-nomic-feasibility --strict`: pass.

E2E used `node_modules/.bin/playwright test --grep-invert 'iMessage real-binary path'`
after building application code, without bundle-mutating prehooks. Result:
**76 passed, 40 skipped, 3 did not run, 2 failed**. The separately excluded real
iMessage group directly launches the shared executable, conflicting with the
repository's LaunchServices-only rule; it was not silently treated as a pass.

Failures:

1. `contact-docs.spec.ts:126`: Anna's expected home phone is absent. Reproduced
   on the original `73d84e0` checkout after a fresh application-code build using
   only that local fixture test. This is a confirmed existing failure.
2. `qa-real-llm.spec.ts:435`: no Anthropic-generated Brief within 60 seconds.
   Production code and this test are unchanged by the harness. A baseline rerun
   was blocked by automatic approval review because it could send test-profile
   content to Anthropic. The user chose to leave that baseline unverified. It remains unverified as pre-existing; no exception or
   clean-regression claim is made.

The default suite happened to include existing live-provider QA; the feasibility
probe itself sends only test passages to local Ollama. E2E task 7.3 remains open.
No product changes were made to hide these failures.

## Limits / handoff

Proceed with increment 2's design using this measured baseline, while resolving
the outstanding regression gate before merging. Production source storage and
search stay unchanged. This small corpus is a feasibility check, not a product
relevance benchmark. x64 execution and signed/hardened/notarized distribution
remain unverified. Future packaging should externalize better-sqlite3/sqlite-vec
and unpack `**/sqlite-vec-*/**`; the unsigned extraction test is not proof of
production signing compatibility. Custom Ollama model storage is not supported
by this probe's provenance check. Deferred items are recorded in TODOS.md.
