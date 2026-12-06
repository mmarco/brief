# WhatsApp — detail AGENTS.md points to

See also: [WhatsApp design](../designs/whatsapp-source-storage.md).

### WhatsApp

- `WhatsappSourceConnector` (`src/connectors/whatsapp/`), `whatsappRepository`
  (`src/db/whatsapp/whatsapp.ts`), `src/main/whatsappSourceDriver.ts` and
  `src/main/sources/whatsapp/` (`module.ts` composes `runtime.ts`,
  `connection.ts`, `checks.ts`, `files.ts` and `disconnect.ts` beside
  `pairing.ts`; refactoring-roadmap-2026-10 D14), migration 041. Design and
  decisions D88–D91:
  [docs/designs/whatsapp-source-storage.md](../designs/whatsapp-source-storage.md).
- **An account is one linked number** (`whatsapp:<E.164>`), read through a
  Brief-owned [wacli](https://github.com/openclaw/wacli) store at
  `<userData>/whatsapp/stores/<storeId>/` paired as a WhatsApp Web linked
  device. Several numbers run side by side, each with its own run slots
  (`whatsapp:<id>`, `whatsapp:files:<id>`); one `whatsapp:pair` slot. Linking
  reuses `connectConnector('whatsapp', { accountKey? })`; pairing runs in main
  and relays each code on `onWhatsappPairing` as a module matrix, never the
  raw payload. **Every link pairs a FRESH store**: the number is known only
  after the scan, and a phone on another number must never pair into an
  account's store.
- **Unread is durable** (complete-uat-ws02-inbox-unread-attention; docs/inbox.md
  "Unread state"): WhatsApp reports no read state to Brief, so a number's
  account gets one fixed unread start at its first link (`activateWhatsapp`
  records `now − 7 days` in `chat_unread_starts`, migration 081). An incoming
  message with no Brief choice dated at or after it is unread until read; one
  dated before it reads read, an older-history request included. A relink of
  the same number (it keeps its `whatsapp:<E.164>` account id, even on a new
  store), a keep-Disconnect and reconnect, and Delete followed by linking the
  same number again keep the start; a different number is a new account with
  its own. No read receipt, read state, typing or presence is sent.
- **D88: `session.db` (whatsmeow's keys) is a documented exception to
  "credentials reach disk only through safeStorage".** Never open, copy or log
  it; only `src/connectors/whatsapp/store-reader.ts` opens `wacli.db`, read-only.
  **D91: Disconnect deletes the whole store in both modes** after a best-effort
  `auth logout`.
- **The helper uses pinned command shapes:** `wacli-client.ts` is the one spawner;
  acquisition commands remain read-only and explicit Send/group actions use
  narrow additional shapes in `WACLI_COMMANDS` and `BRIEF_COMMANDS` (a reaction
  uses the same `brief execute` shape, kind `reaction`; see "Reactions")
  (`assertAllowed` refuses anything else), a
  minimal env (`HOME` inside the store; only `WACLI_STUB_*` knobs pass, in
  fixture mode), quiet presence, and `lines.ts` framing (never `node:readline`).
- **The store schema is pinned** (`WACLI_SCHEMA_VERSION = 27`, wacli v0.19.0);
  any other version is `whatsapp-schema-drift` and nothing is read. Upgrading
  wacli: lock bump, `node scripts/capture-wacli-schema.mjs`, update the
  version, `schema.test.ts`, `npm run probe:whatsapp -- --store <owned store>`.
- **A group chat is named only by its subject** (wacli `groups.name`;
  fix-whatsapp-group-names). wacli's `chats.name` and `messages.chat_name`
  drift to a member's name or the JID for group chats and are never read for
  them; no subject means unnamed (members' first names). Each check also
  refreshes stored group chat names from `groups` (`publishWhatsappGroupNames`,
  under the chat-preference fence, never a revision), and migration 069
  re-indexes the account for Search when a WhatsApp chat is renamed.
- **Mute preferences publish only differences**
  (`src/db/whatsapp/whatsappChatPreferences.ts`; stop-unchanged-source-rewrites
  D4). Each check still reads every held chat's `muted_until`, but a chat's row
  is written, and `preferences_acquired_at` stamped, only when its preferences
  are first acquired or its mute state or expiry changed; readers use the
  column only as "acquired", so an unchanged check writes nothing.
- **Starred messages are acquired beside records** (consolidate-inbox-filters,
  migration 070), like mute metadata: after its record walk, chat preferences
  and group names, each check reads wacli's `starred` table in keyset pages
  (`WacliStoreReader.starredMessages`) and publishes the whole set with
  `publishWhatsappStarred` (`src/db/whatsapp/whatsappStarred.ts`) into
  `whatsapp_starred_messages`, under the chat-preference fence (connection
  enabled, generation, `store_epoch`), and sets `whatsapp_starred_state.acquired_at`.
  The publish writes only differences, so an unchanged set writes nothing and
  moves no Inbox revision. A failed or partial walk publishes nothing; a
  malformed starred row skips the publish with a count-only log line
  (`[whatsapp] starred facts not published: malformed-starred-row n=…`), and a
  read error on the table fails that check. A store without the `starred`
  table means stars unknown, not a failure (`WACLI_REQUIRED_COLUMNS` is
  unchanged). wacli's `starred_at` is read as unix seconds like its other time
  columns (`whatsappStarredFact` converts to ms; confirmed seconds on a real
  store, docs/validation/inbox-filters.md). Until the first check sets `acquired_at` an account's stars are
  unknown, and Inbox › Starred says so. Both tables cascade on account delete
  and go in Delete; a starred message makes its conversation Starred in Inbox,
  never a Chat Favorite. The source payload is unchanged.
- **Deletions (retain-deleted-source-records, replacing D89's "a tombstone
  erases text and files"):** a WhatsApp tombstone
  (sender-deleted or deleted for me) is a verified source deletion. Brief
  keeps the message's last acquired version (text, caption and the facts it
  held) and its downloaded copies, marks it Deleted at source with the
  helper's reason and time, and acquires nothing more for it; the typed row
  keeps the erased-body mark, which is sticky (`whatsapp-undelete-refused`).
  A message tombstoned before retained versions existed had its text erased
  then and has nothing to show. Absence, a pruned chat or a narrowed window
  deletes nothing. Active reads leave a tombstone out: it is no Inbox or
  Unread member (`whatsappInbox.inboxWhere`, inbox-membership delta) and
  `sourceEligibleSql` `active` excludes it from Contacts and Ask's attention
  filters; Search, Ask's record tools and known-ID
  reads (`retrieval`) return the retained version once, labelled Deleted at
  source, and the search projector indexes that version, never the erased
  body. Content opens it with its retained text. Ask evidence that quoted it
  stays readable, labelled. Only Delete from Brief removes it. Only direct and group chats
  are imported.
- **Delete from Brief erases the message from the wacli store while the account
  stays linked** (erase-helper-cached-records, wacli `brief-v0.19.0.5`): the
  purge's `helper-store:whatsapp` receipt names the message (from the registry
  tombstone's native key), main asks the backfill worker
  (`whatsapp-erase-message`, `src/main/workers/helperErase.ts`) and the worker
  runs `wacli --store <dir> --lock-wait 30s brief erase-message` (identity on
  stdin) under the store's exclusive lease. Offline, in one transaction with
  secure delete, the helper scrubs the row, its media, poll, star and alias
  rows, the quoted text in replies and the reacted-to text in reactions and
  their search rows, clears the content of a settled Brief send operation for
  it (identity, state and receipt kept), writes `message_payload_purges` rows
  with reason `brief-local-erase` for both JID forms so no sync, history sync
  or history request stores it again, deletes its file under `<store>/media`
  and its whatsmeow retry-buffer row, then re-reads and reports nothing left;
  only then is the receipt done and the job complete. A message whose Brief
  send is still uploading, sending or uncertain waits (`whatsapp-send-unsettled`);
  any failure keeps `helper-cache-retained` and is retried (same-session backoff,
  then the next launch; the window says it waits for an unsettled send). `store-reader.ts` never reads a `brief-local-erase` row back
  (not deletion evidence). Erasing the retry-buffer row means a recipient
  device that asks this linked device to re-send that message within 7 days
  gets nothing (it shows "waiting for this message"); Brief sends nothing for
  it.
- **WhatsApp has two coordinator lanes** (`whatsapp`, `whatsapp-files`; `SYNC_LANES`): checks and older history never hold up the local sources, and media downloads run beside them from the first import on. Obsidian has its own (`obsidian`), and Slack two (`slack`, `slack-files`), each one queue per workspace (`laneQueue`, `src/main/sourceSyncScheduler.ts`: `slack:<accountId>`), so one workspace's long import never holds up another's sign-in or checks.
  **`SOURCE_SYNC_LANE`** (`src/main/sourceSyncScheduler.ts`, a
  `Record<SourceKind, SyncLane>`) is the ONE owner of a source's lane: the
  scheduler's port and the coordinator's `backfillExecutionKey` both read it
  (one-owner-for-sync-lanes), and only the runs that are not a kind's own
  (WhatsApp's downloads, Slack's downloads and Free up space, Apple Calendar's
  account discovery) name a lane themselves. In the renderer, `BrandSource` / `BRAND_SOURCES`
  (`src/shared/web/sourceBrands.ts`) are the union and list of every kind
  (`SyncSource` and `RetentionSource` alias it), pinned against
  `SOURCE_KINDS` by `tests/sourceRegistries.test.ts`, as is the Settings
  order `CONNECTOR_IDS` (`src/main/sourceControl.ts`).
- Brief queues eligible message attachments below 25 MB across imported history. Larger files and files with unknown sizes wait for Download. Explicit requests take priority. Opening a message leaves transfer state alone.
- **WhatsApp's servers keep media about four weeks** (403/404/410 after).
  Expired media is `unavailable` until the user requests recovery; then
  (D92) `media retry` asks the phone to re-upload that message's media. wacli
  has no message flag, so `WacliStoreReader.mediaRetryPlan` narrows it to the
  chat and UTC day with a `--limit` that reaches the message: newer expired
  media of that chat and day comes along (the user's choice). Brief copies it from `<store>/media/`
  only through `storeMediaFile` (regular file, no symlink). wacli v0.19.0
  writes a failed command's JSON envelope to STDERR, not stdout.
- Media over wacli's 100 MiB cap is `unavailable` (`whatsapp-media-over-limit`)
  and cannot be retried.
- **A body shows as WhatsApp shows it** (preserve-source-formatting,
  design D5
  and D6). The stored text does not change. Each reader converts it at display time through
  `src/shared/web/sourceBody/`: `bodyDialect` names the `whatsapp` dialect,
  and `whatsapp.ts` converts the text. WhatsApp's own marks, lists and quotes
  show as WhatsApp shows them. All other text shows as typed. Content, Inbox,
  Chat and a Contact's history show the same body.
- **Fixture:** `BRIEF_WHATSAPP_FIXTURE=1` (dev builds only; read directly by
  `binary.ts` like iMessage's) runs `seeds/wacli-fixture/wacli-stub.sh`; the
  stub and the in-process fake share `runWacliFixture`
  (`src/connectors/whatsapp/fixture-core.mjs`, whose header describes each).
  Knobs:
  - `WACLI_STUB_SCENARIO`: default, pair-timeout, passkey, logged-out (the
    first sync after linking drops the link), schema-drift, stall, malformed,
    locked, offline, mismatch (the scan links the work number: a relink is a
    different account), phone-gone, phone-silent, partial-membership (a
    declined group member), self-lid-check (a saved self chat and a linked
    LID) and chat-navigation (muted chats).
  - `WACLI_STUB_ACCOUNT=work` links the second number; `WACLI_STUB_NOW`
    anchors the corpus; `WACLI_STUB_QR_MS` spaces pairing codes;
    `WACLI_STUB_BOOTSTRAP_MS` keeps the post-scan history sync running;
    `WACLI_STUB_MEDIA_HANG=1` hangs media downloads; `WACLI_STUB_LOG` appends
    each call's argv to a file.
  - Sending: `WACLI_STUB_BARRIER` (`before-dispatch`, `after-dispatch` or
    `after-ack`) interrupts one Brief operation; `WACLI_STUB_WAIT_UPLOAD=1` and
    `WACLI_STUB_WAIT_ACK=1` hold a send (up to 10 s) until
    `.fixture-release-upload` or `.fixture-release-ack` appears in the store
    directory. Counters (`briefSends`, `briefUploads`, `briefCreates`,
    `briefChecks`) are in the store's `.fixture-state.json`.
  - Reactions: `WACLI_STUB_REACT` (`refuse` fails before dispatch with
    `target-unavailable`, `lost` loses the response, `lost-after-ack` loses it
    after the acknowledgement so the ledger confirms it, `unstored`
    acknowledges without the own reaction row). Main also forwards
    `BRIEF_WHATSAPP_FIXTURE_REACT` as `WACLI_STUB_REACT` when that is not set
    (`wacliFixtureEnv`, `binary.ts`). The counter `briefReactions` in
    `.fixture-state.json` counts dispatches that reached the fake WhatsApp.
  - Gate files in the store directory, each used once and then removed:
    `.fixture-logout` makes the next helper call (pairing aside) lose the link
    and report `logged_out`; the stub then fails a Brief command before its
    own dispatch. What Brief records depends on which call meets the gate: a
    sync or backfill marks the store logged out, so a later Send is refused
    (`whatsapp-send-account-unavailable`), but a Send's own `brief execute`
    exits nonzero, which Brief records as delivery uncertain
    (`whatsapp-send-response-lost`) without marking the link lost;
    `.fixture-revoke`, holding one fixture message ID, makes the next
    successful sync revoke (tombstone) that message.

  Gate files need no forwarding. `npm run dev` forwards `WACLI_STUB_SCENARIO`,
  `_ACCOUNT`, `_NOW`, `_QR_MS`, `_BARRIER`, `_WAIT_UPLOAD`, `_WAIT_ACK` and
  `_LOG` (`FORWARD` in `scripts/dev-launch.cjs`); the other knobs reach only
  tests that spawn the helper themselves. The fixture's Ana is the
  iMessage fixture's Anna (+14155551234). `brief recipient-check` verifies
  Ana, Ben and +14155550142, a new recipient that no held chat holds
  (`FIXTURE_NEW_RECIPIENT`), plus partial-membership's declined member; any
  other number answers unverified.

### Explicit sending

The Chat composer saves bounded text, quote/mention and private file preparation
through the strict IPC schema. Main then validates the live account, store
epoch, exact recipient and helper facts before a revision-bound immutable
attempt; renderer-supplied proof does not authorize a write. The existing
backfill process executes pinned send/group commands, owns recovery and settles
children before release. A durable native acknowledgement or exact native
status can confirm a lost response; without either the operation stays
uncertain and is never automatically repeated. When every part of a send is
Sent (directly or by its newest retry), the transaction that records the last
Sent part deletes the draft revision that the send froze, and the composer
releases it. A newer saved revision, a group creation and a send with a failed,
uncertain, waiting or cancelled part keep the draft; publication is not a
condition. Keep preserves verified
receipts before deleting the whole helper store, while Delete removes
account-owned private work. Only confirmed helper records join ordinary
WhatsApp source evidence. See validation.

### Reactions

The user adds, replaces or removes their own emoji reaction on a held live
WhatsApp message (add-emoji-reactions-and-picker). The reasons are in the
change's design,
D1, D2, D4 and D5. A reaction is the one WhatsApp write that starts outside a
composer and binds no draft revision. It reverses the `whatsapp-linked-device`
rule that React stays unreachable.

- **Helper (wacli `brief-v0.19.0.6`):** `brief execute` has the kind
  `reaction`. The stdin request carries the usual authorization fields, the
  chat (`targetJid`) and `reaction: { messageId, senderJid, emoji }`.
  `senderJid` is the sender in a group and `null` in a direct chat. An empty
  `emoji` removes the reaction. The fork sends through the same builder as
  upstream `send react`, with no retry wrapper and no presence, writes the
  user's own reaction row in its store and returns the usual acknowledged,
  uncertain or failed-before-dispatch result. `brief operation-status` covers
  the kind. Schema 27 and the protocol version do not change. The fork's
  `docs/brief.md` has the shapes and digest vectors.
- **Brief:** `BriefSendRequest` gains the kind (`buildBriefReactionRequest`,
  `send-protocol.ts`). The draft-bound send journal cannot hold it
  (`WhatsappHelperExecution`). The request lives in `message_reaction_requests`
  (migration 095, `src/db/reactions/reactionRequests.ts`), which gives the
  authorization id. The target comes from `prepareWhatsappReaction`
  (`src/db/whatsapp/whatsappReplyTarget.ts`), which needs a live record that is
  not deleted at the source and, in a group, its sender.
- **Flow:** the writer (`src/main/sources/whatsapp/reacting.ts`) checks the
  account and the target, then the worker
  (`src/main/workers/whatsappReactionWorker.ts`) runs in the account's
  `outbound` lane. So a reaction waits for a running check, and the chip shows
  pending for that time. After the acknowledgement the worker maps the exact
  message again from the helper store, with its folded reactions, and ingests
  it through `SourceIngestion`. That works outside the backfill window too. No
  code writes `whatsapp_reactions` directly.
- **One per message:** the user holds at most one reaction on a message. A new
  emoji replaces the earlier one with one `add`. While a request for a message
  is pending or not confirmed, Brief refuses another one for that message.
- **Uncertainty:** a lost response is not confirmed. If the helper's ledger
  holds no row for the operation, nothing was sent and the request fails as not
  sent. Otherwise Brief runs `operation-status` one time. If the ledger cannot
  settle it, the next completed check settles it: confirmed when the user's own
  folded reaction equals the request, else failed. A request claimed before a
  relaunch is not confirmed. A request never claimed fails as not sent. Brief
  never sends a reaction again by itself.
- **Limits:**
  - Only standard emoji, and no skin tone choice in the picker.
  - An interrupted reaction shows as not confirmed, with Dismiss, and is never
    sent again automatically. A reaction that did reach WhatsApp after a lost
    response can settle as failed at the next check, because a later sync
    probably does not bring back a reaction sent from this device.
  - Windows has no reactions: its pinned helper is the `brief-v0.19.0.5`
    source build (`wacliSupportsReactions`). React is unavailable there until
    the Windows helper is rebuilt (TODOS.md, `add-windows-parity`).
  - Reactions are for Slack and WhatsApp only. iMessage gets no reaction
    control, only the composer's Emoji control (the change's
    proposal).
