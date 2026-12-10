# Connect and troubleshoot a source

Open **Settings** and find the account under its provider. If the provider has several accounts, expand the account list. Select the account’s status mark to see which apps need attention. Use the account’s imported-content link to check which records have arrived. If some are missing, check import progress and the account mode in the sidebar. A completed source check, a downloaded attachment and a searchable record are separate milestones. For a first connection, see [first run and account modes](./first-run). To prepare a development checkout, see [platform setup](./platform-setup).

## Find your source

The Apple sources below require macOS for live acquisition. Google, Outlook Mail, Slack, WhatsApp and Obsidian have Windows ARM64 paths in validation. Use an account or vault you are authorized to connect.

| Source | What Brief reads | If expected data is missing |
| --- | --- | --- |
| Gmail | Mail and thread records from the connected Google account, read in the Brief-owned Chrome. | Check the Google address, the account state and the import window. A message filed outside the source Inbox can still appear in Content. |
| Google Calendar | Calendar events from the enabled Google account. | Check that Calendar is on for that account, the event date and account mode. |
| Google Contacts | Saved contact cards for the enabled Google account. | Check that Contacts is on for that account. A card removed in Google can stay in Brief: removals are not applied. Look in the card reader or People for a projected identity. |
| Google Drive | File metadata, with online lookup and on-demand reads. | Check file sharing and the connected account. A listed file can lack a local body. A preview can require a live connection. |
| Outlook Mail | Held mail from the signed-in Microsoft account and tenant, read in the Brief-owned Chrome. | Check the account, its state and the held folder coverage. Junk Email, Deleted Items, Sync Issues and the Outbox are not held. |
| Apple Mail | iCloud Mail messages of the signed-in Apple Account, read in the Brief-owned Chrome. | Check the Apple Account sign-in and the import window. The attachments of an unread message download after you read it. Mail accounts that are not iCloud do not appear. |
| Apple Notes | iCloud Notes of the signed-in Apple Account. | Check the Apple Account sign-in and the note’s reported body state. A note with a table or a drawing can be present with limited text. |
| Apple Calendar | iCloud Calendar occurrences within Brief’s calendar window. | Check the Apple Account sign-in, the calendar and the date. The source walks a bounded window rather than the entire calendar history. |
| Apple Contacts | iCloud address-book cards of the signed-in Apple Account. | Check the Apple Account sign-in. A card removed in iCloud can stay in Brief: removals are not applied. |
| iMessage | Locally held Messages conversations on the Mac. | Check Full Disk Access for the Brief app you launched. Windows has no live Apple Messages acquisition. |
| Slack | Direct messages, group DMs and conversations in the connected workspace’s scope. | Check workspace identity, channel selection and session status. A held channel message can be in Chat without meeting Inbox rules. |
| WhatsApp | Chats and messages that WhatsApp Web shows for the linked number. | If WhatsApp shows a clock on an outgoing message, Brief waits for acknowledgement before importing it. Documents do not download, and expired media needs the phone. |
| Obsidian | Eligible Markdown notes in the selected vault, read in place. | Select the folder containing `.obsidian`. Check exclusions and vault status. A replacement at the same path can require Reimport. |

## Sources on the browser session

Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp and the four Apple sources use one Brief-owned Google Chrome profile. You sign in yourself in a Chrome window, then close it. Brief opens that window only when you select an action.

| Account state | What to do |
| --- | --- |
| **Sign-in needed** | The provider ended the session. Select **Reconnect**, or **Repair sign-ins** to sign in to every such account in one window. |
| **Sign in again** | The account was connected before the browser session. Select **Repair sign-ins**. |
| **Brief needs an update** | The provider's web app changed. Held records stay. Select **Check again**. |

Known limits: WhatsApp documents do not download, and the first WhatsApp import is slow. The attachments of an unread iCloud message download after you read it. Contacts removals are not applied. iCloud Mail offers no forward. Brief connects at most one WhatsApp number and one Apple Account. The full list is in `docs/designs/browser-session-sources.md`.

## Diagnose one missing record

1. Select **All accounts** and look for the record in Content or the source’s card reader. Confirm the source account, date and source-specific coverage.
2. If it is absent there, inspect the source status in Settings. Resolve a lost permission, expired session or inaccessible folder. Use the action offered for that state.
3. If the record is present but Search misses its text, check the body state, retrieval eligibility and [indexing progress](./technical/indexing). If only a file is missing, check that file’s transfer state.
4. If it appears in Search but not Inbox, check [Inbox membership and attention](./inbox-chat). Reimporting cannot turn every stored record into an Inbox item.

**Disconnect** offers Keep or Delete. Keep preserves imported data. Delete removes local source data and associated evidence. For the effect on saved answers, see [Ask conversations and evidence](./ask-evidence). The per-source engineering references start at `docs/sources/README.md`.
