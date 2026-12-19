# CONNECTORS

How a source gets into Brief today. This file describes the current code; the
pre-refactor version (the legacy `ConnectorContent` pipeline, QMD, Briefs and
the per-increment cutover notes) is kept as history in
`history/connectors-2026-09.md`. Per-source
rules (identity, walks, deletion evidence) are in the source sections of
[`../AGENTS.md`](../AGENTS.md) and the design and evidence docs linked below;
the whole system is in [`ARCHITECTURE.md`](ARCHITECTURE.md).

Fourteen sources are read, read-only: Gmail, Apple Mail, iMessage, Apple Notes,
Apple Calendar, Google Calendar, Apple Contacts, Google Contacts, WhatsApp, Obsidian vaults, Google Drive, Slack,
Outlook Mail and Microsoft Teams
(`SOURCE_KINDS` in [`src/source/kinds.ts`](../src/source/kinds.ts)).

Email compose is separate from every read-only Connector. Main's neutral
service writes eligible Gmail, Apple Mail and Outlook Mail drafts through
provider-specific, account-fenced adapters only for the user's composition.
Private Markdown, revisions, files and attempts stay outside the source
repositories; exact acquired messages alone become normal source evidence.
See [email compose validation](validation/email-compose.md).

Slack's separate explicit composer path may post text/person mentions to existing conversations/threads through the account's Slack page in the Brief-owned Chrome profile. It does not broaden `Connector` acquisition, create rooms or upload files. Verified provider messages re-enter normal Slack ingestion; local attempts and mirrored receipts remain private. See acceptance.

Messages has a separate explicit composer path over the same pinned imsg v0.22.0
helper. It forces public AppleScript transport for saved text/files, binds the
canonical live store and exact iMessage or SMS/MMS service, and journals each
native part privately. Acquisition stays read-only; ordinary native GUID
ingestion alone creates source evidence. Native replies/new groups open Messages.
See Messages sending.

**Browser-session path.** 12 sources acquire through 1 Brief-owned
Google Chrome profile: Gmail, Google Calendar, Google Contacts, Google Drive,
Outlook Mail, Microsoft Teams, Slack, WhatsApp, Apple Mail, Apple Contacts, Apple Calendar and
Apple Notes. Microsoft Teams shares the Microsoft account session with Outlook Mail. Task group 17 of `add-browser-session-sources` removed their
earlier paths: Google OAuth, the Microsoft sign-in library and Microsoft Graph,
the source helpers and the local Apple readers. The 4 Apple sources read iCloud
through 1 Apple Account in this profile (D12), and they need no macOS grant.
Each source's browser client implements the seam of its driver (D14), so
envelopes, repositories and projections do not change. Rules, limits and status:
[browser-session sources](designs/browser-session-sources.md).

## The path, end to end

```
Connector<SourceEnvelope>.backfill()          src/connectors/<source>/source-connector.ts
   │  versioned envelopes: batch | snapshot-begin | snapshot-page | snapshot-complete
   ▼
<source>SourceDriver                          src/main/<source>SourceDriver.ts (backfill worker)
   │
   ▼
SourceIngestion                               src/index/sourceIngestion.ts
   │  validateEnvelope → enabled/generation fence → saved receipt? replay
   │  → normalizeContent (the one Markdown conversion) → one transaction:
   │    source_records + the source's own tables (its repository)
   │    + checkpoint + batch receipt + projection work
   ▼
SourceRepository                              src/db/source/sourceRepository.ts (contract)
   │  gmail.ts, appleMail.ts, imessage.ts, appleNotes.ts, appleCalendar.ts,
   │  googleCalendar.ts, appleContactsRepository.ts, googleContactsRepository.ts,
   │  googleDriveRepository.ts, whatsapp.ts, obsidian.ts, slack.ts, outlookMail.ts
   ▼
Projections                                   src/db/source/sourceProjector.ts
      ├─ Contact projection   src/db/contacts/contactProjection.ts (backfill worker, then clustering)
      └─ RAG index            src/db/rag/ (retrieval worker: Search and Ask)
```

Connectors **never** touch the database. They acquire and emit; ingestion
commits. The drivers run in the backfill `utilityProcess`
([`src/main/workers/backfill-worker.ts`](../src/main/workers/backfill-worker.ts)); main owns
the browser session (Chrome, sign-in and the page leases), permission prompts and
scheduling.

## The interface

Every source implements `Connector<SourceEnvelope>` from
[`src/connectors/types.ts`](../src/connectors/types.ts):

```ts
interface Connector<Batch> {
  readonly id: string;                  // 'gmail', 'apple-mail', …
  readonly source: ContentSource;
  readonly defaultContext: 'personal' | 'work';
  readonly fullSnapshot?: boolean;      // no current connector sets it (see below)

  initialize(opts: ConnectorInitOptions): Promise<void>;
  backfill(opts?: BackfillOptions): AsyncIterable<Batch>;
  watch(): AsyncIterable<Batch>;
}
```

- **`initialize()`** checks that the source is reachable (a signed-in page, a
  helper that answers, a store that opens, a TCC grant). It never blocks on user
  interaction: a permission problem is a structured state the UI acts on.
- **`backfill()`** is a finite, resumable walk. It yields envelopes whose
  `checkpoint` is committed in the same transaction as their records, so a
  crash or Cancel resumes from the last committed page. Checkpoints live in the
  database (`source_checkpoints`, parsers in
  [`src/source/checkpoints.ts`](../src/source/checkpoints.ts)), not in files.
- **`watch()` is not driven.** Continuous checks re-run the driver's finite
  catch-up instead (below); some connectors implement `watch()` as a re-walk,
  others leave it empty or throwing.
- **Completeness is expressed with snapshot envelopes**, not `fullSnapshot`:
  the contract keeps `snapshot-begin`/`snapshot-page`/`snapshot-complete`
  with an `on-complete` publication policy, but no connector emits them since
  task 17.10 of `add-browser-session-sources` removed the local Apple Contacts
  reader. Every source uses `batch` envelopes (`per-page`).

### The envelope and the payload

[`src/source/contract.ts`](../src/source/contract.ts) is the contract both sides
share (connectors and `db` import it; it imports only `src/shared`):
`SourceEnvelope` carries `contractVersion`, `source`, `accountId`, `streamId`,
`ingestionOperationId`, `generation`, `batchId`, `sequence` and `checkpoint`,
plus `upsert`/`delete` mutations. Each source has its own versioned payload
type and validator in its own module, `src/source/payloads/<kind>.ts`
(`GmailPayload` and `validateGmailPayload`, …), registered once in
`PAYLOAD_VALIDATORS` (`src/source/payloads/index.ts`, beside the
`SourcePayloads` map); there is no universal record shape. `validatePayload`
runs the checks every payload shares (`payloads/base.ts`; Gmail and Apple
Mail also share `payloads/mailFields.ts`) and then the kind's validator. The
modules call the shared checks in `src/source/checks.ts` and never import
`contract.ts`, which re-exports every name, so importers name only the
contract. `kinds.ts` holds `SOURCE_KINDS`; `fingerprint.ts` and
`accountKeys.ts` sit beside them.

### What a connector owes on the body

Every payload carries the **raw** body and says how to read it:

```ts
body: string;                     // raw, exactly as the source gave it
bodyFormat: 'html' | 'text';      // the connector knows: it picked the MIME part
bodyStatus: ContentBodyStatus;    // ok | source-empty | not-downloaded | partial | encrypted | failed
preview?: string;
```

- **The connector does not convert.** `SourceIngestion` runs every payload
  through `normalizeContent`
  ([`src/shared/node/contentNormalization.ts`](../src/shared/node/contentNormalization.ts)),
  which calls the one HTML→Markdown converter,
  [`src/shared/node/markdown.ts`](../src/shared/node/markdown.ts). One conversion
  site means one place hostile markup is neutralized. The raw payload stays
  stored, so a converter change can re-derive without refetching.
- **`bodyStatus` distinguishes the kinds of missing.** If a source can fail to
  produce a body, say which way it failed.
- **The preview is not the body.** A provider's snippet (Google's ~200
  characters, Apple's `ZSNIPPET`) goes in `preview`, never in `body`. If `body`
  ever equals `preview`, the fetch layer silently fell back to metadata.
- **Tracking links are trimmed on the way out, not here**
  ([`src/shared/node/linkTrim.ts`](../src/shared/node/linkTrim.ts), inside
  `readRetrievalSource`); the stored record keeps the provider's real links.

## Ingestion, repositories and projections

- **Ingestion** ([`src/index/sourceIngestion.ts`](../src/index/sourceIngestion.ts))
  validates each envelope against the account, refuses a stale generation
  (Disconnect bumps it), replays a batch it already committed from its saved
  receipt, and commits records, the source's own rows, the checkpoint, the
  receipt and projection work in one transaction. A failure rolls back; an
  unpublished snapshot is abandoned and refetched.
- **Repositories** implement `SourceRepository`
  ([`src/db/source/sourceRepository.ts`](../src/db/source/sourceRepository.ts)): `write`,
  `readStored`, `remove` (a local hard purge only: Delete from Brief or account
  Delete, never a source deletion), an optional `sighted` hook (Apple Calendar marks
  occurrences a complete walk no longer returns instead of deleting them),
  scope validation and enumeration. `RETRIEVAL_REPOSITORIES` in
  [`src/db/source/sourceRetrieval.ts`](../src/db/source/sourceRetrieval.ts) registers every
  retrievable source; `readRetrievalSource` is the sanitized read every consumer uses, and
  `sourceEligibleSql` is the one eligibility rule, for an explicit purpose: `active`
  (current records only) or `retrieval` (also records retained Deleted at source, read
  by `readProvenancedRetrievalSource` from their last acquired version).
- **Projections** ([`src/db/source/sourceProjector.ts`](../src/db/source/sourceProjector.ts),
  queue in [`src/db/source/sourceProjection.ts`](../src/db/source/sourceProjection.ts)) derive
  everything else from source records, never from raw payloads: the Contact
  projection ([`src/db/contacts/contactProjection.ts`](../src/db/contacts/contactProjection.ts),
  followed by [`src/db/contacts/contactClustering.ts`](../src/db/contacts/contactClustering.ts))
  and the RAG index ([`src/db/rag/`](../src/db/rag/indexer.ts)) behind Search
  and Ask. Deletions travel through the same queue.
- **Content inspection** (`/content`) reads the source tables directly
  ([`src/db/source/sourceInspection.ts`](../src/db/source/sourceInspection.ts)), one detail
  type and view per source; the two Contacts sources are read as cards.
- **Private file copies** (attachments) are durable file jobs in the worker,
  under `<userData>/source-files/<source>/<account>/`
  ([`src/main/storage/sourceFileStore.ts`](../src/main/storage/sourceFileStore.ts)). Readable files
  are flat within the account folder; duplicate names use local message-minute
  suffixes and a short attachment ID only for a further collision. Shared
  reservations freeze names across retry/restart. Main locally names old opaque
  copies on first Reveal without contacting the connector. Generic iMessage
  payload suffixes become PNG/JPEG/ICO extensions only when bounded private-copy
  headers identify those formats; metadata and source originals stay unchanged.
- **Ask attachment metadata** is read by
  [`src/db/source/sourceAttachments.ts`](../src/db/source/sourceAttachments.ts) from the
  source-owned attachment rows for Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack.
  It distinguishes images, stickers and videos, omits mail body parts, and
  reports available, not-downloaded or unavailable files where known. Apple
  Mail can report unknown coverage, which does not mean no attachments;
  other unsupported sources likewise cannot prove absence. Ask's media
  filter uses this metadata, not the text index. It never opens a private
  copy, returns attachment bytes or paths, or requests a new TCC grant.
  Outlook Mail's rows count only for a message in a held folder, and a cloud
  link is an unavailable `other` attachment with no MIME type, never an image or document.

## The sources

| Source | Connector / driver | Tables (migration) | Design and evidence |
|--------|--------------------|--------------------|---------------------|
| Gmail | `gmail/source-connector.ts` (the Gmail web app in the Brief-owned Chrome, `gmail/browser/`), `gmailSourceDriver.ts` | `gmail_*` (013) | evidence |
| Apple Mail | `apple-mail/browser/connector.ts` (read-only iCloud Mail import in the Brief-owned Chrome; explicit compose writes), `appleMailSourceDriver.ts` | `apple_mail_*` (014) | [design and evidence](designs/apple-mail-source-storage.md) |
| iMessage | `imessage/source-connector.ts` (imsg helper), `imessageSourceDriver.ts` | `imessage_*` (015) | evidence |
| WhatsApp | `whatsapp/web-connector.ts` (WA-JS in the leased WhatsApp Web page), `whatsappSourceDriver.ts` | `whatsapp_*` (041) | [source](sources/whatsapp.md), WA-JS design |
| Slack | `slack/source-connector.ts` (the browser-session path, `slack/browser/`), `slackSourceDriver.ts` | `slack_*` (055; thread and walk marks 057, 060; refusal marks 061) | [design](designs/slack-source-storage.md), evidence |
| Apple Notes | `apple-notes/browser/connector.ts` (iCloud Notes zone sync in the Brief-owned Chrome), `appleNotesSourceDriver.ts` | `apple_notes_*` (016) | [design and evidence](designs/notes-source-storage.md) |
| Obsidian | `obsidian/source-connector.ts` (the vault folder, read in place: walk, compare, read what changed), `obsidianSourceDriver.ts` | `obsidian_*` (049) | [design](designs/obsidian-source-storage.md), evidence |
| Google Calendar | `google-calendar/source-connector.ts` (the Calendar API in the account's Calendar page, `google-calendar/browser/`), `googleCalendarSourceDriver.ts` | `google_calendar_*` (017) | [evidence](validation/google-calendar-source-storage.md) |
| Apple Contacts | `apple-contacts/browser/connector.ts` (iCloud Contacts in the Brief-owned Chrome), `appleContactsSourceDriver.ts` | `apple_contacts_*` (018) | [design](designs/contact-card-source-storage.md) |
| Google Contacts | `google-contacts/source-connector.ts` (the Contacts web app's list call, `google-contacts/browser/`), `googleContactsSourceDriver.ts` | `google_contacts_*` (019) | [design](designs/google-contacts-source-storage.md), evidence |
| Google Drive | `google-drive/source-connector.ts` (the Drive API in the account's Drive page, `google-drive/browser/`), `googleDriveSourceDriver.ts` | `google_drive_*` (051) | [spec](../openspec/specs/google-drive-files/spec.md) |
| Apple Calendar | `apple-calendar/source-connector.ts` (iCloud Calendar in the Brief-owned Chrome, `browser/client.ts`), `appleCalendarSourceDriver.ts` | `apple_calendar_*` (020) | [design](designs/apple-calendar-source-storage.md), evidence |
| Outlook Mail | `outlook-mail/owa-source-connector.ts` (the Outlook web app's read actions, `outlook-mail/browser/`), `outlookMailSourceDriver.ts` | `microsoft_*`, `outlook_mail_*` (072) | [sign-in](sources/microsoft.md), [source](sources/outlook-mail.md), evidence |
| Microsoft Teams | `teams/connector.ts` (the Teams web client's browser cache, in pages), `TeamsStore` (`src/db/teams/store.ts`) | `teams_*` (112–124; on source accounts and source records since 127, Inbox indexes 128) | [sign-in](sources/microsoft.md), [source](sources/teams.md), [evidence](validation/teams.md) |

WhatsApp acquisition remains read-only. A pinned local WA-JS entry reads eligible
chats and bounded history in the account's leased page without opening chats.
Explicit Send writes through WA-JS in that page. The existing composer sends text
and then files as separate parts of one user action. The main boundary and backfill
worker enforce revision, account/store, recipient and page proof checks. Brief
does not create WhatsApp groups (add-browser-session-sources D18). Its private drafts/attempts/receipts are not
source records. Only exact native confirmation is imported as an ordinary
WhatsApp message, and uncertain work is never automatically resent. See
WhatsApp sending acceptance.

Connectors live under `src/connectors/`, drivers under `src/main/`. Brief holds
any number of Google accounts side by side (add-multiple-google-accounts). Each
Google account has 1 sign-in in the Brief-owned Chrome profile, shared by its
Gmail, Google Calendar, Google Contacts and Google Drive (D13,
[`src/main/sources/google/signIn.ts`](../src/main/sources/google/signIn.ts)). Settings
shows 1 block for each Google account, with its own state and actions, and
"Add Google account" opens the visible sign-in window. Microsoft accounts work
the same way, personal and work side by side, each identified by its address
and tenant ([sources/microsoft.md](sources/microsoft.md)). Brief keeps no
provider token: each session stays in the Chrome profile. Rules every source
follows:

- **Activation is explicit.** Only Connect or Reimport enables an account; a
  signed-in browser session, a macOS grant or retained records never do. Boot resumes only
  enabled accounts ([`src/main/bootConnectors.ts`](../src/main/bootConnectors.ts)).
- **Absence is never deletion.** A record is marked deleted only on the
  source's own explicit evidence (a provider tombstone, a verified deletion
  flag, a Gmail draft message that Brief's own read or delete proved gone, an
  Outlook message that Outlook answers `ErrorItemNotFound` for and that no
  folder holds by its Internet Message-ID, an Obsidian note a complete nonempty
  walk no longer finds, an Apple Contacts card in the iCloud change set's
  deletes); an empty, partial, refused or fenced walk, a folder move,
  an Obsidian exclusion, a calendar cancellation, a disconnect and Slack or
  Messages history that no longer shows a message change nothing.
- **Source deletion keeps and marks** (retain-deleted-source-records). Proven
  deletion never erases what Brief acquired: ingestion keeps the typed rows,
  every acquired version (`source_record_versions`) and held file copies,
  tombstones the registry row so active views drop it, and marks the record
  `deleted-at-source` with the reason and the provider's time when it gave one.
  Search, Content and Ask return it once, labelled **Deleted at source**; Inbox,
  Unread, Threads and current card recognition never do. Only the user's
  explicit **Delete from Brief** or account Delete removes it, and a purged
  identity is suppressed so sync, Reimport and reconnect never bring it back.
  See source record lifecycle.
- **Read-only acquisition.** No source writes to a provider or a local store
  during acquisition, and no Connector (the acquisition interface) writes.
  Explicit Slack text composition and WhatsApp sending are separate durable
  paths. Mail compose writes the drafts the user writes through a separate
  browser writer for each provider, run by main only (for Gmail
  `src/connectors/gmail/browser/writer.ts`; [sources/gmail.md](sources/gmail.md)).
  Disconnect ends nothing at the provider.
- **Import windows** where the user picks how far back the first import reaches
  (Gmail, iMessage, Apple Mail, WhatsApp, Slack, Outlook Mail: 3, 6, 12 or 24 months,
  default 12) come from
  the one module
  [`src/shared/web/backfillWindow.ts`](../src/shared/web/backfillWindow.ts).
- **Per-connector files** in `<userData>/connector-state/` are only settings
  (`gmail-config.json` with each Google account's window,
  `imessage-config.json`, `apple-mail-config.json`, `slack-config.json`,
  `whatsapp-config.json`, `outlook-mail-config.json`, …), beside the saved AI
  provider keys (`ask-keys.bin`); progress is in the database. No source keeps
  a credential file. The upgrade pass
  (`src/main/browser-session/upgrade.ts`) deletes the credential files of the
  earlier paths once and sets those accounts to "Sign in again".

## Continuous checks

[`src/main/sourceSyncScheduler.ts`](../src/main/sourceSyncScheduler.ts) (migration
026) runs finite, resumable checks of enabled accounts while Brief is open,
serialized with boot, Connect, Reimport, Retry, file batches and Disconnect by
[`src/main/sourceSyncCoordinator.ts`](../src/main/sourceSyncCoordinator.ts). A
scheduled run commits at most `SCHEDULED_COMMITTED_PAGES` (25) pages
([`src/main/sourceWorkBudget.ts`](../src/main/sourceWorkBudget.ts)). A completed
check is not attachment or projection completion; Settings and Content show
those separately. No daemon, no provider write, no native change notifications
yet. Evidence: `validation/continuous-source-ingestion.md`.

## Keep/delete Disconnect

Disconnect requires an explicit `retention: 'keep' | 'delete'`; a missing or
unknown choice never deletes (`DisconnectDialog`). Both modes disable the
account first (generation++), cancel and settle its run, and release the
account's local state. **Keep** retains records, versions, copies, Ask source
evidence and checkpoints, and never implies deletion at source.
**Delete** marks the account `deleting` (its records and Ask evidence are
unreadable from then on), removes records, records retained Deleted at source,
their versions and the Ask source evidence they own page by page (at most 50) in
the backfill worker (`delete-source-data`), cleans journaled files and resets
progress; every stage is journaled and boot replays it. Content hides an
account whose deletion is pending, and reconnect is refused until it finishes.
`brief:deleteSourceData` deletes retained data later. Migration 037 records each
accepted operation's id, mode and fixed account scope before cancellation.
Google group acceptance is one transaction, scoped to one Google account. Keep also journals local release,
even without imported accounts, and leaves retained Content browsable. A failed
local stage remains pending while unrelated startup continues. Database failures
are reported by the startup error handler.

Settings shows unfinished disconnection separately from unfinished deletion.
`brief:retrySourceRetention` accepts only the saved operation id, joins an active
retry, and cannot change its choice or scope. Pending operations refuse
conflicting Connect/Reimport and Google sign-in, including delayed sign-in
results. Independent Apple accounts keep importing. Completed or unknown
retry ids produce an unavailable result without starting new work.

- Every source shares [`src/main/sourceRetention.ts`](../src/main/sourceRetention.ts)
  + [`src/db/source/sourceRetention.ts`](../src/db/source/sourceRetention.ts)
  (`MIGRATED_SOURCES`); its module supplies the per-source stages and
  `RETENTION_POLICIES` what begin and finish add. Apple Calendar, Mail and Notes
  accept one account. The four Google sources of one Google account
  disconnect together, and other Google accounts keep importing; deleting one
  Google source's retained data later keeps the account's live state while an
  enabled sibling app still runs (`googleSiblingEnabled`). A Microsoft source's
  Disconnect names one Microsoft account (`account-required` otherwise) and
  revokes nothing at Microsoft. When no other account of a provider stays
  connected, Disconnect removes the provider's site data from the Chrome
  profile (D11). A pending
  operation of every non-Google source, Apple's included, fences only its own
  account, by id or key (`retentionConflict`).
- Saved Ask questions and answers stay in both modes. Keep keeps their source
  evidence readable; Delete removes it, and their citations show Deleted from
  Brief (this replaces D50, under which copies survived Delete). Account Delete
  creates no per-record suppression: a later explicit reconnect imports the
  source afresh, while earlier citations stay Deleted from Brief and an
  individual suppression made before stays in force.
- `tests/sourceRegistries.test.ts` drives every source kind's Disconnect
  through its own module's stages, in order.

## Exercising a connector without its source (fixtures)

There is no seed or demo mode (AGENTS.md, "Always preserve"). Each fixture is behind
its own env var and ignored outside dev:

| Flag | Substitutes | Shape |
|------|-------------|-------|
| `BRIEF_GMAIL_FIXTURE=1` | Google sign-in and the Gmail, Calendar, Contacts and Drive web apps | the test Chromium, the fixture Google sign-in page and the fixture web apps (`src/connectors/gmail/browser/__fixtures__/gmailWeb.ts` and the `browser/__fixtures__` of each Google source) on loopback hosts; specs drive them through `globalThis.__briefBrowserFixture` (`e2e/helpers/googleBrowserFixture.ts`); `BRIEF_GMAIL_FIXTURE_STATE=<file>` keeps the mailboxes across a relaunch; `BRIEF_GMAIL_FIXTURE_COMPOSE=check-fail` fails Check again's Sent-evidence read ([knobs](sources/gmail.md)) |
| `BRIEF_IMESSAGE_FIXTURE=1` | the `imsg` helper | `seeds/imsg-fixture/imsg-stub.sh` over `src/connectors/imessage/fixture-core.mjs`, the corpus the in-process fake also uses; `IMSG_STUB_SCENARIO=media` adds a "UAT media" chat of corpus files, copied only with `IMSG_STUB_ATTACHMENTS_ROOT=<checkout>/src/connectors/testing/media` (Brief copies only originals inside the stub's root, so without it every media copy is refused, and with it the default chats' seed attachments read as missing) |
| `BRIEF_APPLE_MAIL_FIXTURE=1` | iCloud Mail | the test Chromium and the fixture iCloud Mail pages (`src/connectors/apple-mail/browser/__fixtures__/mailWeb.ts`) on loopback hosts (`src/main/browser-session/fixtureMode.ts`) |
| `BRIEF_APPLE_NOTES_FIXTURE=1` | iCloud Notes | the test Chromium and the fixture iCloud Notes pages (`src/connectors/apple-notes/browser/__fixtures__/notesWeb.ts`) |
| `BRIEF_CONTACTS_FIXTURE=1` | iCloud Contacts | the test Chromium and the fixture iCloud Contacts pages (`src/connectors/apple-contacts/browser/__fixtures__/contactsWeb.ts`) |
| `BRIEF_WHATSAPP_FIXTURE=1` | WhatsApp Web | the test Chromium, the fixture pairing page and the fixture WhatsApp Web (`src/connectors/whatsapp/browser/__fixtures__/whatsappWeb.ts`) on loopback hosts; specs drive it through `globalThis.__briefBrowserFixture` (`e2e/helpers/whatsappSending.ts`) |
| `BRIEF_OBSIDIAN_FIXTURE=1` (or an absolute path to a copy) | the folder picker | the checked-in vault `seeds/obsidian-fixture/vault` (`obsidianVault()` in `devFixtures.ts`) |
| `BRIEF_OUTLOOK_MAIL_FIXTURE=1` | Microsoft sign-in and the Outlook web app | the test Chromium, the fixture sign-in page and the fixture Outlook web app (`src/connectors/outlook-mail/browser/__fixtures__/owaWeb.ts`) on loopback hosts; specs drive it through `globalThis.__briefBrowserFixture` (`e2e/helpers/outlookBrowserFixture.ts`) ([knobs](sources/outlook-mail.md)) |
| `BRIEF_SLACK_FIXTURE=1` | Slack's web client in Brief's Chrome profile | the fixture Slack web client `src/connectors/slack/browser/__fixtures__/slackWeb.ts`, in main's memory ([fixture](sources/slack.md)) |
| _(none)_ | Google Calendar, Google Contacts, Google Drive, Apple Calendar | no switch of their own, by user decision; `BRIEF_GMAIL_FIXTURE` serves the fixture Google web apps for the Google sign-in, and Apple Calendar has no fixture page; unit tests use test-only doubles kept out of production by each connector's `no-fixture.test.ts` |

Every switch and fake in this table (except iMessage's stub, a helper path) is
created in one module, `src/main/devFixtures.ts`, the only production file
allowed to import a fixture (`tests/architecture.test.ts`). Source modules and
the dispatch ask the port `src/main/devFixturePort.ts`; main installs the
fixtures only in a dev build, so a packaged build ignores those variables. The
switches of the browser-session sources (`BROWSER_FIXTURE_SWITCHES`,
`src/main/browser-session/fixtureMode.ts`) select the test Chromium and the
fixture pages only while the process has its dev fixtures. A build without
development switches also removes these names at start.
`BRIEF_IMESSAGE_FIXTURE` is the exception: it only selects the stub binary
(`resolveImsgBinaryPath`) and the fixture store key, is read directly, and is
not dev-gated.

A fixture proves the connector's own wiring (checkpoints, permission states,
mapping, cancellation) without an account or a TCC grant. It is not a corpus
for the rest of the app; a richer e2e corpus would be a TEST-ONLY fixture
(TODOS.md), never a product toggle.

**If the source is a spawned helper, the fixture is TWO fakes and they must
agree.** iMessage is the only such source: its shell stub and its in-process
fake share `src/connectors/imessage/fixture-core.mjs`, so unit tests and e2e
read one corpus. Content drift between two fakes produces an e2e failure that
looks nothing like a fixture mismatch.

## Adding a new connector

A new connector is a new source kind. It registers once in each per-kind
table below; adding the kind to `SOURCE_KINDS` (`src/source/kinds.ts`)
makes the typecheck fail at every table typed `Record<SourceKind, …>` until
it is there, and `tests/sourceRegistries.test.ts` fails for the rest.

1. Add the kind to `SOURCE_KINDS` and one INSERT into `source_kinds` in a new
   migration (never a CHECK list). Its **first registration is its payload
   module**: `src/source/payloads/<kind>.ts` exporting `<Kind>Payload` and
   `validate<Kind>Payload` (the shared checks come from `src/source/checks.ts`),
   a `payloads/<kind>.test.ts` built from the acceptance fixture with one case
   per refusal code, its entry in `SourcePayloads` and `PAYLOAD_VALIDATORS`
   (`payloads/index.ts`) and an `export *` line in `contract.ts`.
2. Write `src/connectors/<source>/source-connector.ts` implementing
   `Connector<SourceEnvelope>`, plus a mapper to the payload. Connectors import
   neither `db` nor `main` (`tests/architecture.test.ts`).
3. Add the source's tables (a new migration that stamps its own
   `schema_migrations` row) and its `SourceRepository` in `src/db/`, and
   register it in `RETRIEVAL_REPOSITORIES`.
4. Add a driver `src/main/<source>SourceDriver.ts` that runs the connector
   through `SourceIngestion` in the backfill worker, the boot gate in
   `bootConnectors.ts`, and scheduling.
5. Add a dev FIXTURE behind `BRIEF_<SOURCE>_FIXTURE` unless the user decides
   otherwise (as they did for both calendars and Google Contacts), and an
   integration test that drives the REAL client against it
   (`imessage/fixture-integration.test.ts`; for a browser-session source, the
   client's tests against its fixture pages).
6. Give it a Content detail type and view (or a cards reader), a
   `SourceModule` in `src/main/sources/` with its retention parts, and a
   `MIGRATED_SOURCES` repository; `tests/sourceRegistries.test.ts` fails until
   every registry has it.

The S4 scratch proof is `npm run check:new-source-kind`. It copies the
TypeScript inputs to a temporary directory, adds a non-chat `scratch-kind` to
`SOURCE_KINDS` and the renderer-safe retrieval union, and runs both typechecks.
The expected files below are exact: the script exits nonzero if a file appears
or disappears, and `tests/checkNewSourceKind.test.ts` checks this list against
the script. Each path appears once, even when it has multiple diagnostics.

The direct per-kind registrations are the payload validator
(`src/source/payloads/index.ts`), retrieval repository
(`src/db/source/sourceRetrieval.ts`), display descriptor
(`src/shared/web/sourceDescriptors.ts`, including brand, Search group, Inbox
membership, lane and cadence), inspection or cards reader
(`src/shared/web/sourceInspection.ts`) and source module
(`src/main/sources/registry.ts`). The injected kind is non-chat, so it does
not need a chat adapter. `MIGRATED_SOURCES` in `src/db/source/sourceRetention.ts`
is checked by `tests/sourceRegistries.test.ts`, not by this typecheck. The
remaining failures are exhaustive switches and downstream callers or tests
whose types depend on the incomplete descriptor or repository. The S4 design's
"per-kind tables and nowhere else" prediction is therefore broader in the
current compiler output; the proof records that output rather than hiding it.
`openspec/config.yaml` is also checked by `tests/planningDocs.test.ts` when a
real kind is added.

### Scratch proof's expected failing files

- `src/db/apple/appleCalendar.ts`
- `src/db/apple/appleContactsRepository.ts`
- `src/db/apple/appleMail.ts`
- `src/db/ask/askThreadReader.test.ts`
- `src/db/contactManagementMigration.test.ts`
- `src/db/contacts/contactClustering.test.ts`
- `src/db/contacts/contactComposition.test.ts`
- `src/db/contacts/contactConsolidatedReads.test.ts`
- `src/db/contacts/contactConsolidationGuards.test.ts`
- `src/db/contacts/contactConsolidationRetention.test.ts`
- `src/db/contacts/contactConversation.ts`
- `src/db/contacts/contactDecisions.test.ts`
- `src/db/contacts/contactEntityKind.test.ts`
- `src/db/contacts/contactIdentityCapture.test.ts`
- `src/db/contacts/contactManagement.test.ts`
- `src/db/contacts/contactOwnAddresses.test.ts`
- `src/db/contacts/contactProjection.test.ts`
- `src/db/contacts/contactRecognition.test.ts`
- `src/db/contacts/contactRelations.test.ts`
- `src/db/contacts/contactSlack.test.ts`
- `src/db/contacts/contactWhatsapp.test.ts`
- `src/db/gmail/gmail.ts`
- `src/db/google/googleCalendar.ts`
- `src/db/google/googleContactsCards.ts`
- `src/db/google/googleContactsRepository.ts`
- `src/db/imessage/imessage.ts`
- `src/db/outlook-mail/outlookMail.ts`
- `src/db/rag/indexer.ts`
- `src/db/rag/scopedSearch.test.ts`
- `src/db/rag/testing.ts`
- `src/db/searchPlace.ts`
- `src/db/source/sourceCalendar.test.ts`
- `src/db/source/sourceRetrieval.ts`
- `src/db/source/sourceRetrievalLinkTrim.test.ts`
- `src/db/threads.ts`
- `src/db/unnamedCardNamesMigration.test.ts`
- `src/db/whatsapp/whatsapp.ts`
- `src/index/testing/sourceFixture.ts`
- `src/main/appleMailSourceDriver.ts`
- `src/main/ipc/contacts.test.ts`
- `src/main/runtime.ts`
- `src/main/slackSourceDriver.ts`
- `src/main/sourceControl.ts`
- `src/main/sourceRetention.ts`
- `src/main/sourceSyncCadence.ts`
- `src/main/sourceSyncCoordinator.test.ts`
- `src/main/sourceSyncRuntime.ts`
- `src/main/sourceSyncScheduler.ts`
- `src/main/sources/registry.ts`
- `src/main/workers/backfill-protocol.ts`
- `src/main/workers/backfill-worker.ts`
- `src/main/workers/reader-worker.test.ts`
- `src/mcp/sources.ts`
- `src/mcp/tools/getRecord.ts`
- `src/mcp/tools/listRecords.test.ts`
- `src/mcp/tools/records.ts`
- `src/renderer/src/components/DisconnectDialog.tsx`
- `src/renderer/src/components/ui/SourceLogo.tsx`
- `src/renderer/src/lib/openContent.ts`
- `src/renderer/src/lib/settingsBrands.ts`
- `src/shared/web/chat.ts`
- `src/shared/web/searchGroups.ts`
- `src/shared/web/sourceBrands.ts`
- `src/shared/web/sourceDescriptors.ts`
- `src/shared/web/sourceInspection.ts`
- `src/shared/web/types/sourceInspection.ts`
- `src/source/contract.test.ts`
- `src/source/contract.ts`
- `src/source/payloads/index.ts`
- `src/validation/mail-backends/provision.ts`
- `tests/sourceRegistries.test.ts`

## The 4-tier connector hierarchy

Connectors fall into one of four tiers by how they reach the data. Tiers are
chosen per source by reachability, not by the user; Brief uses the
highest-fidelity tier available.

| Tier | Mechanism | Example sources | Fidelity | Effort |
|------|-----------|-----------------|----------|--------|
| 1. Native API | OAuth or API key + library | Notion | Highest | Medium |
| 1c. Browser session | 1 Brief-owned Chrome profile; reads and writes reuse the web app's own calls from inside the page | The 11 sources of the browser-session path | High | Medium |
| 2. Local DB read | TCC permission + read SQLite/files or a framework | iMessage | High | Low (when allowed) |
| 3. Browser extension | Pipes from web page DOM to local Brief over `localhost` | Teams web | Medium | Medium-low |
| 4. Local computer-use agent (v2) | On-device model drives the source app | Niche tools | Low | High (v2 only) |

Shipped: Tier 1c — Gmail, Google Calendar, Google Contacts, Google Drive,
Outlook Mail, Slack, WhatsApp, Apple Mail, Apple Contacts, Apple Calendar and
Apple Notes, on their only path
([designs/browser-session-sources.md](designs/browser-session-sources.md)).
Tier 2 — iMessage (through the bundled `imsg` helper rather than a direct
`chat.db` read). Task group 17 of
`add-browser-session-sources` moved the Google sources and Outlook Mail from
tier 1, Slack and WhatsApp from tier 1b, and the 4 Apple sources from tier 2.
No source of tier 1 ships now. No Slack app or bot is installed, and WhatsApp
for Mac's encrypted database is never touched. Tiers 3 and 4 have no connector. Google Keep is not reachable for a personal account (the
Workspace-only API returned `invalid_scope`). Cloud agents are out of scope.

## Errors and partial failure

- Each source runs as its own driver and account; one failing leaves the
  others importing. A committed page stays committed; a failure rolls back only
  the page in flight.
- A deauthorized source reports a permission state so Settings can re-prompt.
  On the browser-session path a lost session moves the account to
  `sign-in-needed` and a changed web app to `needs-update`. Neither is retried
  until the user selects Reconnect, Repair sign-ins or Check again
  ([account states](designs/browser-session-sources.md#account-states)).
- Sync errors shown in Settings are sanitized
  ([`src/main/sourceSyncErrors.ts`](../src/main/sourceSyncErrors.ts)).

## Nextcloud mail validation (experiment only)

See the Nextcloud mail research and
[validation commands](../validation/nextcloud-mail/README.md). The tested NC
35.0.0/Mail 5.10.14 datastore is not adopted: incoming full bytes remain
upstream, and a fixture cleanup test reproduced cross-account participant loss.
Its online raw-message API matched the ten-message real Gmail sample. This
experiment does not change production routes or source authority.

## Local media in live readers

Gmail, Apple Mail, Outlook Mail, iMessage, WhatsApp and Slack acquired image/audio/video/PDF copies can be
viewed on opening Content or Inbox detail. Source drivers/file jobs still own
acquisition, byte limits and original metadata. WhatsApp continues automatic
last-90-day downloads; its existing detail hook alone requests older media or
D92 phone retry. Slack's detail hook likewise requests an older file (D120). `useContentMedia` never downloads or retries a file. Retained
copies remain viewable after keep-disconnect, and a record retained Deleted at
source keeps its held, verified copies in its retained Content detail reader;
pending account deletion, Delete from Brief and a tombstone with nothing
retained revoke access. Unsupported originals stay acquired and available via Reveal.
Selected HEIC/HEIF, TIFF pages and safe static SVG use local raster previews;
legacy video containers/codecs use bounded FFmpeg conversion. PDFs open only
through an explicit action in the complete local PDF.js window. Previews stay
in a disposable account cache, never alter stored originals/source MIME, and
are excluded from Search, MCP and saved copies. Notes/Calendar attachment
acquisition is a later change. The transport and IPC
boundary are documented in [reader media](designs/reader-media.md).

## Chat readers and local preparation

Slack, WhatsApp and iMessage Chat reads reuse their committed source tables,
Contacts, shared unread rules and attachment/media owners. Chat adds no
connector, acquisition contract, helper permission, remote directory lookup
or provider write through acquisition. The separate Slack composer sends explicit
text/person mentions through the account's Slack page. Account controls reuse existing Settings connect,
selection/import, reconnect and retention flows. Keep retains local drafts,
staged copies, follows and conversation favorites; Delete includes them in
the account's worker-owned cleanup, while app-wide favorites and saved Ask
evidence keep their own lifecycle. Source file Save a copy verifies existing
local bytes after a native chooser; it makes no provider acquisition request.
[Chat Option C](designs/chat-option-c.md) records the native distinctions.

Microsoft Teams Chat reads use the same shared owners (unify-teams-shared-surfaces). Its adapters are
`src/db/chat/adapters/teams.ts` and `teamsInbox.ts`. They read `teams_messages`, the normalized projection of the
Teams source records, and `teams_conversations`. Teams acquisition and its message actions do not change: the import
writes only through `TeamsStore.commit`, and sends go through the Teams action owner and `teams_attempts` in main.


Chat navigation preferences are acquired presentation facts beside messages.
WhatsApp publishes only explicit validated mute rows for already held chats
after existing message/history imports, including yielded and quiet checks. Publication fences enabled/generation/store epoch/abort.
Slack full catalog facts stamp preference provenance; counts-only discoveries
leave flags unknown and preserve held flags. Existing catalog cadence remains
six hours; Chat never adds provider polls. Migration 063 adds these nullable
fields, with account cascades intact. Message payloads/fingerprints are unchanged.
See navigation validation.


Slack catalog naming is independent of imported history. The Slack read
holds exact DM counterparts and validated group member arrays from the
catalog it read (`SlackHeldWorkspace`, `src/connectors/slack/held-workspace.ts`). Missing, malformed or count-incomplete arrays are unknown;
confirmed empty arrays replace prior membership. Counts-only rows preserve held
facts. Migration 064 stores account-owned member JSON/provenance, with account
cascades and no message rewrite. Driver publication fences generation, store
epoch and abort. The existing bounded profile pass also imports matching native
`users` rows for catalog DM/group identities, on quiet checks too, whenever their
naming evidence can have changed ([Slack detail](sources/slack.md)); it retains
keyset checkpoints across yields and restarts profile selection if its digest
changes. Unrelated directory users are excluded. No provider directory request
or history request was added.

Canonical Chat labels prefer current verified Contacts through the existing
identity owner, then the exact account's held display/real/handle/title and
recorded party names. Acquired membership takes precedence over historical
parties, self is excluded, custom names survive, and partial/missing evidence
keeps honest IDs. Retained accounts keep these facts; deleting accounts stay
hidden. Metadata signatures refresh cached alphabetical/Favorites labels;
changed profile records and Contact projection use existing targeted events.
Additional existing-contract profile cards may become Contacts without any
message history. See Slack catalog follow-up validation.

## Slack Chat mention evidence

Migration 065 adds Chat-only broadcast facts and bounded reconciliation progress. The existing Slack connector/driver acquires native message text from the Slack page's read, recognizes actual broadcast tokens outside code/escapes/link labels and publishes only after acknowledgment with a matching held input hash. Structured user mentions keep their existing direct-self meaning; native channel-reference rows do not prove a broadcast. No source payload, direct mentions, Inbox membership or provider preference changes. Existing checks repair at most 50 held records per transaction and expose unknown terminal evidence; reads never acquire from Slack. Account generation/store epoch and source revisions fence publication; retained matching facts survive Disconnect and Delete cascades them. The tracked source notification owner compares committed fact sequences, rather than subscription counts, so equal-total changes refresh the feed. See [Chat design](designs/chat-option-c.md).
