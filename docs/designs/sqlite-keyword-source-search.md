# SQLite keyword source retrieval (master increment 8)

Status: implemented, with all eight sources validated against the user-authorized
real profile and isolated lifecycle/rebuild checks. See the validation document
for the seven existing legacy E2E failures, corpus limits and ongoing Gmail catch-up.

`src/db/sourceRetrieval.ts` reads each of the eight independent source stores
through its real repository and produces a discriminated, sanitized metadata
shape. Card IDs remain source-card IDs; no canonical Contacts are written.
Participant roles, self/resource flags, scoped conversation/series identities,
nullable dates and body status remain explicit. Calendar removal is hydrated
live. Indexed calendar, Notes folder and message chat labels use account epochs.

Migration 021 adds derived `search_documents`, `search_identifiers`, external
content FTS5 with transactional triggers, and durable account coverage cursors.
The target and current `keyword-v2` recipe have one initializer, called before acquisition and in
the retrieval worker. Source drivers no longer register placeholder targets.
Connection-generation triggers restart account enumeration even for direct SQL
writers; disabled retained records remain eligible. Pending cleanup is hidden.
Foreign-key cascades remove identifiers and FTS entries with hard-deleted source
records. Existing source-specific cleanup journals remain their owners.

The utility worker runs short batches through the existing durable projector.
Publication and acknowledgment share a transaction, fenced by source revision,
connection generation, recipe, index generation and account metadata epoch.
Metadata and its epoch are read in one transaction. A second wrapping cursor
examines bounded pages for missing/stale documents, including inserts behind the
initial cursor. Failed jobs remain failed until Retry or an index rebuild.
Coverage compares eligible records with current documents, rather than treating
an empty queue as success. Rebuild changes only derived rows and progress.

Keyword requests allow at most 512 Unicode codepoints, 32 terms and 50 results.
FTS operators are quoted as literal terms; only the last unfinished word is a
prefix. Exact normalized email/phone candidates rank ahead of weighted BM25.
Both query legs apply source/account/time/participant-role filters before their
limit. CJK unigram/bigram candidates receive substring verification before the
limit. Results hydrate current source reads in the query's SQLite snapshot and
return short excerpts and stable IDs rather than raw provider payloads.

`retrieval-worker.ts` owns polling and foreground query/status/control requests;
`RetrievalClient` owns one utility process via the existing UtilityClient. Its
existing no-deadline limitation still applies to a wedged process. The development
Debug page exposes keyword preview, coverage, Retry and index-only Rebuild.
Results open Content detail or the separate Apple/Google card view. Production
rejects Retry/Rebuild, and hides the preview.

Global Search, Ask, Today, people pages, vectors and legacy QMD remain on their
existing paths. Increment 9 owns semantic retrieval; increment 10 owns consumer
cutover and canonical matching. Background Briefs remain suspended.

## Validation

Units exercise all eight repository adapters, metadata invalidation, current
coverage, loss repair, retained/deleting accounts, exact identifiers, CJK,
selective filtering, schema upgrades and transaction rollback. A real Electron
utility-process test kills the production projector before publication and after
acknowledgment, then verifies replay without duplicates.

The opt-in real harness is `e2e/qa-real-sqlite-keyword.spec.ts`. It uses the shared
Brief-Dev bundle without rebuilding it and an owned isolated profile. Run after
`npm run build`:

```sh
BRIEF_SQLITE_KEYWORD_QA=1 npx playwright test e2e/qa-real-sqlite-keyword.spec.ts --reporter=list
```

A live Google consent click and the Mac's source permissions are required.
Fixture flags are rejected. Private query manifests are chosen from source
records before search; they are retained with mode 0600 under a mode-0700 test
profile for manual review. Traces, screenshots and video are disabled. Reports
contain aggregates only. An owned test profile can be resumed with
`BRIEF_SQLITE_KEYWORD_QA_PROFILE`; arbitrary/normal profiles are rejected.
Actual source counts and query observations belong in the validation document.

The user subsequently requested their real profile and authorized the Gmail
acquisition repair. `scripts/validate-keyword-readonly.ts` and the read-only
Playwright gate support that request without running reset/deletion tests there.
Retained Apple cards now use the same non-deleting visibility rule for their
list/detail and keyword results, including a paused account.
