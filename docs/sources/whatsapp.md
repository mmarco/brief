# WhatsApp — detail AGENTS.md points to

See also: WA-JS design, [browser-session sources](../designs/browser-session-sources.md) and [WhatsApp storage design](../designs/whatsapp-source-storage.md) (historical helper path).

### WhatsApp

- `WhatsappWebConnector` (`src/connectors/whatsapp/web-connector.ts`), the mapper `WhatsappStoreMapper`
  (`src/connectors/whatsapp/source-connector.ts`), `whatsappRepository` (`src/db/whatsapp/whatsapp.ts`),
  `src/main/whatsappSourceDriver.ts` and `src/main/sources/whatsapp/` (`module.ts` composes `runtime.ts`,
  `connection.ts`, `checks.ts`, `files.ts` and `disconnect.ts`), migration 041.
- **WhatsApp runs only on the browser-session path** (add-browser-session-sources task 17.8). Brief reads and writes
  through WhatsApp Web in the one Brief-owned Chrome profile. The earlier `wacli` helper, its store, its pairing dialog
  and its lock files are removed. Records from the earlier path stay; the browser path imports into a new generation
  (D9 step 4).
- **An account is one paired number** (`whatsapp:<E.164>`). The user scans WhatsApp Web's own code in the visible
  Brief-owned window; Brief shows no code of its own and types nothing. Brief can connect only 1 WhatsApp number (D2).
  Connect is `connectConnector('whatsapp', { accountKey? })`. Each account has a Brief-owned folder at
  `<userData>/whatsapp/stores/<accountId>/` that holds only run work; its row in `whatsapp_stores` binds the account to
  its store epoch. Task 17.11 removes the earlier helper columns of that table.
- **Read status.** Brief compares the chat list before and after acquisition. A zero count can mark only the
  incoming message IDs loaded through the same verified boundary in both snapshots. A missing, positive or
  negative count, a changed snapshot or an ambiguous chat supplies no new evidence. Brief never opens a chat
  to obtain the count. A choice in Brief takes precedence. A chat count alone never marks a message unread.
  A stalled warm page can reload once during acquisition. Brief checks the account again before use.
  See [Inbox](../inbox.md#unread-state).
- **Reads use WA-JS in the leased WhatsApp page:** Brief loads the pinned, local 4.8.6 entry into the authenticated
  document after it checks the origin, version, capabilities and exact account. The entry excludes or disables
  analytics, status and location polling, automatic link previews, mention detection and incidental read actions.
  The connector reads eligible direct and group chats without opening them, including chats that are unread in
  WhatsApp. It combines loaded messages with bounded ordinary history pages around stable message keys. It does not
  use `onlyUnread` or treat unread counts as a history limit. A lease or account-generation change discards stale
  results. The checkpoint commits only proven progress; partial history remains a gap to retry, apart from connection
  health. A pending outgoing message still waits for exact provider acknowledgement. The older rendered-page first
  walk took about 70 minutes for 241 chats (historical record); that
  timing is not a WA-JS performance measure.
- **A group chat is named only by its subject** (fix-whatsapp-group-names). Each check refreshes stored group chat
  names (`publishWhatsappGroupNames`, under the chat-preference fence, never a revision), and migration 069 re-indexes
  the account for Search when a WhatsApp chat is renamed.
- **Mute preferences publish only differences** (`src/db/whatsapp/whatsappChatPreferences.ts`;
  stop-unchanged-source-rewrites D4).
- **Starred messages are acquired beside records** (consolidate-inbox-filters, migration 070) when the source can tell
  them: the whole set publishes with `publishWhatsappStarred` (`src/db/whatsapp/whatsappStarred.ts`) under the
  chat-preference fence. A malformed starred row skips the publish with a count-only log line. While the source cannot
  tell stars, they stay unknown, and Inbox › Starred says so.
- **Deletions (retain-deleted-source-records):** WhatsApp's own "This message was deleted" marker is a verified source
  deletion for a message Brief holds. Brief keeps the message's last acquired version and its downloaded copies, marks
  it Deleted at source and acquires nothing more for it. Absence, a pruned chat or a narrowed window deletes nothing.
  Only Delete from Brief removes it. Only direct and group chats are imported.
- **Delete from Brief** removes Brief's copies only. No helper cache holds a message, so no record keeps a
  `helper-store:whatsapp` purge receipt; a receipt of an earlier version settles as done.
- **WhatsApp has two coordinator lanes** (`whatsapp`, `whatsapp-files`; `SYNC_LANES`): checks and older history never
  hold up the local sources, and media downloads run beside them from the first import on. **`SOURCE_SYNC_LANE`**
  (`src/main/sourceSyncScheduler.ts`) is the one owner of a source's lane.
- Brief queues eligible message attachments across imported history if they are below the limit in
  **Settings → Automatic downloads** (25 MB by default). Files at or above the limit and files with unknown
  sizes wait for Download. Explicit requests take priority. A message read leaves transfer state alone.
- **Media:** WA-JS obtains eligible bytes from the leased page under the existing file ownership, size and grant
  rules (`WhatsappPageMedia`, `src/main/storage/whatsappFileStore.ts`). A missing or expired byte stream stays
  unavailable. Brief does not request a phone resend without the user's recovery action. Media over 100 MiB is
  `unavailable` (`whatsapp-media-over-limit`). The earlier rendered-page check could not download documents
  (historical record); document support needs its
  own validation before this guide claims it.
- **Message recovery:** Checks revisit failed or incomplete text and captions even when a chat preview does not
  change. A repair uses fresh evidence for the same account, chat and message. Bounded history and retry limits apply.
  A partial or older result cannot replace good stored content, restore a deleted record or prove deletion by absence.
  Brief preserves unresolved gaps and keeps recent arrivals eligible while older history waits.
- **Older history:** Startup and scheduled checks can continue to the next pair of eligible chats within the
  existing page budget. Each batch releases its lease. A retry delay or an unavailable chat can leave gaps.
  The recent chat count in the log and the older history count in Settings measure different work.
- **Direct message replays:** For a new phone or LID record, Brief checks the other key type in the same account.
  It skips a matching message ID with the same timestamp and direction.
- **Existing copies:** The explicit local repair `archiveWhatsappReplays` checks one account and an expected
  pair count. It keeps both payloads, versions and files. It removes one copy from active reads and queues
  projection updates. A count mismatch cancels the transaction. The restore option reactivates the account's
  marked copies. Neither operation changes WhatsApp or links contacts.
  The repair excludes ambiguous chat pairs and conflicting read or file preferences. It preserves fuller
  unedited text and excludes divergent edits. One second of timestamp drift requires matching nonempty text
  and another exact match for the same pair of chats.
- **Local diagnostics:** Look for `[whatsapp] sync` in the Brief log. Each sync records the expected WA-JS version,
  a start event, and a result with elapsed milliseconds. A ready result confirms that the runtime checks and
  batch read succeeded. It does not certify a complete import. The history log counts eligible chats and those
  outside the current batch. It excludes chats that the current reader cannot see.
  Compare `unreadChats` and `unreadMessages` before and after the read. `decreased` counts chats whose unread
  count fell. `missing` counts chats absent from the second sample. An unavailable sample cannot confirm
  preservation. Other devices can change these counts. The counts do not establish remote receipt behavior.
- **A body shows as WhatsApp shows it** (preserve-source-formatting D5 and D6): each reader converts the stored text at
  display time through `src/shared/web/sourceBody/`.
- **Disconnect** removes the account's Brief-owned folder and its binding row in both modes, and the shared Disconnect
  removes WhatsApp's site data (D11). Disconnect does not unlink Brief: the phone can still list Brief as a linked
  device.
- **Fixture:** `BRIEF_WHATSAPP_FIXTURE=1` (dev builds only) starts the test Chromium, the fixture pairing page and the
  fixture WhatsApp Web (`src/connectors/whatsapp/browser/__fixtures__/whatsappWeb.ts`) on loopback hosts. The fixture
  account has 2 direct chats (Ana and Dee), the Family group, a Channel and the status list. A spec drives the fixture
  through `globalThis.__briefBrowserFixture` in main (`e2e/helpers/whatsappSending.ts`): it completes the pairing,
  adds a chat or a message, deletes a message for everyone, makes the next write lost (`drop`) and acknowledges pending
  writes. The fixture keeps its session in main's memory: a relaunch starts with no paired number. The fixture's 555
  numbers are not valid E.164 numbers; a spec that needs a Contact or a new recipient adds a chat with a valid number.

### Albums

WhatsApp keeps its own link from each photo or video of an album to the album. The messaging-polish change, task 10,
read this link on the live personal test profile on 2026-12-19 (design D2). The probe read 7 albums with 20 members
in 4 group chats and 1 direct chat, and 5 single photos.

- **The album message.** An album is 1 message model with `type: 'album'`. It has no media and no caption. Its key
  is an ordinary message key. The current reader skips it, because it is not media and not text.
- **The members.** Each photo or video of the album is its own `image` or `video` message model with 2 more fields:
  - `associationType`: the string `'MEDIA_ALBUM'`.
  - `parentMsgKey`: the message key of the album message, with `fromMe`, `remote`, `id`, `participant` (group chats
    only) and `_serialized`.
- **The album link.** Use `parentMsgKey.id`, the bare message id of the album message. It matches the message-id
  pattern `^[A-Za-z0-9]{4,128}$` (20 or 32 characters in the probe). `parentMsgKey.remote` is the chat of the member,
  and `parentMsgKey.fromMe` is the same as for the member. All members of 1 album have the same `parentMsgKey.id`.
- **The caption.** When the album has a caption, the first member holds it. The other members have no caption.
- **A single photo or video** has no `associationType` and no `parentMsgKey`.
- **Stability.** The probe read the same 32 messages in 3 Chrome starts, before and after a reload of the page each
  time. `associationType` and `parentMsgKey` were the same at each read.
- **No count of members.** The album message has no field with the number of its photos or videos. A field
  `parentMsgId` exists on each message model, and it was empty on all messages.

CAUTION: Read `parentMsgKey` only when `associationType` is `'MEDIA_ALBUM'`. WhatsApp uses the same 2 fields for
other links. `HD_IMAGE_DUAL_UPLOAD`, `HD_VIDEO_DUAL_UPLOAD` and `HEVC_VIDEO_DUAL_UPLOAD` link the HD copy of a photo or
video to its first copy, and `UNKNOWN` also occurs. The HD copy of an album member links to that member, not to the
album.

CAUTION: Do not compare `parentMsgKey._serialized` with the key of the album message. For an album that the user sent
in a group, `parentMsgKey.participant` can be the phone form (`@c.us`), and the album message key has the LID form
(`@lid`). The bare `id` is the same in both.

Redacted example of 1 album in a group chat. The values are placeholders with the shape of the real values:

```js
// The album message
{ id: { fromMe: false, remote: '120363000000000000@g.us', id: '3A00000000000000AAAA',
        participant: '100000000000000@lid',
        _serialized: 'false_120363000000000000@g.us_3A00000000000000AAAA_100000000000000@lid' },
  type: 'album', t: 1797000000 }

// Member 1 (holds the caption) and member 2. Each member has its own key.
{ id: { fromMe: false, remote: '120363000000000000@g.us', id: '3A00000000000000BBB1',
        participant: '100000000000000@lid', _serialized: 'false_..._3A00000000000000BBB1_...' },
  type: 'image', t: 1797000001, caption: '<caption>',
  associationType: 'MEDIA_ALBUM',
  parentMsgKey: { fromMe: false, remote: '120363000000000000@g.us', id: '3A00000000000000AAAA',
                  participant: '100000000000000@lid',
                  _serialized: 'false_120363000000000000@g.us_3A00000000000000AAAA_100000000000000@lid' } }
{ id: { ..., id: '3A00000000000000BBB2', ... },
  type: 'image', t: 1797000002,
  associationType: 'MEDIA_ALBUM',
  parentMsgKey: { ..., id: '3A00000000000000AAAA', ... } }
```

Brief stores the link and shows the album as follows (messaging-polish D2 and D3):

- **Storage.** `waRead.ts` reads `parentMsgKey.id` as `albumKey` only when `associationType` is `'MEDIA_ALBUM'`, the
  remote is the chat that is read, and the id matches the message-id pattern. An HD copy (`HD_IMAGE_DUAL_UPLOAD`,
  `HD_VIDEO_DUAL_UPLOAD`, `HEVC_VIDEO_DUAL_UPLOAD`) stores its link as `hdOfKey`. Migration 132 keeps both in the
  `album_key` and `hd_of_key` columns of `whatsapp_messages`. The album message itself is never imported.
- **Revision.** A reread that adds or removes a link changes the input hash, and ingestion stores a new revision with
  no other field changed. `NORMALIZATION_VERSION` does not change.
- **One-time reread.** Messages imported before migration 132 have no link. When the `whatsapp-web-v1` checkpoint has
  no `albumLinks` marker, the first import makes each chat with a held photo or video in the window and no album link
  due for the existing history repair, from its newest message. The repair reads through WA-JS only: it opens no chat
  in the app, marks nothing read and downloads no media. The batch commits the marker, so this occurs 1 time for each
  walk. Messages older than the window keep no link.
- **Display.** Chat and the Inbox reader show the loaded members of 1 album from 1 sender as 1 grid of up to 4 tiles,
  with "+N" for the other loaded members and the caption once. The HD copy of an album member shows no row; its member
  uses the HD media when the HD copy has a thumbnail grant. See [Chat › WhatsApp albums](../chat.md#whatsapp-albums).
  Chat feed cards, the Contact conversation and Ask cited threads do not group yet.
- **Fixture.** A message of the fixture WhatsApp Web can carry `album` (the album id) and `hdOf` (the id of the first
  copy). `e2e/whatsapp-album.spec.ts` adds 1 album of 6 synthetic photos.

### Explicit sending

The Chat composer saves bounded text, quote/mention and private file preparation through the strict IPC schema. Main
validates the live account, store epoch, exact recipient, quoted message and file grants before a revision-bound
immutable attempt. Renderer-supplied proof does not authorize a write. The backfill worker dispatches each part once
through WA-JS in the account's leased page. The existing composer sends text before files as separate parts of the
same user action; WA-JS does not add a second dispatch or retry. Confirmation uses the exact provider message and
acknowledgement. Without confirmation the part stays uncertain and is never automatically repeated. An explicit Check
or bounded launch recovery reads provider state. When every part is Sent, the transaction that records the last Sent
part deletes the draft revision that the send froze. Keep retains attempts and receipts; Delete removes account-owned
private work. Brief does not create WhatsApp groups (D18). See validation.

### Reactions

The user adds, replaces or removes their own emoji reaction on a held live WhatsApp message
(add-emoji-reactions-and-picker; the change's
design, D1, D2, D4 and D5).

- **Flow:** the writer (`src/main/sources/whatsapp/reacting.ts`) checks the account and the target, then the worker
  (`src/main/workers/whatsappReactionWorker.ts`) runs in the account's `outbound` lane and reacts in the account's
  page one time. After the acknowledgement the worker maps the exact message again from the page, with its folded
  reactions, and ingests it through `SourceIngestion`. That works outside the backfill window too. No code writes
  `whatsapp_reactions` directly.
- **One per message:** the user holds at most one reaction on a message. A new emoji replaces the earlier one with one
  `add`. While a request for a message is pending or not confirmed, Brief refuses another one for that message.
- **Uncertainty:** a lost response is not confirmed, and Brief reads the status one time. If that cannot settle it, the
  next completed check settles it: confirmed when the user's own folded reaction equals the request, else failed. A
  request claimed before a relaunch is not confirmed. A request never claimed fails as not sent. Brief never sends a
  reaction again by itself.
- **Limits:** only standard emoji, and no skin tone choice in the picker. Reactions are for Slack and WhatsApp only.

### Proven on the real page

The earlier rendered-page path proved text, quoted reply, reaction add and remove, and file send in the own chat
(record). Mentions and
a file with a caption or a quote are not proven. Those checks measured no drop of the unread chats. They did not
measure remote receipts or presence. WA-JS acceptance needs its own real-page evidence.

### Set-aside messages and chats

Make-source-imports-resilient group 10 (`browser/client.ts`, `src/main/whatsappSourceDriver.ts`):

- WhatsApp sets aside 1 `message` or 1 `chat`. The container kind is `chat`.
- The client validates each WA-JS chat and message on its own. An unsupported item is set aside while valid items
  continue. A malformed list frame or incompatible WA-JS capability pauses the source as `needs-update`.
- Retry unit: an eligible chat or message. The driver retries due items within its existing batch limit and keeps
  missing history as unresolved coverage. A partial page does not authorize deletion or a completed-history mark.
- Unread chats remain eligible. Brief does not open them or require the user to read them in WhatsApp. A missing or
  expired media item stays unavailable until a permitted explicit recovery can retrieve it.
- Files: a read of 1 file's bytes that fails inside the page fails that file only (`whatsapp-media-read-failed`). A page that does not answer still gives `whatsapp-unreachable`, which stops the pass.
