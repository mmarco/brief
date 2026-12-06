# Settings status ownership

Settings makes independent preference, connector, source-sync and semantic
progress reads. Its WhatsApp coverage request is `getWhatsappHistory`, never
`inspectionSummaries`. No read starts consent, pairing, download or ingestion.

## Process boundary

`RetrievalClient` sends `source-facts`, `sync-status`, `whatsapp-history` and
semantic `status` to the existing retrieval utility process. Counts come from
`src/db/sourceStatusMetadata.ts` and `listSourceSyncSnapshots`; mail body
summaries are unnecessary for Settings. Metadata work yields between accounts
and waits for foreground queries. SQLite cannot yield inside one statement.

`createSourceControl` awaits counts and composes current main state. Connector
facts must include every current account at its current generation. Sync uses
`sourceSyncBase` to re-read small connection/schedule rows, overlaying worker
counts and the live scheduler state. The same read also adds what main holds in
memory: an import's progress (`progress`, from `ImportProgressStore`, dropped
once reading is done and no projection work is pending) and, for a queued
operation, the other source holding its queue (`waitingBehind`). The retrieval
worker adds `oldestInWindow`, one indexed `MIN()` per windowed account
(`src/db/source/accountWindow.ts`). No new read or poller exists for them
(show-import-progress D3). History filters removed/deleting WhatsApp
accounts again before replying. Existing synchronous module status reads for
source actions and Calendar Today remain available without worker facts.

## Availability and lifecycle

A metadata kind owns one underlying request until reply or worker exit. Each
consumer gets a five-second deadline; a timeout preserves flight ownership and
the worker, so retries and remounts join it instead of making a backlog. A worker
exit settles requests; subsequent reads refork through UtilityClient.

Preferences render without waiting for connector facts. Initial source status
shows loading; failures show unavailable, retaining any previous rows as stale
and disabling source actions until connector status recovers. WhatsApp history
failures keep stale coverage explicit. A current account list prunes removed
coverage. Progress read failures retain labeled stale counts, never fake zeros.

Connector notifications coalesce into one outstanding refresh and at most one
follow-up. Mount generations fence old replies. Source-sync and semantic status
poll five and two seconds respectively after the previous read settles, with
unmount cancellation of the next timer.

The IPC registry validates the no-argument history request and trusted Brief
sender using the existing contract. There is no schema migration, new process,
new provider API. The related WhatsApp eligibility repair updates Ask’s MCP surface.

See validation and measured limitations.

## WhatsApp deletion eligibility

`sourceEligibleSql` is the shared live-retrieval owner. A WhatsApp row with
`deleted_at` is ineligible regardless of registry state or retained chat metadata.
Keyword, semantic and Contact ranking, listings, known-ID reads, Contact live
associations and saved-copy current-source status use that rule. Ask context and
semantic progress count eligible current indexed records; source status counts
stored rows, including markers. Contact decisions and saved copies are preserved.
Bulk-sender classification counts only current eligible participant revisions.
Listings defer cached `one-way-bulk` kinds to a live evidence check. The people
resolver treats those cached kinds as provisional people when selecting its 50
candidates, then evaluates listed kind and orders by people before services,
match tier, recency and name. This applies before Contact clustering catches up.

The retrieval projector returns null for ineligible records and deletes their
derived documents. Existing bounded coverage repair also queues an already-current
legacy tombstone document; an excluded row with no document requires no repeated
work. Chunk cascades populate the durable vector-cleanup journal. The existing
recipe remains valid for eligible text, so no corpus-wide rebuild is introduced.
Historical migration fixtures pass their connection to the same predicate owner
to omit the WhatsApp table reference before schema 041. Current stamped profiles
always enforce the guard, including when a broken schema would raise an error.

Ask descriptions, relevant argument descriptions, TOOL_GUIDE and fixed tool rules
state the exclusion and distinguish eligible indexed counts from stored markers.
The people tools' card/identity descriptions, calendar tool and their arguments
remain accurate: their fields, matching rules and calendar eligibility do not change.
