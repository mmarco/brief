# Connect and troubleshoot a source

Open **Settings** and find the account under its provider. Select the account’s status mark to see which apps need attention. Use the account’s imported-content link to check which records have arrived. If some are missing, check import progress and the account mode in the sidebar. A completed source check, a downloaded attachment and a searchable record are separate milestones. For a first connection, see [first run and account modes](./first-run). For helper access required to develop Brief, see [platform setup](./platform-setup).

## Find your source

The Apple sources below require macOS for live acquisition. Google, Outlook Mail, Slack, WhatsApp and Obsidian have Windows ARM64 paths in validation. Use an account or vault you are authorized to connect.

| Source | What Brief reads | If expected data is missing |
| --- | --- | --- |
| Gmail | Mail and thread records from the connected Google account. | Check the Google address, Gmail grant and import window. A message filed outside the source Inbox can still appear in Content. |
| Google Calendar | Calendar events from the enabled Google account. | Check Calendar access on that account, the event date and account mode. Gmail consent alone does not establish Calendar access. |
| Google Contacts | Contact cards for the enabled Google account. | Check the Contacts grant and connection. Look in the card reader or People for a projected identity. |
| Google Drive | File metadata, with online lookup and on-demand reads. | Check file sharing and the connected account. A listed file can lack a local body. A preview can require a live connection. |
| Outlook Mail | Held mail from the signed-in Microsoft account and tenant through Graph. | Check the account, selected folder coverage and mail permission. If the tenant requires administrator approval, resolve consent with that tenant. |
| Apple Mail | Locally available Mail messages and their held content. | Check Full Disk Access for Brief and whether Mail has downloaded the message or attachment. |
| Apple Notes | Notes and the body or preview available from the local Notes store. | Check Full Disk Access and the note’s reported body state. A locked or partial note can be present with limited text. |
| Apple Calendar | EventKit occurrences within Brief’s calendar window. | Check Calendar permission, the calendar and the date. The source walks a bounded window rather than the entire calendar history. |
| Apple Contacts | Address-book cards from a verified complete snapshot. | Check Contacts permission. A partial or unverified snapshot can leave previously held cards in place. |
| iMessage | Locally held Messages conversations on the Mac. | Check Full Disk Access for the Brief app you launched. Windows has no live Apple Messages acquisition. |
| Slack | Direct messages, group DMs and conversations in the connected workspace’s scope. | Check workspace identity, channel selection and session status. A held channel message can be in Chat without meeting Inbox rules. |
| WhatsApp | Chats and messages available to the linked device. | Check the linked number and device status. Missing historical media can require the phone or a separate download even after messages appear. |
| Obsidian | Eligible Markdown notes in the selected vault, read in place. | Select the folder containing `.obsidian`. Check exclusions and vault status. A replacement at the same path can require Reimport. |

## Diagnose one missing record

1. Select **All accounts** and look for the record in Content or the source’s card reader. Confirm the source account, date and source-specific coverage.
2. If it is absent there, inspect the source status in Settings. Resolve a lost permission, expired session or inaccessible folder. Use the action offered for that state.
3. If the record is present but Search misses its text, check the body state, retrieval eligibility and [indexing progress](./technical/indexing). If only a file is missing, check that file’s transfer state.
4. If it appears in Search but not Inbox, check [Inbox membership and attention](./inbox-chat). Reimporting cannot turn every stored record into an Inbox item.

**Disconnect** offers Keep or Delete. Keep preserves imported data. Delete removes local source data and associated evidence. For the effect on saved answers, see [Ask conversations and evidence](./ask-evidence). The per-source engineering references start at `docs/sources/README.md`.
