# Connect and troubleshoot a source

Open **Settings** and select the provider under **Accounts & sources**. Find the account in the detail pane. If it needs a new sign-in, select **Sign in again** beside its name. Each service shows its own import status. Use the account’s imported-content link to check which records have arrived. If some are missing, check import progress and the account mode in the sidebar. A completed source check, a downloaded attachment and a searchable record are separate milestones. For a first connection, see [first run and account modes](./first-run). To prepare a development checkout, see [platform setup](./platform-setup).

## Check connections

In **Settings**, look under **Accounts & sources**. Brief checks enabled accounts when you open the app. Several services can share a sign-in. For example, Outlook and Teams can share one connection while their imports finish at different times.

Select the refresh icon beside the connection count in Settings or Inbox to check access without starting an import. Hover over the icon or focus it with the keyboard to see **Check all connections** and the current retry guidance. For one pending account, select **Check now**. If a provider asks Brief to wait, the check respects that delay.

A temporary connection problem usually clears on its own. Brief tries again after about 1 minute, then 5 minutes, then every 15 minutes. A delayed sync has a separate schedule. Check the service row for its last successful sync and next attempt.

## Check an incomplete import

If Teams shows **Check interrupted** with a next check time, leave the account connected. Brief keeps the messages it has already saved. Return to Settings after the next check to see the current status.

If an attached Outlook email or calendar item failed to download, select **Retry**. When Outlook supplies the full text without the original file, Brief can save a text file named **Outlook preview - …txt**. Open the original item in Outlook for formatting and embedded content.

For a missing image or PDF match, check that the file has a local copy. Open **Settings → Search and Assistant → Search**. Check progress and the monthly request count. In the source settings, open the **⋯** menu beside the account. Check **Include images and PDFs in Search and Ask**. The source import window still applies. A message with an effective Never rule has no live file matches. In [Knowledge](./knowledge), open **Search details** to see which page text or descriptions Brief indexed. Excluding an account removes its file matches and keeps the original files.

Open the account’s imported content. Select **Import issues** and choose a record. Review the saved parts and the suggested next step. Use **Copy details** to copy diagnostic fields without message text. An account warning can appear without individual messages if the provider supplied no records.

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
| WhatsApp | Eligible direct and group chats for the linked number, through WA-JS in Brief's Chrome session. | Brief can check an unread chat without opening it or issuing a mark-as-read action. It retries incomplete text and captions in small batches. A successful connection check can still leave history gaps. Brief skips matching direct messages that WhatsApp returns under both a phone number and a linked ID. If WhatsApp shows a clock on an outgoing message, Brief waits for acknowledgement before importing it. Missing or expired media remains unavailable until recovery is possible. |
| Obsidian | Eligible Markdown notes in the selected vault, read in place. | Select the folder containing `.obsidian`. Check exclusions and vault status. A replacement at the same path can require Reimport. |

## Sources on the browser session

Gmail, Google Calendar, Google Contacts, Google Drive, Outlook Mail, Slack, WhatsApp and the four Apple sources use one Brief-owned Google Chrome profile. When you start a sign-in, Brief fills its window with instructions. Sign in or scan the QR code in Chrome, then close the Chrome window. Brief checks the sign-in and returns you to the same screen. Select **Cancel** in Brief to stop before the check begins.

| Account state | What to do |
| --- | --- |
| **Checking connection** | Brief is checking this account in the background. You can keep using your imported content. |
| **Temporarily unavailable** | Brief will try again. If your device is offline, reconnect it to the network. |
| **Sign-in needed** | The provider ended the session. Select **Sign in again** or **Reconnect** beside the account. To sign in to several accounts in one window, open **Sources** in Inbox and select **Repair sign-ins**. |
| **Sign in again** | The account was connected before the browser session. Select **Sign in again** beside the account. |
| **Brief needs an update** | The provider's web app changed. Held records stay. Select **Check again**. |

Known limits: WhatsApp history can remain incomplete after a successful sign-in. A missing or expired media item can remain unavailable. The attachments of an unread iCloud message download after you read it. Contacts removals are not applied. iCloud Mail offers no forward. Brief connects at most one WhatsApp number and one Apple Account. The full list is in `docs/designs/browser-session-sources.md`.

If one source reports a changed response, select **Check again** on that source. Brief keeps its imported records and retries automatically. Other services on the account continue when their own reads work.

## When a message looks empty

Keep the account connected and let the next checks run. Brief checks older Outlook Mail and Slack messages in small groups. Teams can recover emoji when the message remains in the available cache. You can keep using Brief during these checks.

A meeting response or a file can have no message text. If Brief cannot confirm a change, it keeps previously saved text. Check the selected conversations and import window before you disconnect an account.

## Diagnose one missing record

1. Select **All accounts** and look for the record in Content or the source’s card reader. Confirm the source account, date and source-specific coverage.
2. If it is absent there, inspect the source status in Settings. Resolve a lost permission, expired session or inaccessible folder. Use the action offered for that state.
3. If the record is present but Search misses its text, check the body state, retrieval eligibility and [indexing progress](./technical/indexing). If only a file is missing, check that file’s transfer state.
4. If it appears in Search but not Inbox, check [Inbox membership and attention](./inbox-chat). Reimporting cannot turn every stored record into an Inbox item.

Open the account’s ellipsis menu to view imported data or disconnect. **Disconnect** offers Keep or Delete. Keep preserves imported data. Delete removes local source data and associated evidence. For the effect on saved answers, see [Ask conversations and evidence](./ask-evidence). The per-source engineering references start at `docs/sources/README.md`.
