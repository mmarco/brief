# WhatsApp source storage

Status (2026-12-07): the helper path this page describes is removed (tasks 17.7 and 17.8 of `add-browser-session-sources`). WhatsApp now runs only on the [browser-session path](browser-session-sources.md) ([source page](../sources/whatsapp.md)). The account, unread, deletion and media decisions still hold; the pairing, store, helper and group creation parts are history.

WhatsApp is Brief's ninth source (openspec change `add-whatsapp-source`). Each
WhatsApp number the user links is one source account. It is read through a
Brief-owned [wacli](https://github.com/openclaw/wacli) store that is paired as
a WhatsApp Web linked device.

## How it works

```
Settings "Add WhatsApp account"            main (src/main/sources/whatsapp/)
  └─ connectConnector('whatsapp') ──▶ pairWhatsapp: new private store
                                       wacli --store <store> --events auth
                                       qr_code ─▶ module matrix ─▶ onWhatsappPairing ─▶ dialog draws SVG
                                       connected ─▶ bootstrap sync (≤ 10 min) ─▶ auth status ─▶ bind account
backfill worker (src/main/whatsappSourceDriver.ts), one account at a time
  messages: wacli sync --once --presence-mode quiet ─▶ open wacli.db read-only ─▶ verify schema 27
            ─▶ insert walk (rowid) + tombstone/edit reconcile ─▶ commit page by page
  history:  wacli history backfill --chat JID (per chat, bounded) ─▶ coverage ─▶ import what arrived
  files:    wacli --read-only --timeout 30m media download --output <staging> ─▶ publishSourceFiles
```

- **Account key:** `whatsapp:<E.164>` of the paired number. The binding lives in `whatsapp_stores` (`src/db/whatsappAccounts.ts`).
- **Identity:** a message is `[chat JID, message ID]` (`whatsappNativeKey`). Row numbers, store paths and epochs never decide identity.
- **Store:** `<userData>/whatsapp/stores/<storeId>/`, created 0700. It holds `session.db` (whatsmeow's keys), `wacli.db` (the mirror) and a `HOME` for the helper. The user's own `~/.wacli` is never read.
- **Store reader:** only `src/connectors/whatsapp/store-reader.ts` opens `wacli.db`, and it opens it read-only.

## Decisions

- **D88. `session.db` is a documented exception to "credentials reach disk only through safeStorage".** whatsmeow needs a live SQLite file for its keys, so it cannot go through safeStorage. The exception is contained four ways:
  - The store is Brief-owned and owner-only.
  - No Brief module opens, copies or logs `session.db`.
  - Release deletes it in both Disconnect modes.
  - FileVault protects it at rest.

  Sealing it between runs was rejected (with the user's agreement): a crash leaves plaintext anyway, whatsmeow's WAL complicates the seal, and a re-signed dev bundle would lose the Keychain item.
- **D89. A tombstone keeps a marked record without its text** (user decision 2026-09-26).
  - WhatsApp's delete-for-everyone and delete-for-me arrive as `deleted_at` plus `deletion_reason` in `wacli.db`.
  - Brief then writes a new revision with no body, quote, reactions or attachments, and queues any media copy for cleanup. The rag index drops the text with it.
  - The mark is sticky: the connector never re-emits text for a deleted record, and the repository refuses to clear the mark (`whatsapp-undelete-refused`).
  - Saved chats keep copies they already hold (D50).
  - Superseded (retain-deleted-source-records, 2026-10-18): a tombstone now keeps the message's last acquired version and held copies, labelled Deleted at source, and Ask evidence follows the record (D50 above is superseded too). See [WhatsApp](../sources/whatsapp.md) and source record lifecycle.
- **D90. wacli is not embedded in the dev bundle.** It needs no TCC category, and embedding it would re-sign `Brief-Dev.app` and orphan every grant. Where the binary comes from (`src/main/sources/whatsapp/binary.ts`):
  - dev builds run `<checkout>/resources/wacli/wacli`, keeping its upstream notarized signature;
  - packaged builds copy it through electron-builder `extraResources`.

  `binary.test.ts` fails if `build-dev-app.sh` ever embeds it.
- **D91. Release deletes the whole wacli store in both modes.** It runs `auth logout` (best effort, 25 s), then removes the directory. `wacli.db` mirrors every message, including history outside Brief's window, so keeping it would leave text that Brief's own deletion cannot reach. Retained data lives only in `brief.db` and `source-files/whatsapp/`. When WhatsApp cannot be reached, Settings says the phone may still list the device.
- **D92. Expired media is re-sent by the phone only when its message is opened** (user decision 2026-09-26). WhatsApp's servers keep media for about four weeks: on the user's account every file up to 29 days old downloaded and every older one answered 403 or 410. `wacli media retry` asks the phone to re-upload, but it has no message flag: it retries a chat's media without a local copy, older than a UTC date, newest first. `WacliStoreReader.mediaRetryPlan` therefore names the day after the message and a `--limit` that reaches exactly it (wacli's own `ListPendingMediaBefore` predicate), capped at 100. The retry writes wacli's store (`--lock-wait 2m`) and saves into `<store>/media/`; Brief copies from there only a regular file with no symlink on the way (`storeMediaFile`), opened `O_NOFOLLOW` and unchanged across the copy, and an earlier retry's copy is reused without asking again. Rejected: re-uploading the whole 3 months in the background (about 800 requests to the phone on the user's account).
- **Every link pairs a fresh store** (found in implementation). The number is known only after the scan, and a phone on another number must never pair into an account's store. A matching number re-binds the account to the new store with a new epoch, so the walk restarts and confirms records by identity; the old store is unbound, not forgotten, until its directory is gone, so a crash before removal leaves it for boot's cleanup. A late logout report from a worker still reading the old store is scoped to that store's epoch and never marks the new link lost. A wider window reopens chats that had reached the old start. A mismatch is unlinked and deleted.

## The helper boundary

`src/connectors/whatsapp/wacli-client.ts` is the only spawner of wacli.

- **Pinned command shapes**, in `WACLI_COMMANDS` and `BRIEF_COMMANDS`: the original acquisition shapes are `auth`, `auth status`, `auth logout`, `sync --once`, `history backfill`, `media download --read-only` and `media retry` (a phone re-upload, D92). Explicit sending adds bounded message, file, recipient and group shapes through the same helper; status checks do not send. `--before` and `--limit` are checked by form, so a re-upload can never ask for "all pending". `assertAllowed` refuses any other argv before a process starts.
- **Minimal child environment:** `PATH`, `HOME` inside the store, `LANG`, `WACLI_STORE_DIR` and `WACLI_DEVICE_LABEL=Brief`. Only `WACLI_STUB_*` fixture knobs pass through, and only in fixture mode.
- **Framing:** events are split with `src/shared/node/lines.ts` on `\n` only, never `node:readline`.
- **Traffic Brief causes on WhatsApp:** acquisition sends linked-device keys, message receipts, history requests and, for an opened message, media re-upload requests to the user's own phone, with presence kept quiet. Explicit composer Send can additionally submit approved messages/files and create an approved group. Brief does not send reactions, read receipts or chat-state changes.
- **Media limit:** media over wacli's 100 MiB cap is reported unavailable (`whatsapp-media-over-limit`), and Retry is refused for it. Brief itself applies no size cutoff.

## The pinned schema, and upgrading wacli

`src/connectors/whatsapp/schema.ts` pins `WACLI_SCHEMA_VERSION = 27` (wacli v0.19.0) and the columns the reader names. A store at any other version is refused before a row is read (`whatsapp-schema-drift`). To upgrade:

1. Change `version` and `sha256` in `wacli.lock.json`, taking the digest from the release's `checksums.txt`.
2. Run `npm run install:wacli`.
3. Run `node scripts/capture-wacli-schema.mjs`. It rewrites `seeds/wacli-fixture/schema.sql` and `src/connectors/whatsapp/__fixtures__/schema-shapes.json`.
4. Update `WACLI_SCHEMA_VERSION`, and make `schema.test.ts` pass.
5. Re-check the command shapes against `wacli <cmd> --help`.
6. Run `npm run probe:whatsapp -- --store <an owned store>` and look at its aggregates.

## What is imported

- **Imported:** direct and group chats inside the window (3, 6, 12 or 24 months; `backfillWindow.ts`).
- **Not imported:** status broadcasts, Channels, broadcast lists, calls, polls and locations.
- **Reactions** are folded onto their target message; a sender's latest reaction wins, and an empty emoji removes it.
- **Body:** a media message's body is its caption, never wacli's synthetic `[Audio]`. A row with no payload is kept with body state `failed`.
- **Parties:** a `@s.whatsapp.net` party is an E.164 phone from `src/shared/node/phone.ts`, so it consolidates with iMessage and card phones. WhatsApp Web names most people by a linked id (`@lid`). The browser reader reads the phone number of each linked id from the page's own contact table once for each check (`readLidPhones`), and the mapper then stores that phone; the party keeps the linked id as its JID, because the page names the chat and the member by it. A linked id with no number in that table is a `lid:` handle. The name WhatsApp shows the user is kept as an observed record name.
- **Recent media downloads on its own; older media on demand** (user decision 2026-09-26). Only media of messages from the last 3 months downloads by itself, newest message first. Older media, including older history the phone delivers later, is kept as metadata in the `on-demand` state. Opening its message in any detail view (Content, Inbox, a Search result) sends the `fetch` attachment action, which queues it ahead of every other download (`requested_at`); Retry does the same. The queue itself refuses older unrequested media, so the driver's marking after each import (`deferOlderWhatsappFiles`, with the driver's injected clock) is for display, not a race guard.
- **Media downloads start with the first import and run beside older history and checks**, on their own coordinator lane (`whatsapp-files`); checks and history use the `whatsapp` lane, so no WhatsApp wait holds up the local Apple sources.
- **Older history:** `history backfill` runs per chat, 2 requests each, at most 2 chats per scheduled dispatch and 20 per Connect. Each chat is recorded in `whatsapp_chat_coverage` as `reached`, `exhausted`, `pending` or `unanswered`, with 15 min, 1 h, 6 h and 24 h backoff. Content and Settings report the counts.

## Fixture

`BRIEF_WHATSAPP_FIXTURE=1` (dev builds only) runs `seeds/wacli-fixture/wacli-stub.sh`. The stub and the in-process fake (`src/connectors/whatsapp/test-fixtures.ts`) share `runWacliFixture` in `fixture-core.mjs`, which builds `wacli.db` from the captured schema. The knobs are documented in that file:

- `WACLI_STUB_SCENARIO`
- `WACLI_STUB_ACCOUNT=work`
- `WACLI_STUB_NOW`
- `WACLI_STUB_QR_MS`
- `WACLI_STUB_MEDIA_HANG`

## Evidence

- **Units:** client, reader, mapper, repository, accounts, driver (including real-process SIGKILL under node and inside a utilityProcess: `src/main/whatsappCrash.test.ts`), pairing, the main module, IPC, and renderer components.
- **Fixture e2e:** `e2e/whatsapp.spec.ts`.
- **Real account:** `e2e/qa-real-whatsapp.spec.ts` with `BRIEF_WHATSAPP_QA=1`. See `docs/validation/whatsapp-source-storage.md`.

## Readable private-copy filenames (preserve-attachment-filenames)

Downloaded media uses the shared flat account-folder naming policy in
`sourceFileName.ts` and exclusive publication in `sourceFileStore.ts`. Named
media preserves its safe source leaf; unnamed photos/videos use `Photo.jpg`
and `Video.mp4` when their MIME type supports it. Duplicates add the local
message minute and then an attachment ID only on another collision. Migration
045 reserves names across retries and journals local first-Reveal naming of
old copies. Download eligibility, source metadata, media bytes and retention
choices remain unchanged.

## Chat presentation metadata

Migration 063 stores nullable `mute_state`, millisecond `mute_until` and
`preferences_acquired_at` on held `whatsapp_chats`. The pinned schema-27
`chats.muted_until` is required and read in keyset batches of 500 after each
existing import/check, including message-free or yielded runs. Valid explicit
rows update only catalog metadata behind account generation, store epoch and
abort fences. Zero clears a mute, minus one is permanent, positive Unix seconds
expire locally. Malformed rows preserve earlier facts. No helper cadence,
SourcePayload, fingerprint, upstream state or session.db read changes. Native
favorites remain deferred; local Brief favorites still work. See
Chat navigation evidence.
