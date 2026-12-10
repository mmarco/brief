# WhatsApp — detail AGENTS.md points to

See also: [WhatsApp design](../designs/whatsapp-source-storage.md) (historical: it describes the earlier helper path) and [browser-session sources](../designs/browser-session-sources.md).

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
- **Unread is durable** (complete-uat-ws02-inbox-unread-attention; docs/inbox.md "Unread state"): WhatsApp reports no
  read state to Brief, so a number's account gets one fixed unread start at its first sign-in (`activateWhatsapp`
  records `now − 7 days` in `chat_unread_starts`, migration 081). An incoming message with no Brief choice dated at or
  after it is unread until read; one dated before it reads read, an older-history load included. Sign in again, a
  keep-Disconnect and reconnect, and Delete followed by pairing the same number again keep the start; a different
  number is a new account with its own.
- **Reads use the rendered page:** the chat list and the messages of an open chat. A check opens chats whose chat list
  mark changed since the committed check, chats due for reconciliation, and chats with a pending outgoing message after
  the 30-minute held-read interval or a restart. The checkpoint records the pending state until confirmation. Brief does
  not import or mark a pending message as seen. It reads in batches of 10
  (`WHATSAPP_CHATS_PER_READ`) and commits each batch before it opens the next chat. Brief never opens a chat that shows
  an unread count, and never opens a chat outside the history window. A message's time comes only from its key. The
  first walk is slow: about 70 minutes for 241 chats (record). Connect
  returns while the first walk runs.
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
- Brief queues eligible message attachments below 25 MB across imported history. Larger files and files with unknown
  sizes wait for Download. Explicit requests take priority. Opening a message leaves transfer state alone.
- **Media:** images and videos download from the open chat (`WhatsappPageMedia`, `src/main/storage/whatsappFileStore.ts`).
  Documents do not download: the page holds no bytes until the user starts the download. WhatsApp's servers keep media
  about four weeks. Expired media is `unavailable` until the user requests recovery; then (D92) the page asks the
  phone to send that message's media again. Media over 100 MiB is `unavailable` (`whatsapp-media-over-limit`).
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

### Explicit sending

The Chat composer saves bounded text, quote/mention and private file preparation through the strict IPC schema. Main
validates the live account, store epoch, exact recipient and page facts before a revision-bound immutable attempt;
renderer-supplied proof does not authorize a write. The backfill worker fills WhatsApp Web's own composer in the
account's leased page and clicks Send one time; the confirmation comes from the rendered chat (D6). The send proof
records the chat's messages before the click. A new number is verified in WhatsApp Web's chat list. Without a
confirmation the operation stays uncertain and is never automatically repeated; only an explicit Check reads the chat
for it, and launch recovery reads the status of a bounded number of held operations. When every part of a send is
Sent, the transaction that records the last Sent part deletes the draft revision that the send froze. Keep keeps the
attempts and their receipts, while Delete removes account-owned private work. Brief does not create WhatsApp groups
(D18); held group batches of an earlier version stay readable. See validation.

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

Text, quoted reply, reaction add and remove, and file send are proven in the own chat
(record). Mentions and
a file with a caption or a quote are not proven. The owner accepted that an import can send read receipts and show the
user as online. The checks measured no drop of the unread chats; receipts and presence are not measured.

### Set-aside messages and chats

Make-source-imports-resilient group 10 (`browser/client.ts`, `src/main/whatsappSourceDriver.ts`):

- WhatsApp sets aside 1 `message` or 1 `chat`. The container kind is `chat`.
- The client checks each message row of an open chat on its own. A row of another form is set aside as 1 message (`whatsapp-message-unreadable`): no time, a group message with no participant, a reaction of another form, a reaction bubble with no list, or a key that names another chat. The chat's other messages are imported, and its mark commits.
- A chat that does not open on its 2 tries is set aside as 1 chat (`whatsapp-chat-unreadable`), and the check goes on.
- The run's tally stops the account as a changed page when more than 3 chats, and more than a quarter of the due chats, do not open, or when as many message rows have another form. Then nothing of that read is imported and nothing is set aside. This replaces the rule "0 opened and 2 or more missed".
- A chat with an unread count is never opened, never set aside and never counted. A chat list of another form still stops the account.
- Retry unit: a read of the chat. The driver makes the chat of each due set-aside chat or message due again at the first read of a check, at most 20 items. A chat that opens leaves the list. A message whose row now has its form is stored and leaves the list. A due item whose chat is not in the chat list waits for a later check.
- Older history: a chat whose older history Brief could not read (`whatsapp-history-unavailable`) and a chat that waits until the user reads it (`whatsapp-chat-unread`) are counted apart from a chat that waits for the phone.
- Files: a read of 1 file's bytes that fails inside the page fails that file only (`whatsapp-media-read-failed`). A page that does not answer still gives `whatsapp-unreachable`, which stops the pass.
