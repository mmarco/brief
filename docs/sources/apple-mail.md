# Apple Mail — detail AGENTS.md points to
Brief checks Seen on Inbox listings for the same account, mailbox and UID. A flag change can update
read status without a body or attachment download. The [Inbox window](../inbox.md#unread-state) applies.


See also: [Apple Mail design](../designs/apple-mail-source-storage.md) (it records the earlier local path) and
[browser-session sources](../designs/browser-session-sources.md).

### Apple Mail

- When Brief verifies an iCloud draft before sending, it ignores one exact outer `<html><body>` and
  `</body></html>` pair in the HTML comparison. It preserves the original message and checks the full draft
  revision again before sending. Only the matching Message-ID in Sent Messages confirms the send.

- `IcloudMailSourceConnector` (`src/connectors/apple-mail/browser/connector.ts`) and
  `src/main/appleMailSourceDriver.ts`, migration 014. Brief reads iCloud Mail in the Brief-owned Chrome only.
  Task 17.10 of `add-browser-session-sources` removed the local reader of Mail's Envelope Index.
- 1 Apple Account sign-in in Chrome connects Apple Mail, Apple Contacts, Apple Calendar and Apple Notes (D12).
  Brief can connect only 1 Apple Account. No Full Disk Access or other macOS grant is necessary.
- With Advanced Data Protection on, the Apple sources stop.
- At the upgrade, Brief shows a notice, then removes the records that it read on this Mac through the existing
  source-scoped deletion (D9, step 5). The apps on the Mac and the data at Apple do not change. Mail accounts of the
  Mail app that are not iCloud do not appear.
- **Walks.** Reads use iCloud Mail's `mailws2` calls with "do not mark as read". A walk lists each imported folder from
  the newest message to the window's lower bound and commits 1 listing page at a time. Every folder except Junk,
  Deleted Messages and the Notes folder of the mail service is imported.
- **Deletion evidence** is each folder's `* VANISHED` events after the change point of the last complete walk
  (record). A deleted message is kept and marked Deleted at
  source (retain-deleted-source-records). A message that a listing does not show stays: absence is never evidence. A
  message moved to another folder is a new message there and a vanished one in its old folder.
- **Own address (migration 050).** The iCloud Mail preference `sendMailFromAddress` is the account's own address
  (`recordIcloudMailFrom`). It is one of the user's own addresses (see "Contacts"), but its domain is never a work
  domain.
- **Inbox Drafts, Sent and Starred** (consolidate-inbox-filters, migration 070). Mailbox roles have one owner,
  `src/db/apple/appleMailMailboxRole.ts` (`classifyAppleMailMailbox`), which shares the scheme/authority split with
  Inbox membership (`appleMailMailboxUrl.ts`; a parity test keeps the SQL and TypeScript splits equal): only `imap` and
  `local` mailboxes, the path URL-decoded and lower-cased, one optional `[gmail]/`, `[google mail]/`, `inbox/` or
  `inbox.` prefix stripped, then compared whole with closed lists. Sent: sent, sent messages, sent items, sent mail and
  the Portuguese and Spanish names; Drafts: drafts, draft, rascunhos, rascunho, borradores, borrador. Trash (trash, bin,
  deleted, deleted messages, deleted items and the Portuguese and Spanish names) has no tab. A nested folder such as
  `Clients/Sent` and any other name have no role and appear in neither tab. The role's mailbox keys are found per
  account by a skip-scan over `(account_id, mailbox_key)`, then read through the `(account_id, mailbox_key, timestamp
  DESC)` index. A Drafts-mailbox message is an acquired draft in Inbox. The iCloud flag is the source star (partial
  index); a Brief star goes in `inbox_mail_stars`, never in iCloud. Mail outside the import window or in folders Brief
  does not import is not shown.
- **Original email view** (native-email-rendering): full readers show an HTML body as its sender designed it, with
  `cid:` parts from held bytes only. The sanitized text omits hidden elements (normalization 2).
- **Compose** offers new messages, replies and reply-all through the iCloud Mail web app. It offers no forward and no
  in-place edit of an imported draft. From comes from the iCloud Mail preference, which can differ from the Apple
  Account address. Stored-MIME fidelity passed on a real draft and its sent copy. A Brief-owned private draft opens in
  the shared Markdown composer. Evidence: [email compose](../validation/email-compose.md).
- **Files.** Attachment bytes come from the raw message, which Brief reads only for a message that is already read. So
  the attachments of an unread message stay "not downloaded" until a walk finds the message read. An attachment's size
  comes from the message's part list, as for Gmail and Outlook. For a base64 part it is 3/4 of the listed size, which is
  the file's size or a little more. So a read message's parts below the size limit in **Settings → Automatic downloads** (25 MB by default) download automatically, and a file may be
  smaller than its size, never larger. Choose Download for larger parts or parts with an unknown size.
- **Fixture.** `BRIEF_APPLE_MAIL_FIXTURE=1` selects the fixture iCloud Mail pages
  (`src/connectors/apple-mail/browser/__fixtures__/mailWeb.ts`) in the test Chromium (D10).

- **Set-aside messages and folders** (make-source-imports-resilient group 11; `browser/client.ts`, `connector.ts`).
  Apple Mail sets aside 1 `message` or 1 `folder`. The container kind is `folder`.
  - A refused thread or message read, or an answer of another form for 1 message, sets that message aside
    (`apple-mail-message-unreadable`). A 5xx for 1 message after the session retries sets it aside as
    `apple-mail-message-unavailable`. A thread is checked message by message. The page commits with the other
    messages, and the Apple Account stays connected.
  - A folder whose list iCloud refuses is set aside (`apple-mail-folder-refused`), and the walk reads the other
    folders. A folder list that answers 5xx after the retries sets the folder aside as
    `apple-mail-folder-unavailable`. A list or a thread frame of another form pauses this source.
  - Retry units: a message by its UID; a folder by its list, that is the first page of the window. The next walk reads
    the rest of the folder. A folder that the account no longer has leaves the list unread.
  - Files: a part that the raw message does not hold fails that file's job only (`apple-mail-part-missing`). The pass
    goes on, and the account stays connected.
  - A failed run no longer writes `phase='error'`. The phase stays importing or complete, and `cleanup_error` is a log
    field that no page shows.
