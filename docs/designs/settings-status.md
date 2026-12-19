# Settings status ownership

Settings makes independent preference, connector, source-sync and semantic
progress reads. Its WhatsApp coverage request is `getWhatsappHistory`, never
`inspectionSummaries`. No read starts consent, pairing, download or ingestion.

## Process boundary

`RetrievalClient` sends `source-facts`, `sync-status`, `whatsapp-history` and
semantic `status` to the existing retrieval utility process. Counts come from
`src/db/source/sourceStatusMetadata.ts` and `listSourceSyncSnapshots`; mail body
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

## Failure status from committed state

Since `make-source-imports-resilient` (D10, D11), a row reads its failure from committed state only. Brief keeps no failure text of a source in memory.

- Every run records its outcome on the source's schedule row (`recordSourceSyncOutcome`, `src/db/source/sourceSyncSchedule.ts`). This includes a run that Connect, Reimport or the start of Brief began, not only a scheduled check. The caller creates the schedule row first. A failure writes `error_code` and `failed_at`, and backs off. A failure of such an explicit run never sets the row to `blocked`: the browser account state shows a lost sign-in. A completed or yielded run clears both. The generation reset clears `failed_at`.
- The ingestion owner writes `source_connections.last_committed_at` in the transaction of each committed page. `last_sequence` cannot serve, because each new operation resets it.
- The sync status read (`src/db/source/sourceSyncStatus.ts`) gives a failure only while `last_committed_at` is null or not after `failed_at`. So a later run that commits a page ends the failure on the row, with no restart of Brief.
- The in-memory failure notes are gone: `GoogleAccountRows.live` keeps the running state only, and the Outlook, Apple, iMessage, WhatsApp and Slack failure texts are removed. Apple Mail and Apple Notes no longer write `phase='error'`: the phase still says importing or complete, and `cleanup_error` is a log field that no page shows. Apple Calendar stores the safe code of a failed walk, not the class name of the error.

**The code table.** `src/shared/web/sourceFailureCodes.ts` is the 1 table of failure codes that main, the connectors and the renderer read. Each code has a category and a scope:

| Scope | Meaning | Effect on the row |
| --- | --- | --- |
| `account` | No source of the account can be read: a lost sign-in or a changed page. | The account's connection status line shows it. The source says that it waits for the account. |
| `source` | This source could not be read in this run: no answer, a request to slow down, or a refused mailbox, calendar list or address book. | "Import stopped" with the reason, while the failure is current. |
| `item` | 1 item or 1 container failed, and the run went on. | The source stays connected. The app row counts the set-aside parts. |

An unknown code has the scope `source`. An item code can also have a fault (`form` or `transport`) for the run's tally. `stoppedForUser` and the "Import unfinished" labels (`settingsBrands.ts`, `googleAccountStates.ts`, `WhatsappAccountRows.tsx`) read the scope: only an `account` or `source` failure that is still current reads as stopped.

**The text catalog.** `src/shared/web/sourceFailureCopy.ts` holds the plain text of every code. A test fails for a code that has no text, and for a text that holds a code. A code that has no text reads as the general failure.

- `failureText(code, { provider, source })` builds the row text by scope. An `account` code gives "<Provider> stopped: <what>. <how to recover>." A `source` code gives "Importing <Source> stopped: <what>. Brief tries again at the next check."
- `failureReason` and `statusReason` give the short reason of a status line (`syncReason` in `SourceFreshness.tsx`). A source of an account in `needs-update` says that it waits for the provider to be checked, not "sign in again". `icloud-data-protected` says that the data is protected and that Brief cannot read it.
- `sourceFailureText(code, source)` gives the text for a stored code with the source's provider and name. Content and Inbox use it.
- `setAsideFragment(counts, source)` counts the set-aside parts in the source's own nouns, for example "2 conversations set aside" for Outlook Mail.
- `historyCountText` gives the counts of WhatsApp older history: a chat that waits for the phone, a chat whose history Brief could not read, and a chat that waits until the user reads it.

No error code, class name, provider id or provider text reaches a page.

**Set-aside counts and the list.** The status facts give the set-aside parts of each account by kind (`sourceSetAsideCounts`, `src/db/source/sourceSetAsideReads.ts`). The IPC read `sourceSetAside(accountId)` gives the list: kind, reason code, first failure and next try, with no provider id. Slack's own refused conversations and threads are in both reads.

**Files.** A row reads "Files: 5 waiting to copy, 3 need attention" for every source (`SourceFreshness.tsx`). A file that failed for its own reason stays in the failed count while it waits for its next try. It does not stop the other files.

## Connect block and account block

Since `clarify-source-connection-settings`, every brand page uses the same 2 blocks. The visual rules are in [`docs/DESIGN.md`](../DESIGN.md).

**Connect block** (`src/renderer/src/components/settings/ConnectBlock.tsx`). Google, Microsoft, Slack, WhatsApp and the Apple Account use it in Settings, Setup and Repair sign-ins. It shows the 4 steps of a sign-in and the phase that main reports. Main owns the progress (`src/main/browser-session/signInProgress.ts`). The renderer reads it with the IPC read `browserSignInProgress` on mount and on focus, and follows the event `onBrowserSignInProgress` (`useBrowserSignInProgress`). The outcomes and all their texts are in `src/shared/web/browserSession.ts`. [Browser-session sources](browser-session-sources.md#connect-block-and-sign-in-progress) has the phases and the outcomes. Idle source Settings hides the sign-in steps until a connection starts. Its compact footer groups the import window with What to know. The shared block also provides "First import reaches back", with the import window, and "Sign-in alerts, passkeys, terms and limits", whose action "What to know" opens the facts in a Popover. The Google block shows the Drive disclosure at once. iMessage and Obsidian keep their own connect steps and have no connect block.

**Account block** (`src/renderer/src/components/settings/AccountBlock.tsx`). The index summarizes each supported brand once. Its detail pane stacks the accounts. Each header shows the account name, the connection state and its repair action, with Work / Personal / Both aligned to the right. A single service shares the account section. Multiple services have one row each. The account menu sits before the kind selector. It holds View imported data and the available disconnect or retained-data action. Apple and Google menu items name the service they affect. During a Slack import, the workspace menu includes Cancel import.

- `accountConnection` (`settingsBrands.ts`) uses the browser account state, the current verification result and sync status. An account with an old sync sign-in warning shows **Checking connection** during its launch check and **Temporarily unavailable** between retries. A verified account shows **Connected**. A confirmed sign-out offers **Sign in again**. WhatsApp uses **Linked** and **Link again**. Accounts that need a Brief update keep **Check again**. The index and account header use the same connection result.
- `appRowText` gives what Brief holds on each app row. The label is the count in the source's own noun, for example "5,424 messages". The detail is the reach, where the source has an import window, and the last check. A count that the status facts have not given yet reads "Counting…", never 0. While an import runs, the label is "Importing" and the detail holds the count so far.
- `accountDetailLine` gives the small line under the name: what the account is, for example "Work · contoso.com", and only what the status line does not say.

**Set-aside parts.** An app row with set-aside parts says what Brief imported and what it set aside in 1 sentence, with the need mark: "5,424 messages imported. 2 conversations set aside." The connection status line stays "Connected". The action "Show the 2" ("Show it" for 1 part) opens a Sheet (`SetAsideSheet.tsx`, texts in `src/renderer/src/lib/sourceSetAside.ts`). The Sheet reads the list when it opens. It shows 1 line for each part: the kind in the source's own noun, the reason in plain words, the first failure and the next try. A part with no usable id says "Brief cannot try this one again. It leaves the list after 30 days." The Sheet shows no provider id and no code.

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
